import 'server-only'

import { eq } from 'drizzle-orm'
import { revalidateTag } from 'next/cache'

import { database, type Db } from '@/server/db/client'
import { users } from '@/server/db/schema'
import { readSteamPrivacy } from '@/server/library/read'
import {
  bumpVersion,
  noteSteamHidden,
  readSteamHidden,
  readSteamPrivateApps,
  readVersion,
  takeSteamMarks,
  type HiddenReason,
} from '@/server/library/store'
import { forPlugin } from '@/server/services/steam-scores'
import { libraryTag, shelvesTag } from '@/server/services/tags'

/**
 * Private games between Steam and one library (ADR 013): what happens on one side happens on the
 * other. A game hidden in Steam becomes private here, and one private here is hidden there. A
 * computer makes one public only when the person unmarked it there just now, and only one that
 * Steam had made private: a list of what it hides, however old, never does. Hiding and showing are
 * the account's one state, wherever they are asked for.
 *
 * Archived games are told apart: one is out of sight in Steam for as long as it is archived, whether
 * private games are being hidden or not.
 */

/** Whether the account hides its private games from itself, and when it last asked for that everywhere. */
export type Hiding = { hide: boolean; hiddenAt: number | null }

/** What a computer's Steam sends, by Steam app id. */
export type SteamNews = {
  /** Hidden there now, each heard once. */
  apps?: readonly string[]
  /** Marked private there just now. */
  marked?: readonly string[]
  /** No longer marked private there, just now. */
  unmarked?: readonly string[]
  /** Put in Steam's Hidden by hand. */
  archived?: readonly string[]
  /** Hide everywhere, or show everywhere. */
  hide?: boolean
  /** With `hide: false`, the `hiddenAt` the computer knew: hidden again since, it stays hidden. */
  seen?: number | null
}

/** What the plugin puts in Steam's Hidden, and what it took out. */
export type HiddenNotes = { put: Readonly<Record<string, HiddenReason>>; took: readonly string[] }

/** In one order whatever the database's, so that two reads compare. */
const inOrder = (apps: Iterable<string>) => [...apps].sort((a, b) => Number(a) - Number(b))

export const createSteamPrivate = (db: Db, libraryId: string) => {
  const hiding = async (): Promise<Hiding> => {
    const [account] = await db
      .select({ hide: users.hidePrivate, hiddenAt: users.hiddenAt })
      .from(users)
      .where(eq(users.id, libraryId))
      .limit(1)
    return account ?? { hide: false, hiddenAt: null }
  }

  /**
   * Every private app, every archived one, and every one Steam said was hidden and that is public
   * here since: shown there too. All null when the library has not changed since version `known`.
   */
  const read = async (
    known?: number,
  ): Promise<
    Hiding & {
      version: number
      apps: string[] | null
      archived: string[] | null
      shown: string[] | null
    }
  > => {
    // The version first: a change made in between is read twice, never missed.
    const version = await readVersion(db, libraryId)
    const now = await hiding()
    if (version === known) return { version, ...now, apps: null, archived: null, shown: null }
    const games = await readSteamPrivacy(db, libraryId)
    const heard = await readSteamPrivateApps(db, libraryId)
    const apps = new Set(heard.filter((each) => each.waiting).map((each) => each.app))
    const archived = new Set<string>()
    for (const [app, game] of games) {
      if (game.private) apps.add(app)
      if (game.archived) archived.add(app)
    }
    const shown = heard.flatMap(({ app }) => (games.get(app)?.private === false ? [app] : []))
    return {
      version,
      ...now,
      apps: inOrder(apps),
      archived: inOrder(archived),
      shown: inOrder(shown),
    }
  }

  /** Takes what a computer's Steam says, and hides or shows everywhere when asked. */
  const take = async (
    { apps = [], marked = [], unmarked = [], archived = [], hide, seen = null }: SteamNews,
    now = Date.now(),
  ): Promise<Hiding & { changed: boolean }> => {
    let changed = false
    if (apps.length + marked.length + unmarked.length + archived.length > 0) {
      const games = await readSteamPrivacy(db, libraryId)
      const known = (list: readonly string[]) =>
        list.map((app) => ({ app, entryIds: games.get(app)?.entryIds ?? [] }))
      // A game with another app still hidden there stays private.
      const off = new Set(unmarked)
      const kept = new Set(
        (await readSteamPrivateApps(db, libraryId))
          .filter(({ app }) => !off.has(app))
          .flatMap(({ app }) => games.get(app)?.entryIds ?? []),
      )
      const { before, after } = await takeSteamMarks(
        db,
        libraryId,
        {
          listed: known(apps),
          marked: known(marked),
          unmarked: known(unmarked).map(({ app, entryIds }) => ({
            app,
            entryIds: entryIds.filter((id) => !kept.has(id)),
          })),
          archived: known(archived),
        },
        now,
      )
      changed = after !== before
    }
    if (hide !== undefined) {
      const done = await db.transaction(async (tx) => {
        const [account] = await tx
          .select({ hide: users.hidePrivate, hiddenAt: users.hiddenAt })
          .from(users)
          .where(eq(users.id, libraryId))
          .limit(1)
        // Late, a computer's "show" never undoes a "hide" it had not heard of.
        if (!account || (!hide && (!account.hide || account.hiddenAt !== seen))) return false
        await tx
          .update(users)
          .set(hide ? { hidePrivate: true, hiddenAt: now } : { hidePrivate: false })
          .where(eq(users.id, libraryId))
        await bumpVersion(tx, libraryId)
        return true
      })
      changed ||= done
    }
    return { ...(await hiding()), changed }
  }

  /** What the plugin put in this Steam user's Hidden, by app, for any of its computers to take out. */
  const hidden = async (steamUser: string): Promise<Record<string, HiddenReason>> =>
    Object.fromEntries(
      (await readSteamHidden(db, libraryId, steamUser)).map(({ app, reason }) => [app, reason]),
    )

  const note = async (steamUser: string, { put, took }: HiddenNotes, now = Date.now()) => {
    await noteSteamHidden(
      db,
      libraryId,
      steamUser,
      { put: new Map(Object.entries(put)), took },
      now,
    )
    return hidden(steamUser)
  }

  return { read, take, hidden, note }
}

export const readPrivateForSteam = (request: Request, known: number | undefined) =>
  forPlugin(
    request,
    async ({ accountId, bothWays }) => ({
      ...(await createSteamPrivate(database(), accountId).read(known)),
      bothWays,
    }),
    { privateGames: true },
  )

export const takePrivateFromSteam = (request: Request, news: SteamNews) =>
  forPlugin(
    request,
    async ({ accountId }) => {
      const { changed, ...now } = await createSteamPrivate(database(), accountId).take(news)
      if (changed) {
        revalidateTag(libraryTag(accountId), { expire: 0 })
        revalidateTag(shelvesTag(accountId), { expire: 0 })
      }
      return now
    },
    {
      writes: true,
      privateGames: true,
      // Hiding and a list of what is hidden are what a computer allowed before both ways may send.
      bothWays:
        news.hide === false ||
        [news.marked, news.unmarked, news.archived].some((apps) => (apps?.length ?? 0) > 0),
    },
  )

/** Nothing on the site shows these notes, so no page changes with them. */
export const noteHiddenFromSteam = (request: Request, steamUser: string, notes: HiddenNotes) =>
  forPlugin(
    request,
    async ({ accountId }) => ({
      hidden: await createSteamPrivate(database(), accountId).note(steamUser, notes),
    }),
    { writes: true, privateGames: true, bothWays: true },
  )
