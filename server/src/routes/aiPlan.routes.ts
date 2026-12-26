// =============================================================================
// AI plan routes: /api/ai-plan
// =============================================================================
//   GET /api/ai-plan           → { open, interested }
//   PUT /api/ai-plan/interest  → { interested: true | false }
//
// Sellers and buyers only: a household has no AI parts to be shown.
// =============================================================================

import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/roleGuard';
import * as aiPlanController from '../controllers/aiPlan.controller';

const router = Router();

router.use(authenticate, requireRole('FARMER', 'BUYER'));

router.get('/', aiPlanController.getAiPlan);
router.put('/interest', aiPlanController.setInterest);

export default router;
