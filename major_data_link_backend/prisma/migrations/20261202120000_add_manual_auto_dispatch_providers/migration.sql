ALTER TABLE "PricingSettings"
    ADD COLUMN IF NOT EXISTS "manualIpeAutoProvider" TEXT NOT NULL DEFAULT 'techhub',
    ADD COLUMN IF NOT EXISTS "manualValidationAutoProvider" TEXT NOT NULL DEFAULT 'techhub';
