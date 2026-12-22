import { config } from '../config';

// Whether this server can take money at all: both Razorpay keys are set.
//
// Served to the clients (GET /browse/retail-rules, GET /wallet) so the app
// never offers a payment that cannot start. Without it a basket was placed,
// which takes the shop's stock, and only then did the payment fail, leaving an
// order nobody could pay for. Connecting the gateway turns it on with no app
// release.
export function paymentsEnabled(): boolean {
  return Boolean(config.razorpay.keyId && config.razorpay.keySecret);
}
