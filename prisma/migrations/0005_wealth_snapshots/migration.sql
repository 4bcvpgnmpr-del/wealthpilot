-- WealthPilot — Fotos diarias del patrimonio para la gráfica de evolución.
-- Una fila por usuario y día. La historia empieza el día en que se aplica esta
-- migración: no se reconstruye ni se inventa ningún valor pasado.
CREATE TABLE IF NOT EXISTS "wealth_snapshots" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "date" DATE NOT NULL,
  "assets" DECIMAL(14,2) NOT NULL,
  "investments" DECIMAL(14,2) NOT NULL,
  "liabilities" DECIMAL(14,2) NOT NULL,
  "netWorth" DECIMAL(14,2) NOT NULL,
  "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE ("userId", "date")
);
