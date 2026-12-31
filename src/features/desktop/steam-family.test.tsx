import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PlatformRow } from '@/features/platforms/sync-client'

import { readFamilyDaily } from './steam-family'
import { setBridgeForTests } from './tauri'

/** The app's part of syncing once a day: the games a Steam family shares (ADR 015). */

const NOW = 1_800_000_000_000
const HOUR = 60 * 60 * 1000
const ACCOUNT = '76561190000000001'

let daily: boolean
let linked: boolean
let signedIn: boolean
let remaining: number[]
const sent: string[] = []
const app = vi.fn(async (command: string) =>
  command === 'steam_family' ? signedIn : [{ app: '620', name: 'Portal 2' }],
)

beforeEach(() => {
  daily = true
  linked = true
  signedIn = true
  remaining = [1, 0]
  sent.length = 0
  app.mockClear()
  setBridgeForTests(app)
  window.localStorage.clear()
  document.cookie = 'shelf_signed_in=1; path=/'
  window.history.replaceState(null, '', '/en')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = String(input)
    sent.push(path.replace('/api/v1/me/platforms', ''))
    if (path.endsWith('/sync')) {
      return Response.json({ remaining: remaining.shift() ?? 0, version: 5 })
    }
    if (path.endsWith('/family')) return Response.json({})
    const link = { externalId: ACCOUNT, daily } as PlatformRow['link']
    return Response.json([{ source: 'steam', ready: true, link: linked ? link : null }])
  })
})
afterEach(() => {
  setBridgeForTests(undefined)
  vi.restoreAllMocks()
})

describe('a Steam family’s games, once a day', () => {
  it('are not asked for before signing in to Save State, and are right after', async () => {
    document.cookie = 'shelf_signed_in=; path=/; max-age=0'
    await readFamilyDaily(NOW)
    expect(sent).toEqual([])
    document.cookie = 'shelf_signed_in=1; path=/'
    await readFamilyDaily(NOW + 1000)
    expect(sent).toEqual(['', '/steam/family', '/steam/sync', '/steam/sync'])
  })

  it('are read and brought in, and left alone until the next day', async () => {
    await readFamilyDaily(NOW)
    expect(sent).toEqual(['', '/steam/family', '/steam/sync', '/steam/sync'])
    await readFamilyDaily(NOW + 23 * HOUR)
    expect(sent).toHaveLength(4)
    await readFamilyDaily(NOW + 25 * HOUR)
    expect(sent.length).toBeGreaterThan(4)
  })

  it('are tried again in an hour when nobody is signed in', async () => {
    signedIn = false
    await readFamilyDaily(NOW)
    expect(sent).toEqual([''])
    signedIn = true
    await readFamilyDaily(NOW + 2 * HOUR)
    expect(sent).toContain('/steam/family')
  })

  it('are not read where Steam does not sync daily, or is not linked', async () => {
    daily = false
    await readFamilyDaily(NOW)
    daily = true
    linked = false
    await readFamilyDaily(NOW + 2 * HOUR)
    expect(app).not.toHaveBeenCalled()
  })

  it('are left to the card on the page that has it', async () => {
    window.history.replaceState(null, '', '/pt-BR/settings/platforms')
    await readFamilyDaily(NOW)
    expect(sent).toEqual([])
  })
})
