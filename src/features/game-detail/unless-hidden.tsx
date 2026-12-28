'use client'

import { useEffect, useState, type ReactNode } from 'react'

import { useAdult } from '@/features/library/use-preference'
import { useIsMine } from '@/features/owner/account'
import { useHiddenNow } from '@/features/owner/hidden-now'

import { GameMissing } from './game-missing'
import { usePageTitle } from './use-page-title'

/**
 * Whether one's own account made this adult game public itself: it then stays on its screen (spec
 * 3.13). Only its own file says so, as this page was built for everyone.
 */
const useOnPurpose = (handle: string, slug: string, asked: boolean): boolean => {
  const ask = useIsMine(handle) && asked
  const [found, setFound] = useState<string>()
  useEffect(() => {
    if (!ask) return
    let current = true
    void import('@/features/library/use-library')
      .then(({ loadMine }) => loadMine())
      .then((library) => {
        const game = library.games.find((each) => each.slug === slug)
        if (current && game && !game.adult) setFound(slug)
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [ask, slug])
  return ask && found === slug
}

/**
 * A game's page, unless this device hides adult games and it is one (spec 3.13), or its own account
 * makes it private and hides those from itself (spec 11.1): then there is no such game, in the
 * words of any address without one, so nothing on the screen says that something is hidden.
 */
export function UnlessHidden({
  handle,
  slug,
  title,
  adult = false,
  children,
}: {
  handle: string
  slug: string
  title: string
  adult?: boolean
  children: ReactNode
}) {
  const [adultGames] = useAdult()
  const privately = useHiddenNow(handle, slug)
  const adultHidden = adult && adultGames === 'hidden'
  const onPurpose = useOnPurpose(handle, slug, adultHidden)
  const hidden = (adultHidden && !onPurpose) || privately
  // While hidden, the tab said there is no game: shown again, it takes the game's name back.
  usePageTitle(!hidden && (adult || privately === false) ? title : undefined)
  if (hidden) return <GameMissing />
  // `display: contents`: the page stands as it would without it.
  return onPurpose ? (
    <div className="contents" data-on-purpose>
      {children}
    </div>
  ) : (
    children
  )
}
