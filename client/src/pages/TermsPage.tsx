// =============================================================================
// Terms and Conditions — /terms
// =============================================================================
// Public page, no login needed. Razorpay's merchant onboarding expects a live
// site to publish terms alongside the privacy, refund, shipping and contact
// policies, and the sign-in modal has been saying "you agree to our…" with
// nothing on the other end of that sentence.
//
// SAME RULE AS THE PRIVACY POLICY: every clause here describes what the code
// actually does. Where a clause would be a promise the system cannot keep
// today it says so plainly instead — see "Getting paid", which describes
// settlement as manual because releaseFunds only moves a database column and
// paying a seller's bank needs Razorpay Route, which is not built.
//
// COMMERCIAL DECISIONS, NOT CODE, lifted to constants so they can be corrected
// in one edit:
//   COMPANY    — the registered entity, in content/company.ts, which every
//                page that names the company reads.
//   JURISDICTION — courts named in the governing-law clause. CropBid is based
//                in India and operates only in India.
//
// Section 9 promised a 30-minute self-service cancellation window until review
// pointed out there is no cancel path anywhere: not in the consumer UI, not on
// transaction.routes, not in the order state machine. Only an admin refund can
// undo an order. The clause now describes that, and says outright that there is
// no button — a terms page is the last place to invent a right the reader will
// go looking for. If cancellation gets built, rewrite the clause with it.
// =============================================================================

import { CROPBID_CONTACT_DISPLAY } from '../content/support';
import { Link } from 'react-router-dom';
import { ArcMark, ArrowIcon, CBFooter } from './landing/shared';
import { isEmbedded } from '../utils/embedded';
import { SignInLink } from '../components/auth/SignInLink';
import { CompanyDetails } from '../components/CompanyDetails';
import { COMPANY } from '../content/company';
import { GrievanceOfficer } from '../components/GrievanceOfficer';

const UPDATED = '24 December 2026';
const CONTACT = 'info@cropbid.in';

const JURISDICTION = 'Pune, Maharashtra';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ marginTop: 36 }}>
      <h2 className="cb-h2" style={{ marginBottom: 12 }}>{title}</h2>
      <div className="cb-body" style={{ maxWidth: '72ch', display: 'grid', gap: 12 }}>
        {children}
      </div>
    </section>
  );
}

export function TermsPage() {
  // Inside the phone app this page is the document and nothing else.
  const embedded = isEmbedded();
  return (
    <div className="cb-landing rp">
      {/* The website's own nav, dropped inside the app: those links would
          navigate the embedded frame away from the app entirely. */}
      {embedded ? null : (
        <header className="rp-nav">
          <Link to="/" className="wordmark" aria-label="CropBid" style={{ color: 'var(--cb-ink)' }}>
            <ArcMark />
            <span className="wordmark-text">CropBid</span>
          </Link>
          <nav className="rp-nav-links" aria-label="Primary">
            <Link to="/">Marketplace</Link>
            <Link to="/rates">Live rates</Link>
            <Link to="/partner" className="nav-signin">Become a partner</Link>
            <SignInLink className="cb-btn cb-btn-primary">
              <ArrowIcon />
            </SignInLink>
          </nav>
        </header>
      )}

      <main className="rp-main">
        <div className="rp-head">
          <div>
            <span className="cb-chip cb-chip-sage" style={{ marginBottom: 14 }}>
              Terms
            </span>
            <h1 className="cb-h1">Terms and Conditions</h1>
            <p className="cb-body rp-lede">
              The agreement between you and {COMPANY.name} when you use this platform to
              buy or sell. Last updated {UPDATED}.
            </p>
          </div>
        </div>

        <Section title="1. Who these terms are with">
          <p>
            {COMPANY.name} operates this website and the CropBid Android app (together, the
            "platform"). Using the platform, creating an account, listing produce, bidding or
            placing an order means you accept these terms. If you do not accept them, do not
            use the platform.
          </p>
          <CompanyDetails />
          <p>
            <strong>CropBid is based in India and operates only in India.</strong>
          </p>
          <p>
            These terms sit alongside our{' '}
            <Link to="/privacy">Privacy Policy</Link>, which explains what we do with your
            personal data and forms part of this agreement.
          </p>
        </Section>

        <Section title="2. Who can use CropBid">
          <p>
            You must be at least 18 and able to enter a contract under Indian law. You must
            give accurate details and keep them current. Every account needs a mobile number;
            an email address is optional. You sign in with either, so a wrong one can lock you
            out of your account.
          </p>
          <p>
            <strong>Selling is by application.</strong> Farmers, local shops and wholesalers
            submit an application and cannot list produce or trade until we approve it. We may
            ask for more information, and we may decline an application. Approval is a check
            that an applicant is who they say they are; it is not an endorsement of their
            produce, and it is not a guarantee about them.
          </p>
          <p>
            Buying at volume is also by application. Buying as a household is not: anyone with
            a phone number can order for their home.
          </p>
          <p>
            You are responsible for what happens under your account. Tell us at{' '}
            <a href={`mailto:${CONTACT}`}>{CONTACT}</a> if you think someone else is using it.
          </p>
        </Section>

        <Section title="3. What CropBid is, and what it is not">
          <p>
            CropBid is a venue where sellers and buyers find each other and agree a price. The
            contract of sale is between the two of you. We are not the seller, not the buyer,
            and not a party to your trade, with the one exception below.
          </p>
          <p>
            <strong>CropBid Fresh is the exception.</strong> The vegetables, fruit and dairy in
            the Fresh section under the name CropBid Fresh are sold to you by {COMPANY.name}{' '}
            itself. We set the price, buy the goods and deliver them, and we are the seller you
            are contracting with. Anything these terms say about the seller of an order means
            us for a Fresh order.
          </p>
          <p>
            For everything else, the seller and not CropBid is responsible for the produce being what
            the listing says it is: the crop, the variety, the quality grade, the weight, and
            its condition when it is handed over. We publish government mandi rates alongside
            listings as a reference price. They are published data, not our valuation of
            anyone's produce, and not a promise about what anything is worth.
          </p>
        </Section>

        <Section title="4. Listing and selling">
          <p>
            When you list, you confirm that you have the right to sell the produce, that it is
            described accurately, and that you can actually supply the quantity you list. You
            set your own price. You may open a listing to bids, run it as a timed auction, put
            a retail price on it for households, or let an AI agent negotiate inside limits you
            set — the limits are yours and the resulting deal is yours.
          </p>
          <p>
            Accepting a bid sells the quantity in that bid to that buyer, and anything left
            stays on sale. A household buying direct takes only what they ordered, and the rest
            stays on sale until the stock runs out.
          </p>
          <p>
            You must comply with the law that applies to you, including food safety rules and
            any licence your trade requires. Every seller must give us their PAN, local shops
            must hold a valid FSSAI licence, and wholesalers must be registered for GST.
          </p>
        </Section>

        <Section title="5. Buying">
          <p>
            A bid is an offer you are bound to if the seller accepts it. A household order is
            a purchase at the price shown, and is confirmed as soon as you place it.
          </p>
          <p>
            A business applying to buy must give us its PAN. A business that cooks, processes
            or packs food must also hold a valid FSSAI licence, and an exporter an
            Importer-Exporter Code. Households need none of these.
          </p>
          <p>
            Check what you are buying before you commit: quantity, grade, price, and where it
            ships from. Retail prices include the seller's own margin and handling and are not
            the same as the wholesale mandi rate shown elsewhere on the platform.
          </p>
        </Section>

        <Section title="6. Prices, weights and fees">
          <p>
            Sellers set prices, and CropBid sets them for Fresh. Household prices are quoted per
            kilogram, or per litre for milk. Shops and farms sell from 500&nbsp;g upward; Fresh
            comes in the sizes shown on each item. Wholesale lots are quoted in the seller's own
            unit — kilogram, quintal or tonne.
          </p>
          <p>
            <strong>CropBid charges a flat 2% of the value of a settled deal.</strong> Creating
            an account, listing produce and viewing mandi rates are free. The fee is taken from
            the amount held for a deal when it settles, so the seller receives the deal value
            less 2%. Where you book delivery through a logistics partner on the platform, that
            partner's charge is shown before you book and is separate from this fee.
          </p>
          <p>
            <strong>Household delivery.</strong> A household basket is ordered one shop at a
            time, and CropBid Fresh counts as one shop. Delivery is free when a shop's items in your order come to ₹200 or more, and
            costs ₹30 for that shop's order below ₹200. Each shop's order also carries a
            handling fee of ₹10, whatever it comes to. Both charges are shown in your basket
            before you order, are paid with the order, and are kept by CropBid rather than
            passed to the seller. The 2% fee does not apply to Fresh.
          </p>
          <p>
            Weights are as declared by the seller. Fresh produce loses a little weight in
            transit, and small differences between the weight ordered and the weight delivered
            are normal.
          </p>
        </Section>

        <Section title="7. Payment and escrow">
          <p>
            Payments are taken by <strong>Razorpay</strong>. Card and bank details are entered
            on Razorpay's checkout and never reach CropBid's servers.
          </p>
          <p>
            Money you pay for a deal is <strong>held</strong>, not passed straight to the
            seller. It is held until delivery is confirmed. Your payment moves through four
            states, and you can see which one your order is in at any time: awaiting payment,
            held in escrow, released to the seller, or refunded.
          </p>
          <p>
            <strong>How settlement actually happens today.</strong> Marking a deal released or
            refunded records the decision on the platform; the corresponding transfer to a
            seller's bank account or back to a buyer's card is made by us separately, by hand,
            and is not instantaneous. Allow several working days. We would rather say this than
            imply a transfer happens the moment a status changes.
          </p>
        </Section>

        <Section title="8. Delivery">
          <p>
            Household delivery runs in Nagpur and Wardha only for now. The PIN code in the
            delivery address decides whether we deliver there: an order to one we do not serve is
            refused before you pay. You are shown when an order will arrive before you pay for it:
          </p>
          <p>
            <strong>CropBid Fresh</strong> is delivered every morning. An order paid for before
            midnight, Indian time, arrives the next morning. An order paid for after midnight
            goes with the morning after that, whenever it was placed. Each item has a limit on
            how much we take in one day, and it stops being offered once that is reached.
          </p>
          <p>
            <strong>Local shops</strong> already hold the stock near you, so their orders arrive the same
            day. <strong>Farms</strong> pick your order after you place it and send it in
            overnight, for delivery the next morning. Each shop in your basket is a separate
            order and a separate delivery, and the basket says so before you pay.
          </p>
          <p>
            CropBid delivers your order, and the seller never sees your phone, email or
            address. Weather, transport and market conditions can delay fresh produce. If an
            order is going to be late, or you need to reach the seller about anything, call or
            WhatsApp CropBid on {CROPBID_CONTACT_DISPLAY}; we are the point of contact for both
            sides.
          </p>
          <p>
            Wholesale lots are shipped by a carrier CropBid books, and are not covered by the
            two delivery promises above. Who pays for that delivery is a term of each deal,
            agreed before the seller accepts: the seller, the two sides half each, or the
            buyer. The seller sets it on the listing and a buyer may propose different terms
            in their bid. Where the buyer pays some of it, CropBid quotes the delivery first
            and the buyer pays the goods and their share together; the seller's share is
            deducted from their settlement. The platform fee is never charged on delivery.
          </p>
        </Section>

        <Section title="9. Cancellations and refunds">
          <p>
            <strong>Household orders.</strong> You can cancel an order yourself, from that order
            on the website or in the app, until it is marked as on the way, by the shop or, for
            Fresh, by us. Cancelling calls off everything you bought from that shop in that order: it comes as one delivery, so
            it is cancelled as one. Anything you have already paid, the delivery charge included,
            comes back to you.
          </p>
          <p>
            Once it has been marked on the way it can no longer be cancelled, because fresh
            produce put aside for one order cannot always be sold to someone else. If something
            is wrong with it when it arrives, do not confirm the delivery, and tell us.
          </p>
          <p>
            <strong>A shop can cancel too</strong>, and so can we for a Fresh order, up to the
            same point, where it cannot fulfil what you ordered. It has to give a reason, you are shown that reason, and anything
            you paid comes back to you the same way.
          </p>
          <p>
            <strong>If it does not arrive, or arrives wrong.</strong> Do not confirm the
            delivery. Money is only released to a seller after you confirm receipt, so an order
            you never confirm stays held. Report the problem to us within 48 hours of the
            delivery date with photographs where the produce is damaged, short or not what was
            described, and we will look at both sides and decide.
          </p>
          <p>
            <strong>Where we decide in your favour</strong>, the held amount is returned to the
            payment method you used. See section 7 on timing: we make that transfer separately
            and it is not instant.
          </p>
          <p>
            <strong>Wholesale deals.</strong> A bid you have made cannot be withdrawn once the
            seller accepts it. Disputes on accepted lots are handled case by case, and we may
            hold funds while we look into it.
          </p>
          <p>
            Fresh produce is perishable. We cannot offer refunds for a change of mind after
            delivery, or where produce has deteriorated because it was not stored properly
            after it reached you.
          </p>
        </Section>

        <Section title="10. Things you must not do">
          <p>
            Do not list produce you cannot supply or do not have the right to sell. Do not
            misdescribe quality, grade, weight or origin. Do not bid without intending to buy,
            or bid to inflate a price. Do not use another person's account or impersonate
            anyone. Do not attempt to take a trade off the platform to avoid the fee after
            using it to find the other side. Do not scrape, overload, probe or interfere with
            the platform, and do not upload anything unlawful or anyone else's copyrighted
            material.
          </p>
        </Section>

        <Section title="11. What you upload">
          <p>
            You keep ownership of the photographs and descriptions you upload. You give us
            permission to host, resize and display them on the platform so your listing can be
            shown to buyers, and to show them in the record of a completed trade. You confirm
            you have the right to give that permission.
          </p>
          <p>
            We may remove content that breaks these terms or the law.
          </p>
        </Section>

        <Section title="12. Suspension and closing accounts">
          <p>
            We may suspend or close an account that breaks these terms, that we reasonably
            believe is being used fraudulently, or where we are required to by law. A suspended
            account cannot trade. Where it is fair to do so we will tell you why and give you a
            chance to put it right.
          </p>
          <p>
            You can close your own account at any time. Obligations from deals you have already
            struck survive it, and section 8 of the{' '}
            <Link to="/privacy">Privacy Policy</Link> explains what happens to your data.
          </p>
        </Section>

        <Section title="13. Availability">
          <p>
            We work to keep the platform running but do not promise it will be available
            without interruption. Features change, and some depend on outside services —
            government rate data, payments, messaging — that can be unavailable for reasons
            outside our control. Mandi rates are published government figures reproduced as
            they are given to us; where the feed is unavailable the platform shows reference
            prices instead and labels them as such.
          </p>
        </Section>

        <Section title="14. Our responsibility to you">
          <p>
            Where the sale is between you and another user, we are not responsible for the
            quality, safety or legality of their produce, or for a user's failure to do what
            they agreed. For CropBid Fresh we are the seller, so we are responsible to you for
            what we sell and deliver, as any seller is. Our responsibility is to run the platform honestly
            and with reasonable care.
          </p>
          <p>
            Where we are liable to you, our liability for any deal is limited to the fee we
            charged on it, or for a Fresh order to what you paid for it, except where the law does not allow that limit — nothing here
            excludes liability for fraud, for death or personal injury caused by negligence, or
            for anything else that cannot lawfully be excluded. Nothing in these terms affects
            the rights you have as a consumer under Indian law.
          </p>
        </Section>

        <Section title="15. Complaints">
          <p>
            Write to <a href={`mailto:${CONTACT}`}>{CONTACT}</a> with your order or listing
            reference and what went wrong. If that does not settle it, or you would rather go
            straight to the person responsible, contact our Grievance Officer:
          </p>
          <GrievanceOfficer />
        </Section>

        <Section title="16. Governing law">
          <p>
            CropBid operates only in India. These terms are governed by the laws of India, and
            the courts at {JURISDICTION} have exclusive jurisdiction over any dispute arising
            from them.
          </p>
        </Section>

        <Section title="17. Changes to these terms">
          <p>
            We may update these terms as the platform changes. The date at the top of this page
            always says when. Where a change materially affects you we will tell you in the app
            or by message. Continuing to use the platform after a change means you accept it.
          </p>
        </Section>

        <Section title="18. Contact">
          <p>
            Questions about how the platform works are answered on the{' '}
            <Link to="/faq">FAQ</Link>. For anything else, reach us here.
          </p>
          <CompanyDetails />
        </Section>
      </main>

      {embedded ? null : <CBFooter />}
    </div>
  );
}
