# BirrSync server (NestJS + TypeORM)

The BirrSync server written in NestJS. It does the same job as [`server-go`](../server-go):

- the same HTTP API and JSON responses;
- the same admin CLI;
- the same PostgreSQL schema.

You can run either server against one database and switch between them without migrating data. A database
created by `server-go` (or by the original BirrSync) is upgraded in place on first start.

## Run it

With Docker (server + PostgreSQL):

```bash
docker compose up -d --build
curl http://localhost:8080/healthz

alias birrsync='docker compose exec gateway-server node dist/cli.js'
birrsync project create shop --name "My Shop"
birrsync gateway create --project shop --id shop-phone        # ID + secret for the phone app
birrsync key create --project shop --name "shop backend"      # bsk_... key for your backend, shown once
```

Without Docker (Node.js 22+):

```bash
cp .env.example .env        # set DATABASE_URL
npm ci
npm run build
npm start                   # or: npm run start:dev (watch mode)
npm run cli -- key list
```

All settings are listed, with comments, in [.env.example](.env.example). They are validated at start-up, and a
bad value stops the server with a clear message. A `.env` file is only read when it exists. In production, set
real environment variables instead.

## API

| Method | Path | Auth | |
|---|---|---|---|
| POST | `/v1/payments/verify` | API key, `payments:verify` | Find and claim a payment (idempotent with `reference`) |
| GET | `/v1/transactions` | API key, `transactions:read` | The project's payments, newest first (`?limit=&status=`) |
| GET | `/v1/gateways` | API key, `gateways:read` | The project's phones and their last heartbeat |
| GET | `/v1/me` | any API key | Which project and key you are using |
| POST | `/v1/gateway/ingest` | phone signature | Called by the BirrSync app for each payment SMS |
| POST | `/v1/gateway/heartbeat` | phone signature | Called by the BirrSync app every few minutes |
| GET | `/healthz` | none | Health check, including the database |

Send keys as `Authorization: Bearer bsk_...` (or `X-API-Key`). Every error looks like
`{"error": "invalid_api_key", "message": "..."}`, so your code can branch on `error`. The root
[README](../README.md#3-confirm-a-payment-from-your-backend) has request and response examples.

## Database and migrations

- The schema lives in TypeORM migrations under [src/database/migrations](src/database/migrations).
- `synchronize` is always off.
- Migrations run at start-up unless `MIGRATE_ON_START=false`. To run them as a separate deploy step instead:

```bash
npm run build && npm run migration:run      # migration:revert undoes the last one
```

The migrations are idempotent. On a database created by `server-go`, they recognise the existing tables and leave
the data alone. Their history is kept in `birrsync_migrations`.

## Tests

```bash
npm test                    # unit tests
npm run typecheck

# End-to-end: HTTP + CLI + a real PostgreSQL. Use a throwaway database: the suite drops its tables.
docker run -d --rm --name birrsync-test-db -e POSTGRES_PASSWORD=pw -p 55439:5432 postgres:16-alpine
TEST_DATABASE_URL='postgres://postgres:pw@localhost:55439/postgres?sslmode=disable' npm run test:e2e
docker stop birrsync-test-db
```

## Layout

```
src/
  config/      environment schema (zod) and the ENV provider
  database/    entities, migrations, data source
  common/      error format and exception filter
  auth/        API keys: hashing, scopes, guard, rate limit
  projects/    projects
  gateways/    phones: signature guard, heartbeat, listing
  payments/    ingest, verify, transactions
  webhooks/    signed webhooks with retries, Telegram alerts
  health/      / and /healthz
  cli/         admin commands (node dist/cli.js)
```

## Security notes

- **API keys.** Only the SHA-256 of each key is stored, and lookups take constant time. Each key has scopes, an
  optional expiry and its own rate limit. Keys can be revoked, or rotated with a grace period.
- **Project isolation.** A key can only see and claim payments that reached its own project's phones.
- **Phone requests.** Every request from a phone is signed with HMAC-SHA256 over `"<ms timestamp>.<exact body>"`,
  and stale timestamps are refused.
- **Webhooks.** Webhooks carry `X-BirrSync-Timestamp` and `X-BirrSync-Signature`. Treat them only as a nudge and
  confirm the payment with `/v1/payments/verify`.
- **Phone-number matching.** Verifying by the last 4 phone digits is off unless `ALLOW_PHONE_MATCH=true`.
- **Old example secret.** The example secret that older versions shipped is refused, and phones still using it
  are disabled.
- **No HTTP admin API.** Admin is done through the CLI only. Whoever can run the CLI next to the database is the
  admin.
