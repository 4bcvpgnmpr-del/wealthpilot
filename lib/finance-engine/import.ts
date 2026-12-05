/**
 * Planificación de una importación de compras del broker (p. ej. Trade Republic).
 *
 * Función pura. Recibe el estado de la inversión, las compras a importar, las
 * aportaciones automáticas ya registradas y los ids ya importados, y decide:
 * - qué compras se crean (las ya importadas se saltan: nunca hay duplicados);
 * - qué aportaciones automáticas se sustituyen: la compra real de la misma
 *   semana (±3 días, mismo importe) reemplaza a la estimada por la app, con
 *   las participaciones exactas del broker;
 * - cómo queda la inversión (participaciones y precio medio).
 */

import { applyContribution, revertContribution, type Holding } from "./contributions";

export interface ImportTrade {
  externalId: string;
  date: string; // YYYY-MM-DD
  amount: number; // € totales pagados (importe + comisión)
  units: number;
  price: number;
}

export interface AutoContribution {
  id: string;
  date: string; // YYYY-MM-DD
  amount: number;
  units: number | null;
  price: number | null;
}

export interface ImportPlan {
  create: ImportTrade[];
  replaceAutoIds: string[];
  duplicates: number;
  final: Holding;
}

export const MATCH_WINDOW_DAYS = 3;

const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

export function planImport(
  holding: Holding,
  trades: ImportTrade[],
  autos: AutoContribution[],
  alreadyImported: Set<string>,
): ImportPlan {
  if (holding.valuation !== "UNITS") {
    throw new Error("Solo se pueden importar compras en inversiones por participaciones (ETF, acciones…).");
  }
  let h = { ...holding };
  const create: ImportTrade[] = [];
  const replaceAutoIds: string[] = [];
  const used = new Set<string>();
  let duplicates = 0;

  for (const t of [...trades].sort((a, b) => a.date.localeCompare(b.date))) {
    if (alreadyImported.has(t.externalId) || create.some((c) => c.externalId === t.externalId)) {
      duplicates++;
      continue;
    }
    if (!(t.units > 0) || !(t.amount > 0)) throw new Error("Hay una compra sin participaciones o sin importe.");

    // Primero se suma la compra real (así deshacer la estimada nunca deja la posición a 0)
    h = applyContribution(h, { amount: t.amount, units: t.units, price: t.price });
    create.push(t);

    const auto = autos
      .filter((a) => !used.has(a.id) && days(a.date, t.date) <= MATCH_WINDOW_DAYS && Math.abs(a.amount - t.amount) < 0.011)
      .sort((a, b) => days(a.date, t.date) - days(b.date, t.date))[0];
    if (auto) {
      used.add(auto.id);
      h = revertContribution(h, { amount: auto.amount, units: auto.units, price: auto.price });
      replaceAutoIds.push(auto.id);
    }
  }
  return { create, replaceAutoIds, duplicates, final: h };
}
