'use client'

import { useEffect } from 'react'

/**
 * Opens the answer the address names (`#faq-hours`) and brings it into view. A page loaded at that
 * address has the browser do so; reached by a link inside Save State, the answer stayed closed and
 * the page at its top.
 */
export function AskedAnswer() {
  useEffect(() => {
    const asked = document.getElementById(window.location.hash.slice(1))
    const answer = asked?.closest('details')
    if (!asked || !answer || answer.open) return
    answer.open = true
    asked.scrollIntoView()
  }, [])
  return null
}
