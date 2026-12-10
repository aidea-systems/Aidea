import { formatDateTime } from '@/core/format'
import { ActionError } from '@/data/repositories'
import type { AsyncStatus, ErrorContent, KpiDefinition } from '@/design/patterns'

/** The state a pattern should show for a query: undefined once the data is there, so the pattern decides between ready and empty. */
export function statusOf(query: { isPending: boolean; isError: boolean }): AsyncStatus | undefined {
  return query.isPending ? 'loading' : query.isError ? 'error' : undefined
}

/** The same, for a figure built from several queries. */
export function statusOfAll(...queries: { isPending: boolean; isError: boolean }[]): AsyncStatus | undefined {
  return queries.some((query) => query.isError) ? 'error' : queries.some((query) => query.isPending) ? 'loading' : undefined
}

/** What an error state says: a read changes nothing, so it can simply be tried again. */
export function loadError(what: string, ...queries: { refetch: () => unknown }[]): ErrorContent {
  return {
    title: `${what} could not be loaded`,
    message: 'Nothing was lost. Try again.',
    onRetry: () => queries.forEach((query) => void query.refetch()),
  }
}

/** The message of a failed action, written for the user. */
export function actionMessage(error: unknown): string {
  return error instanceof ActionError ? error.message : 'That did not work. Nothing was changed; try again.'
}

/** A definition popover's content. All four parts are mandatory (spec 4.4). */
export function define(definition: string, source: string, calculatedAt: Date | undefined, completeness: string): KpiDefinition {
  return { definition, source, calculatedAt: calculatedAt ? formatDateTime(calculatedAt) : '—', completeness }
}
