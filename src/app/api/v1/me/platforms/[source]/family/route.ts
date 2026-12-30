import { apiFamilyStep } from '@/server/api/platforms'
import { bodyOf, written } from '@/server/api/writes'
import { familyMine } from '@/server/services/sync'

/** One step asks IGDB for a few hundred games: well inside a minute. */
export const maxDuration = 60

/**
 * `POST /api/v1/me/platforms/steam/family`: `{ account, games }` keeps the games a Steam family
 * shares, as Save State for Windows read them (ADR 015); `{}` is one step of matching them. The page
 * asks again while `remaining` is above 0.
 */
export async function POST(
  request: Request,
  context: RouteContext<'/api/v1/me/platforms/[source]/family'>,
) {
  const { source } = await context.params
  return written(apiFamilyStep, await familyMine(source, await bodyOf(request)))
}
