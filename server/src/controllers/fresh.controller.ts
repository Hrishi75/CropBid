// =============================================================================
// Fresh Controller: /api/admin/fresh
// =============================================================================
// CropBid's own list: what each item costs today, and the morning's round.
// The shelf households see is GET /api/browse/fresh.
// =============================================================================

import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as fresh from '../services/fresh.service';
import { FRESH_LIMITS } from '../services/fresh.service';
import { auditFromRequest } from '../services/audit.service';
import { removeImage } from '../services/imageStorage';

const itemsSchema = z.object({
  city: z.string().trim().max(80).optional(),
  items: z.array(z.object({
    key: z.string().min(1).max(60),
    pricePerKg: z.number({ error: 'Type the price as a number' }).positive('A price must be more than zero')
      .max(FRESH_LIMITS.maxPricePerKg, 'That price looks too high. Check the decimal point.').nullable(),
    on: z.boolean(),
    dailyKg: z.number({ error: 'Type the daily limit as a number' }).positive('The daily limit must be more than zero')
      .max(FRESH_LIMITS.maxDailyKg, 'That daily limit looks too high'),
  })).min(1, 'Nothing to save').max(200),
});

const moveSchema = z.object({
  orderIds: z.array(z.string().min(1).max(60)).min(1, 'Choose an order').max(200),
  to: z.enum(['IN_TRANSIT', 'DELIVERED']),
});

const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => {
  const t = Date.parse(`${d}T00:00:00.000Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
});

const bad = (res: Response, message: string) => res.status(400).json({ error: true, message, statusCode: 400 });
const cityOf = (req: Request) => (typeof req.query.city === 'string' ? req.query.city : undefined);

export async function items(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await fresh.getFreshItems(cityOf(req)));
  } catch (error) {
    next(error);
  }
}

export async function save(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = itemsSchema.safeParse(req.body);
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message || 'Invalid input');
    const result = await fresh.saveFreshItems(parsed.data.items, parsed.data.city);
    // Who set which price, because it is CropBid's own money on the line.
    void auditFromRequest(req, {
      action: 'admin.fresh.items',
      entityType: 'Listing',
      entityId: result.city,
      metadata: { items: parsed.data.items },
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
}

export async function photo(req: Request, res: Response, next: NextFunction) {
  try {
    const [image] = ((req as any).processedImages ?? []) as string[];
    if (!image) return bad(res, 'Choose a photo');
    const replaced = await fresh.setFreshPhoto(req.params.key as string, image);
    for (const old of replaced) void removeImage(old);
    res.json({ image });
  } catch (error) {
    next(error);
  }
}

export async function run(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.query.day === undefined) return res.json(await fresh.getFreshRun(undefined, cityOf(req)));
    const day = daySchema.safeParse(req.query.day);
    if (!day.success) return bad(res, 'That is not a date');
    res.json(await fresh.getFreshRun(day.data, cityOf(req)));
  } catch (error) {
    next(error);
  }
}

export async function move(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = moveSchema.safeParse(req.body);
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message || 'Invalid input');
    const result = await fresh.moveFreshOrders(parsed.data.orderIds, parsed.data.to);
    if (result.moved.length > 0) {
      void auditFromRequest(req, {
        action: 'admin.fresh.move',
        entityType: 'RetailOrder',
        entityId: result.moved[0],
        metadata: { to: parsed.data.to, orderIds: result.moved },
      });
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
}
