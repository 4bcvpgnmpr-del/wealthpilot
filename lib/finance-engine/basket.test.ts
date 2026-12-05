import { describe, expect, it } from "vitest";
import { applyBreakdown, basketValue, basketWeights, splitContribution, unitsFromStatement, type BasketComponent } from "./basket";

// Dos fondos: 300 € y 100 € → pesos 75 % / 25 %
const cs: BasketComponent[] = [
  { id: "a", units: 3, price: 100 },
  { id: "b", units: 10, price: 10 },
];

describe("valor y pesos de la cartera", () => {
  it("suma participaciones × precio", () => {
    expect(basketValue(cs)).toBe(400);
    expect(basketWeights(cs)).toEqual({ a: 75, b: 25 });
  });

  it("un fondo sin precio todavía no suma ni pesa", () => {
    const withMissing = [...cs, { id: "c", units: 5, price: null }];
    expect(basketValue(withMissing)).toBe(400);
    expect(basketWeights(withMissing).c).toBe(0);
  });
});

describe("reparto de aportaciones", () => {
  it("reparte según el peso actual y mantiene la distribución", () => {
    const bd = splitContribution(cs, 40);
    expect(bd).toEqual([
      { id: "a", units: 0.3 }, // 30 € / 100
      { id: "b", units: 1 }, // 10 € / 10
    ]);
    const after = applyBreakdown(cs, bd, 1);
    expect(basketValue(after)).toBe(440);
    expect(basketWeights(after)).toEqual({ a: 75, b: 25 });
  });

  it("deshacer devuelve las participaciones originales", () => {
    const bd = splitContribution(cs, 40);
    expect(applyBreakdown(applyBreakdown(cs, bd, 1), bd, -1)).toEqual(cs);
  });

  it("si la cartera vale 0, reparte a partes iguales entre los fondos con precio", () => {
    const empty: BasketComponent[] = [
      { id: "a", units: 0, price: 100 },
      { id: "b", units: 0, price: 10 },
      { id: "c", units: 0, price: null },
    ];
    expect(splitContribution(empty, 50)).toEqual([
      { id: "a", units: 0.25 },
      { id: "b", units: 2.5 },
    ]);
  });

  it("sin ningún precio no se puede repartir", () => {
    expect(() => splitContribution([{ id: "a", units: 1, price: null }], 50)).toThrow(/precio/);
  });

  it("no deja participaciones negativas al deshacer", () => {
    expect(() => applyBreakdown(cs, [{ id: "a", units: 5 }], -1)).toThrow(/negativas/);
  });
});

describe("participaciones desde el extracto", () => {
  it("saldo ÷ valor liquidativo, con precisión (el extracto redondea a 2 decimales)", () => {
    // Extracto: 0,02 uds · 2.697,15 € · saldo 40,56 € → en realidad son 0,015…
    expect(unitsFromStatement(40.56, 2697.15)).toBeCloseTo(0.01503810, 8);
    expect(unitsFromStatement(273.59, 282.46) * 282.46).toBeCloseTo(273.59, 2);
  });

  it("valida los datos", () => {
    expect(() => unitsFromStatement(10, 0)).toThrow();
    expect(() => unitsFromStatement(-1, 10)).toThrow();
  });
});
