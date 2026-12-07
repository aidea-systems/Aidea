import { Compass } from 'lucide-react'
import { Link } from 'react-router'

import { EmptyState } from '@/design/patterns'
import { Button } from '@/design/ui/button'

export function NotFound() {
  return (
    <div data-slot="not-found">
      <EmptyState
        icon={Compass}
        title="This page does not exist"
        description="The address may be mistyped, or the record may no longer exist."
        action={
          <Button asChild>
            <Link to="/">Go to your home screen</Link>
          </Button>
        }
      />
    </div>
  )
}
