import { z } from 'zod'

import {
  isoDateSchema,
  spanishPostalCodeSchema,
  spanishTaxIdSchema,
  spanishTractorPlateSchema,
  spanishTrailerPlateSchema,
} from './common.schema'

const text = z.string().trim().min(1)
const maxPageSize = 100
const referenceSchema = text.max(200)
export const idempotencyKeySchema = z
  .string()
  .regex(/^[\x21-\x7E]{1,255}$/, 'Clave idempotente: 1–255 caracteres ASCII visibles')
export const documentIdSchema = text
  .max(255)
  .refine((id) => id !== '.' && id !== '..', 'Identificador inválido')
export const decaLocaleSchema = z.enum(['ca', 'es', 'gl', 'eu', 'en'])
export const decaStatusSchema = z.enum(['PUBLISHED', 'RECTIFIED'])

const partySchema = z.object({ taxId: spanishTaxIdSchema, name: text }).strict()
const placeSchema = z
  .object({
    address: text,
    municipality: text,
    postalCode: text,
    province: text,
    country: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/)
      .default('ES'),
  })
  .strict()
  .superRefine(({ postalCode, country }, ctx) => {
    if (country === 'ES' && !spanishPostalCodeSchema.safeParse(postalCode).success) {
      ctx.addIssue({
        code: 'custom',
        path: ['postalCode'],
        message: 'Código postal español fuera del intervalo 01000–52999',
      })
    }
  })

const transportSchema = z
  .object({
    reference: referenceSchema,
    locale: decaLocaleSchema.default('es'),
    shipper: partySchema.extend({ address: text }),
    carrier: partySchema,
    origin: placeSchema,
    destination: placeSchema,
    goods: z
      .object({
        description: text,
        weightKg: z.number().finite().positive(),
        packages: z.number().int().positive().safe().optional(),
      })
      .strict(),
    transportDate: isoDateSchema,
    vehicle: z
      .object({
        plateNumber: spanishTractorPlateSchema,
        trailerPlate: spanishTrailerPlateSchema.optional(),
      })
      .strict(),
    specialCirculationPermit: text.optional(),
    observations: text.optional(),
  })
  .strict()

export const createDeCASchema = transportSchema.extend({ idempotencyKey: idempotencyKeySchema })
export const rectifyDeCASchema = createDeCASchema.extend({ reason: text })

export const listDeCAFilterSchema = z
  .object({
    reference: referenceSchema.optional(),
    status: decaStatusSchema.optional(),
    transportDateFrom: isoDateSchema.optional(),
    transportDateTo: isoDateSchema.optional(),
    page: z.number().int().min(1).max(1_000_000).optional(),
    pageSize: z.number().int().min(1).max(maxPageSize).optional(),
  })
  .strict()
  .superRefine(({ transportDateFrom, transportDateTo }, ctx) => {
    if (transportDateFrom && transportDateTo && transportDateFrom > transportDateTo) {
      ctx.addIssue({
        code: 'custom',
        path: ['transportDateTo'],
        message: 'Debe ser igual o posterior a la fecha inicial',
      })
    }
  })

export const decaDocumentSchema = transportSchema.extend({
  documentId: documentIdSchema,
  status: decaStatusSchema,
  issuedAt: z.string().datetime({ offset: true }),
  verificationUrl: z
    .string()
    .url()
    .refine((value) => value.startsWith('https://'), 'Se requiere una URL HTTPS'),
  qrCodeBase64: z
    .string()
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
    .min(1),
  rectifiesDocumentId: documentIdSchema.optional(),
  rectifiedByDocumentId: documentIdSchema.optional(),
  rectificationReason: text.optional(),
})

export const paginatedDeCAListSchema = z
  .object({
    // Reject oversized collections before the schema visits individual elements.
    items: z
      .custom<unknown[]>(
        (value) => Array.isArray(value) && value.length <= maxPageSize,
        'Se admiten hasta 100 documentos por página',
      )
      .pipe(z.array(decaDocumentSchema)),
    page: z.number().int().positive().safe(),
    pageSize: z.number().int().min(1).max(maxPageSize),
    total: z.number().int().nonnegative().safe(),
  })
  .strict()
