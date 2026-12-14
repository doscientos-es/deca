import type {
  CreateDeCAInput, DeCADocument, DeCALocale, ListDeCAFilter, PaginatedDeCAList, RectifyDeCAInput,
} from '../types/deca.types'

export interface DeCAAdapter {
  readonly providerName: string
  createDocument(input: CreateDeCAInput): Promise<DeCADocument>
  rectifyDocument(documentId: string, input: RectifyDeCAInput): Promise<DeCADocument>
  getDocument(documentId: string): Promise<DeCADocument>
  listDocuments(filter?: ListDeCAFilter): Promise<PaginatedDeCAList>
  downloadPdf(documentId: string, locale?: DeCALocale): Promise<ArrayBuffer>
}