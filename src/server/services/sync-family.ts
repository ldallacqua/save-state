import 'server-only'

import { isNotNull } from 'drizzle-orm'

import { EROTIC } from '@/domain/igdb/game'
import type { Added } from '@/domain/library/adding'
import { proposeGrouping } from '@/domain/library/family'
import type { SyncSource } from '@/domain/library/values'
import {
  FAMILY_AT_ONCE,
  familyMarks,
  isListedByFamily,
  type FamilyAdded,
  type FamilyGame,
  type FamilyStep,
  type FamilyView,
} from '@/domain/sync/family'
import { chooseByStoreId } from '@/domain/sync/ladder'
import { platformsFor } from '@/domain/sync/sources'
import type { Db } from '@/server/db/client'
import { games } from '@/server/db/schema'
import type { IgdbApi } from '@/server/igdb/api'
import {
  addFromIgdb,
  addStored,
  bumpVersion,
  LibraryError,
  readLinkedMembers,
  readVersion,
} from '@/server/library/store'
import type { Records } from '@/server/services/igdb-records'
import type { Own } from '@/server/sync/achievements'
import {
  patchFamilyItems,
  readFamilyItems,
  readShelfVersions,
  recordFamily,
  saveFamilyMatches,
  type FamilyItem,
  type FamilyMatch,
} from '@/server/sync/family-items'
import type { Link } from '@/server/sync/memory'

/**
 * The games a Steam family shares (ADR 015), as Save State for Windows sends them: matched as the
 * sync matches what I own, by store id and then by title, and then only listed, to choose from. One
 * chosen goes on the shelf unsorted and with no copy, for it is not mine. The family's mark is never
 * stored on a game: it is on every entry the list names that has no copy, so it goes by itself when I
 * buy the game or the family drops it. A library's version is raised whenever a mark comes or goes.
 */

const SOURCE: SyncSource = 'steam'
/** Games whose store ids one step asks IGDB about: one request. */
const LOOKED_FOR_PER_STEP = 200
const TITLES_PER_STEP = 60
/** One IGDB had no game for is looked for again after this long. */
const AGAIN_MS = 7 * 24 * 60 * 60 * 1000

type Titles = (
  queries: readonly { title: string; platforms: readonly number[] }[],
) => Promise<(number | undefined)[]>

export type FamilyDeps = {
  db: Db
  api: IgdbApi
  records: Records
  libraryId: string
  own: Own
  byTitles: Titles
  linkOf: (source: SyncSource) => Promise<Link>
}

type CatalogGame = {
  id: string
  app: string
  title: string
  year: number | null
  cover: string | null
  adult: boolean
}

export const createFamily = ({
  db,
  api,
  records,
  libraryId,
  own,
  byTitles,
  linkOf,
}: FamilyDeps) => {
  /** The games IGDB does not have, read from Steam's own page (ADR 006), by their app. */
  const fromSteam = async (): Promise<Map<string, CatalogGame>> => {
    const rows = await db
      .select({
        id: games.id,
        app: games.steamAppId,
        title: games.title,
        year: games.year,
        cover: games.cover,
        steamCover: games.steamCover,
        themes: games.themes,
        adultsOnly: games.adultsOnly,
      })
      .from(games)
      .where(isNotNull(games.steamAppId))
    return new Map(
      rows.map((row) => [
        row.app!,
        {
          id: row.id,
          app: row.app!,
          title: row.title,
          year: row.year,
          cover: (row.cover ?? row.steamCover)?.id ?? null,
          adult: row.themes.includes(EROTIC) || row.adultsOnly === true,
        },
      ]),
    )
  }

  /** The list and the shelf, side by side: what every answer here is read from. */
  const stand = async () => {
    const [items, versions, catalog] = await Promise.all([
      readFamilyItems(db, libraryId, SOURCE),
      readShelfVersions(db, libraryId),
      fromSteam(),
    ])
    const marks = familyMarks(items)
    const marked = new Map<string, (typeof versions)[number]>()
    for (const version of versions) {
      if (!version.owned && isListedByFamily(marks, version.entryId, [version])) {
        marked.set(version.entryId, version)
      }
    }
    const entriesHere = new Set(versions.map((version) => version.entryId))
    const igdbHere = new Set(versions.flatMap((version) => version.igdbId ?? []))
    const appsHere = new Set(versions.flatMap((version) => version.steamAppId ?? []))
    const onShelf = (item: FamilyItem) =>
      (item.entryId !== null && entriesHere.has(item.entryId)) ||
      (item.igdbId !== null && igdbHere.has(item.igdbId)) ||
      appsHere.has(item.storeId)

    // Two of Steam's apps may be one game: it is listed once.
    const listed = new Set<number>()
    const choices: FamilyGame[] = []
    for (const item of items) {
      if (onShelf(item)) continue
      const held = catalog.get(item.storeId)
      if (item.igdbId !== null) {
        if (listed.has(item.igdbId)) continue
        listed.add(item.igdbId)
      } else if (!held) continue
      if (own.hidePrivate && (item.adult || held?.adult)) continue
      choices.push({
        app: item.storeId,
        title: item.name ?? held?.title ?? item.title,
        year: item.year ?? held?.year ?? null,
        cover: item.cover ?? held?.cover ?? null,
        ...(item.adult || held?.adult ? { adult: true as const } : {}),
      })
    }
    const unmatched = items.filter(
      (item) => item.igdbId === null && !catalog.has(item.storeId) && !onShelf(item),
    )
    return { items, marked, choices, unmatched, catalog }
  }
  type Stand = Awaited<ReturnType<typeof stand>>

  const viewOf = (now: Stand, readAt: number): FamilyView => {
    const seen = [...now.marked.values()].filter(
      (entry) => !entry.archived && !(own.hidePrivate && entry.isPrivate),
    )
    return {
      readAt,
      onShelf: seen.length,
      unsorted: seen.filter((entry) => entry.status === 'unsorted').length,
      toChoose: now.choices.length,
      looking: now.unmatched.filter((item) => item.triedAt === null).length,
      notFound: now.unmatched.filter((item) => item.triedAt !== null).length,
    }
  }

  const dueOf = (state: Stand, now: number) =>
    state.unmatched.filter((item) => item.triedAt === null || now - item.triedAt > AGAIN_MS)

  const unmarkedOf = (before: Stand, after: Stand) =>
    [...before.marked.keys()].filter((entryId) => !after.marked.has(entryId)).length

  /** Raises the library's version when a mark came or went, so its file is made again. */
  const settle = async (before: Stand, after: Stand) => {
    const same =
      before.marked.size === after.marked.size &&
      [...before.marked.keys()].every((entryId) => after.marked.has(entryId))
    if (!same) await bumpVersion(db, libraryId)
  }

  const read = async () => {
    const { familyReadAt } = await linkOf(SOURCE)
    if (familyReadAt === null) return undefined
    return { readAt: familyReadAt, state: await stand() }
  }

  /** The card's figures, for an account whose list was sent; nothing for any other. */
  const view = async (): Promise<FamilyView | undefined> => {
    const found = await read()
    return found && viewOf(found.state, found.readAt)
  }

  /** The games to choose from, by name. */
  const choices = async (): Promise<FamilyGame[]> => (await read())?.state.choices ?? []

  /** The list as the app just read it, for the account linked and no other. */
  const record = async (
    steamId: string,
    listed: readonly { app: string; name: string }[],
    now = Date.now(),
  ): Promise<FamilyStep> => {
    const link = await linkOf(SOURCE)
    if (link.externalId !== steamId) {
      throw new LibraryError('conflict', 'That list is another Steam account’s')
    }
    const before = await stand()
    await recordFamily(
      db,
      libraryId,
      SOURCE,
      new Map(listed.map((game) => [game.app, game.name])),
      now,
    )
    const after = await stand()
    await settle(before, after)
    return {
      family: viewOf(after, now),
      remaining: dueOf(after, now).length,
      unmarked: unmarkedOf(before, after),
      version: await readVersion(db, libraryId),
    }
  }

  /** What each matched game shows in the list, and whether it is for adults. */
  const described = async (matched: ReadonlyMap<string, number>) => {
    const found = new Map(
      (await api.games([...new Set(matched.values())])).map((game) => [game.id, game]),
    )
    const out = new Map<string, FamilyMatch>()
    for (const [storeId, igdbId] of matched) {
      const game = found.get(igdbId)
      if (!game) continue
      out.set(storeId, {
        igdbId,
        name: game.name,
        year: game.first_release_date
          ? new Date(game.first_release_date * 1000).getUTCFullYear()
          : null,
        cover: game.cover?.image_id ?? null,
        adult: (game.themes ?? []).includes(EROTIC),
      })
    }
    return out
  }

  /** One step of matching the list with IGDB. */
  const match = async (allow?: () => Promise<void>, now = Date.now()): Promise<FamilyStep> => {
    const found = await read()
    if (!found) throw new LibraryError('not-found', 'No family list was sent for this shelf')
    const asked = dueOf(found.state, now).slice(0, LOOKED_FOR_PER_STEP)
    let state = found.state
    if (asked.length > 0) {
      await allow?.()
      const byStore = await api.byStoreIds(
        'steam',
        asked.map((item) => item.storeId),
      )
      const matched = new Map<string, number>()
      for (const { storeId } of asked) {
        const igdbId = chooseByStoreId(byStore.get(storeId) ?? [])
        if (igdbId !== undefined) matched.set(storeId, igdbId)
      }
      const missed = asked.filter((item) => !matched.has(item.storeId))
      const titled = missed.filter((item) => item.title !== '').slice(0, TITLES_PER_STEP)
      const byTitle =
        titled.length > 0
          ? await byTitles(
              titled.map((item) => ({ title: item.title, platforms: platformsFor(SOURCE, null) })),
            )
          : []
      titled.forEach((item, at) => {
        const igdbId = byTitle[at]
        if (igdbId !== undefined) matched.set(item.storeId, igdbId)
      })
      const matches = await described(matched)
      await saveFamilyMatches(db, libraryId, SOURCE, matches)
      const tried = new Set([
        ...missed.filter((item) => item.title === '').map((item) => item.storeId),
        ...titled.map((item) => item.storeId),
        // IGDB named a record it no longer gives.
        ...matched.keys(),
      ])
      await patchFamilyItems(
        db,
        libraryId,
        SOURCE,
        [...tried].filter((storeId) => !matches.has(storeId)),
        { triedAt: now },
      )
      state = await stand()
      await settle(found.state, state)
    }
    return {
      family: viewOf(state, found.readAt),
      remaining: dueOf(state, now).length,
      unmarked: unmarkedOf(found.state, state),
      version: await readVersion(db, libraryId),
    }
  }

  /** Nobody chose to show it: an adult game goes on a public shelf as private, as a sync's does. */
  const placed = (adult: boolean) => ({
    kind: 'entry' as const,
    entry: { status: 'unsorted' as const, ...(adult ? { private: true } : {}) },
  })

  /**
   * Games chosen from the list, onto the shelf. One that is on it under another version stays one
   * game, and is remembered as the family's.
   */
  const add = async (
    apps: readonly string[],
    allow?: (games: number) => Promise<void>,
    now = Date.now(),
  ): Promise<FamilyAdded> => {
    const found = await read()
    if (!found) throw new LibraryError('not-found', 'No family list was sent for this shelf')
    const { items, choices: offered, catalog } = found.state
    const wanted = new Set(apps.slice(0, FAMILY_AT_ONCE))
    const open = new Set(offered.map((game) => game.app))
    const chosen = items.filter((item) => wanted.has(item.storeId) && open.has(item.storeId))
    let already = wanted.size - chosen.length
    const undo: Added[] = []
    if (chosen.length > 0) await allow?.(chosen.length)

    for (const item of chosen) {
      if (item.igdbId !== null) continue
      const held = catalog.get(item.storeId)!
      undo.push(await addStored(db, libraryId, held.id, placed(held.adult), now))
    }

    const known = chosen.filter((item) => item.igdbId !== null)
    if (known.length > 0) {
      const fetched = await records.fetchRecords(known.map((item) => item.igdbId!))
      for (const item of known) {
        const igdbId = item.igdbId!
        const data = fetched.data.get(igdbId)
        if (!data) {
          // IGDB no longer has the record: looked for again in a while.
          await patchFamilyItems(db, libraryId, SOURCE, [item.storeId], {
            igdbId: null,
            triedAt: now,
          })
          continue
        }
        const lineage = fetched.lineages.get(igdbId) ?? []
        const proposal = proposeGrouping(
          { igdbId, lineage },
          await readLinkedMembers(db, libraryId),
        )
        if (proposal.action === 'already' || proposal.action === 'join') {
          await patchFamilyItems(db, libraryId, SOURCE, [item.storeId], {
            entryId: proposal.entryId,
          })
          already += 1
          continue
        }
        const art = fetched.art.get(igdbId)
        undo.push(
          await addFromIgdb(
            db,
            libraryId,
            {
              data,
              lineage,
              ...(art ? { art } : {}),
              names: records.namesOf(data, fetched.names),
              platforms: data.platforms.flatMap((id) => fetched.all.get(id) ?? []),
            },
            placed(data.themes.includes(EROTIC) || data.adultsOnly === true),
            now,
          ),
        )
      }
    }
    const after = await stand()
    // Each game added raised it; one only marked did not.
    if (undo.length === 0) await settle(found.state, after)
    return {
      added: undo.length,
      already,
      undo,
      family: viewOf(after, found.readAt),
      version: await readVersion(db, libraryId),
    }
  }

  return { view, choices, record, match, add }
}
