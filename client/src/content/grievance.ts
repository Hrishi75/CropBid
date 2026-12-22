// =============================================================================
// The Grievance Officer: one place, read by /privacy and /terms
// =============================================================================
// The IT (Intermediary Guidelines) Rules 2021 and the Consumer Protection
// (E-Commerce) Rules 2020 both require a marketplace to publish the name and
// contact details of a grievance officer; the DPDP Rules require the contact of
// someone who can answer questions about personal data. This is that person.
//
// The time limits are the stricter of the two marketplace rules (IT Rules: 24
// hours to acknowledge, 15 days to resolve), which also meets the e-commerce
// rules' 48 hours and one month. They are a published promise: ops must keep
// them. The app's Help screen carries its own copy of these details
// (mobile/src/screens/profile/HelpScreen.tsx); change both together.
// =============================================================================

import { COMPANY } from './company';
import { CROPBID_CONTACT_DISPLAY, CROPBID_TEL_HREF } from './support';

export const GRIEVANCE_OFFICER = {
  name: 'Hrishikesh Borkar',
  designation: 'Grievance Officer',
  email: COMPANY.email,
  phoneDisplay: CROPBID_CONTACT_DISPLAY,
  phoneHref: CROPBID_TEL_HREF,
  acknowledgeWithin: '24 hours',
  resolveWithin: '15 days',
} as const;
