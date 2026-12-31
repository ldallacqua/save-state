'use client'

import { useEffect } from 'react'

import { libraryHref } from '@/features/library/shelf-address'
import { useAccount } from '@/features/owner/account'
import { useRouter } from '@/i18n/navigation'

import { inDesktopApp } from './tauri'

/**
 * On the landing page: in the app, someone signed in is taken to their shelf instead, and anyone
 * else to the welcome. The page is about getting the app they are in; landing.css keeps it from
 * showing on the way. Only a link to a part of it ("How hours are counted") opens it for someone
 * signed in, until that part is left for the page itself, as the header's logo does.
 */
export function WelcomeInstead() {
  const router = useRouter()
  const account = useAccount('checking')
  const { status } = account
  const handle = account.status === 'signed-in' ? account.handle : undefined
  useEffect(() => {
    if (!inDesktopApp() || status === 'checking') return
    if (handle === undefined) return router.replace('/welcome')
    const here = window.location.pathname
    const look = () => {
      // Already on the way to another page: it is not this one's to say where.
      if (window.location.pathname !== here) return
      const page = document.getElementById('landing')
      if (window.location.hash) page?.setAttribute('data-asked', '')
      else if (page) {
        page.removeAttribute('data-asked')
        router.replace(libraryHref(handle))
      }
    }
    look()
    // The router changes the address without a `hashchange`; the app's web view tells of it here.
    window.navigation?.addEventListener('currententrychange', look)
    return () => window.navigation?.removeEventListener('currententrychange', look)
  }, [router, status, handle])
  return null
}
