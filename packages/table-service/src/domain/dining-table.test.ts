import { describe, expect, it } from 'vitest';
import { parseDiningTableShape, parseTablePosition } from './dining-table.js';

describe('parseDiningTableShape', () => {
  it('takes the three outlines a plan draws, spelled exactly', () => {
    for (const shape of ['round', 'square', 'rect']) {
      expect(parseDiningTableShape(shape)).toEqual({ kind: 'ok', value: shape });
    }
    for (const input of ['Round', ' square', 'rectangle', '']) {
      expect(parseDiningTableShape(input)).toEqual({
        kind: 'err',
        error: { kind: 'InvalidDiningTableShape', input },
      });
    }
  });
});

describe('parseTablePosition', () => {
  it('takes whole percentages of the plan, its edges included', () => {
    expect(parseTablePosition({ x: 0, y: 100 })).toEqual({ kind: 'ok', value: { x: 0, y: 100 } });
    expect(parseTablePosition({ x: 37, y: 62 })).toEqual({ kind: 'ok', value: { x: 37, y: 62 } });
  });

  it('names the coordinate that is off the plan or not whole, and rounds nothing', () => {
    const refused = (x: number, y: number) => parseTablePosition({ x, y });
    expect(refused(-1, 50)).toEqual({
      kind: 'err',
      error: { kind: 'InvalidTablePosition', field: 'x' },
    });
    expect(refused(50, 100.5)).toEqual({
      kind: 'err',
      error: { kind: 'InvalidTablePosition', field: 'y' },
    });
    expect(refused(101, 200)).toEqual({
      kind: 'err',
      error: { kind: 'InvalidTablePosition', field: 'x' },
    });
    expect(refused(50, Number.POSITIVE_INFINITY)).toEqual({
      kind: 'err',
      error: { kind: 'InvalidTablePosition', field: 'y' },
    });
  });
});
