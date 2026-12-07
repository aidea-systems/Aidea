import type { AssistantQuestion } from '@/core/packs'

/**
 * The suggested questions of AIDEA Nightclub (Nightclub PRD 25.1). Each names
 * the sample answer the repository works out for the venue and the screen
 * "Open report" leads to. Only questions the sample data can answer are offered.
 */
export const NIGHTCLUB_QUESTIONS: AssistantQuestion[] = [
  { id: 'stock-out-forecast', question: 'Which products are likely to run out before Saturday?', reportPath: 'inventory', reportTab: 'alerts', category: 'operational' },
  { id: 'event-contribution', question: 'Which event generated the highest contribution in the last four weeks?', reportPath: 'finance', category: 'financial' },
  { id: 'revenue-per-attendee', question: 'Which events have the highest revenue per attendee?', reportPath: 'finance', category: 'financial' },
  // Figures about every promoter are for the people who manage promoters, never for a promoter.
  { id: 'promoter-arrivals', question: 'Which promoters brought the most checked-in guests?', reportPath: 'promoters', category: 'operational', requires: { action: 'manage', module: 'promoters' } },
  // Past nights are not the door's business: the door works tonight's lists only.
  { id: 'guest-list-arrival-rate', question: 'Which guest-list type has the highest arrival rate?', reportPath: 'guest-lists', category: 'operational', requires: { action: 'manage', module: 'guest-lists' } },
  { id: 'weekend-issues', question: 'What were the main operational issues last weekend?', reportPath: 'security', reportTab: 'analysis', category: 'security-incident' },
  { id: 'lapsed-people', question: 'Which guests have not returned in the last 90 days?', reportPath: 'guests', reportTab: 'segments', category: 'guest-personal' },
]
