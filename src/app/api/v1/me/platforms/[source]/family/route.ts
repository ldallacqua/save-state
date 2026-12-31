import { apiLink } from '@/server/api/platforms'
import { bodyOf, written } from '@/server/api/writes'
import { familyMine } from '@/server/services/sync'

/**
 * `POST /api/v1/me/platforms/steam/family`: `{ account, games }` keeps the games a Steam family
 * shares, as Save State for Windows read them (ADR 015). The sync's next steps put them on the shelf.
 */
export async function POST(
  request: Request,
  context: RouteContext<'/api/v1/me/platforms/[source]/family'>,
) {
  const { source } = await context.params
  return written(apiLink, await familyMine(source, await bodyOf(request)))
}
