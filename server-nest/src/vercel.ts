import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
// Kept external by the bundler (loaded by name at run time); importing it here makes Vercel ship it with the function.
import 'pg';
import { createApp } from './app.factory.js';

/** Vercel entry: the same app as main.ts, started once per function instance and handed each request. */
let ready: Promise<(req: IncomingMessage, res: ServerResponse) => void> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  ready ??= createApp().then(async (app) => {
    await app.init();
    return app.getHttpAdapter().getInstance() as (req: IncomingMessage, res: ServerResponse) => void;
  });
  ready.catch(() => {
    ready = undefined; // a failed start (e.g. database down) is retried on the next request
  });
  (await ready)(req, res);
}
