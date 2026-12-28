CREATE TABLE "UserVirtualAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "accountNumber" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserVirtualAccount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UserVirtualAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "UserVirtualAccount_provider_accountNumber_key" ON "UserVirtualAccount"("provider", "accountNumber");
CREATE INDEX "UserVirtualAccount_userId_provider_idx" ON "UserVirtualAccount"("userId", "provider");
