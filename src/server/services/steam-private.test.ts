import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { toGameData } from '@/domain/igdb/game'
import { igdbGameSchema } from '@/domain/igdb/schema'
import { curatedPlatform } from '@/domain/platforms/platforms'
import type { Db } from '@/server/db/client'
import { entries, sourceItems, steamPrivateApps, users } from '@/server/db/schema'
import {
  addStoredFromSource,
  createEntry,
  patchEntry,
  readVersion,
  removeLibrary,
  saveGame,
  savePlatforms,
  setArchived,
} from '@/server/library/store'
import { createTestAccount, createTestDatabase } from '@/test/database'

import { createSteamPrivate } from './steam-private'

const PC = 6

let db: Db
let me: string
let other: string
let steam: ReturnType<typeof createSteamPrivate>

/** An IGDB game that lists these Steam apps. */
const onSteam = (id: number, name: string, ...apps: string[]) =>
  saveGame(
    db,
    toGameData(
      igdbGameSchema.parse({
        id,
        name,
        slug: name.toLowerCase().replace(/ /g, '-'),
        platforms: [PC],
        external_games: apps.map((uid, at) => ({
          id: id * 10 + at,
          uid,
          external_game_source: 1,
        })),
      }),
    ),
    { lineage: [] },
  )

const shelve = (gameId: string, hidden = false, library = me) =>
  createEntry(db, library, {
    primaryGameId: gameId,
    status: 'playing',
    private: hidden,
    copies: [{ platformId: PC, format: 'digital' }],
  })

const isPrivate = async (entryId: string) =>
  (await db.select().from(entries).where(eq(entries.id, entryId)))[0]?.isPrivate

beforeEach(async () => {
  db = await createTestDatabase()
  await savePlatforms(db, [curatedPlatform(PC)!])
  me = await createTestAccount(db, 'me')
  other = await createTestAccount(db, 'other')
  steam = createSteamPrivate(db, me)
})

describe('reading private games for Steam (ADR 013)', () => {
  it('gives every app of a private game, archived too, and no other', async () => {
    await shelve(await onSteam(1, 'One', '20', '10'), true)
    await shelve(await onSteam(2, 'Two', '30'))
    await setArchived(db, me, await shelve(await onSteam(3, 'Three', '40'), true), true)
    await shelve(await onSteam(4, 'Four', '50'), true, other)
    expect(await steam.read()).toEqual({
      version: await readVersion(db, me),
      hide: false,
      hiddenAt: null,
      apps: ['10', '20', '40'],
      archived: ['40'],
      shown: [],
    })
  })

  it('gives an app two games list alike when either is private', async () => {
    await shelve(await onSteam(1, 'One', '10'), true)
    await shelve(await onSteam(2, 'Two', '10'))
    expect((await steam.read()).apps).toEqual(['10'])
  })

  it('tells archived games apart, private or not, until they are brought back', async () => {
    const one = await shelve(await onSteam(1, 'One', '10'))
    await shelve(await onSteam(2, 'Two', '20'))
    await setArchived(db, me, one, true)
    expect(await steam.read()).toMatchObject({ apps: [], archived: ['10'] })
    const { version } = await steam.read()
    expect((await steam.read(version)).archived).toBeNull()
    await setArchived(db, me, one, false)
    expect((await steam.read(version)).archived).toEqual([])
  })

  it('does not call an app archived while another game with it is on the shelf', async () => {
    const one = await shelve(await onSteam(1, 'One', '10'))
    await shelve(await onSteam(2, 'One, again', '10'))
    await setArchived(db, me, one, true)
    expect((await steam.read()).archived).toEqual([])
  })

  it('sends no apps again until the library changes, but always how it hides', async () => {
    const one = await shelve(await onSteam(1, 'One', '10'), true)
    const { version } = await steam.read()
    await db.update(users).set({ hidePrivate: true }).where(eq(users.id, me))
    expect(await steam.read(version)).toEqual({
      version,
      hide: true,
      hiddenAt: null,
      apps: null,
      archived: null,
      shown: null,
    })
    await patchEntry(db, me, one, { mine: { private: false } })
    expect((await steam.read(version)).apps).toEqual([])
  })
})

describe('taking hidden games from Steam', () => {
  it('makes the game private, whichever of its apps was hidden, in one step of the version', async () => {
    const one = await shelve(await onSteam(1, 'One', '10', '11'))
    const two = await shelve(await onSteam(2, 'Two', '20'))
    const before = await readVersion(db, me)
    expect((await steam.take({ apps: ['11'] })).changed).toBe(true)
    expect(await isPrivate(one)).toBe(true)
    expect(await isPrivate(two)).toBe(false)
    expect(await readVersion(db, me)).toBe(before + 1)
    expect((await steam.read()).apps).toEqual(['10', '11'])
  })

  it('hears each app once: a game made public here stays public', async () => {
    const one = await shelve(await onSteam(1, 'One', '10'))
    await steam.take({ apps: ['10'] })
    await patchEntry(db, me, one, { mine: { private: false } })
    const before = await readVersion(db, me)
    expect((await steam.take({ apps: ['10', '10'] })).changed).toBe(false)
    expect(await isPrivate(one)).toBe(false)
    expect(await readVersion(db, me)).toBe(before)
  })

  it('keeps an app of no game here, told to every computer, until its game comes', async () => {
    await steam.take({ apps: ['10'] })
    expect((await steam.read()).apps).toEqual(['10'])
    const game = await onSteam(1, 'One', '10')
    expect(await isPrivate(await shelve(game, false, other))).toBe(false)
    const one = await shelve(game)
    expect(await isPrivate(one)).toBe(true)
    // From there on it is a game like any other, and may be made public.
    await patchEntry(db, me, one, { mine: { private: false } })
    expect((await steam.read()).apps).toEqual([])
  })

  it('knows a game a sync brings by the app it owns, though IGDB lists none', async () => {
    await steam.take({ apps: ['10'] })
    const game = await onSteam(1, 'One')
    await db.insert(sourceItems).values({
      id: 'item',
      userId: me,
      source: 'steam',
      storeId: '10',
      title: 'One',
      evidence: 'owned',
      minutes: 5,
      firstSeenAt: 1,
      lastSeenAt: 1,
      igdbId: 1,
    })
    const { entryId } = await addStoredFromSource(
      db,
      me,
      game,
      {
        kind: 'entry',
        entry: { status: 'backlog', copies: [{ platformId: PC, format: 'digital' }] },
      },
      { source: 'steam', itemIds: ['item'], platformId: PC, format: 'digital' },
    )
    expect(await isPrivate(entryId)).toBe(true)
  })

  it('changes nothing else about the game, and no other library', async () => {
    const game = await onSteam(1, 'One', '10')
    const one = await shelve(game)
    const theirs = await shelve(game, false, other)
    const [before] = await db.select().from(entries).where(eq(entries.id, one))
    await steam.take({ apps: ['10'] })
    const [after] = await db.select().from(entries).where(eq(entries.id, one))
    expect({ ...after, updatedAt: 0 }).toEqual({
      ...before,
      isPrivate: true,
      privacyBy: 'steam',
      updatedAt: 0,
    })
    expect(await isPrivate(theirs)).toBe(false)
  })

  it('takes more than one query’s worth at once', async () => {
    const apps = Array.from({ length: 200 }, (_, at) => String(at + 1))
    await steam.take({ apps })
    expect((await steam.read()).apps).toEqual(apps)
  })

  it('goes with the library', async () => {
    await steam.take({ apps: ['10'] })
    await removeLibrary(db, me)
    expect(await db.select().from(steamPrivateApps)).toEqual([])
  })
})

describe('hiding everywhere from Steam', () => {
  it('hides private games on the site too, and says when, for every computer', async () => {
    const before = await readVersion(db, me)
    expect(await steam.take({ hide: true }, 1000)).toEqual({
      hide: true,
      hiddenAt: 1000,
      changed: true,
    })
    expect(await steam.read()).toMatchObject({ hide: true, hiddenAt: 1000, version: before + 1 })
    const [theirs] = await db.select().from(users).where(eq(users.id, other))
    expect(theirs).toMatchObject({ hidePrivate: false, hiddenAt: null })
  })
})

describe('what happens in Steam happens here', () => {
  it('makes a game public again when unmarked, if it was Steam that made it private', async () => {
    const one = await shelve(await onSteam(1, 'One', '10'))
    await steam.take({ marked: ['10'] })
    expect(await isPrivate(one)).toBe(true)
    expect((await steam.take({ unmarked: ['10'] })).changed).toBe(true)
    expect(await isPrivate(one)).toBe(false)
    expect((await steam.take({ unmarked: ['10'] })).changed).toBe(false)
  })

  it('never makes public a game its own account made private, before or since', async () => {
    const mine = await shelve(await onSteam(1, 'One', '10'), true)
    const since = await shelve(await onSteam(2, 'Two', '20'))
    await steam.take({ marked: ['10', '20'] })
    await patchEntry(db, me, since, { mine: { private: false } })
    await patchEntry(db, me, since, { mine: { private: true } })
    await steam.take({ unmarked: ['10', '20'] })
    expect([await isPrivate(mine), await isPrivate(since)]).toEqual([true, true])
  })

  it('keeps what Steam made private as Steam’s when it is saved as it was', async () => {
    const one = await shelve(await onSteam(1, 'One', '10'))
    await steam.take({ marked: ['10'] })
    await patchEntry(db, me, one, { mine: { private: true } })
    await steam.take({ unmarked: ['10'] })
    expect(await isPrivate(one)).toBe(false)
  })

  it('keeps a game private while another of its apps is hidden there', async () => {
    const one = await shelve(await onSteam(1, 'One', '10', '11'))
    await steam.take({ marked: ['10', '11'] })
    await steam.take({ unmarked: ['10'] })
    expect(await isPrivate(one)).toBe(true)
    await steam.take({ unmarked: ['11'] })
    expect(await isPrivate(one)).toBe(false)
  })

  it('hears a game marked again after it was made public here, unlike one only listed', async () => {
    const one = await shelve(await onSteam(1, 'One', '10'))
    await steam.take({ apps: ['10'] })
    await patchEntry(db, me, one, { mine: { private: false } })
    expect((await steam.read()).shown).toEqual(['10'])
    await steam.take({ apps: ['10'] })
    expect(await isPrivate(one)).toBe(false)
    await steam.take({ marked: ['10'] })
    expect(await isPrivate(one)).toBe(true)
    expect((await steam.read()).shown).toEqual([])
  })

  it('makes a waiting app’s game private as Steam’s, and forgets one unmarked before it came', async () => {
    await steam.take({ marked: ['10', '20'] })
    await steam.take({ unmarked: ['20'] })
    const one = await shelve(await onSteam(1, 'One', '10'))
    const two = await shelve(await onSteam(2, 'Two', '20'))
    expect([await isPrivate(one), await isPrivate(two)]).toEqual([true, false])
    await steam.take({ unmarked: ['10'] })
    expect(await isPrivate(one)).toBe(false)
  })

  it('archives a game put in Hidden there, and leaves other libraries alone', async () => {
    const game = await onSteam(1, 'One', '10')
    const one = await shelve(game)
    const theirs = await shelve(game, false, other)
    expect((await steam.take({ archived: ['10', '99'] }, 1000)).changed).toBe(true)
    const archivedAt = async (id: string) =>
      (await db.select().from(entries).where(eq(entries.id, id)))[0]?.archivedAt
    expect([await archivedAt(one), await archivedAt(theirs)]).toEqual([1000, null])
    expect((await steam.take({ archived: ['10'] }, 2000)).changed).toBe(false)
    expect(await archivedAt(one)).toBe(1000)
  })
})

describe('showing everywhere from Steam', () => {
  it('shows, unless hidden again since the computer last knew', async () => {
    await steam.take({ hide: true }, 1000)
    await steam.take({ hide: true }, 2000)
    expect(await steam.take({ hide: false, seen: 1000 })).toMatchObject({
      hide: true,
      changed: false,
    })
    expect(await steam.take({ hide: false, seen: 2000 })).toMatchObject({
      hide: false,
      changed: true,
    })
    expect(await steam.take({ hide: false, seen: 2000 })).toMatchObject({
      hide: false,
      changed: false,
    })
  })
})

describe('what the plugin put in Steam’s Hidden', () => {
  it('is kept by Steam user and account, for any computer to take out', async () => {
    await steam.note('76561190000000001', { put: { '10': 'private', '20': 'archived' }, took: [] })
    await steam.note('76561190000000002', { put: { '30': 'private' }, took: [] })
    expect(await createSteamPrivate(db, other).hidden('76561190000000001')).toEqual({})
    expect(
      await steam.note('76561190000000001', { put: { '10': 'archived' }, took: ['20', '99'] }),
    ).toEqual({ '10': 'archived' })
    expect(await steam.hidden('76561190000000002')).toEqual({ '30': 'private' })
    await removeLibrary(db, me)
    expect(await steam.hidden('76561190000000002')).toEqual({})
  })
})
