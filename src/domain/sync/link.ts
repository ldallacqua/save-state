import type { AchievementCounts } from '@/domain/achievements/achievements'
import type { SyncSource } from '@/domain/library/values'
import type { Decision, ItemState, StoreKind } from '@/domain/sync/items'
import type { WishlistView } from '@/domain/sync/wishlist'

/**
 * An account's link to a source as the account page shows it, and what one
 * step of a sync answers. The page draws from these and nothing else.
 */

/**
 * The page a platform is linked from, which its sign-in comes back to: the
 * account page, or the page that sets a new shelf up.
 */
export const linkPages = ['account', 'start'] as const
export type LinkPage = (typeof linkPages)[number]

export const isLinkPage = (value: unknown): value is LinkPage =>
  typeof value === 'string' && (linkPages as readonly string[]).includes(value)

/**
 * Why a source's list could not be read:
 * - `private`: the account there hides its games (Steam: "Game details" is not public).
 * - `unreachable`: the source did not answer, or answered with an error.
 * - `unset`: this server has no key for the source.
 * - `signed-out`: the source ended the session its sign-in gave (Nintendo's lasts about
 *   two years, or until the person removes Shelf there): sign in again.
 */
export const linkProblems = ['private', 'unreachable', 'unset', 'signed-out'] as const
export type LinkProblem = (typeof linkProblems)[number]

export type ItemCounts = Record<ItemState, number> & {
  /** On my shelf, but no longer listed by the source. */
  notSeen: number
  /** Games it brought onto my shelf that I have not placed yet (spec 4.5). */
  unsorted: number
}

export type LinkView = {
  source: SyncSource
  externalId: string
  name: string | null
  daily: boolean
  linkedAt: number
  readAt: number | null
  syncedAt: number | null
  problem: LinkProblem | null
  counts: ItemCounts
  /** How far its achievements are read, for a source Shelf reads them from (issue 72). */
  achievements?: AchievementCounts
  /** Its wishlist, for a source Shelf reads one from. */
  wishlist?: WishlistView
  /** Its Steam family's games, once Save State for Windows has read them on any computer (ADR 015). */
  family?: { games: number; readAt: number }
}

/** A family's list read on any of my computers is good on all of them for this long (ADR 015). */
export const FAMILY_FRESH_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Whether an account's family's games are waiting for a computer to read them: never read, or not for
 * over a week. Never for an account Steam said is in no family.
 */
export const familyIsStale = (family: LinkView['family'], now: number) =>
  family === undefined || (family.games !== 0 && now - family.readAt > FAMILY_FRESH_MS)

/** One step of a sync. The page asks for steps until nothing is left to add. */
export type SyncStep = {
  link: LinkView
  /** Games I own, and those my Steam family shares, put on the shelf by this step. */
  added: number
  /** Games from the source's wishlist put on mine. */
  wishlisted: number
  /** Games that left my wishlist because the source lists them as mine now (spec 7.5). */
  bought: number
  /** Matched games still to add: another step is worth asking for. */
  remaining: number
  /** The library's version after this step, for the shelf to fetch. */
  version: number
}

/** A game the source listed, as the page's lists show it. */
export type ItemView = {
  id: string
  title: string
  storeId: string
  minutes: number
  lastPlayedAt: number | null
  lastSeenAt: number
  state: ItemState
  decision: Decision
  /** What the store says it is; null until asked. */
  kind: StoreKind | null
  /** Its game on my shelf, for a link to it. */
  onShelf?: { slug: string; title: string }
  /**
   * For a game a source saw me play: the game Shelf takes it for, which
   * waits for me to confirm it and say how I own it.
   */
  match?: ItemMatch
}

/** The game an item was matched to, as the lists show it: its cover is an address on IGDB's servers. */
export type ItemMatch = { igdbId: number; title: string; year: number | null; cover: string | null }

/**
 * How pasting the link from Nintendo's "Select this account" button went:
 * - `linked`: the account is linked, or signed in again.
 * - `not-the-link`: what was pasted is not that button's link.
 * - `another-sign-in`: the link is from another sign-in than this browser's last: sign in again.
 * - `code-refused`: Nintendo refused the link's code, good once, for a few minutes: sign in again.
 * - `unset`: this server cannot keep Nintendo's session (it has no key to seal it with).
 * - `unreachable`: Nintendo did not answer.
 */
export const nintendoLinkOutcomes = [
  'linked',
  'not-the-link',
  'another-sign-in',
  'code-refused',
  'unset',
  'unreachable',
] as const
export type NintendoLinkOutcome = (typeof nintendoLinkOutcomes)[number]

/** Which of an account's items a list shows. */
export const itemLists = ['needs-you', 'hidden', 'not-seen'] as const
export type ItemList = (typeof itemLists)[number]

/** Most items a list sends at once. */
export const MAX_LISTED = 500
