'use client'

import { useLocale, useTranslations } from 'next-intl'
import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

import { imageUrl } from '@/domain/igdb/images'
import { titleKeyOf } from '@/domain/library/bulk'
import type { FamilyGame } from '@/domain/sync/family'
import { useAdult } from '@/features/library/use-preference'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Dialog, DialogContent } from '@/ui/dialog'
import { Input } from '@/ui/field'
import { Ghost, GhostText, Loading } from '@/ui/ghost'

import { Thumb } from './find-it'
import { readFamilyGames } from './sync-client'

const GHOST_ROWS = 8

const row = 'flex min-h-14 items-center gap-3 px-1 py-1 text-sm'

/**
 * The Steam family's games to choose from (ADR 015), hundreds of them for some: one list by title,
 * searched as I type, none chosen at first. The list is one Tab stop, and the arrows move in it, so
 * Add is never four hundred Tabs away. Adding closes it, and the card shows how far it has got.
 */
export function FamilyPicker({
  open,
  onOpenChange,
  picked,
  onPicked,
  unfound,
  onAdd,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** By their Steam apps: kept by the card, so the ones that could not be added are still chosen. */
  picked: ReadonlySet<string>
  onPicked: (apps: ReadonlySet<string>) => void
  /** Games of the family's that IGDB does not have. */
  unfound: number
  onAdd: (apps: string[]) => void
}) {
  const t = useTranslations('Sync')
  const placing = useTranslations('Placing')
  const add = useTranslations('Add')
  const locale = useLocale()
  const [adult] = useAdult()
  const [games, setGames] = useState<FamilyGame[]>()
  /** How often the list could not be read since it last was, so each time is said again. */
  const [failures, setFailures] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [retrying, setRetrying] = useState(false)
  const [search, setSearch] = useState('')
  const [stop, setStop] = useState<string>()
  const list = useRef<HTMLUListElement>(null)
  const field = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    const abort = new AbortController()
    void readFamilyGames(abort.signal).then((answer) => {
      if (abort.signal.aborted) return
      if (answer.ok) setGames(answer.value)
      setFailures((count) => (answer.ok ? 0 : count + 1))
      setRetrying(false)
    })
    return () => abort.abort()
  }, [open, attempt])

  // Try again goes with what it was pressed for: focus goes on to the list's search.
  const tried = useRef(0)
  useEffect(() => {
    if (attempt === tried.current || retrying || failures > 0) return
    tried.current = attempt
    field.current?.focus()
  }, [attempt, retrying, failures])

  /** Opened again, it shows the whole list. What was chosen stays. */
  const openChange = (next: boolean) => {
    if (!next) setSearch('')
    onOpenChange(next)
  }

  const offered = useMemo(
    () => games?.filter((game) => adult !== 'hidden' || !game.adult) ?? [],
    [games, adult],
  )
  const hidden = (games?.length ?? 0) - offered.length
  const sought = useDeferredValue(titleKeyOf(search))
  const shown = useMemo(
    () => (sought ? offered.filter((game) => titleKeyOf(game.title).includes(sought)) : offered),
    [offered, sought],
  )
  const chosen = offered.filter((game) => picked.has(game.app)).map((game) => game.app)
  const allChosen = shown.length > 0 && shown.every((game) => picked.has(game.app))
  // The stop, or the first row when a search took it away.
  const current = shown.some((game) => game.app === stop) ? stop : shown[0]?.app

  const pick = (app: string, on: boolean) => {
    const next = new Set(picked)
    if (on) next.add(app)
    else next.delete(app)
    onPicked(next)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, at: number) => {
    const to = {
      ArrowDown: Math.min(at + 1, shown.length - 1),
      ArrowUp: Math.max(at - 1, 0),
      Home: 0,
      End: shown.length - 1,
    }[event.key]
    if (to === undefined) return
    event.preventDefault()
    setStop(shown[to]!.app)
    list.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[to]?.focus()
  }

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <DialogContent
        title={t('family.pickTitle')}
        description={t('family.keys')}
        closeLabel={add('close')}
        size="md"
        // One height, so a search that leaves three games moves nothing.
        className="sm:h-[calc(100dvh-2rem)]"
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            <p role="status" className="sr-only">
              {chosen.length > 0 ? placing('selected', { count: chosen.length }) : null}
            </p>
            <Button
              variant="ghost"
              size="sm"
              aria-disabled={chosen.length === 0 || undefined}
              className="aria-disabled:opacity-50"
              onClick={() => onPicked(new Set())}
            >
              {t('family.clear')}
            </Button>
            <Button
              variant="primary"
              disabled={chosen.length === 0}
              onClick={() => {
                openChange(false)
                onAdd(chosen)
              }}
            >
              {add('list.add', { count: chosen.length })}
            </Button>
          </div>
        }
      >
        <p className="text-sm text-pretty text-muted">{t('family.pickHelp')}</p>
        {failures > 0 ? (
          <div className="mt-6 grid justify-items-start gap-4">
            <p key={failures} role="alert" className="text-sm">
              {t('failed')}
            </p>
            <Button
              aria-disabled={retrying || undefined}
              className="aria-disabled:opacity-50"
              onClick={() => {
                if (retrying) return
                setRetrying(true)
                setAttempt((count) => count + 1)
              }}
            >
              {placing('retry')}
            </Button>
          </div>
        ) : games === undefined ? (
          <Loading label={t('loading')} className="mt-4 grid">
            <Ghost className="h-10 rounded-control pointer-coarse:h-11" />
            <div className="mt-13">
              {Array.from({ length: GHOST_ROWS }, (_, at) => (
                <div key={at} className={row}>
                  <Ghost order={at} className="size-5 rounded-[5px]" />
                  <Ghost order={at} className="h-12 w-9 rounded-[3px]" />
                  <span className="min-w-0 flex-1">
                    <GhostText order={at} className="w-1/2" />
                  </span>
                </div>
              ))}
            </div>
          </Loading>
        ) : (
          <>
            <div className="sticky -top-1 z-10 mt-3 grid gap-1 border-b border-line bg-surface pt-1 pb-1">
              <Input
                ref={field}
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t('family.search')}
                aria-label={t('family.search')}
              />
              <div className="flex min-h-10 items-center">
                {shown.length > 0 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="-ml-2 aria-disabled:opacity-50"
                    aria-disabled={allChosen || undefined}
                    onClick={() => onPicked(new Set([...picked, ...shown.map((game) => game.app)]))}
                  >
                    {placing('selectAll', { count: shown.length })}
                  </Button>
                ) : null}
              </div>
            </div>
            <p role="status" className="sr-only">
              {sought ? t('family.matching', { count: shown.length }) : null}
            </p>
            {shown.length === 0 && sought ? (
              <p className="mt-4 text-sm wrap-anywhere text-muted">
                {t('family.noneFound', { search: search.trim() })}
              </p>
            ) : null}
            <ul ref={list} aria-label={t('family.list')}>
              {shown.map((game, at) => (
                // Drawn as it nears the screen: hundreds are in the page, so all can be chosen.
                <li
                  key={game.app}
                  className="[contain-intrinsic-size:auto_3.5rem] [content-visibility:auto]"
                >
                  <label className={`${row} cursor-pointer hover:bg-text/4`}>
                    <Checkbox
                      // Focused, it stops clear of the search that sticks above it.
                      className="[&_input]:scroll-mt-32 [&_input]:scroll-mb-6"
                      checked={picked.has(game.app)}
                      onChange={(event) => pick(game.app, event.target.checked)}
                      onKeyDown={(event) => onKeyDown(event, at)}
                      onFocus={() => setStop(game.app)}
                      tabIndex={game.app === current ? 0 : -1}
                    />
                    <Thumb cover={game.cover ? imageUrl(game.cover, 'cover_small') : null} />
                    <span lang={locale === 'en' ? undefined : 'en'} className="min-w-0 flex-1">
                      {game.title}
                    </span>
                    {game.year ? (
                      <span className="readout text-[0.6875rem] text-muted">{game.year}</span>
                    ) : null}
                  </label>
                </li>
              ))}
            </ul>
            {hidden > 0 && !sought ? (
              <p className="mt-4 text-sm text-pretty text-muted">
                {t('family.hiddenHere', { count: hidden })}
              </p>
            ) : null}
            {unfound > 0 && !sought ? (
              <p className="mt-4 text-sm text-pretty text-muted">
                {t('family.unfound', { count: unfound })}
              </p>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
