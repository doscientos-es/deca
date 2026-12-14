import type { z } from 'zod'
import type {
  createDeCASchema, decaDocumentSchema, decaLocaleSchema, decaStatusSchema,
  listDeCAFilterSchema, paginatedDeCAListSchema, rectifyDeCASchema,
} from '../schemas/deca.schema'

export type CreateDeCAInput = z.input<typeof createDeCASchema>
export type RectifyDeCAInput = z.input<typeof rectifyDeCASchema>
export type ListDeCAFilter = z.input<typeof listDeCAFilterSchema>
export type DeCALocale = z.infer<typeof decaLocaleSchema>
export type DeCAStatus = z.infer<typeof decaStatusSchema>
export type DeCADocument = z.infer<typeof decaDocumentSchema>
export type PaginatedDeCAList = z.infer<typeof paginatedDeCAListSchema>