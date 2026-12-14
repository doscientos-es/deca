import type { ZodError } from 'zod'

export type DeCAErrorCode = 'VALIDATION_ERROR' | 'AUTH_ERROR' | 'API_ERROR' | 'TIMEOUT' | 'CONFIGURATION_ERROR'

export class DeCAError extends Error {
  declare readonly details?: unknown

  constructor(
    message: string,
    readonly code: DeCAErrorCode,
    readonly provider: string,
    readonly statusCode?: number,
    details?: unknown,
  ) {
    super(message)
    this.name = new.target.name
    // Provider bodies may contain personal data; don't include them in ordinary JSON logging.
    if (details !== undefined) Object.defineProperty(this, 'details', { value: details })
  }
}

export class DeCAValidationError extends DeCAError {
  readonly issues: ReadonlyArray<{ path: string; message: string }>

  constructor(provider: string, error: ZodError) {
    const issues = error.issues.map(({ path, message }) => ({ path: path.join('.') || '(raíz)', message }))
    super(issues.map(({ path, message }) => `${path}: ${message}`).join('; '), 'VALIDATION_ERROR', provider, undefined, issues)
    this.issues = issues
  }
}

export class DeCAAuthError extends DeCAError {
  constructor(provider: string, statusCode?: number, message = 'El proveedor rechazó la autenticación') {
    super(message, 'AUTH_ERROR', provider, statusCode)
  }
}

export class DeCAApiError extends DeCAError {
  constructor(provider: string, message: string, statusCode?: number, details?: unknown) {
    super(message, 'API_ERROR', provider, statusCode, details)
  }
}

export class DeCATimeoutError extends DeCAError {
  constructor(provider: string, readonly timeoutMs: number) {
    super(`La petición al proveedor superó ${timeoutMs} ms`, 'TIMEOUT', provider)
  }
}

export class DeCAConfigurationError extends DeCAError {
  constructor(provider: string, message: string) {
    super(message, 'CONFIGURATION_ERROR', provider)
  }
}