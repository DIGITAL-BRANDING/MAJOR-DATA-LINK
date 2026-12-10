import { Prisma } from '@prisma/client';
import { getPricingSettings, updatePricingSettings } from './pricing-settings.service.js';

export const MANAGED_PROVIDERS = ['techhub', 'abjiktech', 'franceverified', 'hubbu', 'monnify', 'verifyplatform'] as const;
export type ManagedProvider = (typeof MANAGED_PROVIDERS)[number];
export const PROVIDER_LABELS: Record<ManagedProvider, string> = {
  techhub: 'Techhub', abjiktech: 'AbjikTech', franceverified: 'FranceVerified',
  hubbu: 'Hubbu', monnify: 'Monnify', verifyplatform: 'VerifyPlatform'
};

function availabilityMap(value: unknown): Partial<Record<ManagedProvider, boolean>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Partial<Record<ManagedProvider, boolean>>;
}

export async function listProviderAvailability() {
  const settings = await getPricingSettings();
  const stored = availabilityMap(settings.providerAvailability);
  return Object.fromEntries(MANAGED_PROVIDERS.map((provider) => [provider, stored[provider] !== false])) as Record<ManagedProvider, boolean>;
}

export async function isProviderEnabled(provider: string) {
  if (!MANAGED_PROVIDERS.includes(provider as ManagedProvider)) return false;
  return (await listProviderAvailability())[provider as ManagedProvider];
}

export async function updateProviderAvailability(input: Record<ManagedProvider, boolean>) {
  const current = await getPricingSettings();
  const next = { ...availabilityMap(current.providerAvailability), ...input };
  await updatePricingSettings({ providerAvailability: next as Prisma.InputJsonValue });
  return next;
}
