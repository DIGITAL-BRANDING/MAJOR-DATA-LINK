import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const origin = 'https://k-tech.com.ng';

const pages = [
  {
    slug: 'nin',
    title: 'NIN Services & Verification | K-TECH SOLUTIONS Nigeria',
    description: 'Use K-TECH SOLUTIONS for supported NIN verification, NIN slips, validation, personalization and identity service requests. Clear pricing and request updates.',
    keywords: 'NIN services Nigeria, NIN verification, NIN verification by phone, NIN slip, NIN validation, NIN personalization, NIN API Nigeria, K-Tech NIN',
    eyebrow: 'Identity services · Nigeria',
    heading: 'NIN services, made clearer and easier to follow.',
    intro: 'Choose the NIN service you need, review the available price before you submit, and follow your request from your K-TECH account.',
    summary: 'K-TECH SOLUTIONS brings supported NIN identity services together in one account. Depending on availability, you can request a NIN check by number or phone, supported NIN slips, validation, personalization, IPE clearance and other NIN workflows.',
    highlights: [
      ['NIN verification', 'Submit supported lookups by NIN or registered phone number, with other options shown when available.'],
      ['NIN slips and records', 'Choose from the NIN slip products currently available, including supported slip tiers.'],
      ['Requests and follow-up', 'Submit supported NIN validation, personalization, IPE clearance or other workflows and follow their status.']
    ],
    steps: ['Create an account or sign in.', 'Choose the NIN service and review its current price and requirements.', 'Submit the request and check its status or result in your account.'],
    caution: 'Only submit identity details when you have the person’s consent and a lawful reason to make the request. NIN information is sensitive; keep it private.',
    faqs: [
      ['Which NIN services can I use?', 'Supported NIN lookups, slips and request-based services are shown in the account. Options can depend on the service being enabled.'],
      ['How much does a NIN service cost?', 'The current price is shown in the service before payment. Different NIN products can have different prices.'],
      ['How do I know what happened to my request?', 'Sign in and check the service history or request status for the latest result available to K-TECH.']
    ],
    useHref: '/nin',
    useLabel: 'Open NIN services',
    apiLabel: 'Need NIN API access?'
  },
  {
    slug: 'bvn',
    title: 'BVN Verification & Retrieval Services | K-TECH SOLUTIONS',
    description: 'Request supported BVN verification slips and BVN retrieval through K-TECH SOLUTIONS. Review service requirements, current prices and request updates in your account.',
    keywords: 'BVN services Nigeria, BVN verification, BVN slip, BVN retrieval with phone number, BVN API Nigeria, BVN verification API, K-Tech BVN',
    eyebrow: 'Identity services · Nigeria',
    heading: 'BVN verification and retrieval, with a clear request trail.',
    intro: 'Use the BVN service that matches your need, see its current price before submitting, and check the request result from your account.',
    summary: 'K-TECH SOLUTIONS offers supported BVN verification slips and BVN retrieval workflows. Related BVN services may also be available; the account shows the options enabled for your use.',
    highlights: [
      ['BVN verification slips', 'Request an available BVN verification slip by BVN and view the result associated with your transaction.'],
      ['BVN retrieval with phone number', 'Use the supported retrieval flow and provide the registered phone and other details requested by the service.'],
      ['Status and history', 'Keep track of submitted requests and the updates available in your account.']
    ],
    steps: ['Sign in or create a K-TECH account.', 'Select the BVN product and check the displayed requirements and price.', 'Submit the request and follow the result in your account.'],
    caution: 'Use a BVN only with the owner’s consent and for an authorized purpose. Never share a BVN or verification result publicly.',
    faqs: [
      ['Can I retrieve a BVN with a phone number?', 'The BVN retrieval option is available when enabled. Follow the fields and instructions shown in the service form.'],
      ['Will every BVN request include a PDF?', 'The result format depends on the service and provider response. K-TECH shows the result and any document available for that request.'],
      ['Where can I see the price?', 'The current price appears in the BVN service before you confirm payment.']
    ],
    useHref: '/bvn',
    useLabel: 'Open BVN services',
    apiLabel: 'Need BVN API access?'
  },
  {
    slug: 'cac',
    title: 'CAC Business Registration Assistance | K-TECH SOLUTIONS',
    description: 'Submit supported CAC business registration requests with K-TECH SOLUTIONS. Review requirements, send supporting documents and follow request progress online.',
    keywords: 'CAC services Nigeria, CAC business name registration assistance, CAC registration support, business registration Nigeria, CAC API, K-Tech CAC',
    eyebrow: 'Business services · Nigeria',
    heading: 'Take the next step for your business registration.',
    intro: 'Send a supported CAC registration request through K-TECH, review the requirements first, and keep an eye on progress in your account.',
    summary: 'K-TECH provides assisted CAC business registration requests and supported CAC record checks. The service pages show the available options, price, and information needed for each request.',
    highlights: [
      ['Supported business requests', 'Choose an available business registration option in the CAC service form.'],
      ['CAC record checks', 'Use available CAC Basic, Premium or Advanced verification options, including director details where supported.'],
      ['Guided information and documents', 'Provide proposed business names and the applicant details requested for the selected service.'],
      ['Request updates', 'Follow progress and access delivered documents through your account when a request is completed.']
    ],
    steps: ['Open the CAC service and select an available registration type.', 'Enter the requested business and applicant information and attach required documents.', 'Review the displayed price, submit, and follow progress in your account.'],
    caution: 'K-TECH provides an assisted service request. CAC makes official registration decisions and issues official records through its own processes. Check the current CAC requirements before submitting.',
    faqs: [
      ['Which CAC registration types are available?', 'The current options are listed in the CAC service form. Availability and requirements can change.'],
      ['What documents do I need?', 'The form identifies the documents required for the selected request. Prepare clear, valid files that match the listed format and size limits.'],
      ['How do I get updates?', 'Sign in to your K-TECH account to follow the request status and access files delivered for your request.']
    ],
    useHref: '/cac',
    useLabel: 'Open CAC services',
    apiLabel: 'Need CAC API access?'
  },
  {
    slug: 'tin',
    title: 'Individual & Company TIN Services | K-TECH SOLUTIONS',
    description: 'Submit an individual or company TIN service request through K-TECH SOLUTIONS. Review the required details, current price and request progress online.',
    keywords: 'TIN services Nigeria, individual TIN request, company TIN request, TIN certificate Nigeria, tax identification number service, TIN API Nigeria, K-Tech TIN',
    eyebrow: 'Business and tax services · Nigeria',
    heading: 'Request individual or company TIN support in one place.',
    intro: 'Choose the TIN request that fits you, provide the requested details, and follow progress through your K-TECH account.',
    summary: 'K-TECH supports individual and company TIN requests and available TIN lookups. Options include checks by TIN, NIN, phone or CAC details, subject to the service shown in your account.',
    highlights: [
      ['Individual TIN requests', 'Submit the personal details requested in the individual service flow.'],
      ['Company TIN requests', 'Provide the business information requested for a company service request.'],
      ['TIN and tax lookups', 'Use enabled lookups by TIN, NIN, phone or CAC, plus other tax checks shown in the service page.'],
      ['Progress and delivery', 'Check updates in your account and access a delivered document there when available.']
    ],
    steps: ['Select individual or company TIN in the service form.', 'Complete the requested information and attach any required supporting file.', 'Review the price, submit your request and check its progress in your account.'],
    caution: 'Enter accurate information and submit only details you are authorized to provide. K-TECH’s request service does not replace guidance from the relevant tax authority.',
    faqs: [
      ['Can I request a TIN for a person or a company?', 'Both individual and company request flows are supported when enabled. Choose the relevant option in the service form.'],
      ['How long will processing take?', 'Timing depends on review and the process required for the request. Check the status shown in your account.'],
      ['Where will the completed document appear?', 'When a file is delivered for your request, you can access it through your K-TECH account.']
    ],
    useHref: '/tin',
    useLabel: 'Open TIN services',
    apiLabel: 'Need TIN API access?'
  },
  {
    slug: 'vtu',
    title: 'VTU Airtime & Data Services in Nigeria | K-TECH SOLUTIONS',
    description: 'Buy supported Nigerian network airtime and data with K-TECH SOLUTIONS. Review available bundles, confirm recipient details and track transactions in your account.',
    keywords: 'VTU Nigeria, buy airtime online Nigeria, buy data online Nigeria, MTN airtime, Airtel airtime, Glo airtime, 9mobile airtime, MTN data, Airtel data, Glo data, 9mobile data, airtime API Nigeria, data vending API, K-Tech VTU',
    eyebrow: 'Everyday digital services · Nigeria',
    heading: 'Airtime and data top-ups, easy to find and track.',
    intro: 'Choose a supported network, confirm the recipient and amount, then follow your top-up transaction from your K-TECH account.',
    summary: 'K-TECH provides airtime top-ups and data bundles for supported Nigerian networks. Bundle options and prices are shown before you confirm, and transaction history helps you follow each purchase.',
    highlights: [
      ['Airtime top-up', 'Send supported airtime denominations to a Nigerian phone number.'],
      ['Data bundles', 'Browse the available plans for supported networks and choose the bundle you need.'],
      ['Transaction records', 'Review transaction status and history in your account if you need to follow up.']
    ],
    steps: ['Choose airtime or data and select the supported network.', 'Enter the recipient number and verify the plan or amount.', 'Confirm the transaction and check its status in your account.'],
    caution: 'Double-check the phone number, network and bundle before confirming. Network and provider availability can affect delivery time.',
    faqs: [
      ['Which networks are available?', 'Supported networks and current data plans are listed in the purchase flow and may change.'],
      ['How do I avoid sending a top-up to the wrong number?', 'Check the recipient number and network carefully before you confirm the purchase.'],
      ['What if delivery is delayed?', 'Check the transaction status in your account first, then contact K-TECH support with the transaction reference if you still need help.']
    ],
    useHref: '/buy-airtime',
    alternateHref: '/buy-data',
    alternateLabel: 'Browse data bundles',
    useLabel: 'Open airtime top-up',
    apiLabel: 'Need VTU API access?'
  }
];

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));

function renderPage(page) {
  const canonical = `${origin}/services/${page.slug}/`;
  const features = page.highlights.map(([title, body]) => `
      <article class="feature-card"><span class="feature-icon" aria-hidden="true">✓</span><h3>${escapeHtml(title)}</h3><p>${escapeHtml(body)}</p></article>`).join('');
  const steps = page.steps.map((step, index) => `
      <li><span>${index + 1}</span><p>${escapeHtml(step)}</p></li>`).join('');
  const faqs = page.faqs.map(([question, answer]) => `
      <details><summary>${escapeHtml(question)}</summary><p>${escapeHtml(answer)}</p></details>`).join('');
  const serviceNavigation = pages.map((item) => `<a href="/services/${item.slug}/"${item.slug === page.slug ? ' aria-current="page"' : ''}>${escapeHtml(item.slug.toUpperCase())}</a>`).join('');
  const structuredData = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${origin}/#organization`,
        name: 'K-TECH SOLUTIONS',
        url: `${origin}/`,
        logo: `${origin}/branding/logo.png`
      },
      {
        '@type': 'WebSite',
        '@id': `${origin}/#website`,
        name: 'K-TECH SOLUTIONS',
        url: `${origin}/`
      },
      {
        '@type': 'WebPage',
        '@id': `${canonical}#webpage`,
        name: page.title,
        description: page.description,
        url: canonical,
        isPartOf: { '@id': `${origin}/#website` },
        about: { '@id': `${canonical}#service` }
      },
      {
        '@type': 'Service',
        '@id': `${canonical}#service`,
        name: page.title,
        serviceType: page.eyebrow,
        description: page.description,
        provider: { '@id': `${origin}/#organization` },
        areaServed: { '@type': 'Country', name: 'Nigeria' },
        url: canonical
      },
      {
        '@type': 'FAQPage',
        '@id': `${canonical}#faq`,
        url: canonical,
        mainEntity: page.faqs.map(([question, answer]) => ({
          '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer }
        }))
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${origin}/` },
          { '@type': 'ListItem', position: 2, name: page.slug.toUpperCase(), item: canonical }
        ]
      }
    ]
  };

  return `<!doctype html>
<html lang="en-NG">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#102a53">
  <meta name="robots" content="index, follow, max-image-preview:large">
  <meta name="description" content="${escapeHtml(page.description)}">
  <meta name="keywords" content="${escapeHtml(page.keywords)}">
  <meta name="author" content="K-TECH SOLUTIONS">
  <link rel="canonical" href="${canonical}">
  <link rel="icon" type="image/png" href="/branding/favicon.png">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="K-TECH SOLUTIONS">
  <meta property="og:title" content="${escapeHtml(page.title)}">
  <meta property="og:description" content="${escapeHtml(page.description)}">
  <meta property="og:url" content="${canonical}">
  <meta property="og:image" content="${origin}/branding/logo.png">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${escapeHtml(page.title)}">
  <meta name="twitter:description" content="${escapeHtml(page.description)}">
  <title>${escapeHtml(page.title)}</title>
  <script type="application/ld+json">${JSON.stringify(structuredData).replace(/</g, '\\u003c')}</script>
  <style>
    :root{color-scheme:light;--navy:#102a53;--navy-deep:#091a36;--gold:#d5ad33;--gold-soft:#fff6dc;--ink:#15233b;--muted:#5e6b7d;--line:#e3e8ef;--paper:#f5f7fa;--white:#fff;--green:#08734b}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.6}a{color:inherit}.skip{position:absolute;left:-9999px;top:8px;z-index:9;background:#fff;padding:10px}.skip:focus{left:8px}.topbar{background:var(--navy-deep);color:#d8e3f4;font-size:.85rem}.topbar-inner,.nav-inner,.wrap{width:min(1120px,calc(100% - 40px));margin:auto}.topbar-inner{display:flex;justify-content:space-between;gap:14px;padding:8px 0}.nav{background:var(--navy);color:#fff;box-shadow:0 4px 18px #102a531c}.nav-inner{min-height:72px;display:flex;align-items:center;justify-content:space-between;gap:24px}.brand{display:flex;align-items:center;gap:11px;text-decoration:none;font-weight:850;letter-spacing:-.02em}.brand img{width:42px;height:42px;object-fit:contain;border-radius:10px;background:#fff}.brand span{color:#e4bd44}.nav-links{display:flex;align-items:center;gap:22px;flex-wrap:wrap}.nav-links a{font-size:.86rem;color:#e5edf8;text-decoration:none}.nav-links a:hover,.nav-links a[aria-current=page]{color:#ffd959}.hero{position:relative;overflow:hidden;background:radial-gradient(ellipse at 88% 0,#31558c 0,transparent 44%),linear-gradient(120deg,var(--navy-deep),var(--navy) 60%,#1c4277);color:#fff}.hero:after{content:"";position:absolute;width:360px;height:360px;border:1px solid #ffffff14;border-radius:50%;right:-100px;bottom:-240px;box-shadow:0 0 0 38px #ffffff08,0 0 0 78px #ffffff05}.hero-inner{position:relative;z-index:1;padding:66px 0 58px;max-width:1120px;margin:auto;width:min(1120px,calc(100% - 40px))}.eyebrow{display:inline-flex;align-items:center;gap:8px;color:#ffe18a;text-transform:uppercase;letter-spacing:.13em;font-size:.74rem;font-weight:800}.eyebrow:before{content:"";width:22px;height:2px;background:var(--gold)}h1{max-width:780px;margin:16px 0;font-size:clamp(2.2rem,5.4vw,4.2rem);line-height:1.06;letter-spacing:-.045em} .hero-copy{max-width:690px;margin:0;color:#dbe5f4;font-size:1.08rem}.actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:27px}.button{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:12px 19px;border-radius:12px;text-decoration:none;font-size:.92rem;font-weight:800;transition:transform .16s,background .16s}.button:hover{transform:translateY(-1px)}.primary{background:#edc33e;color:#1a2437;box-shadow:0 7px 18px #020b1f38}.secondary{border:1px solid #ffffff65;color:#fff;background:#ffffff0a}.hero-note{margin-top:17px;color:#c3d2e8;font-size:.82rem}.wrap{padding:52px 0}.section-head{max-width:750px;margin-bottom:24px}.kicker{margin:0;color:var(--green);font-size:.73rem;font-weight:850;letter-spacing:.13em;text-transform:uppercase}.section-head h2{margin:7px 0;font-size:clamp(1.65rem,3vw,2.3rem);line-height:1.15;letter-spacing:-.035em;color:var(--navy-deep)}.section-head>p:last-child{margin:9px 0 0;color:var(--muted)}.features{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.feature-card{border:1px solid var(--line);border-radius:17px;background:#fff;padding:23px;box-shadow:0 8px 24px #17335a08}.feature-icon{display:grid;place-items:center;width:37px;height:37px;border-radius:12px;background:#e9f5ef;color:var(--green);font-weight:900}.feature-card h3{margin:15px 0 6px;font-size:1.06rem;color:var(--navy)}.feature-card p{margin:0;color:var(--muted);font-size:.92rem}.steps-section{background:#fff;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.steps{padding:0;margin:22px 0 0;list-style:none;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.steps li{display:flex;align-items:flex-start;gap:12px;padding:17px;border-radius:15px;background:var(--paper)}.steps li span{display:grid;place-items:center;flex:0 0 32px;height:32px;border-radius:50%;background:var(--navy);color:#fff;font-weight:800}.steps p{margin:3px 0;color:#3f4e64;font-size:.91rem}.notice{margin-top:23px;border:1px solid #efd894;border-radius:14px;background:var(--gold-soft);padding:15px 17px;color:#5c4b1d;font-size:.9rem}.faq{display:grid;gap:10px;max-width:850px}.faq details{border:1px solid var(--line);border-radius:13px;background:#fff;padding:15px 18px}.faq summary{cursor:pointer;font-weight:750;color:var(--navy)}.faq details p{margin:10px 0 0;color:var(--muted);font-size:.92rem}.cta{margin-top:34px;border-radius:22px;background:linear-gradient(110deg,var(--navy-deep),#16386b);color:#fff;padding:28px;display:flex;align-items:center;justify-content:space-between;gap:24px}.cta h2{font-size:1.5rem;margin:0 0 5px;line-height:1.2}.cta p{margin:0;color:#cbd8eb;font-size:.92rem}.cta .actions{margin:0;justify-content:flex-end}.catalog{background:#fff;border-top:1px solid var(--line)}.catalog-links{display:flex;flex-wrap:wrap;gap:9px}.catalog-links a{padding:8px 13px;border:1px solid var(--line);border-radius:999px;text-decoration:none;font-size:.83rem;font-weight:750;color:var(--navy)}.catalog-links a:hover,.catalog-links a[aria-current=page]{border-color:#d5ad33;background:var(--gold-soft)}.footer{background:#091a36;color:#d5dfed}.footer-inner{padding:28px 0;display:flex;align-items:center;justify-content:space-between;gap:20px}.footer p{margin:0;font-size:.86rem}.footer-links{display:flex;gap:16px;flex-wrap:wrap}.footer-links a{color:#e9c64e;text-decoration:none;font-size:.86rem;font-weight:700}.muted{color:#aebcd0;font-size:.78rem;margin-top:4px!important}@media(max-width:760px){.nav-inner{align-items:flex-start;padding:13px 0;flex-direction:column;gap:11px}.nav-links{gap:9px 15px}.hero-inner{padding:48px 0 43px}.features,.steps{grid-template-columns:1fr}.wrap{padding:40px 0}.cta{align-items:flex-start;flex-direction:column}.cta .actions{justify-content:flex-start}.footer-inner{align-items:flex-start;flex-direction:column}.topbar-inner{font-size:.75rem}}@media(max-width:420px){.topbar-inner,.nav-inner,.wrap,.hero-inner{width:calc(100% - 30px)}.nav-links{font-size:.8rem;gap:8px 12px}.hero-copy{font-size:1rem}.feature-card{padding:19px}.cta{padding:22px}}
  </style>
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <div class="topbar"><div class="topbar-inner"><span>Digital services for people and businesses in Nigeria</span><span>Clear steps · Helpful updates · One K-TECH account</span></div></div>
  <header class="nav"><div class="nav-inner"><a class="brand" href="/" aria-label="K-TECH SOLUTIONS home"><img src="/branding/logo.png" alt="K-TECH SOLUTIONS logo"><span>K-TECH <span>SOLUTIONS</span></span></a><nav class="nav-links" aria-label="Service pages">${serviceNavigation}<a href="/partner-docs/">Partner API</a></nav></div></header>
  <main id="main">
    <section class="hero"><div class="hero-inner"><p class="eyebrow">${escapeHtml(page.eyebrow)}</p><h1>${escapeHtml(page.heading)}</h1><p class="hero-copy">${escapeHtml(page.intro)}</p><div class="actions"><a class="button primary" href="${page.useHref}">${escapeHtml(page.useLabel)} →</a>${page.alternateHref ? `<a class="button secondary" href="${page.alternateHref}">${escapeHtml(page.alternateLabel)}</a>` : `<a class="button secondary" href="/register">Create an account</a>`}</div><p class="hero-note">${escapeHtml(page.summary)}</p></div></section>
    <section class="wrap" aria-labelledby="what-you-can-do"><div class="section-head"><p class="kicker">Built around your next step</p><h2 id="what-you-can-do">What you can do with K-TECH ${escapeHtml(page.slug.toUpperCase())} services</h2><p>${escapeHtml(page.summary)}</p></div><div class="features">${features}</div><div class="notice"><strong>Please use services responsibly.</strong> ${escapeHtml(page.caution)}</div></section>
    <section class="steps-section"><div class="wrap"><div class="section-head"><p class="kicker">Simple and transparent</p><h2>How it works</h2><p>Check the current service details before submitting. Your account keeps the request reference and updates together.</p></div><ol class="steps">${steps}</ol></div></section>
    <section class="wrap" aria-labelledby="faq-title"><div class="section-head"><p class="kicker">Need a quick answer?</p><h2 id="faq-title">Frequently asked questions</h2></div><div class="faq">${faqs}</div><div class="cta"><div><h2>${escapeHtml(page.apiLabel)}</h2><p>Explore integration options, supported services and the public partner documentation.</p></div><div class="actions"><a class="button primary" href="/enterprise-api">Explore partner APIs →</a><a class="button secondary" href="/partner-docs/">Read API docs</a></div></div></section>
    <section class="catalog"><div class="wrap"><div class="section-head"><p class="kicker">Explore K-TECH</p><h2>More services in one place</h2><p>Choose another service to learn what it offers and how to get started.</p></div><nav class="catalog-links" aria-label="All public service guides">${serviceNavigation}</nav></div></section>
  </main>
  <footer class="footer"><div class="footer-inner"><div><p><strong>K-TECH SOLUTIONS</strong> · Digital services for Nigeria</p><p class="muted">Service availability, requirements and prices are shown in the relevant service flow.</p></div><nav class="footer-links" aria-label="Company links"><a href="/privacy-policy">Privacy</a><a href="/enterprise-api">Partner API</a><a href="/partner-docs/">API documentation</a><a href="/register">Create account</a></nav></div></footer>
</body>
</html>
`;
}

for (const page of pages) {
  const outputDir = path.join(root, 'public', 'services', page.slug);
  await mkdir(outputDir, { recursive: true });
  await writeFile(path.join(outputDir, 'index.html'), renderPage(page), 'utf8');
}

console.info(`Generated ${pages.length} public K-TECH service pages.`);
