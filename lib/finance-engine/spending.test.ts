import { describe, expect, it } from "vitest";
import {
  categorize,
  findRule,
  monthlySpending,
  normalizeMerchant,
  parseAmount,
  parsePaymentText,
  prettyMerchant,
} from "./spending";

describe("parseAmount", () => {
  it.each([
    ["12,50", 12.5],
    ["12.50", 12.5],
    ["1.234,56", 1234.56],
    ["1,234.56", 1234.56],
    ["1.234", 1234],
    ["1 234,5", 1234.5],
    ["7", 7],
    ["0", null],
  ])("%s → %s", (raw, expected) => expect(parseAmount(raw)).toBe(expected));
});

describe("parsePaymentText: notificaciones de pago", () => {
  it.each([
    // Formato real de BBVA (título + texto de la notificación)
    ["Pago aceptado 👍💳 Pago aceptado de 3,70 EUR en BAR FRANC con tu tarjeta terminada en 0185.", 3.7, "BAR FRANC"],
    ["Pago aceptado de 1,62 EUR en bahjasuq con tu tarjeta terminada en 0185.", 1.62, "bahjasuq"],
    // Formato real de WiZink
    ["WiZink Info. Has hecho una compra de 80,00 EUR el 07-05 en AUTOESCUELA PLACENTINA con tu tarjeta terminada en 6744. Si no has hecho esta compra llama al 917874747.", 80, "AUTOESCUELA PLACENTINA"],
    ["Has pagado 12,50 € en MERCADONA con tu tarjeta ****1234", 12.5, "MERCADONA"],
    ["Compra de 23,90 EUR en AMAZON EU SARL. Saldo disponible 1.200,00 EUR", 23.9, "AMAZON EU SARL"],
    ["Pago con tarjeta en REPSOL E.S. MADRID por 45,00€", 45, "REPSOL E.S. MADRID"],
    ["Compra autorizada en LIDL VALENCIA por importe de 8,35 EUR con tu tarjeta WiZink", 8.35, "LIDL VALENCIA"],
    ["Pago de 3,20€ en Café Central el día 05/12", 3.2, "Café Central"],
    ["€9.99 en Netflix.com", 9.99, "Netflix.com"],
    ["Comercio: BAR PEPE · Importe: 15,00 €", 15, "BAR PEPE"],
    ["MERCADONA: 32,10 €", 32.1, "MERCADONA"],
    ["Has realizado una compra de 1.250,00 € en MEDIA MARKT", 1250, "MEDIA MARKT"],
  ])("%s", (text, amount, merchant) => {
    expect(parsePaymentText(text)).toEqual({ ok: true, amount, merchant });
  });

  it("sin comercio reconocible, devuelve el importe igualmente", () => {
    expect(parsePaymentText("Compra con tarjeta por 10,00 €")).toEqual({ ok: true, amount: 10, merchant: null });
  });

  it("ignora 'en tu cuenta' y busca el siguiente 'en'", () => {
    const r = parsePaymentText("Cargo de 5,00 € en tu cuenta. Compra en ZARA");
    expect(r).toEqual({ ok: true, amount: 5, merchant: "ZARA" });
  });

  it.each([
    ["Devolución de 12,50 € en AMAZON", /devolución/],
    ["Abono de transferencia 💶 Cuenta 5212 Importe 2,70 € Concepto -", /devolución|ingreso/],
    ["Has recibido un Bizum de 20,00 €", /ingreso/],
    ["Tu código para la compra de 12,50 € es 123456", /código/],
    ["El día 30/04/2026 se enviará a tu banco el recibo de tu tarjeta de crédito por un importe de 40,00€.", /tarjeta/],
    ["Info: Ya esta disponible el último extracto de tu tarjeta. Puedes consultarlo ahora mismo", /importe/],
    ["Bizum enviado de 20,00 € a Juan", /tarjeta/],
    ["Cargo del recibo de 45,00 € de IBERDROLA", /tarjeta/],
    ["Retirada en cajero de 50,00 €", /efectivo/],
    ["Compra rechazada de 30,00 € en ZARA", /no se completó/],
    ["Tu tarjeta está lista para usar", /importe/],
    ["", /vacía/],
  ])("no es un pago: %s", (text, reason) => {
    const r = parsePaymentText(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(reason);
  });
});

describe("comercios", () => {
  it("normaliza nombre: sin tildes, números ni forma jurídica", () => {
    expect(normalizeMerchant("MERCADONA, S.A. 2034 VALENCIA")).toBe("mercadona valencia");
    expect(normalizeMerchant("Café Ñandú SL")).toBe("cafe nandu");
    expect(normalizeMerchant("AMAZON.ES")).toBe("amazon");
  });

  const rules = [
    { merchant: "mercadona", category: "alimentacion" },
    { merchant: "bar pepe", category: "ocio" },
    { merchant: "zara home", category: "vivienda" },
  ];

  it("reconoce la misma tienda en otra ciudad o con número de tienda", () => {
    expect(findRule(rules, "MERCADONA 1234 MADRID")?.category).toBe("alimentacion");
    expect(findRule(rules, "Mercadona")?.category).toBe("alimentacion");
  });

  it("no confunde dos bares distintos por la palabra 'bar'", () => {
    expect(findRule(rules, "BAR LUIS")).toBeNull();
    expect(findRule(rules, "BAR PEPE CENTRO")?.category).toBe("ocio");
  });

  it("primera palabra distintiva: ZARA HOME ONLINE → regla de ZARA HOME", () => {
    expect(findRule(rules, "ZARA HOME ONLINE")?.category).toBe("vivienda");
  });

  it("lo aprendido gana a la lista de conocidos", () => {
    expect(categorize([], "LIDL SEVILLA")).toEqual({ category: "alimentacion", learned: false });
    expect(categorize([{ merchant: "lidl", category: "hogar" }], "LIDL SEVILLA")).toEqual({ category: "hogar", learned: true });
    expect(categorize([], "TIENDA DESCONOCIDA")).toBeNull();
    expect(categorize([], null)).toBeNull();
  });

  it("conocidos: gasolina, suscripciones, viajes", () => {
    expect(categorize([], "REPSOL E.S. MADRID")?.category).toBe("transporte");
    expect(categorize([], "NETFLIX.COM")?.category).toBe("suscripciones");
    expect(categorize([], "RYANAIR DAC")?.category).toBe("viajes");
  });

  it("nombre para mostrar", () => {
    expect(prettyMerchant("MERCADONA VALENCIA")).toBe("Mercadona Valencia");
    expect(prettyMerchant("Café Central")).toBe("Café Central");
  });
});

describe("monthlySpending", () => {
  const items = [
    { amount: "400", category: "alimentacion", recurrence: "MONTHLY", startDate: "2026-01-01T00:00:00Z" },
    { amount: "120", category: "ocio", recurrence: "ANNUAL", startDate: "2026-01-01T00:00:00Z" },
    { amount: "32.10", category: "alimentacion", recurrence: "ONE_TIME", startDate: "2026-12-03T10:00:00Z" },
    { amount: "15", category: "ocio", recurrence: "ONE_TIME", startDate: "2026-12-04T22:00:00Z" },
    { amount: "8.35", category: "alimentacion", recurrence: "ONE_TIME", startDate: "2026-12-05T10:00:00Z" },
    { amount: "9.99", category: "otros", recurrence: "ONE_TIME", startDate: "2026-12-05T11:00:00Z", pending: true },
    { amount: "50", category: "alimentacion", recurrence: "ONE_TIME", startDate: "2026-11-30T10:00:00Z" },
  ];

  it("suma lo gastado en el mes y lo compara con lo previsto", () => {
    const s = monthlySpending(items, "2026-12");
    expect(s.spent).toBe(65.44);
    expect(s.pendingCount).toBe(1);
    expect(s.pendingAmount).toBe(9.99);
    expect(s.categories).toEqual([
      { category: "alimentacion", spent: 40.45, planned: 400, count: 2 },
      { category: "ocio", spent: 15, planned: 10, count: 1 },
    ]);
  });

  it("otro mes no mezcla gastos", () => {
    const s = monthlySpending(items, "2026-11");
    expect(s.spent).toBe(50);
    expect(s.categories).toHaveLength(1);
  });
});
