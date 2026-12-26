import { HttpException } from '@nestjs/common';

/**
 * Every error the API sends has one shape: {"error": "<code>", "message": "<text>"} (plus fields some
 * endpoints add, like "verified": false). Codes are stable; messages are for humans.
 */
export class ApiException extends HttpException {
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super({ ...extra, error: code, message }, status);
  }
}
