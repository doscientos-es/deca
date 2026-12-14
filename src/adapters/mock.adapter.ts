import { randomBytes } from 'node:crypto'
import { DeCAApiError } from '../errors/deca.errors'
import { createDeCASchema, rectifyDeCASchema } from '../schemas/deca.schema'
import type { CreateDeCAInput, DeCADocument, DeCALocale, ListDeCAFilter, RectifyDeCAInput } from '../types/deca.types'
import type { DeCAAdapter } from './adapter.interface'
import { mockPdf, mockQrBase64 } from './mock-artifacts'

export class MockDeCAAdapter implements DeCAAdapter {
  readonly providerName = 'mock'
  readonly #documents = new Map<string, DeCADocument>()
  readonly #requests = new Map<string, { fingerprint: string; document: DeCADocument }>()

  async createDocument(input: CreateDeCAInput) {
    const { idempotencyKey, ...data } = createDeCASchema.parse(input)
    return this.#once(idempotencyKey, JSON.stringify(['create', data]), () => this.#issue(data))
  }

  async rectifyDocument(id: string, input: RectifyDeCAInput) {
    const { idempotencyKey, reason, ...data } = rectifyDeCASchema.parse(input)
    return this.#once(idempotencyKey, JSON.stringify(['rectify', id, reason, data]), () => {
      const previous = this.#find(id)
      if (previous.status === 'RECTIFIED') throw new DeCAApiError(this.providerName, 'Rectifica la versión vigente', 409)
      const next = this.#issue({ ...data, rectifiesDocumentId: id, rectificationReason: reason })
      this.#documents.set(id, { ...previous, status: 'RECTIFIED', rectifiedByDocumentId: next.documentId })
      return next
    })
  }

  async getDocument(id: string) {
    return structuredClone(this.#find(id))
  }

  async listDocuments(filter: ListDeCAFilter = {}) {
    const { page = 1, pageSize = 25, reference, status, transportDateFrom, transportDateTo } = filter
    const results = Array.from(this.#documents.values()).reverse().filter((document) =>
      (reference === undefined || document.reference === reference) &&
      (status === undefined || document.status === status) &&
      (transportDateFrom === undefined || document.transportDate >= transportDateFrom) &&
      (transportDateTo === undefined || document.transportDate <= transportDateTo))
    return { items: structuredClone(results.slice((page - 1) * pageSize, page * pageSize)), page, pageSize, total: results.length }
  }

  async downloadPdf(id: string, locale?: DeCALocale) {
    const document = this.#find(id)
    return mockPdf(document, locale ?? document.locale)
  }

  #once(key: string, fingerprint: string, issue: () => DeCADocument): DeCADocument {
    const previous = this.#requests.get(key)
    if (previous) {
      if (fingerprint !== previous.fingerprint) throw new DeCAApiError(this.providerName, 'Clave idempotente ya usada con otra operación', 409)
      return structuredClone(previous.document)
    }
    const document = issue()
    this.#requests.set(key, { fingerprint, document })
    return structuredClone(document)
  }

  #issue(data: Omit<DeCADocument, 'documentId' | 'status' | 'issuedAt' | 'verificationUrl' | 'qrCodeBase64'>): DeCADocument {
    const documentId = randomBytes(16).toString('base64url')
    const verificationUrl = `https://deca.invalid/d/${documentId}`
    const document: DeCADocument = {
      ...data, documentId, verificationUrl, status: 'PUBLISHED', issuedAt: new Date().toISOString(),
      qrCodeBase64: mockQrBase64(verificationUrl),
    }
    this.#documents.set(documentId, document)
    return document
  }

  #find(id: string): DeCADocument {
    const document = this.#documents.get(id)
    if (!document) throw new DeCAApiError(this.providerName, 'Documento no encontrado', 404)
    return document
  }
}