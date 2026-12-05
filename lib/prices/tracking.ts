import { prisma } from "@/lib/db/client";
import { fetchLastClose, hasPriceProvider, PriceProviderError, type Quote } from "@/lib/prices/eodhd";
import {
  applyContribution,
  dueOccurrences,
  resolveContribution,
  type Frequency,
  type Holding,
  type Valuation,
} from "@/lib/finance-engine/contributions";
import { recordWealthSnapshot } from "@/lib/wealth/snapshot";
import { applyBreakdown, basketValue, splitContribution, type BasketComponent, type Breakdown } from "@/lib/finance-engine/basket";
import { interestValue, type InterestFlow } from "@/lib/finance-engine/interest";

/**
 * Seguimiento de inversiones: precios automáticos y aportaciones periódicas.
 *
 * Lo usan el cron diario (todas las personas) y el botón "Actualizar precios"
 * (una persona). Gasta como mucho una consulta de precios por símbolo y por
 * ventana de caché, nunca una por inversión ni por usuario.
 */

/** Tope de símbolos distintos por ejecución: el plan gratuito da 20 consultas/día. */
export const MAX_SYMBOLS_PER_RUN = 18;

const HOUR = 3_600_000;

export interface QuoteResult {
  quote: Quote | null;
  error: string | null;
}

/** Precio de un símbolo: de la caché si es reciente, si no, de EODHD (y se guarda). */
export async function getQuote(symbol: string, maxAgeMs: number, now = new Date()): Promise<QuoteResult> {
  const cached = await prisma.priceQuote.findUnique({ where: { symbol } });
  if (cached && now.getTime() - cached.fetchedAt.getTime() < maxAgeMs) {
    return { quote: { close: Number(cached.close), date: cached.date.toISOString().slice(0, 10) }, error: null };
  }
  try {
    const quote = await fetchLastClose(symbol, now);
    const values = { close: quote.close, date: new Date(`${quote.date}T00:00:00Z`), fetchedAt: now };
    await prisma.priceQuote.upsert({ where: { symbol }, create: { symbol, ...values }, update: values });
    return { quote, error: null };
  } catch (e) {
    const message = e instanceof PriceProviderError ? e.message : "Error inesperado al buscar el precio.";
    // Si falla pero hay un precio guardado (aunque sea viejo), seguimos usándolo
    if (cached) {
      return { quote: { close: Number(cached.close), date: cached.date.toISOString().slice(0, 10) }, error: message };
    }
    return { quote: null, error: message };
  }
}

type InvestmentRow = Awaited<ReturnType<typeof loadInvestments>>[number];

function loadInvestments(where: { portfolio?: { userId: string } }) {
  return prisma.investment.findMany({
    where,
    select: {
      id: true,
      valuation: true,
      quoteSymbol: true,
      quantity: true,
      purchasePrice: true,
      currentPrice: true,
      recurringAmount: true,
      recurringFrequency: true,
      recurringNextDate: true,
      portfolio: { select: { userId: true } },
      components: { select: { id: true, quoteSymbol: true, units: true, price: true } },
    },
  });
}

function toHolding(inv: { valuation: string; quantity: unknown; purchasePrice: unknown; currentPrice: unknown }): Holding {
  return {
    // Interés garantizado se contabiliza como "valor total": aportar suma al aportado
    valuation: (inv.valuation === "VALUE" || inv.valuation === "INTEREST" ? "VALUE" : "UNITS") as Valuation,
    quantity: Number(inv.quantity),
    purchasePrice: Number(inv.purchasePrice),
    currentPrice: Number(inv.currentPrice),
  };
}

export interface TrackingSummary {
  pricesUpdated: number;
  priceErrors: { investmentId: string; symbol: string; error: string }[];
  contributionsAdded: number;
  symbolsSkipped: string[]; // por superar el tope diario
}

/**
 * Aplica precios y aportaciones periódicas vencidas a un conjunto de inversiones.
 * Las consultas de precio se agrupan por símbolo.
 */
async function trackInvestments(investments: InvestmentRow[], maxAgeMs: number, now: Date): Promise<TrackingSummary> {
  const summary: TrackingSummary = { pricesUpdated: 0, priceErrors: [], contributionsAdded: 0, symbolsSkipped: [] };

  // 1) Precios: una consulta por símbolo distinto, con tope. Sin clave configurada
  //    no se intenta (las aportaciones periódicas sí se registran igualmente).
  const wanted = [
    ...investments.filter((i) => i.valuation === "UNITS" && i.quoteSymbol).map((i) => i.quoteSymbol!),
    ...investments
      .filter((i) => i.valuation === "BASKET")
      .flatMap((i) => i.components.filter((c) => c.quoteSymbol).map((c) => c.quoteSymbol!)),
  ];
  const symbols = hasPriceProvider() ? [...new Set(wanted)] : [];
  const allowed = symbols.slice(0, MAX_SYMBOLS_PER_RUN);
  summary.symbolsSkipped = symbols.slice(MAX_SYMBOLS_PER_RUN);
  const quotes = new Map<string, QuoteResult>();
  for (const symbol of allowed) quotes.set(symbol, await getQuote(symbol, maxAgeMs, now));

  // Carteras de fondos: precio de cada fondo y valor total = suma
  for (const inv of investments) {
    if (inv.valuation !== "BASKET") continue;
    const errors: string[] = [];
    let updated = 0;
    for (const c of inv.components) {
      if (!c.quoteSymbol) continue;
      const r = quotes.get(c.quoteSymbol);
      if (!r) continue;
      if (r.quote) {
        await prisma.investmentComponent.update({
          where: { id: c.id },
          data: { price: r.quote.close, priceDate: new Date(`${r.quote.date}T00:00:00Z`), priceError: r.error },
        });
        c.price = r.quote.close as any;
        updated++;
      } else {
        await prisma.investmentComponent.update({ where: { id: c.id }, data: { priceError: r.error } });
      }
      if (r.error) {
        errors.push(`${c.quoteSymbol}: ${r.error}`);
        summary.priceErrors.push({ investmentId: inv.id, symbol: c.quoteSymbol, error: r.error });
      }
    }
    if (updated > 0 || errors.length > 0) {
      const value = basketValue(inv.components.map(toBasketComponent));
      await prisma.investment.update({
        where: { id: inv.id },
        data: {
          currentPrice: value,
          ...(updated > 0 ? { priceUpdatedAt: now } : {}),
          priceError: errors.length ? `No se pudo actualizar ${errors.length} de ${inv.components.length} fondos (${errors[0]})` : null,
        },
      });
      inv.currentPrice = value as any;
      if (updated > 0) summary.pricesUpdated++;
    }
  }

  for (const inv of investments) {
    if (inv.valuation !== "UNITS" || !inv.quoteSymbol) continue;
    const r = quotes.get(inv.quoteSymbol);
    if (!r) continue;
    if (r.quote) {
      await prisma.investment.update({
        where: { id: inv.id },
        data: { currentPrice: r.quote.close, priceUpdatedAt: now, priceError: r.error },
      });
      inv.currentPrice = r.quote.close as any;
      summary.pricesUpdated++;
    } else {
      await prisma.investment.update({ where: { id: inv.id }, data: { priceError: r.error } });
    }
    if (r.error) summary.priceErrors.push({ investmentId: inv.id, symbol: inv.quoteSymbol, error: r.error });
  }

  // 2) Aportaciones periódicas vencidas (con el precio ya actualizado)
  for (const inv of investments) {
    const amount = inv.recurringAmount != null ? Number(inv.recurringAmount) : 0;
    const frequency = inv.recurringFrequency as Frequency | null;
    if (!(amount > 0) || !frequency || !inv.recurringNextDate) continue;

    const { due, next } = dueOccurrences(inv.recurringNextDate, frequency, now);
    if (due.length === 0) continue;

    if (inv.valuation === "BASKET") {
      const added = await addBasketContributions(inv, due.map((date) => ({ date, amount })), next, true);
      if (added === null) continue;
      summary.contributionsAdded += added;
      continue;
    }

    let holding = toHolding(inv);
    const created: { amount: number; units: number | null; price: number | null; date: Date }[] = [];
    try {
      for (const date of due) {
        const c = resolveContribution(holding, { amount });
        holding = applyContribution(holding, c);
        created.push({ ...c, date });
      }
    } catch (e) {
      // Sin precio para calcular participaciones: la dejamos pendiente y lo avisamos
      await prisma.investment.update({
        where: { id: inv.id },
        data: { priceError: e instanceof Error ? e.message : "No se pudo registrar la aportación periódica." },
      });
      continue;
    }

    await prisma.$transaction([
      ...created.map((c) =>
        prisma.transaction.create({
          data: {
            investmentId: inv.id,
            type: holding.valuation === "VALUE" ? "CONTRIBUTION" : "BUY",
            amount: c.amount,
            quantity: c.units,
            price: c.price,
            date: c.date,
            automatic: true,
          },
        }),
      ),
      prisma.investment.update({
        where: { id: inv.id },
        data: {
          quantity: holding.quantity,
          purchasePrice: holding.purchasePrice,
          currentPrice: holding.currentPrice,
          recurringNextDate: next,
        },
      }),
    ]);
    summary.contributionsAdded += created.length;
  }

  // 3) Interés garantizado: el valor crece cada día aunque no haya movimientos
  for (const inv of investments) {
    if (inv.valuation === "INTEREST") await recomputeInterest(inv.id, now);
  }

  return summary;
}

// ────────────────────────────────
// Interés garantizado
// ────────────────────────────────

/** Flujos de una inversión: aportaciones (+) y rescates (−). */
export async function interestFlows(investmentId: string): Promise<InterestFlow[]> {
  const txs = await prisma.transaction.findMany({
    where: { investmentId, type: { in: ["CONTRIBUTION", "SELL"] } },
    select: { type: true, amount: true, date: true },
  });
  return txs.map((t) => ({ date: t.date, amount: t.type === "SELL" ? -Number(t.amount) : Number(t.amount) }));
}

/** Recalcula el valor de hoy de una inversión de interés garantizado. */
export async function recomputeInterest(investmentId: string, now = new Date()): Promise<number | null> {
  const inv = await prisma.investment.findUnique({
    where: { id: investmentId },
    select: { valuation: true, interestRate: true, anchorValue: true, anchorDate: true },
  });
  if (!inv || inv.valuation !== "INTEREST" || inv.anchorValue == null || !inv.anchorDate) return null;
  const value = interestValue(
    { anchorValue: Number(inv.anchorValue), anchorDate: inv.anchorDate, ratePct: Number(inv.interestRate ?? 0) },
    await interestFlows(investmentId),
    now,
  );
  await prisma.investment.update({ where: { id: investmentId }, data: { currentPrice: value, quantity: 1, priceUpdatedAt: now } });
  return value;
}

/** Botón "Actualizar precios": solo las inversiones de una persona. */
export async function refreshUserInvestments(userId: string, now = new Date()): Promise<TrackingSummary> {
  const investments = await loadInvestments({ portfolio: { userId } });
  // Caché de 6 h: pulsar el botón varias veces no gasta consultas de más
  const summary = await trackInvestments(investments, 6 * HOUR, now);
  await recordWealthSnapshot(userId);
  return summary;
}

/** Cron diario: todas las personas. Además guarda la foto diaria de patrimonio de cada una. */
export async function runDailyTracking(now = new Date()) {
  const investments = await loadInvestments({});
  // Caché de 20 h: si el cron se repite el mismo día, no vuelve a consultar
  const summary = await trackInvestments(investments, 20 * HOUR, now);

  const users = await prisma.user.findMany({
    where: {
      OR: [{ assets: { some: {} } }, { liabilities: { some: {} } }, { portfolio: { investments: { some: {} } } }],
    },
    select: { id: true },
  });
  for (const u of users) await recordWealthSnapshot(u.id);

  return { ...summary, snapshots: users.length };
}

// ────────────────────────────────
// Carteras de fondos
// ────────────────────────────────

const toBasketComponent = (c: { id: string; units: unknown; price: unknown }): BasketComponent => ({
  id: c.id,
  units: Number(c.units),
  price: c.price != null ? Number(c.price) : null,
});

/**
 * Registra aportaciones en una cartera de fondos: reparte cada una entre los
 * fondos según su peso, guarda el desglose (para poder deshacerla) y actualiza
 * total aportado y valor. Devuelve cuántas se registraron, o null si no se pudo.
 */
export async function addBasketContributions(
  inv: { id: string; purchasePrice: unknown; components: { id: string; units: unknown; price: unknown }[] },
  items: { date: Date; amount: number }[],
  nextDate: Date | null,
  automatic: boolean,
): Promise<number | null> {
  let components = inv.components.map(toBasketComponent);
  const rows: { date: Date; amount: number; breakdown: Breakdown }[] = [];
  try {
    for (const item of items) {
      const breakdown = splitContribution(components, item.amount);
      components = applyBreakdown(components, breakdown, 1);
      rows.push({ ...item, breakdown });
    }
  } catch (e) {
    await prisma.investment.update({
      where: { id: inv.id },
      data: { priceError: e instanceof Error ? e.message : "No se pudo registrar la aportación." },
    });
    return null;
  }
  const total = rows.reduce((s, r) => s + r.amount, 0);
  await prisma.$transaction([
    ...rows.map((r) =>
      prisma.transaction.create({
        data: {
          investmentId: inv.id,
          type: "CONTRIBUTION",
          amount: r.amount,
          date: r.date,
          automatic,
          breakdown: r.breakdown,
        },
      }),
    ),
    ...components.map((c) => prisma.investmentComponent.update({ where: { id: c.id }, data: { units: c.units } })),
    prisma.investment.update({
      where: { id: inv.id },
      data: {
        purchasePrice: Math.round((Number(inv.purchasePrice) + total) * 100) / 100,
        currentPrice: basketValue(components),
        ...(nextDate ? { recurringNextDate: nextDate } : {}),
      },
    }),
  ]);
  return rows.length;
}

/**
 * Recalcula el valor de una cartera tras editar sus fondos. Los fondos con
 * símbolo cuyo precio aún no se ha obtenido automáticamente (priceDate vacío,
 * p. ej. recién añadidos con el valor liquidativo del extracto) se buscan ya,
 * para comprobar el símbolo (1 consulta por fondo, con caché). Si falla, se
 * mantiene el precio de partida y queda el aviso.
 */
export async function recomputeBasket(investmentId: string, now = new Date()) {
  const components = await prisma.investmentComponent.findMany({ where: { investmentId } });
  let fetched = 0;
  if (hasPriceProvider()) {
    for (const c of components) {
      if (!c.quoteSymbol || c.priceDate != null) continue;
      const r = await getQuote(c.quoteSymbol, 6 * HOUR, now);
      const data = r.quote
        ? { price: r.quote.close, priceDate: new Date(`${r.quote.date}T00:00:00Z`), priceError: r.error }
        : { priceError: r.error };
      const updated = await prisma.investmentComponent.update({ where: { id: c.id }, data });
      c.price = updated.price;
      c.priceError = updated.priceError;
      if (r.quote) fetched++;
    }
  }
  const errors = components.filter((c) => c.priceError).length;
  const value = basketValue(components.map(toBasketComponent));
  await prisma.investment.update({
    where: { id: investmentId },
    data: {
      currentPrice: value,
      ...(fetched > 0 ? { priceUpdatedAt: now } : {}),
      priceError: errors ? `Hay ${errors} fondo(s) sin precio actualizado.` : null,
    },
  });
  return value;
}
