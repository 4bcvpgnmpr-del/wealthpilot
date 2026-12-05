/**
 * Carteras de fondos (p. ej. un PIAS unit linked).
 *
 * Funciones puras. Una cartera es una lista de fondos con sus participaciones
 * y su último valor liquidativo. Su valor es la suma de participaciones × precio.
 *
 * Una aportación (p. ej. los 50 €/mes del PIAS) se reparte entre los fondos
 * según el peso actual de cada uno, que es como la reparte una cartera gestionada
 * que mantiene su distribución. El reparto exacto de la entidad puede variar
 * un poco: por eso las participaciones se pueden ajustar con el extracto.
 */

export interface BasketComponent {
  id: string;
  units: number;
  price: number | null; // último valor liquidativo conocido
}

/** Participaciones compradas de cada fondo en una aportación (se guarda para poder deshacerla). */
export type Breakdown = { id: string; units: number }[];

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

export function componentValue(c: BasketComponent): number {
  return c.price != null && c.price > 0 ? c.units * c.price : 0;
}

/** Valor total de la cartera (los fondos sin precio aún no suman). */
export function basketValue(components: BasketComponent[]): number {
  return round(
    components.reduce((sum, c) => sum + componentValue(c), 0),
    2,
  );
}

/** Peso de cada fondo (0-100) sobre el valor total. */
export function basketWeights(components: BasketComponent[]): Record<string, number> {
  const total = components.reduce((s, c) => s + componentValue(c), 0);
  return Object.fromEntries(components.map((c) => [c.id, total > 0 ? round((componentValue(c) / total) * 100, 2) : 0]));
}

/**
 * Reparte un importe entre los fondos según su peso actual y devuelve las
 * participaciones que se compran de cada uno. Si la cartera aún vale 0, lo
 * reparte a partes iguales entre los fondos con precio.
 */
export function splitContribution(components: BasketComponent[], amount: number): Breakdown {
  if (!(amount > 0)) throw new Error("El importe de la aportación debe ser mayor que 0.");
  const priced = components.filter((c) => c.price != null && c.price > 0);
  if (priced.length === 0) {
    throw new Error("Ningún fondo de la cartera tiene precio todavía: actualiza precios antes de aportar.");
  }
  const total = priced.reduce((s, c) => s + componentValue(c), 0);
  return priced.map((c) => {
    const share = total > 0 ? componentValue(c) / total : 1 / priced.length;
    return { id: c.id, units: round((amount * share) / (c.price as number), 8) };
  });
}

/** Suma (sign = 1) o resta (sign = -1) un desglose a las participaciones de la cartera. */
export function applyBreakdown(components: BasketComponent[], breakdown: Breakdown, sign: 1 | -1): BasketComponent[] {
  const delta = new Map(breakdown.map((b) => [b.id, b.units]));
  return components.map((c) => {
    const d = delta.get(c.id) ?? 0;
    const units = round(c.units + sign * d, 8);
    if (units < -1e-8) {
      throw new Error("No se puede deshacer: algún fondo se quedaría con participaciones negativas. Ajusta la composición con tu extracto.");
    }
    return { ...c, units: Math.max(units, 0) };
  });
}

/** Participaciones a partir del extracto: saldo ÷ valor liquidativo. */
export function unitsFromStatement(balance: number, nav: number): number {
  if (!(balance >= 0)) throw new Error("El saldo no puede ser negativo.");
  if (!(nav > 0)) throw new Error("El valor liquidativo debe ser mayor que 0.");
  return round(balance / nav, 8);
}
