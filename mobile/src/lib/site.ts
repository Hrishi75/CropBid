/**
 * The website the app opens pages from.
 *
 * Overridable the same way `EXPO_PUBLIC_API_URL` is, so a page change can be
 * tested with the app before it deploys (`npm run dev -- --port 5199`).
 * Defaults to production.
 */
export const SITE = process.env.EXPO_PUBLIC_SITE_URL || 'https://cropbid.in';
