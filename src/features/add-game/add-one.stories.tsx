import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { userEvent, within } from 'storybook/test'

import type { AddActions } from './actions'
import { AddOne } from './add-one'

/** Adding one game (spec 4.1), here one that joins a game already on the shelf. */

const PC = { id: 6, key: 'pc', name: 'PC', short: 'PC' }
const SWITCH = { id: 130, key: 'switch', name: 'Nintendo Switch', short: 'Switch' }

const actions = (platforms: number[]): AddActions => ({
  search: async () => ({
    ok: true,
    value: {
      results: [
        {
          igdbId: 37034,
          slug: 'skyrim-switch',
          title: 'Skyrim on Switch',
          year: 2017,
          kind: 'port',
          platforms: [130],
          alsoOn: [],
          ports: [],
        },
      ],
      platforms: [PC, SWITCH],
      habits: { order: [], formats: {} },
    },
  }),
  grouping: async () => ({
    ok: true,
    value: {
      action: 'join',
      entry: { slug: 'skyrim', title: 'The Elder Scrolls V: Skyrim', platforms },
      relation: 'port',
      because: 'port',
      ask: true,
    },
  }),
  add: async () => ({ ok: false, reason: 'failed' }),
  undo: async () => ({ ok: true, value: 1 }),
  steamLink: async () => ({ ok: false, reason: 'not-allowed' }),
  addSteam: async () => ({ ok: false, reason: 'not-allowed' }),
})

const meta = {
  title: 'Features/Add one',
  component: AddOne,
  args: { actions: actions([6]), onAdded: () => undefined, onOpenOwned: () => undefined },
  decorators: [
    (Story) => (
      <div className="max-w-xl p-6">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const form = within(canvasElement)
    await userEvent.type(form.getByRole('combobox'), 'skyrim')
    await userEvent.click(await form.findByRole('option', { name: /Skyrim/ }))
    await form.findByRole('radio', { name: /Skyrim/ })
  },
} satisfies Meta<typeof AddOne>

export default meta
type Story = StoryObj<typeof meta>

/** Joined to a game I own: Wishlist is greyed out, and the line under the statuses says why (spec 7.5). */
export const JoinsAnOwnedGame: Story = {}

/** Joined to a game I have no copy of: Wishlist is not greyed out. */
export const JoinsAWishedGame: Story = { args: { actions: actions([]) } }
