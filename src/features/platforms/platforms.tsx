'use client'

import { ExternalLinkIcon, InboxIcon, RefreshCwIcon, UnlinkIcon } from 'lucide-react'
import { useFormatter, useNow, useTranslations } from 'next-intl'
import dynamic from 'next/dynamic'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'

import type { AchievementCounts } from '@/domain/achievements/achievements'
import type { Answer } from '@/domain/library/adding'
import type { SyncSource } from '@/domain/library/values'
import { familyIsStale, type LinkPage, type LinkView, type SyncStep } from '@/domain/sync/link'
import { STEAM_PRIVACY_SETTINGS } from '@/domain/sync/steam'
import type { FamilyRead } from '@/features/desktop/steam-family'
import { inDesktopApp } from '@/features/desktop/tauri'
import { announceChange } from '@/features/owner/library-change'
import { SettingsSection } from '@/features/settings/settings-section'
import { Link } from '@/i18n/navigation'
import { Button } from '@/ui/button'
import { Switch } from '@/ui/checkbox'
import { Progress } from '@/ui/progress'
import { Ghost, GhostText, Loading } from '@/ui/ghost'
import { Ghosts } from '@/ui/ghosts'

import { ItemLists } from './item-lists'
import { NintendoSignIn } from './nintendo-sign-in'
import { SteamSignIn } from './steam-sign-in'
import {
  achievementStep,
  readPlatforms,
  setDaily,
  syncStep,
  unlink,
  type PlatformRow,
} from './sync-client'

/** What only Save State for Windows does with a Steam card (ADR 015), so only it fetches the code. */
const inTheApp = () => import('@/features/desktop/steam-family')
const SteamSignInHere = dynamic(
  () => import('@/features/desktop/steam-sign-in-here').then((it) => it.SteamSignInHere),
  { ssr: false },
)

/** Said after an action, in the card it belongs to. */
type Said = { tone: 'done' | 'trouble'; text: string }

function Message({ said }: { said?: Said }) {
  if (!said) return null
  return (
    <p
      role={said.tone === 'trouble' ? 'alert' : 'status'}
      className={
        said.tone === 'trouble'
          ? 'rounded-control border border-line-strong px-4 py-3 text-sm'
          : 'text-sm text-muted'
      }
    >
      {said.text}
    </p>
  )
}

/**
 * Steam's privacy settings, linked from the words that send me there: where
 * to go is quicker followed than read, or drawn. In a tab of its own, so the
 * card is still here to sync from after.
 */
const steamSettings = (chunks: ReactNode) => (
  <a
    href={STEAM_PRIVACY_SETTINGS}
    target="_blank"
    rel="noopener noreferrer"
    className="rounded-[2px] text-text underline decoration-1 underline-offset-4 hover:decoration-2"
  >
    {chunks}
    <ExternalLinkIcon aria-hidden="true" className="ml-1 inline size-3.5 align-[-0.125em]" />
  </a>
)

type Outcome = 'linked' | 'failed' | 'other'

/** What "Sign in through Steam" opened with, read once from the address and then taken off it. */
const takeOutcome = (): Outcome | undefined => {
  const address = new URL(window.location.href)
  const outcome = address.searchParams.get('steam')
  if (outcome !== 'linked' && outcome !== 'failed' && outcome !== 'other') return undefined
  address.searchParams.delete('steam')
  window.history.replaceState(window.history.state, '', address)
  return outcome
}

/** How far a sync has got: games added, owned and wished for, of those matched so far. */
type Running = { done: number; total: number }

/**
 * One platform, linked or not (ADR 003). Unlinked: what linking does, and
 * the way to the platform's own sign-in: Steam's button, or Nintendo's page
 * and the link to paste back. Linked: when it last synced, how many games
 * it put on the shelf and how many of their achievements are read, Sync now
 * with its progress, the daily switch, the lists of games that need an
 * answer, and the way to disconnect.
 */
function PlatformCard({
  row,
  handle,
  page,
  outcome,
  onChange,
}: {
  row: PlatformRow
  handle: string
  /** The page the card is on, which Steam's sign-in comes back to. */
  page: LinkPage
  /** Back from Steam's sign-in: how it went. Linked, the first sync starts by itself. */
  outcome?: Outcome
  onChange: (link: LinkView | null) => void
}) {
  const t = useTranslations('Sync')
  const placing = useTranslations('Placing')
  const format = useFormatter()
  // "Last synced 3 minutes ago" moves on by itself.
  const now = useNow({ updateInterval: 60_000 })
  const dailyId = useId()
  const source: SyncSource = row.source
  const name = t(`source.${source}`)
  const link = row.link
  const wishes = link?.wishlist?.games ?? 0
  const starting = outcome === 'linked' && link !== null
  const [running, setRunning] = useState<Running | undefined>(
    starting ? { done: 0, total: 0 } : undefined,
  )
  const [said, setSaid] = useState<Said | undefined>(
    outcome === 'failed'
      ? { tone: 'trouble', text: link ? t('steam.againFailed') : t('linkFailed') }
      : outcome === 'other'
        ? {
            tone: 'trouble',
            text: link?.name ? t('steam.other', { name: link.name }) : t('steam.otherUnnamed'),
          }
        : starting
          ? { tone: 'done', text: t('linked') }
          : undefined,
  )
  const [asking, setAsking] = useState(false)
  const [stamp, setStamp] = useState(0)
  /** In Save State for Windows, whether this computer holds the linked account's Steam sign-in. */
  const [signedInHere, setSignedInHere] = useState<boolean>()
  /** Reading achievements, after the games are in (issue 72): how far it has got. */
  const [reading, setReading] = useState<AchievementCounts>()
  /** How the last reading of achievements went, when not well. */
  const [unread, setUnread] = useState<'private' | 'unreachable'>()
  const stopped = useRef(false)
  const steamId = source === 'steam' ? link?.externalId : undefined

  useEffect(() => {
    stopped.current = false
    return () => {
      stopped.current = true
    }
  }, [])

  /**
   * The games' achievements, step after step until none is due, once the
   * games are in: the library is whole while they are read, and says so.
   */
  const readAchievements = useCallback(
    async (counts: AchievementCounts) => {
      setUnread(undefined)
      setReading(counts)
      let answer = await achievementStep(source)
      let problem: 'private' | 'unreachable' | undefined
      while (answer.ok && !stopped.current) {
        setReading(answer.value.counts)
        if (answer.value.problem) problem = answer.value.problem
        if (answer.value.remaining === 0 || answer.value.problem === 'private') break
        answer = await achievementStep(source)
      }
      if (stopped.current) return
      setReading(undefined)
      // Past the hour's allowance, the rest are read with the next sync: Steam did nothing wrong.
      if (!answer.ok && answer.reason === 'too-many') setSaid({ tone: 'done', text: t('tooMany') })
      else setUnread(answer.ok ? problem : 'unreachable')
      const platforms = await readPlatforms()
      if (platforms.ok)
        onChange(platforms.value.find((each) => each.source === source)?.link ?? null)
    },
    [onChange, source, t],
  )

  /**
   * The games the account's Steam family shares, read by Save State for Windows and handed to the
   * server, whose steps bring them in with the rest (ADR 015). Anywhere else, nothing.
   */
  const handFamily = useCallback((): Promise<FamilyRead> => {
    if (!steamId || !inDesktopApp()) return Promise.resolve('none')
    return inTheApp()
      .then(({ sendFamily }) => sendFamily(steamId))
      .catch(() => 'missed' as const)
      .then((read) => {
        if (read === 'sent' || read === 'signed-out') setSignedInHere(read === 'sent')
        return read
      })
  }, [steamId])

  /** After the first step, the rest until nothing is left, the progress shown as they come. */
  const steps = useCallback(
    async (first: Answer<SyncStep>, family: FamilyRead = 'none') => {
      let owned = 0
      let wished = 0
      let bought = 0
      let answer = first
      let version: number | undefined
      while (answer.ok && !stopped.current) {
        const { added, wishlisted, link: now } = answer.value
        version = answer.value.version
        owned += added
        wished += wishlisted
        bought += answer.value.bought
        onChange(now)
        const done = owned + wished + bought
        setRunning({ done, total: done + now.counts.adding + (now.wishlist?.adding ?? 0) })
        if (answer.value.remaining === 0) break
        answer = await syncStep(source, false)
      }
      // A library this page still holds reads itself anew: a game bought loses the family's tag there.
      if (version !== undefined) announceChange({ version })
      if (stopped.current) return
      setRunning(undefined)
      setStamp((value) => value + 1)
      if (!answer.ok) {
        setSaid({
          tone: 'trouble',
          text: answer.reason === 'too-many' ? t('tooMany') : t('failed'),
        })
      } else if (!answer.value.link.problem) {
        const counts = answer.value.link.achievements
        if (counts) void readAchievements(counts)
        // Games waiting for me are not "up to date": the card says how many.
        const waiting = answer.value.link.counts['needs-you']
        const news = [
          owned > 0 ? t('done', { count: owned, source: name }) : undefined,
          wished > 0 ? t('wishlisted', { count: wished }) : undefined,
          bought > 0 ? t('bought', { count: bought }) : undefined,
          waiting > 0 ? t('waiting', { count: waiting }) : undefined,
        ].filter((line) => line !== undefined)
        // Its wishlist or its family unread, not all of it is up to date. An account in no family
        // misses nothing, nor does a computer with no sign-in while another one reads the list.
        const shares = answer.value.link.family
        const missed = family === 'missed' && shares?.games !== 0
        const partly =
          answer.value.link.wishlist?.problem ||
          missed ||
          (family === 'signed-out' && familyIsStale(shares, Date.now()))
        if (news.length === 0) {
          news.push(partly ? t('upToDateOwned') : t('done', { count: 0, source: name }))
        }
        if (missed) news.push(t('steam.familyMissed'))
        setSaid({
          tone: 'done',
          text: news.join(' '),
        })
      }
    },
    [name, onChange, readAchievements, source, t],
  )

  /** The family's list first, so the steps bring it in with the rest and the progress counts it. */
  const read = useCallback(
    () =>
      handFamily().then(async (family) => {
        if (!stopped.current) await steps(await syncStep(source, true), family)
      }),
    [handFamily, source, steps],
  )

  const sync = () => {
    setSaid(undefined)
    setRunning({ done: 0, total: 0 })
    void read()
  }

  /** Signed in on Nintendo's page and pasted back: the link as it is now, then its first sync. */
  const linked = async () => {
    const answer = await readPlatforms()
    if (answer.ok) onChange(answer.value.find((each) => each.source === source)?.link ?? null)
    sync()
    setSaid({ tone: 'done', text: t('linked') })
  }

  useEffect(() => {
    if (starting) void read()
    else if (source === 'steam' && inDesktopApp()) {
      void inTheApp().then(async ({ forgetSteamSignIn, steamSignedIn }) => {
        if (steamId) setSignedInHere(await steamSignedIn(steamId))
        // Disconnected somewhere else: its sign-in goes from this computer too.
        else if (outcome !== 'failed') await forgetSteamSignIn()
      })
    }
    // Once, as the card opens, back from Steam or not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const refresh = useCallback(async () => {
    const answer = await readPlatforms()
    if (answer.ok) onChange(answer.value.find((each) => each.source === source)?.link ?? null)
    setStamp((value) => value + 1)
  }, [onChange, source])

  const toPlace = link?.counts.unsorted ?? 0
  const shared = link?.family?.games
  // One request at a time, and none while any of my computers keeps the family's list fresh.
  const asksSteamHere =
    signedInHere === false && link?.problem === null && familyIsStale(link.family, now.getTime())

  return (
    <article className="grid gap-4 rounded-panel border border-line bg-surface p-5">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="title text-lg">{name}</h3>
        {link ? (
          <p className="text-sm text-muted">
            {link.name ? t('linkedAs', { name: link.name }) : null}
          </p>
        ) : null}
      </header>

      {!link && source === 'nintendo' ? (
        <>
          <p className="max-w-xl text-sm text-pretty">{t('nintendo.about')}</p>
          <NintendoSignIn onLinked={() => void linked()} />
          <Link
            href="/privacy"
            className="w-fit text-sm underline decoration-1 underline-offset-4 hover:decoration-2"
          >
            {t('kept')}
          </Link>
          <Message said={said} />
        </>
      ) : !link ? (
        <>
          <p className="max-w-xl text-sm text-pretty">{t('steam.about')}</p>
          <p className="max-w-xl text-sm text-pretty text-muted">
            {t.rich('steam.public', { settings: steamSettings })}
          </p>
          <SteamSignIn page={page} />
          <Message said={said} />
        </>
      ) : (
        <>
          <div className="grid gap-1 text-sm">
            {link.counts['on-shelf'] > 0 || wishes === 0 ? (
              <p>{t('onShelf', { count: link.counts['on-shelf'], source: name })}</p>
            ) : null}
            {wishes > 0 ? <p>{t('onWishlist', { count: wishes, source: name })}</p> : null}
            {link.achievements && !reading ? (
              <p>
                {t('achievements.known', {
                  known: link.achievements.known,
                  games: link.achievements.games,
                })}
              </p>
            ) : null}
            <p className="text-muted">
              {link.syncedAt
                ? t('syncedOn', {
                    // The server's clock may run a moment ahead of this one: never "in 2 seconds".
                    when: format.relativeTime(Math.min(link.syncedAt, now.getTime()), now),
                  })
                : t('never')}
            </p>
            {/* Always here, so what comes into it is read out. */}
            <div aria-live="polite">
              {link.wishlist?.problem && !link.problem && !running ? (
                <p className="mt-3 rounded-control border border-line-strong px-4 py-3">
                  {t.rich(`wishlistProblem.${link.wishlist.problem}`, { settings: steamSettings })}
                </p>
              ) : null}
            </div>
          </div>

          {link.problem ? (
            <p role="alert" className="rounded-control border border-line-strong px-4 py-3 text-sm">
              {t.rich(`problem.${link.problem}`, { source: name, settings: steamSettings })}
            </p>
          ) : null}
          {link.problem === 'signed-out' && source === 'nintendo' ? (
            <NintendoSignIn again onLinked={() => void linked()} />
          ) : null}

          {running ? (
            <div className="grid max-w-md gap-2" aria-live="polite">
              <Progress
                value={running.done}
                max={Math.max(running.total, 1)}
                aria-label={t('progressLabel', { source: name })}
              />
              <p className="text-sm text-muted">
                {t('progress', { done: running.done, total: running.total })}
              </p>
            </div>
          ) : null}
          <Message said={said} />
          {reading ? (
            <div className="grid max-w-md gap-2" aria-live="polite">
              <Progress
                value={reading.known}
                max={Math.max(reading.games, 1)}
                aria-label={t('achievements.progressLabel', { source: name })}
              />
              <p className="text-sm text-muted">
                {t('achievements.reading', { known: reading.known, games: reading.games })}
              </p>
            </div>
          ) : null}
          {unread ? (
            <p role="alert" className="rounded-control border border-line-strong px-4 py-3 text-sm">
              {t.rich(`achievements.${unread}`, { source: name, settings: steamSettings })}
            </p>
          ) : null}

          <div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <Button
                variant="primary"
                disabled={running !== undefined || reading !== undefined}
                onClick={sync}
              >
                <RefreshCwIcon aria-hidden="true" />
                {running || reading ? t('syncing') : t('syncNow')}
              </Button>
              {toPlace > 0 && page === 'account' ? (
                // What it brought in waits for me to say where each game stands (spec 4.5). On the
                // page that sets a shelf up, its next step leads there, for every platform at once.
                <Button asChild>
                  <Link href="/account/unsorted">
                    <InboxIcon aria-hidden="true" />
                    {placing('toPlace', { count: toPlace })}
                  </Link>
                </Button>
              ) : null}
              <label htmlFor={dailyId} className="inline-flex items-center gap-3 text-sm">
                <Switch
                  id={dailyId}
                  checked={link.daily}
                  onChange={async (event) => {
                    const answer = await setDaily(source, event.target.checked)
                    if (answer.ok) onChange(answer.value)
                    else setSaid({ tone: 'trouble', text: t('failed') })
                  }}
                />
                {t('daily')}
              </label>
            </div>
            {/* Always here, so what comes into it is read out. */}
            <div aria-live="polite">
              {asksSteamHere ? (
                <div className="mt-4">
                  <SteamSignInHere
                    why={outcome === 'linked' ? 'not-kept' : shared ? 'known' : 'offer'}
                    page={page}
                  />
                </div>
              ) : null}
            </div>
          </div>

          <ItemLists
            source={source}
            handle={handle}
            counts={link.counts}
            stamp={stamp}
            busy={running !== undefined}
            onAnswered={(text) => {
              if (text) setSaid({ tone: 'done', text })
              void refresh()
            }}
            onSteps={(first) => {
              // Many answered at once: the games go on the shelf in steps, as after a read.
              setSaid(undefined)
              setRunning({ done: 0, total: 0 })
              void steps(first)
            }}
          />

          {asking ? (
            <div className="grid gap-3 border-t border-line pt-4">
              <p className="max-w-xl text-sm text-pretty">
                {source === 'steam'
                  ? t('steam.disconnectAsk')
                  : t('disconnectAsk', { source: name })}
                {shared ? ` ${t('steam.disconnectFamily')}` : null}
              </p>
              <div className="flex flex-wrap gap-3">
                <Button
                  variant="primary"
                  onClick={async () => {
                    const answer = await unlink(source)
                    setAsking(false)
                    if (!answer.ok) {
                      setSaid({ tone: 'trouble', text: t('failed') })
                      return
                    }
                    // Its sign-in goes from this computer too (ADR 015).
                    if (source === 'steam' && inDesktopApp()) {
                      setSignedInHere(undefined)
                      void inTheApp().then(({ forgetSteamSignIn }) => forgetSteamSignIn())
                    }
                    onChange(null)
                    setSaid({ tone: 'done', text: t('disconnected', { source: name }) })
                  }}
                >
                  <UnlinkIcon aria-hidden="true" />
                  {t('disconnect')}
                </Button>
                <Button variant="secondary" onClick={() => setAsking(false)}>
                  {t('keep')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="border-t border-line pt-4">
              <Button
                variant="ghost"
                size="sm"
                disabled={running !== undefined}
                onClick={() => setAsking(true)}
              >
                <UnlinkIcon aria-hidden="true" />
                {t('disconnect')}
              </Button>
            </div>
          )}
        </>
      )}
    </article>
  )
}

/** The cards while the browser reads which there are: one each for Steam and Nintendo. */
const CARD_GHOSTS = ['w-24', 'w-28']

/** Every platform's card on its way, each in the shape of one not yet linked. */
export function PlatformCardGhosts() {
  return CARD_GHOSTS.map((width, card) => (
    <div key={width} className="grid gap-4 rounded-panel border border-line bg-surface p-5">
      <span className="title text-lg">
        <GhostText order={card} className={width} />
      </span>
      <Ghosts lines={2} className="max-w-xl" />
      <Ghost order={card} className="h-[2.1875rem] w-45 rounded-[3px]" />
    </div>
  ))
}

/**
 * Each store or console a shelf can be synced from, as cards (ADR 003): the
 * account page's, and the first step of setting a new shelf up. Only the
 * ones built are offered; the rest are named as coming. Whoever holds them
 * hears of every link as it changes.
 */
export function PlatformCards({
  handle,
  page = 'account',
  only,
  onRows,
}: {
  handle: string
  page?: LinkPage
  /**
   * The platforms to draw, when not all: setting a shelf up offers the ones where its owner
   * plays. A platform already linked is always drawn, so a link is never out of sight.
   */
  only?: readonly SyncSource[]
  onRows?: (rows: PlatformRow[]) => void
}) {
  const t = useTranslations('Sync')
  const [rows, setRows] = useState<PlatformRow[]>()
  const [outcome, setOutcome] = useState<Outcome>()
  const [trouble, setTrouble] = useState(false)

  useEffect(() => {
    const abort = new AbortController()
    void readPlatforms(abort.signal).then((answer) => {
      if (abort.signal.aborted) return
      setOutcome(takeOutcome())
      if (answer.ok) setRows(answer.value)
      else setTrouble(true)
      // The address names this section (back from Steam, or a link to it), which the browser
      // could not find as the page opened: the account is drawn in the browser.
      if (window.location.hash === '#platforms') {
        document.getElementById('platforms')?.scrollIntoView()
      }
    })
    return () => abort.abort()
  }, [])

  useEffect(() => {
    if (rows) onRows?.(rows)
  }, [rows, onRows])

  const changed = useCallback(
    (source: SyncSource) => (link: LinkView | null) =>
      setRows((current) => current?.map((row) => (row.source === source ? { ...row, link } : row))),
    [],
  )

  return (
    <>
      {trouble ? <p role="alert">{t('failed')}</p> : null}
      {rows === undefined && !trouble ? (
        <Loading label={t('loading')} className="contents">
          <PlatformCardGhosts />
        </Loading>
      ) : null}
      {rows
        ?.filter((row) => row.ready && (!only || row.link || only.includes(row.source)))
        .map((row) => (
          <PlatformCard
            key={row.source}
            row={row}
            handle={handle}
            page={page}
            // Back from Steam's sign-in: Steam's card is the one it was for.
            {...(outcome && row.source === 'steam' ? { outcome } : {})}
            onChange={changed(row.source)}
          />
        ))}
      <p className="text-sm text-muted">{t('later')}</p>
    </>
  )
}

/** Settings' Platforms (ADR 003, issue 152): the account's, wherever I sign in. */
export function Platforms({ handle }: { handle: string }) {
  const t = useTranslations('Sync')
  return (
    <SettingsSection id="platforms" title={t('sectionTitle')} scope="account">
      <p className="max-w-xl text-pretty text-muted">{t('intro')}</p>
      <PlatformCards handle={handle} />
    </SettingsSection>
  )
}
