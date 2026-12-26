import { Injectable } from '@nestjs/common';
import { parseArgs } from 'node:util';
import { ALL_SCOPES, parseKey, SCOPES } from '../auth/api-key.util.js';
import { ApiKeysService } from '../auth/api-keys.service.js';
import type { ApiKey } from '../database/entities/index.js';
import { GatewaysService } from '../gateways/gateways.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { parseDuration } from './duration.js';

export const USAGE = `BirrSync admin commands

  project create <id> [--name "My Shop"]       Create a project (one per app that takes payments)
  project list

  gateway create --project <id> [--id <phone-id>] [--name "Front desk phone"]
                                               Register a phone; prints the secret for the BirrSync app

  key create --project <id> --name "<where it is used>" [--scopes payments:verify,transactions:read] [--expires 90d]
                                               Create an API key (shown once). Default scope: payments:verify
  key list [--project <id>]
  key revoke <key-id>                          Stop a key now
  key rotate <key-id> [--grace 24h]            New key with the same access; the old one stops after the grace period

  webhook create --project <id> --url https://your.app/webhooks/birrsync
                                               Tell your app the moment a payment arrives; prints the signing secret
                                               (--allow-http only for local testing)
  webhook list [--project <id>]
  webhook delete <webhook-id>

  Add --json to create commands for machine-readable output.
  Scopes: ${ALL_SCOPES.join(', ')}
`;

type Out = (s: string) => void;

const OPTIONS = {
  name: { type: 'string' },
  project: { type: 'string' },
  id: { type: 'string' },
  scopes: { type: 'string' },
  expires: { type: 'string' },
  grace: { type: 'string' },
  url: { type: 'string' },
  json: { type: 'boolean' },
  'allow-http': { type: 'boolean' },
} as const;

/** Pads columns like a terminal table. */
function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]! + 2))).join('')).join('\n') + '\n';
}

const stamp = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 16);

/** Accepts a key id, or a whole key pasted by mistake (only its public id is used). */
function keyIdFrom(v: string): string {
  try {
    return parseKey(v);
  } catch {
    return v.trim().replace(/^bsk_/, '');
  }
}

@Injectable()
export class CliService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly gateways: GatewaysService,
    private readonly keys: ApiKeysService,
    private readonly webhooks: WebhooksService,
  ) {}

  /** Runs one command and returns the process exit code. */
  async run(argv: string[], out: Out, err: Out): Promise<number> {
    let parsed;
    try {
      parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
    } catch (e) {
      err(`error: ${(e as Error).message}\n\n${USAGE}`);
      return 2;
    }
    const [group, action, ...pos] = parsed.positionals;
    const o = parsed.values;
    if (!group || group === 'help') {
      out(USAGE);
      return 0;
    }
    try {
      switch (`${group} ${action ?? ''}`) {
        case 'project create':
          return await this.projectCreate(pos, o.name, out);
        case 'project list':
          return await this.projectList(out);
        case 'gateway create':
          return await this.gatewayCreate(o, out);
        case 'key create':
          return await this.keyCreate(o, out);
        case 'key list':
          return await this.keyList(o.project, out);
        case 'key revoke':
          return await this.keyRevoke(pos, out);
        case 'key rotate':
          return await this.keyRotate(pos, o, out);
        case 'webhook create':
          return await this.webhookCreate(o, out);
        case 'webhook list':
          return await this.webhookList(o.project, out);
        case 'webhook delete':
          return await this.webhookDelete(pos, out);
        default:
          err(`unknown command "${[group, action].filter(Boolean).join(' ')}"\n\n${USAGE}`);
          return 2;
      }
    } catch (e) {
      err(`error: ${(e as Error).message}\n`);
      return 1;
    }
  }

  private async projectCreate(pos: string[], name: string | undefined, out: Out) {
    if (pos.length !== 1) throw new Error('usage: project create <id> [--name "My Shop"]');
    const id = pos[0]!;
    await this.projects.create(id, name);
    out(`Created project ${id}.\nNext: gateway create --project ${id}   then   key create --project ${id} --name "<where it is used>"\n`);
    return 0;
  }

  private async projectList(out: Out) {
    const list = await this.projects.list();
    out(table([['ID', 'NAME', 'CREATED'], ...list.map((p) => [p.id, p.name, p.createdAt.toISOString().slice(0, 10)])]));
    return 0;
  }

  private async gatewayCreate(o: { project?: string; id?: string; name?: string; json?: boolean }, out: Out) {
    if (!o.project) throw new Error('usage: gateway create --project <id> [--id <phone-id>] [--name ...]');
    const id = o.id || `${o.project}-phone-${Math.floor(Date.now() / 1000) % 100_000}`;
    const secret = await this.gateways.create(o.project, id, o.name);
    if (o.json) out(JSON.stringify({ project: o.project, gateway_id: id, gateway_secret: secret }) + '\n');
    else
      out(
        `Phone ${id} registered for project ${o.project}.\n\nIn the BirrSync app on that phone, open Settings and enter:\n` +
          `  Gateway ID:     ${id}\n  Gateway secret: ${secret}\n\n` +
          `The secret is shown only now. Payments this phone receives can only be claimed with ${o.project}'s keys.\n`,
      );
    return 0;
  }

  private printKey(out: Out, json: boolean | undefined, key: string, info: ApiKey, verb: string) {
    if (json) {
      out(JSON.stringify({ key, id: info.id, project: info.projectId, name: info.name, scopes: info.scopes, ...(info.expiresAt ? { expires_at: info.expiresAt.toISOString() } : {}) }) + '\n');
      return;
    }
    out(
      `${verb} key ${info.id} for project ${info.projectId} (${info.name})\nScopes:  ${info.scopes.join(', ')}\nExpires: ${info.expiresAt ? stamp(info.expiresAt) : 'never'}\n\n` +
        `  ${key}\n\nCopy it now: it is shown only once and stored only as a hash.\nKeep it on your server (e.g. BIRRSYNC_API_KEY), never in an app or web page.\n`,
    );
  }

  private async keyCreate(o: { project?: string; name?: string; scopes?: string; expires?: string; json?: boolean }, out: Out) {
    if (!o.project) throw new Error('usage: key create --project <id> --name "<where it is used>" [--scopes ...] [--expires 90d]');
    const { key, info } = await this.keys.create(o.project, o.name ?? '', (o.scopes ?? SCOPES.verify).split(','), parseDuration(o.expires));
    this.printKey(out, o.json, key, info, 'Created');
    return 0;
  }

  private async keyList(project: string | undefined, out: Out) {
    const now = new Date();
    const rows = (await this.keys.list(project)).map((k) => [
      k.id,
      k.projectId,
      k.name,
      k.scopes.join(','),
      k.lastUsedAt ? stamp(k.lastUsedAt) : 'never',
      k.revokedAt ? `revoked ${k.revokedAt.toISOString().slice(0, 10)}` : k.expiresAt && now > k.expiresAt ? 'expired' : k.expiresAt ? `expires ${stamp(k.expiresAt)}` : 'active',
    ]);
    out(table([['ID', 'PROJECT', 'NAME', 'SCOPES', 'LAST USED', 'STATUS'], ...rows]));
    return 0;
  }

  private async keyRevoke(pos: string[], out: Out) {
    if (pos.length !== 1) throw new Error('usage: key revoke <key-id>   (the id from key list, e.g. 3f9c1a7e2b4d)');
    const id = keyIdFrom(pos[0]!);
    await this.keys.revoke(id);
    out(`Revoked ${id}. Requests with it now get 401.\n`);
    return 0;
  }

  private async keyRotate(pos: string[], o: { grace?: string; json?: boolean }, out: Out) {
    if (pos.length !== 1) throw new Error('usage: key rotate <key-id> [--grace 24h]');
    const id = keyIdFrom(pos[0]!);
    const grace = o.grace ?? '24h';
    const graceMs = parseDuration(grace);
    const { key, info } = await this.keys.rotate(id, graceMs);
    this.printKey(out, o.json, key, info, 'Rotated: new');
    if (!o.json) out(graceMs > 0 ? `The old key ${id} keeps working for ${grace}, then stops.\n` : `The old key ${id} stopped working now.\n`);
    return 0;
  }

  private async webhookCreate(o: { project?: string; url?: string; json?: boolean; 'allow-http'?: boolean }, out: Out) {
    if (!o.project || !o.url) throw new Error('usage: webhook create --project <id> --url https://your.app/webhooks/birrsync');
    const w = await this.webhooks.create(o.project, o.url, o['allow-http']);
    if (o.json) out(JSON.stringify({ id: w.id, project: o.project, url: w.url, secret: w.secret }) + '\n');
    else
      out(
        `Webhook ${w.id} for project ${o.project} -> ${w.url}\nSigning secret (shown once):\n\n  ${w.secret}\n\n` +
          `Each delivery has X-BirrSync-Timestamp and X-BirrSync-Signature = hex HMAC-SHA256(secret, "<timestamp>.<body>").\n` +
          `Treat a webhook as a nudge: confirm the payment with POST /v1/payments/verify before acting on it.\n`,
      );
    return 0;
  }

  private async webhookList(project: string | undefined, out: Out) {
    const list = await this.webhooks.list(project);
    out(table([['ID', 'PROJECT', 'URL', 'ACTIVE'], ...list.map((w) => [String(w.id), w.projectId, w.targetUrl, String(w.isActive)])]));
    return 0;
  }

  private async webhookDelete(pos: string[], out: Out) {
    const id = Number(pos[0]);
    if (pos.length !== 1 || !Number.isInteger(id)) throw new Error('usage: webhook delete <webhook-id>');
    await this.webhooks.remove(id);
    out(`Deleted webhook ${id}.\n`);
    return 0;
  }
}
