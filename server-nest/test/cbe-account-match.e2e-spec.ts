import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';

/** CBE transfers matched by the last 4 digits of the payer's account, the exact amount and a start time. */
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable Postgres database');
// Phone matching stays off: the CBE account match must not depend on it.
Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: url, ALLOW_PHONE_MATCH: 'false', VERIFY_RATE_PER_MIN: '0', CORS_ORIGINS: '' });

let app: INestApplication;
let cliCtx: INestApplicationContext;
let http: ReturnType<typeof request>;
let ds: DataSource;
let gw: { gateway_id: string; gateway_secret: string };
let key: string;

beforeAll(async () => {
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
  const cli = cliCtx.get(CliService);
  const run = async (...a: string[]) => {
    let out = '';
    expect(await cli.run(a, (s) => (out += s), () => {})).toBe(0);
    return out;
  };
  await run('project', 'create', 'shop');
  gw = JSON.parse(await run('gateway', 'create', '--project', 'shop', '--id', 'p1', '--json'));
  key = (JSON.parse(await run('key', 'create', '--project', 'shop', '--name', 'be', '--json')) as { key: string }).key;
});

afterAll(async () => {
  await cliCtx?.close();
  await app?.close();
});

function ingest(body: Record<string, unknown>) {
  const raw = JSON.stringify(body);
  const ts = String(Date.now());
  return http
    .post('/v1/gateway/ingest')
    .set('content-type', 'application/json')
    .set('x-gateway-id', gw.gateway_id)
    .set('x-gateway-timestamp', ts)
    .set('x-gateway-signature', createHmac('sha256', gw.gateway_secret).update(`${ts}.${raw}`).digest('hex'))
    .send(raw)
    .expect(200);
}
const verify = (body: Record<string, unknown>) => http.post('/v1/payments/verify').set('authorization', `Bearer ${key}`).send(body);
const since = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const cbe = (last4: string, amount: number, extra: Record<string, unknown> = {}) =>
  verify({ provider: 'CBE', sender_account_last4: last4, expected_amount: amount, received_after: since(10), ...extra });

it('claims a CBE payment by account digits and exact amount, once', async () => {
  await ingest({ provider: 'CBE', transaction_id: 'v2-cbeA', amount: 69, masked_phone: '1**5923', phone_suffix: '5923', sender_name: 'A B' });
  // Wrong digits, wrong amount (more or less) and another provider never match.
  await cbe('1111', 69).expect(404);
  await cbe('5923', 68).expect(404);
  await cbe('5923', 70).expect(404);
  const r = await cbe('5923', 69, { reference: 'pay-1' }).expect(200);
  expect(r.body).toMatchObject({ verified: true, transaction_id: 'V2-CBEA', provider: 'CBE', amount: 69, masked_phone: '1**5923' });
  // A retry with the same reference gets the same payment; another order cannot take it.
  expect((await cbe('5923', 69, { reference: 'pay-1' }).expect(200)).body).toMatchObject({ transaction_id: 'V2-CBEA', replayed: true });
  await cbe('5923', 69, { reference: 'pay-2' }).expect(404);
});

it('ignores Telebirr payments and payments from before received_after', async () => {
  await ingest({ provider: 'TELEBIRR', transaction_id: 'TBX1', amount: 69, phone_suffix: '4444' });
  await ingest({ provider: 'CBE', transaction_id: 'v2-old', amount: 69, phone_suffix: '4444' });
  await ds.query("UPDATE transactions SET created_at = NOW() - interval '2 hours' WHERE transaction_id = 'V2-OLD'");
  await cbe('4444', 69).expect(404);
  expect((await cbe('4444', 69, { received_after: since(180) }).expect(200)).body.transaction_id).toBe('V2-OLD');
});

it('gives the oldest of two equal payments first', async () => {
  await ingest({ provider: 'CBE', transaction_id: 'v2-first', amount: 100, phone_suffix: '7777' });
  await ds.query("UPDATE transactions SET created_at = NOW() - interval '3 minutes' WHERE transaction_id = 'V2-FIRST'");
  await ingest({ provider: 'CBE', transaction_id: 'v2-second', amount: 100, phone_suffix: '7777' });
  expect((await cbe('7777', 100, { reference: 'o1' }).expect(200)).body.transaction_id).toBe('V2-FIRST');
  expect((await cbe('7777', 100, { reference: 'o2' }).expect(200)).body.transaction_id).toBe('V2-SECOND');
});

it('refuses unclear requests', async () => {
  const bad = async (body: Record<string, unknown>) => expect((await verify(body).expect(400)).body.error).toBe('invalid_request');
  await bad({ provider: 'CBE', sender_account_last4: '592', expected_amount: 1, received_after: since(5) });
  await bad({ provider: 'TELEBIRR', sender_account_last4: '5923', expected_amount: 1, received_after: since(5) });
  await bad({ sender_account_last4: '5923', expected_amount: 1, received_after: since(5) });
  await bad({ provider: 'CBE', sender_account_last4: '5923', expected_amount: 1 });
  await bad({ provider: 'CBE', sender_account_last4: '5923', transaction_id: 'X1234', expected_amount: 1, received_after: since(5) });
});
