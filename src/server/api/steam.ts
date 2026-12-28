import 'server-only'

import { z } from 'zod'

import { CODE_LENGTH, MAX_SCORES } from '@/domain/library/steam-scores'
import { failure } from '@/server/api/respond'
import { refused } from '@/server/api/writes'
import type { Refusal } from '@/domain/library/adding'
import type { NotConnected } from '@/server/services/steam-scores'

/**
 * What Save State for Steam says and hears (ADR 013): connecting a computer to an account, and the
 * scores and private games between them. The site's own side of connecting is here too.
 */

const computer = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .describe('The computer’s name, as it calls itself')
const code = z.string().describe('The code Steam shows, as `BCDF-GHJK`')
const score = z.int().min(0).max(100).nullable().describe('Out of 100; null for none')
const app = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .describe('A Steam app id')
const scores = z.record(app, score).describe('Scores by Steam app id')

const privateGames = z
  .boolean()
  .describe('Whether it asks to read which games are private, and to make games private, too')

const bothWays = z
  .boolean()
  .describe(
    'Whether it asks to do here whatever is done in Steam: make public again what it made private, archive, and show everywhere',
  )

export const apiSteamAsk = z
  .object({
    computer,
    privateGames: privateGames.default(false),
    bothWays: bothWays.default(false),
  })
  .meta({ id: 'SteamConnectAsk' })

export const apiSteamAsked = z
  .object({
    code,
    secret: z.string().describe('What the computer collects the answer with. Shown to nobody.'),
    expiresIn: z.int().describe('Seconds the code is good for'),
    interval: z.int().describe('Seconds to leave between asking for the answer'),
  })
  .meta({ id: 'SteamConnectAsked' })

export const apiSteamCollect = z
  .object({ secret: z.string().min(20).max(100) })
  .meta({ id: 'SteamConnectCollect' })

export const apiSteamCollected = z
  .discriminatedUnion('state', [
    z.object({ state: z.literal('waiting') }),
    z.object({ state: z.literal('refused') }),
    z.object({ state: z.literal('expired') }),
    z.object({
      state: z.literal('connected'),
      key: z.string().describe('Handed out this once. Sent as `Authorization: Bearer …`.'),
      account: z.object({ name: z.string(), handle: z.string() }),
    }),
  ])
  .meta({ id: 'SteamConnectCollected' })

export const apiSteamScores = z
  .object({
    version: z.int().describe('The library’s version'),
    scores: scores
      .nullable()
      .describe('Every game’s, on each of its Steam apps; null when nothing changed since `since`'),
  })
  .meta({ id: 'SteamScores' })

export const apiSteamChanges = z
  .object({
    known: z.int().min(0).nullable().describe('The library version last read'),
    changes: z
      .array(z.object({ app, was: score.describe('What it last was here'), score }))
      .min(1)
      .max(MAX_SCORES),
  })
  .meta({ id: 'SteamScoreChanges' })

export const apiSteamTaken = z
  .object({
    version: z
      .int()
      .nullable()
      .describe('The version now; null when something else changed too: read everything again'),
    scores: scores.describe('What each of those games’ scores is now, on all of its apps'),
    missing: z.array(app).describe('Apps of no game in the library'),
  })
  .meta({ id: 'SteamScoresTaken' })

const hide = z
  .boolean()
  .describe('Whether the account hides its private and adult games now: Steam does as it says')
const hiddenAt = z
  .int()
  .nullable()
  .describe(
    'When the account last asked to hide everywhere at once, in milliseconds; sent back as `seen` to show again',
  )

export const apiSteamPrivate = z
  .object({
    version: z.int().describe('The library’s version'),
    hide,
    hiddenAt,
    apps: z
      .array(app)
      .nullable()
      .describe('Every app that is private; null when nothing changed since `since`'),
    archived: z
      .array(app)
      .nullable()
      .describe(
        'Every app whose game is archived, to keep hidden in Steam at all times; null like `apps`',
      ),
    bothWays: z
      .boolean()
      .describe(
        'Whether this computer may send `marked`, `unmarked`, `archived` and `hide: false`',
      ),
    shown: z
      .array(app)
      .nullable()
      .describe(
        'Every app Steam said was hidden whose game was made public here since: not to be hidden there, adult or not; null like `apps`',
      ),
  })
  .meta({ id: 'SteamPrivateGames' })

const someApps = z.array(app).max(MAX_SCORES).default([])

export const apiSteamPrivateChanges = z
  .object({
    apps: someApps.describe('Apps hidden in Steam, to make private; each is heard once'),
    marked: someApps.describe('Apps the person marked private in Steam just now'),
    unmarked: someApps.describe(
      'Apps the person unmarked in Steam just now: public again if Steam had made them private',
    ),
    archived: someApps.describe('Apps the person put in Steam’s Hidden, to archive'),
    hide: z.boolean().optional().describe('Hide everywhere, or show everywhere, now'),
    seen: z
      .int()
      .nullable()
      .optional()
      .describe('With `hide: false`, the last `hiddenAt` read: hidden again since, it stays so'),
  })
  .refine(
    ({ apps, marked, unmarked, archived, hide }) =>
      hide !== undefined || apps.length + marked.length + unmarked.length + archived.length > 0,
  )
  .meta({ id: 'SteamPrivateChanges' })

export const apiSteamPrivateTaken = z
  .object({ hide, hiddenAt })
  .meta({ id: 'SteamPrivateGamesTaken' })

const reason = z
  .enum(['private', 'archived'])
  .describe('Hidden with the private games, or for as long as it is archived')

export const apiSteamHiddenChanges = z
  .object({
    steamUser: z
      .string()
      .regex(/^\d{5,20}$/)
      .describe('Whose Hidden it is, as a SteamID64'),
    put: z
      .record(app, reason)
      .default({})
      .refine((apps) => Object.keys(apps).length <= MAX_SCORES)
      .describe('What the plugin is about to put in Hidden, and why'),
    took: someApps.describe('What it took out'),
  })
  .meta({ id: 'SteamHiddenChanges' })

export const apiSteamHidden = z
  .object({
    hidden: z.record(app, reason).describe('Everything the plugin put in that Hidden, by app'),
  })
  .meta({ id: 'SteamHidden' })

export const apiSteamDisconnected = z
  .object({ disconnected: z.literal(true) })
  .meta({ id: 'SteamDisconnected' })

export const apiSteamRequest = z
  .object({ code, computer: z.string(), privateGames, bothWays })
  .meta({ id: 'SteamConnectRequest' })

export const apiSteamAnswer = z.object({ allow: z.boolean() }).meta({ id: 'SteamConnectAnswer' })

export const apiSteamComputers = z
  .object({
    computers: z.array(
      z.object({
        id: z.uuid(),
        computer: z.string(),
        connectedAt: z.int().describe('Milliseconds'),
        lastUsedAt: z.int().describe('Milliseconds, to within five minutes'),
      }),
    ),
  })
  .meta({ id: 'SteamComputers' })

/** Longer than any code, however it is spaced. */
export const codeParam = z.string().max(CODE_LENGTH * 3)

/** An answer to the plugin: checked, and kept by nothing on the way. */
export const pluginAnswer = <T extends z.ZodType>(
  schema: T,
  result: { ok: true; value: z.input<T> } | Refusal | NotConnected,
): Response => {
  if (result.ok) {
    return Response.json(schema.parse(result.value), {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  }
  if (result.reason === 'not-connected') {
    return failure(
      401,
      'not-connected',
      'This computer is not connected to an account, or no longer is.',
    )
  }
  if (result.reason === 'not-allowed') {
    return failure(403, 'not-allowed', 'Its account has not let this computer do that.')
  }
  return refused({ ok: false, reason: result.reason })
}

/** Where a request comes from, as Vercel's edge says: a header a visitor sends is replaced there. */
export const addressOf = (request: Request): string =>
  request.headers.get('x-real-ip') ??
  request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
  'unknown'
