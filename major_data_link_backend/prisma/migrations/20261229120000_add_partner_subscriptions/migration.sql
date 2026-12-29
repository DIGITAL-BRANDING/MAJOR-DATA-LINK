ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS 'PARTNER_SUBSCRIPTION';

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

CREATE TABLE "PartnerSubscriptionDiscount" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "discountBasisPoints" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PartnerSubscriptionDiscount_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Partner" ADD COLUMN "subscriptionPlanId" TEXT;
ALTER TABLE "Partner" ADD COLUMN "subscriptionActivatedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "PartnerSubscriptionPlan_code_key" ON "PartnerSubscriptionPlan"("code");
CREATE INDEX "PartnerSubscriptionPlan_isActive_name_idx" ON "PartnerSubscriptionPlan"("isActive", "name");
CREATE UNIQUE INDEX "PartnerSubscriptionDiscount_planId_service_key" ON "PartnerSubscriptionDiscount"("planId", "service");
CREATE INDEX "PartnerSubscriptionDiscount_service_idx" ON "PartnerSubscriptionDiscount"("service");
CREATE INDEX "Partner_subscriptionPlanId_idx" ON "Partner"("subscriptionPlanId");

ALTER TABLE "Partner"
ADD CONSTRAINT "Partner_subscriptionPlanId_fkey"
FOREIGN KEY ("subscriptionPlanId") REFERENCES "PartnerSubscriptionPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PartnerSubscriptionDiscount"
ADD CONSTRAINT "PartnerSubscriptionDiscount_planId_fkey"
FOREIGN KEY ("planId") REFERENCES "PartnerSubscriptionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
