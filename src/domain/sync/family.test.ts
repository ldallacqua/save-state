import { describe, expect, it } from 'vitest'

import { familyMarks, isListedByFamily } from './family'

const marks = familyMarks([
  { storeId: '220', igdbId: 233, entryId: null },
  { storeId: '400', igdbId: null, entryId: 'joined' },
])

describe('whether an entry is a Steam family’s game', () => {
  it('is by the game any of its versions is', () => {
    expect(
      isListedByFamily(marks, 'a', [
        { igdbId: 1, steamAppId: null },
        { igdbId: 233, steamAppId: null },
      ]),
    ).toBe(true)
  })

  it('is by its Steam app, for a game IGDB does not have', () => {
    expect(isListedByFamily(marks, 'a', [{ igdbId: null, steamAppId: '400' }])).toBe(true)
  })

  it('is when the list was joined to it', () => {
    expect(isListedByFamily(marks, 'joined', [{ igdbId: 9, steamAppId: null }])).toBe(true)
  })

  it('is not by a game that has neither id', () => {
    expect(isListedByFamily(marks, 'a', [{ igdbId: null, steamAppId: null }])).toBe(false)
    expect(isListedByFamily(familyMarks([]), 'a', [{ igdbId: 233, steamAppId: '220' }])).toBe(false)
  })
})
