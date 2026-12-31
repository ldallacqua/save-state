import { and, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import type { Db } from '@/server/db/client'
import { copies, entries, entryVersions, familyItems, games } from '@/server/db/schema'
import { createIgdbApi } from '@/server/igdb/api'
import { createIgdbClient, memoryTokenStore } from '@/server/igdb/client'
import { readLibrary, readOwnerGame, readUnsorted } from '@/server/library/read'
import { addCopy, createEntry, readVersion, removeEntry } from '@/server/library/store'
import { createHandlers, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } from '@/server/mocks/handlers'
import { MOCK_STEAM } from '@/server/mocks/owner'
import { createSteamHandlers, newSteamMockState } from '@/server/mocks/steam'
import { loadFixtures } from '@/server/seed/fixtures'
import { createAdding } from '@/server/services/adding'
import { forgetLink, saveLink } from '@/server/sync/memory'
import { createNintendo } from '@/server/sync/nintendo'
import { createSteam } from '@/server/sync/steam'
import { createTestAccount, createTestDatabase } from '@/test/database'
import { network } from '@/test/network'

import { createSync } from './sync'

/** The games of a made-up Steam family, sent as Save State for Windows sends them (ADR 015). */

const api = createIgdbApi(
  createIgdbClient({
    credentials: () => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }),
    tokens: memoryTokenStore(),
    perSecond: 100_000,
    sleep: async () => undefined,
  }),
)
const PC = 6
const DAY = 24 * 60 * 60 * 1000
const NOW = 1_762_000_000_000

/** Known to IGDB by their app, and Sea of Thieves by its title alone. */
const RIFT_APART = { app: '1895880', name: 'Ratchet & Clank: Rift Apart', igdb: 134582 }
const ORI = { app: '1057090', name: 'Ori and the Will of the Wisps', igdb: 37001 }
const SEA_OF_THIEVES = { app: '9900002', name: 'Sea of Thieves', igdb: 11137 }
const NOT_ON_IGDB = { app: '2000001', name: 'A Game Nobody Wrote Down' }
const ALL = [RIFT_APART, ORI, SEA_OF_THIEVES, NOT_ON_IGDB]

let db: Db
let me: string
let sync: ReturnType<typeof createSync>
let steamState: ReturnType<typeof newSteamMockState>

const family = () => sync(me).family
const sent = (list: readonly { app: string; name: string }[]) =>
  list.map(({ app, name }) => ({ app, name }))

/** The list sent, then a sync's steps until nothing is left: how many games went on the shelf. */
const send = async (list: readonly { app: string; name: string }[] = ALL, now = NOW) => {
  await family().record(MOCK_STEAM.steamId, sent(list), now)
  return bring(now)
}

const bring = async (now = NOW) => {
  let added = 0
  for (let i = 0; i < 10; i += 1) {
    const step = await family().step(undefined, now)
    added += step.added
    if (step.remaining === 0) return added
  }
  throw new Error('The steps never end')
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

/** The titles the library's file marks as the family's. */
const marked = async () =>
  (await readLibrary(db, me)).games.filter((game) => game.family).map((game) => game.title)

const onShelf = async (igdbId: number, owned = false) => {
  const [game] = await db.select({ id: games.id }).from(games).where(eq(games.igdbId, igdbId))
  return createEntry(db, me, {
    primaryGameId: game!.id,
    status: 'backlog',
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

describe('a Steam family’s games', () => {
  it('go on the shelf by themselves: unsorted, with no copy, and marked', async () => {
    const version = await readVersion(db, me)
    expect(await send()).toBe(3)
    expect(await readVersion(db, me)).toBeGreaterThan(version)
    const entry = await entryOf(ORI.igdb)
    expect(entry).toMatchObject({ status: 'unsorted', isPrivate: false })
    expect(await db.select().from(copies).where(eq(copies.entryId, entry!.id))).toEqual([])
    expect(await marked()).toHaveLength(3)
    expect(await family().counts()).toEqual({ games: 4, onShelf: 3, unsorted: 3, adding: 0 })
  })

  it('come with a sync, after what I own and what I wish for, and are counted with them', async () => {
    steamState.wishlist = [Number(ORI.app)]
    const steam = async () => {
      let added = 0
      let step = await sync(me).step('steam', { read: true }, NOW)
      for (added = step.added; step.remaining > 0; added += step.added) {
        step = await sync(me).step('steam', {}, NOW)
      }
      return { added, link: step.link }
    }
    const alone = await steam()
    expect(alone.link).not.toHaveProperty('family')
    await family().record(MOCK_STEAM.steamId, sent(ALL), NOW)
    const news = await steam()
    expect(news.added).toBe(2)
    // Wished for already, that one stays a wish.
    expect(await entryOf(ORI.igdb)).toMatchObject({ status: 'wishlist' })
    expect(news.link.family).toEqual({ games: 4, readAt: NOW })
    expect(news.link.counts['on-shelf']).toBe(alone.link.counts['on-shelf'] + 2)
    expect(news.link.counts.unsorted).toBe(alone.link.counts.unsorted + 2)
    expect(news.link.counts.adding).toBe(0)
  })

  it('are none until a list was sent', async () => {
    expect(await family().counts()).toBeUndefined()
    expect(await family().step(undefined, NOW)).toEqual({ added: 0, remaining: 0 })
  })

  it('are another account’s when the sign-in is not the one linked', async () => {
    await expect(family().record('76561190000000099', sent(ALL), NOW)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await db.select().from(familyItems)).toEqual([])
  })

  it('say they are the family’s where I edit one, and where I place one', async () => {
    await send([ORI])
    const entry = await entryOf(ORI.igdb)
    expect(await readOwnerGame(db, me, entry!.id)).toMatchObject({ family: true })
    expect((await readUnsorted(db, me)).games).toMatchObject([{ family: true }])

    // Bought, the editor still knows, and shows it only while there is no copy.
    await addCopy(db, me, entry!.id, { platformId: PC, format: 'digital' })
    expect(await readOwnerGame(db, me, entry!.id)).toMatchObject({ family: true })
    expect((await readUnsorted(db, me)).games[0]).not.toHaveProperty('family')
  })

  it('mark one already on the shelf with no copy, and not one I own', async () => {
    await onShelf(ORI.igdb)
    await onShelf(RIFT_APART.igdb, true)
    const version = await readVersion(db, me)
    expect(await send([ORI, RIFT_APART])).toBe(0)
    expect(await marked()).toEqual(['Ori and the Will of the Wisps'])
    expect(await entryOf(ORI.igdb)).toMatchObject({ status: 'backlog' })
    // The file is made again, though no entry changed.
    expect(await readVersion(db, me)).toBeGreaterThan(version)
  })

  it('stay off the shelf once I take one off, though the family shares it still', async () => {
    await send()
    await removeEntry(db, me, (await entryOf(ORI.igdb))!.id)
    expect(await send(ALL, NOW + DAY)).toBe(0)
    // Nor does it come back when the family stops sharing it and shares it again.
    await send([RIFT_APART], NOW + 2 * DAY)
    expect(await send(ALL, NOW + 3 * DAY)).toBe(0)
    expect(await entryOf(ORI.igdb)).toBeUndefined()
  })

  it('lose the mark when I buy the game, and keep the game', async () => {
    await send([ORI])
    const entry = await entryOf(ORI.igdb)
    await addCopy(db, me, entry!.id, { platformId: PC, format: 'digital' })
    expect(await marked()).toEqual([])
    expect(await entryOf(ORI.igdb)).toBeDefined()
  })

  it('lose the mark when the family no longer shares them, and have it again when it does', async () => {
    await send()
    const version = await readVersion(db, me)
    await send([], NOW + DAY)
    expect(await marked()).toEqual([])
    expect(await family().counts()).toMatchObject({ games: 0, onShelf: 0 })
    expect(await entryOf(ORI.igdb)).toBeDefined()
    expect(await readVersion(db, me)).toBeGreaterThan(version)
    expect(await send(ALL, NOW + 2 * DAY)).toBe(0)
    expect(await marked()).toHaveLength(3)
  })

  it('change nothing when the same list is sent again', async () => {
    await send()
    const version = await readVersion(db, me)
    expect(await send(ALL, NOW + DAY)).toBe(0)
    expect(await readVersion(db, me)).toBe(version)
    expect(await marked()).toHaveLength(3)
  })

  it('are looked for again after a week, when IGDB had none', async () => {
    await send([NOT_ON_IGDB])
    const triedAt = async () => (await db.select().from(familyItems))[0]!.triedAt
    expect(await triedAt()).toBe(NOW)
    await bring(NOW + DAY)
    expect(await triedAt()).toBe(NOW)
    await bring(NOW + 8 * DAY)
    expect(await triedAt()).toBe(NOW + 8 * DAY)
  })

  it('stay the family’s when I say one is another game', async () => {
    await send([SEA_OF_THIEVES])
    const entry = await entryOf(SEA_OF_THIEVES.igdb)
    const adding = createAdding({ db, igdb: api, readArt: async () => undefined })(me)
    await adding.rematch(entry!.id, 103281)
    expect(await marked()).toEqual(['Halo Infinite'])
    // And the next list keeps what I said.
    expect(await send([SEA_OF_THIEVES], NOW + DAY)).toBe(0)
    expect(await marked()).toEqual(['Halo Infinite'])
  })

  it('go with the link', async () => {
    await send()
    await forgetLink(db, me, 'steam')
    expect(await db.select().from(familyItems)).toEqual([])
    expect(await marked()).toEqual([])
    expect(await entryOf(ORI.igdb)).toBeDefined()
  })

  it('go when another Steam account is linked', async () => {
    await send()
    await saveLink(db, me, 'steam', { externalId: '76561190000000099' })
    expect(await family().counts()).toBeUndefined()
    expect(await db.select().from(familyItems)).toEqual([])
  })
})
