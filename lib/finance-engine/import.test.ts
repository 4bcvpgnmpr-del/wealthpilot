import { describe, expect, it } from "vitest";
import { planImport, type ImportTrade } from "./import";
import type { Holding } from "./contributions";

const base: Holding = { valuation: "UNITS", quantity: 0.1, purchasePrice: 700, currentPrice: 740 }; // 70 € de coste
const t = (id: string, date: string, units: number, amount = 10): ImportTrade => ({ externalId: id, date, amount, units, price: amount / units });

describe("planImport", () => {
  it("suma las compras reales con sus participaciones exactas", () => {
    const p = planImport(base, [t("a", "2026-12-09", 0.0135), t("b", "2026-12-16", 0.0134)], [], new Set());
    expect(p.create).toHaveLength(2);
    expect(p.final.quantity).toBeCloseTo(0.1269, 6);
    expect(p.final.quantity * p.final.purchasePrice).toBeCloseTo(90, 2); // 70 + 10 + 10
    expect(p.final.currentPrice).toBe(740); // el precio de mercado no cambia
  });

  it("nunca importa dos veces la misma operación", () => {
    const p = planImport(base, [t("a", "2026-12-09", 0.0135), t("a", "2026-12-09", 0.0135), t("b", "2026-12-16", 0.0134)], [], new Set(["b"]));
    expect(p.create.map((c) => c.externalId)).toEqual(["a"]);
    expect(p.duplicates).toBe(2);
  });

  it("la compra real sustituye a la aportación automática de esa semana", () => {
    // La app había estimado 10 € → 0,01351 uds el 9 dic; la real (10 dic) fue 0,013557
    const after = { ...base, quantity: 0.11351, purchasePrice: 80 / 0.11351 };
    const autos = [{ id: "auto1", date: "2026-12-09", amount: 10, units: 0.01351, price: 740 }];
    const p = planImport(after, [t("real", "2026-12-10", 0.013557)], autos, new Set());
    expect(p.replaceAutoIds).toEqual(["auto1"]);
    expect(p.final.quantity).toBeCloseTo(0.1 + 0.013557, 6); // la estimada desaparece
    expect(p.final.quantity * p.final.purchasePrice).toBeCloseTo(80, 2); // se cuenta una vez, no dos
  });

  it("no sustituye automáticas de otro importe ni demasiado lejanas", () => {
    const autos = [
      { id: "lejos", date: "2026-12-01", amount: 10, units: 0.0135, price: 740 },
      { id: "otro", date: "2026-12-10", amount: 25, units: 0.034, price: 740 },
    ];
    const after = { ...base, quantity: 0.1475, purchasePrice: 105 / 0.1475 };
    const p = planImport(after, [t("real", "2026-12-09", 0.0135)], autos, new Set());
    expect(p.replaceAutoIds).toEqual([]);
  });

  it("cada automática se sustituye una sola vez aunque haya dos compras cerca", () => {
    const after = { ...base, quantity: 0.1135, purchasePrice: 80 / 0.1135 };
    const autos = [{ id: "auto1", date: "2026-12-09", amount: 10, units: 0.0135, price: 740 }];
    const p = planImport(after, [t("r1", "2026-12-08", 0.0135), t("r2", "2026-12-10", 0.0136)], autos, new Set());
    expect(p.replaceAutoIds).toEqual(["auto1"]);
    expect(p.create).toHaveLength(2);
  });

  it("solo para inversiones por participaciones", () => {
    expect(() => planImport({ ...base, valuation: "VALUE" }, [t("a", "2026-12-09", 1)], [], new Set())).toThrow(/participaciones/);
  });
});
