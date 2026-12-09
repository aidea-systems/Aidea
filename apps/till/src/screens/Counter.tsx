import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, Armchair, LogOut, ReceiptText } from 'lucide-react'
import { useCallback, useState } from 'react'

import { Problem } from '@/components/Problem'
import { endStaffSession, getCurrentShift, getCurrentStaffSession, getFloor } from '@/data/api'
import { describeProblem, isNoOpenShift, isStaffSessionEnded } from '@/data/errors'
import type { Receipt as ReceiptData, Shift } from '@/data/types'
import { Button } from '@/design/ui/button'
import { Skeleton } from '@/design/ui/skeleton'
import { openTableCount } from '@/domain/tabs'
import { emptyTicket, pieceCount, type Ticket } from '@/domain/ticket'
import { type DeviceRegister, type DeviceStaff, type DeviceVenue, useDevice } from '@/state/device'
import { text } from '@/text'

import { CancelReceipt, ReceiptCancelled } from './CancelReceipt'
import { CashMovements } from './CashMovements'
import { CloseShift, ShiftClosed } from './CloseShift'
import { OpenShift } from './OpenShift'
import { Receipt } from './Receipt'
import { ReceiptDetail, Receipts } from './Receipts'
import { Sale } from './Sale'
import { Tables } from './Tables'
import { TableTab } from './TableTab'

type View =
  | { name: 'sale' }
  /** The receipt just issued: for a sale over the counter, or for a table that paid. */
  | { name: 'receipt'; receipt: ReceiptData; from: 'sale' | 'tables' }
  /** The venue's tables, and one of them opened. */
  | { name: 'tables' }
  | { name: 'table'; table: { id: string; label: string; areaName: string } }
  /** The register's receipts, and one of them opened. */
  | { name: 'receipts' }
  | { name: 'receipt-detail'; receiptId: string }
  /** Asking why a receipt is cancelled, and what came of it. */
  | { name: 'cancel'; receipt: ReceiptData }
  | { name: 'cancelled'; cancellation: ReceiptData; original: ReceiptData }
  | { name: 'cash' }
  | { name: 'close' }
  | { name: 'closed'; shift: Shift }

/** A fresh ticket with an id of its own. The id travels with every attempt to send it. */
const newTicket = (): Ticket => emptyTicket(crypto.randomUUID())

/**
 * The till at work: someone is logged in at a register. What it shows depends
 * on the register's shift. No open shift: count the drawer in. An open one:
 * sell, look at the receipt just issued, look through the register's receipts
 * and cancel one, record cash put into or taken out of the drawer, or count
 * the drawer out. A venue that serves tables also has its tables here: what
 * each has ordered, another round, and the payment.
 *
 * The ticket lives here and not on the sale screen, so a look at the receipts
 * or a cash movement in the middle of a sale does not lose it.
 *
 * Two answers of the server change the picture from anywhere, and every
 * screen below reports its failures here so they are handled in one place:
 * the log-in has ended (back to the PIN), and the shift is closed (back to
 * counting in), which happens when a colleague closed it from another tablet.
 */
export function Counter({ venue, register, staff }: { venue: DeviceVenue; register: DeviceRegister; staff: DeviceStaff }) {
  const queryClient = useQueryClient()
  const forgetStaff = useDevice((state) => state.logOut)
  const [view, setView] = useState<View>({ name: 'sale' })
  const [ticket, setTicket] = useState<Ticket>(newTicket)
  const [ticketNotice, setTicketNotice] = useState<string | null>(null)

  const shiftKey = ['shift', venue.id, register.id] as const
  const shift = useQuery({
    queryKey: shiftKey,
    // "No open shift" is an answer, not a failure.
    queryFn: async (): Promise<Shift | null> => {
      try {
        return await getCurrentShift(venue.id, register.id)
      } catch (error) {
        if (isNoOpenShift(error)) return null
        throw error
      }
    },
  })

  // Does this venue serve tables, and how many are being served? `null` is a
  // venue without them, which then has no button for them. The floor itself
  // is read by its own screen each time that opens; this is for the button
  // and for the note on the closing screen.
  const floorKey = ['floor', venue.id] as const
  const floor = useQuery({ queryKey: floorKey, queryFn: () => getFloor(venue.id) })
  const refreshFloor = () => queryClient.invalidateQueries({ queryKey: floorKey })

  const react = useCallback(
    (error: unknown) => {
      if (isStaffSessionEnded(error)) forgetStaff()
      if (isNoOpenShift(error)) {
        setView({ name: 'sale' })
        void queryClient.invalidateQueries({ queryKey: ['shift', venue.id, register.id] })
      }
    },
    [forgetStaff, queryClient, venue.id, register.id],
  )

  // A session kept from before a reload is checked once against the server.
  // When it has ended, the tablet forgets it and asks for the PIN again.
  useQuery({
    queryKey: ['staff-session', venue.id, staff.staffMemberId],
    queryFn: async () => {
      try {
        return await getCurrentStaffSession(venue.id, staff.token)
      } catch (error) {
        react(error)
        throw error
      }
    },
    retry: false,
    staleTime: 5 * 60_000,
  })

  const logOut = () => {
    // Told to the server, but not waited for: the tablet is free for the next person at once.
    void endStaffSession(venue.id, staff.token).catch(() => undefined)
    forgetStaff()
  }
  const refreshShift = () => queryClient.invalidateQueries({ queryKey: shiftKey })
  const startNewTicket = () => {
    setTicket(newTicket())
    setTicketNotice(null)
  }
  const toTill = () => {
    setView({ name: 'sale' })
    void refreshFloor()
  }
  const toReceipts = () => setView({ name: 'receipts' })
  const toTables = () => setView({ name: 'tables' })

  let body
  if (shift.isPending) {
    body = (
      <div className="p-4">
        <Skeleton className="h-40 w-full" />
      </div>
    )
  } else if (shift.isError) {
    body = (
      <div className="mx-auto w-full max-w-md space-y-3 p-4">
        <Problem message={describeProblem(shift.error)} />
        <Button variant="outline" size="touch" onClick={() => void shift.refetch()}>
          {text.retry}
        </Button>
      </div>
    )
  } else if (view.name === 'closed') {
    body = <ShiftClosed shift={view.shift} onStartNext={toTill} onLogOut={logOut} />
  } else if (shift.data === null) {
    return (
      <OpenShift
        venue={venue}
        register={register}
        staff={staff}
        onOpened={() => {
          toTill()
          void refreshShift()
        }}
        onFailure={react}
        onLogOut={logOut}
      />
    )
  } else if (view.name === 'receipt') {
    body =
      view.from === 'tables' ? (
        <Receipt receipt={view.receipt} onNext={toTables} nextLabel={text.receipt.backToTables} />
      ) : (
        <Receipt receipt={view.receipt} onNext={toTill} />
      )
  } else if (view.name === 'tables') {
    body = (
      <Tables
        venue={venue}
        onOpen={(table) => setView({ name: 'table', table })}
        onBack={toTill}
      />
    )
  } else if (view.name === 'table') {
    body = (
      <TableTab
        venue={venue}
        register={register}
        staff={staff}
        table={view.table}
        onBack={toTables}
        onFailure={react}
        onReceipt={(receipt) => {
          // A table's receipt is a sale of this shift like any other.
          void refreshShift()
          setView({ name: 'receipt', receipt, from: 'tables' })
        }}
      />
    )
  } else if (view.name === 'receipts') {
    body = (
      <Receipts venue={venue} register={register} shiftId={shift.data.id} onOpen={(receiptId) => setView({ name: 'receipt-detail', receiptId })} onBack={toTill} />
    )
  } else if (view.name === 'receipt-detail') {
    body = <ReceiptDetail venue={venue} receiptId={view.receiptId} onCancel={(receipt) => setView({ name: 'cancel', receipt })} onBack={toReceipts} />
  } else if (view.name === 'cancel') {
    const original = view.receipt
    body = (
      <CancelReceipt
        venue={venue}
        staff={staff}
        receipt={original}
        onKeep={() => setView({ name: 'receipt-detail', receiptId: original.id })}
        onFailure={react}
        onCancelled={(cancellation) => {
          // The shift's figures have changed. (The receipts are read again whenever they are opened.)
          void refreshShift()
          setView({ name: 'cancelled', cancellation, original })
        }}
      />
    )
  } else if (view.name === 'cancelled') {
    body = (
      <ReceiptCancelled
        venue={venue}
        cancellation={view.cancellation}
        original={view.original}
        openPieces={pieceCount(ticket)}
        onRingUpAgain={(again, leftOut) => {
          setTicket(again)
          setTicketNotice(leftOut.length > 0 ? text.sale.leftOut(leftOut.join(', ')) : null)
          toTill()
        }}
        onBackToList={toReceipts}
        onBackToTill={toTill}
      />
    )
  } else if (view.name === 'cash') {
    body = <CashMovements venue={venue} register={register} staff={staff} shift={shift.data} onChanged={() => void refreshShift()} onBack={toTill} onFailure={react} />
  } else if (view.name === 'close') {
    body = (
      <CloseShift
        venue={venue}
        staff={staff}
        shift={shift.data}
        openTables={openTableCount(floor.data)}
        onCancel={toTill}
        onFailure={react}
        onClosed={(closed) => {
          // Show what was closed first; the register then has no open shift.
          setView({ name: 'closed', shift: closed })
          void refreshShift()
        }}
      />
    )
  } else {
    body = (
      <Sale
        venue={venue}
        register={register}
        staff={staff}
        ticket={ticket}
        notice={ticketNotice}
        onTicketChange={setTicket}
        onClear={startNewTicket}
        onReceipt={(receipt) => {
          // The ticket is finished: the next sale gets a new id.
          startNewTicket()
          setView({ name: 'receipt', receipt, from: 'sale' })
        }}
        onFailure={react}
      />
    )
  }

  const selling = view.name === 'sale' && shift.data !== null && shift.data !== undefined
  return (
    <div className="flex h-full flex-col bg-background">
      <header className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold text-foreground">{venue.name}</p>
          <p className="truncate text-sm text-muted-foreground" data-slot="who">
            {register.name} · {staff.name}
          </p>
        </div>
        {selling ? (
          <>
            {floor.data ? (
              <Button variant="outline" size="touch" onClick={toTables} data-slot="tables-button">
                <Armchair aria-hidden />
                {text.menu.tables}
                {openTableCount(floor.data) > 0 ? (
                  <span className="rounded-full bg-primary px-2 text-sm font-semibold text-primary-foreground tabular-nums" data-slot="open-tables">
                    {openTableCount(floor.data)}
                  </span>
                ) : null}
              </Button>
            ) : null}
            <Button variant="outline" size="touch" onClick={toReceipts}>
              <ReceiptText aria-hidden />
              {text.menu.receipts}
            </Button>
            <Button variant="outline" size="touch" onClick={() => setView({ name: 'cash' })}>
              <ArrowLeftRight aria-hidden />
              {text.menu.cash}
            </Button>
            <Button
              variant="outline"
              size="touch"
              onClick={() => {
                // The figures on the closing screen are the ones of this moment.
                void Promise.all([refreshShift(), refreshFloor()]).then(() => setView({ name: 'close' }))
              }}
            >
              {text.menu.closeShift}
            </Button>
          </>
        ) : null}
        <Button variant="ghost" size="touch" onClick={logOut}>
          <LogOut aria-hidden />
          {text.menu.logOut}
        </Button>
      </header>
      {body}
    </div>
  )
}
