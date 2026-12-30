import 'server-only'

import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { revalidateTag } from 'next/cache'
import { z } from 'zod'

import { EROTIC } from '@/domain/igdb/game'
import { foldSearchHits } from '@/domain/igdb/search'
import type { Refusal } from '@/domain/library/adding'
import { proposeGrouping } from '@/domain/library/family'
import { isFormat, type Format, type SyncSource } from '@/domain/library/values'
import { isStoreGame, toSteamGame, wordsOf, type StoreGame } from '@/domain/steam/store-game'
import {
  firstStatus,
  isOwnedFormat,
  stateOf,
  type Reported,
  type StoreKindOf,
} from '@/domain/sync/items'
import { runDaily, type DailyLink } from '@/domain/sync/daily'
import { FAMILY_AT_ONCE, MAX_FAMILY_GAMES } from '@/domain/sync/family'
import { chooseByStoreId } from '@/domain/sync/ladder'
import {
  itemLists,
  type ItemList,
  type ItemMatch,
  type ItemView,
  type LinkView,
  type SyncStep,
} from '@/domain/sync/link'
import type { WishedApp } from '@/domain/sync/steam'
import { copyPlatform, isSyncSource, platformsFor, SOURCES } from '@/domain/sync/sources'
import { gameOfMode, matchByTitle, spellingsOf, strippedTitle } from '@/domain/sync/titles'
import type { Account } from '@/server/auth/account'
import { imageUrl } from '@/domain/igdb/images'
import { database, type Db } from '@/server/db/client'
import { copies, entries, entryVersions, games } from '@/server/db/schema'
import { igdb } from '@/server/igdb'
import type { IgdbApi } from '@/server/igdb/api'
import { IgdbError } from '@/server/igdb/client'
import { readCoverArt } from '@/server/igdb/cover-art'
import { readOwnerPlay } from '@/server/library/read'
import {
  addFromIgdb,
  addFromSource,
  addStored,
  addStoredFromSource,
  bumpVersion,
  feedCopies,
  LibraryError,
  readLinkedMembers,
  readVersion,
  settleBought,
  storeFromSteam,
  type Placement,
} from '@/server/library/store'
import { spend, TooManyError } from '@/server/services/fair-use'
import { forAccount } from '@/server/services/for-account'
import { createRecords, type Records, type RecordsDeps } from '@/server/services/igdb-records'
import { createFamily } from '@/server/services/sync-family'
import { askSteamAfterAdding } from '@/server/services/steam-pages'
import {
  confirmItems,
  decideItem,
  dueLinks,
  forgetLink,
  itemsOfApps,
  listedTitles,
  listItems,
  noteRead,
  noteStoreTried,
  noteSynced,
  noteWishlist,
  readItem,
  readLink,
  readLinks,
  readWishes,
  recordReport,
  recordWishlist,
  saveKinds,
  saveLink,
  saveResolutions,
  saveWished,
  saveWishes,
  saveWishMatches,
  setDaily,
  unclassified,
  unmatched,
  viewOf,
  waitingToAdd,
  type Item,
  type Link,
  type Linked,
  type Resolved,
  type Wish,
} from '@/server/sync/memory'
import { nintendo, type Nintendo } from '@/server/sync/nintendo'
import { isAchievementProvider } from '@/domain/achievements/achievements'
import { achievementsFor } from '@/server/services/achievements'
import { achievementsTag } from '@/server/services/tags'
import { open, seal } from '@/server/sync/sealed'
import type { Own } from '@/server/sync/achievements'
import { SourceError } from '@/server/sync/source-error'
import { steam, type Steam } from '@/server/sync/steam'

/**
 * Syncing a library from a store or console (ADR 003). One step reads the
 * source when asked, matches what it lists up the ladder, puts matched games
 * on the shelf twenty at a time, and brings their hours up to date; then the
 * same for the source's wishlist, onto mine. The page asks for steps until
 * nothing is left. What a source can tell is in
 * `domain/sync/sources.ts`, how to ask it in its adapter; everything below
 * is the same for every source.
 */

/** The account at a source, as the sync reads it: its id there, and its sign-in's secret, opened. */
type SourceAccount = { externalId: string; secret?: string }

/** What the sync asks of a source. */
type Adapter = {
  /** Everything it lists for the account there; undefined when the account hides it. */
  list: (account: SourceAccount) => Promise<Reported[] | undefined>
  /** Only these of what it lists for the account; one it does not list is left out. */
  some?: (externalId: string, storeIds: readonly string[]) => Promise<Reported[] | undefined>
  /** The store's pages of these, for a game IGDB has none of; one it has none of is left out. */
  pages?: (storeIds: readonly string[]) => Promise<Map<string, StoreGame>>
  /** The account's name there, for the page. */
  name?: (externalId: string) => Promise<string | undefined>
  /** What its store says each item is; one it could not ask about is left out. */
  kinds?: (
    items: readonly { storeId: string; title: string }[],
  ) => Promise<Map<string, StoreKindOf>>
  /** The store ids on the account's wishlist; undefined when the account hides it. */
  wishlist?: (externalId: string) => Promise<string[] | undefined>
  /** The names of these from a wishlist, and which are games; one it could not ask about is left out. */
  wished?: (storeIds: readonly string[]) => Promise<Map<string, WishedApp>>
}

/** Games put on the shelf by one step: a few IGDB requests, and a step well inside a function's time. */
export const ADD_PER_STEP = 20
/** Titles asked of IGDB in one step, ten to a request. */
const TITLES_PER_STEP = 60
/** Items the store is asked about in one step: a library as large as fair use lets in at once. */
const KINDS_PER_STEP = 2_000
/** Games of a wishlist whose store ids one step asks IGDB about: one request. */
const WISHES_PER_STEP = 200
/** A title IGDB did not know is asked about again after this long: IGDB grows. */
const TITLE_AGAIN_MS = 7 * 24 * 60 * 60 * 1000
/** A store that did not answer is asked about those items again after this long, not at each step. */
const STORE_DOWN_MS = 60 * 60 * 1000
/** "Sync now" twice inside this reads the source once. */
const READ_AGAIN_MS = 60 * 1000

export type SyncDeps = RecordsDeps & { steam: Steam; nintendo: Nintendo }

export const createSync = (deps: SyncDeps) => {
  // One per server, for every library: it keeps IGDB's list of platforms.
  const records = createRecords(deps)
  const adapters: Partial<Record<SyncSource, Adapter>> = {
    steam: {
      list: ({ externalId }) => deps.steam.ownedGames(externalId),
      some: (externalId, storeIds) => deps.steam.ownedGames(externalId, storeIds),
      pages: (storeIds) => deps.steam.storeGames(storeIds),
      name: (id) => deps.steam.playerName(id),
      kinds: (items) => deps.steam.appKinds(items),
      wishlist: (externalId) => deps.steam.wishlist(externalId),
      wished: (storeIds) => deps.steam.wishedApps(storeIds),
    },
    nintendo: {
      list: ({ secret }) => {
        if (!secret)
          throw new SourceError('signed-out', 'There is no Nintendo session to read with.')
        return deps.nintendo.playHistory(secret)
      },
    },
  }
  return (libraryId: string, own: Own = {}) =>
    forLibrary(
      libraryId,
      { db: deps.db, api: deps.igdb, records, adapters, readArt: deps.readArt },
      own,
    )
}

type LibraryDeps = {
  db: Db
  api: IgdbApi
  records: Records
  adapters: Partial<Record<SyncSource, Adapter>>
  readArt: RecordsDeps['readArt']
}

/** Asked before games are put on the shelf, with how many; throws to refuse. */
export type Allowance = (games: number) => Promise<void>

/** Games one part of a step put on the shelf, and those my wishlist had until then, not among them. */
type Shelved = { added: number; bought: number }

/** Nobody chose to show it: a sync does not tell a public shelf what adult games I own or want. */
const keptQuiet = (game: { themes: readonly number[]; adultsOnly: boolean | null }) =>
  game.themes.includes(EROTIC) || game.adultsOnly ? { private: true } : {}

const forLibrary = (
  libraryId: string,
  { db, api, records, adapters, readArt }: LibraryDeps,
  /** Every game is synced; what the account is shown leaves out those it hides from itself. */
  own: Own,
) => {
  const linkOf = async (source: SyncSource): Promise<Link> => {
    const link = await readLink(db, libraryId, source)
    if (!link) throw new LibraryError('not-found', `This shelf is not linked to ${source}`)
    return link
  }

  /** The source's list, remembered; the link says how it went. */
  const read = async (link: Link, now: number): Promise<Link> => {
    const adapter = adapters[link.source]
    if (!adapter) throw new LibraryError('invalid', `${link.source} cannot be synced yet`)
    try {
      // A secret this server cannot open (another key, another link) is a sign-in to make again.
      const secret = link.secret ? open(link.secret, libraryId, link.source) : undefined
      if (link.secret && secret === undefined) {
        throw new SourceError('signed-out', 'The sealed session does not open here.')
      }
      const listed = await adapter.list({
        externalId: link.externalId,
        ...(secret ? { secret } : {}),
      })
      if (!listed) {
        await noteRead(db, libraryId, link.source, { problem: 'private' })
      } else {
        const name = await adapter.name?.(link.externalId).catch(() => undefined)
        await recordReport(db, libraryId, link.source, SOURCES[link.source].evidence, listed, now)
        await noteRead(db, libraryId, link.source, { at: now, ...(name ? { name } : {}) })
      }
    } catch (error) {
      if (!(error instanceof SourceError)) throw error
      await noteRead(db, libraryId, link.source, { problem: error.problem })
    }
    return linkOf(link.source)
  }

  /**
   * Before the ladder: what the store says each new item is. A demo, software
   * or a video is left out as "not a game"; a part is matched by its game.
   * When the store does not answer, the ladder goes on without it, and the
   * next read of the list asks again.
   */
  const classify = async (source: SyncSource, now: number) => {
    const ask = adapters[source]?.kinds
    if (!ask) return
    const items = await unclassified(db, libraryId, source, KINDS_PER_STEP)
    if (items.length === 0) return
    const kinds = await ask(items).catch((error: unknown) => {
      if (error instanceof SourceError) return new Map<string, StoreKindOf>()
      throw error
    })
    // A mode the store names no game for joins the game I have under the title it starts
    // with; with none, the ladder takes it as a game of its own.
    const orphans = items.filter((item) => {
      const said = kinds.get(item.storeId)
      return said?.kind === 'part' && !said.parentStoreId
    })
    if (orphans.length > 0) {
      const listed = await listedTitles(db, libraryId, source)
      for (const item of orphans) {
        const game = gameOfMode(item.title, listed)
        kinds.set(item.storeId, game ? { kind: 'part', parentStoreId: game } : { kind: 'game' })
      }
    }
    await saveKinds(db, libraryId, items, kinds, now)
  }

  /**
   * The ladder's third rung (ADR 003, decision 1): the IGDB game each title names, on one of its
   * platforms, or undefined where none does. As written first, then without the marks and edition
   * words, then by its words.
   */
  const byTitles = async (
    queries: readonly { title: string; platforms: readonly number[]; year?: number }[],
  ): Promise<(number | undefined)[]> => {
    const matched: (number | undefined)[] = queries.map(() => undefined)
    // IGDB's games named any way each title may be spelled, one list a title.
    const named = async (titles: readonly string[]) => {
      const spellings = titles.map(spellingsOf)
      const found = await api.findByTitles(spellings.flat())
      let at = 0
      return spellings.map((each) => each.flatMap(() => found[at++] ?? []))
    }
    /** Tries these, by their places in the list, and answers with the ones still unmatched. */
    const attempt = async (
      places: readonly number[],
      find: (titles: readonly string[]) => Promise<Awaited<ReturnType<typeof named>>>,
      spell: (title: string) => string,
    ): Promise<number[]> => {
      if (places.length === 0) return []
      const found = await find(places.map((place) => spell(queries[place]!.title)))
      places.forEach((place, at) => {
        matched[place] = matchByTitle(queries[place]!, foldSearchHits(found[at] ?? [], 20))?.igdbId
      })
      return places.filter((place) => matched[place] === undefined)
    }
    const missed = await attempt(
      queries.map((_, place) => place),
      named,
      (title) => title,
    )
    // Asked again without the marks and edition words, for those that have any.
    const marked = missed.filter(
      (place) => strippedTitle(queries[place]!.title) !== queries[place]!.title.trim(),
    )
    await attempt(marked, named, strippedTitle)
    // And by its words, for a name IGDB punctuates otherwise: "Xtreme 3 Scarlet" is its
    // "Xtreme 3: Scarlet". The rung still takes only the same words in the same order.
    await attempt(
      missed.filter((place) => matched[place] === undefined),
      api.findByWords,
      strippedTitle,
    )
    return matched
  }

  /**
   * The ladder's second and third rungs (ADR 003, decision 1) over items no
   * rung has matched. Store ids are asked for every such item when the list
   * was just read, as IGDB adds them; titles for the next few not asked about
   * this week. A matched game the source owns becomes a copy; a played one
   * waits for my answer. Returns how many titles are left to ask about.
   * `only`: these items, and no other.
   */
  const resolve = async (
    source: SyncSource,
    allStoreIds: boolean,
    now: number,
    only?: ReadonlySet<string>,
  ) => {
    const facts = SOURCES[source]
    const decision = facts.evidence === 'owned' ? 'copy' : 'pending'
    const resolved: Resolved[] = []
    const take = (item: Item, igdbId: number, by: Resolved['by']) =>
      resolved.push({ id: item.id, igdbId, by, decision })

    let left = (await unmatched(db, libraryId, source, 10_000)).filter(
      (item) => !only || only.has(item.id),
    )
    const due = (item: Item) =>
      item.titleTriedAt === null || now - item.titleTriedAt > TITLE_AGAIN_MS
    const batch = left.filter(due).slice(0, TITLES_PER_STEP)

    const byStore = allStoreIds ? left : batch.filter((item) => item.titleTriedAt === null)
    // A part is its game's: a multiplayer mode's hours belong on the game's copy.
    const storeIdOf = (item: Item) =>
      item.kind === 'part' && item.parentStoreId ? item.parentStoreId : item.storeId
    if (facts.store && byStore.length > 0) {
      const found = await api.byStoreIds(facts.store, byStore.map(storeIdOf))
      for (const item of byStore) {
        const igdbId = chooseByStoreId(found.get(storeIdOf(item)) ?? [])
        if (igdbId !== undefined) take(item, igdbId, 'store_id')
      }
    }

    const matched = new Set(resolved.map((item) => item.id))
    const titled = batch.filter((item) => !matched.has(item.id))
    const tried: string[] = []
    if (titled.length > 0) {
      const found = await byTitles(
        titled.map((item) => ({
          title: item.title,
          platforms: platformsFor(source, item.platformId),
          ...(item.year ? { year: item.year } : {}),
        })),
      )
      titled.forEach((item, at) => {
        const igdbId = found[at]
        if (igdbId === undefined) tried.push(item.id)
        else take(item, igdbId, 'title')
      })
    }
    await saveResolutions(db, resolved, tried, now)

    const done = new Set([...resolved.map((item) => item.id), ...tried])
    left = left.filter((item) => !done.has(item.id))
    return left.filter(due).length
  }

  /** The games of the catalog that were read from Steam (ADR 006), by their app. */
  const catalogByApp = async () => {
    const held = await db
      .select({
        id: games.id,
        appId: games.steamAppId,
        platforms: games.platforms,
        themes: games.themes,
        adultsOnly: games.adultsOnly,
      })
      .from(games)
      .where(isNotNull(games.steamAppId))
    return new Map(held.map((game) => [game.appId, game]))
  }

  /** The entry on this shelf that a stored game is part of. */
  const entryWith = async (gameId: string) => {
    const [mine] = await db
      .select({ entryId: entryVersions.entryId })
      .from(entryVersions)
      .where(and(eq(entryVersions.gameId, gameId), eq(entryVersions.userId, libraryId)))
      .limit(1)
    return mine
  }

  /**
   * The ladder's first look, at what no rung of IGDB's can find: a game in the catalog because a
   * moderator read it from Steam (ADR 006), recognized by its app. On my shelf it gets the copy
   * and keeps everything I set, but for a place on the wishlist (spec 7.5), as a game from IGDB
   * does; if not, it starts as any game a sync adds. An item I answered is left as I answered it, which is `unmatched`'s
   * own rule. Before the other rungs, so a title can't take it for another game.
   */
  const recognize = async (
    source: SyncSource,
    now: number,
    only?: ReadonlySet<string>,
  ): Promise<Shelved> => {
    const facts = SOURCES[source]
    if (facts.store !== 'steam' || !facts.format) return { added: 0, bought: 0 }
    const format = facts.format
    const items = (await unmatched(db, libraryId, source, 10_000)).filter(
      (item) => !only || only.has(item.id),
    )
    if (items.length === 0) return { added: 0, bought: 0 }
    const byApp = await catalogByApp()
    let added = 0
    let bought = 0
    for (const item of items) {
      const game = byApp.get(item.storeId)
      if (!game) continue
      const platformId = copyPlatform(source, item.platformId, game.platforms)
      if (platformId === undefined) continue
      const mine = await entryWith(game.id)
      const copy = { platformId, format }
      const placement: Placement = mine
        ? {
            kind: 'join',
            entryId: mine.entryId,
            copies: (await hasCopy(mine.entryId, platformId, format)) ? [] : [copy],
          }
        : {
            kind: 'entry',
            entry: {
              status: firstStatus(
                item.lastPlayedAt ? { lastPlayedAt: item.lastPlayedAt } : {},
                now,
              ),
              copies: [copy],
              ...keptQuiet(game),
            },
          }
      const put = await addStoredFromSource(
        db,
        libraryId,
        game.id,
        placement,
        {
          source,
          itemIds: [item.id],
          platformId,
          format,
          items: { decision: 'copy', resolvedBy: 'store_id' },
        },
        now,
      )
      if (put.wished) bought += 1
      else added += 1
    }
    return { added, bought }
  }

  /**
   * The ladder's last rung (ADR 006): what IGDB's rungs found nothing for, read from the store that
   * listed it. The owner, 1 Nov 2026: "se o jogo ja veio da steam, ja tem id tudo [...] nem moderador
   * nem usuário precisa fazer nada". The source vouches that the account owns the app, and the store
   * that it is a game, so nobody has to; one the store shows no game for still waits for me, and is
   * read again after a while. One row for an app, however many shelves list it: `recognize` then
   * places it as any other. Returns how many are left to read. A store that is down costs one wait
   * a sync, not one a step: they are all read again in a while.
   */
  const fromStore = async (
    source: SyncSource,
    now: number,
    allow?: Allowance,
    only?: ReadonlySet<string>,
  ): Promise<number> => {
    const pages = adapters[source]?.pages
    if (!pages) return 0
    const due = (await unmatched(db, libraryId, source, 10_000)).filter(
      (item) =>
        (!only || only.has(item.id)) &&
        item.kind !== 'part' &&
        item.titleTriedAt !== null &&
        (item.storeTriedAt === null || now - item.storeTriedAt > TITLE_AGAIN_MS),
    )
    const batch = due.slice(0, ADD_PER_STEP)
    if (batch.length === 0) return 0
    const found = await pages(batch.map((item) => item.storeId)).catch((error: unknown) => {
      if (error instanceof SourceError) return undefined
      throw error
    })
    if (!found) {
      await noteStoreTried(
        db,
        due.map((item) => item.id),
        now - TITLE_AGAIN_MS + STORE_DOWN_MS,
      )
      return 0
    }
    const wanted = batch.flatMap((item) => {
      const page = found.get(item.storeId)
      if (!page || !isStoreGame(page)) return []
      const data = toSteamGame(page)
      const placed = copyPlatform(source, item.platformId, data.platforms) !== undefined
      return data.title && placed ? [data] : []
    })
    if (wanted.length > 0) await allow?.(wanted.length)
    const all = await records.allPlatforms()
    await Promise.all(
      wanted.map(async (data) => {
        const art = data.cover ? await readArt(data.cover.id) : undefined
        await storeFromSteam(
          db,
          {
            data,
            ...(art ? { art } : {}),
            names: wordsOf(data),
            platforms: data.platforms.flatMap((id) => all.get(id) ?? []),
          },
          now,
        )
      }),
    )
    await noteStoreTried(
      db,
      batch.map((item) => item.id),
      now,
    )
    return due.length - batch.length
  }

  /** Whether the entry already has a copy on that platform, in that format. */
  const hasCopy = async (entryId: string, platformId: number, format: string) =>
    (
      await db
        .select({ id: copies.id })
        .from(copies)
        .where(
          and(
            eq(copies.entryId, entryId),
            eq(copies.platformId, platformId),
            eq(copies.format, format as 'physical' | 'digital'),
          ),
        )
        .limit(1)
    ).length > 0

  /**
   * Matched games onto the shelf, at most `limit` (ADR 003, decision 2): a
   * game already there under any version gets the copy, never a second
   * entry, and keeps everything I set, but that one on the wishlist leaves
   * it to be placed (spec 7.5); a new one starts unsorted, or as
   * playing if the source saw me play it in the last two weeks. Items
   * naming the same record feed one copy, on the platform the record is on
   * of those the item's console plays (`copyPlatform`).
   */
  const addSome = async (
    source: SyncSource,
    limit: number,
    now: number,
    allow?: Allowance,
    only?: ReadonlySet<string>,
  ) => {
    const facts = SOURCES[source]
    const groups = new Map<number, Item[]>()
    for (const item of await waitingToAdd(db, libraryId, source)) {
      if (only && !only.has(item.id)) continue
      groups.set(item.igdbId!, [...(groups.get(item.igdbId!) ?? []), item])
    }
    const chosen = [...groups].slice(0, limit)
    if (chosen.length === 0) return { added: 0, bought: 0, remaining: 0 }
    await allow?.(chosen.length)
    const fetched = await records.fetchRecords(chosen.map(([igdbId]) => igdbId))

    let added = 0
    let bought = 0
    for (const [igdbId, items] of chosen) {
      const data = fetched.data.get(igdbId)
      const first = items[0]!
      const platformId = data ? copyPlatform(source, first.platformId, data.platforms) : undefined
      const format = first.format && isOwnedFormat(first.format) ? first.format : facts.format
      if (!data || platformId === undefined || format === undefined) {
        // IGDB no longer has the record: the items go back to me.
        for (const item of items) {
          await decideItem(db, libraryId, item.id, { decision: 'pending' }, now)
        }
        continue
      }
      const lineage = fetched.lineages.get(igdbId) ?? []
      const proposal = proposeGrouping({ igdbId, lineage }, await readLinkedMembers(db, libraryId))
      const copy = { platformId, format }
      let placement: Placement
      if (proposal.action === 'already' || proposal.action === 'join') {
        const copiesToAdd = (await hasCopy(proposal.entryId, platformId, format)) ? [] : [copy]
        placement =
          proposal.action === 'already'
            ? { kind: 'join', entryId: proposal.entryId, copies: copiesToAdd }
            : {
                kind: 'join',
                entryId: proposal.entryId,
                version: proposal.relation === 'primary' ? 'other' : proposal.relation,
                copies: copiesToAdd,
              }
      } else {
        // Nothing related on the shelf, or only a game this one remakes: a game of its own.
        const played = Math.max(0, ...items.map((item) => item.lastPlayedAt ?? 0))
        placement = {
          kind: 'entry',
          entry: {
            status: firstStatus(played ? { lastPlayedAt: played } : {}, now),
            copies: [copy],
          },
        }
      }
      const art = fetched.art.get(igdbId)
      const platformIds = new Set([...data.platforms, platformId])
      const put = await addFromSource(
        db,
        libraryId,
        {
          data,
          lineage,
          ...(art ? { art } : {}),
          names: records.namesOf(data, fetched.names),
          platforms: [...platformIds].flatMap((id) => fetched.all.get(id) ?? []),
        },
        placement,
        { source, itemIds: items.map((item) => item.id), platformId, format },
        now,
      )
      if (put.wished) bought += 1
      else added += 1
    }
    return { added, bought, remaining: groups.size - chosen.length }
  }

  /**
   * The source's wishlist, remembered, and what the store says each app new to it is. The link says
   * when the account hides it or the source did not answer: what is known of it then stays.
   */
  const readWishlist = async (link: Link, now: number) => {
    const adapter = adapters[link.source]
    if (!adapter?.wishlist) return
    try {
      const listed = await adapter.wishlist(link.externalId)
      if (listed) await recordWishlist(db, libraryId, link.source, listed, now)
      await noteWishlist(db, libraryId, link.source, listed ? null : 'private')
    } catch (error) {
      if (!(error instanceof SourceError)) throw error
      await noteWishlist(db, libraryId, link.source, 'unreachable')
    }
    const unnamed = (await readWishes(db, libraryId, link.source))
      .filter((wish) => wish.state === 'new')
      .slice(0, KINDS_PER_STEP)
      .map((wish) => wish.storeId)
    if (unnamed.length === 0 || !adapter.wished) return
    await saveWished(db, libraryId, link.source, await adapter.wished(unnamed))
  }

  /**
   * Games from the source's wishlist onto mine, at most twenty a step (ADR 003): found in the
   * catalog by their app, or up the same ladder as the ones I own, by store id and then by title.
   * One on the shelf already, under any version, stays as I set it. One no rung finds is left out,
   * and looked for again in a week: wishing for an app vouches for no game, as owning it does, so
   * its store page makes none. Returns how many it added, and how many are left for another step.
   */
  const addWishes = async (source: SyncSource, now: number, allow?: Allowance) => {
    const facts = SOURCES[source]
    const settle = (wishes: readonly Wish[], patch: Parameters<typeof saveWishes>[4]) =>
      saveWishes(
        db,
        libraryId,
        source,
        wishes.map((wish) => wish.storeId),
        patch,
      )
    const waiting = async () =>
      (await readWishes(db, libraryId, source)).filter((wish) => wish.state === 'game')
    const due = (wish: Wish) =>
      wish.igdbId === null && (wish.triedAt === null || now - wish.triedAt > TITLE_AGAIN_MS)
    const wanted = {
      status: 'wishlist' as const,
      ...(facts.platformId === undefined ? {} : { wanted: [facts.platformId] }),
      ...(facts.store === 'steam' ? { wantedStores: ['steam' as const] } : {}),
    }

    let wishes = await waiting()
    if (wishes.length === 0 || !facts.store) return { added: 0, remaining: 0 }
    let added = 0
    const byApp: Awaited<ReturnType<typeof catalogByApp>> =
      facts.store === 'steam' ? await catalogByApp() : new Map()
    const stored = wishes.filter((wish) => byApp.has(wish.storeId))
    for (const wish of stored.slice(0, ADD_PER_STEP)) {
      const game = byApp.get(wish.storeId)!
      if (await entryWith(game.id)) {
        await settle([wish], { state: 'known' })
        continue
      }
      const placement: Placement = { kind: 'entry', entry: { ...wanted, ...keptQuiet(game) } }
      const { entryId } = await addStored(db, libraryId, game.id, placement, now)
      await settle([wish], { state: 'added', entryId })
      added += 1
    }

    const asked = wishes
      .filter((wish) => due(wish) && !byApp.has(wish.storeId))
      .slice(0, WISHES_PER_STEP)
    if (asked.length > 0) {
      const found = await api.byStoreIds(
        facts.store,
        asked.map((wish) => wish.storeId),
      )
      const matched = new Map<string, number>()
      for (const { storeId } of asked) {
        const igdbId = chooseByStoreId(found.get(storeId) ?? [])
        if (igdbId !== undefined) matched.set(storeId, igdbId)
      }
      const missed = asked.filter((wish) => !matched.has(wish.storeId))
      // One the store shows no page for has no name to look for.
      const untitled = missed.filter((wish) => wish.title === null)
      const titled = missed.filter((wish) => wish.title !== null)
      const batch = titled.slice(0, TITLES_PER_STEP)
      const matches =
        batch.length > 0
          ? await byTitles(
              batch.map((wish) => ({ title: wish.title!, platforms: platformsFor(source, null) })),
            )
          : []
      for (const [at, wish] of batch.entries()) {
        const igdbId = matches[at]
        if (igdbId !== undefined) matched.set(wish.storeId, igdbId)
      }
      await saveWishMatches(db, libraryId, source, matched)
      await settle([...untitled, ...batch.filter((_, at) => matches[at] === undefined)], {
        triedAt: now,
      })
    }

    wishes = await waiting()
    const groups = new Map<number, Wish[]>()
    for (const wish of wishes) {
      if (wish.igdbId === null) continue
      groups.set(wish.igdbId, [...(groups.get(wish.igdbId) ?? []), wish])
    }
    const chosen = [...groups].slice(0, Math.max(0, ADD_PER_STEP - added))
    if (chosen.length > 0) {
      await allow?.(chosen.length)
      const fetched = await records.fetchRecords(chosen.map(([igdbId]) => igdbId))
      for (const [igdbId, group] of chosen) {
        const data = fetched.data.get(igdbId)
        if (!data) {
          // IGDB no longer has the record: looked for again in a while.
          await settle(group, { igdbId: null, triedAt: now })
          continue
        }
        const lineage = fetched.lineages.get(igdbId) ?? []
        const proposal = proposeGrouping(
          { igdbId, lineage },
          await readLinkedMembers(db, libraryId),
        )
        if (proposal.action === 'already' || proposal.action === 'join') {
          await settle(group, { state: 'known' })
          continue
        }
        const art = fetched.art.get(igdbId)
        const platformIds = new Set([...data.platforms, ...(wanted.wanted ?? [])])
        const { entryId } = await addFromIgdb(
          db,
          libraryId,
          {
            data,
            lineage,
            ...(art ? { art } : {}),
            names: records.namesOf(data, fetched.names),
            platforms: [...platformIds].flatMap((id) => fetched.all.get(id) ?? []),
          },
          { kind: 'entry', entry: { ...wanted, ...keptQuiet(data) } },
          now,
        )
        await settle(group, { state: 'added', entryId })
        added += 1
      }
    }
    const left =
      Math.max(0, stored.length - ADD_PER_STEP) +
      wishes.filter((wish) => due(wish) && !byApp.has(wish.storeId)).length +
      (groups.size - chosen.length)
    return { added, remaining: left }
  }

  /**
   * One step of a sync. `read`: ask the source for its list first, unless it
   * answered a moment ago. The page asks again while `remaining` is above 0.
   */
  const step = async (
    source: SyncSource,
    { read: wanted = false, allow }: { read?: boolean; allow?: Allowance } = {},
    now = Date.now(),
  ): Promise<SyncStep> => {
    let link = await linkOf(source)
    const fresh =
      wanted && (link.readAt === null || link.problem !== null || now - link.readAt > READ_AGAIN_MS)
    if (fresh) {
      link = await read(link, now)
      // Only after a read, which is all that brings new items: a store that is
      // down then costs one wait a sync, not one a step.
      await classify(source, now)
      if (link.problem === null) await readWishlist(link, now)
    }
    const recognized = await recognize(source, now)
    const titlesLeft = await resolve(source, fresh, now)
    const pagesLeft = await fromStore(source, now, allow)
    const fromSteam = await recognize(source, now)
    const fromIgdb = await addSome(source, ADD_PER_STEP, now, allow)
    await feedCopies(db, libraryId, source, now)
    const settled = await settleBought(db, libraryId, source)
    const owned = titlesLeft + pagesLeft + fromIgdb.remaining
    // What I own first: a wish is then looked for on a shelf that has all of it.
    const wishes = owned === 0 ? await addWishes(source, now, allow) : { added: 0, remaining: 0 }
    const left = owned + wishes.remaining
    if (left === 0 && link.problem === null && link.readAt !== null) {
      await noteSynced(db, libraryId, source, now)
    }
    return {
      link: await shown(await linkOf(source)),
      added: recognized.added + fromSteam.added + fromIgdb.added,
      wishlisted: wishes.added,
      bought: recognized.bought + fromSteam.bought + fromIgdb.bought + settled,
      remaining: left,
      version: await readVersion(db, libraryId),
    }
  }

  /**
   * A few games asked about by themselves, the whole list left unread (the owner, 1 Nov 2026: "So
   * aquele jogo [...] Não precisa syncar tudo"). What the source says of them goes as in a step; an
   * app it does not list for me changes nothing, and nothing says the source was read just now.
   */
  const someGames = async (
    source: SyncSource,
    storeIds: readonly string[],
    allow?: Allowance,
    now = Date.now(),
  ) => {
    const link = await readLink(db, libraryId, source)
    const some = adapters[source]?.some
    if (!link || !some || storeIds.length === 0) return
    const listed = await some(link.externalId, storeIds)
    if (!listed || listed.length === 0) return
    await recordReport(db, libraryId, source, SOURCES[source].evidence, listed, now)
    await classify(source, now)
    const items = await itemsOfApps(
      db,
      libraryId,
      source,
      listed.map((item) => item.storeId),
    )
    const only = new Set(items.map((item) => item.id))
    await recognize(source, now, only)
    await resolve(source, true, now, only)
    await fromStore(source, now, allow, only)
    await recognize(source, now, only)
    await addSome(source, ADD_PER_STEP, now, allow, only)
    await feedCopies(db, libraryId, source, now)
    await settleBought(db, libraryId, source)
  }

  /** The game on my shelf a copy is part of, for the lists. */
  const shelvedAs = async (copyIds: readonly string[]) => {
    if (copyIds.length === 0) return new Map<string, { slug: string; title: string }>()
    const rows = await db
      .select({ copyId: copies.id, slug: games.slug, title: games.title })
      .from(copies)
      .innerJoin(entryVersions, eq(entryVersions.entryId, copies.entryId))
      .innerJoin(games, eq(games.id, entryVersions.gameId))
      .innerJoin(entries, eq(entries.id, copies.entryId))
      .where(
        and(
          inArray(copies.id, [...copyIds]),
          eq(entryVersions.relation, 'primary'),
          own.hidePrivate ? eq(entries.isPrivate, false) : undefined,
        ),
      )
    return new Map(rows.map((row) => [row.copyId, { slug: row.slug, title: row.title }]))
  }

  const toView = (item: Item, onShelf?: { slug: string; title: string }): ItemView => ({
    id: item.id,
    title: item.title,
    storeId: item.storeId,
    minutes: item.minutes,
    lastPlayedAt: item.lastPlayedAt,
    lastSeenAt: item.lastSeenAt,
    state: stateOf(item),
    decision: item.decision,
    kind: item.kind,
    ...(onShelf ? { onShelf } : {}),
  })

  /**
   * The games items waiting for me were matched to, as the lists show them.
   * IGDB not answering leaves them without: the rows then ask as unmatched ones do.
   */
  const matchesOf = async (items: readonly Item[]): Promise<Map<number, ItemMatch>> => {
    const ids = [
      ...new Set(
        items.flatMap((item) =>
          item.decision === 'pending' && item.igdbId !== null ? [item.igdbId] : [],
        ),
      ),
    ]
    if (ids.length === 0) return new Map()
    const found = await api.games(ids).catch(() => [])
    return new Map(
      found.map((game) => [
        game.id,
        {
          igdbId: game.id,
          title: game.name,
          year: game.first_release_date
            ? new Date(game.first_release_date * 1000).getUTCFullYear()
            : null,
          cover: game.cover?.image_id ? imageUrl(game.cover.image_id, 'cover_big') : null,
        },
      ]),
    )
  }

  const list = async (source: SyncSource, which: ItemList): Promise<ItemView[]> => {
    const items = await listItems(db, await linkOf(source), which, own)
    const shelved = await shelvedAs(items.flatMap((item) => (item.copyId ? [item.copyId] : [])))
    const matches = which === 'needs-you' ? await matchesOf(items) : new Map<number, ItemMatch>()
    return items.map((item) => {
      const view = toView(item, item.copyId ? shelved.get(item.copyId) : undefined)
      const match = item.igdbId === null ? undefined : matches.get(item.igdbId)
      return match ? { ...view, match } : view
    })
  }

  /**
   * My answer about one item, carried out at once: a game picked for it goes
   * on the shelf now; "not a game" and "not mine" are never asked again;
   * "ask again" undoes either, and puts back a game I removed. For a game a
   * source saw me play, a copy needs to know how I own it: a game picked
   * without saying waits for me to confirm it with a cartridge or a download.
   */
  const answer = async (
    source: SyncSource,
    itemId: string,
    choice: Answer,
    allow?: Allowance,
    now = Date.now(),
  ): Promise<{ item: ItemView; version: number }> => {
    const item = await readItem(db, libraryId, itemId)
    if (!item || item.source !== source) {
      throw new LibraryError('not-found', 'That item is not this shelf’s')
    }
    if (item.copyId) throw new LibraryError('conflict', 'That game is on the shelf already')
    const owned = SOURCES[item.source].evidence === 'owned'
    if (choice.kind === 'pick') {
      const sure = owned || choice.format !== undefined
      await decideItem(
        db,
        libraryId,
        item.id,
        {
          decision: sure ? 'copy' : 'pending',
          igdbId: choice.igdbId,
          ...(choice.format ? { format: choice.format } : {}),
        },
        now,
      )
    } else if (choice.kind === 'confirm') {
      if (item.igdbId === null || item.decision !== 'pending') {
        throw new LibraryError('conflict', 'That item has no game waiting to be confirmed')
      }
      await decideItem(db, libraryId, item.id, { decision: 'copy', format: choice.format }, now)
    } else if (choice.kind === 'dismiss') {
      await decideItem(db, libraryId, item.id, { decision: choice.as }, now)
    } else {
      await decideItem(
        db,
        libraryId,
        item.id,
        { decision: owned && item.igdbId !== null ? 'copy' : 'pending' },
        now,
      )
    }
    await addSome(item.source, 1, now, allow, new Set([item.id]))
    const after = (await readItem(db, libraryId, item.id))!
    const shelved = after.copyId ? (await shelvedAs([after.copyId])).get(after.copyId) : undefined
    return { item: toView(after, shelved), version: await readVersion(db, libraryId) }
  }

  /**
   * One answer for many games a source saw me play, matched and waiting for
   * me: "all of these are downloads" (ADR 003). Each is confirmed with that
   * format, then a step puts the first of them on the shelf; the page asks
   * for more steps while some remain, as after a read.
   */
  const confirmMany = async (
    source: SyncSource,
    itemIds: readonly string[],
    format: Format,
    allow?: Allowance,
    now = Date.now(),
  ): Promise<SyncStep> => {
    await linkOf(source)
    await confirmItems(db, libraryId, source, itemIds, format, now)
    return step(source, allow ? { allow } : {}, now)
  }

  const family = createFamily({ db, api, records, libraryId, own, byTitles, linkOf })

  /** A link as the page shows it, with its family's games once the app has read them. */
  const shown = async (link: Link): Promise<LinkView> => {
    const view = await viewOf(db, link, own)
    const shared = link.familyReadAt === null ? undefined : await family.view()
    return shared ? { ...view, family: shared } : view
  }

  const links = async () => Promise.all((await readLinks(db, libraryId)).map(shown))

  return { step, games: someGames, list, answer, confirmMany, links, linkOf, shown, family }
}

export type Answer =
  /** This game; and, for a game a source saw me play, how I own it, or nothing yet. */
  | { kind: 'pick'; igdbId: number; format?: Format }
  /** The game Shelf matched is the one, and I own it this way. */
  | { kind: 'confirm'; format: Format }
  | { kind: 'dismiss'; as: 'not_a_game' | 'not_mine' }
  | { kind: 'again' }

/* For routes: the signed-in account, on its own library, this server's IGDB and sources. */

let shared: ReturnType<typeof createSync> | undefined
export const syncFor = (libraryId: string, own?: Own) =>
  (shared ??= createSync({
    db: database(),
    igdb: igdb(),
    readArt: (id) => readCoverArt(id),
    steam: steam(),
    nintendo: nintendo(),
  }))(libraryId, own)

const sourceParam = z.custom<SyncSource>(isSyncSource)

const ready = (source: unknown): SyncSource | undefined => {
  const parsed = sourceParam.safeParse(source)
  return parsed.success && SOURCES[parsed.data].ready ? parsed.data : undefined
}

const invalid = (): Promise<Refusal> => Promise.resolve({ ok: false, reason: 'invalid' })

/** Every source, and this account's link to each. */
export const myPlatforms = () =>
  forAccount(async (account) => {
    const links = await syncFor(account.id, account).links()
    return (Object.keys(SOURCES) as SyncSource[]).map((source) => ({
      source,
      ready: SOURCES[source].ready,
      link: links.find((link) => link.source === source) ?? null,
    }))
  })

/**
 * Links the account to the account at a source that the source's own
 * sign-in vouched for, keeping what the sign-in gave to read it with sealed.
 */
export const linkMine = (
  source: unknown,
  { secret, ...linked }: Omit<Linked, 'sealed'> & { secret?: string },
) => {
  const which = ready(source)
  if (!which) return invalid()
  return forAccount(
    (account) =>
      saveLink(database(), account.id, which, {
        ...linked,
        ...(secret ? { sealed: seal(secret, account.id, which) } : {}),
      }),
    true,
  )
}

const allowance =
  (account: Account): Allowance =>
  (count) =>
    spend(account, 'sync', count)

export const syncMine = (source: unknown, body: unknown) => {
  const which = ready(source)
  const parsed = z.object({ read: z.boolean().default(false) }).safeParse(body ?? {})
  if (!which || !parsed.success) return invalid()
  return forAccount(async (account) => {
    if (parsed.data.read) await spend(account, 'read')
    const step = await syncFor(account.id, account).step(which, {
      read: parsed.data.read,
      allow: allowance(account),
    })
    // Once the last games are on the shelf: their scores and store pages (ADR 010), read now.
    if ('added' in step && step.added + step.wishlisted + step.bought > 0 && step.remaining === 0)
      askSteamAfterAdding()
    return step
  }, true)
}

/** What a game synced by itself may run into. Whatever it rides on stands, and a sync catches up. */
const quietly = async (run: () => Promise<unknown>) => {
  try {
    await run()
  } catch (error) {
    const expected =
      error instanceof SourceError || error instanceof IgdbError || error instanceof TooManyError
    if (!expected) console.error('A game synced by itself failed', error)
  }
}

/**
 * A few of the account's Steam apps brought up to date by themselves, and their achievements read
 * now, for what just changed them: a game played, or one I say I got. Never fails.
 */
export const syncGames = async (account: Account, apps: readonly string[]) => {
  if (apps.length === 0 || !(await readLink(database(), account.id, 'steam'))) return
  await quietly(async () => {
    await spend(account, 'achievements')
    await syncFor(account.id, account).games('steam', apps, allowance(account))
  })
  await quietly(async () => {
    const read = await achievementsFor(account.id).readNow('steam', apps)
    if (read > 0) revalidateTag(achievementsTag(account.id), { expire: 0 })
  })
}

/**
 * One game of mine synced by itself, by its entry: a game off the wishlist that I may have just
 * bought (spec 7.5). A game that is not on Steam, or a shelf not linked to it, changes nothing.
 */
export const syncMyGame = (entryId: unknown) => {
  const parsed = z.string().min(1).max(100).safeParse(entryId)
  if (!parsed.success) return invalid()
  return forAccount(async (account) => {
    const db = database()
    const game = (await readOwnerPlay(db, account.id)).find((each) => each.entryId === parsed.data)
    if (game) await syncGames(account, game.steam)
    return { version: await readVersion(db, account.id) }
  }, true)
}

export const listMine = (source: unknown, which: unknown) => {
  const from = ready(source)
  const parsed = z.enum(itemLists).safeParse(which)
  if (!from || !parsed.success) return invalid()
  return forAccount((account) => syncFor(account.id, account).list(from, parsed.data))
}

const format = z.custom<Format>(isFormat)

const answerShape = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('pick'),
    igdbId: z.number().int().positive(),
    format: format.optional(),
  }),
  z.object({ kind: z.literal('confirm'), format }),
  z.object({ kind: z.literal('dismiss'), as: z.enum(['not_a_game', 'not_mine']) }),
  z.object({ kind: z.literal('again') }),
])

export const answerMine = (source: unknown, itemId: unknown, body: unknown) => {
  const which = ready(source)
  const id = z.string().min(1).max(64).safeParse(itemId)
  const parsed = answerShape.safeParse(body)
  if (!which || !id.success || !parsed.success) return invalid()
  return forAccount(
    (account) =>
      syncFor(account.id, account).answer(which, id.data, parsed.data, allowance(account)),
    true,
  )
}

/** Most items one answer confirms at once: a page of a list. */
export const CONFIRM_AT_ONCE = 200

const manyShape = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(CONFIRM_AT_ONCE),
  answer: z.object({ kind: z.literal('confirm'), format }),
})

export const confirmManyMine = (source: unknown, body: unknown) => {
  const which = ready(source)
  const parsed = manyShape.safeParse(body)
  if (!which || !parsed.success) return invalid()
  return forAccount(
    (account) =>
      syncFor(account.id, account).confirmMany(
        which,
        parsed.data.ids,
        parsed.data.answer.format,
        allowance(account),
      ),
    true,
  )
}

const steamApp = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .refine((app) => Number(app) < 2 ** 32)

const familyShape = z.union([
  /** The list as Save State for Windows just read it, for one Steam account. */
  z.object({
    account: z.string().regex(/^[0-9]{17}$/),
    games: z
      .array(z.object({ app: steamApp, name: z.string().trim().max(300) }))
      .max(MAX_FAMILY_GAMES),
  }),
  /** Another step of matching the list kept. */
  z.strictObject({}),
])

/** The family's list kept (ADR 015), or one step of matching it. */
export const familyMine = (source: unknown, body: unknown) => {
  const parsed = familyShape.safeParse(body)
  if (ready(source) !== 'steam' || !parsed.success) return invalid()
  return forAccount(async (account) => {
    const { family } = syncFor(account.id, account)
    if (!('games' in parsed.data)) return family.match(() => spend(account, 'match'))
    await spend(account, 'read')
    return family.record(parsed.data.account, parsed.data.games)
  }, true)
}

export const listFamilyMine = (source: unknown) => {
  if (ready(source) !== 'steam') return invalid()
  return forAccount((account) => syncFor(account.id, account).family.choices())
}

const chosenShape = z.object({ apps: z.array(steamApp).min(1).max(FAMILY_AT_ONCE) })

/** Games chosen from the family's list, onto the shelf. */
export const addFamilyMine = (source: unknown, body: unknown) => {
  const parsed = chosenShape.safeParse(body)
  if (ready(source) !== 'steam' || !parsed.success) return invalid()
  return forAccount(async (account) => {
    const put = await syncFor(account.id, account).family.add(parsed.data.apps, allowance(account))
    if (put.added > 0) askSteamAfterAdding()
    return put
  }, true)
}

export const setMyDaily = (source: unknown, body: unknown) => {
  const which = ready(source)
  const parsed = z.object({ daily: z.boolean() }).safeParse(body)
  if (!which || !parsed.success) return invalid()
  return forAccount(async (account) => {
    const sync = syncFor(account.id, account)
    await sync.linkOf(which)
    await setDaily(database(), account.id, which, parsed.data.daily)
    return sync.shown(await sync.linkOf(which))
  }, true)
}

export const unlinkMine = (source: unknown) => {
  const which = sourceParam.safeParse(source)
  if (!which.success) return invalid()
  return forAccount(async (account) => {
    // Its family's marks go with the link (ADR 015), so the library's file is made again.
    const marked = (await readLink(database(), account.id, which.data))?.familyReadAt
    await forgetLink(database(), account.id, which.data)
    if (marked) await bumpVersion(database(), account.id)
    return true
  }, true)
}

/** Links the daily sync looks at in one run. */
const DAILY_LINKS = 200

/**
 * The daily sync (ADR 003, decision 6), which Vercel starts once a day:
 * every link that asks for it, the longest unsynced first, in the order
 * `runDaily` keeps: every link read before any is finished, and
 * achievements (issue 72) last, so no link waits a day for its hours. What
 * is left waits for the next day, or for "Sync now". Returns the libraries
 * whose version moved.
 */
export const syncDaily = async (budgetMs = 240_000) => {
  const started = Date.now()
  const inTime = () => Date.now() - started < budgetMs
  const before = new Map<string, number>()
  const due = (await dueLinks(database(), DAILY_LINKS)).filter((link) => SOURCES[link.source].ready)
  const synced = await runDaily(
    due.map(({ userId, source }): DailyLink => {
      const library = syncFor(userId)
      const { step: readAchievements } = achievementsFor(userId)
      return {
        step: async (first) => {
          if (!before.has(userId)) before.set(userId, await readVersion(database(), userId))
          const step = await library.step(source, { read: first })
          return { remaining: step.remaining, problem: step.link.problem !== null }
        },
        ...(isAchievementProvider(source)
          ? {
              achievements: async () => {
                const read = await readAchievements(source)
                return { remaining: read.remaining, stop: read.problem === 'private' }
              },
            }
          : {}),
        failed: (error) => console.error('A daily sync failed', source, error),
      }
    }),
    inTime,
  )
  const changed: string[] = []
  for (const [userId, version] of before) {
    if ((await readVersion(database(), userId)) !== version) changed.push(userId)
  }
  return { synced, libraries: changed }
}
