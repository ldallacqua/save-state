'use client'

import { LogInIcon, LogOutIcon, RefreshCwIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { FamilyView } from '@/domain/sync/family'
import {
  ChooseGames,
  FamilyInBrowser,
  FamilyMessage,
  FamilyPart,
  type SteamFamilyProps,
} from '@/features/platforms/steam-family'
import { useFamily } from '@/features/platforms/use-family'
import { Button } from '@/ui/button'
import { Confirm } from '@/ui/confirm'
import { Ghosts } from '@/ui/ghosts'

import { AppWords } from './app-words'
import { familyRefusalOf, steamFamily, type SteamAccount } from './steam-family'

/** The list is read again by itself once the last reading is older than this. */
const STALE_MS = 24 * 60 * 60 * 1000

function InApp({
  signedIn,
  account,
  name,
  family,
  handle,
  reads,
  waits,
  onBusy,
  onFamily,
  onRefresh,
}: SteamFamilyProps & {
  /** Whether this computer keeps the linked account's sign-in, as the card opens. */
  signedIn: boolean
}) {
  const t = useTranslations('SteamFamily')
  const sync = useTranslations('Sync')
  const games = useFamily({ family, onBusy, onFamily, onRefresh })
  const { send, setSaid, focusBack, button, message } = games
  const [standing, setStanding] = useState<'out' | 'in'>(signedIn ? 'in' : 'out')
  const [doing, setDoing] = useState<'signing' | 'reading'>()
  const enter = useRef<HTMLButtonElement>(null)
  const show = useRef<HTMLButtonElement>(null)
  const again = useRef<HTMLButtonElement>(null)
  const latest = useRef<FamilyView | undefined>(family)
  useEffect(() => {
    latest.current = family
  }, [family])

  /** What the app refused, said, and what it means for the sign-in and the list. */
  const refused = useCallback(
    async (error: unknown, asked: boolean) => {
      const why = familyRefusalOf(error)
      const quiet = !asked
      switch (why) {
        case 'busy':
          // Left open from before this page: brought forward, and picked up by the next press.
          setSaid({ tone: 'done', text: t('waiting') })
          return
        case 'closed':
          setSaid({ tone: 'done', text: t('errors.closed') })
          return
        case 'steam':
          // Unasked, the date of the last reading already tells.
          if (asked) {
            setSaid({
              tone: 'trouble',
              text: sync('problem.unreachable', { source: sync('source.steam') }),
            })
          }
          return
        case 'nofamily': {
          const before = latest.current
          // The one refusal that is an answer: no family shares anything.
          const done = before ? await send(account, []) : undefined
          if (before && !done) return
          setSaid({
            tone: 'trouble',
            text: t(before && before.onShelf > 0 ? 'errors.nofamilyNow' : 'errors.nofamily'),
            quiet,
            about: 'no-family',
          })
          return
        }
        case 'other':
        case 'signedout':
          setStanding('out')
          setSaid({
            tone: 'trouble',
            text:
              why === 'signedout'
                ? t('errors.signedout')
                : [t('errors.other'), name ? t('errors.as', { name }) : t('errors.linked')].join(
                    ' ',
                  ),
            quiet,
            about: 'sign-in',
          })
          return
        default:
          if (asked) setSaid({ tone: 'trouble', text: t('errors.failed') })
      }
    },
    [account, name, send, setSaid, sync, t],
  )

  const read = useCallback(
    async (asked: boolean) => {
      const before = latest.current
      if (asked) setSaid(undefined)
      setDoing('reading')
      onBusy(true)
      try {
        const done = await send(account, await steamFamily.games(account))
        const more = done ? Math.max(0, done.family.toChoose - (before?.toChoose ?? 0)) : 0
        const news = [
          // A first list with nothing in it is said by the figures.
          asked && done && (before || more > 0) ? t('news', { count: more }) : undefined,
          done && done.unmarked > 0 ? t('gone', { count: done.unmarked }) : undefined,
        ].filter((line) => line !== undefined)
        if (news.length > 0) setSaid({ tone: 'done', text: news.join(' ') })
      } catch (error) {
        await refused(error, asked)
      }
      setDoing(undefined)
      onBusy(false)
    },
    [account, onBusy, refused, send, setSaid, t],
  )

  // Once, as the card opens: a list read long ago is read again. One still being found is not sent over.
  const opened = useRef(false)
  useEffect(() => {
    if (opened.current) return
    opened.current = true
    const last = latest.current
    if (!signedIn || !reads || waits || !last || last.looking > 0) return
    if (Date.now() - last.readAt > STALE_MS) void read(false)
  }, [read, reads, signedIn, waits])

  const signIn = async () => {
    setSaid(undefined)
    setDoing('signing')
    onBusy(true)
    focusBack(show)
    try {
      // Signed in on a window this page did not see end: there is nothing to ask again.
      const now = await steamFamily.account()
      if (now.state === 'out' || now.account !== account) {
        await steamFamily.signIn(account, t('windowTitle'))
      }
    } catch (error) {
      setDoing(undefined)
      onBusy(false)
      await refused(error, true)
      // Steam's window took the focus, and the button that opened it had gone meanwhile.
      focusBack(enter, message)
      return
    }
    setStanding('in')
    await read(true)
    focusBack(button, again, enter)
  }

  const signOut = async () => {
    try {
      await steamFamily.signOut()
      setSaid(undefined)
      setStanding('out')
      focusBack(enter)
    } catch {
      setSaid({ tone: 'trouble', text: t('errors.failed') })
    }
  }

  const busy = waits || doing !== undefined || games.undoing || games.work !== undefined
  // Not disabled: a button disabled under focus drops it.
  const held = { 'aria-disabled': busy || undefined, className: 'aria-disabled:opacity-50' }
  const choosing =
    family && family.toChoose > 0 ? <ChooseGames family={family} games={games} busy={busy} /> : null

  return (
    <FamilyPart
      family={family}
      handle={handle}
      work={games.work}
      explained={games.said?.about === 'no-family'}
      actions={
        doing === 'signing' ? (
          // The window already open is brought forward: the app answers that it is, and no more.
          <Button
            ref={show}
            onClick={() =>
              void steamFamily.signIn(account, t('windowTitle')).catch(() => undefined)
            }
          >
            {t('showWindow')}
          </Button>
        ) : standing === 'in' ? (
          <>
            {choosing}
            <Button
              variant="ghost"
              size="sm"
              ref={again}
              {...held}
              // Refused for want of a sign-in, it gives way to Sign in.
              onClick={busy ? undefined : () => void read(true).then(() => focusBack(again, enter))}
            >
              <RefreshCwIcon aria-hidden="true" />
              {t('readAgain')}
            </Button>
            <Confirm
              title={t('signOutTitle')}
              description={t('signOutBody')}
              confirm={t('signOutConfirm')}
              cancel={t('signOutCancel')}
              onConfirm={() => void signOut()}
            >
              <Button
                variant="ghost"
                size="sm"
                {...held}
                // Held back, it asks nothing.
                onClick={(event) => {
                  if (busy) event.preventDefault()
                }}
              >
                <LogOutIcon aria-hidden="true" />
                {t('signOut')}
              </Button>
            </Confirm>
          </>
        ) : (
          <>
            {choosing}
            <Button ref={enter} {...held} onClick={busy ? undefined : () => void signIn()}>
              <LogInIcon aria-hidden="true" />
              {t('signIn')}
            </Button>
          </>
        )
      }
    >
      {standing === 'out' && doing !== 'signing' && games.said?.about !== 'sign-in' ? (
        family ? (
          <p className="max-w-xl text-sm text-pretty text-muted">{t('notSignedIn')}</p>
        ) : (
          <div className="grid max-w-xl gap-2 text-sm text-pretty">
            <p>{t('intro')}</p>
            <p className="text-muted">{t('why')}</p>
          </div>
        )
      ) : null}
      <FamilyMessage
        games={games}
        busy={busy}
        doing={
          doing === 'signing'
            ? t('waiting')
            : doing === 'reading' && !games.work
              ? t('reading')
              : undefined
        }
      />
    </FamilyPart>
  )
}

/**
 * A Steam family's games in the Steam card, in Save State for Windows (ADR 015): Steam's own sign-in,
 * kept on this computer, and the list read with it. An app from before this shows what a browser does,
 * once another computer has read the list, and nothing until then.
 */
export function SteamFamilyInApp(props: SteamFamilyProps) {
  const [known, setKnown] = useState<SteamAccount | 'old'>()
  useEffect(() => {
    void steamFamily.account().then(setKnown, () => setKnown('old'))
  }, [])
  if (known === undefined) {
    return (
      <div className="border-t border-line pt-4">
        <Ghosts lines={3} className="max-w-xl" />
      </div>
    )
  }
  if (known === 'old') return props.family ? <FamilyInBrowser {...props} /> : null
  return (
    <AppWords>
      <InApp {...props} signedIn={known.state === 'in' && known.account === props.account} />
    </AppWords>
  )
}
