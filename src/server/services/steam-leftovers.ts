import { and, like, lt, lte } from 'drizzle-orm'

import { database, type Db } from '@/server/db/client'
import { rateLimits, steamConnections, steamConnectRequests } from '@/server/db/schema'

/*
 * What the Steam plugin's connection left (ADR 014). Nothing writes it any more, and it still goes
 * when `/privacy` said it would: this leaves with its tables.
 */

const HOUR = 60 * 60 * 1000

/** How long a computer's name, dates and key are kept after its last use. */
export const COMPUTER_KEPT = 90 * 24 * HOUR

/** Forgets computers unused for ninety days, codes that are over, and the addresses that asked for one. */
export const forgetSteamLeftovers = async (db: Db, now = Date.now()): Promise<void> => {
  await db.delete(steamConnections).where(lte(steamConnections.lastUsedAt, now - COMPUTER_KEPT))
  await db.delete(steamConnectRequests).where(lt(steamConnectRequests.expiresAt, now))
  await db
    .delete(rateLimits)
    .where(
      and(like(rateLimits.key, 'shelf:steam-connect:%'), lt(rateLimits.lastRequest, now - HOUR)),
    )
}

/** Once a day, with the daily sync. */
export const forgetOldSteam = () => forgetSteamLeftovers(database())
