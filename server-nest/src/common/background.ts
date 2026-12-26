import { waitUntil } from '@vercel/functions';

/** True when running as a Vercel function: no long-lived process, no timers between requests. */
export const SERVERLESS = Boolean(process.env.VERCEL);

/** Work that outlives the request (webhooks). On Vercel the function is kept alive until it ends (up to maxDuration). */
export function inBackground(job: Promise<unknown>): void {
  if (SERVERLESS) waitUntil(job);
}
