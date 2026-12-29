import 'server-only'

import type {
  AchievementLanguage,
  DefinedSet,
  ProgressAnswer,
  ProgressTotal,
} from '@/domain/achievements/achievements'
import {
  definedFromSteam,
  playerFromSteam,
  STEAM_LANGUAGE,
  steamGameAchievementsSchema,
  steamTotalsSchema,
  totalsFromSteam,
} from '@/domain/achievements/steam'
import { steamReviewsIn, steamReviewsQuestion, type SteamReviews } from '@/domain/steam/reviews'
import type { Reported, StoreKindOf } from '@/domain/sync/items'
import {
  checkAuthenticationBody,
  claimedSteamId,
  isValidAnswer,
  kindsFromSteam,
  reportedFromSteam,
  STEAM_OPENID,
  STEAM_RESULT_HEADER,
  steamOwnedGamesSchema,
  steamPlayersSchema,
  steamStoreItemsSchema,
  storeItemsQuestion,
  wishedFromSteam,
  wishlistFromSteam,
  type SteamStoreItems,
  type WishedApp,
} from '@/domain/sync/steam'
import {
  onTheStore,
  storeGameQuestion,
  storeGameSchema,
  type StoreGame,
} from '@/domain/steam/store-game'
import { steamKey } from '@/server/env'
import { SourceError } from '@/server/sync/source-error'

/**
 * Steam, the first source (ADR 003): the only code that knows Steam's
 * addresses. It asks the Web API, with Shelf's key, what an account that
 * signed in through Steam owns, wishes for and is called, the store what kind
 * of app each game is, and each game's achievements and the account's
 * progress through them, many games at a time where Steam allows it; and it
 * checks that sign-in with Steam itself.
 * Nothing here writes; the sync decides what the answers become.
 */

export const STEAM_API = 'https://api.steampowered.com'

/** Where a game's page is looked for: the two markets Shelf is written for. */
const STORE_COUNTRIES = ['US', 'BR']

/** Apps asked of the store in one request: the question travels in the address. */
const APPS_PER_REQUEST = 100

/**
 * Apps whose achievement totals one request asks for: their ids travel in
 * the address, which Steam refuses past a few thousand characters.
 */
export const TOTALS_PER_REQUEST = 100
/** Unlocked achievements a game's totals may list: more than any game has, so all are counted. */
const EVERY_UNLOCK = 10_000

/**
 * How long to wait before asking Steam again, after it answered that it is
 * busy or failing: twice, then the question fails, to be asked on a later step.
 */
const RETRY_AFTER_MS = [1_000, 3_000]
/** The longest wait Steam's own `Retry-After` may ask for here. */
const LONGEST_WAIT_MS = 5_000

export type SteamDeps = {
  key: () => string | undefined
  fetch?: typeof fetch
  timeoutMs?: number
  /** How a retry waits: tests do not. */
  sleep?: (ms: number) => Promise<void>
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export const createSteam = ({ key, fetch: given, timeoutMs = 15_000, sleep = wait }: SteamDeps) => {
  // Looked up at each call, not when made, so whatever wraps fetch later is used.
  const send: typeof fetch = (input, init) => (given ?? fetch)(input, init)
  /** A Web API question. The key travels in the address, as Steam asks; that address is never logged. */
  const ask = async (path: string, params: Record<string, string>): Promise<unknown> =>
    (await askWhole(path, params)).body

  /** The same, with Steam's own word on how it went, for the questions whose body does not say. */
  const askWhole = async (
    path: string,
    params: Record<string, string>,
  ): Promise<{ body: unknown; result: string | null }> => {
    const secret = key()
    if (!secret) throw new SourceError('unset', 'This server has no Steam Web API key.')
    const address = new URL(`${STEAM_API}${path}`)
    address.search = new URLSearchParams({ key: secret, format: 'json', ...params }).toString()
    let response: Response
    try {
      response = await send(address, { signal: AbortSignal.timeout(timeoutMs) })
    } catch {
      throw new SourceError('unreachable', `Steam did not answer ${path}.`)
    }
    if (!response.ok)
      throw new SourceError('unreachable', `Steam answered ${path} with ${response.status}.`)
    const body: unknown = await response.json().catch(() => {
      throw new SourceError('unreachable', `Steam's answer to ${path} was not JSON.`)
    })
    return { body, result: response.headers.get(STEAM_RESULT_HEADER) }
  }

  /**
   * An achievement question, answered with its status and body, whatever the
   * status: Steam says "private" and "no achievements" with a 403 and a 400.
   * Busy (429) or failing (5xx), or not reached, Steam is asked again after a
   * wait, twice; then the question fails.
   */
  const askStats = async (
    path: string,
    params: Record<string, string>,
  ): Promise<{ status: number; body: unknown }> => {
    const secret = key()
    if (!secret) throw new SourceError('unset', 'This server has no Steam Web API key.')
    const address = new URL(`${STEAM_API}${path}`)
    address.search = new URLSearchParams({ key: secret, format: 'json', ...params }).toString()
    for (let attempt = 0; ; attempt += 1) {
      let response: Response | undefined
      try {
        response = await send(address, { signal: AbortSignal.timeout(timeoutMs) })
      } catch {
        response = undefined
      }
      const busy = !response || response.status === 429 || response.status >= 500
      if (!busy) {
        return { status: response!.status, body: await response!.json().catch(() => undefined) }
      }
      const delay = RETRY_AFTER_MS[attempt]
      if (delay === undefined) {
        throw new SourceError(
          'unreachable',
          `Steam did not answer ${path}${response ? ` (${response.status})` : ''}.`,
        )
      }
      const asked = Number(response?.headers.get('retry-after'))
      await sleep(
        Number.isFinite(asked) && asked > 0 ? Math.min(asked * 1000, LONGEST_WAIT_MS) : delay,
      )
    }
  }

  /**
   * A game's achievements in one language, with each one's share of Steam's
   * players, or nothing when it has none.
   */
  const gameAchievements = async (
    appId: string,
    language: AchievementLanguage,
  ): Promise<DefinedSet | undefined> => {
    const { status, body } = await askStats('/IPlayerService/GetGameAchievements/v1/', {
      appid: appId,
      language: STEAM_LANGUAGE[language],
    })
    // A game Steam does not know, or one without stats, answers an empty `response`, or a 400 or 403.
    if (status === 400 || status === 403) return undefined
    const parsed = steamGameAchievementsSchema.safeParse(body)
    if (status !== 200 || !parsed.success) {
      throw new SourceError('unreachable', 'Steam described achievements in a new shape.')
    }
    return definedFromSteam(appId, parsed.data)
  }

  /**
   * How many achievements each of these games has, and how many of them the
   * account unlocked, in one request for up to a hundred: no moments, which
   * only a game's own question gives. Undefined when Steam counted none,
   * as for a profile whose game details are not public.
   */
  const achievementTotals = async (
    steamId: string,
    appIds: readonly string[],
  ): Promise<Map<string, ProgressTotal> | undefined> => {
    const params: Record<string, string> = {
      steamid: steamId,
      language: STEAM_LANGUAGE.en,
      max_achievements: String(EVERY_UNLOCK),
    }
    appIds.slice(0, TOTALS_PER_REQUEST).forEach((id, at) => (params[`appids[${at}]`] = id))
    const { status, body } = await askStats(
      '/IPlayerService/GetTopAchievementsForGames/v1/',
      params,
    )
    const parsed = steamTotalsSchema.safeParse(body)
    if (status !== 200 || !parsed.success) {
      throw new SourceError('unreachable', `Steam answered achievement totals with ${status}.`)
    }
    return totalsFromSteam(parsed.data)
  }

  /** The account's progress through a game's achievements. */
  const playerAchievements = async (steamId: string, appId: string): Promise<ProgressAnswer> => {
    const { status, body } = await askStats('/ISteamUserStats/GetPlayerAchievements/v1/', {
      steamid: steamId,
      appid: appId,
      l: STEAM_LANGUAGE.en,
    })
    const answer = playerFromSteam(status, body)
    if (!answer) {
      throw new SourceError(
        'unreachable',
        `Steam answered an account's achievements with ${status}.`,
      )
    }
    return answer
  }

  /**
   * Every game the account owns, free games it has played among them, with
   * its minutes, or only those of `apps`: an app it does not own is left out.
   * Undefined when its game details are not public.
   */
  const ownedGames = async (
    steamId: string,
    apps: readonly string[] = [],
  ): Promise<Reported[] | undefined> => {
    const params: Record<string, string> = {
      steamid: steamId,
      include_appinfo: 'true',
      include_played_free_games: 'true',
    }
    apps.forEach((id, at) => (params[`appids_filter[${at}]`] = id))
    const parsed = steamOwnedGamesSchema.safeParse(
      await ask('/IPlayerService/GetOwnedGames/v1/', params),
    )
    if (!parsed.success) throw new SourceError('unreachable', 'Steam listed games in a new shape.')
    return reportedFromSteam(parsed.data)
  }

  /** The apps on the account's wishlist. Undefined when the account hides it. */
  const wishlist = async (steamId: string): Promise<string[] | undefined> => {
    const { body, result } = await askWhole('/IWishlistService/GetWishlist/v1/', {
      steamid: steamId,
    })
    const wished = wishlistFromSteam(body, result)
    if (!wished) throw new SourceError('unreachable', 'Steam listed a wishlist in a new shape.')
    return wished === 'private' ? undefined : wished
  }

  /** The account's name on Steam, for the page. */
  const playerName = async (steamId: string): Promise<string | undefined> => {
    const parsed = steamPlayersSchema.safeParse(
      await ask('/ISteamUser/GetPlayerSummaries/v2/', { steamids: steamId }),
    )
    if (!parsed.success) return undefined
    return parsed.data.response.players.find((player) => player.steamid === steamId)?.personaname
  }

  /**
   * What the store says of these apps, as `read` takes it from each answer.
   * The apps go a hundred to a request, four requests at a time; an app whose
   * request failed is left out, to be asked again.
   */
  const storeItems = async <App extends { storeId: string }, Said>(
    apps: readonly App[],
    read: (answer: SteamStoreItems, batch: readonly App[]) => Map<string, Said>,
  ): Promise<Map<string, Said>> => {
    const batches: (readonly App[])[] = []
    for (let i = 0; i < apps.length; i += APPS_PER_REQUEST) {
      batches.push(apps.slice(i, i + APPS_PER_REQUEST))
    }
    const said = new Map<string, Said>()
    for (let i = 0; i < batches.length; i += 4) {
      const answers = await Promise.allSettled(
        batches.slice(i, i + 4).map(async (batch) => {
          const parsed = steamStoreItemsSchema.safeParse(
            await ask('/IStoreBrowseService/GetItems/v1/', {
              input_json: storeItemsQuestion(batch.map((app) => app.storeId)),
            }),
          )
          return parsed.success ? read(parsed.data, batch) : new Map<string, Said>()
        }),
      )
      for (const answer of answers) {
        if (answer.status === 'fulfilled') for (const [id, each] of answer.value) said.set(id, each)
      }
    }
    return said
  }

  /** What kind of app each of these is, by the store: a game, a demo, software. */
  const appKinds = (
    apps: readonly { storeId: string; title: string }[],
  ): Promise<Map<string, StoreKindOf>> => storeItems(apps, kindsFromSteam)

  /** The names of these apps from a wishlist, which has none, and which of them are games. */
  const wishedApps = (storeIds: readonly string[]): Promise<Map<string, WishedApp>> =>
    storeItems(
      storeIds.map((storeId) => ({ storeId })),
      wishedFromSteam,
    )

  /**
   * Games' pages on the store, a hundred to a request, each in the first of
   * these countries that shows it: the store keeps some games from some
   * countries. One no country shows is left out.
   */
  const storeGames = async (appIds: readonly string[]): Promise<Map<string, StoreGame>> => {
    const found = new Map<string, StoreGame>()
    for (let at = 0; at < appIds.length; at += APPS_PER_REQUEST) {
      let left = appIds.slice(at, at + APPS_PER_REQUEST)
      for (const country of STORE_COUNTRIES) {
        if (left.length === 0) break
        const parsed = storeGameSchema.safeParse(
          await ask('/IStoreBrowseService/GetItems/v1/', {
            input_json: storeGameQuestion(left, country),
          }),
        )
        if (!parsed.success) {
          throw new SourceError('unreachable', 'Steam described a game in a new shape.')
        }
        for (const item of parsed.data.response.store_items) {
          if (onTheStore(item)) found.set(String(item.id), item)
        }
        left = left.filter((id) => !found.has(id))
      }
    }
    return found
  }

  /**
   * What the store's players say of these apps, a hundred to a request, four
   * requests at a time. `answered` is every app a request came back for, reviews
   * or none: what isn't in it is not known, not without reviews.
   */
  const reviews = async (
    appIds: readonly string[],
  ): Promise<{ reviews: Map<string, SteamReviews>; answered: Set<string> }> => {
    const batches: string[][] = []
    for (let at = 0; at < appIds.length; at += APPS_PER_REQUEST) {
      batches.push(appIds.slice(at, at + APPS_PER_REQUEST))
    }
    const found = new Map<string, SteamReviews>()
    const answered = new Set<string>()
    for (let at = 0; at < batches.length; at += 4) {
      const answers = await Promise.allSettled(
        batches.slice(at, at + 4).map(async (batch) => ({
          batch,
          read: steamReviewsIn(
            await ask('/IStoreBrowseService/GetItems/v1/', {
              input_json: steamReviewsQuestion(batch),
            }),
          ),
        })),
      )
      for (const answer of answers) {
        if (answer.status !== 'fulfilled' || !answer.value.read) continue
        for (const app of answer.value.batch) answered.add(app)
        for (const [app, each] of answer.value.read) found.set(app, each)
      }
    }
    return { reviews: found, answered }
  }

  /** One game's page on the store. Nothing when no country shows it. */
  const storeGame = async (appId: string): Promise<StoreGame | undefined> =>
    (await storeGames([appId])).get(appId)

  /**
   * The account a "Sign in through Steam" answer is for, once Steam has said
   * it sent that answer; undefined for anything else. Steam answers each
   * answer's question once, so an answer cannot be used twice.
   */
  const verifySignIn = async (
    params: URLSearchParams,
    returnTo: string,
  ): Promise<string | undefined> => {
    const claimed = claimedSteamId(params, returnTo)
    if (!claimed) return undefined
    let response: Response
    try {
      response = await send(STEAM_OPENID, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: checkAuthenticationBody(params),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      throw new SourceError('unreachable', 'Steam did not answer whether it signed me in.')
    }
    if (!response.ok) return undefined
    return isValidAnswer(await response.text()) ? claimed : undefined
  }

  return {
    ownedGames,
    wishlist,
    playerName,
    appKinds,
    wishedApps,
    storeGame,
    storeGames,
    reviews,
    verifySignIn,
    gameAchievements,
    achievementTotals,
    playerAchievements,
  }
}

export type Steam = ReturnType<typeof createSteam>

let shared: Steam | undefined
/** This server's Steam, with its key. */
export const steam = (): Steam => (shared ??= createSteam({ key: steamKey }))
