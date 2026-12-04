import { describe, expect, it } from 'vitest';
import {
  type LifecycleHistoryEntry,
  buildMetadataWithLifecycleEntry,
} from './lifecycle-history.js';

const first: LifecycleHistoryEntry = {
  event: 'deactivate',
  reason: 'closed for winter',
  occurredAt: '2026-11-01T08:00:00.000Z',
};
const second: LifecycleHistoryEntry = {
  event: 'reactivate',
  reason: null,
  occurredAt: '2027-04-01T08:00:00.000Z',
};

describe('buildMetadataWithLifecycleEntry', () => {
  it('starts the history when metadata has none', () => {
    expect(buildMetadataWithLifecycleEntry({}, first)).toEqual({ lifecycle_history: [first] });
  });

  it('appends to an existing history and keeps other keys', () => {
    const metadata = { note: 'seasonal', lifecycle_history: [first] };
    expect(buildMetadataWithLifecycleEntry(metadata, second)).toEqual({
      note: 'seasonal',
      lifecycle_history: [first, second],
    });
  });

  it('does not mutate the metadata it was given', () => {
    const history = [first];
    const metadata = { lifecycle_history: history };
    buildMetadataWithLifecycleEntry(metadata, second);
    expect(metadata).toEqual({ lifecycle_history: [first] });
    expect(history).toHaveLength(1);
  });

  it('replaces a history value that is not an array', () => {
    expect(buildMetadataWithLifecycleEntry({ lifecycle_history: 'corrupt' }, first)).toEqual({
      lifecycle_history: [first],
    });
  });
});
