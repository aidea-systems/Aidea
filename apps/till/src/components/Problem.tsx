import { TriangleAlert } from 'lucide-react'

/** One sentence about what went wrong, where the person is looking. Announced to screen readers. */
export function Problem({ message }: { message: string | null }) {
  if (message === null) return null
  return (
    <p role="alert" className="flex items-start gap-2 rounded-lg bg-bad-soft px-3 py-2.5 text-base text-bad">
      <TriangleAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
      <span>{message}</span>
    </p>
  )
}
