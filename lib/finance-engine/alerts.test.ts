import { describe, it, expect } from "vitest";
import {
  generateInvestmentTrackingAlerts,
  generateMonthlyAvailableAlert,
  generateGoalProgressAlerts,
  generateEmergencyFundAlert,
  generatePortfolioChangeAlert,
  generateMissedContributionAlerts,
} from "./alerts";

describe("generateMonthlyAvailableAlert", () => {
  it("genera alerta cuando hay disponible para invertir", () => {
    const alert = generateMonthlyAvailableAlert(350);
    expect(alert?.message).toContain("350");
  });

  it("no genera alerta si no hay disponible", () => {
    expect(generateMonthlyAvailableAlert(0)).toBeNull();
  });
});

describe("generateGoalProgressAlerts", () => {
  it("genera alerta al alcanzar el 50%", () => {
    const alerts = generateGoalProgressAlerts([{ name: "Fondo emergencia", progressPct: 52 }]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].message).toContain("50%");
  });

  it("genera alerta especial al alcanzar el 100%", () => {
    const alerts = generateGoalProgressAlerts([{ name: "Coche", progressPct: 100 }]);
    expect(alerts[0].message).toContain("alcanzado");
  });

  it("no genera alerta por debajo del 50%", () => {
    const alerts = generateGoalProgressAlerts([{ name: "Viaje", progressPct: 30 }]);
    expect(alerts).toHaveLength(0);
  });
});

describe("generateEmergencyFundAlert", () => {
  it("alerta si el fondo está por debajo del objetivo", () => {
    const alert = generateEmergencyFundAlert(4000, 6000);
    expect(alert?.message).toContain("67%");
  });

  it("no alerta si el fondo ya cumplió o superó el objetivo", () => {
    expect(generateEmergencyFundAlert(6000, 6000)).toBeNull();
    expect(generateEmergencyFundAlert(7000, 6000)).toBeNull();
  });
});

describe("generatePortfolioChangeAlert", () => {
  it("alerta ante cambios significativos (>10% por defecto)", () => {
    const alert = generatePortfolioChangeAlert(15);
    expect(alert?.message).toContain("subido");
  });

  it("alerta también en caídas fuertes", () => {
    const alert = generatePortfolioChangeAlert(-20);
    expect(alert?.message).toContain("bajado");
  });

  it("no alerta ante cambios pequeños", () => {
    expect(generatePortfolioChangeAlert(3)).toBeNull();
  });
});

describe("generateMissedContributionAlerts", () => {
  it("alerta solo para objetivos con aportación insuficiente", () => {
    const alerts = generateMissedContributionAlerts([
      { name: "Coche", monthlyContribution: 100, onTrack: false },
      { name: "Jubilación", monthlyContribution: 200, onTrack: true },
    ]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].message).toContain("Coche");
  });
});


describe("alertas de seguimiento de inversiones", () => {
  const today = new Date("2026-12-05T12:00:00Z");
  const base = { quoteSymbol: null, priceError: null };

  it("recuerda actualizar un valor manual de hace más de 35 días", () => {
    const a = generateInvestmentTrackingAlerts(
      [{ ...base, name: "PIAS AXA", valuation: "VALUE", priceUpdatedAt: new Date("2026-10-20T00:00:00Z") }],
      today,
    );
    expect(a).toEqual([{ type: "PORTFOLIO_CHANGE", message: 'Actualiza el valor de "PIAS AXA": la última vez fue el 20 de octubre.' }]);
  });

  it("no avisa si se actualizó hace poco", () => {
    expect(
      generateInvestmentTrackingAlerts([{ ...base, name: "PIAS", valuation: "VALUE", priceUpdatedAt: new Date("2026-11-20T00:00:00Z") }], today),
    ).toEqual([]);
  });

  it("avisa de errores en el precio automático, no del valor viejo", () => {
    const a = generateInvestmentTrackingAlerts(
      [{ name: "S&P 500", valuation: "UNITS", quoteSymbol: "SXR8.XETRA", priceUpdatedAt: new Date("2026-09-01T00:00:00Z"), priceError: "Símbolo no encontrado en el servicio de precios." }],
      today,
    );
    expect(a).toHaveLength(1);
    expect(a[0].message).toContain("SXR8.XETRA");
  });
});

describe("alertas de carteras de fondos", () => {
  const today = new Date("2026-12-05T12:00:00Z");
  it("una cartera de fondos no pide actualizar su valor a mano", () => {
    expect(
      generateInvestmentTrackingAlerts(
        [{ name: "PIAS", valuation: "BASKET", quoteSymbol: null, priceUpdatedAt: new Date("2026-09-01T00:00:00Z"), priceError: null }],
        today,
      ),
    ).toEqual([]);
  });
  it("sí avisa si algún fondo no se pudo actualizar", () => {
    const a = generateInvestmentTrackingAlerts(
      [{ name: "PIAS", valuation: "BASKET", quoteSymbol: null, priceUpdatedAt: null, priceError: "Hay 1 fondo(s) sin precio actualizado." }],
      today,
    );
    expect(a[0].message).toBe('No se pudo actualizar "PIAS": Hay 1 fondo(s) sin precio actualizado.');
  });
});
