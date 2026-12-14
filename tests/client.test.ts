import { Buffer } from 'node:buffer'

import { describe, expect, it, vi } from 'vitest'

import { DeCAApiError, DeCAAuthError, DeCAClient, DeCATimeoutError, MockDeCAAdapter } from '../src'
import { requestBody, shipment, wireDocument } from './fixtures'

describe('DeCAClient with mock persistence', () => {
  it('issues idempotently, preserves an immutable history and resolves both directions', async () => {
    const client = DeCAClient.forMock()
    const input = shipment()
    const [first, retry] = await Promise.all([
      client.createDocument(input),
      client.createDocument(input),
    ])
    expect(retry).toEqual(first)
    expect(first.status).toBe('PUBLISHED')
    first.goods.description = 'Caller mutation'
    expect((await client.getDocument(first.documentId)).goods.description).toBe('Cartón')
    await expect(client.createDocument(shipment({ reference: 'another' }))).rejects.toMatchObject({
      statusCode: 409,
    })

    const change = {
      ...input,
      idempotencyKey: 'rectify-010',
      reason: 'Pesaje final',
      goods: { description: 'Cartón', weightKg: 360 },
    }
    const second = await client.rectifyDocument(first.documentId, change)
    expect(await client.rectifyDocument(first.documentId, change)).toEqual(second)
    expect(second).toMatchObject({
      status: 'PUBLISHED',
      rectifiesDocumentId: first.documentId,
      rectificationReason: change.reason,
    })
    expect(second.documentId).not.toBe(first.documentId)
    expect(second.verificationUrl).not.toBe(first.verificationUrl)
    expect(second.qrCodeBase64).not.toBe(first.qrCodeBase64)
    expect(Buffer.from(second.qrCodeBase64, 'base64').toString()).toMatch(/^<svg[^>]*>/)
    expect(await client.getDocument(first.documentId)).toMatchObject({
      status: 'RECTIFIED',
      rectifiedByDocumentId: second.documentId,
      goods: { weightKg: 350 },
    })
    await expect(
      client.rectifyDocument(first.documentId, { ...change, idempotencyKey: 'fork' }),
    ).rejects.toMatchObject({ statusCode: 409 })
    const third = await client.rectifyDocument(second.documentId, {
      ...change,
      idempotencyKey: 'rectify-011',
    })
    expect((await client.getDocument(second.documentId)).rectifiedByDocumentId).toBe(
      third.documentId,
    )
    expect(
      await client.listDocuments({
        status: 'RECTIFIED',
        reference: input.reference,
        page: 2,
        pageSize: 1,
      }),
    ).toMatchObject({
      page: 2,
      total: 2,
      items: [{ documentId: first.documentId }],
    })
    expect((await client.listDocuments({ transportDateTo: '2026-12-14' })).total).toBe(0)
    const pdf = new TextDecoder().decode(await client.downloadPdf(first.documentId, 'en'))
    expect(pdf).toContain('%PDF-1.4\n')
    expect(pdf).toContain('Test document')
    expect(pdf).toContain(first.verificationUrl)
    const xrefOffset = Number(/startxref\n(\d+)/.exec(pdf)?.[1])
    expect(pdf.slice(xrefOffset, xrefOffset + 4)).toBe('xref')
    await expect(client.getDocument('missing')).rejects.toMatchObject({
      provider: 'mock',
      statusCode: 404,
    })
  })

  it('rejects invalid writes, ids and filters before contacting an adapter', async () => {
    const adapter = new MockDeCAAdapter()
    const create = vi.spyOn(adapter, 'createDocument')
    const get = vi.spyOn(adapter, 'getDocument')
    const list = vi.spyOn(adapter, 'listDocuments')
    const client = new DeCAClient(adapter)
    await expect(
      client.createDocument(shipment({ goods: { description: 'Cartón', weightKg: 0 } })),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      issues: [{ path: 'goods.weightKg' }],
    })
    await expect(client.getDocument('..')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(
      client.listDocuments({ transportDateFrom: '2026-12-15', transportDateTo: '2026-12-14' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(create).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
    expect(list).not.toHaveBeenCalled()
  })
})

describe('Canonical REST adapter', () => {
  it('sends normalized JSON, stable idempotency headers, encoded ids and PDF locale', async () => {
    const document = wireDocument()
    const customFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(document))
      .mockResolvedValueOnce(
        Response.json({
          ...document,
          documentId: 'replacement',
          rectifiesDocumentId: document.documentId,
        }),
      )
      .mockResolvedValueOnce(Response.json(document))
      .mockResolvedValueOnce(Response.json({ items: [document], page: 1, pageSize: 25, total: 1 }))
      .mockResolvedValueOnce(new Response('%PDF-1.4\n'))
    const client = DeCAClient.forRestProvider({
      baseUrl: 'https://rest.example/api/v1',
      token: 'sk_test_demo',
      customFetch,
    })
    const created = await client.createDocument(shipment())
    await client.rectifyDocument(created.documentId, {
      ...shipment({ idempotencyKey: 'rectify' }),
      reason: 'Pesaje',
    })
    await client.getDocument(created.documentId)
    await client.listDocuments({ reference: 'A / B', page: 1 })
    await client.downloadPdf(created.documentId, 'eu')
    const calls = customFetch.mock.calls
    expect(calls.map(([url]) => new Request(url).url)).toEqual([
      'https://rest.example/api/v1/documents',
      'https://rest.example/api/v1/documents/doc%2F7/rectify',
      'https://rest.example/api/v1/documents/doc%2F7',
      'https://rest.example/api/v1/documents?reference=A+%2F+B&page=1',
      'https://rest.example/api/v1/documents/doc%2F7/pdf?locale=eu',
    ])
    expect(new Headers(calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer sk_test_demo')
    expect(new Headers(calls[0]?.[1]?.headers).get('Idempotency-Key')).toBe('emit-010')
    expect(new Headers(calls[1]?.[1]?.headers).get('Idempotency-Key')).toBe('rectify')
    const payload: unknown = JSON.parse(requestBody(calls[0]?.[1]))
    expect(payload).toMatchObject({ locale: 'es', destination: { country: 'ES' } })
    expect(payload).not.toHaveProperty('idempotencyKey')
  })

  it('distinguishes HTTP, auth, malformed response and redirect errors', async () => {
    const customFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('private diagnostic', { status: 422 }))
      .mockResolvedValueOnce(new Response('excluded', { status: 403 }))
      .mockResolvedValueOnce(Response.json({ not: 'a document' }))
      .mockResolvedValueOnce(Response.redirect('https://other.example'))
      .mockResolvedValueOnce(new Response('<html>not a PDF</html>'))
    const client = DeCAClient.forRestProvider({
      baseUrl: 'https://rest.example',
      token: 'test',
      customFetch,
    })
    const error: unknown = await client
      .createDocument(shipment())
      .catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(DeCAApiError)
    expect(error).toMatchObject({ statusCode: 422, details: 'private diagnostic' })
    expect(JSON.stringify(error)).not.toContain('private diagnostic')
    await expect(client.getDocument('1')).rejects.toBeInstanceOf(DeCAAuthError)
    await expect(client.getDocument('1')).rejects.toThrow('contrato')
    await expect(client.getDocument('1')).rejects.toMatchObject({ statusCode: 302 })
    expect(customFetch.mock.calls[3]?.[1]?.redirect).toBe('manual')
    await expect(client.downloadPdf('1')).rejects.toThrow('PDF')
  })

  it('aborts a slow response body after the deadline', async () => {
    const customFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(new ReadableStream()))
    const client = DeCAClient.forRestProvider({
      baseUrl: 'https://rest.example',
      token: 'test',
      timeoutMs: 15,
      customFetch,
    })
    await expect(client.getDocument('1')).rejects.toBeInstanceOf(DeCATimeoutError)
    expect(customFetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  it('rejects a provider that returns the original document as its correction', async () => {
    const document = wireDocument()
    const customFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(document))
    const client = DeCAClient.forRestProvider({
      baseUrl: 'https://rest.example',
      token: 'test',
      customFetch,
    })
    await expect(
      client.rectifyDocument(document.documentId, { ...shipment(), reason: 'Pesaje' }),
    ).rejects.toMatchObject({
      code: 'API_ERROR',
      message: expect.stringContaining('nueva versión'),
    })
  })

  it('bounds provider error bodies and cancels reading an oversized stream', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream({
      start: (controller) => controller.enqueue(new Uint8Array(65_537)),
      cancel,
    })
    const customFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(stream, { status: 502 }))
    const client = DeCAClient.forRestProvider({
      baseUrl: 'https://rest.example',
      token: 'test',
      customFetch,
    })
    await expect(client.getDocument('1')).rejects.toMatchObject({
      statusCode: 502,
      message: expect.stringContaining('tamaño'),
    })
    expect(cancel).toHaveBeenCalledOnce()
  })
})
