-- WealthPilot — Carteras de fondos (p. ej. un PIAS unit linked).
-- Aditivo: añade la tabla de fondos de una cartera y el desglose de aportaciones.

CREATE TABLE IF NOT EXISTS "investment_components" (
  "id" TEXT PRIMARY KEY,
  "investmentId" TEXT NOT NULL REFERENCES "investments"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "quoteSymbol" TEXT,
  "units" DECIMAL(18,8) NOT NULL,
  "price" DECIMAL(18,6),
  "priceDate" DATE,
  "priceError" TEXT,
  "createdAt" TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "investment_components_investmentId_idx" ON "investment_components" ("investmentId");

ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "breakdown" JSONB;
