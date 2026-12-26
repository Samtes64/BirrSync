import { createHmac } from 'node:crypto';

/**
 * X-BirrSync-Signature for a delivery: hex HMAC-SHA256 of "<unix seconds>.<body>" with the webhook's secret.
 * Receivers recompute it, compare in constant time and refuse timestamps older than 5 minutes.
 */
export function signWebhook(secret: string, timestampS: number, body: string | Buffer): string {
  return createHmac('sha256', secret).update(`${timestampS}.`).update(body).digest('hex');
}
