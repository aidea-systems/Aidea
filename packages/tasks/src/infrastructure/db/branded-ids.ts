import type {
  BusinessUnitId,
  HandoverNoteId,
  StaffMemberId,
  TaskId,
  TaskTemplateId,
} from '@bi/core';
import { brandedIdColumn } from '@bi/db';

/**
 * Drizzle column types for the branded IDs this module's tables use
 * (ADR 0012). Built from `brandedIdColumn` in `@bi/db`, which holds the
 * one cast they share. The last two belong to `org`; each module
 * declares the column types it needs rather than importing another
 * module's internals.
 */
export const taskIdColumn = brandedIdColumn<TaskId>();
export const taskTemplateIdColumn = brandedIdColumn<TaskTemplateId>();
export const handoverNoteIdColumn = brandedIdColumn<HandoverNoteId>();
export const businessUnitIdColumn = brandedIdColumn<BusinessUnitId>();
export const staffMemberIdColumn = brandedIdColumn<StaffMemberId>();
