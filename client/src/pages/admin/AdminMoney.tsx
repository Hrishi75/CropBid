// =============================================================================
// AdminMoney: the money somebody has to deal with by hand
// =============================================================================
// Two queues from services/money.service.ts:
//
//   PAYMENTS TO CHECK  money that arrived and paid for nothing, or only part of
//                      what it covered. Whoever deals with it says what they
//                      did, usually the refund reference.
//   SELLERS TO PAY     finished sales with no seller payment recorded. "Released"
//                      means the seller is due, never that they were paid.
//
// NOTHING ON THIS PAGE MOVES MONEY, and it says so twice, because a button that
// reads as "pay" is one a person presses instead of going to the bank. Sales
// finished before this page existed are listed too and may already have been
// paid, so it says to check the bank first.
//
// No account numbers here: those are read one seller at a time in Partners,
// where every read is logged.
// =============================================================================

import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import api from '../../lib/axios';
import { LoadFailed } from './LoadFailed';

type IssueKind = 'UNKNOWN_ORDER' | 'DUPLICATE' | 'ORDER_CLOSED' | 'WRONG_AMOUNT';

interface PaymentIssue {
  id: string;
  issue: IssueKind;
  paymentAccount: string;
  providerPaymentId: string;
  // Whole paise, as text: the server's numbers can be past what a JSON number
  // holds exactly.
  amountPaise: string;
  issueAmountPaise: string;
  currency: string;
  transactionId: string | null;
  forWhat: string;
  payerName: string | null;
  createdAt: string;
}

interface SellerToPay {
  transactionId: string;
  cropName: string;
  sellerName: string;
  hasPayoutDetails: boolean;
  isShopOrder: boolean;
  currency: string;
  goods: number;
  platformFee: number;
  due: number;
  freightMissing: boolean;
  createdAt: string;
}

interface Pagination { page: number; total: number; totalPages: number }

type Queue = 'issues' | 'sellers';

const ISSUE: Record<IssueKind, { label: string; advice: string }> = {
  DUPLICATE: { label: 'PAID TWICE', advice: 'Already paid for. This money normally goes back to the payer.' },
  ORDER_CLOSED: { label: 'ORDER CLOSED', advice: 'What it was for had been closed. This money normally goes back to the payer.' },
  WRONG_AMOUNT: { label: 'WRONG AMOUNT', advice: 'Not the amount or currency we asked for, so nothing was marked paid.' },
  UNKNOWN_ORDER: { label: 'NOT KNOWN', advice: 'We cannot tell what this was for. Find it with the payment provider before sending anything back.' },
};

// Two decimals always: this is checked against a bank statement to the paisa.
// Not formatCurrency, which rounds to whole rupees.
function paise(value: string, currency: string): string {
  // Below zero when delivery cost more than the goods.
  const sign = value.startsWith('-') ? '−' : '';
  const padded = value.replace('-', '').padStart(3, '0');
  const rupees = BigInt(padded.slice(0, -2)).toLocaleString('en-IN');
  return `${sign}${currency} ${rupees}.${padded.slice(-2)}`;
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const shortId = (id: string) => `#T-${id.slice(-6).toUpperCase()}`;

export function AdminMoney() {
  const [params, setParams] = useSearchParams();
  const queue: Queue = params.get('show') === 'sellers' ? 'sellers' : 'issues';
  const [issues, setIssues] = useState<PaymentIssue[]>([]);
  const [sellers, setSellers] = useState<SellerToPay[]>([]);
  const [pages, setPages] = useState<Record<Queue, Pagination | null>>({ issues: null, sellers: null });
  const [page, setPage] = useState<Record<Queue, number>>({ issues: 1, sellers: 1 });
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<Record<Queue, boolean>>({ issues: false, sellers: false });
  // Only the newest request may fill the page.
  const latest = useRef(0);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // Both queues, so each tab's count is the server's own whichever is open.
  // Settled separately: one failing must not blank the other, or read as clear.
  async function load() {
    const req = ++latest.current;
    setLoading(true);
    const [issuesRes, sellersRes] = await Promise.allSettled([
      api.get('/admin/money/issues', { params: { page: page.issues } }),
      api.get('/admin/money/sellers', { params: { page: page.sellers } }),
    ]);
    if (req !== latest.current) return;

    setFailed({ issues: issuesRes.status === 'rejected', sellers: sellersRes.status === 'rejected' });
    setIssues(issuesRes.status === 'fulfilled' ? issuesRes.value.data.issues : []);
    setSellers(sellersRes.status === 'fulfilled' ? sellersRes.value.data.sellers : []);
    const issuePages: Pagination | null = issuesRes.status === 'fulfilled' ? issuesRes.value.data.pagination : null;
    const sellerPages: Pagination | null = sellersRes.status === 'fulfilled' ? sellersRes.value.data.pagination : null;
    setPages({ issues: issuePages, sellers: sellerPages });
    setLoading(false);

    // Dealing with the last row of the last page leaves nothing on it, which
    // would read as an empty queue.
    setPage((now) => {
      const next = {
        issues: issuePages ? Math.min(now.issues, issuePages.totalPages) : now.issues,
        sellers: sellerPages ? Math.min(now.sellers, sellerPages.totalPages) : now.sellers,
      };
      return next.issues === now.issues && next.sellers === now.sellers ? now : next;
    });
  }

  async function save(url: string, body: Record<string, unknown>, done: string): Promise<boolean> {
    try {
      await api.post(url, body);
      toast.success(done);
      load();
      return true;
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not save. Nothing was recorded.');
      return false;
    }
  }

  const count = (q: Queue) => (failed[q] || !pages[q] ? '—' : pages[q].total);
  const current = pages[queue];

  return (
    <DashboardLayout>
      <div className="cb-section-head">
        <div>
          <div className="cb-page-eyebrow">Money</div>
          <h1 className="cb-page-title" style={{ marginTop: 12 }}>
            Money that needs<br />
            <span className="cb-italic">a person.</span>
          </h1>
          <p className="cb-small" style={{ marginTop: 10, maxWidth: 640, color: 'var(--cb-ink-2)' }}>
            This page keeps records. It does not send money. Make each refund or bank transfer
            first, then record it here.
          </p>
        </div>
      </div>

      <div className="cb-pill-group" style={{ marginBottom: 20 }}>
        <button type="button" className={`cb-pill ${queue === 'issues' ? 'active' : ''}`} aria-pressed={queue === 'issues'} onClick={() => setParams({})}>
          Payments to check · {count('issues')}
        </button>
        <button type="button" className={`cb-pill ${queue === 'sellers' ? 'active' : ''}`} aria-pressed={queue === 'sellers'} onClick={() => setParams({ show: 'sellers' })}>
          Sellers to pay · {count('sellers')}
        </button>
      </div>

      {queue === 'sellers' && (
        <div className="cb-card" style={{ marginBottom: 16 }}>
          <div className="cb-small">
            <strong>Check the bank statement first.</strong> Older sales are listed here too and may
            already have been paid. If one was, record that payment. Do not pay it again.
          </div>
        </div>
      )}

      {loading && !current ? (
        <div className="cb-card" style={{ padding: 40, textAlign: 'center' }}><span className="cb-tiny">Loading…</span></div>
      ) : failed[queue] ? (
        <LoadFailed what={queue === 'issues' ? 'the payments to check' : 'the sellers to pay'} onRetry={load} />
      ) : queue === 'issues' ? (
        issues.length === 0 ? (
          <Empty>No payments need checking.</Empty>
        ) : (
          <div className="cb-card" style={{ padding: 0 }}>
            {issues.map((issue) => (
              <IssueRow
                key={issue.id}
                issue={issue}
                onResolve={(note) => save(`/admin/money/issues/${issue.id}/resolve`, { note }, 'Recorded as dealt with')}
              />
            ))}
          </div>
        )
      ) : sellers.length === 0 ? (
        <Empty>Every finished sale has a seller payment recorded.</Empty>
      ) : (
        <div className="cb-card" style={{ padding: 0 }}>
          {sellers.map((seller) => (
            <SellerRow
              key={seller.transactionId}
              seller={seller}
              onRecord={(body) => save(`/admin/money/sellers/${seller.transactionId}/payment`, body, 'Seller payment recorded')}
            />
          ))}
        </div>
      )}

      {current && current.totalPages > 1 && !failed[queue] && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 16, marginTop: 20 }}>
          <button type="button" className="cb-btn cb-btn-link" disabled={page[queue] <= 1} onClick={() => setPage((p) => ({ ...p, [queue]: p[queue] - 1 }))}>← older</button>
          <span className="cb-mono cb-tiny" style={{ color: 'var(--cb-ink-3)' }}>page {page[queue]} of {current.totalPages}</span>
          <button type="button" className="cb-btn cb-btn-link" disabled={page[queue] >= current.totalPages} onClick={() => setPage((p) => ({ ...p, [queue]: p[queue] + 1 }))}>newer →</button>
        </div>
      )}
    </DashboardLayout>
  );
}

function Empty({ children }: { children: string }) {
  return (
    <div className="cb-card" style={{ padding: 40, textAlign: 'center' }}>
      <span className="cb-tiny">{children}</span>
    </div>
  );
}

const rowStyle = { padding: '16px 20px', borderBottom: '1px solid var(--cb-line)' } as const;
const headStyle = { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 6 } as const;
const formStyle = { display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 12 } as const;
const inputStyle = { padding: '6px 10px', fontSize: 13 } as const;

function IssueRow({ issue, onResolve }: { issue: PaymentIssue; onResolve: (note: string) => Promise<boolean> }) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const meta = ISSUE[issue.issue];
  const part = issue.issueAmountPaise !== issue.amountPaise;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    await onResolve(note.trim());
    setSaving(false);
  }

  return (
    <div style={rowStyle}>
      <div style={headStyle}>
        <span style={{ fontWeight: 500 }}>{paise(issue.issueAmountPaise, issue.currency)}</span>
        <span className="cb-mono cb-tiny" style={{ color: 'var(--cb-ember)' }}>● {meta.label}</span>
      </div>
      <div className="cb-small">
        {issue.forWhat}{issue.payerName ? ` · ${issue.payerName}` : ''} · {day(issue.createdAt)}
        {issue.transactionId && <> · <Link to={`/transactions/${issue.transactionId}`}>{shortId(issue.transactionId)}</Link></>}
      </div>
      <div className="cb-mono cb-tiny" style={{ color: 'var(--cb-ink-2)', margin: '6px 0', overflowWrap: 'anywhere' }}>
        {issue.providerPaymentId} · {issue.paymentAccount}
        {part && ` · part of a ${paise(issue.amountPaise, issue.currency)} payment`}
      </div>
      <div className="cb-small" style={{ color: 'var(--cb-ink-2)' }}>{meta.advice}</div>
      <form style={formStyle} onSubmit={submit}>
        <input
          className="cb-input"
          style={{ ...inputStyle, flex: '1 1 240px' }}
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What was done, for example the refund reference"
          aria-label={`What was done about payment ${issue.providerPaymentId}`}
        />
        <button type="submit" className="cb-btn cb-btn-link" style={{ fontSize: 12 }} disabled={saving || !note.trim()}>
          {saving ? 'Saving…' : 'Record as dealt with →'}
        </button>
      </form>
    </div>
  );
}

function SellerRow({ seller, onRecord }: {
  seller: SellerToPay;
  onRecord: (body: { amount: number; reference: string | null; note: string | null }) => Promise<boolean>;
}) {
  // Blank, never filled in: a figure already in the box gets recorded without
  // being checked against the bank, and one before delivery would be too high.
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const value = amount.trim() === '' ? null : Number(amount);
  const valid = value !== null && Number.isFinite(value) && value >= 0;
  // The server holds these rules. The page only says so before the button is
  // pressed.
  const needsNote = seller.freightMissing
    || (valid && (value === 0 || Math.round(value * 100) !== Math.round(seller.due * 100)));
  const ready = valid && (value === 0 || reference.trim() !== '') && (!needsNote || note.trim() !== '');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setSaving(true);
    await onRecord({ amount: value, reference: reference.trim() || null, note: note.trim() || null });
    setSaving(false);
  }

  // What came off for delivery, so the line adds up to the figure beside it.
  const delivery = Math.round((seller.goods - seller.platformFee - seller.due) * 100) / 100;
  const money = (n: number) => paise(String(Math.round(n * 100)), seller.currency);

  return (
    <div style={rowStyle}>
      <div style={headStyle}>
        <span style={{ fontWeight: 500 }}>{seller.sellerName} · {seller.cropName}</span>
        <span className="cb-mono" style={{ fontWeight: 600 }}>
          {money(seller.due)}{seller.freightMissing ? ' before delivery' : ''}
        </span>
      </div>
      <div className="cb-small">
        <Link to={`/transactions/${seller.transactionId}`}>{shortId(seller.transactionId)}</Link>
        {' · '}{seller.isShopOrder ? 'shop order' : 'wholesale deal'} · sold {day(seller.createdAt)}
      </div>
      <div className="cb-mono cb-tiny" style={{ color: 'var(--cb-ink-2)', margin: '6px 0' }}>
        goods {money(seller.goods)} − fee {money(seller.platformFee)}
        {delivery > 0 ? ` − delivery ${money(delivery)}` : ''}
        {seller.isShopOrder ? ' · no delivery charge' : ''}
      </div>
      {seller.freightMissing && (
        <div className="cb-small" style={{ color: 'var(--cb-ember)' }}>
          Delivery was never priced. Work out the seller's share, take it off, and say so in the note.
        </div>
      )}
      {seller.due < 0 && (
        <div className="cb-small" style={{ color: 'var(--cb-ember)' }}>
          Delivery cost more than this sale. Nothing is owed: enter 0 and say why.
        </div>
      )}
      {!seller.hasPayoutDetails && (
        <div className="cb-small" style={{ color: 'var(--cb-ember)' }}>
          This seller has not given a UPI ID or bank account.
        </div>
      )}
      <form style={formStyle} onSubmit={submit}>
        <input
          className="cb-input"
          style={{ ...inputStyle, width: 140 }}
          type="number"
          min="0"
          step="0.01"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="Amount paid"
          aria-label={`Amount paid to ${seller.sellerName}`}
        />
        <input
          className="cb-input"
          style={{ ...inputStyle, flex: '1 1 160px' }}
          value={reference}
          maxLength={100}
          onChange={(e) => setReference(e.target.value)}
          placeholder="Bank reference"
          aria-label="Bank reference"
        />
        <input
          className="cb-input"
          style={{ ...inputStyle, flex: '1 1 200px' }}
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
          placeholder={needsNote ? 'Note (required): why this amount' : 'Note (optional)'}
          aria-label={needsNote ? 'Note, required' : 'Note'}
        />
        <button type="submit" className="cb-btn cb-btn-link" style={{ fontSize: 12 }} disabled={saving || !ready}>
          {saving ? 'Saving…' : 'Record payment →'}
        </button>
      </form>
      <div className="cb-tiny" style={{ color: 'var(--cb-ink-3)', marginTop: 6 }}>
        Nothing owed? Enter 0 and say why. This can't be changed once recorded.
      </div>
    </div>
  );
}
