import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, ReceiptText } from 'lucide-react';
import AppShell from '../components/AppShell';
import { api, ApiError } from '../lib/api';
import { findLatestTransactionId } from '../lib/receipt';
import { PinConfirmDialog } from '../components/PinConfirmDialog';

const NETWORKS = [
  { code: 'MTN', label: 'MTN', bg: 'bg-[#FFCC00]', text: 'text-ink' },
  { code: 'GLO', label: 'Glo', bg: 'bg-[#00A651]', text: 'text-white' },
  { code: 'AIRTEL', label: 'Airtel', bg: 'bg-[#ED1C24]', text: 'text-white' },
  { code: '9MOBILE', label: '9mobile', bg: 'bg-[#00A99D]', text: 'text-white' },
];

const QUICK_AMOUNTS = [100, 200, 500, 1000, 2000, 5000];

export default function BuyAirtimePage() {
  const navigate = useNavigate();
  const [network, setNetwork] = useState('MTN');
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [showPin, setShowPin] = useState(false);
  const purchaseKey = useRef<{ fingerprint: string; key: string } | null>(null);

  function handleSubmit(e: FormEvent) { e.preventDefault(); setShowPin(true); }
  async function purchase(pin: string) {
    setShowPin(false);
    setError(null);
    setReceiptId(null);
    setIsSubmitting(true);
    const payload = { network, phone: phone.trim(), amount: Number(amount) };
    const fingerprint = JSON.stringify(payload);
    if (!purchaseKey.current || purchaseKey.current.fingerprint !== fingerprint) {
      purchaseKey.current = { fingerprint, key: api.newIdempotencyKey() };
    }
    try {
      const res = await api.postPurchase<{ status: boolean; message: string; confirmation_required?: boolean; data?: { transaction_id?: string } }>('/airtime/purchase', { ...payload, pin }, purchaseKey.current.key);
      if (!res.confirmation_required) purchaseKey.current = null;
      if (res.status) {
        setSuccess(res.message || 'Airtime delivered successfully');
        setReceiptId(res.data?.transaction_id ?? null);
        if (!res.data?.transaction_id) void findLatestTransactionId().then(setReceiptId);
      } else {
        if (res.confirmation_required) setReceiptId(res.data?.transaction_id ?? null);
        setError(res.message || 'Purchase failed');
      }
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'REQUEST_TIMEOUT'
        ? 'We could not confirm the result yet. Do not pay again; check transaction history or contact support before retrying.'
        : err instanceof ApiError ? err.message : 'Something went wrong. Please check transaction history before trying again.');
    } finally { setIsSubmitting(false); }
  }

  if (success) {
    return (
      <AppShell>
        <div className="flex flex-col items-center gap-4 rounded-2xl border border-parchment-line bg-parchment px-6 py-14 text-center">
          <CheckCircle2 size={44} className="text-success-500" />
          <h1 className="font-display text-xl font-bold text-ink">Airtime delivered</h1>
          <p className="max-w-xs font-body text-sm text-ink-600">{success}</p>
          <div className="mt-2 flex gap-3">
            {receiptId && (
              <Link
                to={`/receipt/${receiptId}`}
                className="flex items-center gap-1.5 rounded-lg border border-gold-500/50 px-5 py-2.5 font-body text-sm font-semibold text-gold-700 transition hover:bg-gold-50"
              >
                <ReceiptText size={15} /> View receipt
              </Link>
            )}
            <button
              onClick={() => {
                setSuccess(null);
                setReceiptId(null);
                setPhone('');
                setAmount('');
              }}
              className="rounded-lg bg-gold-500 px-5 py-2.5 font-display text-sm font-semibold text-ink transition hover:bg-gold-400"
            >
              Buy again
            </button>
            <button
              onClick={() => navigate('/dashboard')}
              className="rounded-lg border border-parchment-line px-5 py-2.5 font-body text-sm text-ink-600"
            >
              Back to dashboard
            </button>
          </div>
        </div>
      <PinConfirmDialog open={showPin} onClose={() => setShowPin(false)} onVerified={purchase} /></AppShell>
    );
  }

  return (
    <AppShell>
      <button
        onClick={() => navigate('/dashboard')}
        className="mb-4 flex items-center gap-1.5 font-body text-sm text-ink-600 hover:text-ink"
      >
        <ArrowLeft size={15} /> Back
      </button>
      <div className="max-w-2xl rounded-2xl border border-parchment-line bg-parchment p-5 shadow-sm sm:p-7">
      <div className="mb-6">
        <h1 className="font-display text-2xl font-bold text-ink">Buy Airtime</h1>
        <p className="mt-1 font-body text-sm text-ink-600">Select the network, confirm the recipient number, then enter the recharge amount.</p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div>
          <span className="mb-2 block font-mono text-[11px] font-bold tracking-widest text-ink-600 uppercase">1 · Network</span>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {NETWORKS.map((n) => (
              <button
                key={n.code}
                type="button"
                onClick={() => setNetwork(n.code)}
                  aria-pressed={network === n.code}
                  className={`flex min-h-24 flex-col items-center justify-center gap-2 rounded-xl border-2 bg-cream py-3 transition ${
                    network === n.code ? 'border-gold-500 shadow-sm' : 'border-parchment-line hover:border-gold-500/50'
                }`}
              >
                <span className={`flex h-9 w-9 items-center justify-center rounded-full font-display text-[10px] font-bold ${n.bg} ${n.text}`}>
                  {n.label.slice(0, 3).toUpperCase()}
                </span>
                <span className="font-body text-[11px] text-ink-600">{n.label}</span>
              </button>
            ))}
          </div>
        </div>

        <label className="block">
          <span className="mb-2 block font-mono text-[11px] font-bold tracking-widest text-ink-600 uppercase">
            2 · Recipient phone number
          </span>
          <input
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="e.g. 08012345678"
            required
            className="w-full rounded-xl border border-parchment-line bg-cream px-4 py-3 font-body text-base text-ink outline-none focus:border-gold-500"
          />
          <p className="mt-1.5 font-body text-xs text-ink-600">Airtime will be sent to this number.</p>
        </label>

        <div>
          <span className="mb-2 block font-mono text-[11px] font-bold tracking-widest text-ink-600 uppercase">3 · Recharge amount</span>
          <div className="mb-2 flex flex-wrap gap-2">
            {QUICK_AMOUNTS.map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => setAmount(String(a))}
                className={`rounded-full border px-3 py-1 font-mono text-xs transition ${
                  amount === String(a)
                    ? 'border-gold-500 bg-gold-500/10 text-gold-700'
                    : 'border-parchment-line text-ink-600'
                }`}
              >
                ₦{a.toLocaleString()}
              </button>
            ))}
          </div>
          <input
            type="number"
            min={50}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="Enter amount"
            required
            className="w-full rounded-xl border border-parchment-line bg-cream px-4 py-3 font-mono text-base text-ink outline-none focus:border-gold-500"
          />
        </div>

        {phone.trim() && amount && Number(amount) > 0 && (
          <div className="rounded-xl border border-gold-500/30 bg-gold-500/10 px-4 py-3 font-body text-sm text-ink-600">
            You are recharging <strong className="text-ink">{NETWORKS.find((item) => item.code === network)?.label}</strong> number <strong className="text-ink">{phone.trim()}</strong> with <strong className="text-ink">₦{Number(amount).toLocaleString()}</strong>.
          </div>
        )}

        {error && (
          <div className="rounded-lg bg-ember-500/10 px-3 py-2 font-body text-sm text-ember-600">
            <p>{error}</p>
            {receiptId && <Link to={`/receipt/${receiptId}`} className="mt-2 inline-block font-semibold underline">View transaction</Link>}
          </div>
        )}

        <button
          type="submit"
          disabled={isSubmitting || !phone || !amount}
            className="flex w-full items-center justify-center rounded-xl bg-gold-500 py-3.5 font-display text-sm font-semibold text-ink transition hover:bg-gold-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSubmitting ? (
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-ink border-t-transparent" />
          ) : (
            `Buy airtime${amount ? ` — ₦${Number(amount).toLocaleString()}` : ''}`
          )}
        </button>
      </form>
      </div>
    <PinConfirmDialog open={showPin} onClose={() => setShowPin(false)} onVerified={purchase} /></AppShell>
  );
}
