// =============================================================================
// Notification Controller — HTTP Layer for Notifications
// =============================================================================

import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as notificationService from '../services/notification.service';
import * as pushService from '../services/push.service';

const phoneSchema = z.object({ token: z.string().max(200).refine(pushService.isPushToken, 'That is not a push token') });
const forgetSchema = phoneSchema.extend({ userId: z.string().min(1).max(100) });
const preferencesSchema = z
  .object({ updates: z.boolean().optional(), offers: z.boolean().optional() })
  .refine((v) => v.updates !== undefined || v.offers !== undefined, 'Say what to change');

const invalid = (res: Response, error: z.ZodError) =>
  res.status(400).json({ message: error.issues[0]?.message || 'Invalid input' });

// GET /api/notifications — List my notifications (paginated)
export async function getNotifications(req: Request, res: Response, next: NextFunction) {
  try {
    const limit = parseInt(req.query.limit as string) || 20;
    const offset = parseInt(req.query.offset as string) || 0;

    const result = await notificationService.getNotifications(
      req.user!.userId,
      limit,
      offset
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
}

// GET /api/notifications/unread-count — Badge count
export async function getUnreadCount(req: Request, res: Response, next: NextFunction) {
  try {
    const count = await notificationService.getUnreadCount(req.user!.userId);
    res.json({ count });
  } catch (error) {
    next(error);
  }
}

// PATCH /api/notifications/:id/read — Mark single as read
export async function markAsRead(req: Request, res: Response, next: NextFunction) {
  try {
    const notification = await notificationService.markAsRead(
      req.params.id as string,
      req.user!.userId
    );
    res.json(notification);
  } catch (error) {
    next(error);
  }
}

// PATCH /api/notifications/read-all — Mark all as read
export async function markAllAsRead(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await notificationService.markAllAsRead(req.user!.userId);
    res.json({ updated: result.count });
  } catch (error) {
    next(error);
  }
}

// PUT /api/notifications/phone: this account is signed in on this phone
export async function registerPhone(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = phoneSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, parsed.error);
    await pushService.registerPhone(req.user!.userId, parsed.data.token);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

// POST /api/notifications/phone/forget: no session needed (push.service)
export async function forgetPhone(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = forgetSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, parsed.error);
    await pushService.forgetPhone(parsed.data.userId, parsed.data.token);
    // The same answer whether or not it matched, so it tells a guesser nothing.
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

// PATCH /api/notifications/preferences: { updates?, offers? }
export async function setPreferences(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = preferencesSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, parsed.error);
    res.json(await pushService.setPushPreferences(req.user!.userId, parsed.data));
  } catch (error) {
    next(error);
  }
}
