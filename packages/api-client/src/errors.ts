import type { ApiErrorBody } from '@las/types';

/** Error codes the client produces itself (the server's codes come through unchanged). */
export type ClientErrorCode = 'network_error' | 'timeout' | 'not_paired' | 'bad_response';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly requestId: string | null;

  constructor(status: number, code: string, message: string, details?: unknown, requestId?: string | null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId ?? null;
  }

  /** The server could not be reached at all (not an HTTP error). */
  get isNetwork(): boolean {
    return this.code === 'network_error' || this.code === 'timeout';
  }

  get isAuth(): boolean {
    return this.status === 401;
  }

  /** Field errors for 422 invalid_parameters responses. */
  get fieldErrors(): Record<string, string> {
    if (this.code === 'invalid_parameters' && this.details && typeof this.details === 'object') {
      return this.details as Record<string, string>;
    }
    return {};
  }

  static async fromResponse(res: Response): Promise<ApiError> {
    const rid = res.headers.get('x-request-id');
    try {
      const body = (await res.json()) as Partial<ApiErrorBody> & { detail?: unknown };
      if (body.error) {
        return new ApiError(res.status, body.error.code, body.error.message, body.error.details, body.request_id ?? rid);
      }
      return new ApiError(res.status, `http_${res.status}`, res.statusText || 'request failed', body.detail, rid);
    } catch {
      return new ApiError(res.status, `http_${res.status}`, res.statusText || 'request failed', undefined, rid);
    }
  }
}
