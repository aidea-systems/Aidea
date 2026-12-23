import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import './print.css'

/**
 * A document laid out for paper and handed to the browser's own print
 * dialog: an invoice, a bill. Mount it to print; it asks for the printer
 * once it is in the page and says when the dialog is closed, printed or
 * not. To print again, mount it again (a new `key`).
 *
 * Nothing is made on the server and nothing is kept: the sheet is built
 * from what the screen has already read. It stands beside the app in the
 * page, not inside it, so that the stylesheet can print it alone
 * (`print.css`); on a screen it is never visible.
 *
 * Not in the original, which prints nothing.
 */
export function PrintSheet({ children, onDone }: { children: ReactNode; onDone: () => void }) {
  // The latest `onDone` without asking for the printer again when the parent renders.
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  }, [onDone])

  useEffect(() => {
    const closed = () => done.current()
    window.addEventListener('afterprint', closed)
    // One frame later: the sheet is in the page and laid out.
    const frame = requestAnimationFrame(() => window.print())
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('afterprint', closed)
    }
  }, [])

  return createPortal(
    <div className="print-sheet" data-slot="print-sheet">
      {children}
    </div>,
    document.body,
  )
}
