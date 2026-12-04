/**
 * Patrimonio neto y su evolución en el tiempo.
 *
 * Funciones puras (sin BD ni red), igual que el resto del motor financiero.
 * El Dashboard, la gráfica y las fotos diarias leen de aquí: el patrimonio se
 * calcula en un solo sitio.
 */

export interface WealthInput {
  assets: { amount: number }[];
  liabilities: { outstanding: number }[];
  investments: { quantity: number; currentPrice: number }[];
}

export interface WealthResult {
  totalAssets: number;
  investedValue: number;
  totalLiabilities: number;
  netWorth: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function calculateWealth(input: WealthInput): WealthResult {
  const totalAssets = input.assets.reduce((sum, a) => sum + a.amount, 0);
  const totalLiabilities = input.liabilities.reduce((sum, l) => sum + l.outstanding, 0);
  const investedValue = input.investments.reduce((sum, i) => sum + i.quantity * i.currentPrice, 0);
  return {
    totalAssets: round2(totalAssets),
    investedValue: round2(investedValue),
    totalLiabilities: round2(totalLiabilities),
    netWorth: round2(totalAssets + investedValue - totalLiabilities),
  };
}

/** Día (UTC) en formato YYYY-MM-DD. Una foto por día. */
export function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export interface WealthSnapshotPoint {
  date: string; // YYYY-MM-DD
  assets: number;
  investments: number;
  liabilities: number;
  netWorth: number;
}

export type WealthGranularity = "day" | "month";

export interface WealthSeries {
  granularity: WealthGranularity;
  points: WealthSnapshotPoint[];
  /** Variación del patrimonio entre el primer y el último punto (null si hay < 2) */
  change: { amount: number; pct: number | null; since: string } | null;
}

/** A partir de este número de días con datos, la gráfica pasa a un punto por mes. */
export const DAILY_MAX_SPAN_DAYS = 92;

/**
 * Ordena las fotos y elige la resolución:
 * - hasta ~3 meses de historia: un punto por día con datos;
 * - más: un punto por mes (la última foto de cada mes, que es su valor de cierre).
 * Nunca rellena huecos ni interpola: solo se dibujan días en que hubo foto real.
 */
export function buildWealthSeries(snapshots: WealthSnapshotPoint[]): WealthSeries {
  const sorted = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return { granularity: "day", points: [], change: null };

  const spanDays =
    (Date.parse(sorted[sorted.length - 1].date) - Date.parse(sorted[0].date)) / 86_400_000;

  let granularity: WealthGranularity = "day";
  let points = sorted;

  if (spanDays > DAILY_MAX_SPAN_DAYS) {
    granularity = "month";
    const lastOfMonth = new Map<string, WealthSnapshotPoint>();
    for (const s of sorted) lastOfMonth.set(s.date.slice(0, 7), s); // ordenadas: la última gana
    points = [...lastOfMonth.values()];
  }

  let change: WealthSeries["change"] = null;
  if (points.length >= 2) {
    const first = points[0];
    const last = points[points.length - 1];
    const amount = round2(last.netWorth - first.netWorth);
    // % solo con base positiva: un % sobre un patrimonio ≤ 0 no significa nada
    const pct = first.netWorth > 0 ? Math.round((amount / first.netWorth) * 1000) / 10 : null;
    change = { amount, pct, since: first.date };
  }

  return { granularity, points, change };
}
