import { describe, expect, it } from 'vitest';
import { reachCovers } from './handover-note.js';

describe('reachCovers', () => {
  it('takes in every department for a reader of the whole venue', () => {
    expect(reachCovers('all', 'front-office')).toBe(true);
    expect(reachCovers('all', 'housekeeping')).toBe(true);
  });

  it('takes in only the departments named, and none when none is named', () => {
    expect(reachCovers(['housekeeping'], 'housekeeping')).toBe(true);
    expect(reachCovers(['housekeeping'], 'front-office')).toBe(false);
    expect(reachCovers(['housekeeping', 'maintenance'], 'maintenance')).toBe(true);
    expect(reachCovers([], 'housekeeping')).toBe(false);
  });
});
