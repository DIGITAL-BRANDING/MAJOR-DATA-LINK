import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { ArrowLeftRight, Bell, Fingerprint, GraduationCap, IdCard, LayoutDashboard, LogOut, Menu, MessageCircle, PackageOpen, Smartphone, WalletCards, X, Briefcase, Phone, ShieldCheck, CheckCircle2, MapPin, Search, Unlink, FilePenLine, Baby, Receipt, Newspaper, History, Settings2, UserRound, Gift } from 'lucide-react';
import Logo from './Logo';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import ThemeSwitcher from './ThemeSwitcher';

type Notice = { id: string; title: string; body: string; is_read: boolean; created_at: string; broadcast_id?: string | null; is_persistent_broadcast?: boolean };
const serviceLinks = [
  ['NIN Phone Verification', '/nin', IdCard], ['Phone Multiple', '/phone', Phone], ['CAC Services', '/cac-services', Briefcase], ['BVN Verification', '/bvn', Fingerprint], ['BVN Licence Creation', '/bvn-license', Fingerprint], ['BVN Modification', '/bvn-modification', FilePenLine], ['BVN CRM', '/bvn-crm', Settings2], ['IPE Clearance (Instant)', '/ipe', ShieldCheck], ['Validation', '/validation', CheckCircle2], ['Personalization', '/tracking', MapPin], ['BVN Retrieval With Phone Number', '/bvn-ret', Search], ['Self Service Unlink', '/delink', Unlink], ['NIN Modifications', '/nin-modification', FilePenLine], ['Birth Attestation', '/attestation', Baby], ['TIN Services', '/tin-services', Receipt], ['Newspaper Publication', '/newspaper', Newspaper], ['Demographic Search', '/demo', Search],
] as const;

function Sidebar({ close }: { close?: () => void }) {
  const { logout } = useAuth(); const nav = useNavigate();
  const navClass = ({ isActive }: { isActive: boolean }) => `premium-nav-link flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold ${isActive ? 'is-active' : ''}`;
  return <aside className="premium-sidebar flex h-full w-72 flex-col px-3 py-5">
    <Link to="/dashboard" onClick={close} className="mb-8 px-3"><Logo dark /></Link>
    <nav className="flex-1 space-y-1 overflow-y-auto">
      <NavLink to="/dashboard" onClick={close} className={navClass}><LayoutDashboard size={17} />Dashboard</NavLink>
      <NavLink to="/profile" onClick={close} className={navClass}><UserRound size={17} />My Profile</NavLink>
      <NavLink to="/referrals" onClick={close} className={navClass}><Gift size={17} />Referrals</NavLink>
      {serviceLinks.map(([label, to, Icon]) => <NavLink key={to} to={to} onClick={close} className={navClass}><Icon size={17} />{label}</NavLink>)}
      <NavLink to="/verifications" onClick={close} className={navClass}><History size={17} />Service History</NavLink>
      <NavLink to="/deliveries" onClick={close} className={navClass}><PackageOpen size={17} />My Deliveries</NavLink>
      <NavLink to="/wallet-history" onClick={close} className={navClass}><WalletCards size={17} />Wallet History</NavLink>
      <NavLink to="/wallet-transfer" onClick={close} className={navClass}><ArrowLeftRight size={17} />Transfer to a user</NavLink>
      <NavLink to="/support" onClick={close} className={navClass}><MessageCircle size={17} />Complaints & Support</NavLink>
      <NavLink to="/jamb-services" onClick={close} className={navClass}><GraduationCap size={17} />JAMB Services</NavLink>
      <NavLink to="/education-services" onClick={close} className={navClass}><GraduationCap size={17} />Education Services</NavLink>
    </nav>
    <button onClick={() => { logout(); close?.(); nav('/login'); }} className="premium-logout flex items-center gap-3 px-3 py-4 text-sm font-semibold"><LogOut size={18} />Logout</button>
  </aside>;
}

function NotificationBell() {
  const [items, setItems] = useState<Notice[]>([]); const [open, setOpen] = useState(false);
  const load = () => api.get<{data?: Notice[]}>('/notifications?limit=10').then(r => setItems(r.data ?? [])).catch(() => {});
  useEffect(() => { load(); const timer = window.setInterval(load, 30000); return () => window.clearInterval(timer); }, []);
  const isPersistentBroadcast = (notice: Notice) => Boolean(notice.is_persistent_broadcast || notice.broadcast_id);
  const unread = items.filter(n => !n.is_read && !isPersistentBroadcast(n)).length;
  async function toggle() { setOpen(v => !v); if (unread) { const ids = items.filter(n => !n.is_read && !isPersistentBroadcast(n)).map(n => n.id); setItems(v => v.map(n => ids.includes(n.id) ? {...n, is_read: true} : n)); await api.post('/notifications/read', {ids}).catch(() => {}); } }
  return <div className="relative"><button onClick={toggle} aria-label="Open notifications" className="relative rounded-xl border border-parchment-line bg-parchment p-2 text-gold-700 hover:bg-gold-50"><Bell size={19}/>{unread > 0 && <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-ember-500 px-1 text-center text-[10px] font-bold text-white">{unread > 9 ? '9+' : unread}</span>}</button>{open && <section className="absolute right-0 top-12 z-50 w-[min(360px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-parchment-line bg-white shadow-2xl"><header className="flex items-center justify-between border-b border-parchment-line px-4 py-3"><b className="text-sm text-ink">Recent notifications</b><button onClick={() => setOpen(false)} aria-label="Close notifications"><X size={17}/></button></header><div className="max-h-96 overflow-y-auto">{items.length ? items.map(n => <article key={n.id} className="border-b border-slate-100 px-4 py-3 last:border-0"><p className="text-sm font-bold text-ink">{n.title}</p><p className="mt-1 text-xs leading-5 text-ink-600">{n.body}</p><time className="mt-2 block text-[10px] text-slate-400">{new Date(n.created_at).toLocaleString()}</time></article>) : <p className="p-5 text-center text-sm text-ink-600">No notifications yet.</p>}</div></section>}</div>;
}

export default function AppShell({ children }: { children: ReactNode }) {
  const { user } = useAuth(); const [mobileOpen, setMobileOpen] = useState(false);
  return <div className="app-shell min-h-screen"><div className="fixed inset-y-0 left-0 z-30 hidden lg:block"><Sidebar/></div><header className="app-shell-header sticky top-0 z-20 backdrop-blur lg:ml-72"><div className="flex h-16 items-center justify-between px-4 sm:px-5"><button onClick={() => setMobileOpen(true)} className="rounded-lg p-2 text-brand-700 lg:hidden"><Menu/></button><Link to="/profile" className="hidden text-sm text-slate-500 hover:text-brand-700 sm:block" title="Open my profile">Welcome back, {user?.full_name?.split(' ')[0] ?? 'User'}</Link><Link to="/dashboard" className="lg:hidden"><Logo/></Link><div className="flex items-center gap-2 sm:gap-3"><ThemeSwitcher/><NotificationBell/><span className="flex items-center gap-2 text-sm font-medium text-slate-600"><Smartphone size={17} className="text-brand-600"/><span className="hidden sm:inline">Secure services</span></span></div></div></header>{mobileOpen && <div className="fixed inset-0 z-50 lg:hidden"><button onClick={() => setMobileOpen(false)} className="absolute inset-0 bg-slate-950/35"/><div className="relative h-full"><button onClick={() => setMobileOpen(false)} aria-label="Close menu" className="absolute right-3 top-3 z-10 rounded-lg p-2"><X/></button><Sidebar close={() => setMobileOpen(false)}/></div></div>}<main className="app-shell-main px-4 py-6 sm:px-5 sm:py-7 lg:ml-72 lg:px-8">{children}</main></div>;
}
