import {
  ArrowRightToLineIcon,
  Gamepad2Icon,
  InboxIcon,
  PauseIcon,
  UsersIcon,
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

/**
 * The same tag at a box's foot, on a game my Steam family shares and I have no copy of (ADR 015).
 * It stands where the count of platforms would: a game with no copy has none.
 */
export function FamilyTag() {
  return (
    <span className="game-tag game-tag-foot" aria-hidden="true">
      <UsersIcon />
    </span>
  )
}
