/**
 * Aportaciones a una inversión.
 *
 * Funciones puras (sin BD). Una aportación actualiza los agregados de la
 * inversión de forma que el motor de cartera (portfolio.ts) siga funcionando
 * igual: valor = quantity × currentPrice y coste = quantity × purchasePrice.
 *
 * - UNITS (ETF, acciones): suma participaciones y recalcula el precio medio de
 *   compra. El precio de mercado no cambia por aportar.
 * - VALUE (PIAS, seguros, planes): quantity = 1. Aportar suma el importe tanto
 *   al total aportado (purchasePrice) como al valor actual (currentPrice), hasta
 *   que el usuario introduzca el valor real que le da su entidad.
 */

export type Valuation = "UNITS" | "VALUE";

export interface Holding {
  valuation: Valuation;
  quantity: number;
  purchasePrice: number; // UNITS: precio medio de compra · VALUE: total aportado
  currentPrice: number; // UNITS: precio de mercado · VALUE: valor actual
}

export interface ContributionInput {
  amount: number; // € aportados (> 0)
  units?: number | null; // participaciones compradas (solo UNITS; si falta se calcula)
  price?: number | null; // precio por participación (solo UNITS; si falta, el actual)
}

export interface ResolvedContribution {
  amount: number;
  units: number | null;
  price: number | null;
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

/** Completa participaciones/precio de una aportación según el tipo de inversión. */
export function resolveContribution(h: Holding, input: ContributionInput): ResolvedContribution {
  if (!(input.amount > 0)) throw new Error("El importe de la aportación debe ser mayor que 0.");
  if (h.valuation === "VALUE") return { amount: round(input.amount, 2), units: null, price: null };

  let units = input.units ?? null;
  let price = input.price ?? null;
  if (units != null && units > 0) {
    price = price ?? input.amount / units;
  } else {
    price = price ?? h.currentPrice;
    if (!(price > 0)) {
      throw new Error("Indica las participaciones compradas: aún no hay un precio con el que calcularlas.");
    }
    units = input.amount / price;
  }
  return { amount: round(input.amount, 2), units: round(units, 6), price: round(price, 4) };
}

/** Nuevo estado de la inversión tras sumar una aportación ya resuelta. */
export function applyContribution(h: Holding, c: ResolvedContribution): Holding {
  if (h.valuation === "VALUE") {
    return {
      ...h,
      quantity: 1,
      purchasePrice: round(h.purchasePrice + c.amount, 4),
      currentPrice: round(h.currentPrice + c.amount, 4),
    };
  }
  const units = c.units ?? 0;
  const newQty = h.quantity + units;
  const cost = h.quantity * h.purchasePrice + c.amount;
  return {
    ...h,
    quantity: round(newQty, 6),
    purchasePrice: newQty > 0 ? round(cost / newQty, 4) : 0,
    // Si aún no había precio de mercado, el de esta compra es la mejor referencia
    currentPrice: h.currentPrice > 0 ? h.currentPrice : (c.price ?? 0),
  };
}

/** Estado de la inversión tras deshacer una aportación (al borrarla). */
export function revertContribution(h: Holding, c: ResolvedContribution): Holding {
  if (h.valuation === "VALUE") {
    return {
      ...h,
      quantity: 1,
      purchasePrice: Math.max(round(h.purchasePrice - c.amount, 4), 0),
      currentPrice: Math.max(round(h.currentPrice - c.amount, 4), 0),
    };
  }
  const units = c.units ?? 0;
  const newQty = round(h.quantity - units, 6);
  if (newQty <= 0) {
    throw new Error(
      "No se puede borrar: la inversión se quedaría sin participaciones. Si la has vendido entera, elimina la inversión.",
    );
  }
  const cost = Math.max(h.quantity * h.purchasePrice - c.amount, 0);
  return { ...h, quantity: newQty, purchasePrice: round(cost / newQty, 4) };
}

// ────────────────────────────────
// Aportaciones periódicas
// ────────────────────────────────

export type Frequency = "WEEKLY" | "MONTHLY";

/** Máximo de aportaciones atrasadas que se registran de golpe (p. ej. tras meses sin abrir la app). */
export const MAX_CATCH_UP = 12;

/** Siguiente fecha: +7 días, o el mismo día del mes siguiente (ajustado a fin de mes). */
export function nextOccurrence(date: Date, frequency: Frequency, anchorDay?: number): Date {
  const d = new Date(date);
  if (frequency === "WEEKLY") {
    d.setUTCDate(d.getUTCDate() + 7);
    return d;
  }
  const day = anchorDay ?? d.getUTCDate();
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, lastDay)));
}

/**
 * Fechas de aportación periódica ya vencidas (≤ hoy) y la siguiente pendiente.
 * El día del mes original se conserva: una aportación del 31 cae el 30 en
 * abril y vuelve al 31 en mayo.
 */
export function dueOccurrences(
  nextDate: Date,
  frequency: Frequency,
  today: Date,
): { due: Date[]; next: Date } {
  const anchorDay = nextDate.getUTCDate();
  const due: Date[] = [];
  let cursor = new Date(nextDate);
  while (cursor.getTime() <= today.getTime() && due.length < MAX_CATCH_UP) {
    due.push(cursor);
    cursor = nextOccurrence(cursor, frequency, anchorDay);
  }
  // Si se alcanzó el tope, saltamos hasta la próxima fecha futura sin registrar más
  while (cursor.getTime() <= today.getTime()) cursor = nextOccurrence(cursor, frequency, anchorDay);
  return { due, next: cursor };
}
