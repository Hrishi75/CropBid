// =============================================================================
// Privacy Policy — /privacy
// =============================================================================
// Public page, no login needed. Google Play's Data Safety declaration requires
// a publicly reachable privacy policy URL, and this is it — so the contents
// have to match what the code actually does, not generic boilerplate. Every
// claim below is traceable: the field lists come from prisma/schema.prisma, the
// deletion behaviour from authService.deleteAccount, and the "what the other
// side sees" section from the farmer-PII fixes in #72/#73/#74.
//
// If you change what the app collects, change this page in the same PR. That
// rule was already here and had been broken twice: browser storage and the
// page-view counter were both live and undisclosed, and household orders had begun
// handing a delivery address to a seller with only the bidding case written up.
//
// The third-party list is the one most likely to rot. It is keyed to
// server/src/config/index.ts — anything there that takes an API key and sees
// user data belongs in "Who we share it with".
// =============================================================================

import { CROPBID_CONTACT_DISPLAY } from '../content/support';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArcMark, ArrowIcon, CBFooter } from './landing/shared';
import { isEmbedded } from '../utils/embedded';
import { SignInLink } from '../components/auth/SignInLink';
import { CompanyDetails } from '../components/CompanyDetails';
import { COMPANY } from '../content/company';
import { GrievanceOfficer } from '../components/GrievanceOfficer';

const UPDATED = '26 December 2026';
const CONTACT = 'info@cropbid.in';

function Section({ title, id, children }: { title: string; id?: string; children: React.ReactNode }) {
  return (
    <section id={id} style={{ marginTop: 36, scrollMarginTop: 24 }}>
      <h2 className="cb-h2" style={{ marginBottom: 12 }}>{title}</h2>
      <div className="cb-body" style={{ maxWidth: '72ch', display: 'grid', gap: 12 }}>
        {children}
      </div>
    </section>
  );
}

export function PrivacyPolicyPage() {
  // Inside the phone app this page is the document and nothing else.
  const embedded = isEmbedded();
  // The browser jumps to #cookies by itself only on a full document load. The
  // cookie notice links here from inside the app, where the URL changes without
  // one, so the jump has to be done by hand or the link lands at the top of a
  // long policy and looks broken.
  //
  // behavior: 'instant' overrides the `scroll-behavior: smooth` this page
  // inherits from html. Two reasons: someone who followed a link to one named
  // section wants to BE there, not watch 1,500px of policy scroll past; and the
  // smooth animation is cancellable, so a browser that interrupts it leaves the
  // reader stranded a few pixels from the top with no idea why.
  // `key` is in the deps alongside `hash`, and it is doing real work. The notice
  // stays on screen until it is dismissed, including on this page, so a reader
  // can follow its link, scroll away, and click the same link again. That is a
  // fresh navigation with a fresh key but an identical '#cookies' hash, and on
  // `hash` alone the effect would not rerun and the link would do nothing.
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [hash, key]);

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
              Privacy
            </span>
            <h1 className="cb-h1">Privacy Policy</h1>
            <p className="cb-body rp-lede">
              What CropBid collects, why we need it, who else can see it, and how to get it
              deleted. Last updated {UPDATED}.
            </p>
          </div>
        </div>

        <Section title="Who we are">
          <p>
            CropBid is an agricultural marketplace that connects farmers directly with buyers,
            and it also sells vegetables, fruit and dairy to households itself, as CropBid Fresh.
            This policy covers the CropBid website and the CropBid Android app.
          </p>
          <p>
            <strong>CropBid is based in India and operates only in India.</strong> It is run by{' '}
            {COMPANY.name}, which is responsible for the personal data described here. The{' '}
            <Link to="/terms">Terms and Conditions</Link> set out the rest of the agreement
            between us.
          </p>
          <CompanyDetails />
        </Section>

        <Section title="What we collect">
          <p>
            <strong>Account details.</strong> Your name, your mobile number, an email address if
            you give one, and a password if you set one. Every account has a mobile number; the
            email is optional, since many farmers do not have one. If your account has no number,
            we ask you for one before you carry on, so we can reach you about an order and support
            can find your account. Your password is stored
            only as a bcrypt hash; nobody at CropBid can read it. We also hold the sign-in
            tokens that keep you logged in, and, briefly, a hashed one-time code when you sign
            in by phone or reset a password.
          </p>
          <p>
            <strong>If you sign in with Google.</strong> Google tells us your name, your email
            address and an id for your Google account, which is how we recognise you next time.
            We never see your Google password or anything else in your Google account. If the
            email Google gives us already belongs to a CropBid account, signing in with Google
            opens that account, because Google has confirmed the address is yours. Any password
            set on that account before is removed, since we cannot tell who chose it; you can
            set a new one with Forgot password. Google does not give us a phone number, so we ask
            you for one, as above.
          </p>
          <p>
            <strong>Profile details.</strong> Your role (farmer, buyer or consumer), city,
            country, preferred language and currency, a profile photo if you upload one, and a
            trust score calculated from your completed deals.
          </p>
          <p>
            <strong>If you apply to sell,</strong> we collect what the application asks for and
            what your trade requires: whether you are a farmer, a local shop or a wholesaler,
            your business or shop name and type, your address, your state, farm size and crops
            grown, your PAN, an FSSAI licence number for a shop, a GSTIN, an APMC licence, an
            FPO name, organic certification details, a farm&rsquo;s Farmer ID from the
            government farmer registry (AgriStack) if you choose to give it, and minimum order
            value and lead time for a wholesaler. We keep the outcome of the review and any note
            the reviewer wrote. We ask every seller for a PAN because tax law requires the tax
            on sales made through a marketplace to be reported against the seller&rsquo;s PAN.
            A Farmer ID is optional: our reviewers use it to match a farm to its land records,
            by hand. We do not ask for your Aadhaar number.
          </p>
          <p>
            <strong>If you sell, we ask where to pay you:</strong> a UPI id, or the name on your
            bank account with its account number and IFSC code. You can apply without them and
            add them later, but we cannot send you money for a sale until they are there.{' '}
            <strong>Buyers never see them.</strong> When you look at your own details we show
            them back to you partly hidden, as the last four digits, so they cannot be read off
            your screen. The only people who see them in full are CropBid staff making a
            payment to you, and every time one of them looks we record who looked, whose
            account it was, and when.
          </p>
          <p>
            <strong>If you apply to buy at volume,</strong> we collect your company name and
            type, country, your business PAN, a GSTIN if you give one, an FSSAI licence number
            if your business cooks, processes or packs food, an Importer-Exporter Code if you
            export, and annual procurement volume, and the outcome of that review.
          </p>
          <p>
            <strong>Trading activity.</strong> The listings you create, the photographs on
            them, bids you place or receive, counter-offers and negotiation messages, auctions
            you take part in, any limits you set for the AI helper while it was open, whether
            you asked us to tell you when it is ready, buyer requirements you post, offers you make against them, equipment enquiries, and the
            record of every completed deal.
          </p>
          <p>
            <strong>Orders and delivery.</strong> What you ordered, from whom, the amount, and
            the delivery address and contact phone number you enter at checkout. Delivery and
            payment status is tracked through the life of the order, and shipment details where
            a logistics partner is booked.
          </p>
          <p>
            <strong>The exact spot of your delivery address, if you save it.</strong> At checkout
            or in your saved addresses you can press &ldquo;I&rsquo;m at this address now, save the
            exact spot&rdquo;. Your phone or browser asks you first, then gives us its precise
            position once, at that moment. We keep it with that address and with each order
            delivered there, so that we can find your door. We do not follow you: we never read
            your position at any other time or in the background. It is optional, you can see it
            on a map and remove it, and the address you typed is enough to order.
          </p>
          <p>
            <strong>Voice recordings: none at the moment.</strong> Speaking to fill in a listing
            or a request is switched off, so we do not use your microphone. While it was open,
            the clip went to our speech provider to be turned into text, the text is what we
            kept, and we did not build a voice profile. We will update this page before it
            opens again.
          </p>
          <p>
            <strong>Images you upload.</strong> Listing photographs and profile pictures are
            compressed and stored with our image host. Anything you photograph for a listing
            becomes publicly visible on that listing, so take care not to include documents,
            faces or anything else you did not mean to publish.
          </p>
          <p>
            <strong>Payment information.</strong> Payments are processed by Razorpay. Card and
            bank credentials are entered on Razorpay's checkout and never reach CropBid's
            servers — we store only the Razorpay order and payment reference for the
            transaction.
          </p>
          <p>
            <strong>Notifications on your phone.</strong> If you turn them on in the Android
            app, we keep the address Google and Expo give that phone so we can send to it, which
            kinds you want, and the date you said yes to offers. Nothing is sent until you turn
            them on. We delete the address when you sign out on that phone.
          </p>
          <p>
            <strong>Where you are, if you press &ldquo;Use my location&rdquo;.</strong> Your phone
            or browser asks you first. In the Android app, your phone then looks up the PIN code
            you are near, using Google&rsquo;s service on the phone, to see whether we deliver
            there. On the website, your browser compares your location with the cities we serve.
            Either way, the city you go on to shop in is all CropBid is told: this location and
            that PIN code are not sent to us and we do not keep them. For this the app asks for
            your approximate location only. You can say no, and type your PIN code or pick the
            city from the list instead.
          </p>
          <p>
            <strong>Technical data.</strong> Standard server logs, and an internal audit log of
            significant account actions (for example account deletion) used for security and
            dispute resolution.
          </p>
        </Section>

        <Section title="Cookies and browser storage" id="cookies">
          <p>
            Everything in this section is on your own device, not on our servers, and clearing
            your browser data removes all of it. None of it is optional, because none of it is
            advertising: the site cannot do its job without it, which is why the notice you
            see when you arrive tells you about it rather than asking you to choose.
          </p>
          <p>
            <strong>One cookie.</strong> Signing in sets a single cookie named{' '}
            <code>refreshToken</code>. It keeps you signed in as you move between pages, is
            marked httpOnly so no script on the page can read it, is sent only to our
            sign-in endpoints, and expires shortly after a period of inactivity. Signing out
            deletes it. If you never sign in, we set no cookies at all.
          </p>
          <p>
            <strong>Browser storage.</strong> Your shopping basket, your chosen delivery city,
            your language, a marker that this browser has been signed in before, whether you
            have already dismissed the notice about this page, and the timestamps that drive
            the idle sign-out are kept in your browser's own local and session storage. That is
            what lets a basket survive a reload and saves you being signed out on every visit.
          </p>
          <p>
            <strong>No tracking cookies.</strong> We run no advertising, retargeting or
            social-media trackers, and nothing here follows you to other websites or builds a
            profile of you. The website uses Cloudflare Web Analytics to count page views and see which
            pages are used; it is privacy-focused and cookie-free, and we use it only to know
            which parts of the site are worth improving.
          </p>
          <p>
            If we ever add anything optional, we will ask for your consent first and give you a
            way to change your answer, rather than quietly adding it to this list.
          </p>
        </Section>

        <Section title="What the other side of a trade can see">
          <p>
            <strong>Your name, and nothing else that identifies or reaches you.</strong> When
            you list a crop, bid, post a request or buy, the other side sees your name and the
            details of the listing, bid or order. They never see your phone number, email
            address, delivery or home address, or your company or firm name, before payment
            or after. A household shop's name is shown to shoppers, because that is the shop.
          </p>
          <p>
            <strong>CropBid is the point of contact for both sides and does the delivery.</strong>{' '}
            If you need to reach the other side, call or WhatsApp us on {CROPBID_CONTACT_DISPLAY}
            and we pass it on. Messages you write to the other side may not contain a phone
            number, email address or chat link.
          </p>
          <p>
            When you order from CropBid Fresh we are the seller, so our staff see your name,
            phone number and address to pack and deliver the order. We use your address and
            phone only to deliver your order and to reach you about it, and the delivery partner we book is given what it needs to do that.
          </p>
          <p>
            If you saved the exact spot of your address, our staff and whoever delivers your order
            see that too. A shop you order from never does.
          </p>
        </Section>

        <Section title="Why we collect it">
          <p>
            To create and secure your account, to show your listings to the right buyers, to
            run bidding and negotiation, to process payments and arrange delivery, to send you
            notifications about your trades, and to detect and prevent abuse of the platform.
          </p>
          <p>
            <strong>Offers and news from CropBid</strong> go to your phone only if you turn on
            &ldquo;Offers and new shops&rdquo; in the app. It is off until you do, and you can
            turn it off again in the app at any time. To choose who gets a message we use only
            your city and whether you shop, sell or buy in bulk.
          </p>
          <p>
            We do not sell your personal data, and we do not use it for anyone else's
            advertising.
          </p>
        </Section>

        <Section title="Who we share it with">
          <p>
            We do not sell your personal data and we do not share it for anyone else's
            advertising. The full list of who else touches it:
          </p>
          <p>
            <strong>Other CropBid users</strong> — limited to what the section above describes.
          </p>
          <p>
            <strong>Razorpay</strong> (payments) — the amount, an order reference and the
            contact details their checkout asks for. Card and bank credentials are entered on
            Razorpay's own checkout and never reach us.
          </p>
          <p>
            <strong>Logistics partners</strong> — where you book delivery through the platform,
            the pickup and delivery details needed for that shipment.
          </p>
          <p>
            <strong>Google (sign-in)</strong>: only if you choose to continue with Google,
            Google learns that you are signing in to CropBid, under Google's own privacy policy.
          </p>
          <p>
            <strong>Google (location)</strong>: only if you press &ldquo;Use my location&rdquo; in
            the Android app, your phone sends Google your location to find the PIN code, under
            Google&rsquo;s own privacy policy. It is approximate, unless you have already allowed
            the app your precise location to save the spot of an address.
          </p>
          <p>
            <strong>Google Maps</strong>: if you saved the exact spot of your address, that spot is
            opened in Google Maps when you press &ldquo;See it on the map&rdquo; and when we look
            up the way to you. We send Google the map position only, not your name, phone number or
            the address you typed.
          </p>
          <p>
            <strong>Expo and Google (Firebase)</strong>: if you turn on notifications in the
            Android app, they carry each one to your phone. They receive that phone's address
            and what the notification says, which can include a name, a crop or an amount.
          </p>
          <p>
            <strong>Meta (WhatsApp)</strong> — your phone number and a one-time code, to
            deliver your sign-in code. If we cannot reach you there we send the code by email
            instead, through our email provider.
            If you message us on WhatsApp, the conversation is carried by WhatsApp, and we
            see your number, your WhatsApp name and what you send, which we use only to
            answer you. The chat stays on our support phone until we delete it, and we delete
            it when you ask. Deleting your CropBid account does not remove it on its own, so
            ask us at the same time.
          </p>
          <p>
            <strong>Sarvam AI</strong> (translation) — the text of a listing or requirement you
            post, so that it can be read in Hindi and Marathi. It gets no voice recordings while
            speaking to fill in a form is switched off.
          </p>
          <p>
            <strong>Google (Gemini)</strong> — nothing at the moment. The AI helper and
            speaking to fill in a form run on it, and both are switched off. While they were
            open, it got the listing and bid details of a negotiation, and the text of what was
            said, for people who used them.
          </p>
          <p>
            <strong>Cloudinary</strong> (image hosting) — the photographs you upload.
          </p>
          <p>
            <strong>Our infrastructure providers</strong> — Cloudflare (website), Amazon Web
            Services (application server) and Neon (database) host the platform on our behalf,
            and Cloudflare Web Analytics counts page views as described above.
          </p>
          <p>
            <strong>data.gov.in</strong> supplies the government mandi rates we display. We
            request published price data and send them nothing about you.
          </p>
          <p>
            We may also disclose information where the law requires it, or to protect the
            safety and rights of our users. If CropBid is ever acquired or merged, account data
            may transfer with the business, and we will tell you before that happens.
          </p>
        </Section>

        <Section title="Where your data is held">
          <p>
            CropBid itself operates only in India. Some of the providers we rely on to run the
            platform — hosting, image storage, messaging, notifications — are international companies that may
            store or process data on servers outside India, including in the United States and
            Europe. Where that happens we rely on the provider's contractual data-protection
            commitments. Payments are processed by Razorpay in India.
          </p>
        </Section>

        <Section title="Your rights over your data">
          <p>
            You can see and correct most of your details yourself in Settings. Beyond that, you
            can ask us to give you a copy of the personal data we hold about you, correct
            anything that is wrong or incomplete, delete your account and data as described
            below, or tell us you object to a particular use of it. You can also nominate
            someone to exercise these rights on your behalf if you are unable to.
          </p>
          <p>
            Write to <a href={`mailto:${CONTACT}`}>{CONTACT}</a> and we will respond within 30
            days. There is no charge. If you are not satisfied with how we handle a request you
            can complain to the Data Protection Board of India.
          </p>
        </Section>

        <Section title="How long we keep it">
          <p>
            We keep your account data for as long as your account is open. Completed
            transaction records are retained after that where we need them for tax, accounting
            and dispute-resolution purposes — Indian tax law expects business records to be
            kept for several years, and the other party to a settled deal has an interest in
            them that outlives your account.
          </p>
          <p>
            Shorter-lived items expire on their own: a sign-in code lasts a few minutes, a
            password-reset link one hour, and a sign-in session ends when you log out or after
            a period of inactivity. Notifications and uploaded images are removed with the
            listing or account they belong to.
          </p>
        </Section>

        <Section title="Deleting your account">
          <p>
            You can delete your account from Settings, or ask us to from{' '}
            <Link to="/delete-account">the account deletion page</Link>. If you have no settled
            trades, your account and its data are deleted outright.
          </p>
          <p>
            If you do have settled trades, we cannot erase the record of a completed
            transaction the other party is also entitled to. In that case we anonymise your
            account instead: your name, phone number, location, profile photo and bank details
            are removed, with your saved addresses and any exact spot kept with them or with an order, your login is permanently disabled, and the transaction survives with
            no personal details attached. Uploaded images that are no longer referenced are
            deleted.
          </p>
          <p>
            You can also ask us to access or correct your data by writing to{' '}
            <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
          </p>
        </Section>

        <Section title="How we protect it">
          <p>
            Passwords are hashed with bcrypt. Password-reset links are stored only as a hash,
            expire after one hour, and can be used once. Sessions use short-lived access tokens
            with refresh tokens that are invalidated on logout. All traffic is served over
            HTTPS. Repeated failed sign-in attempts are rate limited per account.
          </p>
          <p>
            No system is perfectly secure, but if we ever discover a breach affecting your
            personal data we will tell you.
          </p>
        </Section>

        <Section title="Children">
          <p>
            CropBid is not intended for anyone under 18, and we do not knowingly collect data
            from children.
          </p>
        </Section>

        <Section title="Changes to this policy">
          <p>
            If we change what we collect or how we use it, we will update this page and change
            the date at the top. Significant changes will also be notified in the app.
          </p>
        </Section>

        <Section title="Contact and complaints">
          <p>
            Questions about this policy, or about your data, go to{' '}
            <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
          </p>
        </Section>

        <Section title="Grievance Officer" id="grievance">
          <p>
            If you have a complaint about how we handle your personal data, or about anything
            else on CropBid, you can take it straight to our Grievance Officer:
          </p>
          <GrievanceOfficer />
        </Section>

        <p className="cb-small rp-foot" style={{ marginTop: 40 }}>
          This policy describes how CropBid handles personal data. It does not limit any rights
          you have under applicable law, including India's Digital Personal Data Protection
          Act, 2023.
        </p>
      </main>

      {embedded ? null : <CBFooter />}
    </div>
  );
}
