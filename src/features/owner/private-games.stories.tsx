import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, within } from 'storybook/test'

import { AdultGames } from './adult-games'
import { PrivateGamesView } from './private-games'

/**
 * Settings, Privacy & content: the account's one switch for private and adult games (spec 11.1), and
 * this device's, for whoever is signed out (spec 3.13).
 */
const meta = {
  title: 'Features/Private games',
  component: PrivateGamesView,
  args: { hidden: false, onChange: fn() },
} satisfies Meta<typeof PrivateGamesView>

export default meta
type Story = StoryObj<typeof meta>

export const Off: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('switch'))
    await expect(args.onChange).toHaveBeenCalledWith(true)
  },
}

export const On: Story = { args: { hidden: true } }

export const Saving: Story = { args: { hidden: true, saving: 'saving' } }

export const Saved: Story = { args: { hidden: true, saving: 'saved' } }

/** "Hide now" was pressed with no connection: hidden here, and still to reach the account. */
export const Waiting: Story = { args: { hidden: true, waits: true } }

export const Failed: Story = { args: { saving: 'failed' } }

export const SignedOut: Story = { render: () => <AdultGames /> }
