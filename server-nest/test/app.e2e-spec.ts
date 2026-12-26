import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { DataSource } from 'typeorm';

/**
 * Full HTTP + CLI + Postgres run. Needs a disposable database:
 *   TEST_DATABASE_URL=postgres://postgres:pw@localhost:55439/birrsync_test?sslmode=disable npm run test:e2e
 * It wipes that database's BirrSync tables first.
 */
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable Postgres database');

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: url,
  MIGRATE_ON_START: 'true',
  VERIFY_RATE_PER_MIN: '60',
  ALLOW_PHONE_MATCH: 'false',
  CORS_ORIGINS: 'https://shop.example',
  TELEGRAM_BOT_TOKEN: '',
  DEFAULT_GATEWAY_ID: '',
  DEFAULT_GATEWAY_SECRET: '',
});

let app: INestApplication;
let cliCtx: INestApplicationContext;
let ds: DataSource;
let http: ReturnType<typeof request>;
let cliRun: (argv: string[], out: (s: string) => void, err: (s: string) => void) => Promise<number>;

async function cli(...argv: string[]) {
  let out = '';
  let err = '';
  const code = await cliRun(argv, (s) => (out += s), (s) => (err += s));
  return { code, out, err };
}
async function cliJson<T>(...argv: string[]): Promise<T> {
  const r = await cli(...argv, '--json');
  expect(r.err).toBe('');
  expect(r.code).toBe(0);
  return JSON.parse(r.out) as T;
}

type Gw = { gateway_id: string; gateway_secret: string };
type Key = { key: string; id: string; project: string; scopes: string[] };

function signedPost(path: string, gw: Gw, body: unknown, opts: { ts?: number; secret?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(opts.ts ?? Date.now());
  const sig = createHmac('sha256', opts.secret ?? gw.gateway_secret).update(`${ts}.${raw}`).digest('hex');
  return http
    .post(path)
    .set('content-type', 'application/json')
    .set('x-gateway-id', gw.gateway_id)
    .set('x-gateway-timestamp', ts)
    .set('x-gateway-signature', sig)
    .send(raw);
}
const ingest = (gw: Gw, body: Record<string, unknown>) => signedPost('/v1/gateway/ingest', gw, body);
const verify = (key: string, body: Record<string, unknown>) => http.post('/v1/payments/verify').set('authorization', `Bearer ${key}`).send(body);

// A local receiver for webhook deliveries.
let hookServer: Server;
let hookUrl: string;
const deliveries: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];

let shopGw: Gw;
let otherGw: Gw;
let shopKey: Key;
let otherKey: Key;
let readKey: Key;
let hookSecret: string;

beforeAll(async () => {
  // Fresh tables every run.
  const wipe = new DataSource({ type: 'postgres', url });
  await wipe.initialize();
  await wipe.query('DROP TABLE IF EXISTS api_keys, webhooks, transactions, gateways, projects, birrsync_migrations CASCADE');
  await wipe.destroy();

  const { createApp } = await import('../src/app.factory.js');
  const { CliModule } = await import('../src/cli/cli.module.js');
  const { CliService } = await import('../src/cli/cli.service.js');
  app = await createApp();
  app.useLogger(false);
  await app.init();
  http = request(app.getHttpServer());
  ds = app.get(DataSource);
  cliCtx = await NestFactory.createApplicationContext(CliModule, { logger: false });
  const svc = cliCtx.get(CliService);
  cliRun = (a, o, e) => svc.run(a, o, e);

  hookServer = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      deliveries.push({ headers: req.headers, body });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => hookServer.listen(0, '127.0.0.1', r));
  hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}/hook`;
});

afterAll(async () => {
  await cliCtx?.close();
  await app?.close();
  await new Promise((r) => hookServer?.close(r));
});

describe('CLI setup', () => {
  it('creates projects, phones, keys and a webhook', async () => {
    expect((await cli('project', 'create', 'shop', '--name', 'Shop')).code).toBe(0);
    expect((await cli('project', 'create', 'other')).code).toBe(0);
    const dup = await cli('project', 'create', 'shop');
    expect(dup.code).toBe(1);
    expect((await cli('project', 'create', 'Bad Id!')).code).toBe(1);

    shopGw = await cliJson<Gw>('gateway', 'create', '--project', 'shop', '--id', 'shop-phone');
    otherGw = await cliJson<Gw>('gateway', 'create', '--project', 'other', '--id', 'other-phone');
    expect(shopGw.gateway_secret).toMatch(/^[0-9a-f]{64}$/);
    expect((await cli('gateway', 'create', '--project', 'missing', '--json')).code).toBe(1);

    shopKey = await cliJson<Key>('key', 'create', '--project', 'shop', '--name', 'shop backend');
    otherKey = await cliJson<Key>('key', 'create', '--project', 'other', '--name', 'other backend');
    readKey = await cliJson<Key>('key', 'create', '--project', 'shop', '--name', 'dashboard', '--scopes', 'transactions:read,gateways:read');
    expect(shopKey.key).toMatch(/^bsk_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
    expect(shopKey.scopes).toEqual(['payments:verify']);
    expect((await cli('key', 'create', '--project', 'shop', '--name', 'x', '--scopes', 'admin')).code).toBe(1);

    expect((await cli('webhook', 'create', '--project', 'shop', '--url', 'http://example.com/hook')).code).toBe(1); // plain http refused off localhost
    const hook = await cliJson<{ id: number; secret: string }>('webhook', 'create', '--project', 'shop', '--url', hookUrl, '--allow-http');
    expect(hook.secret).toMatch(/^whsec_/);
    hookSecret = hook.secret;

    const list = await cli('key', 'list', '--project', 'shop');
    expect(list.out).toContain(shopKey.id);
    expect(list.out).not.toContain(otherKey.id);
    expect(list.out).not.toContain(shopKey.key);
    expect((await cli('webhook', 'list')).out).toContain(hookUrl);
    expect((await cli('nope')).code).toBe(2);
  });

  it('stores only hashes of keys and never selects secrets by default', async () => {
    const [row] = await ds.query<{ key_hash: string }[]>('SELECT key_hash FROM api_keys WHERE id = $1', [shopKey.id]);
    expect(row!.key_hash).not.toContain(shopKey.key.split('_')[2]);
    expect(row!.key_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('health and HTTP basics', () => {
  it('answers /healthz and /', async () => {
    await http.get('/healthz').expect(200);
    const r = await http.get('/').expect(200);
    expect(r.body.version).toBe('2.1.0');
  });

  it('returns {error, message} for unknown routes', async () => {
    const r = await http.get('/v1/nope').expect(404);
    expect(r.body).toEqual({ error: 'not_found', message: expect.any(String) });
  });

  it('allows only configured browser origins', async () => {
    const ok = await http.options('/v1/payments/verify').set('origin', 'https://shop.example').set('access-control-request-method', 'POST');
    expect(ok.headers['access-control-allow-origin']).toBe('https://shop.example');
    const bad = await http.options('/v1/payments/verify').set('origin', 'https://evil.example').set('access-control-request-method', 'POST');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('phone ingest', () => {
  it('records a signed payment once', async () => {
    const body = { provider: 'TELEBIRR', transaction_id: 'dka1b2c3', amount: 150, sender_name: 'Abebe', masked_phone: '2519****5678', phone_suffix: '5678', raw: 'You have received ETB 150.00' };
    const r = await ingest(shopGw, body).expect(200);
    expect(r.body).toEqual({ success: true, transaction_id: 'DKA1B2C3', status: 'recorded' });
    const again = await ingest(shopGw, body).expect(200);
    expect(again.body.status).toBe('already_exists');
  });

  it('refuses unsigned, forged, stale and unknown-phone requests', async () => {
    await http.post('/v1/gateway/ingest').send({ transaction_id: 'X1', amount: 1 }).expect(401);
    const forged = await signedPost('/v1/gateway/ingest', shopGw, { transaction_id: 'X1', amount: 1 }, { secret: 'f'.repeat(64) }).expect(401);
    expect(forged.body.error).toBe('invalid_signature');
    const stale = await signedPost('/v1/gateway/ingest', shopGw, { transaction_id: 'X1', amount: 1 }, { ts: Date.now() - 10 * 60_000 }).expect(401);
    expect(stale.body.error).toBe('request_expired');
    await signedPost('/v1/gateway/ingest', { gateway_id: 'ghost', gateway_secret: 'a'.repeat(64) }, { transaction_id: 'X1', amount: 1 }).expect(401);
  });

  it('validates the body', async () => {
    const r = await ingest(shopGw, { transaction_id: 'X2', amount: -5 }).expect(400);
    expect(r.body.error).toEqual(expect.any(String));
    expect(r.body.message).toEqual(expect.any(String));
  });

  it('takes heartbeats', async () => {
    const r = await signedPost('/v1/gateway/heartbeat', shopGw, { battery_level: 80 }).expect(200);
    expect(r.body).toMatchObject({ success: true, gateway_id: 'shop-phone' });
    const [g] = await ds.query<{ battery_level: number; last_heartbeat: Date | null }[]>("SELECT battery_level, last_heartbeat FROM gateways WHERE id = 'shop-phone'");
    expect(g!.battery_level).toBe(80);
    expect(g!.last_heartbeat).not.toBeNull();
  });

  it('sent a signed payment.received webhook to the project', async () => {
    await vi.waitFor(() => expect(deliveries.length).toBeGreaterThan(0), { timeout: 5000 });
    const d = deliveries[0]!;
    const ts = d.headers['x-birrsync-timestamp'] as string;
    expect(d.headers['x-birrsync-signature']).toBe(createHmac('sha256', hookSecret).update(`${ts}.${d.body}`).digest('hex'));
    expect(JSON.parse(d.body)).toMatchObject({ event: 'payment.received', project: 'shop', transaction_id: 'DKA1B2C3', amount: 150 });
  });
});

describe('API keys', () => {
  it('refuses missing, malformed and unknown keys', async () => {
    const missing = await http.post('/v1/payments/verify').send({ transaction_id: 'DKA1B2C3', expected_amount: 1 }).expect(401);
    expect(missing.body.error).toBe('missing_api_key');
    expect(missing.headers['www-authenticate']).toContain('Bearer');
    expect((await verify('nonsense', { transaction_id: 'A', expected_amount: 1 }).expect(401)).body.error).toBe('invalid_api_key');
    const fake = shopKey.key.slice(0, -4) + 'AAAA';
    expect((await verify(fake, { transaction_id: 'A', expected_amount: 1 }).expect(401)).body.error).toBe('invalid_api_key');
  });

  it('accepts X-API-Key too and reports who the key is', async () => {
    const r = await http.get('/v1/me').set('x-api-key', shopKey.key).expect(200);
    expect(r.body).toEqual({ project: 'shop', key_id: shopKey.id, key_name: 'shop backend', scopes: ['payments:verify'] });
  });

  it('enforces scopes', async () => {
    const r = await verify(readKey.key, { transaction_id: 'DKA1B2C3', expected_amount: 1 }).expect(403);
    expect(r.body.error).toBe('insufficient_scope');
    await http.get('/v1/transactions').set('authorization', `Bearer ${shopKey.key}`).expect(403);
    await http.get('/v1/gateways').set('authorization', `Bearer ${readKey.key}`).expect(200);
  });

  it('refuses expired keys', async () => {
    const k = await cliJson<Key>('key', 'create', '--project', 'shop', '--name', 'short', '--expires', '1h');
    await http.get('/v1/me').set('x-api-key', k.key).expect(200);
    await ds.query("UPDATE api_keys SET expires_at = NOW() - interval '1 second' WHERE id = $1", [k.id]);
    await http.get('/v1/me').set('x-api-key', k.key).expect(401);
  });

  it('revokes and rotates', async () => {
    const a = await cliJson<Key>('key', 'create', '--project', 'shop', '--name', 'to revoke');
    expect((await cli('key', 'revoke', a.key)).code).toBe(0); // the whole key pasted works: only its id is used
    await http.get('/v1/me').set('x-api-key', a.key).expect(401);

    const b = await cliJson<Key>('key', 'create', '--project', 'shop', '--name', 'to rotate', '--scopes', 'payments:verify,transactions:read');
    const graceful = await cliJson<Key>('key', 'rotate', b.id, '--grace', '24h');
    expect(graceful.scopes).toEqual(['payments:verify', 'transactions:read']);
    await http.get('/v1/me').set('x-api-key', b.key).expect(200);
    await http.get('/v1/me').set('x-api-key', graceful.key).expect(200);

    const now = await cliJson<Key>('key', 'rotate', graceful.id, '--grace', '0');
    await http.get('/v1/me').set('x-api-key', graceful.key).expect(401);
    await http.get('/v1/me').set('x-api-key', now.key).expect(200);
    expect((await cli('key', 'revoke', 'ffffffffffff')).code).toBe(1);
  });

  it('rate-limits each key on its own, across controllers', async () => {
    const k = await cliJson<Key>('key', 'create', '--project', 'shop', '--name', 'busy', '--scopes', 'payments:verify,gateways:read');
    for (let i = 0; i < 30; i++) await http.get('/v1/me').set('x-api-key', k.key).expect(200);
    for (let i = 0; i < 30; i++) await http.get('/v1/gateways').set('x-api-key', k.key).expect(200);
    const r = await http.get('/v1/me').set('x-api-key', k.key).expect(429);
    expect(r.body.error).toBe('rate_limited');
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    await http.get('/v1/me').set('x-api-key', shopKey.key).expect(200); // other keys are unaffected
  });
});

describe('verify', () => {
  it("never shows or claims another project's payment", async () => {
    const r = await verify(otherKey.key, { transaction_id: 'DKA1B2C3', expected_amount: 100 }).expect(404);
    expect(r.body).toMatchObject({ error: 'payment_not_found', verified: false });
  });

  it('refuses an amount above what was paid, and the wrong provider', async () => {
    await verify(shopKey.key, { transaction_id: 'DKA1B2C3', expected_amount: 151 }).expect(404);
    await verify(shopKey.key, { transaction_id: 'DKA1B2C3', expected_amount: 100, provider: 'CBE' }).expect(404);
    await verify(shopKey.key, { transaction_id: 'DKA1B2C3', expected_amount: 100, received_after: new Date(Date.now() + 60_000).toISOString() }).expect(404);
  });

  it('claims once (case-insensitive id), then replays the same answer for the same reference', async () => {
    const r = await verify(shopKey.key, { transaction_id: 'dka1b2c3', expected_amount: 150, provider: 'telebirr', reference: 'order-1', received_after: new Date(Date.now() - 60_000).toISOString() }).expect(200);
    expect(r.body).toMatchObject({ verified: true, transaction_id: 'DKA1B2C3', provider: 'TELEBIRR', amount: 150, sender_name: 'Abebe', reference: 'order-1' });
    expect(r.body.replayed).toBeUndefined();

    const again = await verify(shopKey.key, { transaction_id: 'DKA1B2C3', expected_amount: 150, reference: 'order-1' }).expect(200);
    expect(again.body).toMatchObject({ verified: true, replayed: true, claimed_at: r.body.claimed_at });

    await verify(shopKey.key, { transaction_id: 'DKA1B2C3', expected_amount: 150, reference: 'order-2' }).expect(404);
    await verify(shopKey.key, { transaction_id: 'DKA1B2C3', expected_amount: 150 }).expect(404);

    const [t] = await ds.query<{ status: string; claimed_by_app_id: string; claimed_by_key_id: string; claimed_by_user_id: string }[]>(
      "SELECT status, claimed_by_app_id, claimed_by_key_id, claimed_by_user_id FROM transactions WHERE transaction_id = 'DKA1B2C3'",
    );
    expect(t).toEqual({ status: 'CLAIMED', claimed_by_app_id: 'shop', claimed_by_key_id: shopKey.id, claimed_by_user_id: 'order-1' });
    await vi.waitFor(() => expect(deliveries.some((d) => d.body.includes('payment.verified'))).toBe(true), { timeout: 5000 });
  });

  it('lets only one of many parallel verifies claim a payment', async () => {
    await ingest(shopGw, { transaction_id: 'RACE01', amount: 50 }).expect(200);
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => verify(shopKey.key, { transaction_id: 'RACE01', expected_amount: 50, reference: `r${i}` })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 404)).toHaveLength(7);
  });

  it('accepts a pasted CBE receipt link', async () => {
    await ingest(otherGw, { provider: 'CBE', transaction_id: 'FT25001ABCD1', amount: 300 }).expect(200);
    const r = await verify(otherKey.key, { transaction_id: 'https://mbreciept.cbe.com.et/ft25001abcd1?src=sms', expected_amount: 300 }).expect(200);
    expect(r.body.transaction_id).toBe('FT25001ABCD1');
  });

  it('turns phone-only matching off unless enabled', async () => {
    const r = await verify(shopKey.key, { sender_phone: '0911225678', expected_amount: 1 }).expect(400);
    expect(r.body.error).toBe('phone_match_disabled');
  });

  it('validates input', async () => {
    expect((await verify(shopKey.key, { transaction_id: 'A', expected_amount: -1 }).expect(400)).body.error).toEqual(expect.any(String));
    expect((await verify(shopKey.key, { expected_amount: 5 }).expect(400)).body.error).toBe('invalid_request');
    await verify(shopKey.key, { transaction_id: 'A', expected_amount: 5, provider: 'PAYPAL' }).expect(400);
  });
});

describe('listing', () => {
  it("lists only the key's project", async () => {
    const r = await http.get('/v1/transactions?limit=10').set('authorization', `Bearer ${readKey.key}`).expect(200);
    const rows = r.body as { project_id: string; transaction_id: string; status: string }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((t) => t.project_id === 'shop')).toBe(true);
    expect(rows.some((t) => t.transaction_id === 'FT25001ABCD1')).toBe(false);
    const unclaimed = await http.get('/v1/transactions?status=UNCLAIMED').set('authorization', `Bearer ${readKey.key}`).expect(200);
    expect((unclaimed.body as { status: string }[]).every((t) => t.status === 'UNCLAIMED')).toBe(true);
    await http.get('/v1/transactions?limit=0').set('authorization', `Bearer ${readKey.key}`).expect(400);
  });

  it('lists gateways without their secrets', async () => {
    const r = await http.get('/v1/gateways').set('authorization', `Bearer ${readKey.key}`).expect(200);
    expect(JSON.stringify(r.body)).not.toContain(shopGw.gateway_secret);
    expect((r.body as { id: string }[]).map((g) => g.id)).toEqual(['shop-phone']);
  });
});

describe('webhook delete', () => {
  it('removes a webhook', async () => {
    const [{ id }] = (await ds.query("SELECT id FROM webhooks WHERE project_id = 'shop'")) as [{ id: number }];
    expect((await cli('webhook', 'delete', String(id))).code).toBe(0);
    expect((await cli('webhook', 'delete', String(id))).code).toBe(1);
  });
});
