'use client'

import { useLocale, useTranslations } from 'next-intl'

import type { LinkPage } from '@/domain/sync/link'
import { Link } from '@/i18n/navigation'

import { connectAddress } from './sync-client'

/**
 * "Sign in through Steam", the one way in to Steam: a plain link, so the window leaves for Steam's own
 * page and comes back to `page`. Valve asks for its own button where its sign-in is offered: this is
 * sits_01.png from steamcommunity.com/dev, served from here, as the pages' rules allow images only
 * from our own origin and IGDB's.
 */
export function SteamSignIn({
  page,
  describedBy,
}: {
  page: LinkPage
  /** The words that say why, when they are more than the card's. */
  describedBy?: string
}) {
  const t = useTranslations('Sync')
  const locale = useLocale()
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <a
        href={connectAddress('steam', locale, page)}
        aria-describedby={describedBy}
        className="inline-flex rounded-[3px] transition-[filter] duration-quick ease-settle hover:brightness-125"
      >
        {/* Valve's fixed artwork at its own size: next/image would only add a request. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/platforms/sign-in-through-steam.png"
          width={180}
          height={35}
          alt={t('steam.signIn')}
        />
      </a>
      <Link
        href="/privacy"
        className="text-sm underline decoration-1 underline-offset-4 hover:decoration-2"
      >
        {t('kept')}
      </Link>
    </div>
  )
}
