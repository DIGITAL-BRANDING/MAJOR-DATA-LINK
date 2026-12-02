import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Info, ReceiptText, Search, Sparkles, Wifi } from 'lucide-react';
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

// 'promo' -> BilalSadaSub, 'data' -> Alrahuz. Kept as this app-facing
// 'promo'/'data' pair (not the raw provider name) so the chooser step reads
// naturally and the provider mapping stays in one place if it ever changes.
type PlanMode = 'promo' | 'data' | 'vtpass';
function providerFor(mode: PlanMode): 'bilalsadasub' | 'alrahuz' | 'vtpass' {
  return mode === 'promo' ? 'bilalsadasub' : mode === 'vtpass' ? 'vtpass' : 'alrahuz';
}

type Category = { category: string; count: number };
type Plan = { id: string; name: string; amount: number; validity: string; planType?: string };

export default function BuyDataPage() {
  const navigate = useNavigate();
  const [planMode, setPlanMode] = useState<PlanMode | null>(null);
  const [network, setNetwork] = useState('MTN');
  const [phone, setPhone] = useState('');

  const [categories, setCategories] = useState<Category[]>([]);
  const [category, setCategory] = useState<string | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [planId, setPlanId] = useState<string | null>(null);
  const [planSearch, setPlanSearch] = useState('');

  const [loadingCategories, setLoadingCategories] = useState(false);
  const [loadingPlans, setLoadingPlans] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [showPin, setShowPin] = useState(false);
  const purchaseKey = useRef<{ fingerprint: string; key: string } | null>(null);

  // Reload categories whenever network or the promo/data chooser changes
  useEffect(() => {
    if (!planMode) return;
    setCategory(null);
    setPlans([]);
    setPlanId(null);
    setLoadingCategories(true);
    api
      .get<{ status: boolean; data: Category[] }>(
        `/data/plans/${network}/categories?provider=${providerFor(planMode)}`
      )
      .then((res) => {
        const list = res.data ?? [];
        setCategories(list);
        // Auto-select the first category, same as the reference UI always
        // landing on a category (PROMO) rather than an empty "pick one" state.
        if (list.length > 0) setCategory(list[0].category);
      })
      .catch(() => setCategories([]))
      .finally(() => setLoadingCategories(false));
  }, [network, planMode]);

  // Reload plans whenever category changes
  useEffect(() => {
    if (!category || !planMode) return;
    setPlanId(null);
    setPlanSearch('');
    setLoadingPlans(true);
    api
      .get<{ status: boolean; data: Plan[] }>(
        `/data/plans/${network}?category=${encodeURIComponent(category)}&provider=${providerFor(planMode)}`
      )
      .then((res) => setPlans(res.data ?? []))
      .catch(() => setPlans([]))
      .finally(() => setLoadingPlans(false));
  }, [network, category, planMode]);

  const filteredPlans = useMemo(() => {
    const q = planSearch.trim().toLowerCase();
    if (!q) return plans;
    return plans.filter(
      (p) => p.name.toLowerCase().includes(q) || p.validity.toLowerCase().includes(q) || String(p.amount).includes(q)
    );
  }, [plans, planSearch]);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (planId) setShowPin(true);
  }

  async function purchase(pin: string) {
    if (!planId || !planMode) return;
    setShowPin(false);
    setError(null);
    setReceiptId(null);
    setIsSubmitting(true);
    const payload = { network, plan_id: planId, phone: phone.trim(), provider: providerFor(planMode) };
    const fingerprint = JSON.stringify(payload);
    if (!purchaseKey.current || purchaseKey.current.fingerprint !== fingerprint) {
      purchaseKey.current = { fingerprint, key: api.newIdempotencyKey() };
    }
    try {
      const res = await api.postPurchase<{ status: boolean; message: string; confirmation_required?: boolean; data?: { transaction_id?: string } }>('/data/purchase', {
        ...payload,
        pin,
      }, purchaseKey.current.key);
      if (!res.confirmation_required) purchaseKey.current = null;
      if (res.status) {
        setSuccess(res.message || 'Data delivered successfully');
        setReceiptId(res.data?.transaction_id ?? null);
        if (!res.data?.transaction_id) void findLatestTransactionId().then(setReceiptId);
      } else {
        if (res.confirmation_required) setReceiptId(res.data?.transaction_id ?? null);
        setError(res.message || 'Purchase failed');
      }
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'REQUEST_TIMEOUT'
        ? 'Ba a samu tabbacin sakamakon ba tukuna. Kada ka sake biya; duba tarihin ciniki ko tuntuɓi support kafin sake gwadawa.'
        : err instanceof ApiError ? err.message : 'Something went wrong. Please check transaction history before trying again.');
    } finally { setIsSubmitting(false); }
  }

  const selectedPlan = plans.find((p) => p.id === planId);

  if (success) {
    return (
      <AppShell>
        <div className="flex flex-col items-center gap-4 rounded-2xl border border-parchment-line bg-parchment px-6 py-14 text-center">
          <CheckCircle2 size={44} className="text-success-500" />
          <h1 className="font-display text-xl font-bold text-ink">Data delivered</h1>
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
                setPlanId(null);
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

  if (!planMode) {
    return (
      <AppShell>
        <button
          onClick={() => navigate('/dashboard')}
          className="mb-4 flex items-center gap-1.5 font-body text-sm text-ink-600 hover:text-ink"
        >
          <ArrowLeft size={15} /> Back
        </button>

        <div className="max-w-xl rounded-2xl border border-parchment-line bg-parchment p-5 sm:p-6">
          <h1 className="font-display text-2xl font-bold text-ink">Buy Data</h1>
          <p className="mt-1 font-body text-sm text-ink-600">Choose a data provider and plan source</p>

          <div className="mt-6 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            <button
              type="button"
              onClick={() => setPlanMode('promo')}
              className="flex flex-col items-start gap-3 rounded-xl border-2 border-parchment-line bg-cream p-5 text-left transition hover:border-gold-500"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-gold-500/15 text-gold-700">
                <Sparkles size={20} />
              </span>
              <span className="font-display text-base font-bold text-ink">Promo Plans</span>
              <span className="font-body text-xs text-ink-600">
                Cheaper, discounted bundles. Availability depends on your number - try your luck.
              </span>
            </button>

            <button
              type="button"
              onClick={() => setPlanMode('data')}
              className="flex flex-col items-start gap-3 rounded-xl border-2 border-parchment-line bg-cream p-5 text-left transition hover:border-gold-500"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-gold-500/15 text-gold-700">
                <Wifi size={20} />
              </span>
              <span className="font-display text-base font-bold text-ink">Data Plans</span>
              <span className="font-body text-xs text-ink-600">
                Regular data bundles across every network - always available.
              </span>
            </button>

            <button
              type="button"
              onClick={() => setPlanMode('vtpass')}
              className="flex flex-col items-start gap-3 rounded-xl border-2 border-parchment-line bg-cream p-5 text-left transition hover:border-gold-500"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-gold-500/15 text-gold-700">
                <Wifi size={20} />
              </span>
              <span className="font-display text-base font-bold text-ink">VTpass Plans</span>
              <span className="font-body text-xs text-ink-600">
                Data bundles supplied directly by VTpass across supported networks.
              </span>
            </button>
          </div>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <button
        onClick={() => setPlanMode(null)}
        className="mb-4 flex items-center gap-1.5 font-body text-sm text-ink-600 hover:text-ink"
      >
        <ArrowLeft size={15} /> Back
      </button>

      <div className="max-w-xl rounded-2xl border border-parchment-line bg-parchment p-5 sm:p-6">
        <h1 className="font-display text-2xl font-bold text-ink">
          {planMode === 'promo' ? 'Buy Data — Promo Plans' : 'Buy Data — Data Plans'}
        </h1>
        <p className="mt-1 font-body text-sm text-ink-600">
          {planMode === 'promo'
            ? 'Discounted bundles at the lowest prices we offer'
            : 'Instant data bundles on every network — delivered in seconds'}
        </p>

        {planMode === 'promo' && (
          <div className="mt-4 flex gap-2.5 rounded-xl border border-gold-500/40 bg-gold-50 px-4 py-3">
            <Info size={16} className="mt-0.5 shrink-0 text-gold-700" />
            <p className="font-body text-xs leading-relaxed text-ink-600">
              Most promo plans are not available for every phone number — this depends on your network
              operator, not on us. Try your number; if you're lucky, you can get the cheapest plan. If a
              plan fails outright, any deduction is reversed to your wallet automatically.
            </p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-7">
          <div>
            <StepLabel n={1} label="Choose network" />
            <div className="grid grid-cols-2 gap-3">
              {NETWORKS.map((n) => (
                <button
                  key={n.code}
                  type="button"
                  onClick={() => setNetwork(n.code)}
                  className={`flex items-center gap-3 rounded-xl border-2 bg-cream px-4 py-3.5 text-left transition ${
                    network === n.code ? 'border-gold-500' : 'border-parchment-line'
                  }`}
                >
                  <span
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full font-display text-[11px] font-bold ${n.bg} ${n.text}`}
                  >
                    {n.label.slice(0, 3).toUpperCase()}
                  </span>
                  <span className="font-body text-sm font-semibold text-ink">{n.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <StepLabel n={2} label="Category" />
            {loadingCategories ? (
              <SkeletonPills />
            ) : categories.length === 0 ? (
              <p className="font-body text-sm text-ink-600">No plans available for this network right now.</p>
            ) : (
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                {categories.map((c) => (
                  <button
                    key={c.category}
                    type="button"
                    onClick={() => setCategory(c.category)}
                    className={`shrink-0 rounded-full px-4 py-2 font-body text-xs font-bold tracking-wide uppercase transition ${
                      category === c.category
                        ? 'bg-gold-500 text-ink'
                        : 'border border-parchment-line bg-cream text-ink-600'
                    }`}
                  >
                    {c.category}
                  </button>
                ))}
              </div>
            )}
          </div>

          {category && (
            <div>
              <StepLabel n={3} label="Pick a data plan" />

              {plans.length > 0 && (
                <div className="relative mb-3">
                  <Search size={15} className="absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-600/50" />
                  <input
                    type="text"
                    value={planSearch}
                    onChange={(e) => setPlanSearch(e.target.value)}
                    placeholder={`Search ${plans.length} plan${plans.length === 1 ? '' : 's'} — try "1GB", "30 days"`}
                    className="w-full rounded-full border border-parchment-line bg-cream py-2.5 pr-4 pl-9 font-body text-sm text-ink outline-none focus:border-gold-500"
                  />
                </div>
              )}

              {loadingPlans ? (
                <SkeletonGrid />
              ) : filteredPlans.length === 0 ? (
                <p className="font-body text-sm text-ink-600">
                  {plans.length === 0 ? 'No plans in this category right now.' : 'No plans match your search.'}
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  {filteredPlans.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPlanId(p.id)}
                      className={`rounded-xl border px-3.5 py-3 text-left transition ${
                        planId === p.id ? 'border-gold-500 bg-gold-500/10' : 'border-parchment-line bg-cream'
                      }`}
                    >
                      <span className="block font-display text-base font-bold text-ink">{p.name}</span>
                      <span className="block font-mono text-[11px] text-ink-600">{p.validity}</span>
                      <span className="mt-1.5 block font-mono text-sm font-semibold text-gold-700">
                        ₦{p.amount.toLocaleString()}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div>
            <StepLabel n={4} label="Recipient details" />
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Phone number"
              required
              className="w-full rounded-lg border border-parchment-line bg-cream px-3.5 py-2.5 font-body text-sm text-ink outline-none focus:border-gold-500"
            />
          </div>

          {error && (
            <div className="rounded-lg bg-ember-500/10 px-3 py-2 font-body text-sm text-ember-600">
              <p>{error}</p>
              {receiptId && <Link to={`/receipt/${receiptId}`} className="mt-2 inline-block font-semibold underline">View transaction</Link>}
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting || !phone || !planId}
            className="flex w-full items-center justify-center rounded-lg bg-gold-500 py-3 font-display text-sm font-semibold text-ink transition hover:bg-gold-400 disabled:opacity-50"
          >
            {isSubmitting ? (
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-ink border-t-transparent" />
            ) : selectedPlan ? (
              `Buy data — ₦${selectedPlan.amount.toLocaleString()}`
            ) : (
              'Select a plan'
            )}
          </button>
        </form>
      </div>
    <PinConfirmDialog open={showPin} onClose={() => setShowPin(false)} onVerified={purchase} /></AppShell>
  );
}

function StepLabel({ n, label }: { n: number; label: string }) {
  return (
    <span className="mb-2.5 flex items-center gap-2 font-mono text-[11px] font-bold tracking-widest text-ink-600 uppercase">
      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-ink text-[9px] text-cream">{n}</span>
      {label}
    </span>
  );
}

function SkeletonPills() {
  return (
    <div className="flex gap-2">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-8 w-20 shrink-0 animate-pulse rounded-full bg-parchment-line" />
      ))}
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-[72px] animate-pulse rounded-xl bg-parchment-line" />
      ))}
    </div>
  );
}
