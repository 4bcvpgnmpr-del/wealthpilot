-- WealthPilot — Productos de interés garantizado (seguros de ahorro, depósitos).
-- Aditivo: el valor se calcula con el último saldo real conocido, los flujos
-- posteriores y el tipo de interés anual vigente.
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "interestRate" DECIMAL(6,3);
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "rateSetAt" TIMESTAMP;
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "anchorValue" DECIMAL(14,2);
ALTER TABLE "investments" ADD COLUMN IF NOT EXISTS "anchorDate" TIMESTAMP;
