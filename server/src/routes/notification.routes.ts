// =============================================================================
// Notification Routes
// =============================================================================

import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import * as notifController from '../controllers/notification.controller';

const router = Router();

// POST /api/notifications/phone/forget: stop sending to this phone. Before
// authenticate on purpose: it is called when the session has already gone.
router.post('/phone/forget', notifController.forgetPhone);

router.use(authenticate);

// PUT /api/notifications/phone: send this account's alerts to this phone
router.put('/phone', notifController.registerPhone);

// PATCH /api/notifications/preferences: order alerts and offers, on or off
router.patch('/preferences', notifController.setPreferences);

// GET /api/notifications — List my notifications
router.get('/', notifController.getNotifications);

// GET /api/notifications/unread-count — Badge count
router.get('/unread-count', notifController.getUnreadCount);

// PATCH /api/notifications/read-all — Mark all as read
router.patch('/read-all', notifController.markAllAsRead);

// PATCH /api/notifications/:id/read — Mark single as read
router.patch('/:id/read', notifController.markAsRead);

export default router;
