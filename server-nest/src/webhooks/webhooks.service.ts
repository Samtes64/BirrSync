import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { newSecret } from '../auth/api-key.util.js';
import { Transaction, Webhook } from '../database/entities/index.js';
import { ProjectsService } from '../projects/projects.service.js';
import { inBackground } from '../common/background.js';
import { signWebhook } from './signature.js';
import { TelegramService } from './telegram.service.js';

export type PaymentEvent = 'payment.received' | 'payment.verified';

const RETRY_DELAYS_MS = [0, 1000, 4000];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Tells a project's webhooks (and the Telegram channel) about its payments. Never blocks a request. */
@Injectable()
export class WebhooksService implements OnApplicationShutdown {
  private readonly logger = new Logger(WebhooksService.name);
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    @InjectRepository(Webhook) private readonly webhooks: Repository<Webhook>,
    private readonly projects: ProjectsService,
    private readonly telegram: TelegramService,
  ) {}

  /** Fire and forget; deliveries still running at shutdown are awaited (up to 10 s). */
  dispatch(event: PaymentEvent, t: Transaction): void {
    const job = this.deliverAll(event, t).catch((e: unknown) => this.logger.warn(`dispatch ${event}: ${String(e)}`));
    this.inFlight.add(job);
    void job.finally(() => this.inFlight.delete(job));
    inBackground(job);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.inFlight.size) await Promise.race([Promise.allSettled([...this.inFlight]), sleep(10_000)]);
  }

  private async deliverAll(event: PaymentEvent, t: Transaction): Promise<void> {
    const tasks: Promise<void>[] = [];
    if (event === 'payment.received' && this.telegram.enabled) tasks.push(this.telegram.send(this.telegram.paymentText(t)));
    // Only the project's own webhooks hear about its payments.
    const hooks = await this.webhooks.createQueryBuilder('w').addSelect('w.secretKey').where('w.isActive = true AND w.projectId = :p', { p: t.projectId }).getMany();
    const body = JSON.stringify({
      event,
      project: t.projectId,
      transaction_id: t.transactionId,
      provider: t.provider,
      amount: t.amount,
      ...(t.senderName ? { sender_name: t.senderName } : {}),
      ...(t.maskedPhone ? { masked_phone: t.maskedPhone } : {}),
      timestamp: new Date().toISOString(),
    });
    for (const h of hooks) tasks.push(this.deliver(h, body));
    await Promise.allSettled(tasks);
  }

  /** Posts one event, retrying network errors, 5xx and 429 after 1 s and 4 s. */
  private async deliver(hook: Webhook, body: string): Promise<void> {
    for (const [attempt, wait] of RETRY_DELAYS_MS.entries()) {
      await sleep(wait);
      const ts = Math.floor(Date.now() / 1000);
      let reason: string;
      try {
        const res = await fetch(hook.targetUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': 'BirrSync-Webhook/2.1',
            'x-birrsync-timestamp': String(ts),
            'x-birrsync-signature': signWebhook(hook.secretKey, ts, body),
            'x-birrsync-webhook-id': String(hook.id),
          },
          body,
          signal: AbortSignal.timeout(10_000),
          redirect: 'error',
        });
        if (res.status < 300) return;
        if (res.status < 500 && res.status !== 429) {
          this.logger.warn(`webhook ${hook.id} refused the event with ${res.status}; not retrying`);
          return;
        }
        reason = `status ${res.status}`;
      } catch (e) {
        reason = (e as Error).message;
      }
      this.logger.warn(`webhook ${hook.id} attempt ${attempt + 1} failed: ${reason}`);
    }
  }

  // ------------------------------------------------------------ management (CLI)

  /** Registers an endpoint and returns its signing secret (shown once). https only; http for localhost or allowHttp. */
  async create(projectId: string, rawUrl: string, allowHttp = false): Promise<{ id: number; secret: string; url: string }> {
    await this.projects.mustExist(projectId);
    let u: URL;
    try {
      u = new URL(rawUrl.trim());
    } catch {
      throw new Error(`webhook URL must be https:// (http:// only for localhost), got "${rawUrl}"`);
    }
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (allowHttp || local))) {
      throw new Error(`webhook URL must be https:// (http:// only for localhost), got "${rawUrl}"`);
    }
    const secret = `whsec_${newSecret()}`;
    const saved = await this.webhooks.save(this.webhooks.create({ appId: projectId, projectId, targetUrl: u.toString(), secretKey: secret }));
    return { id: saved.id, secret, url: saved.targetUrl };
  }

  list(projectId?: string): Promise<Webhook[]> {
    return this.webhooks.find({ where: projectId ? { projectId } : {}, order: { id: 'ASC' } });
  }

  async remove(id: number): Promise<void> {
    const res = await this.webhooks.delete(id);
    if (!res.affected) throw new Error(`no webhook ${id}`);
  }
}
