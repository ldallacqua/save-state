import { expect, it } from 'vitest'

import { rateLimits, steamConnections, steamConnectRequests } from '@/server/db/schema'
import { createTestAccount, createTestDatabase } from '@/test/database'

import { COMPUTER_KEPT, forgetSteamLeftovers } from './steam-leftovers'

it('forgets old computers, codes that are over and who asked for them, and nothing else', async () => {
  const db = await createTestDatabase()
  const userId = await createTestAccount(db, 'me')
  const now = 1_800_000_000_000
  const HOUR = 3_600_000
  const computer = (id: string, lastUsedAt: number) => ({
    id,
    userId,
    computer: id,
    keyHash: id,
    createdAt: 0,
    lastUsedAt,
  })
  const code = (id: string, expiresAt: number) => ({
    id,
    code: id,
    secretHash: id,
    computer: id,
    expiresAt,
  })
  const limit = (key: string, lastRequest: number) => ({ id: key, key, count: 1, lastRequest })
  await db
    .insert(steamConnections)
    .values([computer('old', now - COMPUTER_KEPT), computer('new', now - COMPUTER_KEPT + 1)])
  await db.insert(steamConnectRequests).values([code('over', now - 1), code('good', now + 1)])
  await db
    .insert(rateLimits)
    .values([
      limit('shelf:steam-connect:192.0.2.1', now - 2 * HOUR),
      limit('shelf:steam-connect:192.0.2.2', now),
      limit('shelf:achievements:me', now - 2 * HOUR),
    ])

  await forgetSteamLeftovers(db, now)

  const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).sort()
  expect(ids(await db.select().from(steamConnections))).toEqual(['new'])
  expect(ids(await db.select().from(steamConnectRequests))).toEqual(['good'])
  expect(ids(await db.select().from(rateLimits))).toEqual([
    'shelf:achievements:me',
    'shelf:steam-connect:192.0.2.2',
  ])
})
