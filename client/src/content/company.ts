// =============================================================================
// The company behind CropBid: one place, read by every page that names it
// =============================================================================
// Read by /terms, /privacy, the FAQ ("Who runs CropBid?") and the footer, whose
// line is also what puts these details on the homepage, where company law
// expects a company's website to show them. The app's About screen carries its
// own copy (mobile/src/screens/profile/AboutScreen.tsx); change both together.
//
// The CIN is shown in the footer only, and has to stay there: rule 26 wants it
// on the homepage.
//
// Every detail must match the Certificate of Incorporation. "ME" in the CIN is
// not a typo for "MH": companies registered at ROC Nagpur in 2026 carry it.
// =============================================================================

export const COMPANY = {
  name: 'CROPBID PRIVATE LIMITED',
  cin: 'U46101ME2026PTC477847',
  address: 'House No 806, Ward No 5, Pipri Meghe, Wardha, Maharashtra - 442001, India',
  email: 'info@cropbid.in',
} as const;
