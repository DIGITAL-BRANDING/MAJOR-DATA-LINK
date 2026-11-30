import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import AppShell from '../components/AppShell';
import ServiceTile from '../components/ServiceTile';
import { api } from '../lib/api';
import { SERVICES, SERVICE_GROUPS, activeServiceCount, isServiceInactive, type ServiceGroupId } from '../lib/services';

/**
 * The page behind a service-group tile on the dashboard (CAC Services, TIN
 * Services): every service of that family in one place, each with the family's
 * own picture, like NIN Services does for NIN.
 */
export default function ServiceGroupPage({ group }: { group: ServiceGroupId }) {
  const meta = SERVICE_GROUPS[group];
  const [inactiveKeys, setInactiveKeys] = useState<Set<string> | null>(null);

  useEffect(() => {
    api
      .get<{ status: boolean; data: Array<{ service: string; is_active: boolean }> }>('/public/service-status', false)
      .then((res) => setInactiveKeys(new Set((res.data ?? []).filter((row) => !row.is_active).map((row) => row.service))))
      .catch(() => {});
  }, []);

  const services = SERVICES.filter((service) => service.group === group);
  const count = activeServiceCount(group, inactiveKeys);

  return (
    <AppShell>
      <Link to="/dashboard" className="inline-flex items-center gap-2 font-body text-sm font-semibold text-slate-600 hover:text-ink-900">
        <ArrowLeft size={16} /> Dashboard
      </Link>
      <h1 className="mt-3 font-display text-2xl font-bold text-ink-900">{meta.label}</h1>
      {meta.description && <p className="mt-1 font-body text-sm text-slate-600">{meta.description}</p>}
      <p className="mt-1 font-body text-xs font-semibold text-slate-500">
        {count} active service{count === 1 ? '' : 's'}
      </p>
      <div className="mt-5 grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
        {services.map((service) => (
          <ServiceTile
            key={service.route}
            {...service}
            image={meta.image}
            inactive={isServiceInactive(service.statusKey, inactiveKeys)}
          />
        ))}
      </div>
    </AppShell>
  );
}
