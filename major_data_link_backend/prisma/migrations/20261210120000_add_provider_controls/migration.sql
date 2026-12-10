ALTER TABLE "PricingSettings"
  ADD COLUMN IF NOT EXISTS "manualPersonalizationAutoProvider" TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS "providerAvailability" JSONB NOT NULL DEFAULT '{}'::jsonb;
