import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ChevronDown, Search } from 'lucide-react';
import AppShell from '../components/AppShell';
import { api } from '../lib/api';
import { OTHER_VERIFICATION_CATEGORIES, SERVICES, SERVICE_GROUPS, TINT_CLASSES, activeServiceCount, isServiceInactive } from '../lib/services';

/**
 * The page behind the dashboard's "Other Verifications" tile: voter's card,
 * driver's licence, passport, vehicle, bank and electricity meter checks,
 * grouped into sections that open to show their services. A search box filters
 * across all of them (matching sections open by themselves).
 */
export default function OtherVerificationsPage() {
  const meta = SERVICE_GROUPS.other;
  const [inactiveKeys, setInactiveKeys] = useState<Set<string> | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');

  useEffect(() => {
    api
      .get<{ status: boolean; data: Array<{ service: string; is_active: boolean }> }>('/public/service-status', false)
      .then((res) => setInactiveKeys(new Set((res.data ?? []).filter((row) => !row.is_active).map((row) => row.service))))
      .catch(() => {});
  }, []);

  const needle = query.trim().toLowerCase();
  const sections = useMemo(
    () =>
      OTHER_VERIFICATION_CATEGORIES.map((category) => {
        const all = SERVICES.filter((service) => service.group === 'other' && service.category === category.id);
        const shown = needle
          ? all.filter((service) => `${service.label} ${service.description} ${category.label}`.toLowerCase().includes(needle))
          : all;
        const active = all.filter((service) => service.implemented && !isServiceInactive(service.statusKey, inactiveKeys)).length;
        return { category, shown, total: all.length, active };
      }).filter((section) => section.shown.length > 0),
    [needle, inactiveKeys],
  );
  const total = activeServiceCount('other', inactiveKeys);

  function toggle(id: string) {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <AppShell>
      <Link to="/dashboard" className="inline-flex items-center gap-2 font-body text-sm font-semibold text-slate-600 hover:text-ink-900">
        <ArrowLeft size={16} /> Dashboard
      </Link>
      <h1 className="mt-3 font-display text-2xl font-bold text-ink-900">{meta.label}</h1>
      <p className="mt-1 font-body text-sm text-slate-600">{meta.description}</p>
      <p className="mt-1 font-body text-xs font-semibold text-slate-500">
        {total} active service{total === 1 ? '' : 's'}
      </p>

      <label className="relative mt-5 block">
        <span className="sr-only">Search verifications</span>
        <Search size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search e.g. passport, plate number, bank account"
          className="w-full rounded-2xl border border-slate-200 bg-white py-3 pl-11 pr-4 font-body text-sm text-ink-900 shadow-sm outline-none transition focus:border-gold-500 focus:ring-2 focus:ring-gold-500/30"
        />
      </label>

      {sections.length === 0 ? (
        <p className="mt-5 rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center font-body text-sm text-slate-500">
          No verification matches “{query.trim()}”.
        </p>
      ) : (
        <div className="mt-5 grid grid-cols-1 items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sections.map(({ category, shown, active }) => {
            const Icon = category.icon;
            const colors = TINT_CLASSES[category.tint];
            const expanded = needle ? true : open.has(category.id);
            return (
              <section key={category.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <button
                  type="button"
                  onClick={() => toggle(category.id)}
                  aria-expanded={expanded}
                  className="flex w-full flex-col items-center px-4 py-5 text-center transition hover:bg-slate-50"
                >
                  <span className={`flex h-12 w-12 items-center justify-center rounded-2xl ${colors.bg} ${colors.text}`}>
                    <Icon size={24} />
                  </span>
                  <span className="mt-3 font-body text-base font-bold text-ink-900">{category.label}</span>
                  <span className="mt-0.5 font-body text-xs text-slate-500">
                    {active} service{active === 1 ? '' : 's'}
                  </span>
                  <ChevronDown size={18} className={`mt-2 text-gold-600 transition ${expanded ? 'rotate-180' : ''}`} />
                </button>
                {expanded && (
                  <ul className="divide-y divide-slate-100 border-t border-slate-100">
                    {shown.map((service) => {
                      const inactive = isServiceInactive(service.statusKey, inactiveKeys);
                      return (
                        <li key={service.route}>
                          <Link to={service.route} className="flex items-center justify-between gap-3 px-4 py-3 transition hover:bg-slate-50">
                            <span>
                              <span className="block font-body text-sm font-semibold text-ink-900">{service.label}</span>
                              <span className="block font-body text-xs text-slate-500">{service.description}</span>
                            </span>
                            {inactive && (
                              <span className="shrink-0 rounded-full bg-ember-500 px-2 py-1 font-body text-[9px] font-semibold uppercase tracking-wide text-white">
                                Unavailable
                              </span>
                            )}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
    </AppShell>
  );
}
