import { z } from 'zod'

import { postFamily, readPlatforms, syncStep } from '@/features/platforms/sync-client'
import { hinted } from '@/features/owner/account'
import { announceChange } from '@/features/owner/library-change'

import { nextFamilyRead, rememberFamilyRead } from './family-memory'
import { call } from './tauri'

/**
 * The games a Steam family shares, read by Save State for Windows with the sign-in that linking Steam
 * left on this computer (ADR 015, `desktop/src/steam_family.rs`), and sent for a sync to bring in.
 */

const gamesSchema = z.array(z.object({ app: z.string(), name: z.string() }))

/** Whether this computer holds the account's Steam sign-in; undefined for an app too old to keep one. */
export const steamSignedIn = async (account: string): Promise<boolean | undefined> => {
  try {
    return z.boolean().parse(await call('steam_family', { account }))
  } catch {
    return undefined
  }
}

export const forgetSteamSignIn = () => call('steam_family_sign_out').catch(() => undefined)

/**
 * How reading the family's games went: `sent`, the server has the list, empty for an account in no
 * family; `signed-out`, nobody is signed in to that account here; `missed`, Steam or the server did
 * not answer, and what is known stays; `none`, this app is too old to read one.
 */
export type FamilyRead = 'sent' | 'signed-out' | 'missed' | 'none'

export const sendFamily = async (account: string): Promise<FamilyRead> => {
  const signedIn = await steamSignedIn(account)
  if (signedIn === undefined) return 'none'
  if (!signedIn) return 'signed-out'
  let games: z.infer<typeof gamesSchema>
  try {
    games = gamesSchema.parse(await call('steam_family_games', { account }))
  } catch (error) {
    if (error === 'signedout') return 'signed-out'
    // The one refusal that is an answer: no family shares anything.
    if (error !== 'nofamily') return 'missed'
    games = []
  }
  return (await postFamily(account, games)).ok ? 'sent' : 'missed'
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** The pages whose Steam card syncs for itself. */
const SYNCS_HERE = /\/(settings\/platforms|account\/start)\/?$/

/**
 * The app's part of "Sync once a day": the server syncs the rest by itself, and only this computer can
 * read a family's games. Once a day while the app is open, for an account whose Steam syncs daily.
 */
export const readFamilyDaily = async (now = Date.now()) => {
  if (SYNCS_HERE.test(window.location.pathname)) return
  // Nobody signed in: nothing asked, and no hour spent, so signing in is read at once.
  if (!hinted()) return
  if (now < (nextFamilyRead() ?? 0)) return
  // Said before, so another page of the app does not read it too; unsaid, every page would.
  if (!rememberFamilyRead(now + HOUR_MS)) return
  const platforms = await readPlatforms()
  const link = platforms.ok && platforms.value.find((row) => row.source === 'steam')?.link
  if (!link || !link.daily || (await sendFamily(link.externalId)) !== 'sent') return
  rememberFamilyRead(now + DAY_MS)
  let step = await syncStep('steam', false)
  while (step.ok && step.value.remaining > 0) step = await syncStep('steam', false)
  if (step.ok) announceChange({ version: step.value.version })
}

/** Looks now and every hour; returns what stops it. */
export const startReadingFamily = (): (() => void) => {
  const look = () => void readFamilyDaily().catch(() => undefined)
  look()
  const timer = setInterval(look, HOUR_MS)
  return () => clearInterval(timer)
}
