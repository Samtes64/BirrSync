import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { Principal } from '../auth/principal.js';
import { ApiException } from '../common/api-exception.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { Transaction } from '../database/entities/index.js';
import { GatewaysService } from '../gateways/gateways.service.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { cleanTransactionId, digitsOnly } from './clean-transaction-id.js';
import type { IngestInput, VerifyInput } from './payments.schemas.js';

/** The JSON shape of a verified payment (same field names as server-go). */
export interface VerifyResponse {
  verified: true;
  transaction_id: string;
  provider: string;
  amount: number;
  sender_name?: string;
  masked_phone?: string;
  paid_at: string;
  claimed_at: string;
  reference?: string;
  replayed?: boolean;
}

@Injectable()
export class PaymentsService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(Transaction) private readonly transactions: Repository<Transaction>,
    private readonly gateways: GatewaysService,
    private readonly webhooks: WebhooksService,
  ) {}

  /** Records a payment the phone received. Idempotent: the same SMS sent twice is stored once. */
  async ingest(gatewayId: string, input: IngestInput): Promise<{ success: true; transaction_id: string; status: 'recorded' | 'already_exists' }> {
    const transactionId = cleanTransactionId(input.transaction_id);
    if (!transactionId || transactionId.length > 64) throw new ApiException(400, 'invalid_request', 'Missing or invalid transaction_id');
    const projectId = await this.gateways.projectOf(gatewayId);
    if (!projectId) throw new ApiException(401, 'invalid_signature', 'Unknown or unauthorized gateway ID.');

    const res = await this.transactions
      .createQueryBuilder()
      .insert()
      .values({
        projectId,
        gatewayId,
        transactionId,
        provider: (input.provider || 'TELEBIRR').toUpperCase(),
        amount: input.amount,
        maskedPhone: input.masked_phone || null,
        phoneSuffix: input.phone_suffix || null,
        senderName: input.sender_name || null,
        rawText: input.raw,
      })
      .orIgnore()
      .returning(['id'])
      .execute();
    const id = (res.raw as { id: number }[])[0]?.id;
    if (id === undefined) return { success: true, transaction_id: transactionId, status: 'already_exists' };

    const saved = await this.transactions.findOneByOrFail({ id });
    this.webhooks.dispatch('payment.received', saved);
    return { success: true, transaction_id: transactionId, status: 'recorded' };
  }

  /**
   * Finds a payment that reached one of the caller's project phones and claims it, atomically (row lock).
   * The project comes from the API key, so one project can never see or claim another project's payments.
   */
  async verify(p: Principal, input: VerifyInput): Promise<VerifyResponse> {
    const transactionId = cleanTransactionId(input.transaction_id);
    const phone = digitsOnly(input.sender_phone);
    const reference = (input.reference || input.user_id || '').trim();
    const provider = input.provider?.toUpperCase();
    const receivedAfter = input.received_after ? new Date(input.received_after) : undefined;

    const last4 = input.sender_account_last4 ?? '';
    if (last4) {
      if (transactionId || phone) throw new ApiException(400, 'invalid_request', 'Send sender_account_last4 on its own, without transaction_id or sender_phone');
      if (provider !== 'CBE') throw new ApiException(400, 'invalid_request', 'sender_account_last4 works with provider CBE only');
      if (!receivedAfter) throw new ApiException(400, 'invalid_request', 'received_after is required with sender_account_last4');
      // A retry with the same reference gets the payment it already claimed, never a second one.
      if (reference) {
        const earlier = await this.transactions.findOneBy({ projectId: p.projectId, provider: 'CBE', phoneSuffix: last4, status: 'CLAIMED', claimedByUserId: reference });
        if (earlier) return this.toVerifyResponse(earlier, reference, true);
      }
    }
    if (!transactionId && phone && !this.env.ALLOW_PHONE_MATCH) {
      throw new ApiException(400, 'phone_match_disabled', 'Verifying by phone is turned off on this server; send transaction_id');
    }
    if (!transactionId && !phone && !last4) throw new ApiException(400, 'invalid_request', "Send transaction_id (the number in the customer's Telebirr/CBE message)");
    if (!transactionId && !last4 && phone.length < 4) throw new ApiException(400, 'invalid_request', 'sender_phone must have at least 4 digits');

    const claimed = await this.ds.transaction(async (m) => {
      const qb = m
        .getRepository(Transaction)
        .createQueryBuilder('t')
        .where('t.projectId = :project', { project: p.projectId })
        .andWhere("t.status = 'UNCLAIMED'")
        .andWhere('t.amount >= :amount', { amount: input.expected_amount });
      if (provider) qb.andWhere('t.provider = :provider', { provider });
      if (receivedAfter) qb.andWhere('t.createdAt >= :after', { after: receivedAfter });
      if (transactionId) qb.andWhere('t.transactionId = :txn', { txn: transactionId });
      else if (last4)
        // Four digits are not unique, so the amount must be exact; the oldest waiting payment goes first.
        qb.andWhere('t.phoneSuffix = :last4', { last4 })
          .andWhere('t.amount = :amount', { amount: input.expected_amount })
          .orderBy('t.createdAt', 'ASC')
          .limit(1);
      else
        qb.andWhere('t.phoneSuffix = :suffix', { suffix: phone.slice(-4) })
          .andWhere('t.createdAt >= NOW() - make_interval(mins => :mins)', { mins: input.max_age_minutes ?? 30 })
          .orderBy('t.createdAt', 'DESC')
          .limit(1);
      const row = await qb.setLock('pessimistic_write').getOne();
      if (!row) return null;

      const claimedAt = new Date();
      await m.update(Transaction, row.id, { status: 'CLAIMED', claimedByAppId: p.projectId, claimedByKeyId: p.keyId, claimedByUserId: reference || null, claimedAt });
      return Object.assign(row, { status: 'CLAIMED' as const, claimedAt, claimedByAppId: p.projectId, claimedByKeyId: p.keyId, claimedByUserId: reference || null });
    });

    if (claimed) {
      this.webhooks.dispatch('payment.verified', claimed);
      return this.toVerifyResponse(claimed, reference, false);
    }

    // A retry: this reference already claimed this payment. Answer the same way again.
    if (reference && transactionId) {
      const earlier = await this.transactions.findOneBy({ projectId: p.projectId, transactionId, status: 'CLAIMED', claimedByUserId: reference });
      if (earlier) return this.toVerifyResponse(earlier, reference, true);
    }
    throw new ApiException(
      404,
      'payment_not_found',
      last4
        ? "No unclaimed CBE payment of exactly that amount from an account ending in those digits has reached this project's phones yet."
        : "No unclaimed payment with that transaction number and at least that amount has reached this project's phones yet.",
      { verified: false },
    );
  }

  private toVerifyResponse(t: Transaction, reference: string, replayed: boolean): VerifyResponse {
    return {
      verified: true,
      transaction_id: t.transactionId,
      provider: t.provider,
      amount: t.amount,
      ...(t.senderName ? { sender_name: t.senderName } : {}),
      ...(t.maskedPhone ? { masked_phone: t.maskedPhone } : {}),
      paid_at: t.createdAt.toISOString(),
      claimed_at: (t.claimedAt ?? new Date()).toISOString(),
      ...(reference ? { reference } : {}),
      ...(replayed ? { replayed: true } : {}),
    };
  }

  /** The caller's project's payments only, newest first. */
  async list(p: Principal, q: { limit: number; status?: string }) {
    const rows = await this.transactions.find({
      where: { projectId: p.projectId, ...(q.status ? { status: q.status as Transaction['status'] } : {}) },
      order: { createdAt: 'DESC' },
      take: q.limit,
    });
    return rows.map((t) => ({
      id: t.id,
      project_id: t.projectId,
      gateway_id: t.gatewayId ?? '',
      transaction_id: t.transactionId,
      provider: t.provider,
      amount: t.amount,
      ...(t.maskedPhone ? { masked_phone: t.maskedPhone } : {}),
      ...(t.phoneSuffix ? { phone_suffix: t.phoneSuffix } : {}),
      ...(t.senderName ? { sender_name: t.senderName } : {}),
      raw_text: t.rawText,
      status: t.status,
      ...(t.claimedByAppId ? { claimed_by_app_id: t.claimedByAppId } : {}),
      ...(t.claimedByUserId ? { claimed_by_user_id: t.claimedByUserId } : {}),
      ...(t.claimedAt ? { claimed_at: t.claimedAt.toISOString() } : {}),
      created_at: t.createdAt.toISOString(),
    }));
  }
}
