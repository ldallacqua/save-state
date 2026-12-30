'use client'

import { ListPlusIcon } from 'lucide-react'
import { useFormatter, useNow, useTranslations } from 'next-intl'
import dynamic from 'next/dynamic'
import { useId, useState, type ReactNode } from 'react'

import { DOWNLOAD_WINDOWS } from '@/domain/desktop/release'
import type { FamilyView } from '@/domain/sync/family'
import { inDesktopApp } from '@/features/desktop/tauri'
import { libraryHref } from '@/features/library/shelf-address'
import { Link } from '@/i18n/navigation'
import { Button } from '@/ui/button'
import { cn } from '@/ui/cn'
import { Ghosts } from '@/ui/ghosts'
import { Progress } from '@/ui/progress'

import { FamilyPicker } from './family-picker'
import { useFamily, type FamilyWork } from './use-family'

type Games = ReturnType<typeof useFamily>

export type SteamFamilyProps = {
  /** The Steam account linked, by its id. */
  account: string
  /** That account's name on Steam. */
  name: string | null
  /** Undefined until Save State for Windows has read the list. */
  family: FamilyView | undefined
  handle: string
  /** Whether the app may read the list again by itself, here. */
  reads: boolean
  /** A sync is under way: the family's games wait for it. */
  waits: boolean
  onBusy: (busy: boolean) => void
  onFamily: (family: FamilyView) => void
  onRefresh: () => Promise<void>
}

/** The app's own part, with its own words: fetched in the app alone. */
const InApp = dynamic(
  () => import('@/features/desktop/steam-family-app').then((it) => it.SteamFamilyInApp),
  {
    ssr: false,
    loading: () => (
      <div className="border-t border-line pt-4">
        <Ghosts lines={3} className="max-w-xl" />
      </div>
    ),
  },
)

const link =
  'w-fit rounded-[2px] py-0.5 underline decoration-1 underline-offset-4 hover:decoration-2'

/**
 * What is being done, or what came of it, with its Undo. The line is always in the page, empty or not,
 * so a screen reader hears it change, and it takes focus when the button pressed has gone.
 */
export function FamilyMessage({
  games,
  doing,
  busy,
}: {
  games: Pick<Games, 'said' | 'undo' | 'message'>
  doing?: string | undefined
  busy: boolean
}) {
  const add = useTranslations('Add')
  const { said, undo, message } = games
  const alarm = !doing && said?.tone === 'trouble' && !said.quiet
  const text = doing ?? said?.text
  const box = 'max-w-xl rounded-control border border-line-strong px-4 py-3 text-sm text-pretty'
  const added = doing ? undefined : said?.undo
  return (
    <div
      ref={message}
      tabIndex={-1}
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-2', !text && 'sr-only')}
    >
      <p
        role="status"
        className={cn(
          !text || alarm
            ? 'sr-only'
            : !doing && said?.tone === 'trouble'
              ? box
              : 'text-sm text-pretty text-muted',
        )}
      >
        {alarm ? null : text}
      </p>
      {alarm ? (
        <p role="alert" className={box}>
          {text}
        </p>
      ) : null}
      {added ? (
        <Button
          variant="ghost"
          size="sm"
          aria-disabled={busy || undefined}
          className="aria-disabled:opacity-50"
          onClick={busy ? undefined : () => void undo(added)}
        >
          {add('undo')}
        </Button>
      ) : null}
    </div>
  )
}

/** The family's part of the card: its title, what is known of its games, and what can be done. */
export function FamilyPart({
  family,
  handle,
  work,
  explained = false,
  children,
  actions,
}: {
  family: FamilyView | undefined
  handle: string
  work?: FamilyWork | undefined
  /** What was just said tells why there are no games. */
  explained?: boolean
  /** Said between the figures and the buttons. */
  children?: ReactNode
  actions?: ReactNode
}) {
  const t = useTranslations('Sync')
  const add = useTranslations('Add')
  const format = useFormatter()
  const now = useNow({ updateInterval: 60_000 })
  const id = useId()
  const shares = family
    ? family.onShelf + family.toChoose + family.looking + family.notFound > 0
    : false
  return (
    <section aria-labelledby={id} className="grid gap-3 border-t border-line pt-4">
      <h4 id={id} className="text-sm font-medium">
        {t('family.title')}
      </h4>
      {family ? (
        <div className="grid gap-1 text-sm">
          {!shares && !explained ? <p>{t('family.nothing')}</p> : null}
          {family.onShelf > 0 ? (
            <Link href={libraryHref(handle, { q: 'is:family' })} className={link}>
              {t('family.onShelf', { count: family.onShelf })}
            </Link>
          ) : shares ? (
            <p>{t('family.onShelf', { count: 0 })}</p>
          ) : null}
          {family.toChoose > 0 ? (
            <p>{t('family.toChoose', { count: family.toChoose })}</p>
          ) : family.onShelf > 0 && family.looking === 0 ? (
            <p>{t('family.allHere')}</p>
          ) : null}
          {family.toChoose === 0 && family.notFound > 0 ? (
            <p className="max-w-xl text-pretty text-muted">
              {t('family.unfound', { count: family.notFound })}
            </p>
          ) : null}
          <p className="text-muted">
            {t('family.read', {
              // The server's clock may run a moment ahead of this one: never "in 2 seconds".
              when: format.relativeTime(Math.min(family.readAt, now.getTime()), now),
            })}
          </p>
        </div>
      ) : null}
      {work ? (
        <div className="grid max-w-md gap-2">
          <Progress
            value={work.done}
            max={Math.max(work.total, 1)}
            aria-label={t('family.progressLabel')}
          />
          <p className="text-sm text-muted">
            {work.kind === 'adding'
              ? add('list.adding', { done: work.done, total: work.total })
              : t('family.finding', { done: work.done, total: work.total })}
          </p>
        </div>
      ) : null}
      {children}
      {actions ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">{actions}</div>
      ) : null}
    </section>
  )
}

/** The way to the picker, while there is a game to choose, and the picker. */
export function ChooseGames({
  family,
  games,
  busy,
}: {
  family: FamilyView | undefined
  games: Pick<Games, 'picked' | 'setPicked' | 'put' | 'button'>
  busy: boolean
}) {
  const t = useTranslations('Sync')
  const [open, setOpen] = useState(false)
  const { button, picked, setPicked, put } = games
  if (!family || family.toChoose === 0) return null
  return (
    <>
      {/* Not disabled while games are added: a button disabled under focus drops it. */}
      <Button
        ref={button}
        aria-disabled={busy || undefined}
        className="aria-disabled:opacity-50"
        onClick={busy ? undefined : () => setOpen(true)}
      >
        <ListPlusIcon aria-hidden="true" />
        {t('family.choose')}
      </Button>
      <FamilyPicker
        open={open}
        onOpenChange={setOpen}
        picked={picked}
        onPicked={setPicked}
        unfound={family.notFound}
        onAdd={(apps) => void put(apps)}
      />
    </>
  )
}

/** In a browser: what the app read, and choosing from it. The list is on the server, so a phone does. */
export function FamilyInBrowser({
  family,
  handle,
  waits,
  onBusy,
  onFamily,
  onRefresh,
}: Omit<SteamFamilyProps, 'account' | 'name' | 'reads'>) {
  const t = useTranslations('Sync')
  const desktop = useTranslations('Desktop')
  const games = useFamily({ family, onBusy, onFamily, onRefresh })
  const busy = waits || games.undoing || games.work !== undefined
  if (!family) {
    return (
      <div className="flex flex-wrap gap-x-2 gap-y-1 border-t border-line pt-4 text-sm">
        <p className="text-muted">{t('family.offer')}</p>
        <a href={DOWNLOAD_WINDOWS} className={link}>
          {desktop('download')}
        </a>
      </div>
    )
  }
  return (
    <FamilyPart
      family={family}
      handle={handle}
      work={games.work}
      actions={
        family.toChoose > 0 ? <ChooseGames family={family} games={games} busy={busy} /> : null
      }
    >
      <FamilyMessage games={games} busy={busy} />
    </FamilyPart>
  )
}

/** A Steam family's games in the linked Steam card (ADR 015). Only the app can read them. */
export function SteamFamily(props: SteamFamilyProps) {
  const [app] = useState(inDesktopApp)
  return app ? <InApp {...props} /> : <FamilyInBrowser {...props} />
}
