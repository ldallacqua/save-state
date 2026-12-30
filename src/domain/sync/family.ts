import type { Added } from '@/domain/library/adding'

/**
 * The games a Steam family shares with an account (ADR 015). Only Save State for Windows can read
 * them, with the person's own sign-in, and it sends their apps and names alone. None goes on the shelf
 * by itself: the person chooses. One on the shelf is a game I do not own: it has no copy, and the
 * family's mark until it has one or the family no longer lists it.
 */

/** Most games one list may hold. */
export const MAX_FAMILY_GAMES = 10_000
/** Games one request puts on the shelf. */
export const FAMILY_AT_ONCE = 20

/** The family's games as the platform's card shows them. */
export type FamilyView = {
  /** When Save State for Windows last sent the list. */
  readAt: number
  /** On my shelf with the family's mark. */
  onShelf: number
  /** Of those, the ones waiting for a status. */
  unsorted: number
  /** Found, and not on my shelf: to choose from. */
  toChoose: number
  /** Still to be looked for. */
  looking: number
  /** Not on IGDB, as far as was found. */
  notFound: number
}

/** A family game to choose, as the list shows it. */
export type FamilyGame = {
  app: string
  title: string
  year: number | null
  /** An image id, as `imageUrl` reads it. */
  cover: string | null
  /** For adults alone: left out on a device that hides them (spec 3.13). */
  adult?: true
}

/** One step of matching a list. The page asks for steps until nothing is left to look for. */
export type FamilyStep = {
  family: FamilyView
  /** Games still to look for: another step is worth asking for. */
  remaining: number
  /** Games whose mark this step took off: the family shares them no more. */
  unmarked: number
  version: number
}

/** What adding chosen games did. */
export type FamilyAdded = {
  added: number
  /** On the shelf already, under this version or another. */
  already: number
  /** What each one added wrote, for Undo to take back. */
  undo: Added[]
  family: FamilyView
  version: number
}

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
