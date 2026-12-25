// =============================================================================
// Delete your account — /delete-account
// =============================================================================
// Public, no login needed. Google Play requires a web address where somebody
// can ask for their account to be deleted without the app installed, and this
// URL is the one given in the Data safety form, so it must not move or go
// behind a login. The page has to name the app and put the way to ask up front.
//
// EVERY LINE IS WHAT authService.deleteAccount DOES. What is kept, and what
// blocks a delete, change here in the same PR as they change there, along with
// the "Deleting your account" section of /privacy.
// =============================================================================

import { Link } from 'react-router-dom';
import { ArcMark, ArrowIcon, CBFooter } from './landing/shared';
import { SignInLink } from '../components/auth/SignInLink';

const CONTACT = 'info@cropbid.in';
const MAILTO = `mailto:${CONTACT}?subject=${encodeURIComponent('Delete my CropBid account')}&body=${encodeURIComponent(
  'Please delete my CropBid account.\n\nMobile number or email on the account: ',
)}`;

export function DeleteAccountPage() {
  return (
    <div className="cb-landing rp">
      <header className="rp-nav">
        <Link to="/" className="wordmark" aria-label="CropBid" style={{ color: 'var(--cb-ink)' }}>
          <ArcMark />
          <span className="wordmark-text">CropBid</span>
        </Link>
        <nav className="rp-nav-links" aria-label="Primary">
          <Link to="/">Marketplace</Link>
          <Link to="/privacy">Privacy</Link>
          <SignInLink className="cb-btn cb-btn-primary">
            <ArrowIcon />
          </SignInLink>
        </nav>
      </header>

      <main className="rp-main" style={{ maxWidth: 760 }}>
        <div className="rp-head">
          <div>
            <h1 className="cb-h1">Delete your CropBid account</h1>
            <p className="cb-body rp-lede">
              For the CropBid app and cropbid.in, which share one account. There is no charge, and
              you do not need the app installed.
            </p>
          </div>
        </div>

        <section style={{ marginTop: 32 }}>
          <h2 className="cb-h2" style={{ marginBottom: 12 }}>Ask us to delete it</h2>
          <p className="cb-body" style={{ marginBottom: 14 }}>
            Email us with the mobile number or email on your account. We will check the account is
            yours before we delete it, and answer within 30 days.
          </p>
          <a href={MAILTO} className="cb-btn cb-btn-primary">Email {CONTACT}</a>
        </section>

        <section style={{ marginTop: 40 }}>
          <h2 className="cb-h2" style={{ marginBottom: 12 }}>Or delete it yourself</h2>
          <ul className="cb-body" style={{ paddingLeft: 20, listStyle: 'disc' }}>
            <li><strong>In the app:</strong> open your profile (the You tab), scroll to the bottom and choose Delete account.</li>
            <li><strong>On the website:</strong> sign in, open Settings and choose Delete my account.</li>
          </ul>
          <p className="cb-body" style={{ marginTop: 12 }}>
            Both ask for your password. If you have never set one, set it first in Settings, or
            email us.
          </p>
        </section>

        <section style={{ marginTop: 40 }}>
          <h2 className="cb-h2" style={{ marginBottom: 12 }}>What is deleted, and what is kept</h2>
          <p className="cb-body" style={{ marginBottom: 12 }}>
            If your account has no deals and no wallet history, the account and its data are
            deleted outright.
          </p>
          <p className="cb-body" style={{ marginBottom: 12 }}>
            If it has either, we keep the deal and payment records, because tax law and the other
            side of a deal need them. We remove your name, phone number, email, addresses and any exact spot saved with them, photo,
            licence numbers, bank details and your phone's notification address from the account,
            and it can no longer be signed in to.
          </p>
          <p className="cb-body">
            WhatsApp chats with us are kept separately. Ask us to delete them and we will. More is
            in our <Link to="/privacy" style={{ textDecoration: 'underline' }}>privacy policy</Link>.
          </p>
        </section>

        <section style={{ marginTop: 40 }}>
          <h2 className="cb-h2" style={{ marginBottom: 12 }}>What has to be settled first</h2>
          <p className="cb-body">
            An account cannot be deleted while a deal is unpaid or its money is still held, while a
            supply contract is proposed or running, or while there are credits in the wallet. If
            that is holding you up, email us and we will help you settle it.
          </p>
        </section>
      </main>

      <CBFooter />
    </div>
  );
}
