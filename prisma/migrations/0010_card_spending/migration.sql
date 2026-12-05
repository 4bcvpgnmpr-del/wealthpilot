-- WealthPilot — Pagos con tarjeta capturados desde el móvil.
-- Aditivo: los gastos existentes quedan como MANUAL y sin cambios.
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "merchant" TEXT;
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "card" TEXT;
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "pending" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "expenses_userId_source_startDate_idx" ON "expenses"("userId", "source", "startDate");

CREATE TABLE IF NOT EXISTS "merchant_rules" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "merchant" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "merchant_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "merchant_rules_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "merchant_rules_userId_merchant_key" ON "merchant_rules"("userId", "merchant");

CREATE TABLE IF NOT EXISTS "api_tokens" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "api_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "api_tokens_tokenHash_key" ON "api_tokens"("tokenHash");
CREATE INDEX IF NOT EXISTS "api_tokens_userId_idx" ON "api_tokens"("userId");
