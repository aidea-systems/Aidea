/**
 * The API lists in pages (a cursor, at most 200 rows a page). A till needs a
 * venue's whole price list and everyone who works there, so it follows the
 * cursor to the end.
 */

/** More pages than this means something is wrong with the cursor, not that a cafe has 10,000 articles. */
const MAX_PAGES = 50

export async function fetchAllPages<Row>(fetchPage: (cursor: string | null) => Promise<{ rows: Row[]; nextCursor: string | null }>): Promise<Row[]> {
  const all: Row[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { rows, nextCursor } = await fetchPage(cursor)
    all.push(...rows)
    if (nextCursor === null) return all
    cursor = nextCursor
  }
  throw new Error('The list did not end. Try again.')
}

/** The most rows the API gives in one page. */
export const FULL_PAGE = 200

/** "?limit=200" or "?limit=200&cursor=…", for a list route. A smaller `limit` is for a list read a screen at a time. */
export const pageQuery = (cursor: string | null, extra: Record<string, string> = {}, limit: number = FULL_PAGE): string => {
  const params = new URLSearchParams({ ...extra, limit: String(limit) })
  if (cursor !== null) params.set('cursor', cursor)
  return `?${params.toString()}`
}
