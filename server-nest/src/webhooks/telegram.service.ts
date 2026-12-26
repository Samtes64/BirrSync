import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import type { Transaction } from '../database/entities/index.js';

/** Markdown control characters in text that came from an SMS, so a sender name cannot break the message. */
const escapeMd = (s: string) => s.replace(/([_*`[])/g, '\\$1');

@Injectable()
export class TelegramService {
  private readonly logger = new Logger(TelegramService.name);

  constructor(@Inject(ENV) private readonly env: Env) {}

  get enabled(): boolean {
    return Boolean(this.env.TELEGRAM_BOT_TOKEN && this.env.TELEGRAM_CHAT_ID);
  }

  paymentText(t: Transaction): string {
    const phone = t.maskedPhone ? ` (${escapeMd(t.maskedPhone)})` : '';
    return [
      `🔔 *${escapeMd(t.provider)} Payment Received*`,
      `💰 *Amount:* ETB ${t.amount.toFixed(2)}`,
      `👤 *Sender:* ${escapeMd(t.senderName || 'Unknown')}${phone}`,
      `🔖 *Txn ID:* \`${t.transactionId.replace(/`/g, '')}\``,
      `🕒 *Time:* ${t.createdAt.toISOString().replace('T', ' ').slice(0, 19)}`,
    ].join('\n');
  }

  async send(text: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: this.env.TELEGRAM_CHAT_ID, text, parse_mode: 'Markdown' }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) this.logger.warn(`Telegram API returned ${res.status}`);
    } catch (e) {
      this.logger.warn(`Telegram alert failed: ${(e as Error).message}`);
    }
  }
}
