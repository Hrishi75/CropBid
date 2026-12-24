// =============================================================================
// Delivery areas Controller: /api/admin/delivery-areas
// =============================================================================
// Which PIN codes CropBid delivers to. Both changes are audited, because each
// one decides who can and cannot order.
// =============================================================================

import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { auditFromRequest } from '../services/audit.service';
import * as areas from '../services/deliveryArea.service';

const addSchema = z.object({
  city: z.string().trim().min(1, 'Choose a city').max(80),
  pins: z.array(z.string().max(20, 'A PIN code has 6 digits')).min(1, 'Type a PIN code').max(200, 'Add at most 200 PIN codes at a time'),
  area: z.string().trim().max(120, 'Keep the area name under 120 letters').optional(),
});

export async function list(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ places: await areas.listDeliveryAreas() });
  } catch (error) {
    next(error);
  }
}

export async function add(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = addSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: true, message: parsed.error.issues[0]?.message || 'Invalid input', statusCode: 400 });
    }
    const result = await areas.addDeliveryPins(parsed.data);
    void auditFromRequest(req, {
      action: 'admin.delivery_pins.add',
      entityType: 'DeliveryPin',
      entityId: result.city,
      metadata: { pins: result.pins, area: parsed.data.area },
    });
    res.json({ added: result.added, places: await areas.listDeliveryAreas() });
  } catch (error) {
    next(error);
  }
}

export async function remove(req: Request, res: Response, next: NextFunction) {
  try {
    const gone = await areas.removeDeliveryPin(String(req.params.pin));
    void auditFromRequest(req, {
      action: 'admin.delivery_pins.remove',
      entityType: 'DeliveryPin',
      entityId: gone.city,
      metadata: { pin: gone.pin, area: gone.area },
    });
    res.json({ places: await areas.listDeliveryAreas() });
  } catch (error) {
    next(error);
  }
}
