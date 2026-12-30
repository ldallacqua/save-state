import { z } from 'zod'

import { call } from './tauri'

/** A Steam family's games, as Save State for Windows reads them (ADR 015, `desktop/src/steam_family.rs`). */

const accountSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('out') }),
  z.object({ state: z.literal('in'), account: z.string() }),
])

/** Who is signed in to Steam on this computer: all a page is told of that sign-in. */
export type SteamAccount = z.infer<typeof accountSchema>

const gamesSchema = z.array(z.object({ app: z.string(), name: z.string() }))

/** Why the app read nothing, in its own words. */
export const familyRefusals = [
  'busy',
  'closed',
  'other',
  'signedout',
  'nofamily',
  'steam',
  'failed',
] as const
export type FamilyRefusal = (typeof familyRefusals)[number]

export const familyRefusalOf = (error: unknown): FamilyRefusal =>
  familyRefusals.find((refusal) => refusal === error) ?? 'failed'

export const steamFamily = {
  /** Refused by an app older than this. */
  account: async (): Promise<SteamAccount> => accountSchema.parse(await call('steam_family')),
  /** Opens Steam's own page in a window titled `title`; answers once the person is in, or it closed. */
  signIn: async (account: string, title: string): Promise<SteamAccount> =>
    accountSchema.parse(await call('steam_family_sign_in', { account, title })),
  games: async (account: string) =>
    gamesSchema.parse(await call('steam_family_games', { account })),
  signOut: async (): Promise<void> => {
    await call('steam_family_sign_out')
  },
}
