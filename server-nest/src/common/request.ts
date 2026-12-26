import type { Request } from 'express';
import type { Principal } from '../auth/principal.js';

/** What the guards attach to a request. */
export interface BirrSyncRequest extends Request {
  rawBody?: Buffer;
  principal?: Principal;
  gatewayId?: string;
}
