import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import LanguageSwitcher from '../components/LanguageSwitcher';
import SeoHead from '../components/SeoHead';
import { API_BASE as SHARED_API_BASE } from '../lib/api';
import {
  AlertTriangle,
  ArrowUpRight,
  BadgeCheck,
  Banknote,
  ChevronDown,
  Copy,
  FileText,
  Fingerprint,
  GraduationCap,
  Hourglass,
  KeyRound,
  Landmark,
  LayoutDashboard,
  ListChecks,
  Signal,
  Smartphone,
  Wallet as WalletIcon,
  Webhook
} from 'lucide-react';

const API_BASE = `${SHARED_API_BASE}/api/v1`;

const SECTIONS = [
  { id: 'auth', key: 'auth' },
  { id: 'wallet', key: 'wallet' },
  { id: 'subscriptions', key: 'subscriptions' },
  { id: 'data-airtime', key: 'dataAirtime' },
  { id: 'result-pins', key: 'resultPins' },
  { id: 'nin', key: 'nin' },
  { id: 'bvn', key: 'bvn' },
  { id: 'async', key: 'async' },
  { id: 'identity', key: 'identity' },
  { id: 'transactions', key: 'transactions' },
  { id: 'webhooks', key: 'webhooks' },
  { id: 'errors', key: 'errors' }
];

export default function PartnerApiDocsPage() {
  const { t } = useTranslation();
  const [active, setActive] = useState('auth');

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <SeoHead
        title="K-TECH Partner API Documentation | NIN, BVN, CAC, VTU & Exam APIs"
        description="Technical documentation for K-TECH SOLUTIONS partner APIs: NIN verification, BVN slips and retrieval, NIN validation and personalization, CAC requests, data, airtime, JAMB services, and WAEC, NECO, NABTEB and NBAIS result tokens."
        path="/partner-docs"
        keywords={[
          'K-TECH API documentation', 'KTECH partner API docs', 'NIN API endpoint', 'NIN verification API docs',
          'BVN API endpoint', 'BVN verification API docs', 'BVN retrieval API', 'NIN validation API',
          'NIN personalization API', 'CAC API endpoint', 'VTU API documentation', 'airtime API endpoint',
          'data API endpoint', 'WAEC PIN API', 'NECO token API', 'NABTEB PIN API', 'NBAIS token API',
          'JAMB API Nigeria', 'partner webhook API'
        ]}
        schema={{
          '@context': 'https://schema.org',
          '@type': 'TechArticle',
          headline: 'K-TECH SOLUTIONS Partner API Documentation',
          description: 'Integration guide for K-TECH NIN, BVN, CAC, VTU, JAMB, result-token and webhook endpoints.',
          author: { '@type': 'Organization', name: 'K-TECH SOLUTIONS' },
          publisher: { '@id': 'https://k-tech.com.ng/#organization' },
          mainEntityOfPage: 'https://k-tech.com.ng/partner-docs',
          inLanguage: 'en-NG'
        }}
      />
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3">
          <div>
            <p className="font-bold">{t('partnerPortal.docs.pageTitle')}</p>
            <p className="text-xs text-slate-500">{t('partnerPortal.docs.pageSubtitle')}</p>
          </div>
          <div className="flex items-center gap-2">
            <LanguageSwitcher />
            <Link
              to="/partner-dashboard"
              className="flex items-center gap-2 rounded-lg bg-brand-700 px-3 py-2 text-sm font-semibold text-white"
            >
              <LayoutDashboard size={16} />
              {t('partnerPortal.header.dashboard')}
            </Link>
          </div>
        </div>
        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-5 pb-3 text-sm">
          {SECTIONS.map((s) => (
            <a
              key={s.id}
              href={`#${s.id}`}
              onClick={() => setActive(s.id)}
              aria-current={active === s.id ? 'location' : undefined}
              className={`shrink-0 rounded-full px-3 py-1.5 font-semibold transition ${
                active === s.id ? 'bg-brand-700 text-white' : 'text-slate-500 hover:bg-slate-100'
              }`}
            >
              {t(`partnerPortal.docs.sections.${s.key}`)}
            </a>
          ))}
        </nav>
      </header>

      <div className="mx-auto max-w-6xl space-y-6 px-5 py-8">
        <Card>
          <h1 className="text-2xl font-bold">{t('partnerPortal.docs.pageTitle')}</h1>
          <p className="mt-2 max-w-2xl text-slate-600">{t('partnerPortal.docs.intro')}</p>
          <div className="mt-4 flex flex-wrap gap-2 text-xs">
            <Badge>Base URL: {API_BASE}</Badge>
            <Badge>JSON over HTTPS</Badge>
            <Badge tone="green">60 req/min · 30 req/min on purchases</Badge>
          </div>
          <p className="mt-4 text-xs text-slate-500">
            {t('partnerPortal.docs.keyNotice')}{' '}
            <Link to="/partner-dashboard" className="font-semibold text-brand-700 underline">
              {t('partnerPortal.docs.keyNoticeLink')}
            </Link>{' '}
            {t('partnerPortal.docs.keyNoticeSuffix')}
          </p>
        </Card>

        <Section id="auth" icon={KeyRound} title={t('partnerPortal.docs.sections.auth')}>
          <p className="text-slate-600">
            <Trans i18nKey="partnerPortal.docs.auth.body" components={{ code: <code /> }} />
          </p>
          <CodeTabs
            curl={`curl -X POST ${API_BASE}/data/purchase \\\n  -H "X-API-Key: mdl_live_xxxxxxxxxxxxxxxxxxxx" \\\n  -H "Idempotency-Key: order-8821" \\\n  -H "Content-Type: application/json" \\\n  -d '{"network":"MTN","plan_id":"mtn-1gb-30d","phone":"08012345678"}'`}
            javascript={`await fetch("${API_BASE}/data/purchase", {\n  method: "POST",\n  headers: {\n    "X-API-Key": "mdl_live_xxxxxxxxxxxxxxxxxxxx",\n    "Idempotency-Key": "order-8821",\n    "Content-Type": "application/json"\n  },\n  body: JSON.stringify({ network: "MTN", plan_id: "mtn-1gb-30d", phone: "08012345678" })\n});`}
            php={`$ch = curl_init("${API_BASE}/data/purchase");\ncurl_setopt_array($ch, [\n  CURLOPT_POST => true,\n  CURLOPT_HTTPHEADER => [\n    "X-API-Key: mdl_live_xxxxxxxxxxxxxxxxxxxx",\n    "Idempotency-Key: order-8821",\n    "Content-Type: application/json"\n  ],\n  CURLOPT_POSTFIELDS => json_encode(["network" => "MTN", "plan_id" => "mtn-1gb-30d", "phone" => "08012345678"]),\n  CURLOPT_RETURNTRANSFER => true\n]);\n$response = curl_exec($ch);`}
          />
          <p className="mt-3 text-xs text-slate-500">
            <Trans i18nKey="partnerPortal.docs.auth.idempotencyNote" components={{ code: <code /> }} />
          </p>
        </Section>

        <Section id="wallet" icon={WalletIcon} title={t('partnerPortal.docs.sections.wallet')}>
          <p className="text-slate-600">{t('partnerPortal.docs.wallet.intro')}</p>
          <EndpointCard method="GET" path="/wallet/balance" title={t('partnerPortal.docs.wallet.balance')} icon={Banknote}>
            <ResponseExample json={`{\n  "status": true,\n  "data": { "balance": 45250, "currency": "NGN" }\n}`} />
          </EndpointCard>
          <EndpointCard method="POST" path="/wallet/funding-account" title={t('partnerPortal.docs.wallet.createAccount')} icon={Landmark}>
            <p className="text-sm text-slate-600">{t('partnerPortal.docs.wallet.createAccountBody')}</p>
            <ResponseExample json={`{\n  "status": true,\n  "data": {\n    "balance": 45250,\n    "virtual_account_number": "9012345678",\n    "virtual_account_bank": "Wema Bank"\n  }\n}`} />
          </EndpointCard>
          <EndpointCard method="POST" path="/wallet/fund/dynamic" title={t('partnerPortal.docs.wallet.dynamic')} icon={ArrowUpRight}>
            <ParamsTable rows={[{ name: 'amount', type: 'number', required: true, desc: 'Amount in Naira to fund' }]} />
            <ResponseExample json={`{\n  "status": true,\n  "data": { "amount": 5000, "reference": "MDL-FUND-8821", "account_number": "9019283746" }\n}`} />
          </EndpointCard>
        </Section>

        <Section id="subscriptions" icon={WalletIcon} title={t('partnerPortal.docs.sections.subscriptions')}>
          <p className="text-slate-600">Subscription plan assignment and service pricing are managed by K-Tech administrators. These API-key endpoints return the assigned plan name, enabled services and payment details without returning the partner company's name. A partner cannot choose or switch its own plan.</p>
          <EndpointCard method="GET" path="/subscriptions" title="View assigned plan and services" icon={WalletIcon}>
            <ResponseExample json={`{
  "status": true,
  "data": {
    "current": null,
    "assigned": {
      "code": "NIMC_TIER_2",
      "name": "NIMC AGREGATOR TIER 2 = NOVICE",
      "price": 25000,
      "is_active": true,
      "service_rules": [
        { "category": "NIN_SLIPS", "label": "All NIN slips", "enabled": true, "fixed_price": 80, "discount_percent": 0 },
        { "category": "AIRTIME", "label": "Airtime", "enabled": true, "fixed_price": null, "discount_percent": 2 }
      ]
    },
    "checkout": null
  }
}`} />
          </EndpointCard>
          <EndpointCard method="POST" path="/subscriptions/checkout" title="Generate exact KatPay payment" icon={ArrowUpRight}>
            <p className="text-sm text-slate-600">Send an empty JSON object. The server uses the plan assigned by the administrator and reuses an existing pending payment when available; do not send a plan ID.</p>
            <ResponseExample json={`{
  "status": true,
  "message": "Exact KatPay subscription payment is ready.",
  "data": {
    "reference": "NIMC-SUB-1798635012200-NAJC7WQM",
    "plan_name": "NIMC AGREGATOR TIER 2 = NOVICE",
    "amount": 25000,
    "account_number": "0123456789",
    "account_name": "KATPAY / PARTNER NAME",
    "bank_name": "WEMA BANK",
    "expires_at": "2026-12-30T14:20:12.000Z",
    "checkout_url": "https://katpay.co/pay/example",
    "status": "pending",
    "message": null
  }
}`} />
          </EndpointCard>
          <EndpointCard method="GET" path="/subscriptions/checkout/:reference" title="Check subscription payment status" icon={Banknote}>
            <ResponseExample json={`{
  "status": true,
  "data": { "status": "pending", "reference": "NIMC-SUB-1798635012200-NAJC7WQM" }
}`} />
          </EndpointCard>
          <Callout>Call these endpoints from your backend server and keep the <code>X-API-Key</code> out of public browser code.</Callout>
        </Section>

        <Section id="data-airtime" icon={Signal} title={t('partnerPortal.docs.sections.dataAirtime')}>
          <EndpointCard method="GET" path="/data/plans/:network/categories" title={t('partnerPortal.docs.dataAirtime.categories')} icon={Signal} />
          <EndpointCard method="GET" path="/data/plans/:network" title={t('partnerPortal.docs.dataAirtime.plans')} icon={Signal}>
            <ParamsTable rows={[{ name: 'category', type: 'string', required: false, desc: 'Query param - filter by category (e.g. SME, GIFTING)' }]} />
          </EndpointCard>
          <EndpointCard method="POST" path="/data/purchase" title={t('partnerPortal.docs.dataAirtime.buyData')} icon={Signal} rateNote="30/min">
            <ParamsTable
              rows={[
                { name: 'network', type: 'string', required: true, desc: 'MTN, GLO, AIRTEL, or 9MOBILE' },
                { name: 'plan_id', type: 'string', required: true, desc: 'From the plans list above' },
                { name: 'phone', type: 'string', required: true, desc: 'Recipient phone number' }
              ]}
            />
            <ResponseExample json={`{\n  "status": true,\n  "message": "Transaction processed",\n  "data": { "reference": "MDL-...", "status": "success", "amount": 350, "balance_after": 44900 }\n}`} />
          </EndpointCard>
          <EndpointCard method="POST" path="/airtime/purchase" title={t('partnerPortal.docs.dataAirtime.buyAirtime')} icon={Smartphone} rateNote="30/min">
            <ParamsTable
              rows={[
                { name: 'network', type: 'string', required: true, desc: 'MTN, GLO, AIRTEL, or 9MOBILE' },
                { name: 'phone', type: 'string', required: true, desc: 'Recipient phone number' },
                { name: 'amount', type: 'number', required: true, desc: 'Naira, up to 500,000' }
              ]}
            />
          </EndpointCard>
          <Callout>
            <Trans i18nKey="partnerPortal.docs.dataAirtime.pendingNote" components={{ code: <code /> }} />
          </Callout>
        </Section>

        <Section id="result-pins" icon={GraduationCap} title={t('partnerPortal.docs.sections.resultPins')}>
          <p className="text-slate-600">Buy prepaid WAEC, NECO, NABTEB and NBAIS result-checker cards from your partner wallet. PINs and serial numbers are returned only after a successful stock allocation.</p>
          <Callout>This service requires Full API access. Purchases are debited from your partner wallet, and each request can buy from 1 to 10 cards.</Callout>
          <EndpointCard method="GET" path="/result-pins/prices" title="List result-checker prices and stock" icon={GraduationCap}>
            <p className="text-sm text-slate-600">Prices reflect your partner account rate. <code>in_stock</code> is the quantity available at the time of the request. An inactive service cannot be purchased.</p>
            <ResponseExample json={`{
  "status": true,
  "data": [
    { "exam_type": "WAEC", "service": "WAEC_PIN", "label": "WAEC Result Checker PIN", "unit_price": 5150, "in_stock": 24, "is_active": true },
    { "exam_type": "NECO", "service": "NECO_PIN", "label": "NECO Result Checker Token", "unit_price": 2150, "in_stock": 9, "is_active": true },
    { "exam_type": "NABTEB", "service": "NABTEB_PIN", "label": "NABTEB Result Checker PIN", "unit_price": 900, "in_stock": 3, "is_active": true },
    { "exam_type": "NBAIS", "service": "NBAIS_PIN", "label": "NBAIS Result Checker Token", "unit_price": 900, "in_stock": 5, "is_active": true }
  ]
}`} />
          </EndpointCard>
          <EndpointCard method="POST" path="/result-pins/:exam/purchase" title="Purchase result-checker token(s)" icon={GraduationCap} rateNote="30/min">
            <p className="text-sm text-slate-600">Replace <code>:exam</code> with <code>WAEC</code>, <code>NECO</code>, <code>NABTEB</code> or <code>NBAIS</code>. Each purchase requires a unique <code>Idempotency-Key</code>. Reuse that same key only when retrying the same order.</p>
            <ul className="list-inside list-disc text-sm text-slate-600">
              <li><code>POST /result-pins/WAEC/purchase</code></li>
              <li><code>POST /result-pins/NECO/purchase</code></li>
              <li><code>POST /result-pins/NABTEB/purchase</code></li>
              <li><code>POST /result-pins/NBAIS/purchase</code></li>
            </ul>
            <ParamsTable rows={[{ name: 'quantity', type: 'integer', required: true, desc: 'Number of cards to buy, from 1 to 10' }]} />
            <ResponseExample title="Successful purchase" json={`{
  "status": true,
  "message": "Purchase successful",
  "data": {
    "reference": "MDL-1797790000000-AB12CD34",
    "exam_type": "NBAIS",
    "quantity": 2,
    "unit_price": 900,
    "amount": 1800,
    "pins": ["1234-5678-9012", "2345-6789-0123"],
    "serials": ["NBAIS-001", "NBAIS-002"],
    "balance_after": 43450
  }
}`} />
            <Callout>Keep the PIN response private and show it only to the partner account that submitted the purchase. The API never returns stocked PINs through the price endpoint.</Callout>
            <p className="text-sm text-slate-600">If there is not enough stock, the API returns HTTP 409 with <code>RESULT_PIN_OUT_OF_STOCK</code> and reverses the wallet debit. A blank item in <code>serials</code> means that card did not have a serial number.</p>
          </EndpointCard>
        </Section>

        <Section id="nin" icon={Fingerprint} title={t('partnerPortal.docs.sections.nin')}>
          <p className="text-slate-600">{t('partnerPortal.docs.nin.intro')}</p>
          <p className="mt-2 text-sm text-slate-600"><strong>Managed routing:</strong> NIN and BVN lookups follow K-Tech provider routing. If a provider confirms no record, the request may continue to the next configured route. Temporary errors and unconfirmed results are not retried. Upstream routing is managed by K-Tech and may change; integrations should rely on this API contract rather than a specific upstream provider.</p>
          <Callout>
            For a faster submit response, append <code>?async=1</code> to any NIN/BVN slip submit endpoint. It returns <code>202 Accepted</code> with a reference; poll <code>GET /verification/slip/:reference</code> until its state is <code>success</code>, <code>failed</code>, or <code>review</code>. The legacy synchronous response remains available when this query is omitted. Keep using the same <code>Idempotency-Key</code> for retries and do not resubmit a pending request.
          </Callout>
          <TieredEndpointCard
            method="POST"
            path="/verification/nin/by-nin"
            title="NIN Verification by NIN Number"
            tiers={['premium', 'standard', 'regular', 'vnin']}
            rows={[
              { name: 'nin', type: 'string', required: true, desc: '11-digit NIN' },
              { name: 'tier', type: 'string', required: true, desc: 'premium, standard, regular, or vnin' },
              { name: 'version', type: 'string', required: false, desc: 'v1 (default), v2, or managed. Version selects the matching partner price; provider routing follows K-Tech configured order and can continue after confirmed no record.' }
            ]}
          />
          <TieredEndpointCard
            method="POST"
            path="/verification/nin/by-phone"
            title="NIN Verification by Phone Number"
            tiers={['premium', 'standard', 'regular']}
            rows={[
              { name: 'phone', type: 'string', required: true, desc: 'Phone number registered to the NIN' },
              { name: 'tier', type: 'string', required: true, desc: 'premium, standard, or regular' },
              { name: 'version', type: 'string', required: false, desc: 'v1 (default), v2, v3, or v4. Version selects the matching partner price; every version follows K-Tech configured order and can continue after confirmed no record.' }
            ]}
          />
          <EndpointCard method="POST" path="/verification/nin/personal-info" title="NIN Personal Information Slip" icon={FileText}>
            <p className="mb-3 text-xs text-slate-500">
              Returns the Personal Information report (identity details with photograph) as a PDF. Field names in <code>user_data</code> are display labels and can vary by what the provider returns; <code>photo</code> is included when available. Send <strong>exactly one</strong> of{' '}
              <code>nin</code> or <code>phone</code>; sending both, or neither, returns <code>422</code>. Requires an{' '}
              <code>Idempotency-Key</code> header. Billed as the NIN Personal Information price (by NIN) or the by-Phone Personal Information
              price (by phone), and refunded automatically if the lookup fails.
            </p>
            <ParamsTable
              rows={[
                { name: 'nin', type: 'string', required: false, desc: '11-digit NIN. Use this OR phone' },
                { name: 'phone', type: 'string', required: false, desc: '11-digit phone number registered to the NIN. Use this OR nin' }
              ]}
            />
            <ResponseExample
              json={`{\n  "status": true,\n  "message": "Personal information slip generated successfully",\n  "data": {\n    "reference": "MDL-...",\n    "balance_after": 44780,\n    "user_data": { "First Name": "...", "Last Name": "...", "Date of Birth": "...", "photo": "<base64 image>" },\n    "pdf_base64": "..."\n  }\n}`}
            />
          </EndpointCard>
          <EndpointCard method="POST" path="/verification/nin/by-demographic" title="NIN Verification by Demographic Details" icon={Fingerprint}>
            <ParamsTable
              rows={[
                { name: 'firstname', type: 'string', required: true, desc: '' },
                { name: 'lastname', type: 'string', required: true, desc: '' },
                { name: 'dob', type: 'string', required: true, desc: 'YYYY-MM-DD' },
                { name: 'gender', type: 'string', required: false, desc: 'MALE or FEMALE' }
              ]}
            />
          </EndpointCard>
        </Section>

        <Section id="bvn" icon={BadgeCheck} title={t('partnerPortal.docs.sections.bvn')}>
          <TieredEndpointCard
            method="POST"
            path="/verification/bvn/slip"
            title="BVN Verification Slip"
            tiers={['premium', 'standard']}
            rows={[
              { name: 'bvn', type: 'string', required: true, desc: '11-digit BVN' },
              { name: 'tier', type: 'string', required: true, desc: 'premium or standard' }
            ]}
          />
        </Section>

        <Section id="async" icon={Hourglass} title={t('partnerPortal.docs.sections.async')}>
          <p className="text-slate-600">
            <Trans i18nKey="partnerPortal.docs.async.intro" components={{ code: <code />, bold: <strong /> }} />
          </p>
          <Callout>
            {t('partnerPortal.docs.async.pollNote')}{' '}
            <Link to="/partner-dashboard" className="font-semibold underline">
              {t('partnerPortal.docs.async.pollNoteLink')}
            </Link>{' '}
            {t('partnerPortal.docs.async.pollNoteSuffix')}
          </Callout>
          <AsyncServiceCard
            title="NIN Validation"
            desc="Validate a NIN against a specific issue type. Send an Idempotency-Key, then use the returned ticket ID to check the result."
            submitPath="/verification/nin/validation"
            checkPath="/verification/nin/validation/:ticketId"
            rows={[
              { name: 'nin', type: 'string', required: true, desc: '11-digit NIN' },
              { name: 'validation_type', type: 'string', required: false, desc: 'nin_validation, v.nin_validation, no_record, sim, modification, photo_error, bank_validation, update_records, or jamb_validation' }
            ]}
          />
          <AsyncServiceCard
            title="NIN Personalization"
            desc="Submit a personalization request by NIMC tracking ID. Send an Idempotency-Key, then use the returned ticket ID to check the result."
            submitPath="/verification/nin/personalization"
            checkPath="/verification/nin/personalization/:ticketId"
            rows={[{ name: 'tracking_id', type: 'string', required: true, desc: 'NIMC tracking ID' }]}
          />
          <AsyncServiceCard
            title="BVN Retrieval by Phone"
            desc="POST a BVN retrieval request with the account holder's name and registered phone number. It enters the manual processing queue as pending. Use the returned ticket ID with the status endpoint to follow the request."
            submitPath="/verification/bvn/retrieval"
            checkPath="/verification/bvn/retrieval/:ticketId"
            rows={[
              { name: 'first_name', type: 'string', required: true, desc: 'BVN holder first name' },
              { name: 'last_name', type: 'string', required: true, desc: 'BVN holder last name' },
              { name: 'phone_number', type: 'string', required: true, desc: '11-digit phone number linked to the BVN' }
            ]}
          />
          <AsyncServiceCard
            title="IPE Clearance"
            desc="Submit an IPE clearance request by tracking ID and the selected IPE issue type."
            submitPath="/verification/nin/ipe-clearance"
            checkPath="/verification/nin/ipe-clearance/:ticketId"
            rows={[
              { name: 'tracking_id', type: 'string', required: true, desc: 'Tracking ID' },
              { name: 'ipe_type', type: 'string', required: false, desc: 'get_old_tracking_id, inprocessing_error, tracking_is_being_processed, modification_ipe, or hit_blocked (defaults to inprocessing_error)' }
            ]}
          />
        </Section>

        <Section id="identity" icon={FileText} title={t('partnerPortal.docs.sections.identity')}>
          <p className="text-slate-600">
            Every manual, non-instant service the retail website offers is available here too. These are <strong>not instant</strong>:
            submitting one debits your wallet immediately and the request goes PENDING for an admin to review, exactly like a request
            submitted on the website itself. Poll <code>GET /identity/requests/:reference</code> below, or configure a{' '}
            <Link to="/partner-dashboard" className="font-semibold underline">webhook</Link> to be notified the moment an admin
            completes or declines it - a decline automatically refunds your wallet.
          </p>
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            TIN requests require the <code>FULL_API</code> partner tier and remain pending for manual admin processing. Send an
            <code> Idempotency-Key</code> header (8–128 characters) and reuse the same key if retrying. The accepted request is
            charged at the partner-specific TIN price; check its result through the request-status endpoint or your completion webhook.
          </div>
          <EndpointCard method="GET" path="/identity/tin-generation/prices" title="TIN Generation Prices" icon={Banknote}>
            <p className="text-sm text-slate-600">Returns the current prices assigned to this partner for company and individual TIN requests. Amounts are in naira.</p>
            <ResponseExample json={`{
  "status": true,
  "data": [
    { "tin_type": "company", "label": "TIN Certificate — Company", "amount": 2500 },
    { "tin_type": "individual", "label": "TIN Certificate — Individual", "amount": 1500 }
  ]
}`} />
          </EndpointCard>
          <EndpointCard method="POST" path="/identity/tin-generation" title="Submit TIN Generation Request" icon={FileText}>
            <p className="text-sm text-slate-600">Choose one request body by setting <code>tin_type</code> to <code>company</code> or <code>individual</code>. A company CAC status report is optional; if supplied, it must be a base64-encoded PDF, JPEG, or PNG up to 4 MB.</p>
            <ParamsTable rows={[
              { name: 'tin_type', type: 'string', required: true, desc: 'company or individual; determines the required fields below' },
              { name: 'business_type', type: 'string', required: false, desc: 'Company request: business type (2–200 characters)' },
              { name: 'business_reg_no', type: 'string', required: false, desc: 'Company request: CAC registration number (3–40 characters)' },
              { name: 'cac_status_report', type: 'object', required: false, desc: 'Company request only: { name, mime_type, base64 }; PDF, JPEG, or PNG, max 4 MB' },
              { name: 'nin', type: 'string', required: false, desc: 'Individual request: exactly 11 digits' },
              { name: 'first_name', type: 'string', required: false, desc: 'Individual request: first name' },
              { name: 'middle_name', type: 'string', required: false, desc: 'Individual request: optional middle name' },
              { name: 'last_name', type: 'string', required: false, desc: 'Individual request: last name' },
              { name: 'date_of_birth', type: 'string', required: false, desc: 'Individual request: YYYY-MM-DD' }
            ]} />
            <ResponseExample title="Company request body" json={`{
  "tin_type": "company",
  "business_type": "Limited Liability Company",
  "business_reg_no": "RC123456",
  "cac_status_report": {
    "name": "cac-status-report.pdf",
    "mime_type": "application/pdf",
    "base64": "BASE64_FILE_CONTENT"
  }
}`} />
            <ResponseExample title="Individual request body" json={`{
  "tin_type": "individual",
  "nin": "12345678901",
  "first_name": "Amina",
  "middle_name": "Bello",
  "last_name": "Usman",
  "date_of_birth": "1996-05-18"
}`} />
            <ResponseExample title="Accepted response (HTTP 201)" json={`{
  "status": true,
  "message": "TIN generation request received and queued for manual processing.",
  "data": {
    "reference": "MDL-...",
    "balanceAfter": 45250,
    "status": "pending"
  }
}`} />
          </EndpointCard>
          <EndpointCard method="POST" path="/identity/nin-modification" title="NIN Modification" icon={FileText}>
            <ParamsTable rows={[
              { name: 'type', type: 'string', required: true, desc: 'One of the NIN modification types (see the website for the current list)' },
              { name: 'values', type: 'object', required: true, desc: 'Field values for the chosen type' }
            ]} />
          </EndpointCard>
          <EndpointCard method="POST" path="/identity/bvn-modification" title="BVN Modification" icon={FileText}>
            <ParamsTable rows={[
              { name: 'type', type: 'string', required: true, desc: 'One of the BVN modification types' },
              { name: 'values', type: 'object', required: true, desc: 'Field values for the chosen type' }
            ]} />
          </EndpointCard>
          <EndpointCard method="POST" path="/identity/bvn-crm" title="BVN CRM Ticket Follow-up" icon={FileText}>
            <ParamsTable rows={[{ name: 'ticket_id', type: 'string', required: true, desc: '8-digit CRM ticket ID' }]} />
          </EndpointCard>
          <EndpointCard method="POST" path="/identity/bvn-license-onboarding" title="BVN License Onboarding" icon={FileText}>
            <ParamsTable rows={[
              { name: 'geo_political_zone', type: 'string', required: true, desc: 'North Central, North East, North West, South East, South South, or South West' },
              { name: 'consent', type: 'boolean', required: true, desc: 'Must be true' },
              { name: '...fields', type: 'string', required: true, desc: 'Agent/applicant fields - see the website form for the current list' }
            ]} />
          </EndpointCard>
          <EndpointCard method="POST" path="/identity/newspaper-publication" title="Newspaper Publication" icon={FileText}>
            <ParamsTable rows={[{ name: 'values', type: 'object', required: true, desc: 'Field values - see the website form for the current list' }]} />
          </EndpointCard>
          <EndpointCard method="POST" path="/identity/birth-attestation" title="Birth Attestation" icon={FileText}>
            <ParamsTable rows={[{ name: 'values', type: 'object', required: true, desc: 'Field values - see the website form for the current list' }]} />
          </EndpointCard>
          <EndpointCard method="POST" path="/identity/cac" title="CAC Business Registration" icon={FileText}>
            <ParamsTable rows={[
              { name: 'type', type: 'string', required: true, desc: 'sole, partnership, or llc' },
              { name: 'proposed_name_1', type: 'string', required: true, desc: 'First choice business name' },
              { name: 'proposed_name_2', type: 'string', required: false, desc: 'Second choice business name' },
              { name: 'details', type: 'object', required: true, desc: 'Applicant details - see the website form for the current list' }
            ]} />
          </EndpointCard>
          <EndpointCard method="POST" path="/identity/jamb" title="JAMB Services" icon={FileText}>
            <ParamsTable rows={[
              { name: 'service', type: 'string', required: true, desc: 'cbt_practice_software, original_result, admission_letter, exam_slip, result_slip, admission_status, reprint_registration_slip, reprint_change_of_course_slip, reprint_original_result_slip, caps_score_screenshot, retrieve_jamb_email, check_olevel_upload, reprint_indemnity_form, or check_transfer_approval. Unpriced items become available after admin sets a price and activates them.' },
              { name: 'registration_number', type: 'string', required: true, desc: 'JAMB Registration Number' },
              { name: 'candidate_full_name', type: 'string', required: true, desc: 'Candidate full name' },
              { name: 'exam_year', type: 'number', required: true, desc: '4-digit exam year' }
            ]} />
          </EndpointCard>
          <EndpointCard method="GET" path="/identity/requests/:reference" title="Check a Request's Status" icon={FileText}>
            <ResponseExample json={`{\\n  "status": true,\\n  "data": {\\n    "reference": "MDL-...",\\n    "type": "cac_service_request",\\n    "status": "success",\\n    "delivered_file_base64": "...",\\n    "delivered_file_name": "certificate.pdf",\\n    "admin_note": null\\n  }\\n}`} />
          </EndpointCard>
        </Section>

        <Section id="transactions" icon={ListChecks} title={t('partnerPortal.docs.sections.transactions')}>
          <EndpointCard method="GET" path="/transactions/:reference" title={t('partnerPortal.docs.transactions.lookup')} icon={ListChecks}>
            <ResponseExample json={`{\n  "status": true,\n  "data": { "reference": "MDL-...", "status": "success", "type": "data_purchase", "amount": 350, "balance_after": 44900 }\n}`} />
          </EndpointCard>
          <EndpointCard method="GET" path="/transactions" title={t('partnerPortal.docs.transactions.list')} icon={ListChecks} />
        </Section>

        <Section id="webhooks" icon={Webhook} title={t('partnerPortal.docs.sections.webhooks')}>
          <p className="text-slate-600">
            {t('partnerPortal.docs.webhooks.intro')}{' '}
            <Link to="/partner-dashboard" className="font-semibold text-brand-700 underline">
              {t('partnerPortal.docs.webhooks.introLink')}
            </Link>{' '}
            {t('partnerPortal.docs.webhooks.introSuffix')}
          </p>
          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
            <p className="font-semibold">{t('partnerPortal.docs.webhooks.headers')}</p>
            <CodeBlock code={'X-MDL-Event: transaction.updated\nX-MDL-Signature: sha256=<HMAC-SHA256 of the raw body>'} />
          </div>
          <ResponseExample
            title={t('partnerPortal.docs.webhooks.payload')}
            json={`{\n  "event": "transaction.updated",\n  "data": {\n    "reference": "MDL-20260904-ABC123",\n    "status": "success",\n    "type": "data_purchase",\n    "amount": 350,\n    "message": "Transaction processed"\n  }\n}`}
          />
          <Callout>
            <Trans i18nKey="partnerPortal.docs.webhooks.note" components={{ code: <code /> }} />
          </Callout>
        </Section>

        <Section id="errors" icon={AlertTriangle} title={t('partnerPortal.docs.sections.errors')}>
          <p className="text-slate-600">
            <Trans i18nKey="partnerPortal.docs.errors.intro" components={{ code: <code /> }} />
          </p>
          <ResponseExample json={`{\n  "status": false,\n  "message": "Insufficient wallet balance",\n  "code": "INSUFFICIENT_BALANCE"\n}`} />
          <div className="mt-4 space-y-2">
            {[
              { code: 200, tone: 'green', desc: t('partnerPortal.docs.errors.code200') },
              { code: 400, tone: 'red', desc: t('partnerPortal.docs.errors.code400') },
              { code: 401, tone: 'red', desc: t('partnerPortal.docs.errors.code401') },
              { code: 404, tone: 'red', desc: t('partnerPortal.docs.errors.code404') },
              { code: 422, tone: 'amber', desc: t('partnerPortal.docs.errors.code422') },
              { code: 429, tone: 'amber', desc: t('partnerPortal.docs.errors.code429') }
            ].map((row) => (
              <div key={row.code} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2">
                <span
                  className={`w-12 rounded-md px-2 py-0.5 text-center text-xs font-bold text-white ${
                    row.tone === 'green' ? 'bg-emerald-500' : row.tone === 'amber' ? 'bg-amber-500' : 'bg-rose-500'
                  }`}
                >
                  {row.code}
                </span>
                <span className="text-sm text-slate-600">{row.desc}</span>
              </div>
            ))}
          </div>
        </Section>
      </div>
    </main>
  );
}

// ── Shared bits ──────────────────────────────────────────────────────

function Card({ children }: { children: React.ReactNode }) {
  return <section className="rounded-2xl border border-slate-200 bg-white p-6">{children}</section>;
}

function Badge({ children, tone }: { children: React.ReactNode; tone?: 'green' }) {
  return (
    <span
      className={`rounded-full px-3 py-1 font-semibold ${
        tone === 'green' ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-brand-700'
      }`}
    >
      {children}
    </span>
  );
}

function Section({
  id,
  icon: Icon,
  title,
  children
}: {
  id: string;
  icon: typeof KeyRound;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-6">
      <div className="flex items-center gap-2">
        <Icon className="text-brand-700" size={20} />
        <h2 className="text-lg font-bold">{title}</h2>
      </div>
      <div className="mt-3 space-y-4">{children}</div>
    </section>
  );
}

function Callout({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-teal-200 bg-teal-50 p-4 text-sm leading-relaxed text-teal-900">
      {children}
    </div>
  );
}

function MethodBadge({ method }: { method: 'GET' | 'POST' }) {
  return (
    <span
      className={`rounded-md px-2 py-0.5 font-mono text-xs font-bold text-white ${
        method === 'GET' ? 'bg-blue-500' : 'bg-emerald-600'
      }`}
    >
      {method}
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="rounded-md bg-white/10 p-1.5 text-slate-300 hover:bg-white/20"
      title="Copy"
    >
      <Copy size={13} />
      {copied && <span className="ml-1 text-[10px]">Copied</span>}
    </button>
  );
}

function CodeBlock({ code }: { code: string }) {
  return (
    <div className="relative mt-2 overflow-x-auto rounded-lg bg-slate-900 p-3 pr-10">
      <pre className="text-xs leading-relaxed text-slate-100">
        <code>{code}</code>
      </pre>
      <div className="absolute right-2 top-2">
        <CopyButton text={code} />
      </div>
    </div>
  );
}

function CodeTabs({ curl, javascript, php }: { curl: string; javascript: string; php: string }) {
  const [tab, setTab] = useState<'curl' | 'javascript' | 'php'>('curl');
  const code = tab === 'curl' ? curl : tab === 'javascript' ? javascript : php;
  return (
    <div className="mt-3">
      <div className="flex gap-1 text-xs font-semibold">
        {(['curl', 'javascript', 'php'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-t-md px-3 py-1.5 ${tab === t ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-500'}`}
          >
            {t === 'curl' ? 'cURL' : t === 'javascript' ? 'JavaScript' : 'PHP'}
          </button>
        ))}
      </div>
      <CodeBlock code={code} />
    </div>
  );
}

function ParamsTable({ rows }: { rows: { name: string; type: string; required: boolean; desc: string }[] }) {
  const { t } = useTranslation();
  return (
    <table className="mt-3 w-full text-left text-xs">
      <thead>
        <tr className="border-b border-slate-200 text-slate-500">
          <th className="py-2 pr-3 font-semibold">{t('partnerPortal.docs.params.parameter')}</th>
          <th className="py-2 pr-3 font-semibold">{t('partnerPortal.docs.params.type')}</th>
          <th className="py-2 pr-3 font-semibold">{t('partnerPortal.docs.params.required')}</th>
          <th className="py-2 font-semibold">{t('partnerPortal.docs.params.description')}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {rows.map((r) => (
          <tr key={r.name}>
            <td className="py-2 pr-3 font-mono">{r.name}</td>
            <td className="py-2 pr-3 text-slate-500">{r.type}</td>
            <td className={`py-2 pr-3 font-semibold ${r.required ? 'text-rose-600' : 'text-slate-400'}`}>
              {r.required ? t('partnerPortal.docs.params.yes') : t('partnerPortal.docs.params.no')}
            </td>
            <td className="py-2 text-slate-600">{r.desc}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ResponseExample({ json, title }: { json: string; title?: string }) {
  const { t } = useTranslation();
  return (
    <div className="mt-3">
      <p className="text-xs font-semibold text-slate-500">{title ?? t('partnerPortal.docs.response')}</p>
      <CodeBlock code={json} />
    </div>
  );
}

function EndpointCard({
  method,
  path,
  title,
  icon: Icon,
  rateNote,
  children
}: {
  method: 'GET' | 'POST';
  path: string;
  title: string;
  icon: typeof KeyRound;
  rateNote?: string;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-slate-200">
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left">
        <div className="flex items-center gap-2.5">
          <Icon size={16} className="text-brand-700" />
          <div>
            <p className="text-sm font-bold">{title}</p>
            <p className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-slate-500">
              <MethodBadge method={method} /> {path}
              {rateNote && <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">{rateNote}</span>}
            </p>
          </div>
        </div>
        <ChevronDown size={16} className={`shrink-0 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && children && <div className="border-t border-slate-100 px-4 py-4">{children}</div>}
    </div>
  );
}

function TieredEndpointCard({
  method,
  path,
  title,
  tiers,
  rows
}: {
  method: 'GET' | 'POST';
  path: string;
  title: string;
  tiers: string[];
  rows: { name: string; type: string; required: boolean; desc: string }[];
}) {
  const [tier, setTier] = useState(tiers[0]);
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <p className="text-sm font-bold">{title}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {tiers.map((t) => (
          <button
            key={t}
            onClick={() => setTier(t)}
            className={`rounded-full border px-3 py-1 text-xs font-semibold capitalize ${
              tier === t ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-300 text-slate-600'
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      <p className="mt-3 flex items-center gap-2 font-mono text-xs text-slate-500">
        <MethodBadge method={method} /> {path}
      </p>
      <ParamsTable rows={rows} />
      <ResponseExample
        json={`{\n  "status": true,\n  "message": "PDF generated successfully",\n  "data": { "reference": "MDL-...", "balance_after": 44900, "pdf_base64": "..." }\n}`}
      />
    </div>
  );
}

function AsyncServiceCard({
  title,
  desc,
  submitPath,
  checkPath,
  rows
}: {
  title: string;
  desc: string;
  submitPath: string;
  checkPath: string;
  rows: { name: string; type: string; required: boolean; desc: string }[];
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <p className="text-sm font-bold">{title}</p>
      <p className="mt-1 text-xs text-slate-500">{desc}</p>
      <div className="mt-3 space-y-2">
        <EndpointCard method="POST" path={submitPath} title={t('partnerPortal.docs.async.submitRequest')} icon={Hourglass}>
          <ParamsTable rows={rows} />
          <ResponseExample json={`{\n  "status": true,\n  "data": { "reference": "MDL-...", "ticket_id": "TCK-8821", "status": "pending" }\n}`} />
        </EndpointCard>
        <EndpointCard method="GET" path={checkPath} title={t('partnerPortal.docs.async.checkStatus')} icon={ListChecks}>
          <ResponseExample json={`{\n  "status": true,\n  "data": { "ticket_id": "TCK-8821", "status": "success", "response": { } }\n}`} />
        </EndpointCard>
      </div>
    </div>
  );
}
