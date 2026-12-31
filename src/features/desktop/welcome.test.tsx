import { screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { afterSignOut } from '@/features/owner/account'
import { messages, renderWithIntl } from '@/test/render'

import { setBridgeForTests } from './tauri'
import { Welcome, WelcomeInApp } from './welcome'
import { WelcomeInstead } from './welcome-instead'

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
const account = vi.hoisted(() => ({
  status: 'visitor' as 'visitor' | 'checking' | 'signed-in',
  handle: 'ana',
}))
const SHELF = { pathname: '/u/[handle]', params: { handle: 'ana' } }
vi.mock('@/i18n/navigation', async () => ({
  ...(await import('@/test/navigation')),
  useRouter: () => router,
}))
vi.mock('@/features/owner/account', async (actual) => ({
  ...(await actual<object>()),
  useAccount: () => account,
}))

const landing = () =>
  renderWithIntl(
    <div id="landing">
      <WelcomeInstead />
    </div>,
  )
const inApp = () => setBridgeForTests(async () => undefined)

beforeEach(() => {
  account.status = 'visitor'
  window.history.replaceState(null, '', '/en')
  vi.clearAllMocks()
})
afterEach(() => setBridgeForTests(undefined))

describe('the welcome', () => {
  it.each(['en', 'pt-BR'] as const)('says what the app is, and the two ways in (%s)', (locale) => {
    renderWithIntl(<Welcome />, locale)
    const { Welcome: words, Landing, Account } = messages[locale]
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(words.title)
    const [create, signIn] = screen.getAllByRole('link')
    expect(create).toHaveAccessibleName(Landing.create)
    expect(create).toHaveAttribute('href', expect.stringContaining('/sign-up'))
    expect(signIn).toHaveAccessibleName(Account.signIn)
    expect(signIn).toHaveAttribute('href', expect.stringContaining('/sign-in'))
    const cards = within(screen.getByRole('region', { name: words.cardsHeading }))
    expect(cards.getAllByRole('listitem')).toHaveLength(3)
    expect(cards.getAllByRole('heading', { level: 3 })).toHaveLength(3)
  })

  it('stays for someone signed out in the app', () => {
    inApp()
    renderWithIntl(<WelcomeInApp />)
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('goes home in a browser', () => {
    renderWithIntl(<WelcomeInApp />)
    expect(router.replace).toHaveBeenCalledWith('/')
  })

  it('waits to know who is there, and gives way to the shelf of someone signed in', () => {
    inApp()
    account.status = 'checking'
    renderWithIntl(<WelcomeInApp />)
    expect(router.replace).not.toHaveBeenCalled()
    account.status = 'signed-in'
    renderWithIntl(<WelcomeInApp />)
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(SHELF)
  })
})

describe('the landing page, in the app', () => {
  it('gives way to the welcome for someone signed out', () => {
    inApp()
    renderWithIntl(<WelcomeInstead />)
    expect(router.replace).toHaveBeenCalledWith('/welcome')
  })

  it('gives way to the shelf of someone signed in, once that is known', () => {
    inApp()
    account.status = 'checking'
    const { unmount } = landing()
    expect(router.replace).not.toHaveBeenCalled()
    unmount()
    account.status = 'signed-in'
    landing()
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(SHELF)
  })

  it('stays in a browser, signed in or not', () => {
    landing()
    account.status = 'signed-in'
    landing()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('shows the part a link asked for, until that part is left for the page itself', () => {
    const navigation = new EventTarget()
    vi.stubGlobal('navigation', navigation)
    const goTo = (address: string) => {
      window.history.replaceState(null, '', address)
      navigation.dispatchEvent(new Event('currententrychange'))
    }
    inApp()
    account.status = 'signed-in'
    window.history.replaceState(null, '', '/en#faq-hours')
    const { container } = landing()
    const page = container.querySelector('#landing')
    expect(page).toHaveAttribute('data-asked')
    expect(router.replace).not.toHaveBeenCalled()
    // On the way to another page, it is left alone.
    goTo('/en/u/ana/trophies')
    expect(router.replace).not.toHaveBeenCalled()
    goTo('/en')
    expect(page).not.toHaveAttribute('data-asked')
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(SHELF)
    vi.unstubAllGlobals()
  })
})

describe('signing out', () => {
  it('leads to the welcome in the app, and nowhere in a browser', () => {
    afterSignOut(router)
    expect(router.refresh).toHaveBeenCalledOnce()
    expect(router.replace).not.toHaveBeenCalled()
    inApp()
    afterSignOut(router)
    expect(router.replace).toHaveBeenCalledWith('/welcome')
    expect(router.refresh).toHaveBeenCalledOnce()
  })
})
