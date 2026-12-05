import { describe, expect, it } from "vitest";
import { changeRate, daysBetween, grow, interestEarned, interestValue, rateMayHaveChanged } from "./interest";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe("interés garantizado", () => {
  it("un año al 1,3 % convierte 1.000 € en 1.013 €", () => {
    expect(interestValue({ anchorValue: 1000, anchorDate: d("2026-01-01"), ratePct: 1.3 }, [], d("2027-01-01"))).toBe(1013);
  });

  it("medio año da algo menos de la mitad (interés compuesto)", () => {
    const v = grow(1000, d("2026-01-01"), d("2026-07-02"), 1.3); // 182 días
    expect(v).toBeCloseTo(1000 * Math.pow(1.013, 182 / 365), 6);
    expect(v).toBeLessThan(1006.5);
  });

  it("cada aportación genera interés desde su fecha; los rescates restan", () => {
    const state = { anchorValue: 100, anchorDate: d("2026-11-01"), ratePct: 1.3 };
    const flows = [
      { date: d("2026-11-05"), amount: 100 },
      { date: d("2026-12-05"), amount: 100 },
      { date: d("2026-12-10"), amount: -50 },
    ];
    const v = interestValue(state, flows, d("2026-12-31"));
    expect(v).toBeGreaterThan(250);
    expect(v).toBeLessThan(250.6); // ~0,5 € de intereses en dos meses
    expect(interestEarned(state, flows, d("2026-12-31"))).toBeCloseTo(v - 250, 2);
  });

  it("los flujos anteriores al saldo de referencia ya están dentro de él", () => {
    const state = { anchorValue: 300, anchorDate: d("2026-12-01"), ratePct: 1.3 };
    expect(interestValue(state, [{ date: d("2026-11-01"), amount: 100 }], d("2026-12-01"))).toBe(300);
  });

  it("los flujos futuros todavía no cuentan", () => {
    const state = { anchorValue: 300, anchorDate: d("2026-12-01"), ratePct: 0 };
    expect(interestValue(state, [{ date: d("2026-12-20"), amount: 100 }], d("2026-12-10"))).toBe(300);
  });

  it("cambiar el tipo no recalcula el pasado", () => {
    const s1 = { anchorValue: 1000, anchorDate: d("2026-01-01"), ratePct: 1.3 };
    const s2 = changeRate(s1, [], 2, d("2026-07-01"));
    expect(s2.anchorValue).toBe(interestValue(s1, [], d("2026-07-01")));
    expect(s2.anchorDate).toEqual(d("2026-07-01"));
    const end = interestValue(s2, [], d("2027-01-01"));
    // primer semestre al 1,3 % y segundo al 2 %
    expect(end).toBeCloseTo(1000 * Math.pow(1.013, 181 / 365) * Math.pow(1.02, 184 / 365), 1);
  });

  it("días enteros en UTC", () => {
    expect(daysBetween(d("2026-12-01"), d("2026-12-31"))).toBe(30);
    expect(daysBetween(d("2026-12-31"), d("2026-12-01"))).toBe(0);
  });

  it("avisa al empezar un trimestre nuevo", () => {
    expect(rateMayHaveChanged(d("2026-10-01"), d("2026-12-31"))).toBe(false);
    expect(rateMayHaveChanged(d("2026-12-31"), d("2027-01-01"))).toBe(true);
    expect(rateMayHaveChanged(d("2025-12-01"), d("2026-12-01"))).toBe(true);
    expect(rateMayHaveChanged(null, d("2026-12-01"))).toBe(true);
  });
});
