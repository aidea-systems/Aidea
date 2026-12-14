import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { date, integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  roomReservationIdColumn,
  stayGuestIdColumn,
} from '../branded-ids.js';

/**
 * `app.stay_guests` — one person who sleeps in the hotel on a
 * reservation. See migration 0006 and docs/modules/accommodation.md
 * "StayGuest". All of it is personal data.
 *
 * The closed-set columns (`sex`, `document_type`, `tax_exemption`) are
 * plain `text`; the row to domain mapper narrows them.
 */
export const stayGuests = appSchema.table('stay_guests', {
  id: stayGuestIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  reservationId: roomReservationIdColumn('reservation_id').notNull(),
  givenName: text('given_name').notNull(),
  surname: text('surname').notNull(),
  sex: text('sex').notNull(),
  dateOfBirth: date('date_of_birth', { mode: 'date' }).notNull(),
  countryOfBirth: text('country_of_birth').notNull(),
  cityOfBirth: text('city_of_birth').notNull(),
  citizenship: text('citizenship').notNull(),
  countryOfResidence: text('country_of_residence').notNull(),
  cityOfResidence: text('city_of_residence').notNull(),
  residenceAddress: text('residence_address'),
  documentType: text('document_type').notNull(),
  documentNumber: text('document_number'),
  documentErasedAt: timestamp('document_erased_at', { withTimezone: true }),
  taxExemption: text('tax_exemption'),
  registrationMode: text('registration_mode'),
  arrivalReportedAt: timestamp('arrival_reported_at', { withTimezone: true }),
  arrivalReportAttempts: integer('arrival_report_attempts').notNull().default(0),
  arrivalReportError: text('arrival_report_error'),
  departureReportedAt: timestamp('departure_reported_at', { withTimezone: true }),
  departureReportAttempts: integer('departure_report_attempts').notNull().default(0),
  departureReportError: text('departure_report_error'),
  removedAt: timestamp('removed_at', { withTimezone: true }),
  removedBy: uuid('removed_by'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
