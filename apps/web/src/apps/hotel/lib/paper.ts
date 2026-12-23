import { format } from 'date-fns'

import type { PaymentMethod } from '@/data/repositories'

/**
 * The words and figures of a printed page: a guest's invoice, the receipt
 * that takes one back, and a bill shown before it is paid.
 *
 * **A Croatian document that a foreign guest can read** (decided with the
 * user; ADR 0022, "Printing a receipt"): every word in Croatian with the
 * English beside it, dates and amounts written the Croatian way. The rest
 * of this app is in English; the page is not a screen of it but a paper
 * that leaves the hotel.
 */
export type Words = readonly [croatian: string, english: string]

export const PAPER = {
  invoice: ['Račun', 'Invoice'],
  cancellation: ['Storno računa', 'Cancellation of invoice'],
  preview: ['Pregled računa', 'Bill preview'],
  number: ['Broj', 'No.'],
  issued: ['Datum i vrijeme', 'Date and time'],
  shown: ['Stanje na dan', 'As of'],
  operator: ['Oznaka operatera', 'Operator'],
  payment: ['Način plaćanja', 'Payment method'],
  premises: ['Poslovni prostor', 'Premises'],
  buyer: ['Kupac', 'Buyer'],
  guest: ['Gost', 'Guest'],
  room: ['Soba', 'Room'],
  stay: ['Boravak', 'Stay'],
  reservation: ['Rezervacija', 'Reservation'],
  date: ['Datum', 'Date'],
  description: ['Opis', 'Description'],
  quantity: ['Kol.', 'Qty'],
  price: ['Cijena s porezom', 'Price incl. tax'],
  amount: ['Iznos', 'Amount'],
  notTaxed: ['Ne ulazi u osnovicu PDV-a', 'Not subject to VAT'],
  total: ['Ukupno', 'Total'],
  taxes: ['Obračun poreza', 'Tax'],
  rate: ['Stopa', 'Rate'],
  base: ['Osnovica', 'Base'],
  vat: ['PDV', 'VAT'],
  consumptionTax: ['Porez na potrošnju', 'Consumption tax'],
  touristTax: ['Turistička pristojba', 'Tourist tax'],
  cancels: ['Stornira se račun broj', 'Cancels invoice no.'],
  reason: ['Razlog', 'Reason'],
  notConfirmed: ['Račun još nije potvrđen u Poreznoj upravi', 'Not yet confirmed by the tax authority'],
  simulated: ['Simulirano: nije izdala Porezna uprava', 'Simulated: not issued by the tax authority'],
  notFiscalized: ['OVO NIJE FISKALIZIRANI RAČUN', 'This is not a fiscalized invoice'],
} as const satisfies Record<string, Words>

/** The payment method in the words of the Fiscalization Act (čl. 7 st. 1 t. 3). */
export const PAPER_PAYMENT: Record<PaymentMethod, Words> = {
  cash: ['Novčanice', 'Cash'],
  card: ['Kartica', 'Card'],
}

/** "Račun / Invoice". */
export const both = ([croatian, english]: Words): string => `${croatian} / ${english}`

/** "23.12.2026. 14:05", by the clock of the computer that prints. */
export const paperDateTime = (moment: Date): string => format(moment, 'dd.MM.yyyy. HH:mm')
/** "23.12.2026." */
export const paperDate = (day: Date): string => format(day, 'dd.MM.yyyy.')

const figures = new Intl.NumberFormat('hr-HR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
/** "316,47": two decimals after a comma. The currency stands once, beside the total and in the headings. */
export const paperAmount = (amount: number): string => figures.format(amount)
const counts = new Intl.NumberFormat('hr-HR', { maximumFractionDigits: 0 })
/** "5", and "−5" on a receipt that takes one back, with the minus sign the amounts have. */
export const paperQuantity = (quantity: number): string => counts.format(quantity)
/** "13 %", "2,5 %". */
export const paperRate = (percent: number): string => `${String(percent).replace('.', ',')} %`
