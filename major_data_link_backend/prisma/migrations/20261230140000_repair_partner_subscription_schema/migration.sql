-- Repair partner-subscription schema drift without changing existing data.
-- This is safe to apply when the original migration is recorded as applied
-- but one or more of its columns/tables are absent from the runtime database.

ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS 'PARTNER_SUBSCRIPTION';

DO $$ BEGIN
    CREATE TYPE "PartnerSubscriptionServiceCategory" AS ENUM (
        'NIN_SLIPS', 'BVN_SLIPS', 'IPE', 'VALIDATION', 'PERSONALIZATION',
        'NIN_MODIFICATION', 'BVN_MODIFICATION_BANKS', 'AGENCY_BVN_MODIFICATION',
        'AIRTIME', 'DATA'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "PartnerSubscriptionPlan" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "priceKobo" BIGINT NOT NULL DEFAULT 0,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PartnerSubscriptionPlan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PartnerSubscriptionServiceRule" (
    "id" TEXT NOT NULL,
    "planId" TEXT,
    "category" "PartnerSubscriptionServiceCategory" NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "unitPriceKobo" BIGINT,
    "discountBasisPoints" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PartnerSubscriptionServiceRule_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Partner" ADD COLUMN IF NOT EXISTS "subscriptionPlanId" TEXT;
ALTER TABLE "Partner" ADD COLUMN IF NOT EXISTS "subscriptionActivatedAt" TIMESTAMP(3);
ALTER TABLE "Partner" ADD COLUMN IF NOT EXISTS "pendingSubscriptionPlanId" TEXT;
ALTER TABLE "PartnerSubscriptionServiceRule" ADD COLUMN IF NOT EXISTS "planId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "PartnerSubscriptionPlan_code_key" ON "PartnerSubscriptionPlan"("code");
CREATE INDEX IF NOT EXISTS "PartnerSubscriptionPlan_isActive_name_idx" ON "PartnerSubscriptionPlan"("isActive", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "PartnerSubscriptionServiceRule_planId_category_key" ON "PartnerSubscriptionServiceRule"("planId", "category");
CREATE INDEX IF NOT EXISTS "PartnerSubscriptionServiceRule_category_isEnabled_idx" ON "PartnerSubscriptionServiceRule"("category", "isEnabled");
CREATE INDEX IF NOT EXISTS "Partner_subscriptionPlanId_idx" ON "Partner"("subscriptionPlanId");
CREATE INDEX IF NOT EXISTS "Partner_pendingSubscriptionPlanId_idx" ON "Partner"("pendingSubscriptionPlanId");

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'Partner_subscriptionPlanId_fkey'
          AND conrelid = '"Partner"'::regclass
    ) THEN
        ALTER TABLE "Partner"
        ADD CONSTRAINT "Partner_subscriptionPlanId_fkey"
        FOREIGN KEY ("subscriptionPlanId") REFERENCES "PartnerSubscriptionPlan"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'Partner_pendingSubscriptionPlanId_fkey'
          AND conrelid = '"Partner"'::regclass
    ) THEN
        ALTER TABLE "Partner"
        ADD CONSTRAINT "Partner_pendingSubscriptionPlanId_fkey"
        FOREIGN KEY ("pendingSubscriptionPlanId") REFERENCES "PartnerSubscriptionPlan"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'PartnerSubscriptionServiceRule_planId_fkey'
          AND conrelid = '"PartnerSubscriptionServiceRule"'::regclass
    ) THEN
        ALTER TABLE "PartnerSubscriptionServiceRule"
        ADD CONSTRAINT "PartnerSubscriptionServiceRule_planId_fkey"
        FOREIGN KEY ("planId") REFERENCES "PartnerSubscriptionPlan"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- Keep the intended non-null relationship where there are no pre-existing
-- orphan rows. Do not guess a plan assignment for any existing rule rows.
DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "PartnerSubscriptionServiceRule" WHERE "planId" IS NULL
    ) THEN
        ALTER TABLE "PartnerSubscriptionServiceRule" ALTER COLUMN "planId" SET NOT NULL;
    END IF;
END $$;
