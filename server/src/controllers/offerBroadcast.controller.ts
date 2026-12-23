// =============================================================================
// Offers Controller: /api/admin/offers
// =============================================================================

import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as offers from '../services/offerBroadcast.service';

// Short, because a phone shows about this much before it cuts the rest off.
const sendSchema = z.object({
  title: z.string().trim().min(1, 'Write a title').max(60, 'Keep the title under 60 letters'),
  message: z.string().trim().min(1, 'Write the message').max(180, 'Keep the message under 180 letters'),
  audience: z.enum(['EVERYONE', 'SHOPPERS', 'FARMS', 'SHOPS', 'WHOLESALERS', 'BUYERS']),
  city: z.string().trim().max(80).nullish(),
});

export async function page(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await offers.getOffersPage());
  } catch (error) {
    next(error);
  }
}

export async function send(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = sendSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message || 'Invalid input' });
    }
    res.status(201).json({ offer: await offers.sendOffer(req.user!.userId, parsed.data) });
  } catch (error) {
    next(error);
  }
}
