// =============================================================================
// Agent Routes
// =============================================================================
//   GET  /api/agent/config  → Get agent config (auto-creates if needed)
//   PUT  /api/agent/config  → Update agent settings
//   POST /api/agent/toggle  → Quick on/off toggle
//
// All routes require auth + FARMER or BUYER role (admins don't have agents), and
// all are refused while the AI helper is off (utils/aiPlan.ts).
// =============================================================================

import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/roleGuard';
import { requireAiOpen } from '../middleware/aiOpen';
import * as agentController from '../controllers/agent.controller';

const router = Router();

router.use(authenticate, requireRole('FARMER', 'BUYER'), requireAiOpen);

router.get('/config', agentController.getConfig);
router.put('/config', agentController.updateConfig);
router.post('/toggle', agentController.toggleAgent);

export default router;
