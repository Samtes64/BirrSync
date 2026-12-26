import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { SCOPES } from '../auth/api-key.util.js';
import { ApiKeyAuth, CurrentPrincipal } from '../auth/api-key.guard.js';
import type { Principal } from '../auth/principal.js';
import { listTransactionsSchema, verifySchema } from './payments.schemas.js';
import { PaymentsService } from './payments.service.js';

/**
 * Merchant APIs. Each needs a project API key with the right scope; a key only ever sees and claims its own
 * project's payments. Call them from your backend: the key must never ship in an app or web page.
 */
@Controller({ version: '1' })
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @ApiKeyAuth()
  @Get('me')
  me(@CurrentPrincipal() p: Principal) {
    return { project: p.projectId, key_id: p.keyId, key_name: p.keyName, scopes: p.scopes };
  }

  @ApiKeyAuth(SCOPES.verify)
  @Post('payments/verify')
  @HttpCode(200)
  verify(@CurrentPrincipal() p: Principal, @Body({ schema: verifySchema }) body: z.infer<typeof verifySchema>) {
    return this.payments.verify(p, body);
  }

  @ApiKeyAuth(SCOPES.readTransactions)
  @Get('transactions')
  list(@CurrentPrincipal() p: Principal, @Query({ schema: listTransactionsSchema }) q: z.infer<typeof listTransactionsSchema>) {
    return this.payments.list(p, q);
  }
}
