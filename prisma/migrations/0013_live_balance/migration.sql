-- WealthPilot — Saldo del banco que se actualiza solo con los avisos del móvil.
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "bank" TEXT;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "balanceDate" TIMESTAMP(3);
