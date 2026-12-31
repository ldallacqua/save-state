import { describe, expect, it } from 'vitest'

import { FAMILY_FRESH_MS, familyIsStale } from './link'

const NOW = Date.UTC(2026, 11, 31)

describe('whether a Steam family’s games wait for a computer to read them', () => {
  it('waits when no computer ever read them', () => {
    expect(familyIsStale(undefined, NOW)).toBe(true)
  })

  it('waits only once the last reading is over seven days old', () => {
    expect(familyIsStale({ games: 48, readAt: NOW - FAMILY_FRESH_MS }, NOW)).toBe(false)
    expect(familyIsStale({ games: 48, readAt: NOW - FAMILY_FRESH_MS - 1 }, NOW)).toBe(true)
  })

  it('never waits for an account in no family', () => {
    expect(familyIsStale({ games: 0, readAt: 0 }, NOW)).toBe(false)
  })
})
