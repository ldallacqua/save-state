import type { ComponentProps } from 'react'

import { cn } from '@/ui/cn'
import { Ledge } from '@/ui/ledge'
import { LogoMark } from '@/ui/logo'

/**
 * The mark standing on a lit shelf, 240 by 120: what the desktop app's welcome page opens with. Its
 * light fades out before the box's edges, and no text may sit in it. Decoration: the name is always
 * written beside it.
 */
function LitMark({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div aria-hidden="true" data-slot="lit-mark" className={cn('lit-mark', className)} {...props}>
      <Ledge itemsClassName="justify-center">
        <LogoMark className="h-16 text-text" />
      </Ledge>
    </div>
  )
}

export { LitMark }
