// =============================================================================
// Rates Routes — /api/rates
// =============================================================================
// Public (no auth) live mandi rates from the Government of India Agmarknet feed.
// Consumed by the storefront rates board and the per-listing price anchor.
// The forecast is the one exception: a guest gets a short preview of it and a
// signed-in account gets every crop (CLAUDE.md §11).
// =============================================================================

import { Router } from 'express';
import { authenticateIfPresent } from '../middleware/auth';
import * as ratesController from '../controllers/rates.controller';

const router = Router();

router.get('/board', ratesController.getBoard);
router.get('/all', ratesController.getAll);
router.get('/predictions', authenticateIfPresent, ratesController.getPredictions);
router.get('/markets', ratesController.getMarkets);
router.get('/', ratesController.getRate);

export default router;
