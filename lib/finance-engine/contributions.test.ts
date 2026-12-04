import { describe, expect, it } from "vitest";
import {
  MAX_CATCH_UP,
  applyContribution,
  dueOccurrences,
  nextOccurrence,
  resolveContribution,
  revertContribution,
  type Holding,
} from "./contributions";

const etf: Holding = { valuation: "UNITS", quantity: 2, purchasePrice: 30, currentPrice: 40 };
const pias: Holding = { valuation: "VALUE", quantity: 1, purchasePrice: 900, currentPrice: 950 };
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (x: Date) => x.toISOString().slice(0, 10);

describe("aportaciones por participaciones (ETF)", () => {
  it("sin participaciones indicadas, las calcula con el precio actual", () => {
    expect(resolveContribution(etf, { amount: 10 })).toEqual({ amount: 10, units: 0.25, price: 40 });
  });

  it("con participaciones indicadas, deduce el precio de compra", () => {
    expect(resolveContribution(etf, { amount: 10, units: 0.2 })).toEqual({ amount: 10, units: 0.2, price: 50 });
  });

  it("suma participaciones y recalcula el precio medio; el precio de mercado no cambia", () => {
    const c = resolveContribution(etf, { amount: 10 }); // 0,25 uds
    const after = applyContribution(etf, c);
    expect(after.quantity).toBe(2.25);
    expect(after.purchasePrice).toBeCloseTo(70 / 2.25, 4); // coste 60 + 10
    expect(after.currentPrice).toBe(40);
    // coste total = aportado total
    expect(after.quantity * after.purchasePrice).toBeCloseTo(70, 2);
  });

  it("deshacer devuelve exactamente al estado anterior", () => {
    const c = resolveContribution(etf, { amount: 10 });
    const back = revertContribution(applyContribution(etf, c), c);
    expect(back.quantity).toBeCloseTo(2, 6);
    expect(back.purchasePrice).toBeCloseTo(30, 3);
  });

  it("no deja borrar una aportación si la posición se quedaría sin participaciones", () => {
    const fresh: Holding = { valuation: "UNITS", quantity: 0.25, purchasePrice: 40, currentPrice: 40 };
    expect(() => revertContribution(fresh, { amount: 10, units: 0.25, price: 40 })).toThrow(/sin participaciones/);
  });

  it("sin precio conocido exige indicar las participaciones", () => {
    const noPrice: Holding = { valuation: "UNITS", quantity: 1, purchasePrice: 0, currentPrice: 0 };
    expect(() => resolveContribution(noPrice, { amount: 10 })).toThrow(/participaciones/);
  });

  it("rechaza importes no positivos", () => {
    expect(() => resolveContribution(etf, { amount: 0 })).toThrow();
  });
});

describe("aportaciones por valor total (PIAS, seguros)", () => {
  it("suma el importe al total aportado y al valor actual", () => {
    const c = resolveContribution(pias, { amount: 50 });
    expect(c).toEqual({ amount: 50, units: null, price: null });
    expect(applyContribution(pias, c)).toEqual({ valuation: "VALUE", quantity: 1, purchasePrice: 950, currentPrice: 1000 });
  });

  it("deshacer resta el importe", () => {
    expect(revertContribution(pias, { amount: 50, units: null, price: null })).toMatchObject({
      purchasePrice: 850,
      currentPrice: 900,
    });
  });
});

describe("aportaciones periódicas", () => {
  it("semanal: +7 días", () => {
    expect(iso(nextOccurrence(d("2026-12-05"), "WEEKLY"))).toBe("2026-12-12");
  });

  it("mensual: conserva el día y se ajusta a fin de mes", () => {
    expect(iso(nextOccurrence(d("2026-01-31"), "MONTHLY"))).toBe("2026-02-28");
    expect(iso(nextOccurrence(d("2026-02-28"), "MONTHLY", 31))).toBe("2026-03-31");
    expect(iso(nextOccurrence(d("2026-12-15"), "MONTHLY"))).toBe("2027-01-15");
  });

  it("devuelve las fechas vencidas y la siguiente pendiente", () => {
    const r = dueOccurrences(d("2026-12-01"), "WEEKLY", d("2026-12-20"));
    expect(r.due.map(iso)).toEqual(["2026-12-01", "2026-12-08", "2026-12-15"]);
    expect(iso(r.next)).toBe("2026-12-22");
  });

  it("nada vencido si la próxima fecha es futura", () => {
    const r = dueOccurrences(d("2026-12-25"), "MONTHLY", d("2026-12-20"));
    expect(r.due).toEqual([]);
    expect(iso(r.next)).toBe("2026-12-25");
  });

  it("el día 31 vuelve a caer en 31 los meses que lo tienen", () => {
    const r = dueOccurrences(d("2026-01-31"), "MONTHLY", d("2026-05-31"));
    expect(r.due.map(iso)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
  });

  it("como mucho registra MAX_CATCH_UP atrasadas y salta a la siguiente futura", () => {
    const r = dueOccurrences(d("2025-01-01"), "WEEKLY", d("2026-12-20"));
    expect(r.due).toHaveLength(MAX_CATCH_UP);
    expect(r.next.getTime()).toBeGreaterThan(d("2026-12-20").getTime());
  });
});
