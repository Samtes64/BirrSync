import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';

/** ALLOW_PHONE_MATCH=true: verify by the last 4 digits of the sender's phone (newest recent payment wins). */
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable Postgres database');
Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: url, ALLOW_PHONE_MATCH: 'true', VERIFY_RATE_PER_MIN: '0', CORS_ORIGINS: '' });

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

it('claims the newest recent payment from that phone', async () => {
  await ingest({ transaction_id: 'OLD1', amount: 100, phone_suffix: '5678' });
  await ds.query("UPDATE transactions SET created_at = NOW() - interval '2 hours' WHERE transaction_id = 'OLD1'");
  await ingest({ transaction_id: 'NEW1', amount: 100, phone_suffix: '5678' });
  await ingest({ transaction_id: 'NEW2', amount: 100, phone_suffix: '5678' });

  const a = await verify({ sender_phone: '+251 911 22 5678', expected_amount: 100 }).expect(200);
  const b = await verify({ sender_phone: '0911225678', expected_amount: 100 }).expect(200);
  expect([a.body.transaction_id, b.body.transaction_id].sort()).toEqual(['NEW1', 'NEW2']);
  // OLD1 is outside the default 30-minute window, but inside a wider one.
  await verify({ sender_phone: '0911225678', expected_amount: 100 }).expect(404);
  expect((await verify({ sender_phone: '0911225678', expected_amount: 100, max_age_minutes: 180 }).expect(200)).body.transaction_id).toBe('OLD1');
});

it('needs at least 4 digits', async () => {
  expect((await verify({ sender_phone: '12', expected_amount: 1 }).expect(400)).body.error).toBe('invalid_request');
});
