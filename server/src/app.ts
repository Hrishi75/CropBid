// =============================================================================
// Express Application Configuration
// =============================================================================
// WHY SEPARATE FROM index.ts?
// This file configures the Express app (middleware, routes, error handling).
// index.ts starts the HTTP server (app.listen).
//
// By separating them, you can:
//   - Import `app` in tests without starting a real server
//   - Attach Socket.io to the HTTP server in index.ts
//   - Keep concerns cleanly separated
// =============================================================================

import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import compression from 'compression';
import * as Sentry from '@sentry/node';
import { sentryEnabled } from './instrument';
import path from 'path';
import { config } from './config';
import { errorHandler } from './middleware/errorHandler';
import { apiLimiter, authLimiter, webhookLimiter } from './middleware/rateLimiter';
import authRoutes from './routes/auth.routes';
import listingRoutes from './routes/listing.routes';
import browseRoutes from './routes/browse.routes';
import bidRoutes from './routes/bid.routes';
import retailOrderRoutes from './routes/retailOrder.routes';
import requirementRoutes from './routes/requirement.routes';
import agentRoutes from './routes/agent.routes';
import negotiationRoutes from './routes/negotiation.routes';
import auctionRoutes from './routes/auction.routes';
import transactionRoutes from './routes/transaction.routes';
import paymentRoutes from './routes/payment.routes';
import walletRoutes from './routes/wallet.routes';
import creditRoutes from './routes/credit.routes';
import supplyContractRoutes from './routes/supplyContract.routes';
import addressRoutes from './routes/address.routes';
import * as paymentController from './controllers/payment.controller';
import notificationRoutes from './routes/notification.routes';
import adminRoutes from './routes/admin.routes';
import analyticsRoutes from './routes/analytics.routes';
import logisticsRoutes from './routes/logistics.routes';
import statsRoutes from './routes/stats.routes';
import ratesRoutes from './routes/rates.routes';
import schemesRoutes from './routes/schemes.routes';
import careerRoutes from './routes/career.routes';
import equipmentRoutes from './routes/equipment.routes';
import agriInputRoutes from './routes/agriInput.routes';
import voiceRoutes from './routes/voice.routes';

const app = express();

// =============================================================================
// Middleware Stack (order matters!)
// =============================================================================

// Trust the first proxy (Caddy on the Lightsail box, or any reverse proxy terminating TLS).
// WHY? Behind a proxy, the client IP arrives in X-Forwarded-For and the original
// protocol in X-Forwarded-Proto. Without this:
//   - express-rate-limit sees one shared proxy IP (or throws a validation error)
//   - req.secure is false, so secure cookies look misconfigured
// '1' = trust exactly one hop (the platform's proxy), not arbitrary client headers.
app.set('trust proxy', 1);

// Security headers — sets X-Frame-Options, X-Content-Type-Options, HSTS, etc.
app.use(helmet({
  contentSecurityPolicy: false,       // CSP handled separately or by frontend
  crossOriginEmbedderPolicy: false,   // allow image loading from uploads
  // Allow the website (cropbid.in) to load /uploads images from this API origin.
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

// Compress responses (gzip, or brotli where the client asks for it). Caddy in
// front passes bodies through as they are, so without this every response
// left the server uncompressed: the forecast was 164 KB on the wire, about a
// sixth of that compressed, and the API is a long round trip from India.
// Bodies under 1 KB are left alone, where compressing costs more than it saves.
app.use(compression({ threshold: 1024 }));

// CORS — Cross-Origin Resource Sharing
app.use(cors({
  origin: config.clientUrl,
  credentials: true,
}));

// Payment webhooks: MUST run before express.json so we keep the RAW body for
// HMAC signature verification. express.raw sets req._body, so the global
// express.json below skips re-parsing this route. No auth: the signature is the auth.
// Also before apiLimiter, because it has a limit of its own (webhookLimiter).
app.post('/api/payments/webhook', webhookLimiter, express.raw({ type: 'application/json' }), paymentController.webhook);
app.post('/api/payments/webhook/:account', webhookLimiter, express.raw({ type: 'application/json' }), paymentController.webhook);

// Global API rate limiter — 100 req/min per IP
app.use('/api', apiLimiter);

// Parse JSON request bodies
app.use(express.json({ limit: '10mb' }));

// Parse URL-encoded form data (for HTML form submissions)
app.use(express.urlencoded({ extended: true }));

// Parse cookies (needed to read httpOnly refresh token cookie)
app.use(cookieParser());

// Serve uploaded files as static assets
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// =============================================================================
// Health Check Endpoint
// =============================================================================
// WHY HAVE THIS?
// A health check is the first thing you test when something goes wrong.
// It confirms: "Is the server running? Can it respond to requests?"
// Every production service has one. Load balancers use it to route traffic.
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    environment: config.nodeEnv,
  });
});

// =============================================================================
// Routes
// =============================================================================
// Strict rate limit on auth — 10 req/15min per IP
app.use('/api/auth', authLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/listings', listingRoutes);
app.use('/api/browse', browseRoutes);
app.use('/api/bids', bidRoutes);
app.use('/api/retail-orders', retailOrderRoutes);
app.use('/api/requirements', requirementRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/negotiations', negotiationRoutes);
app.use('/api/auctions', auctionRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/credit', creditRoutes);
app.use('/api/contracts', supplyContractRoutes);
app.use('/api/addresses', addressRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/logistics', logisticsRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/rates', ratesRoutes);
app.use('/api/schemes', schemesRoutes);
app.use('/api/careers', careerRoutes);
app.use('/api/equipment', equipmentRoutes);
app.use('/api/agri-inputs', agriInputRoutes);
// voiceLimiter is applied INSIDE this router, after authenticate — it keys on
// the user id, which does not exist until auth has run.
app.use('/api/voice', voiceRoutes);

// =============================================================================
// Global Error Handler — MUST be last middleware
// =============================================================================
// Express only routes errors to middleware with 4 parameters (err, req, res, next).
// This catches all errors thrown in routes/controllers/services above.
// Reports 5xx errors to Sentry when SENTRY_DSN is set (instrument.ts), before
// our own handler turns them into a response. A 4xx is the client's mistake
// and is not reported.
if (sentryEnabled) Sentry.setupExpressErrorHandler(app);
app.use(errorHandler);

export default app;
