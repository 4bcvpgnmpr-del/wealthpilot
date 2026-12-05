-- WealthPilot — Ingresos desde el móvil (transferencias, Bizum, pensión…)
-- Aditivo: los ingresos existentes quedan como MANUAL y sin cambios.
ALTER TABLE "incomes" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE "incomes" ADD COLUMN IF NOT EXISTS "merchant" TEXT;
ALTER TABLE "incomes" ADD COLUMN IF NOT EXISTS "card" TEXT;
ALTER TABLE "incomes" ADD COLUMN IF NOT EXISTS "pending" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "incomes_userId_source_startDate_idx" ON "incomes"("userId", "source", "startDate");

-- Las reglas aprendidas distinguen gastos e ingresos (BET365 puede ser las dos cosas)
ALTER TABLE "merchant_rules" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'EXPENSE';
DROP INDEX IF EXISTS "merchant_rules_userId_merchant_key";
CREATE UNIQUE INDEX IF NOT EXISTS "merchant_rules_userId_kind_merchant_key" ON "merchant_rules"("userId", "kind", "merchant");
