import type { InferSelectModel } from 'drizzle-orm';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { appSchema } from './app-schema.js';
import { brandedIdColumn } from './branded-id-column.js';

type WidgetId = string & { readonly __brand: 'WidgetId' };
type GadgetId = string & { readonly __brand: 'GadgetId' };

const widgetIdColumn = brandedIdColumn<WidgetId>();
const gadgetIdColumn = brandedIdColumn<GadgetId>();

// Declared only to inspect column metadata and inferred types; no query
// is ever run against it.
const widgets = appSchema.table('_branded_id_column_test', {
  id: widgetIdColumn('id').primaryKey(),
  parentId: widgetIdColumn('parent_id'),
  gadgetId: gadgetIdColumn('gadget_id').notNull(),
});

describe('brandedIdColumn', () => {
  it('declares the column as uuid', () => {
    expect(widgets.id.getSQLType()).toBe('uuid');
    expect(widgets.gadgetId.getSQLType()).toBe('uuid');
  });

  it('types selected values as the branded ID, nullable when the column is', () => {
    type Row = InferSelectModel<typeof widgets>;
    expectTypeOf<Row['id']>().toEqualTypeOf<WidgetId>();
    expectTypeOf<Row['parentId']>().toEqualTypeOf<WidgetId | null>();
    expectTypeOf<Row['gadgetId']>().toEqualTypeOf<GadgetId>();
  });

  it('keeps different brands distinct', () => {
    type Row = InferSelectModel<typeof widgets>;
    expectTypeOf<Row['gadgetId']>().not.toEqualTypeOf<WidgetId>();
  });

  it('passes the value through unchanged in both directions', () => {
    const raw = '11111111-1111-4111-8111-111111111111';
    const id = widgets.id.mapFromDriverValue(raw);
    expect(id).toBe(raw);
    expect(widgets.id.mapToDriverValue(id)).toBe(raw);
  });
});
