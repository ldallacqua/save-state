'use client'

import { useTranslations } from 'next-intl'
import { useId } from 'react'

import type { LinkPage } from '@/domain/sync/link'
import { SteamSignIn } from '@/features/platforms/steam-sign-in'

import { AppWords } from './app-words'

/**
 * Why Steam is worth signing in to here: `offer`, no computer ever read a family's games; `known`, none
 * has for over seven days; `not-kept`, just signed in, and nothing was kept.
 */
export type WhyHere = 'offer' | 'known' | 'not-kept'

function Notice({ why, page }: { why: WhyHere; page: LinkPage }) {
  const t = useTranslations('SteamHere')
  const id = useId()
  return (
    <div className="grid gap-3">
      <p id={id} className="max-w-xl text-sm text-pretty text-muted">
        {t(why)}
      </p>
      <SteamSignIn page={page} describedBy={id} />
    </div>
  )
}

/**
 * In Save State for Windows, on a card already linked, while this computer has no Steam sign-in and no
 * other one keeps a Steam family's games up to date (ADR 015): the same sign-in as linking, once more.
 */
export function SteamSignInHere(props: { why: WhyHere; page: LinkPage }) {
  return (
    <AppWords>
      <Notice {...props} />
    </AppWords>
  )
}
