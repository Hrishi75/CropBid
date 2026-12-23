// =============================================================================
// AdminOffers: send a message to the phones of people who asked for offers
// =============================================================================
// Write it, pick who gets it, see how many phones that is, and confirm. It goes
// only to people who turned "Offers and new shops" on in the app. The server
// holds every rule (offerBroadcast.service): who counts, the length, and the
// weekly limit. This page shows its answers and keeps no copy of the numbers.
// =============================================================================

import { useEffect, useRef, useState } from 'react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import api from '../../lib/axios';
import toast from 'react-hot-toast';

type Audience = 'EVERYONE' | 'SHOPPERS' | 'FARMS' | 'SHOPS' | 'WHOLESALERS' | 'BUYERS';

interface Sent {
  id: string;
  title: string;
  message: string;
  audience: Audience;
  city: string | null;
  recipients: number;
  createdAt: string;
}

interface Page {
  sent: Sent[];
  reach: Record<string, number>;
  cities: string[];
  maxPerWeek: number;
}

const AUDIENCE_LABEL: Record<Audience, string> = {
  EVERYONE: 'Everyone',
  SHOPPERS: 'Shoppers',
  FARMS: 'Farmers',
  SHOPS: 'Local shops',
  WHOLESALERS: 'Wholesalers',
  BUYERS: 'Business buyers',
};

// Mirrors the server's schema, which refuses anything longer.
const TITLE_MAX = 60;
const MESSAGE_MAX = 180;

const phones = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'phone' : 'phones'}`;
const who = (audience: Audience, city: string | null) =>
  city ? `${AUDIENCE_LABEL[audience]} in ${city}` : AUDIENCE_LABEL[audience];

export function AdminOffers() {
  const [page, setPage] = useState<Page | null>(null);
  const [failed, setFailed] = useState(false);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  // One value for both, "SHOPPERS" or "SHOPPERS:Nagpur", the key the server
  // counts each group under.
  const [target, setTarget] = useState('SHOPPERS');
  const [asking, setAsking] = useState(false);
  const sendingRef = useRef(false);
  const [sending, setSending] = useState(false);

  async function load() {
    try {
      const res = await api.get('/admin/offers');
      setPage(res.data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  useEffect(() => { load(); }, []);

  const [audience, city = null] = target.split(':') as [Audience, string?];
  const reach = page?.reach[target] ?? 0;
  const ready = title.trim() !== '' && message.trim() !== '' && reach > 0;

  // Any change to what would be sent takes the question back, so "Yes, send"
  // is always about the message on screen.
  const change = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    setAsking(false);
    set(e.target.value);
  };

  async function send() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const res = await api.post('/admin/offers', { title, message, audience, city });
      toast.success(`Sent to ${phones(res.data.offer.recipients)}`);
      setTitle('');
      setMessage('');
      await load();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not send');
    } finally {
      sendingRef.current = false;
      setSending(false);
      setAsking(false);
    }
  }

  return (
    <DashboardLayout>
      <div className="cb-section-head">
        <div>
          <div className="cb-page-eyebrow">App offers</div>
          <h1 className="cb-page-title" style={{ marginTop: 12 }}>
            Offers and news<br />
            <span className="cb-italic">on people's phones.</span>
          </h1>
          <p className="cb-small" style={{ marginTop: 10, maxWidth: 640, color: 'var(--cb-ink-2)' }}>
            Goes only to people who turned on &ldquo;Offers and new shops&rdquo; in the app.
            {page && ` Nobody can be sent more than ${page.maxPerWeek} a week.`} Order updates are
            separate and go out by themselves. Say only what is true today: a price, a new shop, fresh stock.
          </p>
        </div>
      </div>

      {failed ? (
        <div className="cb-card" style={{ padding: 40, textAlign: 'center' }}>
          <span className="cb-tiny">This page could not be loaded. Refresh to try again.</span>
        </div>
      ) : !page ? (
        <div className="cb-card" style={{ padding: 40, textAlign: 'center' }}><span className="cb-tiny">Loading…</span></div>
      ) : (
        <>
          <form
            className="cb-card"
            style={{ padding: 20, marginBottom: 20 }}
            onSubmit={(e) => { e.preventDefault(); if (ready) setAsking(true); }}
          >
            <fieldset disabled={sending} style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 14, maxWidth: 640 }}>
              <label style={{ display: 'grid', gap: 4 }}>
                <span className="cb-mono cb-tiny" style={{ color: 'var(--cb-ink-3)' }}>WHO GETS IT</span>
                <select className="cb-input" value={target} onChange={change(setTarget)}>
                  {(Object.keys(AUDIENCE_LABEL) as Audience[]).flatMap((a) => [
                    <option key={a} value={a}>{AUDIENCE_LABEL[a]} · {phones(page.reach[a] ?? 0)}</option>,
                    ...(a === 'SHOPPERS'
                      ? page.cities.map((c) => (
                          <option key={c} value={`${a}:${c}`}>{who(a, c)} · {phones(page.reach[`${a}:${c}`] ?? 0)}</option>
                        ))
                      : []),
                  ])}
                </select>
              </label>
              <label style={{ display: 'grid', gap: 4 }}>
                <span className="cb-mono cb-tiny" style={{ color: 'var(--cb-ink-3)' }}>TITLE · {title.length}/{TITLE_MAX}</span>
                <input className="cb-input" value={title} onChange={change(setTitle)} maxLength={TITLE_MAX}
                  placeholder="e.g. A new shop has opened in Nagpur" />
              </label>
              <label style={{ display: 'grid', gap: 4 }}>
                <span className="cb-mono cb-tiny" style={{ color: 'var(--cb-ink-3)' }}>MESSAGE · {message.length}/{MESSAGE_MAX}</span>
                <textarea className="cb-input" style={{ minHeight: 80 }} value={message} onChange={change(setMessage)}
                  maxLength={MESSAGE_MAX} placeholder="e.g. Fresh vegetables, delivered today. Free delivery from ₹200." />
              </label>

              {asking ? (
                <div role="alert" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
                  <span className="cb-small">
                    Send to <strong>{phones(reach)}</strong> ({who(audience, city)})? It cannot be taken back.
                  </span>
                  <button type="button" className="cb-btn cb-btn-primary" onClick={send} disabled={sending}>
                    {sending ? 'Sending…' : 'Yes, send'}
                  </button>
                  <button type="button" className="cb-btn cb-btn-link" onClick={() => setAsking(false)}>No</button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
                  <button type="submit" className="cb-btn cb-btn-primary" disabled={!ready}>Send</button>
                  {reach === 0 && (
                    <span className="cb-small" style={{ color: 'var(--cb-ink-2)' }}>
                      Nobody in this group has turned offers on yet.
                    </span>
                  )}
                </div>
              )}
            </fieldset>
          </form>

          <div className="cb-card" style={{ padding: 0 }}>
            {page.sent.length === 0 ? (
              <div style={{ padding: 40, textAlign: 'center' }}><span className="cb-tiny">Nothing sent yet.</span></div>
            ) : page.sent.map((s, n) => (
              <div key={s.id} style={{ padding: '16px 20px', borderBottom: n === page.sent.length - 1 ? 'none' : '1px solid var(--cb-line)' }}>
                <div style={{ fontWeight: 500, marginBottom: 4 }}>{s.title}</div>
                <div className="cb-small" style={{ color: 'var(--cb-ink-2)', whiteSpace: 'pre-wrap' }}>{s.message}</div>
                <div className="cb-mono cb-tiny" style={{ marginTop: 6, color: 'var(--cb-ink-3)' }}>
                  {who(s.audience, s.city)} · {phones(s.recipients)} · {new Date(s.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </DashboardLayout>
  );
}
