import { Prisma } from '@prisma/client';
import { env } from '../config/env.js';
import { getPricingSettings, updatePricingSettings } from './pricing-settings.service.js';

export const MANAGED_PROVIDERS = ['hkverify', 'verifyplatform', 'abjiktech', 'techhub', 'franceverified', 'hubbu', 'monnify'] as const;
export type ManagedProvider = (typeof MANAGED_PROVIDERS)[number];
export const PROVIDER_LABELS: Record<ManagedProvider, string> = {
  hkverify: 'HK Verify',
  techhub: 'Techhub', abjiktech: 'AbjikTech', franceverified: 'FranceVerified',
  hubbu: 'Hubbu', monnify: 'Monnify', verifyplatform: 'VerifyPlatform'
};

export type VerificationDomain = 'nin' | 'bvn';
const FALLBACK_ORDER_KEY: Record<VerificationDomain, string> = { nin: 'ninFallbackOrder', bvn: 'bvnFallbackOrder' };
const DEFAULT_FALLBACK_ORDER: Record<VerificationDomain, ManagedProvider[]> = {
  nin: ['hkverify', 'verifyplatform', 'abjiktech', 'techhub'],
  bvn: ['hkverify', 'verifyplatform', 'abjiktech', 'techhub']
};

function availabilityMap(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export async function listProviderAvailability() {
  const settings = await getPricingSettings();
  const stored = availabilityMap(settings.providerAvailability);
  return Object.fromEntries(MANAGED_PROVIDERS.map((provider) => [provider, stored[provider] !== false])) as Record<ManagedProvider, boolean>;
}

export async function isProviderEnabled(provider: string) {
  if (!MANAGED_PROVIDERS.includes(provider as ManagedProvider)) return false;
  if (provider === 'hkverify' && !env.HKVERIFY_API_KEY) return false;
  return (await listProviderAvailability())[provider as ManagedProvider];
}

export async function updateProviderAvailability(input: Record<ManagedProvider, boolean>) {
  const current = await getPricingSettings();
  const next = { ...availabilityMap(current.providerAvailability), ...input };
  await updatePricingSettings({ providerAvailability: next as Prisma.InputJsonValue });
  return next;
}

export async function getVerificationFallbackOrder(domain: VerificationDomain): Promise<ManagedProvider[]> {
  const settings = await getPricingSettings();
  const stored = availabilityMap(settings.providerAvailability);
  const value = stored[FALLBACK_ORDER_KEY[domain]];
  const order = Array.isArray(value) ? value.filter((item): item is ManagedProvider =>
    typeof item === 'string' && MANAGED_PROVIDERS.includes(item as ManagedProvider)) : [];
  return order.length ? [...new Set(order)] : [...DEFAULT_FALLBACK_ORDER[domain]];
}

export async function updateVerificationFallbackOrders(input: Record<VerificationDomain, ManagedProvider[]>) {
  const current = await getPricingSettings();
  const nin = [...new Set(input.nin)];
  const bvn = [...new Set(input.bvn)];
  const next = { ...availabilityMap(current.providerAvailability),
    [FALLBACK_ORDER_KEY.nin]: nin,
    [FALLBACK_ORDER_KEY.bvn]: bvn
  };
  await updatePricingSettings({ providerAvailability: next as Prisma.InputJsonValue });
  return { nin, bvn };
}
