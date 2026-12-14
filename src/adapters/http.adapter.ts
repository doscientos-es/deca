import type { z } from 'zod'

import {
  DeCAApiError,
  DeCAAuthError,
  DeCAConfigurationError,
  DeCAError,
  DeCATimeoutError,
} from '../errors/deca.errors'
import {
  decaDocumentSchema,
  documentIdSchema,
  paginatedDeCAListSchema,
} from '../schemas/deca.schema'
import type {
  CreateDeCAInput,
  DeCALocale,
  ListDeCAFilter,
  RectifyDeCAInput,
} from '../types/deca.types'
import type { DeCAAdapter } from './adapter.interface'

export interface HttpOptions {
  customFetch?: typeof fetch
  timeoutMs?: number
}

export function httpsUrl(value: string | undefined, provider: string, label: string): URL {
  const url = value ? tryUrl(value) : undefined
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new DeCAConfigurationError(
      provider,
      `${label} debe ser una URL HTTPS sin credenciales, parámetros ni fragmento`,
    )
  }
  return url
}

function tryUrl(value: string): URL | undefined {
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

export class HttpTransport {
  readonly #fetch: typeof fetch
  readonly #timeoutMs: number

  constructor(
    readonly provider: string,
    options: HttpOptions,
  ) {
    this.#fetch = options.customFetch ?? globalThis.fetch
    this.#timeoutMs = options.timeoutMs ?? 15_000
    if (
      !Number.isInteger(this.#timeoutMs) ||
      this.#timeoutMs < 1 ||
      this.#timeoutMs > 2_147_483_647
    ) {
      throw new DeCAConfigurationError(
        provider,
        'timeoutMs debe ser un entero positivo compatible con setTimeout',
      )
    }
  }

  async request<T>(
    url: URL,
    init: RequestInit,
    read: (response: Response) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeoutError = new DeCATimeoutError(this.provider, this.#timeoutMs)
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(timeoutError)
        controller.abort()
      }, this.#timeoutMs)
    })
    try {
      return await Promise.race([deadline, this.#read(url, init, read, controller.signal)])
    } catch (error) {
      if (error instanceof DeCAError) throw error
      throw new DeCAApiError(this.provider, 'No se pudo completar la petición al proveedor')
    } finally {
      clearTimeout(timer)
    }
  }

  async #read<T>(
    url: URL,
    init: RequestInit,
    read: (response: Response) => Promise<T>,
    signal: AbortSignal,
  ) {
    const response = await this.#fetch(url, {
      ...init,
      signal,
      redirect: 'manual',
      cache: 'no-store',
    })
    if (response.ok) return read(response)
    if (response.status === 401 || response.status === 403) {
      void response.body?.cancel().catch(() => undefined)
      throw new DeCAAuthError(this.provider, response.status)
    }
    throw new DeCAApiError(
      this.provider,
      `El proveedor respondió con HTTP ${response.status}`,
      response.status,
      new TextDecoder().decode(await this.body(response, 64 * 1024)),
    )
  }

  async json(response: Response, maxBytes = 8 * 1024 * 1024): Promise<unknown> {
    return JSON.parse(new TextDecoder().decode(await this.body(response, maxBytes))) as unknown
  }

  async body(response: Response, maxBytes: number): Promise<ArrayBuffer> {
    if (!response.body) return new ArrayBuffer(0)
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      for (;;) {
        const result = await reader.read()
        if (result.done) break
        length += result.value.byteLength
        if (length > maxBytes) {
          void reader.cancel().catch(() => undefined)
          throw new DeCAApiError(
            this.provider,
            'La respuesta excede el tamaño máximo permitido',
            response.status,
          )
        }
        chunks.push(result.value)
      }
    } finally {
      reader.releaseLock()
    }
    const output = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
      output.set(chunk, offset)
      offset += chunk.byteLength
    }
    return output.buffer
  }
}

export interface DocumentHttpContract {
  createPath: string
  rectifyPath: (encodedId: string) => string
  getPath: (encodedId: string) => string
  listPath: (filter?: ListDeCAFilter) => string
  pdfPath: (encodedId: string, locale: DeCALocale) => string
  encodeCreate: (input: Omit<CreateDeCAInput, 'idempotencyKey'>) => unknown
  encodeRectification: (input: Omit<RectifyDeCAInput, 'idempotencyKey'>) => unknown
  decodeDocument: (response: unknown) => unknown
  decodeList: (response: unknown) => unknown
}

export interface HttpAuth {
  headers(): Promise<Headers>
  onUnauthorized?(sent: Headers): void
}

const reservedHeaders = new Set([
  'accept',
  'content-type',
  'content-length',
  'idempotency-key',
  'host',
  'cookie',
  'connection',
  'transfer-encoding',
])

export function headerAuth(name: string, value: string, provider: string): HttpAuth {
  try {
    if (!value.trim() || /[\r\n\0]/.test(value) || reservedHeaders.has(name.toLowerCase()))
      throw new Error()
    const header = new Headers({ [name]: value })
    return { headers: async () => new Headers(header) }
  } catch {
    throw new DeCAConfigurationError(provider, 'Credencial o cabecera de autenticación no válida')
  }
}

export const query = (
  path: string,
  params: Record<string, string | number | undefined> = {},
): string => {
  const search = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) search.set(name, String(value))
  }
  const suffix = search.toString()
  return suffix ? `${path}?${suffix}` : path
}

export class HttpDeCAAdapter implements DeCAAdapter {
  readonly #base: URL
  readonly #transport: HttpTransport
  readonly #contract: DocumentHttpContract
  readonly #auth: HttpAuth

  constructor(base: URL, transport: HttpTransport, contract: DocumentHttpContract, auth: HttpAuth) {
    this.#base = new URL(base.href.endsWith('/') ? base.href : `${base.href}/`)
    this.#transport = transport
    this.#contract = { ...contract }
    this.#auth = auth
  }

  get providerName() {
    return this.#transport.provider
  }

  async createDocument({ idempotencyKey, ...data }: CreateDeCAInput) {
    return this.#json(
      this.#contract.createPath,
      decaDocumentSchema,
      this.#contract.decodeDocument,
      { idempotencyKey, body: this.#contract.encodeCreate(data) },
    )
  }

  async rectifyDocument(id: string, { idempotencyKey, ...data }: RectifyDeCAInput) {
    const previousId = documentIdSchema.parse(id)
    const document = await this.#json(
      this.#contract.rectifyPath(encodeURIComponent(previousId)),
      decaDocumentSchema,
      this.#contract.decodeDocument,
      { idempotencyKey, body: this.#contract.encodeRectification(data) },
    )
    if (document.documentId === previousId || document.rectifiesDocumentId !== previousId) {
      throw new DeCAApiError(
        this.providerName,
        'La rectificación debe ser una nueva versión vinculada al documento anterior',
      )
    }
    return document
  }

  async getDocument(id: string) {
    return this.#json(
      this.#contract.getPath(this.#encodedId(id)),
      decaDocumentSchema,
      this.#contract.decodeDocument,
    )
  }

  async listDocuments(filter?: ListDeCAFilter) {
    return this.#json(
      this.#contract.listPath(filter),
      paginatedDeCAListSchema,
      this.#contract.decodeList,
    )
  }

  async downloadPdf(id: string, locale: DeCALocale = 'es') {
    return this.#request(
      this.#contract.pdfPath(this.#encodedId(id), locale),
      'application/pdf',
      async (response) => {
        const pdf = await this.#transport.body(response, 32 * 1024 * 1024)
        if (new TextDecoder().decode(pdf.slice(0, 5)) !== '%PDF-') {
          throw new DeCAApiError(
            this.providerName,
            'El proveedor no devolvió un PDF',
            response.status,
          )
        }
        return pdf
      },
    )
  }

  #encodedId(id: string): string {
    return encodeURIComponent(documentIdSchema.parse(id))
  }

  #json<T>(
    path: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    decode: (data: unknown) => unknown,
    post?: Post,
  ) {
    return this.#request(
      path,
      'application/json',
      async (response) => {
        try {
          return schema.parse(decode(await this.#transport.json(response)))
        } catch (error) {
          if (error instanceof DeCAError) throw error
          throw new DeCAApiError(
            this.providerName,
            'La respuesta no cumple el contrato DeCA',
            response.status,
          )
        }
      },
      post,
    )
  }

  async #request<T>(
    path: string,
    accept: string,
    read: (response: Response) => Promise<T>,
    post?: Post,
  ): Promise<T> {
    const url = new URL(path.replace(/^\//, ''), this.#base)
    if (
      url.origin !== this.#base.origin ||
      !url.pathname.startsWith(this.#base.pathname) ||
      url.hash ||
      url.username ||
      url.password
    ) {
      throw new DeCAConfigurationError(
        this.providerName,
        'La ruta debe permanecer dentro de la URL base del proveedor',
      )
    }
    const send = async (headers: Headers) => {
      headers.set('Accept', accept)
      if (!post) return this.#transport.request(url, { headers }, read)
      headers.set('Content-Type', 'application/json')
      headers.set('Idempotency-Key', post.idempotencyKey)
      return this.#transport.request(
        url,
        { method: 'POST', headers, body: JSON.stringify(post.body) },
        read,
      )
    }
    const headers = await this.#auth.headers()
    try {
      return await send(headers)
    } catch (error) {
      if (
        !(error instanceof DeCAAuthError) ||
        error.statusCode !== 401 ||
        !this.#auth.onUnauthorized
      )
        throw error
      this.#auth.onUnauthorized(headers)
      return send(await this.#auth.headers())
    }
  }
}

interface Post {
  idempotencyKey: string
  body: unknown
}
