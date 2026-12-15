import { createBrowserRouter, Outlet } from 'react-router'

import { Modules, Organization, Users } from '@/apps/admin'
import { Compare, Exceptions, Portfolio } from '@/apps/group'

import { NoAccess } from './pages/NoAccess'
import { NotFound } from './pages/NotFound'
import { RouteError } from './pages/RouteError'
import { SignIn } from './pages/SignIn'
import { AdminIndex, CompanyRoute, RequireAdmin, RequireGroup, RootRedirect } from './routes/guards'
import { UnitApp } from './routes/UnitApp'
import { AppShell } from './shell/AppShell'

/**
 * Routes per spec 5.4. Deep links work on reload because the context is read
 * from the URL.
 *
 * Only what has a backend is routed. The rest of the group layer, the other
 * Administration screens and the screens of a unit get their routes back as they move into
 * this app, in the change that also lists them in core/connected.
 */
export const router = createBrowserRouter([
  { path: '/login', element: <SignIn />, errorElement: <RouteError standalone /> },
  {
    // Everything below needs someone to be signed in: the shell sends the rest to /login.
    element: <AppShell />,
    errorElement: <RouteError standalone />,
    children: [
      {
        // A screen that throws is caught here, inside the shell, so navigation stays usable.
        element: <Outlet />,
        errorElement: <RouteError />,
        children: [
          { path: '/', element: <RootRedirect /> },

          { path: '/group', element: <RequireGroup screen="portfolio"><Portfolio /></RequireGroup> },
          { path: '/group/compare', element: <RequireGroup screen="compare"><Compare /></RequireGroup> },
          { path: '/group/exceptions', element: <RequireGroup screen="exceptions"><Exceptions /></RequireGroup> },
          { path: '/group/companies/:companyId', element: <CompanyRoute /> },

          { path: '/unit/:unitId/*', element: <UnitApp /> },

          { path: '/admin', element: <AdminIndex /> },
          { path: '/admin/organization', element: <RequireAdmin screen="organization"><Organization /></RequireAdmin> },
          { path: '/admin/users', element: <RequireAdmin screen="users"><Users /></RequireAdmin> },
          { path: '/admin/modules', element: <RequireAdmin screen="modules"><Modules /></RequireAdmin> },

          { path: '/no-access', element: <NoAccess /> },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
])
