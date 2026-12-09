import { useCallback } from 'react'
import { useSearchParams } from 'react-router'

/**
 * Changes several parameters of the address in one navigation. React Router
 * does not queue updates: the function form of `setSearchParams` reads the
 * parameters of the last render, so of two updates made in one event only the
 * second survives. Closing one drawer and opening another, or clearing two
 * parameters at once, goes through here.
 */
export function useParamsUpdate(): (changes: Record<string, string | null>) => void {
  const [, setParams] = useSearchParams()
  return useCallback(
    (changes: Record<string, string | null>) =>
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous)
          for (const [name, value] of Object.entries(changes)) {
            if (value) next.set(name, value)
            else next.delete(name)
          }
          return next
        },
        { replace: true },
      ),
    [setParams],
  )
}

/**
 * The record open in the drawer, kept in the address (`?record=`): a link from
 * an exception or a notification can open it, and the back button closes it.
 * To change two parameters in one event, use `useParamsUpdate`.
 */
export function useRecordParam(name = 'record'): [string | null, (id: string | null) => void] {
  const [params] = useSearchParams()
  const update = useParamsUpdate()
  const set = useCallback((id: string | null) => update({ [name]: id }), [name, update])
  return [params.get(name), set]
}
