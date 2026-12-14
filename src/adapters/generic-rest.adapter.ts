import {
  headerAuth,
  HttpDeCAAdapter,
  HttpTransport,
  httpsUrl,
  query,
  type DocumentHttpContract,
  type HttpOptions,
} from './http.adapter'

export interface GenericRestDeCAConfig extends HttpOptions {
  baseUrl: string
  token: string
  providerName?: string
}

const contract: DocumentHttpContract = {
  createPath: 'documents',
  rectifyPath: (id) => `documents/${id}/rectify`,
  getPath: (id) => `documents/${id}`,
  listPath: (filter) => query('documents', filter),
  pdfPath: (id, locale) => query(`documents/${id}/pdf`, { locale }),
  encodeCreate: (input) => input,
  encodeRectification: (input) => input,
  decodeDocument: (data) => data,
  decodeList: (data) => data,
}

/** Canonical REST convention. A vendor with another wire format needs its own adapter. */
export class GenericRestDeCAAdapter extends HttpDeCAAdapter {
  constructor(config: GenericRestDeCAConfig) {
    const provider = config.providerName ?? 'generic-rest'
    super(
      httpsUrl(config.baseUrl, provider, 'baseUrl'),
      new HttpTransport(provider, config),
      contract,
      headerAuth('Authorization', config.token.trim() ? `Bearer ${config.token}` : '', provider),
    )
  }
}
