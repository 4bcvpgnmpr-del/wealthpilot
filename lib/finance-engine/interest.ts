/**
 * Productos de interés garantizado (p. ej. un seguro de ahorro flexible).
 *
 * Funciones puras. El valor se calcula a partir de:
 * - un saldo de referencia (el último saldo real conocido, con su fecha);
 * - las aportaciones (+) y rescates (−) posteriores a esa fecha;
 * - el tipo de interés anual neto vigente.
 * Cada importe crece de forma compuesta desde su fecha: importe × (1 + r)^(días/365).
 *
 * Cuando la entidad cambia el tipo (p. ej. cada trimestre), no se recalcula el
 * pasado: se toma como nuevo saldo de referencia el valor de ese día con el
 * tipo anterior y desde ahí se aplica el nuevo.
 *
 * Es una estimación muy ajustada: la forma exacta en que cada entidad abona los
 * intereses puede variar unos céntimos. Al introducir el saldo real de un
 * extracto, la diferencia desaparece.
 */

export interface InterestFlow {
  date: Date;
  amount: number; // + aportación · − rescate
}

export interface InterestState {
  anchorValue: number; // saldo real conocido
  anchorDate: Date; // fecha de ese saldo
  ratePct: number; // interés anual neto, en % (p. ej. 1.3)
}

const DAY = 86_400_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Días enteros (UTC) entre dos fechas; 0 si la segunda es anterior. */
export function daysBetween(from: Date, to: Date): number {
  const a = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  const b = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  return Math.max(0, Math.round((b - a) / DAY));
}

/** Un importe que crece al tipo anual compuesto entre dos fechas. */
export function grow(amount: number, from: Date, to: Date, ratePct: number): number {
  return amount * Math.pow(1 + ratePct / 100, daysBetween(from, to) / 365);
}

/** Valor a una fecha: saldo de referencia + flujos posteriores, todo capitalizado. */
export function interestValue(state: InterestState, flows: InterestFlow[], at: Date): number {
  if (!(state.ratePct > -100)) throw new Error("Tipo de interés no válido.");
  let v = grow(state.anchorValue, state.anchorDate, at, state.ratePct);
  for (const f of flows) {
    // Lo anterior (o del mismo día) al saldo de referencia ya está dentro de él
    if (f.date.getTime() <= state.anchorDate.getTime() || f.date.getTime() > at.getTime()) continue;
    v += grow(f.amount, f.date, at, state.ratePct);
  }
  return round2(v);
}

/** Intereses generados entre el saldo de referencia y `at` (valor − saldo − flujos netos). */
export function interestEarned(state: InterestState, flows: InterestFlow[], at: Date): number {
  const net = flows
    .filter((f) => f.date.getTime() > state.anchorDate.getTime() && f.date.getTime() <= at.getTime())
    .reduce((s, f) => s + f.amount, 0);
  return round2(interestValue(state, flows, at) - state.anchorValue - net);
}

/** Cambio de tipo sin efecto retroactivo: nuevo saldo de referencia = valor de hoy con el tipo anterior. */
export function changeRate(state: InterestState, flows: InterestFlow[], newRatePct: number, at: Date): InterestState {
  return { anchorValue: interestValue(state, flows, at), anchorDate: at, ratePct: newRatePct };
}

/** Trimestre natural (1-4) de una fecha. */
export const quarterOf = (d: Date) => Math.floor(d.getUTCMonth() / 3) + 1;

/** ¿Ha empezado un trimestre nuevo desde que se fijó el tipo? (la entidad puede haberlo cambiado) */
export function rateMayHaveChanged(rateSetAt: Date | null, today: Date): boolean {
  if (!rateSetAt) return true;
  return rateSetAt.getUTCFullYear() !== today.getUTCFullYear() || quarterOf(rateSetAt) !== quarterOf(today);
}
