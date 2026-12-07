import { ShieldX } from 'lucide-react'
import { Link } from 'react-router'

import { useAccess } from '@/core/access'
import { EmptyState } from '@/design/patterns'
import { Button } from '@/design/ui/button'

/** Shown when a persona opens a URL they may not see (spec 5.3). Calm, with a way home. */
export function NoAccess() {
  const access = useAccess()
  const home = access.home()
  return (
    <div data-slot="no-access">
      <EmptyState
        icon={ShieldX}
        title="You do not have access to this area"
        description={`${access.persona.label} does not include this screen. Nothing is wrong; it simply is not part of this role.`}
        action={
          home !== '/no-access' ? (
            <Button asChild>
              <Link to={home}>Go to your home screen</Link>
            </Button>
          ) : undefined
        }
      />
    </div>
  )
}
