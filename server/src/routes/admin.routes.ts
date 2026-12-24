// =============================================================================
// Admin Routes — All require ADMIN role
// =============================================================================

import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/roleGuard';
import * as adminController from '../controllers/admin.controller';
import * as creditController from '../controllers/credit.controller';
import * as incidentController from '../controllers/incident.controller';
import * as careerController from '../controllers/career.controller';
import * as offerController from '../controllers/offerBroadcast.controller';
import * as freshController from '../controllers/fresh.controller';
import * as deliveryAreaController from '../controllers/deliveryArea.controller';
import { processImages, upload } from '../middleware/upload';

const router = Router();

// All admin routes require authentication + ADMIN role
router.use(authenticate);
router.use(requireRole('ADMIN'));

// GET /api/admin/stats — Platform overview
router.get('/stats', adminController.getPlatformStats);

// GET /api/admin/users — User management
router.get('/users', adminController.getUsers);

// GET /api/admin/users/:id — One user's details
router.get('/users/:id', adminController.getUser);

// PATCH /api/admin/users/:id — Update user
router.patch('/users/:id', adminController.updateUser);

// POST /api/admin/users/:id/reset-password — temporary password for a locked-out
// user, returned once for the admin to read out (audited)
router.post('/users/:id/reset-password', adminController.resetUserPassword);

// DELETE /api/admin/users/:id — Hard-delete a user (no transactions attached)
router.delete('/users/:id', adminController.deleteUser);

// GET /api/admin/listings — Listing oversight
router.get('/listings', adminController.getAllListings);

// DELETE /api/admin/listings/:id — Remove a listing (no transactions attached)
router.delete('/listings/:id', adminController.deleteListing);

// GET  /api/admin/demo-data — what a purge would remove (read-only)
// POST /api/admin/purge-demo-data — remove it (confirm phrase required)
router.get('/demo-data', adminController.getDemoData);
router.post('/purge-demo-data', adminController.purgeDemoData);

// GET /api/admin/attention — Ops triage queue (deals with no freight booked)
router.get('/attention', adminController.getAttentionItems);

// GET /api/admin/transactions — Transaction oversight
router.get('/transactions', adminController.getAllTransactions);

// GET /api/admin/enquiries?kind=EQUIPMENT|AGRI_INPUT — Inbound leads from
// either catalogue. kind defaults to EQUIPMENT.
router.get('/enquiries', adminController.getEnquiries);

// PATCH /api/admin/enquiries/:id — Move a lead through the triage queue.
// Body carries { status, kind }, kind defaulting to EQUIPMENT.
router.patch('/enquiries/:id', adminController.updateEnquiryStatus);

// GET   /api/admin/credit-applications?status= — business credit applications
// PATCH /api/admin/credit-applications/:id     — move one along (audited)
router.get('/credit-applications', creditController.adminList);
router.patch('/credit-applications/:id', creditController.adminReview);

// GET   /api/admin/incidents      : the breach register, open ones first
// POST  /api/admin/incidents      : log a suspected breach (starts the 72 hours)
// PATCH /api/admin/incidents/:id  : record what was done and who was told
router.get('/incidents', incidentController.list);
router.post('/incidents', incidentController.create);
router.patch('/incidents/:id', incidentController.update);

// GET  /api/admin/offers  : what was sent, and how many phones each group reaches
// POST /api/admin/offers  : send one to phones that asked for offers (audited)
router.get('/offers', offerController.page);
router.post('/offers', offerController.send);

// GET    /api/admin/delivery-areas      : the PIN codes CropBid delivers to, by city
// POST   /api/admin/delivery-areas      : put PIN codes on a city's round (audited)
// DELETE /api/admin/delivery-areas/:pin : take one off (audited)
router.get('/delivery-areas', deliveryAreaController.list);
router.post('/delivery-areas', deliveryAreaController.add);
router.delete('/delivery-areas/:pin', deliveryAreaController.remove);

// GET  /api/admin/fresh/items            : CropBid's own list, with today's mandi rate beside each price
// PUT  /api/admin/fresh/items            : save prices, daily limits, on or off (audited)
// POST /api/admin/fresh/items/:key/photo : put a photo on one item
// GET  /api/admin/fresh/run?day=         : one morning: what to buy and who it goes to
// POST /api/admin/fresh/run/move         : mark orders on the way or delivered (audited)
router.get('/fresh/items', freshController.items);
router.put('/fresh/items', freshController.save);
router.post('/fresh/items/:key/photo', upload.array('images', 1), processImages, freshController.photo);
router.get('/fresh/run', freshController.run);
router.post('/fresh/run/move', freshController.move);

// GET    /api/admin/jobs      : every job, drafts included
// POST   /api/admin/jobs      : add a job (a draft unless published is true)
// PATCH  /api/admin/jobs/:id  : edit, publish or unpublish
// DELETE /api/admin/jobs/:id  : remove it for good
router.get('/jobs', careerController.listAll);
router.post('/jobs', careerController.create);
router.patch('/jobs/:id', careerController.update);
router.delete('/jobs/:id', careerController.remove);

// --- Seeds & fertiliser: the /inputs catalogue, including what the licence
// gate hides from farmers, and adding to it. ---
// GET   /api/admin/agri-inputs                          — products, live or hidden and why
// POST  /api/admin/agri-inputs                          — add a product to a shop
// PATCH /api/admin/agri-inputs/:id                      — edit, take off, put back
// GET   /api/admin/agri-inputs/suppliers                — shops and the licences on file
// POST  /api/admin/agri-inputs/suppliers                — add a shop
// PATCH /api/admin/agri-inputs/suppliers/:id            — rename, phone, take off, put back
// PUT   /api/admin/agri-inputs/suppliers/:id/licences   — enter or clear licences (audited)
router.get('/agri-inputs', adminController.getAgriInputCatalogue);
router.post('/agri-inputs', adminController.createAgriInput);
router.get('/agri-inputs/suppliers', adminController.getAgriInputSuppliers);
router.post('/agri-inputs/suppliers', adminController.createAgriInputSupplier);
router.patch('/agri-inputs/suppliers/:id', adminController.updateAgriInputSupplier);
router.put('/agri-inputs/suppliers/:id/licences', adminController.setAgriInputSupplierLicences);
router.patch('/agri-inputs/:id', adminController.updateAgriInput);

// --- Machinery: the /equipment catalogue, and adding to it ---
// GET   /api/admin/equipment                     — machines, live or not and why not
// POST  /api/admin/equipment                     — add a machine to a dealer
// PATCH /api/admin/equipment/:id                 — edit, take off, put back
// GET   /api/admin/equipment/dealers             — dealers, with machine counts
// POST  /api/admin/equipment/dealers             — add a dealer
// PATCH /api/admin/equipment/dealers/:id         — rename, move, phone, take off
// PUT   /api/admin/equipment/dealers/:id/claims  — verified / SMAM (audited)
router.get('/equipment', adminController.getEquipmentCatalogue);
router.post('/equipment', adminController.createEquipment);
router.get('/equipment/dealers', adminController.getEquipmentDealers);
router.post('/equipment/dealers', adminController.createEquipmentDealer);
router.patch('/equipment/dealers/:id', adminController.updateEquipmentDealer);
router.put('/equipment/dealers/:id/claims', adminController.setEquipmentDealerClaims);
router.patch('/equipment/:id', adminController.updateEquipment);

// --- Partner applications: the approval queue ---
// GET  /api/admin/partners            — list applications (+ per-status counts)
// POST /api/admin/partners/:id/review — approve / request info / reject / suspend
router.get('/partners', adminController.getPartnerApplications);
router.post('/partners/:id/review', adminController.reviewPartnerApplication);
// GET /api/admin/partners/:id/payout — where to send this seller's money.
// Audited on every call: see admin.service.getSellerPayoutDetails.
router.get('/partners/:id/payout', adminController.getSellerPayoutDetails);

export default router;
