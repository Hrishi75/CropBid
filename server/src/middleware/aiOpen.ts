// =============================================================================
// requireAiOpen: refuses the AI helper and voice while they are off
// =============================================================================
// See utils/aiPlan.ts for what is behind this and why. A 403 with a code, never
// a 401: a 401 reads as "sign in again". Attach it after authenticate, so a
// signed-out request is still told to sign in.
// =============================================================================

import { Request, Response, NextFunction } from 'express';
import { ApiError } from '../utils/ApiError';
import { AI_PLAN_CODE, AI_PLAN_MESSAGE, aiFeaturesOpen } from '../utils/aiPlan';

export function requireAiOpen(_req: Request, _res: Response, next: NextFunction): void {
  if (!aiFeaturesOpen()) throw new ApiError(403, AI_PLAN_MESSAGE, AI_PLAN_CODE);
  next();
}
