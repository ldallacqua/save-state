'use client'

import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

import { MAX_ADDITIONS } from '@/domain/library/bulk'
import type { Added, Answer } from '@/domain/library/adding'
import { FAMILY_AT_ONCE, type FamilyStep, type FamilyView } from '@/domain/sync/family'
import { undoGames } from '@/features/add-game/list-client'
import { announceChange } from '@/features/owner/library-change'
import { notify } from '@/features/shell/notices'

import { addFamily, matchFamily, sendFamily } from './sync-client'

/** How far the family's games have got: found on IGDB, or put on the shelf. */
export type FamilyWork = { kind: 'finding' | 'adding'; done: number; total: number }

/** Said in the family's part of the card: what was done, or what went wrong. */
export type FamilySaid = {
  tone: 'done' | 'trouble'
  text: string
  /** It came of something nobody asked for: told politely. */
  quiet?: boolean
  /** What it already says, so the card does not say it twice. */
  about?: 'sign-in' | 'no-family'
  /** The games it put on the shelf, to take back. */
  undo?: readonly Added[]
}

type Target = RefObject<HTMLElement | null>

/**
 * What a Steam family's games go through on a page (ADR 015): the list sent, found on IGDB a step at
 * a time, and the ones chosen added, twenty at a time, with an Undo for all of them.
 */
export function useFamily({
  family,
  onBusy,
  onFamily,
  onRefresh,
}: {
  family: FamilyView | undefined
  onBusy: (busy: boolean) => void
  onFamily: (family: FamilyView) => void
  /** Reads the card's figures again, after an Undo. */
  onRefresh: () => Promise<void>
}) {
  const t = useTranslations('Sync')
  const add = useTranslations('Add')
  const [work, setWork] = useState<FamilyWork>()
  const [said, setSaid] = useState<FamilySaid>()
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [undoing, setUndoing] = useState(false)
  const stopped = useRef(false)
  /** The button that opens the picker, and what was last said: where focus goes back to. */
  const button = useRef<HTMLButtonElement>(null)
  const message = useRef<HTMLDivElement>(null)

  const [back, setBack] = useState<readonly Target[]>([])
  /** When what had focus has gone from the card, focus goes to the first of these still in it. */
  const focusBack = useCallback((...to: Target[]) => setBack(to), [])
  useEffect(() => {
    if (back.length === 0) return
    // After a dialog that is closing has put focus back where it came from.
    const timer = setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return
      back.find((to) => to.current)?.current?.focus()
    })
    return () => clearTimeout(timer)
  }, [back])

  useEffect(() => {
    stopped.current = false
    return () => {
      stopped.current = true
      onBusy(false)
    }
  }, [onBusy])

  const failed = useCallback(
    (reason: string) =>
      setSaid({ tone: 'trouble', text: t(reason === 'too-many' ? 'family.tooMany' : 'failed') }),
    [t],
  )

  /** After `first`, a step at a time until none is left to look for. The last one's figures. */
  const find = useCallback(
    async (first: Answer<FamilyStep>): Promise<FamilyStep | undefined> => {
      let answer = first
      let total = 0
      while (answer.ok) {
        if (stopped.current) return undefined
        onFamily(answer.value.family)
        const { remaining } = answer.value
        if (remaining === 0) break
        total = Math.max(total, remaining)
        setWork({ kind: 'finding', done: total - remaining, total })
        const next = await matchFamily()
        // A step that found nothing to do would ask for ever.
        if (next.ok && next.value.remaining >= remaining) {
          answer = { ok: true, value: { ...next.value, remaining: 0 } }
        } else answer = next
      }
      if (stopped.current) return undefined
      setWork(undefined)
      if (!answer.ok) {
        failed(answer.reason)
        return undefined
      }
      announceChange({ version: answer.value.version })
      return answer.value
    },
    [failed, onFamily],
  )

  /** The list as the app just read it, kept and found. How many games the family shares no more, too. */
  const send = useCallback(
    async (account: string, games: readonly { app: string; name: string }[]) => {
      onBusy(true)
      const first = await sendFamily(account, games)
      const last = await find(first)
      if (!stopped.current) onBusy(false)
      return first.ok && last ? { family: last.family, unmarked: first.value.unmarked } : undefined
    },
    [find, onBusy],
  )

  // A page left while the games were being found: the rest are found now.
  const left = useRef((family?.looking ?? 0) > 0)
  useEffect(() => {
    if (!left.current) return
    left.current = false
    onBusy(true)
    void matchFamily()
      .then(find)
      .then(() => {
        if (!stopped.current) onBusy(false)
      })
  }, [find, onBusy])

  const undo = async (added: readonly Added[]) => {
    let version: number | undefined
    let left = added.length
    let reason: string | undefined
    if (!stopped.current) {
      setUndoing(true)
      onBusy(true)
    }
    // Last added first, as many at a time as the API takes.
    for (let end = added.length; end > 0; end -= MAX_ADDITIONS) {
      const answer = await undoGames(added.slice(Math.max(0, end - MAX_ADDITIONS), end))
      if (!answer.ok) {
        reason = add(`errors.${answer.reason}`)
        break
      }
      version = answer.value.version
      left = Math.max(0, end - MAX_ADDITIONS)
    }
    if (version !== undefined) announceChange({ version })
    // The ones still on the shelf keep their Undo.
    const rest = added.slice(0, left)
    const text = [
      left < added.length ? add('list.undone', { count: added.length - left }) : undefined,
      left > 0 && left < added.length ? t('family.stillOn', { count: left }) : reason,
    ]
      .filter((line) => line !== undefined)
      .join(' ')
    if (stopped.current) {
      notify({
        message: text,
        ...(left > 0 ? { actions: [{ label: add('undo'), run: () => undo(rest) }] } : {}),
      })
      return
    }
    setSaid({ tone: reason ? 'trouble' : 'done', text, ...(left > 0 ? { undo: rest } : {}) })
    await onRefresh()
    setUndoing(false)
    onBusy(false)
    focusBack(message)
  }

  /**
   * The games chosen, onto the shelf. Whatever could not be added stays chosen for the next time. A
   * page left meanwhile stops nothing: the rest are added, and a notice says so.
   */
  const put = async (apps: readonly string[]) => {
    const total = apps.length
    const undone: Added[] = []
    let kept = 0
    let version: number | undefined
    let reason: string | undefined
    onBusy(true)
    setSaid(undefined)
    setWork({ kind: 'adding', done: 0, total })
    const waiting = new Set(apps)
    for (let at = 0; at < total; at += FAMILY_AT_ONCE) {
      const some = apps.slice(at, at + FAMILY_AT_ONCE)
      const answer = await addFamily(some)
      if (!answer.ok) {
        reason = answer.reason
        break
      }
      undone.push(...answer.value.undo)
      kept += answer.value.already
      version = answer.value.version
      if (answer.value.added + answer.value.already === some.length) {
        for (const app of some) waiting.delete(app)
      }
      if (stopped.current) continue
      onFamily(answer.value.family)
      setWork({ kind: 'adding', done: Math.min(at + some.length, total), total })
    }
    if (version !== undefined) announceChange({ version })
    const short = total - undone.length - kept
    const news = [
      undone.length > 0 ? t('family.added', { count: undone.length }) : undefined,
      short > 0 ? t('family.notAdded', { count: short }) : undefined,
    ].filter((line) => line !== undefined)
    if (stopped.current) {
      if (news.length > 0) {
        notify({
          message: news.join(' '),
          ...(undone.length > 0
            ? { actions: [{ label: add('undo'), run: () => undo(undone) }] }
            : {}),
        })
      }
      return
    }
    setWork(undefined)
    setPicked(waiting)
    onBusy(false)
    if (short > 0) {
      news.push(
        reason === 'too-many' ? t('family.tooMany') : t('family.stillChosen', { count: short }),
      )
    }
    if (news.length > 0) {
      setSaid({
        tone: short > 0 ? 'trouble' : 'done',
        text: news.join(' '),
        ...(undone.length > 0 ? { undo: undone } : {}),
      })
    }
    // Choose games goes with the last game there was to choose.
    focusBack(button, message)
  }

  return {
    work,
    said,
    setSaid,
    picked,
    setPicked,
    send,
    put,
    undo,
    undoing,
    button,
    message,
    focusBack,
  }
}
