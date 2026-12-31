/**
 * The games a Steam family shares with an account (ADR 015). Only Save State for Windows can read
 * them, with the person's own sign-in, and it sends their apps and names alone. A sync puts them on
 * the shelf with the rest. One there is a game I do not own: it has no copy, and the family's mark
 * until it has one or the family no longer lists it.
 */

/** Most games one list may hold. */
export const MAX_FAMILY_GAMES = 10_000

/** What says which games of a shelf are the family's: IGDB ids, Steam apps, and entries told apart. */
export type FamilyMarks = {
  igdb: ReadonlySet<number>
  apps: ReadonlySet<string>
  entries: ReadonlySet<string>
}

export const familyMarks = (
  items: readonly { storeId: string; igdbId: number | null; entryId: string | null }[],
): FamilyMarks => ({
  igdb: new Set(items.flatMap((item) => item.igdbId ?? [])),
  apps: new Set(items.map((item) => item.storeId)),
  entries: new Set(items.flatMap((item) => item.entryId ?? [])),
})

/** Whether an entry is a game of the family's, any of its versions being on the list. */
export const isListedByFamily = (
  marks: FamilyMarks,
  entryId: string,
  versions: readonly { igdbId: number | null; steamAppId: string | null }[],
): boolean =>
  marks.entries.has(entryId) ||
  versions.some(
    (version) =>
      (version.igdbId !== null && marks.igdb.has(version.igdbId)) ||
      (version.steamAppId !== null && marks.apps.has(version.steamAppId)),
  )
