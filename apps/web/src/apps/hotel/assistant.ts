import type { AssistantQuestion } from '@/core/packs'

/**
 * The suggested questions of AIDEA Hotel. Each names the sample answer the
 * repository works out for the property and the screen "Open report" leads to.
 * Only questions the sample data can answer are offered.
 */
export const HOTEL_QUESTIONS: AssistantQuestion[] = [
  { id: 'occupancy-tonight', question: 'How full is the hotel tonight?', reportPath: 'revenue', category: 'financial' },
  { id: 'channel-revenue', question: 'Which booking channel brings the most room revenue?', reportPath: 'revenue', reportTab: 'channels', category: 'financial' },
  { id: 'consumption-above-standard', question: 'Where is amenity consumption above the room standard?', reportPath: 'room-standards', category: 'operational' },
  { id: 'rooms-out-of-order', question: 'Which rooms are out of order?', reportPath: 'rooms', category: 'operational' },
  { id: 'overdue-maintenance', question: 'Which maintenance work orders are overdue?', reportPath: 'maintenance', category: 'operational' },
  { id: 'reorder', question: 'Which supplies are at or below their reorder point?', reportPath: 'inventory', reportTab: 'alerts', category: 'operational' },
  { id: 'lapsed-people', question: 'Which returning guests have not come back recently?', reportPath: 'guests', reportTab: 'segments', category: 'guest-personal' },
]
