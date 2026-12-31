import type { Meta, StoryObj } from '@storybook/nextjs-vite'

import { SteamSignInHere } from './steam-sign-in-here'

/**
 * On a Steam card already linked, in Save State for Windows, while this computer has no Steam sign-in
 * to read a Steam family's games with: why, and the same button as linking.
 */
const meta = {
  title: 'Features/Desktop/SteamSignInHere',
  component: SteamSignInHere,
  args: { why: 'offer', page: 'account' },
} satisfies Meta<typeof SteamSignInHere>

export default meta
type Story = StoryObj<typeof meta>

/** Linked in a browser, or before the app kept a sign-in. */
export const Offer: Story = {}

/** No computer has read the family's games for over seven days. */
export const Known: Story = { args: { why: 'known' } }

/** Just back from Steam, and nothing was kept. */
export const NotKept: Story = { args: { why: 'not-kept' } }

export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div className="w-[17.5rem]">
        <Story />
      </div>
    ),
  ],
}
