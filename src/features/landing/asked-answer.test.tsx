import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AskedAnswer } from './asked-answer'

const scrolled = vi.fn()
const page = () =>
  render(
    <>
      {['hours', 'free'].map((question) => (
        <details key={question}>
          <summary>{question}</summary>
          <p id={`faq-${question}`}>…</p>
        </details>
      ))}
      <AskedAnswer />
    </>,
  ).container
const open = (container: HTMLElement) =>
  [...container.querySelectorAll('details')].map((each) => each.open)

afterEach(() => {
  window.history.replaceState(null, '', '/en')
  vi.restoreAllMocks()
  scrolled.mockClear()
})

describe('the answer an address names', () => {
  it('is opened and brought into view, alone', () => {
    Element.prototype.scrollIntoView = scrolled
    window.history.replaceState(null, '', '/en#faq-hours')
    expect(open(page())).toEqual([true, false])
    expect(scrolled).toHaveBeenCalledOnce()
  })

  it('stays closed when the address names none', () => {
    Element.prototype.scrollIntoView = scrolled
    expect(open(page())).toEqual([false, false])
    window.history.replaceState(null, '', '/en#how')
    expect(open(page())).toEqual([false, false])
    expect(scrolled).not.toHaveBeenCalled()
  })
})
