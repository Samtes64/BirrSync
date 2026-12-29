import { z } from 'zod';

/** What the phone app sends for each payment SMS it read. */
export const ingestSchema = z.object({
  provider: z.string().max(16).optional().default('TELEBIRR'),
  transaction_id: z.string().max(200),
  amount: z.number().positive('Invalid or non-positive amount').max(10_000_000),
  sender_name: z.string().max(128).optional(),
  masked_phone: z.string().max(32).optional(),
  phone_suffix: z.string().max(8).optional(),
  raw: z.string().max(4000).optional().default(''),
  device_time: z.number().int().optional(),
});
export type IngestInput = z.infer<typeof ingestSchema>;

export const heartbeatSchema = z.object({
  battery_level: z.number().optional(),
  app_version: z.string().max(32).optional(),
  test: z.boolean().optional(),
});

export const verifySchema = z.object({
  /** The number in the customer's Telebirr/CBE message (a pasted CBE receipt link works too). */
  transaction_id: z.string().max(200).optional().default(''),
  sender_phone: z.string().max(32).optional().default(''),
  /**
   * CBE only, instead of transaction_id: the last 4 digits of the account the customer paid from (CBE's SMS to
   * the business shows them, e.g. "from account 1**5923"). Matches the exact amount, after received_after.
   */
  sender_account_last4: z.string().regex(/^\d{4}$/, 'sender_account_last4 must be exactly 4 digits').optional(),
  expected_amount: z.number({ error: 'expected_amount must be a number' }).positive('expected_amount must be greater than 0'),
  max_age_minutes: z.number().int().positive().max(10_080).optional(),
  /** Only money that came this way. */
  provider: z.enum(['TELEBIRR', 'CBE', 'telebirr', 'cbe']).optional(),
  /** Ignore payments that reached the phone before this time (e.g. before the order existed). */
  received_after: z.iso.datetime({ offset: true }).optional(),
  /** Your order/payment id: repeating a verify with it returns the same claim, so retries are safe. */
  reference: z.string().trim().max(64).optional(),
  /** Older name for reference. */
  user_id: z.string().trim().max(64).optional(),
  /** Ignored: the project comes from the API key. */
  app_id: z.string().optional(),
});
export type VerifyInput = z.infer<typeof verifySchema>;

export const listTransactionsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  status: z.enum(['UNCLAIMED', 'CLAIMED', 'EXPIRED']).optional(),
});
