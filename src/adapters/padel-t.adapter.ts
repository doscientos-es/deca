import { Buffer } from 'node:buffer'

import { z } from 'zod'

import { DeCAAuthError, DeCAConfigurationError, DeCATimeoutError } from '../errors/deca.errors'
import type { CreateDeCAInput, RectifyDeCAInput } from '../types/deca.types'
import {
  headerAuth,
  HttpDeCAAdapter,
  HttpTransport,
  httpsUrl,
  type DocumentHttpContract,
  type HttpAuth,
  type HttpOptions,
} from './http.adapter'

type Environment = 'pre' | 'pro'
type OAuth2 = {
  type: 'oauth2'
  tokenUrl: string
  clientId: string
  clientSecret: string
  scope?: string
  clientAuthentication?: 'client_secret_basic' | 'client_secret_post'
}

export type PadelTAuth =
  | { type: 'bearer'; token: string }
  | { type: 'apiKey'; key: string; headerName?: string }
  | OAuth2

// This binding is supplied from the pilot's official OpenAPI, never from assumed endpoints.
export interface PadelTContract extends Omit<
  DocumentHttpContract,
  'encodeCreate' | 'encodeRectification' | 'decodeDocument' | 'decodeList'
> {
  mapCreate: (input: Omit<CreateDeCAInput, 'idempotencyKey'>) => unknown
  mapRectification: (input: Omit<RectifyDeCAInput, 'idempotencyKey'>) => unknown
  mapDocument: (response: unknown) => unknown
  /** Map the envelope and its items to the canonical pagination and document shape. */
  mapList: (response: unknown) => unknown
}

export interface PadelTConfig extends HttpOptions {
  environment: Environment
  baseUrl?: string
  environments?: Partial<Record<Environment, string>>
  auth: PadelTAuth
  contract: PadelTContract
}

function mapToPadelTPayload(
  contract: PadelTContract,
): Pick<DocumentHttpContract, 'encodeCreate' | 'encodeRectification'> {
  return { encodeCreate: contract.mapCreate, encodeRectification: contract.mapRectification }
}

function mapFromPadelTResponse(
  contract: PadelTContract,
): Pick<DocumentHttpContract, 'decodeDocument' | 'decodeList'> {
  return { decodeDocument: contract.mapDocument, decodeList: contract.mapList }
}

const provider = 'padel-t'

export class PadelTAdapter extends HttpDeCAAdapter {
  constructor(config: PadelTConfig) {
    const transport = new HttpTransport(provider, config)
    const base = httpsUrl(
      config.baseUrl ?? config.environments?.[config.environment],
      provider,
      'Endpoint oficial PADEL-T',
    )
    if (
      !config.contract ||
      !config.contract.createPath ||
      [
        config.contract.getPath,
        config.contract.listPath,
        config.contract.pdfPath,
        config.contract.rectifyPath,
        config.contract.mapCreate,
        config.contract.mapRectification,
        config.contract.mapDocument,
        config.contract.mapList,
      ].some((mapping) => typeof mapping !== 'function')
    ) {
      throw new DeCAConfigurationError(
        provider,
        'Se requiere el contrato PADEL-T del entorno seleccionado',
      )
    }
    super(
      base,
      transport,
      {
        ...config.contract,
        ...mapToPadelTPayload(config.contract),
        ...mapFromPadelTResponse(config.contract),
      },
      authentication(config.auth, transport),
    )
  }
}

function authentication(auth: PadelTAuth, transport: HttpTransport): HttpAuth {
  switch (auth.type) {
    case 'bearer':
      return headerAuth('Authorization', auth.token.trim() ? `Bearer ${auth.token}` : '', provider)
    case 'apiKey':
      return headerAuth(auth.headerName ?? 'X-API-Key', auth.key, provider)
    case 'oauth2':
      return oauth2({ ...auth }, transport)
  }
}

const tokenSchema = z.object({
  access_token: z.string().regex(/^[A-Za-z0-9._~+/=-]+$/),
  token_type: z
    .string()
    .toLowerCase()
    .refine((value) => value === 'bearer'),
  expires_in: z.number().finite().nonnegative().optional(),
})

function oauth2(config: OAuth2, transport: HttpTransport): HttpAuth {
  const url = httpsUrl(config.tokenUrl, provider, 'tokenUrl')
  if (!config.clientId.trim() || !config.clientSecret.trim()) {
    throw new DeCAConfigurationError(provider, 'OAuth2 requiere clientId y clientSecret')
  }
  let cached: { token: string; expiresAt: number } | undefined
  let pending: Promise<string> | undefined
  const formComponent = (value: string) => new URLSearchParams({ v: value }).toString().slice(2)

  async function refresh(): Promise<string> {
    const body = new URLSearchParams({ grant_type: 'client_credentials' })
    const headers = new Headers({ Accept: 'application/json' })
    if (config.scope) body.set('scope', config.scope)
    if (config.clientAuthentication === 'client_secret_post') {
      body.set('client_id', config.clientId)
      body.set('client_secret', config.clientSecret)
    } else {
      const pair = `${formComponent(config.clientId)}:${formComponent(config.clientSecret)}`
      headers.set('Authorization', `Basic ${Buffer.from(pair).toString('base64')}`)
    }
    try {
      const result = await transport.request(
        url,
        { method: 'POST', headers, body },
        async (response) => tokenSchema.parse(await transport.json(response, 64 * 1024)),
      )
      const lifetimeMs = (result.expires_in ?? 0) * 1000
      cached = {
        token: result.access_token,
        expiresAt: Date.now() + lifetimeMs - Math.min(30_000, lifetimeMs / 10),
      }
      return result.access_token
    } catch (error) {
      if (error instanceof DeCATimeoutError) throw error
      const status = error instanceof DeCAAuthError ? error.statusCode : undefined
      throw new DeCAAuthError(provider, status, 'No se pudo obtener un token OAuth2 válido')
    }
  }

  return {
    async headers() {
      const token =
        cached && cached.expiresAt > Date.now()
          ? cached.token
          : await (pending ??= refresh().finally(() => {
              pending = undefined
            }))
      return new Headers({ Authorization: `Bearer ${token}` })
    },
    onUnauthorized(sent) {
      if (cached && sent.get('Authorization') === `Bearer ${cached.token}`) cached = undefined
    },
  }
}
