'use client'

import { useTranslations } from 'next-intl'
import { useId } from 'react'

import { useAdult } from '@/features/library/use-preference'
import { SectionHead } from '@/features/settings/settings-section'
import { Switch } from '@/ui/checkbox'

import { setAdultOfAccount } from './hide-memory'

/**
 * Adult games hidden or shown (spec 3.13), for whoever is not signed in: a choice of this device,
 * on every shelf seen in this browser. Signed in, the account's one switch covers them
 * (`PrivateGames`). It is here, not beside the shelf, so nothing on a shelf shows that anything is
 * hidden.
 */
export function AdultGames() {
  const t = useTranslations('AccountPage.adult')
  const [adult, setAdult] = useAdult()
  const choose = (hidden: boolean) => {
    setAdult(hidden ? 'hidden' : 'shown')
    setAdultOfAccount(false)
  }
  const switchId = useId()
  const bodyId = useId()

  return (
    <section aria-labelledby={`${switchId}-title`} className="grid gap-5 border-t border-line pt-8">
      <SectionHead id={`${switchId}-title`} title={t('title')} scope="device" />
      <p id={bodyId} className="max-w-xl text-pretty text-muted">
        {t('body')}
      </p>
      <div className="flex max-w-xl items-center gap-3">
        <Switch
          id={switchId}
          checked={adult === 'hidden'}
          aria-describedby={bodyId}
          onChange={(event) => choose(event.target.checked)}
        />
        <label htmlFor={switchId} className="text-sm font-medium">
          {t('label')}
        </label>
      </div>
    </section>
  )
}
