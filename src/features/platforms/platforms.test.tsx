import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AchievementStep } from '@/domain/achievements/achievements'
import type { ItemView, LinkView, NintendoLinkOutcome, SyncStep } from '@/domain/sync/link'
import type { WishlistView } from '@/domain/sync/wishlist'
import { setBridgeForTests } from '@/features/desktop/tauri'
import { useLibraryChange } from '@/features/owner/library-change'
import { renderWithIntl } from '@/test/render'

import { Platforms } from './platforms'
import type { PlatformRow } from './sync-client'

vi.mock('@/i18n/navigation', () => import('@/test/navigation'))

/**
 * The account page's Platforms (ADR 003): Steam and Nintendo unlinked and
 * linked, a sync's steps, Nintendo's link pasted back, and the format
 * question for what Nintendo saw played.
 */

const LINK: LinkView = {
  source: 'steam',
  externalId: '76561190000000001',
  name: 'Ana on Steam',
  daily: true,
  linkedAt: 1,
  readAt: 2,
  syncedAt: 3,
  problem: null,
  counts: { 'on-shelf': 25, adding: 0, 'needs-you': 2, hidden: 0, notSeen: 0, unsorted: 0 },
}

const NINTENDO: LinkView = {
  ...LINK,
  source: 'nintendo',
  externalId: 'a0b1c2d3e4f5a6b7',
  name: 'Ana',
  counts: { 'on-shelf': 0, adding: 0, 'needs-you': 3, hidden: 0, notSeen: 0, unsorted: 0 },
}

const rows = (link: LinkView | null, nintendo: LinkView | null = null): PlatformRow[] => [
  { source: 'steam', ready: true, link },
  { source: 'playstation', ready: false, link: null },
  { source: 'xbox', ready: false, link: null },
  { source: 'nintendo', ready: true, link: nintendo },
]

const played = (id: string, title: string, match?: ItemView['match']): ItemView => ({
  id,
  title,
  storeId: id,
  minutes: 600,
  lastPlayedAt: 1,
  lastSeenAt: 2,
  state: 'needs-you',
  decision: 'pending',
  kind: null,
  ...(match ? { match } : {}),
})

/** What Nintendo saw played, waiting: two games Save State matched, and one it could not. */
const PLAYED: ItemView[] = [
  played('kart', 'Mario Kart 8 Deluxe', {
    igdbId: 26764,
    title: 'Mario Kart 8 Deluxe',
    year: 2017,
    cover: null,
  }),
  played('dread', 'Metroid Dread', {
    igdbId: 15698,
    title: 'Metroid Dread',
    year: 2021,
    cover: null,
  }),
  played('world', 'Mario Kart World'),
]

const sent: { path: string; method: string; body?: unknown }[] = []
let platforms: PlatformRow[]
let steps: SyncStep[]
/** The steps of reading achievements, after a sync (issue 72). */
let reads: AchievementStep[]
/** Held, the last of those waits for it. */
let lastReadHeld: Promise<unknown> | undefined
let pasted: NintendoLinkOutcome
/** What the needs-you list answers with. */
let listed: ItemView[]
/** Held, an answer about an item waits for it; failing, it is refused. */
let answerHeld: Promise<unknown> | undefined
let answerFails: boolean

beforeEach(() => {
  sent.length = 0
  steps = []
  reads = []
  lastReadHeld = undefined
  pasted = 'linked'
  listed = PLAYED
  answerHeld = undefined
  answerFails = false
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    sent.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (path === '/api/v1/me/platforms') return Response.json(platforms)
    if (path.endsWith('/family') || method === 'DELETE') return Response.json({})
    if (path.endsWith('/sync') || path.endsWith('/answers')) return Response.json(steps.shift())
    if (path.endsWith('/achievements')) {
      if (reads.length === 1) await lastReadHeld
      const read = reads.shift()
      // Asked past the steps given: the hour's allowance is spent.
      return read
        ? Response.json(read)
        : Response.json({ error: { code: 'too-many' } }, { status: 429 })
    }
    if (path === '/api/v1/me/platforms/nintendo/link') {
      // Linked, the platforms read again have the link in place.
      if (pasted === 'linked') platforms = rows(null, NINTENDO)
      return Response.json({ outcome: pasted })
    }
    if (path === '/api/v1/me/platforms/nintendo/items?list=needs-you') return Response.json(listed)
    if (path.startsWith('/api/v1/me/platforms/nintendo/items/')) {
      await answerHeld
      if (answerFails) return new Response(null, { status: 500 })
      return Response.json({ item: { ...PLAYED[0], state: 'on-shelf' }, version: 9 })
    }
    return new Response(null, { status: 404 })
  })
})
afterEach(() => vi.restoreAllMocks())

describe('Platforms', () => {
  it('offers Steam’s own sign-in, and names what comes next', async () => {
    platforms = rows(null)
    renderWithIntl(<Platforms handle="ana" />, 'pt-BR')
    const signIn = await screen.findByRole('link', { name: 'Entrar pela Steam' })
    expect(signIn).toHaveAttribute('href', '/api/v1/me/platforms/steam/connect?locale=pt-BR')
    expect(screen.getByText('PlayStation e Xbox vêm a seguir.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'PlayStation' })).not.toBeInTheDocument()
  })

  it('shows a linked account’s games, and what needs an answer', async () => {
    platforms = rows(LINK)
    renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByText('25 games on your shelf from Steam')).toBeInTheDocument()
    expect(screen.getByText('Linked to Ana on Steam')).toBeInTheDocument()
    expect(screen.getByText('2 games need you')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Sync once a day' })).toBeChecked()
  })

  it('leads to the page for placing the games it brought in that wait', async () => {
    platforms = rows({ ...LINK, counts: { ...LINK.counts, unsorted: 240 } })
    renderWithIntl(<Platforms handle="ana" />, 'pt-BR')
    const place = await screen.findByRole('link', { name: '240 jogos para organizar' })
    // The stand-in for the router writes every link in English.
    expect(place).toHaveAttribute('href', '/en/account/unsorted')
  })

  it('offers no such page while nothing waits', async () => {
    platforms = rows(LINK)
    renderWithIntl(<Platforms handle="ana" />)
    await screen.findByText('25 games on your shelf from Steam')
    expect(screen.queryByRole('link', { name: /to place/ })).not.toBeInTheDocument()
  })

  it('never says a sync was in the future, when the server’s clock runs ahead', async () => {
    platforms = rows({ ...LINK, syncedAt: Date.now() + 5000 })
    renderWithIntl(<Platforms handle="ana" />)
    await screen.findByText('25 games on your shelf from Steam')
    expect(screen.getByText(/^Last synced/)).not.toHaveTextContent(/in \d+ second/)
    expect(screen.getByText(/^Last synced/)).toHaveTextContent('Last synced now')
  })

  it('says how to fix an account that hides its games', async () => {
    platforms = rows({ ...LINK, problem: 'private' })
    renderWithIntl(<Platforms handle="ana" />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/Set My profile and Game details to Public/)
    expect(
      within(alert).getByRole('link', { name: 'your Steam privacy settings' }),
    ).toHaveAttribute('href', 'https://steamcommunity.com/my/edit/settings')
  })

  it('links straight to Steam’s privacy settings, in a tab of its own, named by its words', async () => {
    platforms = rows(null)
    renderWithIntl(<Platforms handle="ana" />, 'pt-BR')
    const settings = await screen.findByRole('link', {
      name: 'suas configurações de privacidade na Steam',
    })
    expect(settings).toHaveAttribute('href', 'https://steamcommunity.com/my/edit/settings')
    expect(settings).toHaveAttribute('target', '_blank')
    expect(settings.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('reads Steam first, then asks for steps until nothing is left', async () => {
    platforms = rows(LINK)
    const after = (added: number, remaining: number, adding: number): SyncStep => ({
      link: { ...LINK, counts: { ...LINK.counts, adding } },
      added,
      wishlisted: 0,
      bought: 0,
      remaining,
      version: 9,
    })
    steps = [after(20, 5, 5), after(5, 0, 0)]
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('25 games came in from Steam.'),
    )
    const asked = sent.filter((each) => each.path.endsWith('/sync'))
    expect(asked.map((each) => each.body)).toEqual([{ read: true }, { read: false }])
  })

  it('reads the games’ achievements once they are in, step after step, saying how far it got', async () => {
    const counts = { games: 25, known: 0, private: 0 }
    platforms = rows({ ...LINK, achievements: counts })
    steps = [
      {
        link: { ...LINK, achievements: counts },
        added: 0,
        wishlisted: 0,
        bought: 0,
        remaining: 0,
        version: 9,
      },
    ]
    let release: () => void = () => {}
    lastReadHeld = new Promise<void>((resolve) => (release = resolve))
    reads = [
      { read: 10, remaining: 15, counts: { ...counts, known: 10 }, problem: null },
      { read: 10, remaining: 5, counts: { ...counts, known: 20 }, problem: null },
      { read: 5, remaining: 0, counts: { ...counts, known: 25 }, problem: null },
    ]
    renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByText('Achievements read for 0 of 25 games')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    expect(await screen.findByText('Reading achievements: 20 of 25…')).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Achievements read from Steam' }),
    ).toHaveAttribute('aria-valuenow', '20')
    // The games are in while their achievements are read, and the card says so.
    expect(screen.getByRole('status')).toHaveTextContent('2 games wait for your answer.')
    expect(screen.getByRole('button', { name: 'Syncing…' })).toBeDisabled()

    platforms = rows({ ...LINK, achievements: { ...counts, known: 25 } })
    release()
    expect(await screen.findByText('Achievements read for 25 of 25 games')).toBeInTheDocument()
    expect(sent.filter((each) => each.path.endsWith('/achievements'))).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeEnabled()
  })

  it('says how to show achievements Steam keeps private, and stops asking', async () => {
    const counts = { games: 25, known: 0, private: 0 }
    platforms = rows({ ...LINK, achievements: counts })
    steps = [
      {
        link: { ...LINK, achievements: counts },
        added: 0,
        wishlisted: 0,
        bought: 0,
        remaining: 0,
        version: 9,
      },
    ]
    reads = [{ read: 0, remaining: 24, counts: { ...counts, private: 1 }, problem: 'private' }]
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Steam keeps your achievements private. Set Game details to Public',
    )
    expect(sent.filter((each) => each.path.endsWith('/achievements'))).toHaveLength(1)
  })

  it('tells a library still open what the sync changed, up to the last step that worked', async () => {
    platforms = rows(LINK)
    const step = { link: LINK, added: 1, wishlisted: 0, bought: 1, remaining: 1, version: 41 }
    // The step after it is not answered as one: the sync ends there.
    steps = [step]
    const Library = () => <output data-testid="library">{useLibraryChange()?.version}</output>
    renderWithIntl(
      <>
        <Platforms handle="ana" />
        <Library />
      </>,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    await waitFor(() => expect(screen.getByTestId('library')).toHaveTextContent('41'))
  })

  it('says the rest come with the next sync when the hour’s reading is spent, not that Steam failed', async () => {
    const counts = { games: 25, known: 0, private: 0 }
    platforms = rows({ ...LINK, achievements: counts })
    steps = [
      {
        link: { ...LINK, achievements: counts },
        added: 0,
        wishlisted: 0,
        bought: 0,
        remaining: 0,
        version: 9,
      },
    ]
    reads = [{ read: 10, remaining: 15, counts: { ...counts, known: 10 }, problem: null }]
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    // The second step is refused: too many this hour.
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'That is a lot at once. The rest come in with the next sync.',
      ),
    )
    expect(screen.queryByRole('alert')).toBeNull()
  })

  describe('and its wishlist', () => {
    const WISHES = { games: 12, adding: 0, problem: null }
    const wishing = (
      wishlist: Partial<WishlistView>,
      step: Partial<SyncStep> = {},
      counts: Partial<LinkView['counts']> = {},
    ): SyncStep => ({
      link: {
        ...LINK,
        counts: { ...LINK.counts, 'needs-you': 0, ...counts },
        wishlist: { ...WISHES, ...wishlist },
      },
      added: 0,
      wishlisted: 0,
      bought: 0,
      remaining: 0,
      version: 9,
      ...step,
    })
    const syncNow = async () => {
      renderWithIntl(<Platforms handle="ana" />)
      await userEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    }
    const says = (text: string) =>
      waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(text))

    it('counts what it put on mine, and says nothing of no games when that is all there is', async () => {
      platforms = rows(wishing({}, {}, { 'on-shelf': 0 }).link)
      renderWithIntl(<Platforms handle="ana" />)
      expect(await screen.findByText('12 games on your wishlist from Steam')).toBeInTheDocument()
      expect(screen.queryByText(/No games on your shelf/)).toBeNull()
    })

    it('says nothing of an empty one', async () => {
      platforms = rows(wishing({ games: 0 }).link)
      renderWithIntl(<Platforms handle="ana" />)
      await screen.findByText('25 games on your shelf from Steam')
      expect(screen.queryByText(/on your wishlist/)).toBeNull()
    })

    it('says what came in, what joined the wishlist and what I bought, over every step', async () => {
      platforms = rows(LINK)
      steps = [
        wishing({ adding: 21 }, { added: 3, bought: 1, remaining: 21 }),
        wishing({ adding: 1 }, { wishlisted: 20, remaining: 1 }),
        wishing({}, { wishlisted: 1 }),
      ]
      await syncNow()
      await says(
        '3 games came in from Steam. 21 games joined your wishlist. 1 game you now own moved from your wishlist to Unsorted.',
      )
    })

    it('is up to date when nothing changed', async () => {
      platforms = rows(LINK)
      steps = [wishing({})]
      await syncNow()
      await says('Up to date with Steam.')
    })

    it('says how to show a private one, and claims no more than the owned games', async () => {
      platforms = rows(LINK)
      steps = [wishing({ problem: 'private' })]
      await syncNow()
      await says('Your owned games are up to date.')
      expect(screen.getByText(/Steam is not showing your wishlist/)).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'your Steam privacy settings' })).toHaveAttribute(
        'href',
        'https://steamcommunity.com/my/edit/settings',
      )
    })

    it('leaves its problem out while the whole account has one', async () => {
      platforms = rows({ ...wishing({ problem: 'unreachable' }).link, problem: 'unreachable' })
      renderWithIntl(<Platforms handle="ana" />)
      await screen.findByRole('alert')
      expect(screen.queryByText(/did not answer for your wishlist/)).toBeNull()
    })
  })

  it('asks before disconnecting, and says the games stay', async () => {
    platforms = rows(LINK)
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    const [card] = screen.getAllByRole('article')
    expect(
      within(card!).getByText(/Your games and wishlist stay here, with their hours/),
    ).toBeVisible()
    expect(sent.some((each) => each.method === 'DELETE')).toBe(false)
  })
})

/** In Save State for Windows, which reads what the account's Steam family shares (ADR 015). */
describe('Steam in Save State for Windows', () => {
  const DAY = 24 * 60 * 60 * 1000
  /** A family's games, as some computer of mine read them that many days ago. */
  const shared = (games: number, days = 0) => ({ games, readAt: Date.now() - days * DAY })
  const step = (family?: LinkView['family']): SyncStep => ({
    link: { ...LINK, counts: { ...LINK.counts, 'needs-you': 0 }, ...(family ? { family } : {}) },
    added: 0,
    wishlisted: 0,
    bought: 0,
    remaining: 0,
    version: 2,
  })
  let signedIn: boolean
  let games: () => Promise<unknown>
  const asked: [string, unknown][] = []

  beforeEach(() => {
    signedIn = true
    games = async () => [{ app: '620', name: 'Portal 2' }]
    asked.length = 0
    window.history.replaceState(null, '', '/en/settings/platforms')
    setBridgeForTests(async (command, args) => {
      asked.push([command, args])
      if (command === 'steam_family') return signedIn
      if (command === 'steam_family_games') return games()
      return undefined
    })
  })
  afterEach(() => setBridgeForTests(undefined))

  const commands = () => asked.map(([command]) => command)
  const calls = () => sent.map((each) => each.path.replace('/api/v1/me/platforms', ''))
  const signInLinks = () => screen.queryAllByRole('link', { name: 'Sign in through Steam' })
  const syncNow = async () =>
    userEvent.click(await screen.findByRole('button', { name: 'Sync now' }))

  it('hands over the family’s games first, in the one sync, and says nothing of its own', async () => {
    platforms = rows(LINK)
    steps = [step(shared(1))]
    renderWithIntl(<Platforms handle="ana" />)
    await syncNow()
    await screen.findByText('Up to date with Steam.')
    expect(sent.find((each) => each.path.endsWith('/family'))?.body).toEqual({
      account: LINK.externalId,
      games: [{ app: '620', name: 'Portal 2' }],
    })
    expect(calls().indexOf('/steam/family')).toBeLessThan(calls().indexOf('/steam/sync'))
    expect(signInLinks()).toEqual([])
  })

  it('reads the family as part of linking, with the one sign-in', async () => {
    window.history.replaceState(null, '', '/en/settings/platforms?steam=linked')
    platforms = rows(LINK)
    steps = [step(shared(1))]
    renderWithIntl(<Platforms handle="ana" />)
    await screen.findByText('Up to date with Steam.')
    expect(calls()).toContain('/steam/family')
    expect(signInLinks()).toEqual([])
  })

  it('sends an empty list for an account in no family', async () => {
    games = () => Promise.reject('nofamily')
    platforms = rows(LINK)
    steps = [step(shared(0))]
    renderWithIntl(<Platforms handle="ana" />)
    await syncNow()
    await screen.findByText('Up to date with Steam.')
    expect(sent.find((each) => each.path.endsWith('/family'))?.body).toMatchObject({ games: [] })
  })

  it('claims no more than the owned games when Steam does not answer for the family', async () => {
    games = () => Promise.reject('steam')
    platforms = rows(LINK)
    steps = [step()]
    renderWithIntl(<Platforms handle="ana" />)
    await syncNow()
    expect(
      await screen.findByText(
        'Your owned games are up to date. Your family’s games could not be read this time. They are read again with the next sync.',
      ),
    ).toBeInTheDocument()
    expect(calls()).not.toContain('/steam/family')
  })

  it('reports no family games missing to an account known to be in no family', async () => {
    games = () => Promise.reject('steam')
    platforms = rows(LINK)
    steps = [step(shared(0))]
    renderWithIntl(<Platforms handle="ana" />)
    await syncNow()
    expect(await screen.findByText('Up to date with Steam.')).toBeInTheDocument()
    expect(screen.queryByText(/family’s games could not be read/)).toBeNull()
  })

  it('asks for the sign-in once more where this computer has none, and syncs the rest', async () => {
    signedIn = false
    platforms = rows(LINK)
    steps = [step()]
    renderWithIntl(<Platforms handle="ana" />)
    const words = await screen.findByText(/^In a Steam family\?/)
    expect(signInLinks()).toHaveLength(1)
    expect(signInLinks()[0]).toHaveAccessibleDescription(words.textContent!)
    await syncNow()
    // Never "up to date with Steam" beside words that say some of it is missing.
    await screen.findByText('Your owned games are up to date.')
    expect(calls()).not.toContain('/steam/family')
  })

  it('asks nothing while another computer read the family’s games in the last seven days', async () => {
    signedIn = false
    platforms = rows({ ...LINK, family: shared(3, 6) })
    steps = [step(shared(3, 6))]
    renderWithIntl(<Platforms handle="ana" />)
    await waitFor(() => expect(commands()).toContain('steam_family'))
    await syncNow()
    expect(await screen.findByText('Up to date with Steam.')).toBeInTheDocument()
    expect(signInLinks()).toEqual([])
  })

  it('says why again once they are over seven days old, and nothing when there is no family', async () => {
    signedIn = false
    platforms = rows({ ...LINK, family: shared(3, 8) })
    const { unmount } = renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByText(/family’s games is over a week old/)).toBeVisible()
    unmount()

    asked.length = 0
    platforms = rows({ ...LINK, family: shared(0, 8) })
    renderWithIntl(<Platforms handle="ana" />)
    await waitFor(() => expect(commands()).toContain('steam_family'))
    expect(signInLinks()).toEqual([])
  })

  it.each([
    ['never read', undefined, true],
    ['read eight days ago', 8, true],
    ['read six days ago', 6, false],
  ])('back from a sign-in not kept, with the list %s', async (_, days, says) => {
    const family = days === undefined ? undefined : shared(3, days)
    signedIn = false
    window.history.replaceState(null, '', '/en/settings/platforms?steam=linked')
    platforms = rows({ ...LINK, ...(family ? { family } : {}) })
    steps = [step(family)]
    renderWithIntl(<Platforms handle="ana" />)
    if (says) {
      expect(await screen.findByText(/couldn’t keep your Steam sign-in/)).toBeInTheDocument()
    } else {
      expect(await screen.findByText('Up to date with Steam.')).toBeInTheDocument()
      expect(signInLinks()).toEqual([])
    }
  })

  it('forgets the sign-in when I disconnect, and when Steam is no longer linked', async () => {
    platforms = rows({ ...LINK, family: shared(3) })
    const { unmount } = renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    expect(screen.getByText(/The Steam family tag comes off/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(commands()).toContain('steam_family_sign_out'))
    unmount()

    asked.length = 0
    platforms = rows(null)
    renderWithIntl(<Platforms handle="ana" />)
    await waitFor(() => expect(commands()).toContain('steam_family_sign_out'))
  })
})

describe('Steam, back from its sign-in', () => {
  it('says nothing changed when a linked account signs in again and Steam does not confirm it', async () => {
    window.history.replaceState(null, '', '/en/settings/platforms?steam=failed')
    platforms = rows(LINK)
    renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('so nothing changed. Try again.')
  })

  it('says another account changed nothing, and starts no sync', async () => {
    window.history.replaceState(null, '', '/en/settings/platforms?steam=other')
    platforms = rows(LINK)
    renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That is a different Steam account, so nothing changed. Your shelf is linked to Ana on Steam. Sign in as Ana on Steam',
    )
    expect(sent.some((each) => each.path.endsWith('/sync'))).toBe(false)
  })
})

describe('Nintendo', () => {
  const step = (counts: Partial<LinkView['counts']>, added = 0, remaining = 0): SyncStep => ({
    link: { ...NINTENDO, counts: { ...NINTENDO.counts, ...counts } },
    added,
    wishlisted: 0,
    bought: 0,
    remaining,
    version: 9,
  })

  it('sends me to Nintendo’s page in a new tab, and asks for the link its button gives', async () => {
    platforms = rows(null)
    renderWithIntl(<Platforms handle="ana" />)
    const signIn = await screen.findByRole('link', { name: 'Sign in on Nintendo’s page' })
    expect(signIn).toHaveAttribute('href', '/api/v1/me/platforms/nintendo/connect?locale=en')
    expect(signIn).toHaveAttribute('target', '_blank')
    expect(screen.getByText(/do not press it. Copy its link instead/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Link Nintendo' })).toBeDisabled()
  })

  it('draws the button whose link to copy, hidden from assistive technology, as the words say it', async () => {
    platforms = rows(null)
    renderWithIntl(<Platforms handle="ana" />, 'pt-BR')
    const picked = await screen.findByText('Copiar endereço do link')
    const picture = picked.closest('[aria-hidden="true"]')
    expect(picture).not.toBeNull()
    expect(picture).toHaveTextContent('Selecionar esta conta')
    // Nothing in it to press: a drawing, not the button.
    expect(within(picture as HTMLElement).queryByRole('button', { hidden: true })).toBeNull()
    expect(screen.getByText(/Copie o link do botão/)).toBeVisible()
  })

  it('says what was wrong with a pasted link, and links nothing', async () => {
    platforms = rows(null)
    pasted = 'not-the-link'
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.type(
      await screen.findByLabelText('Paste the link here.'),
      'https://example.test',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Link Nintendo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/not the link from Nintendo/)
    expect(sent.some((each) => each.path.endsWith('/nintendo/sync'))).toBe(false)
  })

  it('links with the pasted link, then reads Nintendo at once', async () => {
    platforms = rows(null)
    steps = [step({ 'needs-you': 9 })]
    renderWithIntl(<Platforms handle="ana" />)
    const link = 'npf5c38e31cd085304b://auth#session_token_code=a.b.c&state=s'
    await userEvent.type(await screen.findByLabelText('Paste the link here.'), link)
    await userEvent.click(screen.getByRole('button', { name: 'Link Nintendo' }))
    expect(await screen.findByText('Linked to Ana')).toBeInTheDocument()
    await waitFor(() =>
      expect(sent.find((each) => each.path.endsWith('/nintendo/sync'))?.body).toEqual({
        read: true,
      }),
    )
    expect(sent.find((each) => each.path.endsWith('/link'))?.body).toEqual({ link })
  })

  it('asks to sign in again when Nintendo has ended Save State’s session', async () => {
    platforms = rows(null, { ...NINTENDO, problem: 'signed-out' })
    renderWithIntl(<Platforms handle="ana" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Nintendo ended Save State’s sign-in/,
    )
    expect(screen.getByRole('link', { name: 'Sign in on Nintendo’s page' })).toBeInTheDocument()
  })

  it('shows each game Save State matched, and asks whether it is a cartridge or a download', async () => {
    platforms = rows(null, NINTENDO)
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByText('3 games need you'))
    expect(await screen.findByText('Looks like Metroid Dread (2021)')).toBeInTheDocument()
    const [cartridge] = screen.getAllByRole('button', { name: 'Cartridge' })
    expect(cartridge).toHaveAccessibleDescription(/Mario Kart 8 Deluxe/)
    await userEvent.click(cartridge!)
    await waitFor(() =>
      expect(sent.find((each) => each.path.endsWith('/items/kart'))?.body).toEqual({
        kind: 'confirm',
        format: 'physical',
      }),
    )
    // The game Save State could not match is found as Steam's are.
    expect(screen.getAllByRole('button', { name: 'Find it' })).toHaveLength(1)
  })

  it('takes a game off the list with one button, whatever it turned out to be', async () => {
    platforms = rows(null, NINTENDO)
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByText('3 games need you'))
    await screen.findByRole('heading', { name: 'This game could not be found' })
    expect(screen.queryByRole('button', { name: 'Not a game' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Not mine' })).toBeNull()
    const remove = screen.getAllByRole('button', { name: 'Remove from list' })
    expect(remove).toHaveLength(3)
    await userEvent.click(remove.at(-1)!)
    await waitFor(() =>
      expect(sent.find((each) => each.path.includes('/items/'))?.body).toEqual({
        kind: 'dismiss',
        as: 'not_mine',
      }),
    )
  })

  it('pictures each answer beside its word, which alone names the button', async () => {
    platforms = rows(null, NINTENDO)
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByText('3 games need you'))
    await screen.findByText('Looks like Metroid Dread (2021)')
    const answers = [
      ...screen.getAllByRole('button', { name: 'Cartridge' }),
      ...screen.getAllByRole('button', { name: 'Download' }),
      screen.getByRole('button', { name: 'Cartridges' }),
      screen.getByRole('button', { name: 'Downloads' }),
    ]
    for (const answer of answers) {
      expect(answer.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    }
  })

  it('lists the games Save State matched first, then those it could not find, under a heading of their own', async () => {
    platforms = rows(null, NINTENDO)
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByText('3 games need you'))
    const heading = await screen.findByRole('heading', {
      name: 'This game could not be found',
    })
    const after = (one: Node, other: Node) =>
      Boolean(one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING)
    for (const cartridge of screen.getAllByRole('button', { name: 'Cartridge' })) {
      expect(after(cartridge, heading)).toBe(true)
    }
    expect(after(heading, screen.getByRole('button', { name: 'Find it' }))).toBe(true)
  })

  it('shows a game Nintendo lists twice as one, with both its hours, and answers for both', async () => {
    platforms = rows(null, NINTENDO)
    listed = [
      ...PLAYED,
      played('kart-2', 'Mario Kart 8 Deluxe – Nintendo Switch 2 Edition', PLAYED[0]!.match),
    ]
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByText('3 games need you'))
    expect(await screen.findAllByText('Looks like Mario Kart 8 Deluxe (2017)')).toHaveLength(1)
    expect(
      screen.getByText(
        'Nintendo also lists it as Mario Kart 8 Deluxe – Nintendo Switch 2 Edition.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('20 h on Nintendo')).toBeInTheDocument()
    expect(screen.getByText('All 2 games Save State found are:')).toBeInTheDocument()
    const [cartridge] = screen.getAllByRole('button', { name: 'Cartridge' })
    await userEvent.click(cartridge!)
    await waitFor(() =>
      expect(
        sent.filter((each) => each.method === 'POST' && each.path.includes('/items/')),
      ).toEqual([
        expect.objectContaining({ path: expect.stringMatching(/\/items\/kart$/) }),
        expect.objectContaining({ path: expect.stringMatching(/\/items\/kart-2$/) }),
      ]),
    )
  })

  it('takes a game off the list the moment I answer, before Save State has finished', async () => {
    platforms = rows(null, NINTENDO)
    let release = () => {}
    answerHeld = new Promise<void>((resolve) => (release = resolve))
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByText('3 games need you'))
    await screen.findByText('Looks like Mario Kart 8 Deluxe (2017)')
    const [cartridge] = screen.getAllByRole('button', { name: 'Cartridge' })
    await userEvent.click(cartridge!)
    expect(screen.queryByText('Looks like Mario Kart 8 Deluxe (2017)')).toBeNull()
    expect(screen.getByText('Looks like Metroid Dread (2021)')).toBeInTheDocument()
    release()
    // Answered, the list is fetched again; the game stays off it.
    await waitFor(() =>
      expect(sent.filter((each) => each.path.endsWith('/items?list=needs-you'))).toHaveLength(2),
    )
    expect(screen.queryByText('Looks like Mario Kart 8 Deluxe (2017)')).toBeNull()
  })

  it('puts a game back on the list, saying so, when the answer fails', async () => {
    platforms = rows(null, NINTENDO)
    answerFails = true
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByText('3 games need you'))
    const [cartridge] = await screen.findAllByRole('button', { name: 'Cartridge' })
    await userEvent.click(cartridge!)
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work. Try again.')
    expect(screen.getByText('Looks like Mario Kart 8 Deluxe (2017)')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Cartridge' })[0]).toBeEnabled()
  })

  it('says how many games wait for me, not that all is up to date', async () => {
    platforms = rows(null, NINTENDO)
    steps = [step({})]
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('3 games wait for your answer.'),
    )
  })

  it('says one format for every match at once, then puts them on the shelf in steps', async () => {
    platforms = rows(null, NINTENDO)
    steps = [step({ adding: 1 }, 1, 1), step({ 'on-shelf': 2, 'needs-you': 1 }, 1, 0)]
    renderWithIntl(<Platforms handle="ana" />)
    await userEvent.click(await screen.findByText('3 games need you'))
    expect(await screen.findByText('All 2 games Save State found are:')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Downloads' }))
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        '2 games came in from Nintendo. 1 game waits for your answer.',
      ),
    )
    expect(sent.find((each) => each.path.endsWith('/answers'))?.body).toEqual({
      ids: ['kart', 'dread'],
      answer: { kind: 'confirm', format: 'digital' },
    })
  })
})

describe('Platforms, on their way', () => {
  it('draws the cards’ shape while they are read, then the cards', async () => {
    let answer!: (response: Response) => void
    vi.mocked(fetch).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const { container } = renderWithIntl(<Platforms handle="ana" />)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Loading…')
    expect(status).toHaveClass('sr-only')
    expect(container.querySelector('[aria-busy="true"] .ghost')).toBeInTheDocument()

    answer(Response.json(rows(null)))
    await screen.findByRole('heading', { name: 'Steam' })
    expect(container.querySelector('.ghost')).not.toBeInTheDocument()
  })
})
