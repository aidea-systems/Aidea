import type { ReactNode } from 'react'

import { text } from '@/text'

/**
 * The frame of every screen that asks one thing: the product's name, a
 * title, a line of help, the thing itself, and what else can be done.
 */
export function Frame({ title, hint, children, footer, wide = false }: { title: string; hint?: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return (
    <main className="flex min-h-full flex-col items-center bg-background px-4 py-8 md:justify-center">
      <div className={`w-full space-y-5 ${wide ? 'max-w-3xl' : 'max-w-md'}`}>
        <p className="text-lg font-semibold tracking-tight text-foreground">{text.product}</p>
        <section className="space-y-5 rounded-lg border border-border bg-surface p-6">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
            {hint ? <p className="text-base text-muted-foreground">{hint}</p> : null}
          </div>
          {children}
        </section>
        {footer ? <div className="flex flex-wrap items-center justify-between gap-2">{footer}</div> : null}
      </div>
    </main>
  )
}
