/** Where a notification, exception or search result leads. The shell turns it into a route and checks access. */
export type LinkTarget =
  | { kind: 'unit'; path: string }
  | { kind: 'admin'; screen: 'organization' | 'users' | 'modules' | 'integrations' }

export type DataCategoryView =
  | 'financial'
  | 'hr'
  | 'guest-personal'
  | 'guest-sensitive'
  | 'security-incident'
  | 'supplier-terms'
  | 'operational'

export type SeverityView = 'critical' | 'warning' | 'info'

/** Set on an entry that only people who may do this should be shown, whatever else they may open. */
export interface RequiredPermissionView {
  action: 'approve' | 'manage'
  module: string
}
