import {
  ArrowRightToLineIcon,
  Gamepad2Icon,
  InboxIcon,
  PauseIcon,
  type LucideIcon,
} from 'lucide-react'

import type { Status } from '@/domain/library/values'

/** The statuses a box says with a tag on its corner (spec 3.2): the others stand or are lit their own way. */
const tags: Partial<Record<Status, LucideIcon>> = {
  'up-next': ArrowRightToLineIcon,
  'on-hold': PauseIcon,
  played: Gamepad2Icon,
  // Waiting to be placed, as the wall's inbox says: it stood as Backlog does (review 01, 55).
  unsorted: InboxIcon,
}

/** The matte square tag on a box's corner, with its status's mark; nothing for a status that has none. */
export function StatusTag({ status }: { status: Status }) {
  const Icon = tags[status]
  return Icon ? (
    <span className="game-tag" aria-hidden="true">
      <Icon />
    </span>
  ) : null
}
