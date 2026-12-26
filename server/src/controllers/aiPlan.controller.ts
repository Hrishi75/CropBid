// =============================================================================
// AI plan controller: HTTP layer
// =============================================================================

import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as aiPlanService from '../services/aiPlan.service';

// GET /api/ai-plan: is it open, and has this account asked to be told?
export async function getAiPlan(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await aiPlanService.getAiPlan(req.user!.userId));
  } catch (error) {
    next(error);
  }
}

const interestSchema = z.object({ interested: z.boolean() });

// PUT /api/ai-plan/interest: "Tell me when it's ready", and taking it back
export async function setInterest(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = interestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'interested must be true or false' });
    res.json(await aiPlanService.setAiPlanInterest(req.user!.userId, parsed.data.interested));
  } catch (error) {
    next(error);
  }
}
