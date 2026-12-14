import type { z } from 'zod'

import type { DeCAAdapter } from './adapters/adapter.interface'
import { GenericRestDeCAAdapter, type GenericRestDeCAConfig } from './adapters/generic-rest.adapter'
import { MockDeCAAdapter } from './adapters/mock.adapter'
import { PadelTAdapter, type PadelTConfig } from './adapters/padel-t.adapter'
import { DeCAConfigurationError, DeCAValidationError } from './errors/deca.errors'
import {
  createDeCASchema,
  decaLocaleSchema,
  documentIdSchema,
  listDeCAFilterSchema,
  rectifyDeCASchema,
} from './schemas/deca.schema'
import type {
  CreateDeCAInput,
  DeCALocale,
  ListDeCAFilter,
  RectifyDeCAInput,
} from './types/deca.types'

export class DeCAClient implements DeCAAdapter {
  readonly #adapter: DeCAAdapter

  constructor(adapter: DeCAAdapter) {
    this.#adapter = adapter
  }

  get providerName() {
    return this.#adapter.providerName
  }

  static forPadelT(config: PadelTConfig) {
    return new DeCAClient(new PadelTAdapter(config))
  }
  static forRestProvider(config: GenericRestDeCAConfig) {
    return new DeCAClient(new GenericRestDeCAAdapter(config))
  }
  static forMock() {
    return new DeCAClient(new MockDeCAAdapter())
  }

  async createDocument(input: CreateDeCAInput) {
    return this.#adapter.createDocument(this.#parse(createDeCASchema, input))
  }

  async rectifyDocument(documentId: string, input: RectifyDeCAInput) {
    return this.#adapter.rectifyDocument(
      this.#parse(documentIdSchema, documentId),
      this.#parse(rectifyDeCASchema, input),
    )
  }

  async getDocument(documentId: string) {
    return this.#adapter.getDocument(this.#parse(documentIdSchema, documentId))
  }

  async listDocuments(filter?: ListDeCAFilter) {
    return this.#adapter.listDocuments(this.#parse(listDeCAFilterSchema.optional(), filter))
  }

  async downloadPdf(documentId: string, locale?: DeCALocale) {
    return this.#adapter.downloadPdf(
      this.#parse(documentIdSchema, documentId),
      this.#parse(decaLocaleSchema.optional(), locale),
    )
  }

  #parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown): T {
    const result = schema.safeParse(value)
    if (!result.success) throw new DeCAValidationError(this.providerName, result.error)
    return result.data
  }
}

export type DeCATenantConfig =
  | { provider: 'padel-t'; domicile: 'catalonia'; config: PadelTConfig }
  | { provider: 'rest'; config: GenericRestDeCAConfig }
  | { provider: 'mock' }

/** Use the configured account and legal domicile, not the origin/destination of the shipment. */
export function createDeCAClientForTenant(tenant: DeCATenantConfig): DeCAClient {
  switch (tenant.provider) {
    case 'padel-t':
      if (tenant.domicile !== 'catalonia')
        throw new DeCAConfigurationError(
          'padel-t',
          'Se requiere domicilio fiscal o social en Cataluña',
        )
      return DeCAClient.forPadelT(tenant.config)
    case 'rest':
      return DeCAClient.forRestProvider(tenant.config)
    case 'mock':
      return DeCAClient.forMock()
    default:
      throw new DeCAConfigurationError('deca', 'Proveedor del tenant no reconocido')
  }
}
