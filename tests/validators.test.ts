import { describe, expect, it } from 'vitest'

import {
  createDeCASchema,
  isIsoDate,
  isSpanishPlate,
  isSpanishTaxId,
  paginatedDeCAListSchema,
  spanishPostalCodeSchema,
} from '../src'
import { shipment } from './fixtures'

describe('Spanish domain validators', () => {
  it.each([
    '12345678Z',
    ' 12345678z ',
    '00000000T',
    'X2482300W',
    'Y0000000Z',
    'Z0000000M',
    'B12345674',
    'B31415920',
    'P2807900B',
    'Q2826000H',
  ])('accepts checksum for %s', (id) => {
    expect(isSpanishTaxId(id)).toBe(true)
  })

  it.each([
    '12345678A',
    'X2482300H',
    'Y0000000T',
    'B1234567D',
    'H3141592J',
    'P28079002',
    'Q28260008',
    'I12345674',
  ])('rejects invalid identifier %s', (id) => {
    expect(isSpanishTaxId(id)).toBe(false)
  })

  it.each(['0000 BBB', '9999 zzz', 'R-1234-BCD', 'B-1234-AB', 'GC 5432 Z', 'M-9601'])(
    'accepts plate %s',
    (plate) => {
      expect(isSpanishPlate(plate)).toBe(true)
    },
  )

  it.each(['1234 ABC', '1234 NÑQ', 'R 1234 QRS', 'XX-1234-B', '123 BBB', 'R-12345-BCD'])(
    'rejects plate %s',
    (plate) => {
      expect(isSpanishPlate(plate)).toBe(false)
    },
  )

  it('checks postal limits including leading zeroes', () => {
    for (const code of ['01000', '08907', '52999'])
      expect(spanishPostalCodeSchema.safeParse(code).success).toBe(true)
    for (const code of ['00000', '00999', '9000', '53000'])
      expect(spanishPostalCodeSchema.safeParse(code).success).toBe(false)
  })

  it('rejects rollover dates and accepts actual leap years', () => {
    expect(isIsoDate('2000-02-29')).toBe(true)
    for (const date of [
      '1900-02-29',
      '2026-04-31',
      '2026-01-00',
      '2026-4-03',
      '0000-01-01',
      '2026-12-15\n',
    ]) {
      expect(isIsoDate(date)).toBe(false)
    }
  })

  it('normalizes legal fields while applying defaults', () => {
    expect(createDeCASchema.parse(shipment())).toMatchObject({
      locale: 'es',
      origin: { country: 'ES' },
      vehicle: { plateNumber: '1234BCD', trailerPlate: 'R4567BCD' },
    })
  })

  it('rejects malformed payloads and unknown fields; permits non-Spanish postal formats for foreign places', () => {
    const invalid = createDeCASchema.safeParse({
      ...shipment({ goods: { description: 'Cajas', weightKg: Infinity } }),
      secret: true,
    })
    expect(invalid.success).toBe(false)
    if (!invalid.success)
      expect(invalid.error.issues.map((issue) => issue.path)).toEqual([['goods', 'weightKg'], []])
    const origin = { ...shipment().origin, postalCode: 'A1B 2C3' }
    expect(createDeCASchema.safeParse(shipment({ origin })).success).toBe(false)
    expect(
      createDeCASchema.safeParse(shipment({ origin: { ...origin, country: 'ca' } })).success,
    ).toBe(true)
    expect(
      createDeCASchema.safeParse(shipment({ vehicle: { plateNumber: 'R1234BCD' } })).success,
    ).toBe(false)
    expect(
      createDeCASchema.safeParse(
        shipment({ vehicle: { plateNumber: '1234BCD', trailerPlate: '4321BCD' } }),
      ).success,
    ).toBe(false)
    expect(createDeCASchema.safeParse(shipment({ idempotencyKey: 'one\ntwo' })).success).toBe(false)
  })

  it('rejects oversized pages without validating their items', () => {
    const result = paginatedDeCAListSchema.safeParse({
      items: Array<unknown>(101).fill(null),
      page: 1,
      pageSize: 100,
      total: 101,
    })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues).toMatchObject([{ path: ['items'] }])
  })
})
