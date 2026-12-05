import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getSessionUserId } from "@/lib/session";
import { recordWealthSnapshot } from "@/lib/wealth/snapshot";
import { hasPriceProvider, isValidSymbol, PriceProviderError, searchSymbols } from "@/lib/prices/eodhd";
import {
  addBasketContributions,
  getQuote,
  recomputeBasket,
  refreshUserInvestments,
  runDailyTracking,
} from "@/lib/prices/tracking";
import { applyBreakdown, basketValue, type Breakdown } from "@/lib/finance-engine/basket";
import { planImport } from "@/lib/finance-engine/import";
import {
  applyContribution,
  resolveContribution,
  revertContribution,
  type Holding,
} from "@/lib/finance-engine/contributions";

// Un solo archivo = una sola función serverless (límite de Vercel Hobby):
//
//   GET    /api/investments                         lista
//   POST   /api/investments                         crear
//   GET    /api/investments/{id}                    una inversión
//   PATCH  /api/investments/{id}                    editar
//   DELETE /api/investments/{id}                    borrar (y sus aportaciones)
//   GET    /api/investments/{id}/contributions      historial de aportaciones
//   POST   /api/investments/{id}/contributions      nueva aportación
//   DELETE /api/investments/{id}/contributions/{t}  borrar una aportación (se deshace)
//   POST   /api/investments/{id}/components         añadir fondo a una cartera
//   PATCH  /api/investments/{id}/components/{c}     editar fondo (nombre, símbolo, participaciones)
//   DELETE /api/investments/{id}/components/{c}     quitar fondo
//   POST   /api/investments/{id}/import             importar compras del broker (CSV de Trade Republic)
//   GET    /api/investments/search?q=…              buscar símbolo (nombre, ticker o ISIN)
//   POST   /api/investments/refresh                 actualizar precios + aportaciones periódicas
//   GET    /api/investments/cron                    tarea diaria de Vercel (protegida con CRON_SECRET)

type Params = { params: { id?: string[] } };

const json = NextResponse.json;
const err = (error: unknown, status: number) => json({ error }, { status });
const HOUR = 3_600_000;

// Icono propio opcional: "" o null → icono por defecto de la categoría
const optionalIcon = z
  .string()
  .trim()
  .max(16, "Icono no válido.")
  .nullable()
  .optional()
  .transform((v) => (v ? v : null));

const optionalSymbol = z
  .string()
  .trim()
  .toUpperCase()
  .nullable()
  .optional()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || v === undefined || isValidSymbol(v), "Símbolo no válido. Formato: CÓDIGO.BOLSA, p. ej. VWCE.XETRA");

const BaseSchema = z.object({
  name: z.string().trim().min(1, "Ponle un nombre a esta inversión."),
  icon: optionalIcon,
  ticker: z.string().optional().nullable(),
  isin: z.string().optional().nullable(),
  category: z.enum(["ETF", "STOCK", "FUND", "BOND", "DEPOSIT", "CRYPTO", "OTHER"]),
  valuation: z.enum(["UNITS", "VALUE", "BASKET"]).default("UNITS"),
  quoteSymbol: optionalSymbol,
  quantity: z.number().positive("La cantidad debe ser mayor que 0."),
  purchasePrice: z.number().nonnegative("El precio de compra no puede ser negativo."),
  currentPrice: z.number().nonnegative("El precio actual no puede ser negativo."),
  purchaseDate: z.string().datetime(),
  recurringAmount: z.number().positive("La aportación periódica debe ser mayor que 0.").nullable().optional(),
  recurringFrequency: z.enum(["WEEKLY", "MONTHLY"]).nullable().optional(),
  recurringNextDate: z.string().datetime().nullable().optional(),
});

const ComponentSchema = z.object({
  name: z.string().trim().min(1, "Ponle nombre al fondo.").max(120),
  quoteSymbol: optionalSymbol,
  units: z.number().nonnegative("Las participaciones no pueden ser negativas."),
  // Precio de partida opcional (p. ej. el valor liquidativo del extracto), por si aún no hay precio automático
  price: z.number().positive().nullable().optional(),
});

const ImportSchema = z.object({
  isin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}[A-Z0-9]{9}\d$/, "ISIN no válido.")
    .optional(),
  trades: z
    .array(
      z.object({
        externalId: z.string().trim().min(1).max(100),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        amount: z.number().positive(),
        units: z.number().positive(),
        price: z.number().positive(),
      }),
    )
    .min(1, "No hay compras que importar.")
    .max(1000),
});

const ContributionSchema = z.object({
  amount: z.number().positive("El importe debe ser mayor que 0."),
  units: z.number().positive("Las participaciones deben ser mayores que 0.").nullable().optional(),
  price: z.number().positive("El precio debe ser mayor que 0.").nullable().optional(),
  date: z.string().datetime().optional(),
});

type InvestmentData = z.infer<typeof BaseSchema>;

/** Reglas que dependen de varios campos (se aplican al estado final, también al editar).
 * (Una inversión por valor total nunca guarda símbolo: toDb() lo pone a null.) */
function checkConsistency(d: Partial<InvestmentData>): string | null {
  const hasAmount = d.recurringAmount != null;
  const hasFreq = d.recurringFrequency != null;
  const hasDate = d.recurringNextDate != null;
  if ((hasAmount || hasFreq || hasDate) && !(hasAmount && hasFreq && hasDate)) {
    return "Para la aportación periódica indica importe, frecuencia y próxima fecha (o deja los tres vacíos).";
  }
  return null;
}

/** Convierte el body validado en datos para Prisma. */
function toDb(d: Partial<InvestmentData>) {
  const { purchaseDate, recurringNextDate, ...rest } = d;
  return {
    ...rest,
    ...(d.valuation === "VALUE" || d.valuation === "BASKET" ? { quantity: 1, quoteSymbol: null } : {}),
    ...(purchaseDate !== undefined ? { purchaseDate: new Date(purchaseDate) } : {}),
    ...(recurringNextDate !== undefined
      ? { recurringNextDate: recurringNextDate ? new Date(recurringNextDate) : null }
      : {}),
  };
}

async function getOrCreatePortfolio(userId: string) {
  return (
    (await prisma.portfolio.findUnique({ where: { userId } })) ??
    (await prisma.portfolio.create({ data: { userId } }))
  );
}

async function findOwned(userId: string, id: string) {
  return prisma.investment.findFirst({
    where: { id, portfolio: { userId } },
    include: { components: { orderBy: { createdAt: "asc" } } },
  });
}

/** Inversión completa (con sus fondos si es una cartera), tal como la usa la interfaz. */
function full(id: string) {
  return prisma.investment.findUnique({ where: { id }, include: { components: { orderBy: { createdAt: "asc" } } } });
}

async function readBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/** Si la inversión tiene símbolo, intenta poner ya su precio (sin bloquear si falla). */
async function syncPriceNow(investmentId: string, symbol: string | null | undefined) {
  if (!symbol || !hasPriceProvider()) return;
  const r = await getQuote(symbol, 6 * HOUR);
  await prisma.investment.update({
    where: { id: investmentId },
    data: r.quote
      ? { currentPrice: r.quote.close, priceUpdatedAt: new Date(), priceError: r.error }
      : { priceError: r.error },
  });
}

const holdingOf = (inv: { valuation: string; quantity: unknown; purchasePrice: unknown; currentPrice: unknown }): Holding => ({
  valuation: inv.valuation === "VALUE" ? "VALUE" : "UNITS",
  quantity: Number(inv.quantity),
  purchasePrice: Number(inv.purchasePrice),
  currentPrice: Number(inv.currentPrice),
});

// ────────────────────────────────
// GET
// ────────────────────────────────

export async function GET(req: Request, { params }: Params) {
  const [first, sub] = params.id ?? [];

  // Tarea diaria de Vercel: sin sesión, protegida con CRON_SECRET
  if (first === "cron") {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return err("No autorizado.", 401);
    const result = await runDailyTracking();
    return json({ ok: true, ...result });
  }

  const userId = await getSessionUserId();
  if (!userId) return err("No autenticado.", 401);

  if (first === "search") {
    if (!hasPriceProvider()) return err("Falta configurar la clave de precios (EODHD_API_KEY) en Vercel.", 503);
    const q = new URL(req.url).searchParams.get("q") ?? "";
    try {
      return json(await searchSymbols(q));
    } catch (e) {
      return err(e instanceof PriceProviderError ? e.message : "No se pudo buscar.", 502);
    }
  }

  if (first) {
    const inv = await findOwned(userId, first);
    if (!inv) return err("Inversión no encontrada.", 404);
    if (sub === "contributions") {
      const list = await prisma.transaction.findMany({
        where: { investmentId: inv.id, type: { in: ["BUY", "CONTRIBUTION"] } },
        orderBy: { date: "desc" },
      });
      return json(list);
    }
    return json(inv);
  }

  const portfolio = await getOrCreatePortfolio(userId);
  return json(
    await prisma.investment.findMany({
      where: { portfolioId: portfolio.id },
      orderBy: { createdAt: "desc" },
      include: { components: { orderBy: { createdAt: "asc" } } },
    }),
  );
}

// ────────────────────────────────
// POST
// ────────────────────────────────

export async function POST(req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) return err("No autenticado.", 401);
  const [first, sub] = params.id ?? [];

  if (first === "refresh") {
    // Sin clave de precios solo registra las aportaciones periódicas vencidas
    return json(await refreshUserInvestments(userId));
  }

  // Nueva aportación
  if (first && sub === "contributions") {
    const inv = await findOwned(userId, first);
    if (!inv) return err("Inversión no encontrada.", 404);
    const parsed = ContributionSchema.safeParse(await readBody(req));
    if (!parsed.success) return err(parsed.error.flatten(), 400);

    if (inv.valuation === "BASKET") {
      if (inv.components.length === 0) return err("Añade primero los fondos de la cartera.", 400);
      const date = parsed.data.date ? new Date(parsed.data.date) : new Date();
      const added = await addBasketContributions(inv, [{ date, amount: parsed.data.amount }], null, false);
      if (added === null) {
        const fresh = await full(inv.id);
        return err(fresh?.priceError ?? "No se pudo registrar la aportación.", 400);
      }
      await recordWealthSnapshot(userId);
      const contribution = await prisma.transaction.findFirst({ where: { investmentId: inv.id }, orderBy: { createdAt: "desc" } });
      return json({ contribution, investment: await full(inv.id) }, { status: 201 });
    }

    const holding = holdingOf(inv);
    let c, next;
    try {
      c = resolveContribution(holding, parsed.data);
      next = applyContribution(holding, c);
    } catch (e) {
      return err(e instanceof Error ? e.message : "Aportación no válida.", 400);
    }

    const [created] = await prisma.$transaction([
      prisma.transaction.create({
        data: {
          investmentId: inv.id,
          type: holding.valuation === "VALUE" ? "CONTRIBUTION" : "BUY",
          amount: c.amount,
          quantity: c.units,
          price: c.price,
          date: parsed.data.date ? new Date(parsed.data.date) : new Date(),
        },
      }),
      prisma.investment.update({
        where: { id: inv.id },
        data: { quantity: next.quantity, purchasePrice: next.purchasePrice, currentPrice: next.currentPrice },
      }),
    ]);
    await recordWealthSnapshot(userId);
    return json({ contribution: created, investment: await full(inv.id) }, { status: 201 });
  }

  // Importar compras del broker (el CSV se lee en el navegador; aquí solo llegan las compras)
  if (first && sub === "import") {
    const inv = await findOwned(userId, first);
    if (!inv) return err("Inversión no encontrada.", 404);
    const parsed = ImportSchema.safeParse(await readBody(req));
    if (!parsed.success) return err(parsed.error.flatten(), 400);

    const [imported, autos] = await Promise.all([
      prisma.transaction.findMany({ where: { investmentId: inv.id, externalId: { not: null } }, select: { externalId: true } }),
      prisma.transaction.findMany({ where: { investmentId: inv.id, automatic: true } }),
    ]);
    let plan;
    try {
      plan = planImport(
        holdingOf(inv),
        parsed.data.trades,
        autos.map((a) => ({
          id: a.id,
          date: a.date.toISOString().slice(0, 10),
          amount: Number(a.amount),
          units: a.quantity != null ? Number(a.quantity) : null,
          price: a.price != null ? Number(a.price) : null,
        })),
        new Set(imported.map((i) => i.externalId!)),
      );
    } catch (e) {
      return err(e instanceof Error ? e.message : "No se pudo importar.", 400);
    }

    if (plan.create.length > 0) {
      await prisma.$transaction([
        prisma.transaction.deleteMany({ where: { id: { in: plan.replaceAutoIds }, investmentId: inv.id } }),
        ...plan.create.map((t) =>
          prisma.transaction.create({
            data: {
              investmentId: inv.id,
              type: "BUY",
              amount: t.amount,
              quantity: t.units,
              price: t.price,
              date: new Date(`${t.date}T12:00:00Z`),
              externalId: t.externalId,
            },
          }),
        ),
        prisma.investment.update({
          where: { id: inv.id },
          data: {
            quantity: plan.final.quantity,
            purchasePrice: plan.final.purchasePrice,
            ...(parsed.data.isin && !inv.isin ? { isin: parsed.data.isin } : {}),
          },
        }),
      ]);
      await recordWealthSnapshot(userId);
    }
    return json({
      imported: plan.create.length,
      duplicates: plan.duplicates,
      replacedAutomatic: plan.replaceAutoIds.length,
      investment: await full(inv.id),
    });
  }

  // Añadir un fondo a una cartera
  if (first && sub === "components") {
    const inv = await findOwned(userId, first);
    if (!inv) return err("Inversión no encontrada.", 404);
    if (inv.valuation !== "BASKET") return err("Solo las carteras de fondos tienen composición.", 400);
    const parsed = ComponentSchema.safeParse(await readBody(req));
    if (!parsed.success) return err(parsed.error.flatten(), 400);
    const { price, ...rest } = parsed.data;
    await prisma.investmentComponent.create({
      data: { ...rest, investmentId: inv.id, ...(price ? { price } : {}) },
    });
    await recomputeBasket(inv.id);
    await recordWealthSnapshot(userId);
    return json(await full(inv.id), { status: 201 });
  }

  if (first) return err("Método no permitido en este recurso.", 405);

  // Nueva inversión
  const parsed = BaseSchema.safeParse(await readBody(req));
  if (!parsed.success) return err(parsed.error.flatten(), 400);
  const problem = checkConsistency(parsed.data);
  if (problem) return err(problem, 400);

  const portfolio = await getOrCreatePortfolio(userId);
  const created = await prisma.investment.create({
    data: {
      ...(toDb(parsed.data) as any),
      portfolioId: portfolio.id,
      priceUpdatedAt: new Date(), // el valor/precio que se acaba de introducir es de hoy
    },
  });
  await syncPriceNow(created.id, created.quoteSymbol);
  await recordWealthSnapshot(userId);
  return json(await full(created.id), { status: 201 });
}

// ────────────────────────────────
// PATCH
// ────────────────────────────────

export async function PATCH(req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) return err("No autenticado.", 401);
  const [id, sub, componentId] = params.id ?? [];
  if (!id) return err("Falta el id de la inversión.", 400);

  const existing = await findOwned(userId, id);
  if (!existing) return err("Inversión no encontrada.", 404);

  // Editar un fondo de la cartera (p. ej. ajustar participaciones con el extracto)
  if (sub === "components") {
    const comp = existing.components.find((c) => c.id === componentId);
    if (!comp) return err("Fondo no encontrado.", 404);
    const parsed = ComponentSchema.partial().safeParse(await readBody(req));
    if (!parsed.success) return err(parsed.error.flatten(), 400);
    const { price, quoteSymbol, ...rest } = Object.fromEntries(
      Object.entries(parsed.data).filter(([, v]) => v !== undefined),
    ) as z.infer<typeof ComponentSchema>;
    const symbolChanged = quoteSymbol !== undefined && quoteSymbol !== comp.quoteSymbol;
    await prisma.investmentComponent.update({
      where: { id: comp.id },
      data: {
        ...rest,
        ...(quoteSymbol !== undefined ? { quoteSymbol } : {}),
        // Símbolo nuevo: se olvida el precio anterior para buscar el del nuevo fondo
        ...(symbolChanged ? { price: price ?? null, priceDate: null, priceError: null } : price ? { price } : {}),
      },
    });
    await recomputeBasket(existing.id);
    await recordWealthSnapshot(userId);
    return json(await full(existing.id));
  }
  if (sub) return err("Recurso no encontrado.", 404);

  const parsed = BaseSchema.partial().safeParse(await readBody(req));
  if (!parsed.success) return err(parsed.error.flatten(), 400);
  // Solo los campos que vinieron en el body
  const body = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as Partial<InvestmentData>;

  const merged: Partial<InvestmentData> = {
    valuation: existing.valuation as "UNITS" | "VALUE" | "BASKET",
    quoteSymbol: existing.quoteSymbol,
    recurringAmount: existing.recurringAmount != null ? Number(existing.recurringAmount) : null,
    recurringFrequency: existing.recurringFrequency as "WEEKLY" | "MONTHLY" | null,
    recurringNextDate: existing.recurringNextDate?.toISOString() ?? null,
    ...body,
  };
  const problem = checkConsistency(merged);
  if (problem) return err(problem, 400);

  // En una cartera de fondos el valor se calcula con sus fondos: no se escribe a mano
  if (merged.valuation === "BASKET") delete body.currentPrice;

  // Un precio/valor escrito a mano cuenta como actualización de hoy
  const manualPrice = body.currentPrice !== undefined && body.currentPrice !== Number(existing.currentPrice);
  const symbolChanged = body.quoteSymbol !== undefined && body.quoteSymbol !== existing.quoteSymbol;

  await prisma.investment.update({
    where: { id },
    data: {
      ...(toDb({ ...body, valuation: merged.valuation }) as any),
      ...(manualPrice ? { priceUpdatedAt: new Date() } : {}),
      ...(symbolChanged ? { priceError: null } : {}),
    },
  });
  if (symbolChanged) await syncPriceNow(id, merged.quoteSymbol);
  if (merged.valuation === "BASKET" && existing.components.length > 0) await recomputeBasket(id);
  await recordWealthSnapshot(userId);
  return json(await full(id));
}

// ────────────────────────────────
// DELETE
// ────────────────────────────────

export async function DELETE(_req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) return err("No autenticado.", 401);
  const [id, sub, txId] = params.id ?? [];
  if (!id) return err("Falta el id de la inversión.", 400);

  const inv = await findOwned(userId, id);
  if (!inv) return err("Inversión no encontrada.", 404);

  // Borrar una aportación: se deshace su efecto en la inversión
  if (sub === "contributions") {
    if (!txId) return err("Falta el id de la aportación.", 400);
    const tx = await prisma.transaction.findFirst({ where: { id: txId, investmentId: inv.id } });
    if (!tx) return err("Aportación no encontrada.", 404);

    if (inv.valuation === "BASKET") {
      const comps = inv.components.map((c) => ({ id: c.id, units: Number(c.units), price: c.price != null ? Number(c.price) : null }));
      let after;
      try {
        after = applyBreakdown(comps, (tx.breakdown as Breakdown | null) ?? [], -1);
      } catch (e) {
        return err(e instanceof Error ? e.message : "No se pudo deshacer la aportación.", 400);
      }
      await prisma.$transaction([
        prisma.transaction.delete({ where: { id: tx.id } }),
        ...after.map((c) => prisma.investmentComponent.update({ where: { id: c.id }, data: { units: c.units } })),
        prisma.investment.update({
          where: { id: inv.id },
          data: {
            purchasePrice: Math.max(Math.round((Number(inv.purchasePrice) - Number(tx.amount)) * 100) / 100, 0),
            currentPrice: basketValue(after),
          },
        }),
      ]);
      await recordWealthSnapshot(userId);
      return json({ deleted: true, investment: await full(inv.id) });
    }

    let next;
    try {
      next = revertContribution(holdingOf(inv), {
        amount: Number(tx.amount),
        units: tx.quantity != null ? Number(tx.quantity) : null,
        price: tx.price != null ? Number(tx.price) : null,
      });
    } catch (e) {
      return err(e instanceof Error ? e.message : "No se pudo deshacer la aportación.", 400);
    }
    await prisma.$transaction([
      prisma.transaction.delete({ where: { id: tx.id } }),
      prisma.investment.update({
        where: { id: inv.id },
        data: { quantity: next.quantity, purchasePrice: next.purchasePrice, currentPrice: next.currentPrice },
      }),
    ]);
    await recordWealthSnapshot(userId);
    return json({ deleted: true, investment: await full(inv.id) });
  }

  // Quitar un fondo de la cartera
  if (sub === "components") {
    const comp = inv.components.find((c) => c.id === txId);
    if (!comp) return err("Fondo no encontrado.", 404);
    await prisma.investmentComponent.delete({ where: { id: comp.id } });
    await recomputeBasket(inv.id);
    await recordWealthSnapshot(userId);
    return json({ deleted: true, investment: await full(inv.id) });
  }

  if (sub) return err("Recurso no encontrado.", 404);

  await prisma.$transaction([
    prisma.transaction.deleteMany({ where: { investmentId: inv.id } }),
    prisma.investment.delete({ where: { id: inv.id } }),
  ]);
  await recordWealthSnapshot(userId);
  return json({ deleted: true });
}
