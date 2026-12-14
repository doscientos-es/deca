import { describe, expect, it, vi } from 'vitest'

import { createDeCAClientForTenant, DeCAClient } from '../src'
import { requestBody, shipment, testPadelContract, wireDocument } from './fixtures'

describe('multi-tenant routing', () => {
  it('uses the configured account and keeps headers and provider data separate', async () => {
    const padelFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ result: wireDocument({ documentId: 'cat' }) }))
    const restFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(wireDocument({ documentId: 'ext' })))
    const catalonia = createDeCAClientForTenant({
      provider: 'padel-t',
      domicile: 'catalonia',
      config: {
        environment: 'pre',
        environments: { pre: 'https://pre.example/api', pro: 'https://pro.example/api' },
        auth: { type: 'apiKey', key: 'cat-key', headerName: 'Ocp-Apim-Subscription-Key' },
        contract: testPadelContract,
        customFetch: padelFetch,
      },
    })
    const extremadura = createDeCAClientForTenant({
      provider: 'rest',
      config: {
        baseUrl: 'https://ext.example',
        token: 'ext-key',
        customFetch: restFetch,
      },
    })
    const [cat, ext] = await Promise.all([
      catalonia.createDocument(shipment()),
      extremadura.createDocument(shipment()),
    ])
    expect([cat.documentId, ext.documentId]).toEqual(['cat', 'ext'])
    expect(padelFetch.mock.calls[0]?.[0]).toEqual(new URL('https://pre.example/api/fixture/issue'))
    expect(
      new Headers(padelFetch.mock.calls[0]?.[1]?.headers).get('Ocp-Apim-Subscription-Key'),
    ).toBe('cat-key')
    expect(new Headers(restFetch.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer ext-key',
    )
    expect(JSON.parse(requestBody(padelFetch.mock.calls[0]?.[1]))).toEqual({
      externalId: shipment().reference,
      language: 'es',
    })
  })

  it('keeps mock state separate even with identical references and keys', async () => {
    const a = createDeCAClientForTenant({ provider: 'mock' })
    const b = createDeCAClientForTenant({ provider: 'mock' })
    const [first, second] = await Promise.all([
      a.createDocument(shipment()),
      b.createDocument(shipment()),
    ])
    expect(first.documentId).not.toBe(second.documentId)
    await expect(a.getDocument(second.documentId)).rejects.toMatchObject({ statusCode: 404 })
    expect((await b.listDocuments()).total).toBe(1)
  })

  it('requires a real environment URL and does not send credentials outside that URL', async () => {
    const auth = { type: 'bearer', token: 'cat-key' } as const
    expect(() =>
      DeCAClient.forPadelT({ environment: 'pro', auth, contract: testPadelContract }),
    ).toThrow('Endpoint oficial')
    const customFetch = vi.fn<typeof fetch>()
    const client = DeCAClient.forPadelT({
      environment: 'pro',
      baseUrl: 'https://api.example/v1',
      auth,
      customFetch,
      contract: { ...testPadelContract, getPath: () => 'https://other.example/' },
    })
    await expect(client.getDocument('7')).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' })
    expect(customFetch).not.toHaveBeenCalled()
  })
})

describe('PADEL-T OAuth2 client credentials', () => {
  it('coalesces token acquisition, renews on expiry and never shares tokens between instances', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    try {
      const tokenRequests: string[] = []
      const resourceRequests: Array<string | null> = []
      const customFetch = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        const headers = new Headers(init?.headers)
        if (new Request(url).url.endsWith('/token')) {
          expect(requestBody(init)).toBe('grant_type=client_credentials&scope=deca')
          tokenRequests.push(headers.get('Authorization') ?? '')
          return Response.json({
            access_token: `token-${tokenRequests.length}`,
            token_type: 'Bearer',
            expires_in: 10,
          })
        }
        resourceRequests.push(headers.get('Authorization'))
        return Response.json({ result: wireDocument() })
      })
      const make = (clientId: string) =>
        DeCAClient.forPadelT({
          environment: 'pre',
          baseUrl: 'https://padel.example/api',
          contract: testPadelContract,
          customFetch,
          auth: {
            type: 'oauth2',
            tokenUrl: 'https://padel.example/token',
            clientId,
            clientSecret: 'fixture',
            scope: 'deca',
          },
        })
      const a = make('client-A')
      const b = make('client-B')
      await Promise.all([a.getDocument('1'), a.getDocument('2')])
      await b.getDocument('1')
      now.mockReturnValue(110_000)
      await a.getDocument('1')
      expect(tokenRequests).toHaveLength(3)
      expect(tokenRequests[0]).not.toBe(tokenRequests[1])
      expect(resourceRequests).toEqual([
        'Bearer token-1',
        'Bearer token-1',
        'Bearer token-2',
        'Bearer token-3',
      ])
    } finally {
      now.mockRestore()
    }
  })

  it('retries one 401 with a fresh token and the same idempotency key', async () => {
    const customFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ access_token: 'old', token_type: 'Bearer', expires_in: 60 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({ access_token: 'new', token_type: 'Bearer', expires_in: 60 }),
      )
      .mockResolvedValueOnce(Response.json({ result: wireDocument() }))
    const client = DeCAClient.forPadelT({
      environment: 'pre',
      baseUrl: 'https://padel.example/api',
      contract: testPadelContract,
      customFetch,
      auth: {
        type: 'oauth2',
        tokenUrl: 'https://padel.example/token',
        clientId: 'client',
        clientSecret: 'fixture',
        clientAuthentication: 'client_secret_post',
      },
    })
    await client.createDocument(shipment())
    const writes = customFetch.mock.calls.filter(([url]) => new Request(url).url.endsWith('/issue'))
    expect(writes.map(([, init]) => new Headers(init?.headers).get('Authorization'))).toEqual([
      'Bearer old',
      'Bearer new',
    ])
    expect(writes.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))).toEqual([
      'emit-010',
      'emit-010',
    ])
    expect(requestBody(customFetch.mock.calls[0]?.[1])).toContain(
      'client_id=client&client_secret=fixture',
    )
  })

  it('exposes a typed token error without returning the OAuth server body', async () => {
    const customFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('sensitive-response', { status: 400 }))
    const client = DeCAClient.forPadelT({
      environment: 'pre',
      baseUrl: 'https://padel.example/api',
      contract: testPadelContract,
      customFetch,
      auth: {
        type: 'oauth2',
        tokenUrl: 'https://padel.example/token',
        clientId: 'client',
        clientSecret: 'fixture',
      },
    })
    const error: unknown = await client.getDocument('1').catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: 'AUTH_ERROR', provider: 'padel-t' })
    expect(error).not.toHaveProperty('details')
    expect(customFetch).toHaveBeenCalledTimes(1)
  })
})
