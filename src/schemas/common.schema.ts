import { z } from 'zod'

const nifLetters = 'TRWAGMYFPDXBNJZSQVHLCKE'
const cifLetters = 'JABCDEFGHI'
const niePrefix = { X: '0', Y: '1', Z: '2' } as const

export function isSpanishTaxId(value: string): boolean {
  const id = value.trim().toUpperCase()
  if (/^\d{8}[A-Z]$/.test(id)) return nifLetters[Number(id.slice(0, 8)) % 23] === id[8]
  if (/^[XYZ]\d{7}[A-Z]$/.test(id)) {
    const number = Number(niePrefix[id[0] as keyof typeof niePrefix] + id.slice(1, 8))
    return nifLetters[number % 23] === id[8]
  }
  if (!/^[ABCDEFGHJNPQRSUVW]\d{7}[\dA-J]$/.test(id)) return false

  let sum = 0
  for (let index = 1; index <= 7; index++) {
    const n = Number(id[index]) * (index % 2 === 1 ? 2 : 1)
    sum += n > 9 ? n - 9 : n
  }
  const control = (10 - (sum % 10)) % 10
  const numeric = id[8] === String(control)
  const alphabetic = id[8] === cifLetters[control]
  if (/^[ABEH]/.test(id)) return numeric
  if (/^[NPQRSW]/.test(id)) return alphabetic
  return numeric || alphabetic
}

const modernPlate = /^\d{4}[BCDFGHJKLMNPRSTVWXYZ]{3}$/
const modernTrailer = /^R\d{4}[BCDFGHJKLMNPRSTVWXYZ]{3}$/
const provincialCode =
  '(?:AL|AB|AV|BA|BI|BU|CA|CC|CE|CO|CR|CS|CU|GC|GE|GI|GR|GU|HU|IB|LE|LL|LO|LU|MA|ML|MU|NA|OR|OU|OV|PA|PM|PO|SA|SE|SG|SO|SS|TE|TF|TO|VA|VI|ZA|[ABCHJLMOSTVZ])'
const provincialPlate = new RegExp(`^${provincialCode}(?:\\d{4}[A-Z]{1,2}|\\d{1,6})$`)
const provincialTrailer = new RegExp(`^${provincialCode}\\d{1,6}R$`)
const normalizePlate = (value: string) => value.trim().toUpperCase().replace(/[ -]/g, '')

export function isSpanishPlate(value: string): boolean {
  const plate = normalizePlate(value)
  return modernPlate.test(plate) || modernTrailer.test(plate) || provincialPlate.test(plate)
}

export function isIsoDate(value: string): boolean {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

export const spanishTaxIdSchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isSpanishTaxId, 'NIF, NIE o CIF con control inválido')

export const spanishPlateSchema = z
  .string()
  .transform(normalizePlate)
  .refine(isSpanishPlate, 'Matrícula española inválida')

export const spanishTractorPlateSchema = z
  .string()
  .transform(normalizePlate)
  .refine(
    (plate) =>
      modernPlate.test(plate) || (provincialPlate.test(plate) && !provincialTrailer.test(plate)),
    'Matrícula de vehículo tractor inválida',
  )

export const spanishTrailerPlateSchema = z
  .string()
  .transform(normalizePlate)
  .refine(
    (plate) => modernTrailer.test(plate) || provincialTrailer.test(plate),
    'Matrícula de remolque inválida',
  )

export const spanishPostalCodeSchema = z
  .string()
  .trim()
  .regex(
    /^(?:0[1-9]|[1-4]\d|5[0-2])\d{3}$/,
    'Código postal español fuera del intervalo 01000–52999',
  )

export const isoDateSchema = z
  .string()
  .refine(isIsoDate, 'Fecha de calendario inválida (YYYY-MM-DD)')
