import 'server-only'

import { isNotNull } from 'drizzle-orm'

import { EROTIC } from '@/domain/igdb/game'
import { proposeGrouping } from '@/domain/library/family'
import type { SyncSource } from '@/domain/library/values'
import { familyMarks, isListedByFamily } from '@/domain/sync/family'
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
} from '@/server/sync/family-items'
import type { Link } from '@/server/sync/memory'

/**
 * The games a Steam family shares (ADR 015), as Save State for Windows sends them: part of a sync,
 * matched as it matches what I own, by store id and then by title, and put on the shelf unsorted and
 * with no copy, for they are not mine. The family's mark is never stored on a game: it is on every
 * entry the list names that has no copy, so it goes by itself when I buy the game or the family drops
 * it. A library's version is raised whenever a mark comes or goes.
 */

const SOURCE: SyncSource = 'steam'
/** Games whose store ids one step asks IGDB about: one request. */
const LOOKED_FOR_PER_STEP = 200
const TITLES_PER_STEP = 60
const ADD_PER_STEP = 20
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

/** The family's games in a source's counts. */
export type FamilyCounts = { games: number; onShelf: number; unsorted: number; adding: number }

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
  const fromSteam = async () => {
    const rows = await db
      .select({
        id: games.id,
        app: games.steamAppId,
        themes: games.themes,
        adultsOnly: games.adultsOnly,
      })
      .from(games)
      .where(isNotNull(games.steamAppId))
    return new Map(
      rows.map((row) => [
        row.app!,
        { id: row.id, adult: row.themes.includes(EROTIC) || row.adultsOnly === true },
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
    const here = items.filter(onShelf)
    const away = items.filter((item) => !onShelf(item))

    // Two of Steam's apps may be one game: it is added once.
    const listed = new Set<number>()
    const toAdd = away.filter((item) => {
      // On the shelf before and not now: I took it off, and it stays off.
      if (item.placedAt !== null) return false
      if (item.igdbId === null) return catalog.has(item.storeId)
      if (listed.has(item.igdbId)) return false
      listed.add(item.igdbId)
      return true
    })
    const unmatched = away.filter((item) => item.igdbId === null && !catalog.has(item.storeId))
    return { listed: items.length, marked, here, toAdd, unmatched, catalog }
  }
  type Stand = Awaited<ReturnType<typeof stand>>

  const dueOf = (state: Stand, now: number) =>
    state.unmatched.filter((item) => item.triedAt === null || now - item.triedAt > AGAIN_MS)

  /** Raises the library's version when a mark came or went, so its file is made again. */
  const settle = async (before: Stand, after: Stand) => {
    const same =
      before.marked.size === after.marked.size &&
      [...before.marked.keys()].every((entryId) => after.marked.has(entryId))
    if (!same) await bumpVersion(db, libraryId)
  }

  /** What the family adds to the source's own counts; nothing for an account with no list. */
  const counts = async (): Promise<FamilyCounts | undefined> => {
    if ((await linkOf(SOURCE)).familyReadAt === null) return undefined
    const state = await stand()
    const seen = [...state.marked.values()].filter(
      (entry) => !entry.archived && !(own.hidePrivate && entry.isPrivate),
    )
    return {
      games: state.listed,
      onShelf: seen.filter((entry) => entry.status !== 'wishlist').length,
      unsorted: seen.filter((entry) => entry.status === 'unsorted').length,
      adding: state.toAdd.length,
    }
  }

  /** The list as the app just read it, for the account linked and no other. */
  const record = async (
    steamId: string,
    listed: readonly { app: string; name: string }[],
    now = Date.now(),
  ) => {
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
    await settle(before, await stand())
  }

  /** The next of the list, looked for on IGDB. */
  const match = async (asked: readonly FamilyItem[], now: number) => {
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
    await saveFamilyMatches(db, libraryId, SOURCE, matched)
    const tried = [...missed.filter((item) => item.title === ''), ...titled]
    await patchFamilyItems(
      db,
      libraryId,
      SOURCE,
      tried.map((item) => item.storeId).filter((storeId) => !matched.has(storeId)),
      { triedAt: now },
    )
  }

  /** Nobody chose to show it: an adult game goes on a public shelf as private, as a sync's does. */
  const placed = (adult: boolean) => ({
    kind: 'entry' as const,
    entry: { status: 'unsorted' as const, ...(adult ? { private: true } : {}) },
  })

  /**
   * These onto the shelf. One that is on it under another version stays one game, and is remembered
   * as the family's.
   */
  const add = async (chosen: readonly FamilyItem[], catalog: Stand['catalog'], now: number) => {
    let added = 0
    for (const item of chosen) {
      if (item.igdbId !== null) continue
      const held = catalog.get(item.storeId)!
      await addStored(db, libraryId, held.id, placed(held.adult), now)
      added += 1
    }
    const known = chosen.filter((item) => item.igdbId !== null)
    if (known.length === 0) return added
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
      const proposal = proposeGrouping({ igdbId, lineage }, await readLinkedMembers(db, libraryId))
      if (proposal.action === 'already' || proposal.action === 'join') {
        await patchFamilyItems(db, libraryId, SOURCE, [item.storeId], {
          entryId: proposal.entryId,
        })
        continue
      }
      const art = fetched.art.get(igdbId)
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
      )
      added += 1
    }
    return added
  }

  /** One step of a sync's: the next of the list looked for, and the next of those found added. */
  const step = async (
    allow?: (games: number) => Promise<void>,
    now = Date.now(),
  ): Promise<{ added: number; remaining: number }> => {
    if ((await linkOf(SOURCE)).familyReadAt === null) return { added: 0, remaining: 0 }
    const before = await stand()
    const asked = dueOf(before, now).slice(0, LOOKED_FOR_PER_STEP)
    if (asked.length > 0) await match(asked, now)
    const found = asked.length > 0 ? await stand() : before
    const chosen = found.toAdd.slice(0, ADD_PER_STEP)
    if (chosen.length > 0) await allow?.(chosen.length)
    const added = chosen.length > 0 ? await add(chosen, found.catalog, now) : 0
    const after = chosen.length > 0 ? await stand() : found
    // Remembered as it stands on the shelf, so one I take off later is not brought back.
    await patchFamilyItems(
      db,
      libraryId,
      SOURCE,
      after.here.filter((item) => item.placedAt === null).map((item) => item.storeId),
      { placedAt: now },
    )
    // Each game added raised it; one only marked did not.
    if (added === 0) await settle(before, after)
    return { added, remaining: dueOf(after, now).length + after.toAdd.length }
  }

  return { counts, record, step }
}
