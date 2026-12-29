import { act, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { useRowWindow } from './use-row-window'

/** Where the grid stands on the page, which jsdom does not lay out. */
let top = 0
let observers: { watched: Set<Element>; tell: () => void }[] = []

/** What a browser does when these elements change size. */
const resized = (element: Element) => {
  for (const { watched, tell } of observers) if (watched.has(element)) tell()
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))

beforeEach(() => {
  observers = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      watched = new Set<Element>()
      constructor(callback: ResizeObserverCallback) {
        observers.push({
          watched: this.watched,
          tell: () => callback([], this as unknown as ResizeObserver),
        })
      }
      observe(element: Element) {
        this.watched.add(element)
      }
      unobserve(element: Element) {
        this.watched.delete(element)
      }
      disconnect() {
        this.watched.clear()
      }
    },
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, top, 1000, 2000),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Grid() {
  const ref = useRef<HTMLDivElement>(null)
  const rows = useRowWindow(ref, 20)
  return (
    <div ref={ref} style={{ gridAutoRows: '100px', gridTemplateColumns: '1000px' }}>
      <output>{rows ? rows.end - rows.start : 'unmeasured'}</output>
    </div>
  )
}

it('draws the rows a shelf folded above brings into view, with no scroll', async () => {
  top = 5000
  render(<Grid />)
  await act(nextFrame)
  expect(screen.getByRole('status')).toHaveTextContent('0')

  // The shelf above folds: this one moves up as it is, and the page gets shorter.
  top = 100
  await act(async () => {
    resized(document.body)
    await nextFrame()
  })
  expect(Number(screen.getByRole('status').textContent)).toBeGreaterThan(5)
})
