import { apiFamilyAdded, apiFamilyGames } from '@/server/api/platforms'
import { bodyOf, ownerRead, written } from '@/server/api/writes'
import { addFamilyMine, listFamilyMine } from '@/server/services/sync'

/** Twenty games go on the shelf a request: well inside a minute. */
export const maxDuration = 60

type Context = RouteContext<'/api/v1/me/platforms/[source]/family/games'>

/** `GET /api/v1/me/platforms/steam/family/games`: the family's games not on the shelf, by name. */
export async function GET(_request: Request, context: Context) {
  const { source } = await context.params
  return ownerRead(apiFamilyGames, await listFamilyMine(source))
}

/** `POST /api/v1/me/platforms/steam/family/games`: `{ apps }`, twenty at most, onto the shelf. */
export async function POST(request: Request, context: Context) {
  const { source } = await context.params
  return written(apiFamilyAdded, await addFamilyMine(source, await bodyOf(request)))
}
