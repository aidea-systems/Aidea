import {
  Boxes,
  CalendarClock,
  ChartColumn,
  ClipboardCheck,
  FileText,
  IdCard,
  Landmark,
  LayoutDashboard,
  ListChecks,
  Megaphone,
  MessageSquareText,
  Scale,
  Truck,
  Users,
  Wrench,
} from 'lucide-react'

import type { NavGroup, NavGroupId, NavItem } from './types'
import { NAV_GROUPS } from './types'

/**
 * Navigation items of the shared modules. One slug per screen, identical across
 * industries (spec 5.4). A pack may change the label, never the path.
 */
export const sharedNav = {
  home: (label: string): NavItem => ({ id: 'home', label, path: '', module: 'home', category: 'operational', icon: LayoutDashboard }),
  tasks: (label = 'Tasks'): NavItem => ({ id: 'tasks', label, path: 'tasks', module: 'tasks', category: 'operational', icon: ListChecks }),
  maintenance: (): NavItem => ({ id: 'maintenance', label: 'Maintenance', path: 'maintenance', module: 'maintenance', category: 'operational', icon: Wrench }),
  guests: (label = 'Guests'): NavItem => ({ id: 'guests', label, path: 'guests', module: 'guests', category: 'guest-personal', icon: Users }),
  marketing: (): NavItem => ({ id: 'marketing', label: 'Marketing', path: 'marketing', module: 'marketing', category: 'guest-personal', icon: Megaphone }),
  feedback: (): NavItem => ({ id: 'feedback', label: 'Feedback', path: 'feedback', module: 'feedback', category: 'operational', icon: MessageSquareText }),
  recipes: (label: string): NavItem => ({ id: 'recipes', label, path: 'recipes', module: 'recipes', category: 'operational', icon: Scale }),
  inventory: (): NavItem => ({ id: 'inventory', label: 'Inventory', path: 'inventory', module: 'inventory', category: 'operational', icon: Boxes }),
  procurement: (): NavItem => ({ id: 'procurement', label: 'Procurement', path: 'procurement', module: 'procurement', category: 'supplier-terms', icon: ClipboardCheck }),
  suppliers: (): NavItem => ({ id: 'suppliers', label: 'Suppliers', path: 'procurement/suppliers', module: 'procurement', category: 'supplier-terms', icon: Truck }),
  employees: (): NavItem => ({ id: 'employees', label: 'Employees', path: 'team', module: 'team', category: 'hr', icon: IdCard }),
  schedule: (): NavItem => ({ id: 'schedule', label: 'Schedule', path: 'team/schedule', module: 'team', category: 'operational', icon: CalendarClock }),
  analytics: (): NavItem => ({ id: 'analytics', label: 'Analytics', path: 'analytics', module: 'analytics', category: 'financial', icon: ChartColumn }),
  finance: (): NavItem => ({ id: 'finance', label: 'Finance', path: 'finance', module: 'finance', category: 'financial', icon: Landmark }),
  reports: (): NavItem => ({ id: 'reports', label: 'Reports', path: 'reports', module: 'reports', category: 'financial', icon: FileText }),
}

/** Builds the six groups in their fixed order. */
export function sixGroups(items: Record<NavGroupId, NavItem[]>): NavGroup[] {
  return NAV_GROUPS.map((group) => ({ id: group.id, label: group.label, items: items[group.id] }))
}
