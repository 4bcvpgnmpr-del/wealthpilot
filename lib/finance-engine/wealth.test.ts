import { describe, expect, it } from "vitest";
import { buildWealthSeries, calculateWealth, dayKey, type WealthSnapshotPoint } from "./wealth";

const snap = (date: string, netWorth: number): WealthSnapshotPoint => ({
  date,
  assets: netWorth,
  investments: 0,
  liabilities: 0,
  netWorth,
});

describe("calculateWealth", () => {
  it("activos + inversiones − deudas", () => {
    const r = calculateWealth({
      assets: [{ amount: 2500 }, { amount: 80 }],
      investments: [{ quantity: 10, currentPrice: 102.3 }, { quantity: 0.1, currentPrice: 60000 }],
      liabilities: [{ outstanding: 8000 }],
    });
    expect(r).toEqual({ totalAssets: 2580, investedValue: 7023, totalLiabilities: 8000, netWorth: 1603 });
  });

  it("sin datos, todo a 0", () => {
    expect(calculateWealth({ assets: [], investments: [], liabilities: [] }).netWorth).toBe(0);
  });

  it("redondea a céntimos (sin errores de coma flotante)", () => {
    const r = calculateWealth({ assets: [{ amount: 0.1 }, { amount: 0.2 }], investments: [], liabilities: [] });
    expect(r.totalAssets).toBe(0.3);
  });
});

describe("dayKey", () => {
  it("usa el día UTC", () => {
    expect(dayKey(new Date("2026-12-04T23:30:00Z"))).toBe("2026-12-04");
  });
});

describe("buildWealthSeries", () => {
  it("sin fotos: serie vacía", () => {
    expect(buildWealthSeries([])).toEqual({ granularity: "day", points: [], change: null });
  });

  it("una sola foto: un punto y sin variación", () => {
    const s = buildWealthSeries([snap("2026-12-04", 1000)]);
    expect(s.points).toHaveLength(1);
    expect(s.change).toBeNull();
  });

  it("ordena por fecha y calcula la variación desde el primer día", () => {
    const s = buildWealthSeries([snap("2026-12-10", 1500), snap("2026-12-04", 1000), snap("2026-12-07", 1200)]);
    expect(s.granularity).toBe("day");
    expect(s.points.map((p) => p.date)).toEqual(["2026-12-04", "2026-12-07", "2026-12-10"]);
    expect(s.change).toEqual({ amount: 500, pct: 50, since: "2026-12-04" });
  });

  it("no inventa días sin foto (no rellena huecos)", () => {
    const s = buildWealthSeries([snap("2026-12-01", 100), snap("2026-12-20", 200)]);
    expect(s.points).toHaveLength(2);
  });

  it("con más de ~3 meses pasa a un punto por mes, con el valor de cierre de cada mes", () => {
    const s = buildWealthSeries([
      snap("2026-01-05", 1000),
      snap("2026-01-28", 1100), // cierre de enero
      snap("2026-02-15", 1300),
      snap("2026-05-02", 1800),
      snap("2026-05-30", 2000), // cierre de mayo
    ]);
    expect(s.granularity).toBe("month");
    expect(s.points.map((p) => [p.date, p.netWorth])).toEqual([
      ["2026-01-28", 1100],
      ["2026-02-15", 1300],
      ["2026-05-30", 2000],
    ]);
    expect(s.change?.amount).toBe(900);
  });

  it("no da % cuando el patrimonio de partida es 0 o negativo", () => {
    expect(buildWealthSeries([snap("2026-12-01", -500), snap("2026-12-02", 500)]).change).toEqual({
      amount: 1000,
      pct: null,
      since: "2026-12-01",
    });
  });
});
