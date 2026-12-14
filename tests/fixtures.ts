import {
  createDeCASchema,
  type CreateDeCAInput,
  type DeCADocument,
  type PadelTContract,
} from '../src'

export function requestBody(init: RequestInit | undefined): string {
  if (typeof init?.body === 'string') return init.body
  if (init?.body instanceof URLSearchParams) return init.body.toString()
  throw new Error('Expected JSON or form data from the adapter')
}

export function shipment(overrides: Partial<CreateDeCAInput> = {}): CreateDeCAInput {
  return {
    reference: 'TMS-010',
    idempotencyKey: 'emit-010',
    shipper: {
      name: 'Cargador de pruebas',
      taxId: 'B12345674',
      address: 'Calle de Prueba 1, Barcelona',
    },
    carrier: { name: 'Transportista de pruebas', taxId: '12345678Z' },
    origin: {
      address: 'Calle 1',
      municipality: 'Barcelona',
      postalCode: '08001',
      province: 'Barcelona',
    },
    destination: {
      address: 'Calle 2',
      municipality: 'Cáceres',
      postalCode: '10001',
      province: 'Cáceres',
    },
    goods: { description: 'Cartón', weightKg: 350, packages: 12 },
    transportDate: '2026-12-15',
    vehicle: { plateNumber: '1234 bcd', trailerPlate: 'R 4567 BCD' },
    ...overrides,
  }
}

export function wireDocument(overrides: Partial<DeCADocument> = {}): DeCADocument {
  const { idempotencyKey: _key, ...data } = createDeCASchema.parse(shipment())
  return {
    ...data,
    documentId: 'doc/7',
    status: 'PUBLISHED',
    issuedAt: '2026-12-14T09:00:00Z',
    verificationUrl: 'https://verify.example/doc/7',
    qrCodeBase64: 'dGVzdA==',
    ...overrides,
  }
}

// Fictional wire format; not PADEL-T endpoint names or schema.
export const testPadelContract: PadelTContract = {
  createPath: 'fixture/issue',
  rectifyPath: (id) => `fixture/version/${id}`,
  getPath: (id) => `fixture/status/${id}`,
  listPath: () => 'fixture/search',
  pdfPath: (id, locale) => `fixture/pdf/${id}?language=${locale}`,
  mapCreate: ({ reference, locale }) => ({ externalId: reference, language: locale }),
  mapRectification: ({ reason }) => ({ reason }),
  mapDocument: (response) => (response as { result?: unknown }).result,
  mapList: (response) => (response as { result?: unknown }).result,
}
