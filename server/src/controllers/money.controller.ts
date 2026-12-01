// =============================================================================
// Money Controller: the admin queues in services/money.service.ts
// =============================================================================
// Mounted behind requireRole('ADMIN') in admin.routes. Nothing here moves
// money: both writes record what a person did at the bank or the provider.

import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as moneyService from '../services/money.service';

// GET /api/admin/money/issues?page=
export async function listIssues(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await moneyService.listPaymentIssues(Number(req.query.page) || 1));
  } catch (error) {
    next(error);
  }
}

// GET /api/admin/money/sellers?page=
export async function listSellers(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await moneyService.listSellersToPay(Number(req.query.page) || 1));
  } catch (error) {
    next(error);
  }
}

const resolveSchema = z.object({ note: z.string() });

// POST /api/admin/money/issues/:id/resolve
export async function resolveIssue(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = resolveSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Say what was done' });
    res.json(await moneyService.resolvePaymentIssue(String(req.params.id), req.user!.userId, parsed.data.note));
  } catch (error) {
    next(error);
  }
}

// Not coerced: an empty box would become 0, which means "nothing was owed".
const paymentSchema = z.object({
  amount: z.number(),
  reference: z.string().nullish(),
  note: z.string().nullish(),
});

// POST /api/admin/money/sellers/:transactionId/payment
export async function recordSellerPayment(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = paymentSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Enter the amount paid' });
    const payment = await moneyService.recordSellerPayment(String(req.params.transactionId), req.user!.userId, parsed.data);
    res.status(201).json(payment);
  } catch (error) {
    next(error);
  }
}
