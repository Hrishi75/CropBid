// The company's details as /privacy and /terms show them. One component so the
// two pages cannot drift; the details are in content/company.ts. No CIN here:
// it is shown in the footer only.
import { COMPANY } from '../content/company';
import { CROPBID_CONTACT_DISPLAY, CROPBID_TEL_HREF } from '../content/support';

export function CompanyDetails() {
  return (
    <p>
      <strong>{COMPANY.name}</strong>
      <br />
      Registered office: {COMPANY.address}
      <br />
      Phone: <a href={CROPBID_TEL_HREF}>{CROPBID_CONTACT_DISPLAY}</a>
      <br />
      Email: <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>
    </p>
  );
}
