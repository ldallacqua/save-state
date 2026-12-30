import type { Decorator, Meta, StoryObj } from '@storybook/nextjs-vite'
import { useEffect, useState } from 'react'

import type { FamilyGame, FamilyView } from '@/domain/sync/family'
import { SteamFamilyInApp } from '@/features/desktop/steam-family-app'
import { setBridgeForTests } from '@/features/desktop/tauri'

import { FamilyInBrowser, type SteamFamilyProps } from './steam-family'

/**
 * A Steam family's games, in the linked Steam card (ADR 015). Save State for Windows signs in on
 * Steam's own page and reads the list; a browser shows what it read, and chooses from it too.
 */

const ME = '76561190000000001'
const HOUR = 60 * 60 * 1000

const READ: FamilyView = {
  readAt: Date.now() - 3 * 24 * HOUR,
  onShelf: 42,
  unsorted: 6,
  toChoose: 312,
  looking: 0,
  notFound: 7,
}
const JUST_READ = { ...READ, readAt: Date.now() - HOUR }

const GAMES: FamilyGame[] = Array.from({ length: 312 }, (_, at) => ({
  app: String(at + 1),
  title: `Made-up Game ${String(at + 1).padStart(3, '0')}`,
  year: 1998 + (at % 28),
  cover: null,
}))

type Answers = Record<string, () => Promise<unknown>>

/** The app's commands and the site's API, answered here: nothing leaves the page. */
const answering = (commands: Answers | null, games: () => Promise<Response>): Decorator =>
  function Answering(Story) {
    const [ready, setReady] = useState(false)
    useEffect(() => {
      const real = window.fetch
      window.fetch = (input, init) =>
        String(input).endsWith('/family/games') ? games() : real(input, init)
      setBridgeForTests(
        commands && ((command) => commands[command]?.() ?? Promise.reject('failed')),
      )
      setReady(true)
      return () => {
        window.fetch = real
        setBridgeForTests(undefined)
      }
    }, [])
    return <div className="max-w-5xl p-6">{ready ? <Story /> : null}</div>
  }

const listed = async () => Response.json(GAMES)
const signedOut: Answers = { steam_family: async () => ({ state: 'out' }) }
const signedIn: Answers = { steam_family: async () => ({ state: 'in', account: ME }) }

const args: SteamFamilyProps = {
  name: 'Ana',
  account: ME,
  family: undefined,
  handle: 'sample',
  reads: false,
  waits: false,
  onBusy: () => undefined,
  onFamily: () => undefined,
  onRefresh: async () => undefined,
}

const meta = {
  title: 'Features/Platforms/SteamFamily',
  component: SteamFamilyInApp,
  args,
} satisfies Meta<typeof SteamFamilyInApp>

export default meta
type Story = StoryObj<typeof meta>

/** Why a second sign-in, before it is asked for. */
export const NeverSignedIn: Story = { decorators: [answering(signedOut, listed)] }

export const Read: Story = {
  args: { family: JUST_READ },
  decorators: [answering(signedIn, listed)],
}

export const AllHere: Story = {
  args: { family: { ...JUST_READ, toChoose: 0 } },
  decorators: [answering(signedIn, listed)],
}

/** The family shares only games its owner has too. */
export const NothingToBring: Story = {
  args: { family: { ...JUST_READ, onShelf: 0, unsorted: 0, toChoose: 0, notFound: 0 } },
  decorators: [answering(signedIn, listed)],
}

export const SignedOutAfterAReading: Story = {
  args: { family: READ },
  decorators: [answering(signedOut, listed)],
}

/** Press Sign in to Steam: the window was closed. */
export const WindowClosed: Story = {
  decorators: [
    answering({ ...signedOut, steam_family_sign_in: () => Promise.reject('closed') }, listed),
  ],
}

/** Press Sign in to Steam: it was another account's. */
export const AnotherAccount: Story = {
  decorators: [
    answering({ ...signedOut, steam_family_sign_in: () => Promise.reject('other') }, listed),
  ],
}

/** Press Sign in to Steam: its window is open, and the card waits for it. */
export const WindowOpen: Story = {
  decorators: [
    answering({ ...signedOut, steam_family_sign_in: () => new Promise(() => undefined) }, listed),
  ],
}

export const InABrowserNeverRead: Story = {
  render: (props) => <FamilyInBrowser {...props} />,
  decorators: [answering(null, listed)],
}

/** Choose games opens hundreds to choose from. */
export const InABrowser: Story = {
  args: { family: READ },
  render: (props) => <FamilyInBrowser {...props} />,
  decorators: [answering(null, listed)],
}

/** Choose games, with the list still on its way. */
export const PickerLoading: Story = {
  args: { family: READ },
  render: (props) => <FamilyInBrowser {...props} />,
  decorators: [answering(null, () => new Promise(() => undefined))],
}

/** Choose games, with no answer. */
export const PickerFailed: Story = {
  args: { family: READ },
  render: (props) => <FamilyInBrowser {...props} />,
  decorators: [answering(null, async () => new Response(null, { status: 500 }))],
}
