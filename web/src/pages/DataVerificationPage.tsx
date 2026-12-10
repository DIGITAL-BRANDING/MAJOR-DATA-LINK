import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Loader2, SearchCheck, XCircle } from 'lucide-react';
import AppShell from '../components/AppShell';
import { PinConfirmDialog } from '../components/PinConfirmDialog';
import { ApiError, api } from '../lib/api';

type Field = { name: string; label: string; type?: string; options?: string[] };
type Product = { code: string; label: string; priceKey: string; fields: Field[] };
const ELECTRICITY_COMPANIES = ['AEDC', 'BEDC', 'EEDC', 'EKEDC', 'IBEDC', 'IKEDC', 'JED', 'KAEDCO', 'KEDCO', 'PHED', 'YEDC', 'ABA'];
const COMPANY_TYPES = ['RC', 'BN', 'IT', 'LP', 'LLP'];
const PRODUCTS: Product[] = [
  { code: 'tin', label: 'TIN Verification', priceKey: 'TECHHUB_DATA_TIN', fields: [{ name: 'number', label: 'TIN number' }] },
  { code: 'tin_by_nin', label: 'Get TIN with NIN', priceKey: 'TECHHUB_DATA_TIN_BY_NIN', fields: [{ name: 'number', label: '11 digit NIN' }] },
  { code: 'tin_by_phone', label: 'Get TIN with Phone Number', priceKey: 'TECHHUB_DATA_TIN_BY_PHONE', fields: [{ name: 'number', label: '11 digit phone number' }] },
  { code: 'tin_by_cac', label: 'Get TIN with CAC (RC) Number', priceKey: 'TECHHUB_DATA_TIN_BY_CAC', fields: [{ name: 'number', label: 'CAC RC number' }] },
  { code: 'tcc', label: 'Tax Clearance Certificate (TCC)', priceKey: 'TECHHUB_DATA_TCC', fields: [{ name: 'tcc_number', label: 'TCC number (8–20 digits)' }, { name: 'tin_or_firs_id', label: 'TIN or FIRS ID' }] },
  { code: 'business_tax', label: 'Business Tax Number', priceKey: 'TECHHUB_DATA_BUSINESS_TAX', fields: [{ name: 'tax_number', label: 'Tax number (10–15 digits)' }] },
  ...(['cac_basic', 'cac_premium', 'cac_advance'] as const).map((code, i) => ({ code, label: ['CAC Basic', 'CAC Basic Premium', 'CAC Advanced (with Directors)'][i], priceKey: ['TECHHUB_DATA_CAC_BASIC', 'TECHHUB_DATA_CAC_PREMIUM', 'TECHHUB_DATA_CAC_ADVANCE'][i], fields: [{ name: 'rc_number', label: 'RC / BN number' }, { name: 'company_type', label: 'Company type', options: COMPANY_TYPES }] })),
  { code: 'scuml', label: 'SCUML Verification', priceKey: 'TECHHUB_DATA_SCUML', fields: [{ name: 'company_number', label: 'Company / SCUML number' }] },
  { code: 'voters_card', label: "Voter's Card (VIN)", priceKey: 'TECHHUB_DATA_VOTERS_CARD', fields: [{ name: 'number', label: 'VIN' }, { name: 'first_name', label: 'First name' }, { name: 'last_name', label: 'Last name' }, { name: 'dob', label: 'Date of birth', type: 'date' }, { name: 'state', label: 'State' }, { name: 'lga', label: 'LGA' }] },
  { code: 'drivers_license', label: "Driver's Licence (FRSC)", priceKey: 'TECHHUB_DATA_DRIVERS_LICENSE', fields: [{ name: 'number', label: 'Licence number' }, { name: 'first_name', label: 'First name' }, { name: 'last_name', label: 'Last name' }] },
  { code: 'passport', label: 'International Passport', priceKey: 'TECHHUB_DATA_PASSPORT', fields: [{ name: 'number', label: 'Passport number' }, { name: 'nin', label: '11 digit NIN' }, { name: 'dob', label: 'Date of birth', type: 'date' }] },
  { code: 'plate_number', label: 'Vehicle Plate Number', priceKey: 'TECHHUB_DATA_PLATE_NUMBER', fields: [{ name: 'vehicle_number', label: 'Plate number' }] },
  { code: 'plate_advance', label: 'Vehicle Plate Number (Advanced)', priceKey: 'TECHHUB_DATA_PLATE_ADVANCE', fields: [{ name: 'vehicle_number', label: 'Plate number' }] },
  { code: 'vin_chassis', label: 'Vehicle Chassis / VIN', priceKey: 'TECHHUB_DATA_VIN_CHASSIS', fields: [{ name: 'vin', label: 'Chassis / VIN' }] },
  { code: 'bank_account', label: 'Bank Account Name', priceKey: 'TECHHUB_DATA_BANK_ACCOUNT', fields: [{ name: 'number', label: '10 digit account number' }, { name: 'bank_code', label: 'Bank code' }] },
  { code: 'bank_account_match', label: 'Bank Account Name Match', priceKey: 'TECHHUB_DATA_BANK_ACCOUNT_MATCH', fields: [{ name: 'number', label: '10 digit account number' }, { name: 'bank_code', label: 'Bank code' }, { name: 'customer_name', label: 'Name to compare' }] },
  { code: 'bvn_bank_verify', label: 'BVN and Bank Account Match', priceKey: 'TECHHUB_DATA_BVN_BANK_VERIFY', fields: [{ name: 'bvn', label: '11 digit BVN' }, { name: 'bankCode', label: 'Bank code' }, { name: 'bankAccount', label: '10 digit account number' }] },
  { code: 'meter_address', label: 'Electricity Meter Address', priceKey: 'TECHHUB_DATA_METER_ADDRESS', fields: [{ name: 'meter_number', label: 'Meter number' }, { name: 'electricity_company', label: 'Electricity company', options: ELECTRICITY_COMPANIES }] },
];

type Price = { service: string; unitPrice: number; isActive: boolean };
type LookupField = { name: string; allowed?: Record<string, string> | string[] };
type LookupService = { service: string; available?: boolean; fields?: LookupField[] };

export default function DataVerificationPage() {
  const [query] = useSearchParams();
  const product = PRODUCTS.find((item) => item.code === query.get('service')) ?? PRODUCTS[0];
  const [values, setValues] = useState<Record<string, string>>({});
  const [prices, setPrices] = useState<Record<string, Price>>({});
  const [providers, setProviders] = useState<Record<string, string>>({});
  const [lookupServices, setLookupServices] = useState<Record<string, LookupService>>({});
  const [showPin, setShowPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [reference, setReference] = useState('');

  useEffect(() => {
    setValues({}); setMessage(''); setError(''); setResult(null); setReference(''); setProcessing(false);
  }, [product.code]);
  useEffect(() => {
    api.get<{ status: boolean; data: Price[] }>('/verification/prices')
      .then((response) => setPrices(Object.fromEntries((response.data ?? []).map((price) => [price.service, price]))))
      .catch(() => {});
    api.get<{ status: boolean; data: { providers?: Record<string, string>; lookup_catalog?: { data?: { services?: LookupService[] } } | null } }>('/verification/data-verify/options')
      .then((response) => {
        setProviders(response.data?.providers ?? {});
        const services = response.data?.lookup_catalog?.data?.services ?? [];
        setLookupServices(Object.fromEntries(services.map((item) => [item.service, item])));
      })
      .catch(() => {});
  }, []);

  const price = prices[product.priceKey];
  const selectedProvider = providers[product.code];
  const liveService = lookupServices[product.code];
  const upstreamUnavailable = selectedProvider === 'verifyplatform' && liveService?.available === false;
  const valid = useMemo(() => product.fields.every((field) => (values[field.name] ?? '').trim()), [product, values]);

  function optionsFor(fieldName: string, fallback?: string[]) {
    const allowed = liveService?.fields?.find((field) => field.name === fieldName)?.allowed;
    const values = Array.isArray(allowed) ? allowed : allowed ? Object.keys(allowed) : [];
    return values.length ? values : fallback;
  }

  async function submit(pin: string) {
    setBusy(true); setShowPin(false); setError(''); setMessage(''); setResult(null);
    const key = api.newIdempotencyKey();
    try {
      const response = await api.postPurchase<{ status: boolean; message: string; data: { reference: string; processing?: boolean; data?: Record<string, unknown> } }>(
        '/verification/data-verify', { service: product.code, fields: values, pin }, key, 120_000
      );
      setReference(response.data.reference);
      setMessage(response.message);
      setResult(response.data.data ?? null);
      setProcessing(response.data.processing === true);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Verification could not be completed. Please try again.');
    } finally { setBusy(false); }
  }

  const noRecord = /no record|not found|no matching/i.test(message);

  return <AppShell>
    <div className="mx-auto max-w-4xl px-4 py-8">
      <Link to="/dashboard" className="mb-5 inline-flex items-center gap-2 text-sm font-semibold text-slate-600"><ArrowLeft size={16}/>Dashboard</Link>
      <section className="rounded-2xl border border-parchment-line bg-white p-5 shadow-sm sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><div className="mb-2 flex items-center gap-2 text-sky-700"><SearchCheck size={22}/><span className="text-xs font-bold uppercase tracking-wide">K-TECH verification</span></div><h1 className="font-display text-2xl font-bold text-ink">{product.label}</h1><p className="mt-2 max-w-2xl text-sm text-slate-600">Enter the required information to run a secure lookup. Charges follow the selected provider’s rules. VerifyPlatform charges completed searches even when no record is found; qualifying provider failures are refunded.</p>{selectedProvider === 'verifyplatform' && <span className="mt-2 inline-flex rounded-full bg-sky-100 px-3 py-1 text-xs font-semibold text-sky-800">VerifyPlatform lookup</span>}</div>
          <div className="rounded-xl bg-sky-50 px-4 py-3 text-sm font-bold text-sky-900">{price ? `₦${price.unitPrice.toLocaleString()}` : 'Loading price…'}</div>
        </div>
        <form className="mt-7 grid gap-4 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); setShowPin(true); }}>
          {product.fields.map((field) => { const options = optionsFor(field.name, field.options); return <label key={field.name} className="block text-sm font-semibold text-slate-700">{field.label}
            {options ? <select value={values[field.name] ?? ''} onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} className="mt-1 w-full rounded-xl border border-slate-300 bg-white p-3" required><option value="">Select {field.label.toLowerCase()}</option>{options.map((option) => <option key={option} value={option}>{option}</option>)}</select>
              : <input type={field.type ?? 'text'} value={values[field.name] ?? ''} onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} className="mt-1 w-full rounded-xl border border-slate-300 bg-white p-3" required />}
          </label>; })}
          <div className="sm:col-span-2"><button disabled={busy || processing || !valid || !price || !price.isActive || upstreamUnavailable} className="flex w-full items-center justify-center gap-2 rounded-xl bg-gold-500 py-3 font-display font-semibold text-ink disabled:opacity-50">{busy ? <><Loader2 size={17} className="animate-spin"/>Checking…</> : processing ? 'Request is being checked' : 'Continue to PIN confirmation'}</button>{(!price?.isActive || upstreamUnavailable) && <p className="mt-2 text-sm text-rose-700">This service is temporarily unavailable.</p>}</div>
        </form>
        {error && <div role="alert" className="mt-5 flex items-start gap-2 rounded-xl bg-rose-50 p-4 text-sm text-rose-800"><XCircle size={18} className="shrink-0"/>{error}</div>}
        {message && <div className={`mt-5 rounded-xl p-4 text-sm ${noRecord ? 'bg-amber-50 text-amber-950' : 'bg-emerald-50 text-emerald-900'}`}><p className="flex items-center gap-2 font-semibold">{noRecord ? <SearchCheck size={18}/> : <CheckCircle2 size={18} />}{message}</p>{reference && <p className="mt-2 text-xs">Reference: {reference}</p>}
          {result && <dl className="mt-4 grid gap-2 border-t border-emerald-200 pt-3 sm:grid-cols-2">{Object.entries(result).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value)).map(([key, value]) => <div key={key} className="rounded-lg bg-white/70 p-3"><dt className="text-xs uppercase text-slate-500">{key.replaceAll('_', ' ')}</dt><dd className="mt-1 break-words font-semibold">{String(value)}</dd></div>)}</dl>}
        </div>}
      </section>
    </div>
    <PinConfirmDialog open={showPin} onClose={() => setShowPin(false)} onVerified={submit}/>
  </AppShell>;
}
