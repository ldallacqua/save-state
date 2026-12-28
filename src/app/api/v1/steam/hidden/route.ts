import { apiSteamHidden, apiSteamHiddenChanges, pluginAnswer } from '@/server/api/steam'
import { bodyOf, refused } from '@/server/api/writes'
import { noteHiddenFromSteam } from '@/server/services/steam-private'

/**
 * `POST /api/v1/steam/hidden`: what the plugin puts in Steam's Hidden and takes out, so that any
 * computer of the account can undo it (ADR 013). Answers with all of it; with nothing to say, it
 * only reads. The Steam user goes in the body: an address may end up in a log.
 */
export async function POST(request: Request) {
  const parsed = apiSteamHiddenChanges.safeParse(await bodyOf(request))
  if (!parsed.success) return refused({ ok: false, reason: 'invalid' })
  const { steamUser, ...notes } = parsed.data
  return pluginAnswer(apiSteamHidden, await noteHiddenFromSteam(request, steamUser, notes))
}
