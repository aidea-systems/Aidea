import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { Problem } from '@/components/Problem'
import { getPriceList } from '@/data/api'
import { describeProblem } from '@/data/errors'
import type { Article } from '@/data/types'
import { EmptyState } from '@/design/patterns/EmptyState'
import { Button } from '@/design/ui/button'
import { Skeleton } from '@/design/ui/skeleton'
import { formatMoney } from '@/domain/amount'
import type { DeviceVenue } from '@/state/device'
import { text } from '@/text'

const ALL = 'all'

/**
 * The venue's articles by group, each a button big enough for a thumb. The
 * same grid rings up a sale over the counter and a round for a table; what a
 * tap does with the article is the caller's.
 */
export function ArticleGrid({ venue, disabled, onAdd }: { venue: DeviceVenue; disabled: boolean; onAdd: (article: Article) => void }) {
  const t = text.sale
  const [group, setGroup] = useState<string>(ALL)
  const priceList = useQuery({ queryKey: ['price-list', venue.id], queryFn: () => getPriceList(venue.id), staleTime: 60_000 })
  const articles = priceList.data?.articles.filter((article) => group === ALL || article.articleGroupId === group) ?? []

  return (
    <section className="flex min-h-0 flex-col" aria-label={t.articles}>
      <div className="flex gap-2 overflow-x-auto border-b border-border bg-surface px-3 py-2">
        {[{ id: ALL, name: t.allGroups }, ...(priceList.data?.groups ?? [])].map((entry) => (
          <Button
            key={entry.id}
            variant={group === entry.id ? 'default' : 'outline'}
            className="h-12 shrink-0 px-5 text-base"
            aria-pressed={group === entry.id}
            onClick={() => setGroup(entry.id)}
          >
            {entry.name}
          </Button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {priceList.isPending ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 8 }, (_, index) => (
              <Skeleton key={index} className="h-24" />
            ))}
          </div>
        ) : priceList.isError ? (
          <div className="space-y-3">
            <Problem message={describeProblem(priceList.error)} />
            <Button variant="outline" size="touch" onClick={() => void priceList.refetch()}>
              {text.retry}
            </Button>
          </div>
        ) : articles.length === 0 ? (
          <EmptyState size="sm" title={priceList.data.articles.length === 0 ? t.noArticles : t.noArticlesInGroup} />
        ) : (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {articles.map((article) => (
              <li key={article.id}>
                <Button
                  variant="outline"
                  className="h-24 w-full flex-col items-start justify-between gap-1 px-3 py-2.5 text-left whitespace-normal"
                  disabled={disabled}
                  onClick={() => onAdd(article)}
                  data-slot="article"
                >
                  <span className="text-lg leading-tight font-medium">{article.name}</span>
                  <span className="text-base text-muted-foreground tabular-nums">{formatMoney(article.price.amount, article.price.currency)}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
