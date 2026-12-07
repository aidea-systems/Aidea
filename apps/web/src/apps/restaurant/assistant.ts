import type { AssistantQuestion } from '@/core/packs'

/**
 * The suggested questions of AIDEA Restaurant, in the wording of Restaurant PRD
 * 27.1. Each names the sample answer the repository works out for the unit and
 * the screen "Open report" leads to. Questions of the PRD the sample data
 * cannot answer (waste by location, how a new menu performed) are not offered.
 */
export const RESTAURANT_QUESTIONS: AssistantQuestion[] = [
  { id: 'best-location', question: 'Which restaurant had the highest sales last month?', reportPath: 'finance', category: 'financial' },
  { id: 'lowest-margin', question: 'Which menu items keep the least of their price?', reportPath: 'menu', reportTab: 'engineering', category: 'financial' },
  { id: 'rising-food-cost', question: 'Which dishes have a rising food cost?', reportPath: 'recipes', category: 'operational' },
  { id: 'reorder', question: 'Which ingredients are likely to run out this weekend?', reportPath: 'inventory', reportTab: 'alerts', category: 'operational' },
  { id: 'supplier-price-rise', question: 'Which supplier has increased prices the most?', reportPath: 'procurement/suppliers', category: 'supplier-terms' },
  { id: 'no-show-by-source', question: 'What is our no-show rate by reservation source?', reportPath: 'reservations', reportTab: 'analytics', category: 'operational' },
  { id: 'stock-variance', question: 'Which ingredients have the highest stock variance?', reportPath: 'recipes', reportTab: 'consumption', category: 'operational' },
  { id: 'overdue-food-safety', question: 'Which food-safety checks are overdue?', reportPath: 'food-safety', category: 'operational' },
  { id: 'lapsed-people', question: 'Which guests have not returned recently?', reportPath: 'guests', reportTab: 'segments', category: 'guest-personal' },
]
