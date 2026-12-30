ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS 'PARTNER_SUBSCRIPTION';

CREATE TYPE "PartnerSubscriptionServiceCategory" AS ENUM (
    'NIN_SLIPS', 'BVN_SLIPS', 'IPE', 'VALIDATION', 'PERSONALIZATION',
    'NIN_MODIFICATION', 'BVN_MODIFICATION_BANKS', 'AGENCY_BVN_MODIFICATION',
    'AIRTIME', 'DATA'
);

CREATE TABLE "PartnerSubscriptionPlan" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "priceKobo" BIGINT NOT NULL DEFAULT 0,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PartnerSubscriptionPlan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PartnerSubscriptionServiceRule" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "category" "PartnerSubscriptionServiceCategory" NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "unitPriceKobo" BIGINT,
    "discountBasisPoints" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PartnerSubscriptionServiceRule_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Partner" ADD COLUMN "subscriptionPlanId" TEXT;
ALTER TABLE "Partner" ADD COLUMN "subscriptionActivatedAt" TIMESTAMP(3);
ALTER TABLE "Partner" ADD COLUMN "pendingSubscriptionPlanId" TEXT;

CREATE UNIQUE INDEX "PartnerSubscriptionPlan_code_key" ON "PartnerSubscriptionPlan"("code");
CREATE INDEX "PartnerSubscriptionPlan_isActive_name_idx" ON "PartnerSubscriptionPlan"("isActive", "name");
CREATE UNIQUE INDEX "PartnerSubscriptionServiceRule_planId_category_key" ON "PartnerSubscriptionServiceRule"("planId", "category");
CREATE INDEX "PartnerSubscriptionServiceRule_category_isEnabled_idx" ON "PartnerSubscriptionServiceRule"("category", "isEnabled");
CREATE INDEX "Partner_subscriptionPlanId_idx" ON "Partner"("subscriptionPlanId");
CREATE INDEX "Partner_pendingSubscriptionPlanId_idx" ON "Partner"("pendingSubscriptionPlanId");

ALTER TABLE "Partner"
ADD CONSTRAINT "Partner_subscriptionPlanId_fkey"
FOREIGN KEY ("subscriptionPlanId") REFERENCES "PartnerSubscriptionPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Partner"
ADD CONSTRAINT "Partner_pendingSubscriptionPlanId_fkey"
FOREIGN KEY ("pendingSubscriptionPlanId") REFERENCES "PartnerSubscriptionPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PartnerSubscriptionServiceRule"
ADD CONSTRAINT "PartnerSubscriptionServiceRule_planId_fkey"
FOREIGN KEY ("planId") REFERENCES "PartnerSubscriptionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
