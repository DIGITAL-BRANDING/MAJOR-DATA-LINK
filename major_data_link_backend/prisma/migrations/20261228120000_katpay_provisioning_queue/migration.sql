ALTER TABLE "User" ADD COLUMN "katpayProvisionNextAt" TIMESTAMP(3),
  ADD COLUMN "katpayProvisionLeaseUntil" TIMESTAMP(3),
  ADD COLUMN "katpayProvisionLeaseToken" TEXT,
  ADD COLUMN "katpayProvisionAttempts" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "User_accountStatus_katpayProvisionNextAt_idx" ON "User"("accountStatus", "katpayProvisionNextAt");
