import { z } from 'zod'

/**
 * Numbers typed into the short forms of the screens. A field holds
 * what was typed, as text; these check it and turn it into a number on submit.
 */

/** A whole number between two bounds: a party size, portions produced, guests in a room. */
export const wholeNumber = (min: number, max: number, message: string) =>
  z
    .string()
    .trim()
    .refine((value) => /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max, message)

/** A number with decimals, written with a point or a comma: a temperature, a weight, an amount. */
export const decimalNumber = (message: string) =>
  z
    .string()
    .trim()
    .refine((value) => value !== '' && Number.isFinite(Number(value.replace(',', '.'))), message)

export const toNumber = (value: string) => Number(value.trim().replace(',', '.'))
