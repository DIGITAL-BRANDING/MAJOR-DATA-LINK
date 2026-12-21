ALTER TABLE "ResultPinInventory"
ADD COLUMN "soldToPartnerId" TEXT;

CREATE INDEX "ResultPinInventory_soldToPartnerId_createdAt_idx"
ON "ResultPinInventory"("soldToPartnerId", "createdAt");
