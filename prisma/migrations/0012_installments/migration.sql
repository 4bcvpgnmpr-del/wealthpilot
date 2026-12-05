-- WealthPilot — Compras a plazos (cuotas). Aditivo: las deudas existentes no cambian.
ALTER TABLE "liabilities" ADD COLUMN IF NOT EXISTS "provider" TEXT;
ALTER TABLE "liabilities" ADD COLUMN IF NOT EXISTS "installmentAmount" DECIMAL(14,2);
ALTER TABLE "liabilities" ADD COLUMN IF NOT EXISTS "installmentsTotal" INTEGER;
ALTER TABLE "liabilities" ADD COLUMN IF NOT EXISTS "firstInstallmentDate" TIMESTAMP(3);
