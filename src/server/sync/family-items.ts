import 'server-only'

import { and, eq, inArray, isNull, sql } from 'drizzle-orm'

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

/** What the family shares now, by name. */
export const readFamilyItems = async (
  db: Executor,
  userId: string,
  source: SyncSource,
): Promise<FamilyItem[]> => {
  const rows = await db
    .select()
    .from(familyItems)
    .where(and(ofFamily(userId, source), isNull(familyItems.goneAt)))
  return rows.sort(
    (a, b) =>
      a.title.localeCompare(b.title, 'en', { sensitivity: 'base', numeric: true }) ||
      a.storeId.localeCompare(b.storeId),
  )
}

/**
 * The list as the family has it now: what is new to it kept, and what it dropped forgotten, but for
 * one that was on the shelf. That one is remembered as gone, so if the family shares it again after I
 * took it off, it stays off.
 */
export const recordFamily = async (
  db: Db,
  userId: string,
  source: SyncSource,
  listed: ReadonlyMap<string, string>,
  now = Date.now(),
) => {
  const known = await db.select().from(familyItems).where(ofFamily(userId, source))
  const before = new Set(known.map((item) => item.storeId))
  const fresh = [...listed].filter(([storeId]) => !before.has(storeId))
  const back = known.filter((item) => item.goneAt !== null && listed.has(item.storeId))
  const gone = known.filter((item) => item.goneAt === null && !listed.has(item.storeId))
  const idsOf = (items: readonly FamilyItem[]) => inChunks(items.map((item) => item.storeId))
  const saying = (items: readonly FamilyItem[], goneAt: number | null) =>
    idsOf(items).map((ids) =>
      db
        .update(familyItems)
        .set({ goneAt })
        .where(and(ofFamily(userId, source), inArray(familyItems.storeId, ids))),
    )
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
    ...saying(back, null),
    ...saying(
      gone.filter((item) => item.placedAt !== null),
      now,
    ),
    ...idsOf(gone.filter((item) => item.placedAt === null)).map((ids) =>
      db
        .delete(familyItems)
        .where(and(ofFamily(userId, source), inArray(familyItems.storeId, ids))),
    ),
  ])
}

/** The IGDB records these were matched to. */
export const saveFamilyMatches = async (
  db: Db,
  userId: string,
  source: SyncSource,
  matches: ReadonlyMap<string, number>,
) => {
  for (const some of inChunks([...matches])) {
    const [first, ...rest] = some.map(([storeId, igdbId]) =>
      db
        .update(familyItems)
        .set({ igdbId })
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
  patch: { igdbId?: null; triedAt?: number; entryId?: string; placedAt?: number },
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
