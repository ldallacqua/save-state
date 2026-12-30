import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FamilyGame, FamilyView } from '@/domain/sync/family'
import type { LinkView } from '@/domain/sync/link'
import { setBridgeForTests } from '@/features/desktop/tauri'
import { adultPreference, writePreference } from '@/features/library/preferences'
import { renderWithIntl } from '@/test/render'

import { Platforms } from './platforms'
import { useFamily } from './use-family'

vi.mock('@/i18n/navigation', () => import('@/test/navigation'))

/** A Steam family's games in the Steam card (ADR 015), in a browser and in Save State for Windows. */

const ME = '76561190000000001'
const HOUR = 60 * 60 * 1000

const read = (family: Partial<FamilyView> = {}): FamilyView => ({
  readAt: Date.now() - HOUR,
  onShelf: 0,
  unsorted: 0,
  toChoose: 3,
  looking: 0,
  notFound: 1,
  ...family,
})

const GAMES: FamilyGame[] = [
  { app: '1', title: 'Ábaco', year: 2020, cover: null },
  { app: '2', title: 'Balatro', year: 2024, cover: null },
  { app: '3', title: 'Tunic', year: 2022, cover: null },
]

const sent: { path: string; method: string; body?: unknown }[] = []
let link: LinkView
let steps: unknown[]
/** What adding answers: the shelf's new games, or a refusal's status. */
let adds: (apps: string[]) => Response
let undoes: () => Response

const linked = (family?: FamilyView): LinkView => ({
  source: 'steam',
  externalId: ME,
  name: 'Ana on Steam',
  daily: true,
  linkedAt: 1,
  readAt: 2,
  syncedAt: 3,
  problem: null,
  counts: { 'on-shelf': 25, adding: 0, 'needs-you': 0, hidden: 0, notSeen: 0, unsorted: 2 },
  ...(family ? { family } : {}),
})

const step = (family: FamilyView, remaining = 0, unmarked = 0) => ({
  family,
  remaining,
  unmarked,
  version: 9,
})

const undoOf = (app: string) => ({
  entryId: `entry-${app}`,
  gameId: `game-${app}`,
  newEntry: true,
  newVersion: false,
  copyIds: [],
})

const app = vi.fn(async (command: string, _args?: unknown): Promise<unknown> => {
  void _args
  return answers[command]?.()
})
let answers: Record<string, () => unknown>
const refuse = (word: string) => () => {
  throw word
}
const commands = () => app.mock.calls.map(([command]) => command)
const to = (path: string, method = 'POST') =>
  sent.filter((each) => each.path === path && each.method === method)

beforeEach(() => {
  sent.length = 0
  steps = []
  link = linked()
  adds = (apps) =>
    Response.json({
      added: apps.length,
      already: 0,
      undo: apps.map(undoOf),
      family: read({ onShelf: apps.length, unsorted: apps.length, toChoose: 3 - apps.length }),
      version: 10,
    })
  undoes = () => Response.json({ version: 12 })
  answers = { steam_family: () => ({ state: 'out' }) }
  app.mockClear()
  setBridgeForTests(null)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    sent.push({ path, method, body })
    if (path === '/api/v1/me/platforms') {
      return Response.json([{ source: 'steam', ready: true, link }])
    }
    if (path === '/api/v1/me/platforms/steam/family') return Response.json(steps.shift())
    if (path === '/api/v1/me/platforms/steam/family/games') {
      return method === 'GET' ? Response.json(GAMES) : adds((body as { apps: string[] }).apps)
    }
    if (path.includes('undo')) return undoes()
    if (method === 'DELETE') return Response.json({ removed: 0, version: 11 })
    return new Response(null, { status: 404 })
  })
})

afterEach(() => {
  setBridgeForTests(undefined)
  vi.restoreAllMocks()
})

const openPicker = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Choose games' }))
  const dialog = await screen.findByRole('dialog', { name: 'Choose family games' })
  await within(dialog).findByRole('checkbox', { name: /Balatro/ })
  return dialog
}

describe('A Steam family in a browser', () => {
  it('says the Windows app can bring its games, until it has', async () => {
    renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByText(/^In a Steam family\?/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Download for Windows' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign in to Steam' })).not.toBeInTheDocument()
  })

  it('shows what the app read, and counts its games among those to place', async () => {
    link = linked(read({ onShelf: 42, unsorted: 6, toChoose: 312 }))
    renderWithIntl(<Platforms handle="ana" />)
    const onShelf = await screen.findByRole('link', { name: '42 Steam family games on your shelf' })
    expect(onShelf).toHaveAttribute('href', expect.stringContaining('is'))
    expect(screen.getByText('312 to choose from')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /8 games to place/ })).toBeInTheDocument()
  })

  it('says there is none left to choose', async () => {
    link = linked(read({ onShelf: 3, toChoose: 0, notFound: 0 }))
    renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByText(/^Every family game/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Choose games' })).not.toBeInTheDocument()
  })
})

describe('Choosing family games', () => {
  beforeEach(() => {
    link = linked(read())
  })

  it('starts with none chosen, and finds a title whatever its case and accents', async () => {
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    const dialog = await openPicker(user)
    for (const box of within(dialog).getAllByRole('checkbox')) expect(box).not.toBeChecked()
    expect(within(dialog).getByRole('button', { name: 'Add games' })).toBeDisabled()
    await user.type(within(dialog).getByRole('searchbox'), 'ABACO')
    await waitFor(() => expect(within(dialog).getAllByRole('checkbox')).toHaveLength(1))
    // What the search shows is what Select all takes, and an earlier choice stays.
    await user.click(within(dialog).getByRole('button', { name: /^Select/ }))
    await user.clear(within(dialog).getByRole('searchbox'))
    await waitFor(() => expect(within(dialog).getAllByRole('checkbox')).toHaveLength(3))
    expect(within(dialog).getByRole('checkbox', { name: /Ábaco/ })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: /Tunic/ })).not.toBeChecked()
  })

  it('is one Tab stop, moved in with the arrows', async () => {
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    const dialog = await openPicker(user)
    const boxes = within(dialog).getAllByRole('checkbox')
    expect(boxes.map((box) => box.tabIndex)).toEqual([0, -1, -1])
    boxes[0]!.focus()
    await user.keyboard('{End}')
    expect(boxes[2]).toHaveFocus()
    await user.keyboard('{ArrowUp} ')
    expect(boxes[1]).toBeChecked()
    expect(boxes.map((box) => box.tabIndex)).toEqual([-1, 0, -1])
  })

  it('adds the ones chosen, and says so beside an Undo', async () => {
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    const dialog = await openPicker(user)
    await user.click(within(dialog).getByRole('checkbox', { name: /Balatro/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: /Tunic/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Add 2 games' }))
    expect(await screen.findByText(/^Added 2 family games\./)).toBeInTheDocument()
    expect(to('/api/v1/me/platforms/steam/family/games')[0]!.body).toEqual({ apps: ['2', '3'] })
    expect(screen.getByRole('link', { name: '2 Steam family games on your shelf' })).toBeVisible()
  })

  it('keeps what could not be added chosen', async () => {
    adds = () => Response.json({ error: { code: 'failed' } }, { status: 500 })
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    const dialog = await openPicker(user)
    await user.click(within(dialog).getByRole('checkbox', { name: /Tunic/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Add 1 game' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('1 could not be added.')
    const again = await openPicker(user)
    expect(within(again).getByRole('checkbox', { name: /Tunic/ })).toBeChecked()
  })

  const addAll = async (user: ReturnType<typeof userEvent.setup>) => {
    const dialog = await openPicker(user)
    await user.click(within(dialog).getByRole('button', { name: /^Select/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Add 3 games' }))
    return screen.findByText(/^Added 3 family games\./)
  }

  it('keeps focus in the card when the last game to choose goes, and through its Undo', async () => {
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    const line = await addAll(user)
    expect(screen.queryByRole('button', { name: 'Choose games' })).not.toBeInTheDocument()
    await waitFor(() => expect(line.parentElement).toHaveFocus())
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Took 3 games back off the shelf.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    await waitFor(() => expect(line.parentElement).toHaveFocus())
  })

  it('keeps the Undo when it could not take the games back', async () => {
    undoes = () => Response.json({ error: { code: 'failed' } }, { status: 500 })
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await addAll(user)
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work. Try again.')

    undoes = () => Response.json({ version: 12 })
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Took 3 games back off the shelf.')).toBeInTheDocument()
  })

  it('says how many an Undo cut short has left', async () => {
    const many = Array.from({ length: 70 }, (_, at) => undoOf(`${at}`))
    const Page = () => {
      const games = useFamily({ family: undefined, onBusy, onFamily, onRefresh })
      return (
        <>
          <button onClick={() => void games.undo(many)}>Go</button>
          <p>{games.said?.text}</p>
        </>
      )
    }
    const onBusy = vi.fn()
    const onFamily = vi.fn()
    const onRefresh = vi.fn(async () => undefined)
    let asked = 0
    undoes = () => {
      asked += 1
      return asked === 1
        ? Response.json({ version: 12 })
        : Response.json({ error: { code: 'failed' } }, { status: 500 })
    }
    const user = userEvent.setup()
    renderWithIntl(<Page />)
    await user.click(screen.getByRole('button', { name: 'Go' }))
    expect(
      await screen.findByText(
        'Took 50 games back off the shelf. 20 are still on it. Undo again to take them off.',
      ),
    ).toBeInTheDocument()
  })

  it('goes on adding when the page is left', async () => {
    const many = Array.from({ length: 45 }, (_, at) => `${at}`)
    const Page = () => {
      const games = useFamily({ family: undefined, onBusy, onFamily, onRefresh })
      return <button onClick={() => void games.put(many)}>Go</button>
    }
    const onBusy = vi.fn()
    const onFamily = vi.fn()
    const onRefresh = vi.fn(async () => undefined)
    const user = userEvent.setup()
    const page = renderWithIntl(<Page />)
    await user.click(screen.getByRole('button', { name: 'Go' }))
    page.unmount()
    await waitFor(() => expect(to('/api/v1/me/platforms/steam/family/games')).toHaveLength(3))
  })

  it('says how many games for adults this device hides', async () => {
    writePreference(adultPreference, 'hidden')
    const answer = vi.mocked(globalThis.fetch).getMockImplementation()!
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) =>
      String(input).endsWith('/family/games')
        ? Response.json(GAMES.map((game) => ({ ...game, adult: true })))
        : answer(input, init),
    )
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await user.click(await screen.findByRole('button', { name: 'Choose games' }))
    expect(
      await screen.findByText('3 games for adults are hidden on this device.'),
    ).toBeInTheDocument()
    writePreference(adultPreference, 'shown')
  })

  it('says which IGDB does not have when none is left to choose', async () => {
    link = linked(read({ toChoose: 0, notFound: 2 }))
    renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByText(/^2 family games weren’t found on IGDB/)).toBeInTheDocument()
  })

  it('reads the games again when asked, and goes on to the search', async () => {
    let fails = true
    const answer = vi.mocked(globalThis.fetch).getMockImplementation()!
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) =>
      fails && String(input).endsWith('/family/games')
        ? new Response(null, { status: 500 })
        : answer(input, init),
    )
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await user.click(await screen.findByRole('button', { name: 'Choose games' }))
    const again = await screen.findByRole('button', { name: 'Try again' })
    await user.click(again)
    await waitFor(() => expect(again).not.toHaveAttribute('aria-disabled'))
    expect(again).toHaveFocus()
    fails = false
    await user.click(again)
    expect(await screen.findByRole('searchbox')).toHaveFocus()
  })
})

describe('A Steam family in Save State for Windows', () => {
  beforeEach(() => setBridgeForTests(app))

  const listOf = GAMES.map(({ app, title }) => ({ app, name: title }))

  it('shows nothing in an app from before families', async () => {
    answers = { steam_family: refuse('failed') }
    renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByText('Linked to Ana on Steam')).toBeInTheDocument()
    await waitFor(() => expect(commands()).toContain('steam_family'))
    await waitFor(() => expect(document.querySelector('[data-ghost]')).toBeNull())
    expect(screen.queryByText(/Steam family/)).not.toBeInTheDocument()
  })

  it('signs in on Steam’s page, sends the list alone, and offers it to choose from', async () => {
    let signedIn: (account: unknown) => void = () => undefined
    answers.steam_family_sign_in = () => new Promise((resolve) => (signedIn = resolve))
    answers.steam_family_games = () => listOf
    steps = [step(read({ looking: 3, toChoose: 0 }), 3), step(read())]
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await user.click(await screen.findByRole('button', { name: 'Sign in to Steam' }))
    expect(
      await screen.findByText(/^Sign in to Steam in the window that opened/),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Show Steam’s window' })).toHaveFocus(),
    )
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeDisabled()
    expect(app).toHaveBeenCalledWith('steam_family_sign_in', {
      account: ME,
      title: 'store.steampowered.com: sign in to Steam',
    })
    signedIn({ state: 'in', account: ME })
    expect(await screen.findByRole('button', { name: 'Choose games' })).toBeInTheDocument()
    expect(to('/api/v1/me/platforms/steam/family').map((each) => each.body)).toEqual([
      { account: ME, games: listOf },
      {},
    ])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sync now' })).toBeEnabled())
  })

  it('picks up a sign-in that ended in a window left open from before', async () => {
    answers.steam_family_sign_in = refuse('busy')
    answers.steam_family_games = () => listOf
    steps = [step(read())]
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await user.click(await screen.findByRole('button', { name: 'Sign in to Steam' }))
    expect(
      await screen.findByText(/^Sign in to Steam in the window that opened/),
    ).toBeInTheDocument()

    answers.steam_family = () => ({ state: 'in', account: ME })
    await user.click(await screen.findByRole('button', { name: 'Sign in to Steam' }))
    expect(await screen.findByRole('button', { name: 'Choose games' })).toBeInTheDocument()
    expect(commands().filter((command) => command === 'steam_family_sign_in')).toHaveLength(1)
  })

  it('takes the window closed for a change of mind, not a failure', async () => {
    answers.steam_family_sign_in = refuse('closed')
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await user.click(await screen.findByRole('button', { name: 'Sign in to Steam' }))
    expect(await screen.findByText(/^Steam’s window closed/)).toHaveAttribute('role', 'status')
    expect(to('/api/v1/me/platforms/steam/family')).toEqual([])
  })

  it('reads nothing for another Steam account', async () => {
    answers.steam_family_sign_in = refuse('other')
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await user.click(await screen.findByRole('button', { name: 'Sign in to Steam' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^That is a different Steam account.*Sign in as Ana on Steam\.$/,
    )
    expect(commands()).not.toContain('steam_family_games')
  })

  it('takes no tag off when Steam does not answer', async () => {
    link = linked(read({ onShelf: 4 }))
    answers.steam_family = () => ({ state: 'in', account: ME })
    answers.steam_family_games = refuse('steam')
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await user.click(await screen.findByRole('button', { name: 'Read again' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(to('/api/v1/me/platforms/steam/family')).toEqual([])
    expect(screen.getByRole('link', { name: /^4 Steam family games/ })).toBeInTheDocument()
  })

  it('takes the tag off when the account has left its family', async () => {
    link = linked(read({ onShelf: 4 }))
    answers.steam_family = () => ({ state: 'in', account: ME })
    answers.steam_family_games = refuse('nofamily')
    steps = [step(read({ toChoose: 0, notFound: 0 }), 0, 4)]
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await user.click(await screen.findByRole('button', { name: 'Read again' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/so the Steam family tag came off/)
    expect(screen.queryByText('No Steam family games to add.')).not.toBeInTheDocument()
    expect(to('/api/v1/me/platforms/steam/family')[0]!.body).toEqual({ account: ME, games: [] })
  })

  it('reads a list a day old again by itself, and says nothing if Steam is not there', async () => {
    link = linked(read({ readAt: Date.now() - 30 * HOUR }))
    answers.steam_family = () => ({ state: 'in', account: ME })
    answers.steam_family_games = refuse('steam')
    renderWithIntl(<Platforms handle="ana" />)
    await waitFor(() => expect(commands()).toContain('steam_family_games'))
    expect(await screen.findByRole('button', { name: 'Read again' })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(commands()).not.toContain('steam_family_sign_in')
  })

  it('signs out once asked, and keeps the games', async () => {
    link = linked(read({ onShelf: 4 }))
    answers.steam_family = () => ({ state: 'in', account: ME })
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await user.click(await screen.findByRole('button', { name: 'Sign out on this computer' }))
    expect(commands()).not.toContain('steam_family_sign_out')
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText(/^Your Steam link still syncs/)).toBeInTheDocument()
    expect(commands()).toContain('steam_family_sign_out')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Sign in to Steam' })).toHaveFocus(),
    )
    expect(screen.getByRole('link', { name: /^4 Steam family games/ })).toBeInTheDocument()
  })

  it('leaves no sign-in behind when Steam is disconnected', async () => {
    link = linked(read({ onShelf: 4 }))
    answers.steam_family = () => ({ state: 'in', account: ME })
    const user = userEvent.setup()
    renderWithIntl(<Platforms handle="ana" />)
    await screen.findByRole('button', { name: 'Read again' })
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(screen.getByText(/The Steam family tag comes off/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Disconnect/ }))
    await waitFor(() => expect(commands()).toContain('steam_family_sign_out'))
  })
})
