import 'server-only'

import { and, eq, inArray, sql } from 'drizzle-orm'

import type { Status, SyncSource } from '@/domain/library/values'
import type { Db, Executor } from '@/server/db/client'
import {
  copies,
  entries,
  entryVersions,
  familyItems,
  games,
  platformLinks,
} from '@/server/db/schema'

/**
 * The rows of a Steam family's games (ADR 015): the list as Save State for Windows last sent it, and
 * the IGDB record each was matched to. As the sync's own rows (`memory.ts`), nothing here changes a
 * library's version: `services/sync-family.ts` raises it when a mark comes or goes.
 */

export type FamilyItem = typeof familyItems.$inferSelect

const ROWS_AT_ONCE = 100

const ofFamily = (userId: string, source: SyncSource) =>
  and(eq(familyItems.userId, userId), eq(familyItems.source, source))

const inChunks = <T>(items: readonly T[]): T[][] => {
  const out: T[][] = []
  for (let at = 0; at < items.length; at += ROWS_AT_ONCE)
    out.push(items.slice(at, at + ROWS_AT_ONCE))
  return out
}

/** By name, as a list to choose from reads. */
export const readFamilyItems = async (
  db: Executor,
  userId: string,
  source: SyncSource,
): Promise<FamilyItem[]> => {
  const rows = await db.select().from(familyItems).where(ofFamily(userId, source))
  const nameOf = (item: FamilyItem) => item.name ?? item.title
  return rows.sort(
    (a, b) =>
      nameOf(a).localeCompare(nameOf(b), 'en', { sensitivity: 'base', numeric: true }) ||
      a.storeId.localeCompare(b.storeId),
  )
}

/** The list as the family has it now: what is new to it kept, and what it dropped forgotten. */
export const recordFamily = async (
  db: Db,
  userId: string,
  source: SyncSource,
  listed: ReadonlyMap<string, string>,
  now = Date.now(),
) => {
  const before = new Map(
    (await readFamilyItems(db, userId, source)).map((item) => [item.storeId, item]),
  )
  const fresh = [...listed].filter(([storeId]) => !before.has(storeId))
  const gone = [...before.keys()].filter((storeId) => !listed.has(storeId))
  await db.batch([
    db
      .update(platformLinks)
      .set({ familyReadAt: now })
      .where(and(eq(platformLinks.userId, userId), eq(platformLinks.source, source))),
    ...inChunks(fresh).map((rows) =>
      db
        .insert(familyItems)
        .values(
          rows.map(([storeId, title]) => ({ userId, source, storeId, title, firstSeenAt: now })),
        )
        .onConflictDoNothing(),
    ),
    ...inChunks(gone).map((ids) =>
      db
        .delete(familyItems)
        .where(and(ofFamily(userId, source), inArray(familyItems.storeId, ids))),
    ),
  ])
}

export type FamilyMatch = {
  igdbId: number
  name: string
  year: number | null
  cover: string | null
  adult: boolean
}

/** The IGDB records these were matched to, and what a list shows of each. */
export const saveFamilyMatches = async (
  db: Db,
  userId: string,
  source: SyncSource,
  matches: ReadonlyMap<string, FamilyMatch>,
) => {
  for (const some of inChunks([...matches])) {
    const [first, ...rest] = some.map(([storeId, match]) =>
      db
        .update(familyItems)
        .set(match)
        .where(and(ofFamily(userId, source), eq(familyItems.storeId, storeId))),
    )
    if (first) await db.batch([first, ...rest])
  }
}

export const patchFamilyItems = async (
  db: Db,
  userId: string,
  source: SyncSource,
  storeIds: readonly string[],
  patch: { igdbId?: null; triedAt?: number; entryId?: string },
) => {
  const [first, ...rest] = inChunks(storeIds).map((ids) =>
    db
      .update(familyItems)
      .set(patch)
      .where(and(ofFamily(userId, source), inArray(familyItems.storeId, ids))),
  )
  if (first) await db.batch([first, ...rest])
}

/** What of a shelf says whether a family's game is on it: one row a version of each entry. */
export type ShelfVersion = {
  entryId: string
  igdbId: number | null
  steamAppId: string | null
  /** Archived, or private: on the shelf, though counted nowhere its account does not see it. */
  archived: boolean
  isPrivate: boolean
  status: Status
  owned: boolean
}

export const readShelfVersions = async (db: Executor, userId: string): Promise<ShelfVersion[]> => {
  const [rows, owned] = await Promise.all([
    db
      .select({
        entryId: entries.id,
        igdbId: games.igdbId,
        steamAppId: games.steamAppId,
        archivedAt: entries.archivedAt,
        isPrivate: entries.isPrivate,
        status: entries.status,
      })
      .from(entryVersions)
      .innerJoin(entries, eq(entries.id, entryVersions.entryId))
      .innerJoin(games, eq(games.id, entryVersions.gameId))
      .where(eq(entryVersions.userId, userId)),
    db
      .selectDistinct({ entryId: copies.entryId })
      .from(copies)
      .where(
        sql`${copies.entryId} in (select ${entries.id} from ${entries} where ${entries.userId} = ${userId})`,
      ),
  ])
  const mine = new Set(owned.map((row) => row.entryId))
  return rows.map(({ archivedAt, ...row }) => ({
    ...row,
    archived: archivedAt !== null,
    owned: mine.has(row.entryId),
  }))
}
