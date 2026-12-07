import type { AssistantQuestion } from '@/core/packs'

/**
 * The suggested questions of AIDEA Cafe, in the wording and order of Cafe PRD
 * 20.1. Each names the sample answer the repository works out for the unit and
 * the screen "Open report" leads to.
 */
export const CAFE_QUESTIONS: AssistantQuestion[] = [
  { id: 'best-location', question: 'Which location performed best last month?', reportPath: 'finance', category: 'financial' },
  { id: 'top-products', question: 'What were our top-selling products this week?', reportPath: 'analytics', reportTab: 'products', category: 'financial' },
  { id: 'declining-products', question: 'Which products have declining sales?', reportPath: 'analytics', reportTab: 'products', category: 'financial' },
  { id: 'stock-variance', question: 'Which ingredients have the highest stock variance?', reportPath: 'recipes', reportTab: 'consumption', category: 'operational' },
  { id: 'lowest-margin', question: 'Which products have the lowest estimated margin?', reportPath: 'menu', reportTab: 'portfolio', category: 'financial' },
  { id: 'reorder', question: 'What should we reorder for the next few days?', reportPath: 'inventory', reportTab: 'alerts', category: 'operational' },
  { id: 'lapsed-people', question: 'Which customers have not visited recently?', reportPath: 'guests', reportTab: 'segments', category: 'guest-personal' },
  { id: 'latest-campaign', question: 'How did the latest campaign perform?', reportPath: 'marketing', category: 'guest-personal' },
  { id: 'overdue-maintenance', question: 'Which equipment maintenance tasks are overdue?', reportPath: 'maintenance', category: 'operational' },
]
