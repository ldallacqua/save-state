import type { Meta, StoryObj } from '@storybook/nextjs-vite'

import { SteamSignIn } from './steam-sign-in'

/** The one way in to Steam: Valve's own button, and what Save State keeps. */
const meta = {
  title: 'Features/Platforms/SteamSignIn',
  component: SteamSignIn,
  args: { page: 'account' },
} satisfies Meta<typeof SteamSignIn>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
