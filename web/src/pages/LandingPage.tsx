import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Menu,
  X,
  Download,
  Smartphone,
  Fingerprint,
  GraduationCap,
  KeyRound,
  Briefcase,
  ClipboardList,
  CheckCircle2,
  Lock,
  Zap,
  Headphones,
  Landmark,
  Mail,
  Radio,
  Users,
  type LucideIcon,
} from 'lucide-react';
import './LandingPage.css';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { CONTACT, ANDROID_APK_URL } from '../lib/contact';
import HeroSlider, { type HeroSlide } from '../components/HeroSlider';
import TrustStats from '../components/TrustStats';
import LiveChatButton from '../components/LiveChatButton';
import SeoHead from '../components/SeoHead';
import { LANDING_STATS } from '../lib/landing-stats';

// This page's own contact details — see the note by the footer section
// below for why these are kept separate from lib/contact.ts.
const LANDING_EMAIL = 'support@k-tech.com.ng';
const WHATSAPP_GROUP_URL = 'https://chat.whatsapp.com/FbMnh7Cj1jfBsXDJdoMT8d';

const ABOUT_ICONS: Record<string, LucideIcon> = {
  secure: Lock,
  fast: Zap,
  support: Headphones,
  bank: Landmark,
};

type PriceRow = { service: string; label: string; unit_price: number };

const TXT = {
  HA: {
    navApi: 'API Portal',
    navResults: 'Sakamako (Results)',
    navAbout: 'Game da Mu',
    navHow: 'Yadda Yake Aiki',
    navApp: 'Sauke App',
    navSignin: 'Shiga (Signin)',
    navSignup: 'Rijista',
    navDashboard: 'Dashboard',
    heroTitle: 'Barka da Zuwa K-Tech Solutions',
    heroDesc:
      "Muna samar da ingantattun ayyukan fasahar zamani cikin sauki da hanzari — Data, Airtime, BVN/NIN, da Sakamakon Jarrabawa. Tuntube mu domin samun cikakken taimako akan duk wani sabis na online.",
    heroWhatsapp: 'Tuntube Mu A WhatsApp',
    heroGetStarted: 'Fara Yanzu',
    heroSignup: 'Rijista',
    heroLogin: 'Shiga',
    heroDashboard: 'Zuwa Dashboard',
    heroPrev: 'Baya',
    heroNext: 'Gaba',
    trustHeading: 'K-Tech a lambobi',
    trustAsOf: 'Bayanai har zuwa',
    trustUsers: 'Masu rajista',
    trustActive: 'Masu amfani (kwanaki 30)',
    trustTx: 'Ma\'amaloli masu nasara',
    trustPartners: 'Abokan hulda masu aiki (API)',
    footerLiveChat: 'Tallafi Ta Livechat',
    heroSlides: [
      { dark: 'API NA K-TECH', accent: 'GA KASUWANCI', desc: 'Haɗa NIN, BVN, CAC, TIN, VTU da token na jarrabawa cikin manhajarka ta Partner API guda. Duba endpoints da yadda ake fara haɗawa.', primaryLabel: 'Duba API Portal', primaryTo: '/enterprise-api', secondaryLabel: 'Karanta API Docs', secondaryTo: '/partner-docs' },
      { dark: 'SAKAMAKO', accent: 'JARRABAWA', desc: 'Sayi PIN din sakamakon WAEC, NECO da NABTEB, JAMB e-PIN, Takardar Shiga Jami\'a da Sake-buga Sakamakon JAMB, kuma a same shi cikin mintoci.' },
      { dark: 'NIN & BVN', accent: 'AYYUKA', desc: 'Tabbatar da NIN da BVN, samo slip, rajistar CAC da TIN Certificate — da sauri, lafiya, daga wallet dinka.' },
      { dark: 'DATA & AIRTIME', accent: 'CIKI', desc: 'Airtime nan take da arha data ga dukkan networks. Cika wallet dinka ta bank transfer a kowane lokaci.' },
      { dark: 'CAC', accent: 'AYYUKA', desc: 'Yi rajistar sunan kasuwancinka da CAC daga wallet dinka. Rajistar sole proprietorship da partnership, ana kammala ta kuma ana aika ta zuwa Deliveries.' },
      { dark: 'TIN', accent: 'AYYUKA', desc: 'Samu TIN Certificate na kamfani ko na mutum. Turo bayanai sau daya, biya daga wallet, certificate zai shiga Deliveries.' },
      { dark: 'BIRTH ATTESTATION', accent: 'DA DA YAWA', desc: 'Birth attestation, BVN CRM, newspaper publication, school website da sauran ayyuka. Wallet daya, ayyuka duka a wuri daya.' },
      { dark: 'GRAPHICS & BRANDING', accent: 'PRINTING', desc: 'Tsara da buga flyers, posters, katin kasuwanci, sticker da kayan talla. Samu zane da buga shi ta K-Tech.' },
    ],
    servicesTitle: 'Ayyukan Mu (Our Services)',
    servicesSubtitle: 'Zabi sabis din da kake bukata, ka fara amfani da shi yanzu — kai tsaye daga account dinka.',
    serviceGuideTitle: 'Karin bayani game da ayyukanmu',
    serviceGuideSubtitle: 'Duba abin da kowanne sabis ya kunsa, yadda ake amfani da shi, da amsoshin tambayoyin da aka fi yi.',
    serviceGuideLinks: {
      nin: 'Ayyukan NIN', bvn: 'Ayyukan BVN', cac: 'Ayyukan CAC', tin: 'Ayyukan TIN', vtu: 'Airtime da Data VTU',
    },
    apiSeoTitle: 'NIN, BVN, CAC, TIN da VTU APIs na K-Tech',
    apiSeoBody: 'K-Tech Solutions tana samar da API services ga kasuwanci da developers a Najeriya. Approved partners za su iya haɗa NIN verification da identity workflows, BVN verification da retrieval, CAC registration da record checks, TIN requests da lookups, airtime da data VTU, da WAEC, NECO, NABTEB da NBAIS result tokens ta haɗin API guda.',
    apiEyebrow: 'Ga masu gina manhajoji da kasuwanci',
    apiTagsAria: 'Nau’o’in ayyukan API',
    apiTagExams: 'Sakamakon jarrabawa',
    apiPanelTitle: 'Ayyuka daban-daban, haɗin API guda',
    apiPanelBody: 'Samu hanya guda ta haɗa ayyukan K-Tech da kasuwancinka.',
    apiPortalAction: 'Duba API Portal',
    apiPortalHint: 'Duba yadda ake haɗawa da fara amfani da API',
    apiDocsAction: 'Karanta Partner Documentation',
    apiDocsHint: 'Duba endpoints, bayanan request da amsoshin API',
    aboutTitle: 'Game da Mu (About Us)',
    aboutSubtitle: 'K-Tech Solutions kamfani ne na fasahar zamani wanda aka gina domin sauki da amincin ayyukan ka na yau da kullum.',
    about: [
      { key: 'secure', title: 'Amintacce', desc: "Muna adana bayanan NIN/BVN dinka a boye, ba tare da bayyana su ba." },
      { key: 'fast', title: 'Sauri', desc: "Ana kammala mu'amaloli nan take, babu jira ko izinin hannu." },
      { key: 'support', title: 'Tallafi na Gaske', desc: 'Yi chat kai tsaye da mutum na gaske, ba tare da jerin ticket ba.' },
      { key: 'bank', title: 'Biyan Kudi Amintacce', desc: 'Ana cika walat dinka ta hanyar kamfanin biyan kudi mai lasisi.' },
    ],
    howTitle: 'Yadda Yake Aiki',
    howSubtitle: 'Matakai uku kawai za ka bi, kowane lokaci.',
    how: [
      { title: 'Cika Asusunka', desc: 'Aika kudi zuwa account number dinka na musamman — walat dinka zai cika cikin dakiku.' },
      { title: 'Zabi Sabis', desc: 'Data, Airtime, BVN/NIN, ko Sakamakon Jarrabawa — zaba ka tabbatar.' },
      { title: 'A Bashi Nan Take', desc: 'Babu jira, babu izinin hannu — sabis dinka zai isar nan take.' },
    ],
    appTitle: 'Sauke App Din Mu',
    appDesc: "Samu cikakken kwarewa a app dinmu — shiga da yatsa, ajiye masu karban kudi, da sanarwa nan take akan kowace mu'amala.",
    appBtnDownload: 'Sauke don Android',
    appBtnWeb: 'Ci Gaba Akan Yanar Gizo',
    appNote: "Ba a kan Play Store ba tukuna — wannan yana shigar da app dinka kai tsaye. Android zai tambaye ka izini karo na farko, wannan al'ada ce, ba matsala ba.",
    footerTagline: 'Cika walat dinka sau daya, sayi Data, Airtime, BVN/NIN da Sakamakon Jarrabawa cikin dakiku — babu jira, babu latsi.',
    footerCompanyHeading: 'Kamfani',
    footerServices: 'Ayyukanmu',
    footerHow: 'Yadda Yake Aiki',
    footerPrivacy: 'Manufar Sirri',
    footerTerms: "Sharuɗɗa da Ka'idoji",
    footerDevHeading: 'Masu Haɓakawa',
    footerPortal: 'API Portal',
    footerDocs: 'Takardun API',
    footerContactHeading: 'Tuntube Mu',
    footerWhatsappSupport: 'Tallafi Ta WhatsApp',
    footerChannel: 'Tashar WhatsApp',
    footerGroup: 'Kungiyar WhatsApp',
    footerRights: 'Duk Haƙƙoƙi An Kiyaye',
    footerCompanyName: 'K-Tech Solutions',
    servicePriceLabel: 'Farashi daga',
    cards: {
      vtu: { title: 'VTU SERVICES', item1: 'DATA & AIRTIME', btnData: 'Sayi Data', btnAirtime: 'Sayi Airtime' },
      bvn: {
        title: 'BVN SERVICES',
        items: ['TABBATAR DA BVN', 'GYARA BVN', 'BVN CENTRAL RISK MANAGEMENT', 'BVN LICENCE ONBOARDING CREATION'],
        btn: 'Fara BVN',
      },
      result: {
        title: 'DUBA RESULT',
        items: ['WAEC RESULT CHECKING', 'NECO RESULT CHECKING', 'NABTEB RESULT CHECKING'],
        btn: 'Duba Sakamako',
      },
      token: {
        title: 'SIYAN RESULT TOKEN',
        items: ['NECO TOKEN', 'WAEC TOKEN', 'NABTEB TOKEN'],
        btn: 'Sayi Token',
      },
      cac: { title: 'CAC SERVICES', items: ['CAC REGISTRATIONS', 'CAC VERIFICATION'], btn: 'Fara CAC' },
      jamb: {
        title: 'JAMB SERVICES',
        items: ['CBT PRACTICE SOFTWARE — ₦5,000', 'JAMB ORIGINAL RESULT — ₦2,500', 'JAMB ADMISSION LETTER — ₦2,000', 'JAMB EXAM SLIP — ₦500', 'JAMB RESULT SLIP — ₦800'],
        btn: 'Fara JAMB',
      },
    },
  },
  EN: {
    navApi: 'API Portal',
    navResults: 'Results',
    navAbout: 'About Us',
    navHow: 'How it Works',
    navApp: 'Download App',
    navSignin: 'Sign in',
    navSignup: 'Create Account',
    navDashboard: 'Dashboard',
    heroTitle: 'Welcome to K-Tech Solutions',
    heroDesc:
      'We offer reliable and fast digital solutions — Data, Airtime, BVN/NIN verification, and WAEC/NECO/NABTEB/NBAIS result checking. Contact us today for seamless online service delivery.',
    heroWhatsapp: 'Contact Us On WhatsApp',
    heroGetStarted: 'Get Started',
    heroSignup: 'Sign Up',
    heroLogin: 'Login',
    heroDashboard: 'Go to Dashboard',
    heroPrev: 'Previous slide',
    heroNext: 'Next slide',
    trustHeading: 'K-Tech in numbers',
    trustAsOf: 'Figures as of',
    trustUsers: 'Registered users',
    trustActive: 'Active users (30 days)',
    trustTx: 'Successful transactions',
    trustPartners: 'Active API partners',
    footerLiveChat: 'Live Chat Support',
    heroSlides: [
      { dark: 'ONE API', accent: 'MORE SERVICES', desc: 'Connect your platform to supported NIN, BVN, CAC, TIN, VTU and exam token services through one K-Tech partner API. Explore endpoints and start your integration.', primaryLabel: 'Explore API Portal', primaryTo: '/enterprise-api', secondaryLabel: 'Read API Docs', secondaryTo: '/partner-docs' },
      { dark: 'RESULT', accent: 'CHECKERS', desc: 'Buy WAEC, NECO, NABTEB and NBAIS result tokens, JAMB e-PIN, JAMB Admission Letter and JAMB Reprint services, delivered in minutes.' },
      { dark: 'NIN & BVN', accent: 'SERVICES', desc: 'Verify NIN and BVN, generate slips, and request CAC registration or a TIN certificate. Fast, secure, paid from your wallet.' },
      { dark: 'DATA & AIRTIME', accent: 'TOPUP', desc: 'Instant airtime topup and cheap data for all networks. Fund your wallet by bank transfer, any time.' },
      { dark: 'CAC', accent: 'SERVICES', desc: 'Register your business name with the CAC from your wallet. Sole proprietorship and partnership registrations, completed by our team and delivered to your Deliveries.' },
      { dark: 'TIN', accent: 'SERVICES', desc: 'Get a company or individual NRS/FIRS TIN certificate. Submit your details once, pay from your wallet, and receive the certificate in Deliveries.' },
      { dark: 'BIRTH ATTESTATION', accent: '& MANY MORE', desc: 'Birth attestation, BVN CRM, newspaper publication, school website and more. One wallet, every service in one place.' },
      { dark: 'GRAPHICS & BRANDING', accent: 'PRINTING SERVICES', desc: 'Design and print flyers, posters, business cards, stickers and branding materials. Get your design done and printed through K-Tech.' },
    ],
    servicesTitle: 'Our Services',
    servicesSubtitle: 'Pick the service you need and get started right away — straight from your account.',
    serviceGuideTitle: 'Explore our service guides',
    serviceGuideSubtitle: 'Learn what each service includes, how to get started, and find answers to common questions.',
    serviceGuideLinks: {
      nin: 'NIN services', bvn: 'BVN services', cac: 'CAC services', tin: 'TIN services', vtu: 'VTU airtime and data',
    },
    apiSeoTitle: 'NIN, BVN, CAC, TIN and VTU APIs by K-Tech',
    apiSeoBody: 'K-Tech Solutions provides business APIs for Nigerian platforms and developers. Approved partners can connect supported NIN verification and identity workflows, BVN verification and retrieval, CAC registration and record checks, TIN requests and lookups, airtime and data VTU, and WAEC, NECO, NABTEB and NBAIS result tokens through one partner integration.',
    apiEyebrow: 'For developers and businesses',
    apiTagsAria: 'API service categories',
    apiTagExams: 'Exam tokens',
    apiPanelTitle: 'Multiple services. One API connection.',
    apiPanelBody: 'Connect your business to supported K-Tech services through one partner integration.',
    apiPortalAction: 'Explore the API portal',
    apiPortalHint: 'See how to integrate and get started',
    apiDocsAction: 'Read partner documentation',
    apiDocsHint: 'Review endpoints, request fields and responses',
    aboutTitle: 'About Us',
    aboutSubtitle: 'K-Tech Solutions provides fast, reliable digital services for everyday transactions.',
    about: [
      { key: 'secure', title: 'Encrypted', desc: 'Your NIN/BVN data is encrypted at rest, never stored in plain text.' },
      { key: 'fast', title: 'Instant', desc: 'Transactions complete immediately — no waiting, no manual approval.' },
      { key: 'support', title: 'Real Support', desc: 'Chat live with a real person, no ticket queues.' },
      { key: 'bank', title: 'Bank-Backed Funding', desc: 'Your wallet is funded through a licensed payment processor.' },
    ],
    howTitle: 'How it Works',
    howSubtitle: 'Three steps, every time.',
    how: [
      { title: 'Fund your wallet', desc: 'Transfer to your dedicated account number — funds reflect in seconds.' },
      { title: 'Pick a service', desc: 'Data, Airtime, BVN/NIN, or Result checking — choose and confirm.' },
      { title: 'Delivered instantly', desc: 'No waiting, no manual approval — your service lands immediately.' },
    ],
    appTitle: 'Get Our App',
    appDesc: 'The full experience lives in the app — biometric login, saved beneficiaries, and instant alerts on every transaction.',
    appBtnDownload: 'Download for Android',
    appBtnWeb: 'Continue on the Web Instead',
    appNote: "Not on the Play Store yet — this installs directly. Android will ask you to allow it the first time; that's expected.",
    footerTagline: 'Fund your wallet once, top up Data, Airtime, BVN/NIN and result checking pins in seconds — no queues, no delays.',
    footerCompanyHeading: 'Company',
    footerServices: 'Services',
    footerHow: 'How it works',
    footerPrivacy: 'Privacy Policy',
    footerTerms: 'Terms & Conditions',
    footerDevHeading: 'Developers',
    footerPortal: 'API Portal',
    footerDocs: 'API Documentation',
    footerContactHeading: 'Talk to Us',
    footerWhatsappSupport: 'WhatsApp Support',
    footerChannel: 'WhatsApp Channel',
    footerGroup: 'WhatsApp Group',
    footerRights: 'All Rights Reserved',
    footerCompanyName: 'K-Tech Solutions',
    servicePriceLabel: 'From',
    cards: {
      vtu: { title: 'VTU SERVICES', item1: 'DATA & AIRTIME', btnData: 'Buy Data', btnAirtime: 'Buy Airtime' },
      bvn: {
        title: 'BVN SERVICES',
        items: ['BVN VERIFICATION', 'BVN MODIFICATION', 'BVN CENTRAL RISK MANAGEMENT', 'BVN LICENCE ONBOARDING CREATION'],
        btn: 'Start BVN',
      },
      result: {
        title: 'RESULT CHECKING',
        items: ['WAEC RESULT CHECKING', 'NECO RESULT CHECKING', 'NABTEB RESULT CHECKING'],
        btn: 'Check Results',
      },
      token: {
        title: 'RESULT TOKEN PURCHASE',
        items: ['NECO TOKEN', 'WAEC TOKEN', 'NABTEB TOKEN'],
        btn: 'Buy a Token',
      },
      cac: { title: 'CAC SERVICES', items: ['CAC REGISTRATIONS', 'CAC VERIFICATION'], btn: 'Start CAC' },
      jamb: {
        title: 'JAMB SERVICES',
        items: ['CBT PRACTICE SOFTWARE — ₦5,000', 'JAMB ORIGINAL RESULT — ₦2,500', 'JAMB ADMISSION LETTER — ₦2,000', 'JAMB EXAM SLIP — ₦500', 'JAMB RESULT SLIP — ₦800'],
        btn: 'Start JAMB',
      },
    },
  },
} as const;

export default function LandingPage() {
  const { user } = useAuth();
  const [lang, setLang] = useState<'HA' | 'EN'>('EN');
  const [menuOpen, setMenuOpen] = useState(false);
  const [resultPrices, setResultPrices] = useState<PriceRow[]>([]);
  const [verificationPrices, setVerificationPrices] = useState<Record<string, number>>({});
  const L = TXT[lang];
  const heroImages = [
    '/branding/api-integration.svg',
    '/branding/results.png',
    '/branding/NIN_Phone_Verification.png',
    '/branding/airtime-data.jpeg',
    '/branding/CAC%20Registration.png',
    '/branding/TIN%20Certificate.png',
    '/branding/Birth%20Attestation.png',
    '/branding/K-Tech%20Design%20%26%20Prints%20Promotional%20Sticker.png',
  ];
  const heroSlides: HeroSlide[] = L.heroSlides.map((slide, i) => ({
    ...slide,
    image: heroImages[i],
    alt: `${slide.dark} ${slide.accent}`,
  }));

  // Live backend prices, shown on the Result Checking / BVN cards so the
  // buttons on this page reflect real data from the API, not static copy.
  useEffect(() => {
    api
      .get<{ status: boolean; data: PriceRow[] }>('/public/result-prices', false)
      .then((res) => setResultPrices(res.data ?? []))
      .catch(() => setResultPrices([]));

    api
      .get<{ status: boolean; data: PriceRow[] }>('/public/verification-prices', false)
      .then((res) => {
        const map: Record<string, number> = {};
        for (const row of res.data ?? []) map[row.service] = row.unit_price;
        setVerificationPrices(map);
      })
      .catch(() => setVerificationPrices({}));
  }, []);

  const bvnFrom = verificationPrices['BVN_SLIP_STANDARD'];
  const cheapestResult = resultPrices.length
    ? Math.min(...resultPrices.map((r) => r.unit_price))
    : undefined;

  function closeMenu() {
    setMenuOpen(false);
  }

  return (
    <div className="mdl-landing">
      <SeoHead
        title="K-TECH SOLUTIONS | NIN, BVN, CAC & VTU Services and APIs in Nigeria"
        description="K-TECH SOLUTIONS (K-Tech, KTECH) offers NIN and BVN services, partner verification APIs, CAC business registration, VTU data and airtime, and WAEC, NECO, NABTEB and NBAIS result tokens in Nigeria."
        path="/"
        keywords={[
          'K-TECH', 'KTECH', 'K-Tech Solutions', 'K Tech Nigeria', 'NIN services Nigeria',
          'NIN verification API', 'NIN API Nigeria', 'BVN services Nigeria', 'BVN API Nigeria',
          'BVN verification API', 'CAC services Nigeria', 'CAC business registration API',
          'VTU Nigeria', 'airtime API Nigeria', 'data API Nigeria', 'WAEC token API',
          'NECO token API', 'NABTEB token API', 'NBAIS token API', 'JAMB services'
        ]}
        schema={{
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: 'K-TECH SOLUTIONS',
          alternateName: ['K-Tech', 'KTECH', 'K-TECH'],
          url: 'https://k-tech.com.ng/',
          publisher: { '@id': 'https://k-tech.com.ng/#organization' }
        }}
      />
      {/* Header */}
      <header>
        <div className="navbar">
          <Link to="/" className="logo" onClick={closeMenu}>
            <img src="/branding/logo.png" alt="" />
            K-TECH <span>SOLUTIONS</span>
          </Link>

          <button
            type="button"
            className="menu-toggle"
            aria-label="Menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            {menuOpen ? <X size={22} /> : <Menu size={22} />}
          </button>

          <ul className={`nav-links${menuOpen ? ' active' : ''}`}>
            <li>
              <Link to="/enterprise-api" onClick={closeMenu}>
                {L.navApi}
              </Link>
            </li>
            <li>
              <a href="#results" onClick={closeMenu}>
                {L.navResults}
              </a>
            </li>
            <li>
              <a href="#about" onClick={closeMenu}>
                {L.navAbout}
              </a>
            </li>
            <li>
              <a href="#how" onClick={closeMenu}>
                {L.navHow}
              </a>
            </li>
            <li>
              <a href="#app" onClick={closeMenu}>
                <Download size={14} /> {L.navApp}
              </a>
            </li>

            <li className="auth-buttons">
              {user ? (
                <Link to="/dashboard" className="btn-nav btn-signup" onClick={closeMenu}>
                  {L.navDashboard}
                </Link>
              ) : (
                <>
                  <Link to="/login" className="btn-nav btn-signin" onClick={closeMenu}>
                    {L.navSignin}
                  </Link>
                  <Link to="/register" className="btn-nav btn-signup" onClick={closeMenu}>
                    {L.navSignup}
                  </Link>
                </>
              )}
            </li>

            <li>
              <button
                type="button"
                className="lang-btn"
                onClick={() => setLang((v) => (v === 'HA' ? 'EN' : 'HA'))}
              >
                {lang === 'HA' ? 'EN' : 'HA'}
              </button>
            </li>
          </ul>
        </div>
      </header>

      {/* Hero */}
      <HeroSlider
        slides={heroSlides}
        primaryLabel={user ? L.heroDashboard : L.heroSignup}
        primaryTo={user ? '/dashboard' : '/register'}
        secondaryLabel={user ? L.heroGetStarted : L.heroLogin}
        secondaryTo={user ? '/dashboard' : '/login'}
        prevLabel={L.heroPrev}
        nextLabel={L.heroNext}
        ariaLabel={L.heroTitle}
      />

      <TrustStats
        heading={L.trustHeading}
        asOfLabel={L.trustAsOf}
        asOf={LANDING_STATS.asOf}
        stats={[
          { value: LANDING_STATS.registeredUsers, label: L.trustUsers },
          { value: LANDING_STATS.activeUsers30d, label: L.trustActive },
          { value: LANDING_STATS.successfulTransactions, suffix: '+', label: L.trustTx },
          { value: LANDING_STATS.activeApiPartners, label: L.trustPartners },
        ]}
      />

      {/* Services */}
      <div className="container" id="services">
        <div className="section-title">
          <h2>{L.servicesTitle}</h2>
          <p>{L.servicesSubtitle}</p>
        </div>

        <div className="services-grid">
          {/* VTU */}
          <div className="service-card">
            <div className="service-header">
              <span className="service-icon">
                <Smartphone size={26} />
              </span>
              <h3>{L.cards.vtu.title}</h3>
            </div>
            <ul className="service-list">
              <li>
                <CheckCircle2 size={16} /> {L.cards.vtu.item1}
              </li>
            </ul>
            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              <Link to={user ? '/buy-data' : '/register'} className="btn-card" style={{ flex: 1 }}>
                {L.cards.vtu.btnData}
              </Link>
              <Link
                to={user ? '/buy-airtime' : '/register'}
                className="btn-card"
                style={{ flex: 1, background: 'var(--secondary-color)' }}
              >
                {L.cards.vtu.btnAirtime}
              </Link>
            </div>
          </div>

          {/* BVN */}
          <div className="service-card">
            <div className="service-header">
              <span className="service-icon">
                <Fingerprint size={26} />
              </span>
              <h3>{L.cards.bvn.title}</h3>
            </div>
            <ul className="service-list">
              {L.cards.bvn.items.map((item) => (
                <li key={item}>
                  <CheckCircle2 size={16} /> {item}
                </li>
              ))}
            </ul>
            {bvnFrom !== undefined && (
              <span className="service-price">
                {L.servicePriceLabel} ₦{bvnFrom.toLocaleString()}
              </span>
            )}
            <Link to={user ? '/bvn-services' : '/register'} className="btn-card">
              {L.cards.bvn.btn}
            </Link>
          </div>

          {/* Result Checking */}
          <div className="service-card" id="results">
            <div className="service-header">
              <span className="service-icon">
                <GraduationCap size={26} />
              </span>
              <h3>{L.cards.result.title}</h3>
            </div>
            <ul className="service-list">
              {L.cards.result.items.map((item) => (
                <li key={item}>
                  <CheckCircle2 size={16} /> {item}
                </li>
              ))}
            </ul>
            {cheapestResult !== undefined && (
              <span className="service-price">
                {L.servicePriceLabel} ₦{cheapestResult.toLocaleString()}
              </span>
            )}
            <Link to={user ? '/result-checkers' : '/register'} className="btn-card">
              {L.cards.result.btn}
            </Link>
          </div>

          {/* Token Purchase */}
          <div className="service-card">
            <div className="service-header">
              <span className="service-icon">
                <KeyRound size={26} />
              </span>
              <h3>{L.cards.token.title}</h3>
            </div>
            <ul className="service-list">
              {L.cards.token.items.map((item) => (
                <li key={item}>
                  <CheckCircle2 size={16} /> {item}
                </li>
              ))}
            </ul>
            <Link to={user ? '/result-checkers' : '/register'} className="btn-card">
              {L.cards.token.btn}
            </Link>
          </div>

          {/* CAC */}
          <div className="service-card">
            <div className="service-header">
              <span className="service-icon">
                <Briefcase size={26} />
              </span>
              <h3>{L.cards.cac.title}</h3>
            </div>
            <ul className="service-list">
              {L.cards.cac.items.map((item) => (
                <li key={item}>
                  <CheckCircle2 size={16} /> {item}
                </li>
              ))}
            </ul>
            <Link to={user ? '/cac-registration' : '/register'} className="btn-card">
              {L.cards.cac.btn}
            </Link>
          </div>

          {/* JAMB */}
          <div className="service-card">
            <div className="service-header">
              <span className="service-icon">
                <ClipboardList size={26} />
              </span>
              <h3>{L.cards.jamb.title}</h3>
            </div>
            <ul className="service-list">
              {L.cards.jamb.items.map((item) => (
                <li key={item}>
                  <CheckCircle2 size={16} /> {item}
                </li>
              ))}
            </ul>
            <Link to={user ? '/jamb-services' : '/register'} className="btn-card">
              {L.cards.jamb.btn}
            </Link>
          </div>
        </div>

        <section className="service-guide" aria-labelledby="service-guide-title">
          <div>
            <h3 id="service-guide-title">{L.serviceGuideTitle}</h3>
            <p>{L.serviceGuideSubtitle}</p>
          </div>
          <nav aria-label={L.serviceGuideTitle}>
            {(['nin', 'bvn', 'cac', 'tin', 'vtu'] as const).map((slug) => (
              <a key={slug} href={`/services/${slug}/`}>
                <span>{L.serviceGuideLinks[slug]}</span>
                <span aria-hidden="true">→</span>
              </a>
            ))}
          </nav>
        </section>
      </div>

      <section className="api-spotlight" aria-labelledby="api-services-heading">
        <div className="api-spotlight-inner">
          <div className="api-spotlight-copy">
            <p className="api-spotlight-eyebrow">{L.apiEyebrow}</p>
            <h2 id="api-services-heading">{L.apiSeoTitle}</h2>
            <p className="api-spotlight-description">{L.apiSeoBody}</p>
            <div className="api-service-tags" aria-label={L.apiTagsAria}>
              <span>NIN</span>
              <span>BVN</span>
              <span>CAC</span>
              <span>TIN</span>
              <span>VTU</span>
              <span>{L.apiTagExams}</span>
            </div>
          </div>
          <div className="api-spotlight-panel">
            <div className="api-panel-heading">
              <span className="api-panel-symbol" aria-hidden="true">K</span>
              <div>
                <h3>{L.apiPanelTitle}</h3>
                <p>{L.apiPanelBody}</p>
              </div>
            </div>
            <nav className="api-action-grid" aria-label="K-Tech API resources">
              <Link to="/enterprise-api" className="api-action-card">
                <span className="api-action-icon" aria-hidden="true">↗</span>
                <span className="api-action-copy">
                  <strong>{L.apiPortalAction}</strong>
                  <small>{L.apiPortalHint}</small>
                </span>
                <span className="api-action-arrow" aria-hidden="true">→</span>
              </Link>
              <Link to="/partner-docs" className="api-action-card">
                <span className="api-action-icon api-action-icon-secondary" aria-hidden="true">≡</span>
                <span className="api-action-copy">
                  <strong>{L.apiDocsAction}</strong>
                  <small>{L.apiDocsHint}</small>
                </span>
                <span className="api-action-arrow" aria-hidden="true">→</span>
              </Link>
            </nav>
          </div>
        </div>
      </section>

      {/* About Us — new section so the "Game da Mu" nav link actually goes somewhere */}
      <section className="about-section" id="about">
        <div className="container" style={{ margin: '0 auto', paddingTop: 60, paddingBottom: 60 }}>
          <div className="section-title">
            <h2>{L.aboutTitle}</h2>
            <p>{L.aboutSubtitle}</p>
          </div>
          <div className="about-grid">
            {L.about.map((item) => {
              const Icon = ABOUT_ICONS[item.key];
              return (
                <div className="about-card" key={item.title}>
                  <span className="about-icon">
                    <Icon size={28} />
                  </span>
                  <h3>{item.title}</h3>
                  <p>{item.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* How it Works — new section so the "Yadda Yake Aiki" nav link actually goes somewhere */}
      <section className="how-section" id="how">
        <div className="container" style={{ margin: '0 auto', paddingTop: 60, paddingBottom: 60 }}>
          <div className="section-title">
            <h2>{L.howTitle}</h2>
            <p>{L.howSubtitle}</p>
          </div>
          <div className="how-grid">
            {L.how.map((step, i) => (
              <div className="how-card" key={step.title}>
                <div className="how-step-number">{i + 1}</div>
                <h3>{step.title}</h3>
                <p>{step.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Download App — new section so the "Sauke App" nav link actually goes somewhere,
          wired to the real GitHub release APK used across the rest of the app. */}
      <section className="app-section" id="app">
        <h2>{L.appTitle}</h2>
        <p>{L.appDesc}</p>
        <div className="app-buttons">
          <a href={ANDROID_APK_URL} className="btn-hero">
            <Smartphone size={18} /> {L.appBtnDownload}
          </a>
          <Link to={user ? '/dashboard' : '/register'} className="btn-hero-outline">
            {L.appBtnWeb}
          </Link>
        </div>
        <p className="app-note">{L.appNote}</p>
      </section>

      {/* Footer */}
      <footer>
        <div className="footer-grid">
          <div>
            <h4>K-TECH SOLUTIONS</h4>
            <p style={{ color: 'rgba(255,255,255,0.7)', marginBottom: 0 }}>{L.footerTagline}</p>
          </div>
          <div>
            <h4>{L.footerCompanyHeading}</h4>
            <a href="#services">{L.footerServices}</a>
            <a href="#how">{L.footerHow}</a>
            <Link to="/privacy-policy">{L.footerPrivacy}</Link>
            <Link to="/terms">{L.footerTerms}</Link>
          </div>
          <div>
            <h4>{L.footerDevHeading}</h4>
            <Link to="/enterprise-api">{L.footerPortal}</Link>
            <Link to="/partner-docs">{L.footerDocs}</Link>
          </div>
          <div>
            <h4>{L.footerContactHeading}</h4>
            <a href={`tel:${CONTACT.supportWhatsapp}`}>
              <Smartphone size={15} /> 07080913547
            </a>
            <LiveChatButton
              className="lc-footer-link"
              label={L.footerLiveChat}
            />
            <a href={CONTACT.whatsappChannelUrl} target="_blank" rel="noreferrer">
              <Radio size={15} /> {L.footerChannel}
            </a>
            <a href={WHATSAPP_GROUP_URL} target="_blank" rel="noreferrer">
              <Users size={15} /> {L.footerGroup}
            </a>
            <a href={`mailto:${LANDING_EMAIL}`}>
              <Mail size={15} /> {LANDING_EMAIL}
            </a>
          </div>
        </div>
        <div className="bottom-bar">
          <p>
            &copy; {new Date().getFullYear()} K-Tech Solutions. {L.footerRights}.
          </p>
          <p>{L.footerCompanyName}</p>
        </div>
      </footer>
    </div>
  );
}
