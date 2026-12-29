import { and, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import type { Status } from '@/domain/library/values'
import type { Db } from '@/server/db/client'
import { copies, entries, entryVersions, games, wishlistItems } from '@/server/db/schema'
import { createIgdbApi } from '@/server/igdb/api'
import { createIgdbClient, memoryTokenStore } from '@/server/igdb/client'
import {
  createEntry,
  readVersion,
  removeEntry,
  removeEntryForUndo,
  restoreEntry,
  updateEntry,
} from '@/server/library/store'
import { createHandlers, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } from '@/server/mocks/handlers'
import { MOCK_STEAM } from '@/server/mocks/owner'
import { createSteamHandlers, newSteamMockState } from '@/server/mocks/steam'
import { loadFixtures } from '@/server/seed/fixtures'
import { forgetLink, saveLink } from '@/server/sync/memory'
import { createNintendo } from '@/server/sync/nintendo'
import { createSteam } from '@/server/sync/steam'
import { createTestAccount, createTestDatabase } from '@/test/database'
import { network } from '@/test/network'

import { createSync } from './sync'

/** The wishlist of the made-up Steam account, onto a shelf's own (ADR 003). */

const api = createIgdbApi(
  createIgdbClient({
    credentials: () => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }),
    tokens: memoryTokenStore(),
    perSecond: 100_000,
    sleep: async () => undefined,
  }),
)
const PC = 6
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const NOW = 1_762_000_000_000

/** On the wishlist in `fixtures/steam/wishlist.json`: by their app, and Sea of Thieves by title. */
const RIFT_APART = { app: 1895880, igdb: 134582 }
const ORI = { app: 1057090, igdb: 37001 }
const HALO_INFINITE = { app: 1240440, igdb: 103281 }
const SEA_OF_THIEVES = { app: 9900002, igdb: 11137 }
/** And what no shelf gets: no store page, not on IGDB, and a DLC. */
const NO_PAGE = '9900003'
const NOT_ON_IGDB = '2000001'
const DLC = '2000004'
/** Owned by the account, and on IGDB. */
const PORTAL = { app: 52003, igdb: 71 }

let db: Db
let me: string
let steamState: ReturnType<typeof newSteamMockState>
let sync: ReturnType<typeof createSync>

const syncAll = async (now = NOW) => {
  const library = sync(me)
  let step = await library.step('steam', { read: true }, now)
  const sum = { wishlisted: step.wishlisted, bought: step.bought, added: step.added }
  for (let i = 0; i < 20 && step.remaining > 0; i += 1) {
    step = await library.step('steam', {}, now)
    sum.wishlisted += step.wishlisted
    sum.bought += step.bought
    sum.added += step.added
  }
  return { ...step, ...sum }
}

const entryOf = async (igdbId: number) => {
  const [row] = await db
    .select({ entry: entries })
    .from(entries)
    .innerJoin(entryVersions, eq(entryVersions.entryId, entries.id))
    .innerJoin(games, eq(games.id, entryVersions.gameId))
    .where(and(eq(entries.userId, me), eq(games.igdbId, igdbId)))
  return row?.entry
}

const wishes = async () =>
  new Map(
    (await db.select().from(wishlistItems).where(eq(wishlistItems.userId, me))).map((wish) => [
      wish.storeId,
      wish,
    ]),
  )

const copiesOf = (entryId: string) => db.select().from(copies).where(eq(copies.entryId, entryId))

/** A fixture game of mine, added by hand from the catalog the sample library stored. */
const onShelf = async (igdbId: number, status: Status, owned = false) => {
  const [game] = await db.select({ id: games.id }).from(games).where(eq(games.igdbId, igdbId))
  return createEntry(db, me, {
    primaryGameId: game!.id,
    status,
    ...(status === 'wishlist' ? { wanted: [PC], wantedStores: ['steam' as const] } : {}),
    ...(owned ? { copies: [{ platformId: PC, format: 'digital' as const }] } : {}),
  })
}

beforeEach(async () => {
  steamState = newSteamMockState()
  network.use(...createHandlers(loadFixtures()), ...createSteamHandlers(steamState))
  db = await createTestDatabase('default')
  sync = createSync({
    db,
    igdb: api,
    readArt: async () => undefined,
    steam: createSteam({ key: () => MOCK_STEAM.key }),
    nintendo: createNintendo(),
  })
  me = await createTestAccount(db, 'player')
  await saveLink(db, me, 'steam', { externalId: MOCK_STEAM.steamId })
})

describe('a Steam wishlist', () => {
  it('comes onto mine, wanted on a PC from Steam, with no copy', async () => {
    const step = await syncAll()
    expect(step.wishlisted).toBe(4)
    expect(step.remaining).toBe(0)
    expect(step.link.wishlist).toEqual({ games: 4, adding: 0, problem: null })
    for (const { igdb } of [RIFT_APART, ORI, HALO_INFINITE, SEA_OF_THIEVES]) {
      const entry = await entryOf(igdb)
      expect(entry).toMatchObject({
        status: 'wishlist',
        wanted: [PC],
        wantedStores: ['steam'],
        isPrivate: false,
      })
      expect(await copiesOf(entry!.id)).toEqual([])
    }
  })

  it('leaves out a DLC, and what neither IGDB nor the store can name', async () => {
    await syncAll()
    const known = await wishes()
    expect(known.get(DLC)?.state).toBe('other')
    expect(known.get(NO_PAGE)).toMatchObject({ state: 'game', igdbId: null, triedAt: NOW })
    expect(known.get(NOT_ON_IGDB)).toMatchObject({ state: 'game', igdbId: null, triedAt: NOW })
  })

  it('changes nothing on the next sync, nor asks about the same games again', async () => {
    await syncAll()
    const version = await readVersion(db, me)
    steamState.asked.length = 0
    const step = await syncAll(NOW + HOUR)
    expect(step).toMatchObject({ wishlisted: 0, bought: 0, added: 0 })
    expect(await readVersion(db, me)).toBe(version)
    expect(steamState.asked.filter((path) => path.includes('GetItems'))).toEqual([])
  })

  it('stays as I set it for a game on my shelf already', async () => {
    const backlog = await onShelf(ORI.igdb, 'backlog')
    const wanted = await onShelf(RIFT_APART.igdb, 'wishlist')
    await updateEntry(db, me, wanted, { wanted: [167] })
    const step = await syncAll()
    expect(step.wishlisted).toBe(2)
    expect((await entryOf(ORI.igdb))!).toMatchObject({ id: backlog, status: 'backlog' })
    expect((await entryOf(RIFT_APART.igdb))!).toMatchObject({ id: wanted, wanted: [167] })
    expect((await wishes()).get(String(ORI.app))?.state).toBe('known')
  })

  it('never puts back a game I took off my shelf while Steam still lists it', async () => {
    await syncAll()
    await removeEntry(db, me, (await entryOf(ORI.igdb))!.id)
    const step = await syncAll(NOW + DAY)
    expect(await entryOf(ORI.igdb)).toBeUndefined()
    expect(step.link.wishlist?.games).toBe(3)
  })

  it('counts a game again once Undo puts it back', async () => {
    await syncAll()
    await restoreEntry(db, me, await removeEntryForUndo(db, me, (await entryOf(ORI.igdb))!.id))
    expect((await syncAll(NOW + DAY)).link.wishlist?.games).toBe(4)
  })

  it('keeps a game Steam’s wishlist drops, and takes it as new if it is wished for again', async () => {
    await syncAll()
    steamState.wishlist = []
    await syncAll(NOW + DAY)
    expect((await wishes()).size).toBe(0)
    expect((await entryOf(ORI.igdb))?.status).toBe('wishlist')

    await removeEntry(db, me, (await entryOf(ORI.igdb))!.id)
    steamState.wishlist = [ORI.app]
    expect((await syncAll(NOW + 2 * DAY)).wishlisted).toBe(1)
    expect((await entryOf(ORI.igdb))?.status).toBe('wishlist')
  })

  it.each(['private', 'failing'] as const)(
    'says so when it is %s, still brings what I own, and forgets nothing',
    async (how) => {
      await syncAll()
      steamState.wishlist = how
      const step = await syncAll(NOW + DAY)
      expect(step.link.problem).toBeNull()
      expect(step.link.wishlist).toEqual({
        games: 4,
        adding: 0,
        problem: how === 'private' ? 'private' : 'unreachable',
      })
      expect((await wishes()).size).toBe(7)

      steamState.wishlist = undefined
      expect((await syncAll(NOW + 2 * DAY)).link.wishlist?.problem).toBeNull()
    },
  )

  it('is forgotten with the link, and with another account’s, and its games stay', async () => {
    await syncAll()
    await saveLink(db, me, 'steam', { externalId: MOCK_STEAM.privateSteamId })
    expect((await wishes()).size).toBe(0)
    await saveLink(db, me, 'steam', { externalId: MOCK_STEAM.steamId })
    await syncAll(NOW + DAY)
    await forgetLink(db, me, 'steam')
    expect((await wishes()).size).toBe(0)
    expect((await entryOf(ORI.igdb))?.status).toBe('wishlist')
  })

  it('is asked of the account’s fair use, as games I own are', async () => {
    const asked: number[] = []
    const allow = async (count: number) => void asked.push(count)
    let step = await sync(me).step('steam', { read: true, allow }, NOW)
    while (step.remaining > 0) step = await sync(me).step('steam', { allow }, NOW)
    // 25 games I own, twenty a step, then the four wished for.
    expect(asked).toEqual([20, 5, 4])
  })
})

describe('a game I wished for and bought on Steam', () => {
  it('leaves the wishlist for the games to place, with its copy (spec 7.5)', async () => {
    const wished = await onShelf(PORTAL.igdb, 'wishlist')
    const step = await syncAll()
    expect(step.bought).toBe(1)
    // Told once: it is not among the games that came in too.
    expect(step.added).toBe(step.link.counts['on-shelf'] - 1)
    expect((await entryOf(PORTAL.igdb))!).toMatchObject({
      id: wished,
      status: 'unsorted',
      wanted: null,
      wantedStores: null,
    })
    expect(await copiesOf(wished)).toEqual([
      expect.objectContaining({ platformId: PC, format: 'digital' }),
    ])
    expect(step.link.counts.unsorted).toBeGreaterThan(0)
  })

  it('leaves it too when an earlier sync had left it there with its copy', async () => {
    await syncAll()
    const { id } = (await entryOf(PORTAL.igdb))!
    // As syncs before this one left it: on the wishlist, and owned.
    await db
      .update(entries)
      .set({ status: 'wishlist', wanted: [PC] })
      .where(eq(entries.id, id))
    const version = await readVersion(db, me)
    expect((await syncAll(NOW + DAY)).bought).toBe(1)
    expect((await entryOf(PORTAL.igdb))!).toMatchObject({ status: 'unsorted', wanted: null })
    expect(await readVersion(db, me)).toBeGreaterThan(version)
  })

  it('leaves alone where I placed a game that was not on the wishlist', async () => {
    await onShelf(PORTAL.igdb, 'completed')
    expect((await syncAll()).bought).toBe(0)
    expect((await entryOf(PORTAL.igdb))?.status).toBe('completed')
  })
})
