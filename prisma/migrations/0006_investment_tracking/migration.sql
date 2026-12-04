-- WealthPilot — Seguimiento de inversiones: precios automáticos y aportaciones.
-- Todo es aditivo: las inversiones existentes siguen igual (valuation = 'UNITS',
-- precio manual) hasta que se les asigne un símbolo de cotización.

ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "valuation" TEXT NOT NULL DEFAULT 'UNITS';
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "quoteSymbol" TEXT;
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "priceUpdatedAt" TIMESTAMP;
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "priceError" TEXT;
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "recurringAmount" DECIMAL(14,2);
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "recurringFrequency" TEXT;
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "recurringNextDate" TIMESTAMP;

ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "automatic" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "price_quotes" (
  "symbol" TEXT PRIMARY KEY,
  "close" DECIMAL(18,6) NOT NULL,
  "date" DATE NOT NULL,
  "fetchedAt" TIMESTAMP NOT NULL DEFAULT now()
);
