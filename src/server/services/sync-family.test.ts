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

const family = () => sync(me).family
const sent = (list: readonly { app: string; name: string }[]) =>
  list.map(({ app, name }) => ({ app, name }))

const send = async (list: readonly { app: string; name: string }[] = ALL, now = NOW) => {
  await family().record(MOCK_STEAM.steamId, sent(list), now)
  let step = await family().match(undefined, now)
  for (let i = 0; i < 10 && step.remaining > 0; i += 1) step = await family().match(undefined, now)
  return step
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
  network.use(...createHandlers(loadFixtures()), ...createSteamHandlers(newSteamMockState()))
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
  it('are listed to choose from, and none goes on the shelf by itself', async () => {
    const version = await readVersion(db, me)
    const step = await send()
    expect(step.family).toEqual({
      readAt: NOW,
      onShelf: 0,
      unsorted: 0,
      toChoose: 3,
      looking: 0,
      notFound: 1,
    })
    expect((await family().choices()).map((game) => game.app)).toEqual([
      ORI.app,
      RIFT_APART.app,
      SEA_OF_THIEVES.app,
    ])
    expect((await readLibrary(db, me)).games).toEqual([])
    expect(await readVersion(db, me)).toBe(version)
  })

  it('say nothing on the card until a list was sent', async () => {
    const [before] = await sync(me).links()
    expect(before).not.toHaveProperty('family')
    await send()
    const [after] = await sync(me).links()
    expect(after?.family?.toChoose).toBe(3)
  })

  it('are another account’s when the sign-in is not the one linked', async () => {
    await expect(family().record('76561190000000099', sent(ALL), NOW)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await db.select().from(familyItems)).toEqual([])
  })

  it('go on the shelf when chosen: unsorted, with no copy, and marked', async () => {
    await send()
    const version = await readVersion(db, me)
    const put = await family().add([ORI.app, SEA_OF_THIEVES.app], undefined, NOW)
    expect(put).toMatchObject({ added: 2, already: 0, family: { onShelf: 2, toChoose: 1 } })
    expect(put.undo).toHaveLength(2)
    expect(put.version).toBeGreaterThan(version)
    const entry = await entryOf(ORI.igdb)
    expect(entry).toMatchObject({ status: 'unsorted', isPrivate: false })
    expect(await db.select().from(copies).where(eq(copies.entryId, entry!.id))).toEqual([])
    expect(await marked()).toHaveLength(2)
  })

  it('say they are the family’s where I edit one, and where I place one', async () => {
    await send()
    await family().add([ORI.app], undefined, NOW)
    const entry = await entryOf(ORI.igdb)
    expect(await readOwnerGame(db, me, entry!.id)).toMatchObject({ family: true })
    expect((await readUnsorted(db, me)).games).toMatchObject([{ family: true }])
    expect((await family().view())?.unsorted).toBe(1)

    // Bought, the editor still knows, and shows it only while there is no copy.
    await addCopy(db, me, entry!.id, { platformId: PC, format: 'digital' })
    expect(await readOwnerGame(db, me, entry!.id)).toMatchObject({ family: true })
    expect((await readUnsorted(db, me)).games[0]).not.toHaveProperty('family')
  })

  it('take back what was added, and offer it again', async () => {
    await send()
    const { undo } = await family().add([ORI.app, RIFT_APART.app], undefined, NOW)
    await createAdding({ db, igdb: api, readArt: async () => undefined })(me).undoMany(undo)
    expect(await entryOf(ORI.igdb)).toBeUndefined()
    expect((await family().view())?.toChoose).toBe(3)
  })

  it('add nothing that is not on the list', async () => {
    await send()
    const put = await family().add(['220', NOT_ON_IGDB.app], undefined, NOW)
    expect(put).toMatchObject({ added: 0, already: 2 })
    expect((await readLibrary(db, me)).games).toEqual([])
  })

  it('mark one already on the shelf with no copy, and not one I own', async () => {
    await onShelf(ORI.igdb)
    await onShelf(RIFT_APART.igdb, true)
    const version = await readVersion(db, me)
    const step = await send()
    expect(step.family).toMatchObject({ onShelf: 1, toChoose: 1 })
    expect(await marked()).toEqual(['Ori and the Will of the Wisps'])
    // The file is made again, though no entry changed.
    expect(step.version).toBeGreaterThan(version)
  })

  it('lose the mark when I buy the game, and keep the game', async () => {
    await send()
    await family().add([ORI.app], undefined, NOW)
    const entry = await entryOf(ORI.igdb)
    await addCopy(db, me, entry!.id, { platformId: PC, format: 'digital' })
    expect(await marked()).toEqual([])
    expect(await entryOf(ORI.igdb)).toBeDefined()
  })

  it('lose the mark when the family no longer shares them, and stay on the shelf', async () => {
    await send()
    const { version } = await family().add([ORI.app], undefined, NOW)
    const step = await family().record(MOCK_STEAM.steamId, sent([RIFT_APART]), NOW + DAY)
    expect(step.unmarked).toBe(1)
    expect(step.family).toMatchObject({ readAt: NOW + DAY, onShelf: 0, toChoose: 1 })
    expect(step.version).toBeGreaterThan(version)
    expect(await marked()).toEqual([])
    expect(await entryOf(ORI.igdb)).toBeDefined()
  })

  it('change nothing when the same list is sent again', async () => {
    await send()
    const { version } = await family().add([ORI.app], undefined, NOW)
    expect((await send(ALL, NOW + DAY)).version).toBe(version)
    expect(await marked()).toHaveLength(1)
  })

  it('are looked for again after a week, when IGDB had none', async () => {
    await send()
    expect((await family().match(undefined, NOW + DAY)).remaining).toBe(0)
    const asked: number[] = []
    await family().match(async () => void asked.push(1), NOW + 8 * DAY)
    expect(asked).toEqual([1])
  })

  it('are offered again when I take one off the shelf', async () => {
    await send()
    await family().add([ORI.app], undefined, NOW)
    await removeEntry(db, me, (await entryOf(ORI.igdb))!.id)
    expect((await family().view())?.toChoose).toBe(3)
  })

  it('stay the family’s when I say one is another game', async () => {
    await send()
    await family().add([SEA_OF_THIEVES.app], undefined, NOW)
    const entry = await entryOf(SEA_OF_THIEVES.igdb)
    const adding = createAdding({ db, igdb: api, readArt: async () => undefined })(me)
    await adding.rematch(entry!.id, 103281)
    expect(await marked()).toEqual(['Halo Infinite'])
    // And the next list keeps what I said.
    await send(ALL, NOW + DAY)
    expect(await marked()).toEqual(['Halo Infinite'])
    expect((await family().choices()).map((game) => game.app)).not.toContain(SEA_OF_THIEVES.app)
  })

  it('go with the link', async () => {
    await send()
    await family().add([ORI.app], undefined, NOW)
    await forgetLink(db, me, 'steam')
    expect(await db.select().from(familyItems)).toEqual([])
    expect(await marked()).toEqual([])
    expect(await entryOf(ORI.igdb)).toBeDefined()
  })

  it('go when another Steam account is linked', async () => {
    await send()
    await saveLink(db, me, 'steam', { externalId: '76561190000000099' })
    expect(await family().view()).toBeUndefined()
    expect(await db.select().from(familyItems)).toEqual([])
  })
})
