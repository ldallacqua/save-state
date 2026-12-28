import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'

import { adultPreference, readPreference, writePreference } from '@/features/library/preferences'

import { accountChanged, forgetAccount, signedInAccount, useAccount } from './account'
import { HINT, hintScript } from './account-hint'
import { setAdultOfAccount, setHideWaits } from './hide-memory'
import { hideWaits } from './hide-waits'

/**
 * What a page built ahead of time is built as. A public page is drawn for a
 * visitor, which most who see it are. A page only for an account is drawn as
 * its ghosts, or it would first tell someone signed in to sign in.
 */

const Asks = ({ ahead }: { ahead?: 'checking' }) => useAccount(ahead).status

describe('the hint on <html>', () => {
  const run = new Function(hintScript)
  const page = document.documentElement

  afterEach(() => {
    delete page.dataset.hinted
    document.cookie = `${HINT}=; Max-Age=0`
    document.cookie = 'NEXT_LOCALE=; Max-Age=0'
  })

  it('is there before the first paint where the browser has signed in', () => {
    // After another cookie, as it stands in a real browser.
    document.cookie = 'NEXT_LOCALE=pt-BR'
    document.cookie = `${HINT}=1`
    run()
    expect(page).toHaveAttribute('data-hinted')
  })

  it('is not there for anyone else', () => {
    run()
    expect(page).not.toHaveAttribute('data-hinted')
  })

  it('goes once the account is known to be nobody, so no ghost stays for good', () => {
    page.dataset.hinted = ''
    forgetAccount()
    expect(page).not.toHaveAttribute('data-hinted')
  })
})

describe('useAccount, on the server', () => {
  it('answers a visitor for a public page', () => {
    expect(renderToString(<Asks />)).toBe('visitor')
  })

  it('answers checking for a page only for an account', () => {
    expect(renderToString(<Asks ahead="checking" />)).toBe('checking')
  })
})

describe('adult games, signed in (spec 3.13)', () => {
  const ANA = { handle: 'ana', name: 'Ana', shelfPublic: true }
  afterEach(() => {
    forgetAccount()
    setHideWaits(null)
    setAdultOfAccount(false)
    writePreference(adultPreference, 'shown')
  })

  it('go by the account’s one switch, whatever this browser showed', () => {
    accountChanged({ ...ANA, hidePrivate: true })
    expect(readPreference(adultPreference)).toBe('hidden')
    accountChanged({ ...ANA, hidePrivate: false })
    expect(readPreference(adultPreference)).toBe('shown')
    expect(hideWaits()).toBeNull()
  })

  it('stay hidden where this browser hid them itself, and the account is told to hide, once', () => {
    writePreference(adultPreference, 'hidden')
    accountChanged({ ...ANA, hidePrivate: false })
    expect(signedInAccount()).toMatchObject({ hidePrivate: true, hiding: true })
    expect(hideWaits()).toBe('ana')

    // Shown again anywhere from then on, this browser follows.
    setHideWaits(null)
    accountChanged({ ...ANA, hidePrivate: false })
    expect(signedInAccount()?.hidePrivate).toBe(false)
    expect(readPreference(adultPreference)).toBe('shown')
  })

  it('stay as they were after signing out', () => {
    accountChanged({ ...ANA, hidePrivate: true })
    forgetAccount()
    expect(readPreference(adultPreference)).toBe('hidden')
  })
})
