import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  ArrowLeftRight,
  Battery,
  BatteryCharging,
  Check,
  Code2,
  Copy,
  Eye,
  EyeOff,
  History,
  GraduationCap,
  Landmark,
  PlusCircle,
  ShieldCheck,
  Sparkles,
  Wallet,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import NotificationPopup from '../components/NotificationPopup';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { GROUPS_WITH_OWN_PAGE, SERVICE_GROUPS, SERVICES, activeServiceCount, isServiceInactive } from '../lib/services';
import ServiceTile from '../components/ServiceTile';
import { supportWhatsappLink } from '../lib/contact';
import WhatsAppIcon from '../components/WhatsAppIcon';

const BALANCE_HIDDEN_KEY = 'wallet_balance_hidden';
function readBalanceHidden() {
  try { return localStorage.getItem(BALANCE_HIDDEN_KEY) === '1'; } catch { return false; }
}

function providerLabel(provider?: string | null) {
  switch (provider) {
    case 'zenithpay': return 'ZenithPay (Primary)';
    case 'katpay': return 'KatPay';
    case 'paystack': return 'Paystack';
    default: return 'Account Number';
  }
}

type WalletBalance = {
  balance: number;
  currency: string;
  virtual_account_number: string | null;
  virtual_account_bank: string | null;
  virtual_account_name?: string | null;
  virtual_account_provider?: string | null;
  virtual_account_funding_paused?: boolean;
  zenithpay_enabled?: boolean;
  virtual_accounts?: Array<{
    provider: string;
    account_number: string;
    bank_name: string | null;
    account_name: string | null;
  }>;
};

type Transaction = {
  id: string;
  type: string;
  description: string;
  amount: number;
  status: string;
  created_at: string;
};

export default function DashboardPage() {
  const { user } = useAuth();
  const [wallet, setWallet] = useState<WalletBalance | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loadedTransactions, setLoadedTransactions] = useState(false);
  const [copiedAccount, setCopiedAccount] = useState<string | null>(null);
  const [balanceHidden, setBalanceHidden] = useState(readBalanceHidden);
  // null = "haven't heard back yet" - every tile renders as available
  // until proven otherwise, so a slow/failed request never falsely marks
  // working services as down.
  const [inactiveServiceKeys, setInactiveServiceKeys] = useState<Set<string> | null>(null);
  const [battery, setBattery] = useState<{ level: number; charging: boolean } | null>(null);
  const [batterySupported, setBatterySupported] = useState<boolean | null>(null);

  // Last balance we showed, so a top-up can be announced when it lands.
  const lastBalance = useRef<number | null>(null);
  // While set (after the user copies the account number, i.e. is about to
  // transfer) the wallet is polled every 5s instead of every 30s.
  const [fastPollUntil, setFastPollUntil] = useState(0);
  const [credited, setCredited] = useState<number | null>(null);

  const refreshWallet = useCallback(() => {
    api
      .get<WalletBalance>('/wallet/balance')
      .then((next) => {
        const previous = lastBalance.current;
        lastBalance.current = next.balance;
        setWallet(next);
        if (previous !== null && next.balance > previous) {
          setCredited(Number((next.balance - previous).toFixed(2)));
          // The new credit also belongs in Recent activity.
          void loadTransactions();
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function loadTransactions() {
    return api
      .get<{ status: boolean; data: Transaction[] }>('/transactions')
      .then((res) => setTransactions((res.data ?? []).slice(0, 5)))
      .catch(() => {});
  }

  useEffect(() => {
    if (credited === null) return;
    const timer = setTimeout(() => setCredited(null), 8000);
    return () => clearTimeout(timer);
  }, [credited]);

  // Keep the balance live without a page reload: every 30s (5s right after
  // the account number is copied), and instantly when the user returns to
  // this tab - e.g. back from their banking app after paying. Paused while
  // the tab is hidden so background tabs don't hammer the API.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (!document.hidden) refreshWallet();
      timer = setTimeout(tick, Date.now() < fastPollUntil ? 5_000 : 30_000);
    };
    timer = setTimeout(tick, Date.now() < fastPollUntil ? 5_000 : 30_000);
    const onVisible = () => { if (!document.hidden) refreshWallet(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [refreshWallet, fastPollUntil]);

  useEffect(() => {
    refreshWallet();
    loadTransactions().finally(() => setLoadedTransactions(true));
    api
      .get<{ status: boolean; data: Array<{ service: string; is_active: boolean }> }>('/public/service-status', false)
      .then((res) => setInactiveServiceKeys(new Set((res.data ?? []).filter((row) => !row.is_active).map((row) => row.service))))
      .catch(() => {});
  }, []);

  // Battery Status API is available only in some browsers. Read it locally on
  // this device; never send battery state to the server.
  useEffect(() => {
    type BatteryManagerLike = EventTarget & { level: number; charging: boolean };
    type NavigatorWithBattery = Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
    let disposed = false;
    let manager: BatteryManagerLike | undefined;
    const update = () => {
      if (!disposed && manager) setBattery({ level: Math.round(manager.level * 100), charging: manager.charging });
    };
    const getBattery = (navigator as NavigatorWithBattery).getBattery;
    if (typeof getBattery !== 'function') {
      setBatterySupported(false);
      return;
    }
    getBattery.call(navigator).then((result) => {
      if (disposed) return;
      manager = result;
      setBatterySupported(true);
      update();
      manager.addEventListener('levelchange', update);
      manager.addEventListener('chargingchange', update);
    }).catch(() => { if (!disposed) setBatterySupported(false); });
    return () => {
      disposed = true;
      manager?.removeEventListener('levelchange', update);
      manager?.removeEventListener('chargingchange', update);
    };
  }, []);

  function toggleBalanceHidden() {
    setBalanceHidden((hidden) => {
      try { localStorage.setItem(BALANCE_HIDDEN_KEY, hidden ? '0' : '1'); } catch { /* private mode: just don't remember it */ }
      return !hidden;
    });
  }

  function copyAccount(accountNumber: string) {
    void navigator.clipboard.writeText(accountNumber).then(() => {
      setCopiedAccount(accountNumber);
      setTimeout(() => setCopiedAccount((current) => current === accountNumber ? null : current), 1500);
    }).catch(() => {});
    setFastPollUntil(Date.now() + 5 * 60_000);
  }

  const fundingAccounts = wallet?.virtual_accounts ?? (wallet?.virtual_account_number ? [{
    provider: wallet.virtual_account_provider ?? 'paystack',
    account_number: wallet.virtual_account_number,
    bank_name: wallet.virtual_account_bank,
    account_name: wallet.virtual_account_name ?? null
  }] : []);

  // Shown only to first-timers (no transactions yet) — once someone has
  // actually bought something, they know how the site works and this just
  // becomes clutter above their real activity.
  const isFirstTimeUser = loadedTransactions && transactions.length === 0;
  // Keep the more useful day-to-day purchases first, then the service groups.
  // NIN Phone Verification remains in the catalog and route for future use, but
  // is intentionally hidden here because NIN Services already covers that
  // workflow. CAC and TIN services are not listed one by one: they live inside
  // their CAC Services / TIN Services tile.
  const dashboardServices = SERVICES
    .filter((service) => service.label !== 'NIN Phone Verification')
    .filter((service) => !service.group || !GROUPS_WITH_OWN_PAGE.includes(service.group))
    .slice()
    .sort((a, b) => {
      const order = ['Buy Data', 'Buy Airtime', 'NIN Services', 'BVN Services', 'CAC Services', 'TIN Services', 'Other Verifications'];
      const aIndex = order.indexOf(a.label);
      const bIndex = order.indexOf(b.label);
      return (aIndex === -1 ? order.length : aIndex) - (bIndex === -1 ? order.length : bIndex);
    });
  const totalActiveServices = dashboardServices.reduce((total, service) => {
    if (service.hub) return total + activeServiceCount(service.hub, inactiveServiceKeys);
    return total + (service.implemented && !isServiceInactive(service.statusKey, inactiveServiceKeys) ? 1 : 0);
  }, 0);

  return (
    <AppShell>
      <NotificationPopup />
      <h1 className="font-display text-2xl font-bold text-ink-900">
        Hi, {user?.full_name?.split(' ')[0]}
      </h1>

      {/* Balance card */}
      <div
        className="relative mt-5 overflow-hidden rounded-3xl bg-[#09295f] bg-gradient-to-br from-[#09295f] via-[#0a397e] to-[#061d47] p-5 text-white shadow-xl shadow-blue-950/25 sm:p-6"
        style={{ backgroundColor: '#09295f' }}
      >
        <div className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-white/5" />
        <div className="relative">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <Wallet size={17} className="text-blue-100" />
              <span className="font-body text-sm font-semibold text-blue-50">Wallet Balance</span>
            </div>
            <button
              type="button"
              onClick={toggleBalanceHidden}
              aria-label={balanceHidden ? 'Show balance' : 'Hide balance'}
              title={balanceHidden ? 'Show balance' : 'Hide balance'}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
            >
              {balanceHidden ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </div>

          <div className="mt-1 font-display text-4xl font-extrabold tracking-tight sm:text-5xl">
            {wallet ? (balanceHidden ? '₦ ••••••' : `₦${wallet.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`) : '···'}
          </div>
          {credited !== null && !balanceHidden && (
            <p role="status" className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-emerald-400/25 px-3 py-1 font-body text-xs font-bold text-emerald-100">
              <PlusCircle size={13} /> ₦{credited.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} received
            </p>
          )}
          <p className="mt-1 font-body text-sm text-blue-100/90">User Wallet</p>
          <p className="mt-0.5 font-body text-[11px] text-blue-100/60">Transaction fee: 2%</p>

          <div className="my-4 border-t border-white/15" />

          {fundingAccounts.length > 0 ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <div className="flex items-center gap-2">
                  <Landmark size={17} className="text-blue-100" />
                  <span className="font-display text-base font-bold">Virtual Accounts</span>
                </div>
                <span className="font-body text-xs text-blue-100/75">Choose an account to fund your wallet</span>
              </div>
              <div className="mt-2 flex gap-2 overflow-x-auto pb-1" role="region" aria-label="Virtual account options" tabIndex={0}>
              {fundingAccounts.map((account, index) => (
              <div key={account.provider + ':' + account.account_number} className="relative min-w-[160px] flex-1 rounded-lg border border-white/15 bg-white/10 px-3 py-2.5">
                <button
                  type="button"
                  onClick={() => copyAccount(account.account_number)}
                  aria-label={`Copy ${account.provider} account number`}
                  title={copiedAccount === account.account_number ? 'Copied' : 'Copy account number'}
                  className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-md text-blue-50 transition hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
                >
                  {copiedAccount === account.account_number ? <Check size={16} /> : <Copy size={16} />}
                </button>
                <dl className="space-y-1 font-body text-xs">
                  <div className="min-w-0">
                    <dt className="pr-7 text-blue-50/85">{providerLabel(account.provider)}{account.provider === 'katpay' && index > 0 ? ' · Secondary' : ''}</dt>
                    <dd className="font-mono text-base font-bold tracking-wide">{account.account_number}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-1.5">
                    <dt className="text-blue-50/75">Bank</dt>
                    <dd className="font-semibold uppercase">{account.bank_name}</dd>
                  </div>
                  {account.account_name && (
                    <div className="min-w-0">
                      <dt className="sr-only">Account name</dt>
                      <dd title={account.account_name} className="truncate text-[11px] leading-tight text-blue-50/85">{account.account_name}</dd>
                    </div>
                  )}
                </dl>
              </div>
              ))}
              </div>
              {wallet?.zenithpay_enabled && wallet.virtual_account_funding_paused !== true &&
                !fundingAccounts.some((account) => account.provider === 'zenithpay') && (
                <Link to="/verify-account" className="mt-3 inline-flex items-center gap-2 rounded-lg bg-gold-500 px-3 py-2 font-display text-xs font-bold text-ink transition hover:bg-gold-600">
                  <ShieldCheck size={14} /> Verify BVN for ZenithPay account
                </Link>
              )}
            </>
          ) : (
            <div className="rounded-xl border border-white/15 bg-white/10 px-4 py-3">
              <div className="flex items-center gap-2">
                <Wallet size={15} className="shrink-0 text-blue-100" />
                <span className="font-body text-xs text-blue-50">
                  {wallet?.virtual_account_funding_paused
                    ? 'Click the button below to continue funding your wallet using Exact Transfer/Card'
                    : "You don't have a permanent account number yet — verify your BVN once to get one."}
                </span>
              </div>
              {!wallet?.virtual_account_funding_paused && (
                <Link
                  to="/verify-account"
                  className="mt-3 flex items-center justify-center gap-2 rounded-lg bg-gold-500 py-2 font-display text-xs font-bold text-ink transition hover:bg-gold-600"
                >
                  <ShieldCheck size={14} /> Generate Permanent Account Number
                </Link>
              )}
            </div>
          )}

          <section aria-label="Device and services overview" className="mt-4 grid grid-cols-2 overflow-hidden rounded-2xl border border-white/15 bg-white/[0.07]">
            <div className="flex min-w-0 items-center gap-2.5 px-3 py-3 sm:gap-3 sm:px-4">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-emerald-200">
                {battery?.charging ? <BatteryCharging size={18} /> : <Battery size={18} />}
              </span>
              <div className="min-w-0">
                <p className="truncate font-body text-[10px] font-semibold uppercase tracking-wide text-blue-100/70 sm:text-[11px]">Device battery</p>
                <p className="truncate font-display text-sm font-bold text-white sm:text-base">
                  {battery ? `${battery.level}%${battery.charging ? ' · Charging' : ''}` : batterySupported === false ? 'Unavailable' : 'Checking…'}
                </p>
              </div>
            </div>
            <div className="flex min-w-0 items-center gap-2.5 border-l border-white/15 px-3 py-3 sm:gap-3 sm:px-4">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-blue-100"><History size={18} /></span>
              <div className="min-w-0">
                <p className="truncate font-body text-[10px] font-semibold uppercase tracking-wide text-blue-100/70 sm:text-[11px]">Active services</p>
                <p className="font-display text-sm font-bold text-white sm:text-base">{totalActiveServices} available</p>
              </div>
            </div>
          </section>

          <Link
            to="/fund-wallet"
            className="mt-4 flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#d8ad2c] to-[#f1c64b] py-3.5 font-display text-sm font-bold text-[#082653] shadow-md shadow-amber-900/20 transition hover:brightness-105"
            style={{ backgroundColor: '#f1c64b' }}
          >
            <PlusCircle size={17} /> Fund Wallet
          </Link>
          <Link
            to="/wallet-transfer"
            className="mt-3 flex items-center justify-center gap-2 rounded-xl border border-white/20 bg-white/10 py-3.5 font-display text-sm font-bold text-white transition hover:bg-white/20"
          >
            <ArrowLeftRight size={17} /> Transfer to a user
          </Link>
          <Link
            to="/wallet-history"
            className="mt-3 flex items-center justify-center gap-2 rounded-xl bg-slate-100 py-3.5 font-display text-sm font-bold text-ink-900 transition hover:bg-slate-200"
          >
            <History size={17} /> Funding History
          </Link>

          {/* Developer API: customers who want to integrate our services into their own app */}
          <Link
            to="/partner-dashboard"
            className="group mt-3 flex items-center gap-3 rounded-xl border border-white/15 bg-black/20 p-3.5 transition hover:bg-black/30"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-cyan-400/15 text-cyan-200">
              <Code2 size={19} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-display text-sm font-bold">Developer API</span>
              <span className="block font-body text-xs text-blue-100/80">
                Integrate NIN, BVN, Data &amp; Airtime into your own app
              </span>
            </span>
            <ArrowRight size={17} className="shrink-0 text-blue-100 transition group-hover:translate-x-0.5" />
          </Link>
        </div>
      </div>

      {/* WhatsApp support */}
      <div className="mt-4 flex items-center gap-3 rounded-2xl bg-[#25d366] px-4 py-4 text-white shadow-md shadow-emerald-900/10">
        <WhatsAppIcon size={24} className="shrink-0" />
        <p className="min-w-0 flex-1 text-center font-body text-sm font-bold">
          Need help? Chat with our WhatsApp Support
        </p>
        <a
          href={supportWhatsappLink('Hello, I need help with my account.')}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 rounded-full bg-white/20 px-4 py-2 font-body text-xs font-bold transition hover:bg-white/30"
        >
          Chat now →
        </a>
      </div>

      {/* First-time helper: how this whole thing works, in three steps */}
      {isFirstTimeUser && (
        <div className="mt-6 rounded-2xl border border-gold-500/30 bg-gold-50 p-5">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="text-gold-600" />
            <h2 className="font-display text-sm font-bold text-ink-900">
              New here? Here's how it works
            </h2>
          </div>
          <ol className="mt-4 space-y-3">
            <HowItWorksStep
              number={1}
              title="Fund your wallet"
              detail="Transfer any amount to the account number above — it lands in your wallet in seconds."
            />
            <HowItWorksStep
              number={2}
              title="Pick a service below"
              detail="Buy Data and Buy Airtime are ready now; more services are on the way."
            />
            <HowItWorksStep
              number={3}
              title="Confirm and you're done"
              detail="Enter the details, confirm — delivery is instant, and it shows up in Recent activity."
            />
          </ol>
        </div>
      )}

      {/* All services */}
      <div className="mt-8">
        <h2 className="font-display text-base font-semibold text-ink-900">Services</h2>
        <Link to="/education-services" className="mt-3 flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900 transition hover:bg-emerald-100">
          <span className="rounded-xl bg-emerald-700 p-3 text-white"><GraduationCap size={22}/></span>
          <span className="flex-1"><strong className="block font-display">EDUCATION SERVICES</strong><span className="text-sm">WAEC, NECO and JAMB reading materials</span></span><ArrowRight size={18}/>
        </Link>
        <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
          {dashboardServices.map((service) => {
            // A tile that holds several services shows how many are active
            // right now; it only reads "Unavailable" when none are.
            const count = service.hub ? activeServiceCount(service.hub, inactiveServiceKeys) : null;
            const group = service.hub ? SERVICE_GROUPS[service.hub] : null;
            return (
              <ServiceTile
                key={service.route}
                {...service}
                inactive={count === null ? isServiceInactive(service.statusKey, inactiveServiceKeys) : count === 0}
                subtitle={count === null || !group ? undefined : count === 0 ? 'No active service' : `${count} active service${count === 1 ? '' : 's'}`}
                detail={group?.summary}
                image={group?.image}
              />
            );
          })}
        </div>
      </div>

      {/* Recent transactions */}
      <div className="mt-10">
        <h2 className="font-display text-base font-semibold text-ink-900">Recent activity</h2>
        {transactions.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center font-body text-sm text-slate-500">
            No transactions yet — your top-ups will show up here.
          </p>
        ) : (
          <div className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {transactions.map((t) => (
              <Link
                key={t.id}
                to={`/receipt/${t.id}`}
                className="flex items-center justify-between px-4 py-3 transition hover:bg-slate-50"
              >
                <div>
                  <p className="font-body text-sm font-medium text-ink-900">{t.description}</p>
                  <p className="font-mono text-xs text-slate-500">
                    {new Date(t.created_at).toLocaleString()}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-sm font-semibold text-ink-900">
                    ₦{t.amount.toLocaleString()}
                  </p>
                  <StatusBadge status={t.status} type={t.type} />
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}

function HowItWorksStep({
  number,
  title,
  detail,
}: {
  number: number;
  title: string;
  detail: string;
}) {
  return (
    <li className="flex gap-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gold-600 font-mono text-[11px] font-bold text-white">
        {number}
      </span>
      <div>
        <p className="font-body text-sm font-semibold text-ink-900">{title}</p>
        <p className="font-body text-xs text-slate-600">{detail}</p>
      </div>
    </li>
  );
}

function StatusBadge({ status, type }: { status: string; type: string }) {
  const styles: Record<string, string> = {
    success: 'text-emerald-600',
    pending: 'text-amber-600',
    failed: 'text-rose-600',
  };
  const instantPurchase = ['data_purchase', 'airtime_purchase', 'nin_verification', 'bvn_verification'].includes(type);
  const label = status === 'pending' && instantPurchase ? 'Review required' : status;
  return (
    <span className={`font-mono text-[10px] uppercase ${styles[status] ?? 'text-slate-500'}`}>
      {label}
    </span>
  );
}
