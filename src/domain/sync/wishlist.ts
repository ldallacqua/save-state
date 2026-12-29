/**
 * A source's wishlist, brought onto the shelf's own (ADR 003). A game on it goes on the shelf as
 * one I want, on the platform and from the store it was wished on. It never touches a game that is
 * on the shelf already, whatever its status: what I set stands.
 */

/**
 * What became of a game on the source's wishlist:
 * - `new`: the store has not said what it is yet.
 * - `game`: a game, or something that may be one; matched and added in turn, or not on IGDB yet.
 * - `added`: it went on my shelf. Taken off since, it is not put back while the source lists it.
 * - `known`: it was on my shelf already.
 * - `other`: a DLC, a demo or software: nothing a shelf has.
 */
export const wishStates = ['new', 'game', 'added', 'known', 'other'] as const
export type WishState = (typeof wishStates)[number]

/** Why a wishlist could not be read, when the source's games could be. */
export const wishlistProblems = ['private', 'unreachable'] as const
export type WishlistProblem = (typeof wishlistProblems)[number]

/** A source's wishlist as the platform's card shows it. */
export type WishlistView = {
  /** Games it put on my wishlist that are still there. */
  games: number
  /** Matched, or still to be looked for, and on their way. */
  adding: number
  problem: WishlistProblem | null
}
