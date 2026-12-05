-- WealthPilot — Importación de operaciones del broker (p. ej. CSV de Trade Republic).
-- externalId guarda el identificador de la operación en el broker: una misma
-- operación nunca se importa dos veces en la misma inversión.
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "externalId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "transactions_investmentId_externalId_key" ON "transactions" ("investmentId", "externalId");
