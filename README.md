<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-horizontal-dark.svg">
    <img src="brand/logo-horizontal.svg" alt="BirrSync" width="360">
  </picture>
</p>

# BirrSync: Autonomous Ethiopian Mobile-Money Verification Engine

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Flutter](https://img.shields.io/badge/Flutter-%2302569B.svg?logo=flutter&logoColor=white)](https://flutter.dev)
[![Go](https://img.shields.io/badge/Go-1.22+-00ADD8?logo=go&logoColor=white)](https://golang.org)
[![Docker](https://img.shields.io/badge/Docker-Compliant-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)

**BirrSync** is an autonomous, ultra-fast, self-hosted payment bridge for Ethiopia. It bridges standard personal and business **Telebirr** and **Commercial Bank of Ethiopia (CBE)** accounts with your mobile apps, SaaS, and web applications without expensive merchant deposits, third-party cuts, or bureaucratic delays.

---

## Architecture Flow

```mermaid
flowchart TD
    subgraph MP ["Merchant Phone (Flutter)"]
        SMS["Telebirr SMS (127 / CBE)"] --> TP["telephony / BroadcastReceiver"]
        TP --> BG["Background SMS Handler"]
        FS["Persistent Foreground Service"] --- BG
        BG --> LocalDB[("sqflite Local Queue")]
        CU["Periodic Catch-Up Task"] -.-> LocalDB
        LocalDB --> Sync["HTTP Sync Worker (HMAC-SHA256)"]
    end

    subgraph CS ["Central Cloud Server (Go)"]
        Sync -->|"POST /v1/gateway/ingest"| IngestAPI["Auth & HMAC Middleware"]
        IngestAPI --> DBCloud[("PostgreSQL 16")]
        DBCloud --> VerifyAPI["POST /v1/payments/verify"]
        DBCloud --> WebhookEng["HMAC Webhook Dispatcher"]
        DBCloud --> TelegramBot["Telegram Push Notifier"]
    end

    subgraph CC ["Consumer Clients"]
        App1["Mobile Apps / Clients"] -->|"Verify Payment"| VerifyAPI
        App2["Web Apps / Backend"] -->|"Webhook Events"| WebhookEng
        TelegramBot -->|"Instant Alerts"| Admin["Merchant Telegram Channel"]
    end
```

---

## Key Features

- **Instant SMS Ingestion:** Intercepts Telebirr (127) and CBE Birr transaction messages in background or locked state.
- **Spoof-resistant parsing:** Only messages from the real short codes (127, CBE) count, and only money received: a look-alike SMS from an ordinary number, money sent out or a balance line is never recorded as a payment.
- **Resilient Offline Queue:** SQLite queue inside the Flutter agent holds receipts offline and replays them with backoff once internet connectivity resumes.
- **Project API keys:** Each app gets its own hashed, scoped, revocable keys and can only claim payments that reached its own phones.
- **HMAC-SHA256 Security:** Cryptographically signed agent-to-server traffic with millisecond timestamps and $\pm 120$s replay attack prevention.
- **Atomic Single-Claim Guarantee:** `SELECT ... FOR UPDATE` row locks in PostgreSQL guarantee that a payment receipt can never be double-claimed or exploited.
- **High Concurrency & Ultra-Low Memory:** Go backend uses `< 20MB` RAM and provides sub-millisecond response latency.
- **Instant Telegram Push Alerts:** Get real-time alerts to a private Telegram channel whenever a payment arrives.
- **Periodic Catch-Up Audit:** Scans Android inbox every 15 minutes to guarantee no payment is ever lost, even after device restarts or network drops.

---

## Directory Structure

```
BirrSync/
├── flutter/                      # Flutter Merchant Gateway Mobile App
│   ├── lib/
│   │   ├── background/           # @pragma vm:entry-point SMS handler
│   │   ├── database/             # sqflite Local Queue DB
│   │   ├── parser/               # telebirr_parser.dart (Telebirr & CBE Regex)
│   │   ├── services/             # background_service.dart & sync_service.dart
│   │   ├── workers/              # catchup_worker.dart
│   │   └── ui/                   # Gateway Status & Transaction History UI
│   ├── android/                  # AndroidManifest with foreground service & SMS
│   └── pubspec.yaml
│
├── server-go/                    # Go server (chi + database/sql)
│   ├── internal/
│   │   ├── auth/                 # Projects, API keys (hashed, scoped), webhooks
│   │   ├── cli/                  # Admin commands: project, gateway, key, webhook
│   │   ├── config/               # Environment configuration
│   │   ├── database/             # PostgreSQL connection pool & migrations
│   │   ├── handlers/             # Ingest, Verify, Heartbeat, Health APIs
│   │   ├── middleware/           # Phone signatures, API keys, rate limit, CORS
│   │   ├── models/               # Data structures
│   │   └── services/             # Telegram notifier & webhook dispatcher
│   ├── main.go
│   ├── Dockerfile                # ~15MB multi-stage Alpine build
│   └── docker-compose.yml        # Go server + PostgreSQL
│
├── server-nest/                  # The same server in NestJS + TypeORM (same API, same database)
│   ├── src/                      # auth, gateways, payments, webhooks, cli, database (entities + migrations)
│   ├── test/                     # End-to-end tests against a real PostgreSQL
│   ├── Dockerfile                # Multi-stage, non-root
│   └── docker-compose.yml        # Nest server + PostgreSQL
│
└── docs/
    ├── SETUP_GUIDE.md            # Comprehensive step-by-step setup
    └── OEM_BATTERY_GUIDE.md      # Tecno, Infinix, Samsung & Xiaomi setup
```

---

## Quickstart (5 minutes)

### 1. Start the server

Pick one: `server-go` or `server-nest`. Both expose the same API and the same CLI commands, and they share
the same database schema, so you can switch from one to the other without migrating data.

```bash
cd server-go          # or: cd server-nest
docker compose up -d --build
curl http://localhost:8080/healthz
```

There are no built-in secrets or keys: you create them in the next step.

### 2. Create a project, its phone and an API key

A **project** is one app that takes payments. Its **phones** receive the money; its **API keys** let your
backend confirm payments. A key can only see and claim payments that reached its own project's phones.

```bash
alias birrsync='docker compose exec gateway-server ./birrsync-server'      # server-go
# alias birrsync='docker compose exec gateway-server node dist/cli.js'    # server-nest

birrsync project create shop --name "My Shop"
birrsync gateway create --project shop --id shop-phone      # prints the Gateway ID + secret for the phone app
birrsync key create --project shop --name "shop backend (production)"
```

```
Created key 3f9c1a7e2b4d for project shop (shop backend (production))
Scopes:  payments:verify
Expires: never

  bsk_3f9c1a7e2b4d_Qm9vZ...   <- copy it now: it is shown only once
```

Put the key in your backend's environment (`BIRRSYNC_API_KEY`). Never put it in a mobile app or web page.

### 3. Confirm a payment from your backend

The customer pays your Telebirr/CBE number and types the transaction number from their SMS:

```bash
curl -X POST http://localhost:8080/v1/payments/verify \
  -H "Authorization: Bearer $BIRRSYNC_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"transaction_id": "DJD1R7KTJJ", "expected_amount": 490, "user_id": "order_102"}'
```

`200 {"verified": true, ...}` means the money arrived and is now yours to fulfil: it can never be claimed again.
`404 {"verified": false, "error": "payment_not_found"}` means it has not arrived (yet), was less than
`expected_amount`, or was already claimed.

```js
// Node 18+ (no SDK needed)
const res = await fetch(`${process.env.BIRRSYNC_URL}/v1/payments/verify`, {
  method: 'POST',
  headers: { authorization: `Bearer ${process.env.BIRRSYNC_API_KEY}`, 'content-type': 'application/json' },
  body: JSON.stringify({ transaction_id: txn, expected_amount: order.total, user_id: order.id }),
});
const paid = res.ok && (await res.json()).verified;
```

```python
# Python (requests)
r = requests.post(f"{BIRRSYNC_URL}/v1/payments/verify",
                  headers={"Authorization": f"Bearer {BIRRSYNC_API_KEY}"},
                  json={"transaction_id": txn, "expected_amount": total, "user_id": order_id}, timeout=10)
paid = r.ok and r.json()["verified"]
```

Check a key any time: `curl -H "Authorization: Bearer $BIRRSYNC_API_KEY" http://localhost:8080/v1/me`.

Optional fields on verify, all recommended:

| Field | Why |
|---|---|
| `reference` | Your own order/payment id. Repeating a verify with the same reference returns the same claim (`"replayed": true`), so retrying after a timeout or a failed database save is always safe |
| `provider` | `TELEBIRR` or `CBE`: only match money that came that way |
| `received_after` | RFC 3339 time: ignore payments that arrived before the order existed |

### 4. Get told the moment money arrives (webhooks)

```bash
birrsync webhook create --project shop --url https://api.myshop.com/webhooks/birrsync   # prints whsec_...
```

BirrSync POSTs `{"event": "payment.received", "project": "shop", "transaction_id": "...", ...}` with
`X-BirrSync-Timestamp` and `X-BirrSync-Signature` = hex HMAC-SHA256(secret, `"<timestamp>.<raw body>"`), and
retries failed deliveries twice. Check the signature, refuse timestamps older than 5 minutes, and then:

> **Treat a webhook as a nudge, never as proof.** On `payment.received`, call `/v1/payments/verify` for the
> orders waiting on that transaction number, and act only on its answer. A forged webhook then achieves nothing,
> and your app never needs an "approve" endpoint that someone could call. Also re-check waiting orders every
> few minutes, in case a webhook was lost.

---

## API keys

| | |
|---|---|
| Format | `bsk_<12-char id>_<43-char secret>`: the id is public (shown in `key list`), the whole key is secret |
| Storage | Only a SHA-256 hash is stored, so a database leak gives no working keys. A lost key cannot be recovered, only replaced |
| Scope | Each key belongs to one project and sees only that project's phones and payments. Who claimed a payment is recorded from the key, never from the request |
| Permissions | `payments:verify` (default), `transactions:read`, `gateways:read`. Give each key only what it needs: `--scopes transactions:read` for a reporting job |
| Expiry | `--expires 90d` (optional) |
| Rate limit | Per key, `VERIFY_RATE_PER_MIN` requests a minute (default 120); over it you get `429` with `Retry-After` |

```bash
birrsync key list --project shop
birrsync key rotate 3f9c1a7e2b4d --grace 24h   # new key now; the old one keeps working for 24 h, then stops
birrsync key revoke 3f9c1a7e2b4d               # stops at once
```

Every error has the same shape, so it is easy to handle:

| Status | `error` | Meaning |
|---|---|---|
| 401 | `missing_api_key` / `invalid_api_key` | No key, wrong key, revoked or expired |
| 403 | `insufficient_scope` | The key is valid but lacks the permission for this endpoint |
| 404 | `payment_not_found` | No unclaimed payment that matches (yet) |
| 429 | `rate_limited` | Slow down; see `Retry-After` |

Management is command-line only: there is no admin HTTP API to attack. Whoever can run the server binary next to
the database is the admin.

### Verifying by phone number (off by default)

Matching on the last 4 phone digits can hand one customer's payment to another, so it only works with
`ALLOW_PHONE_MATCH=true`. Prefer the transaction number.

---

## Documentation

- [Complete Setup & Deployment Guide](docs/SETUP_GUIDE.md)
- [OEM Battery Optimization Guide](docs/OEM_BATTERY_GUIDE.md)

---

## License

MIT License. BirrSync is open-source software created for independent developers and Ethiopian digital commerce.
