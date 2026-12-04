import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getSessionUserId } from "@/lib/session";
import { recordWealthSnapshot } from "@/lib/wealth/snapshot";
import { hasPriceProvider, isValidSymbol, PriceProviderError, searchSymbols } from "@/lib/prices/eodhd";
import { getQuote, refreshUserInvestments, runDailyTracking } from "@/lib/prices/tracking";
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
  valuation: z.enum(["UNITS", "VALUE"]).default("UNITS"),
  quoteSymbol: optionalSymbol,
  quantity: z.number().positive("La cantidad debe ser mayor que 0."),
  purchasePrice: z.number().nonnegative("El precio de compra no puede ser negativo."),
  currentPrice: z.number().nonnegative("El precio actual no puede ser negativo."),
  purchaseDate: z.string().datetime(),
  recurringAmount: z.number().positive("La aportación periódica debe ser mayor que 0.").nullable().optional(),
  recurringFrequency: z.enum(["WEEKLY", "MONTHLY"]).nullable().optional(),
  recurringNextDate: z.string().datetime().nullable().optional(),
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
    ...(d.valuation === "VALUE" ? { quantity: 1, quoteSymbol: null } : {}),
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
  return prisma.investment.findFirst({ where: { id, portfolio: { userId } } });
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
  return json(await prisma.investment.findMany({ where: { portfolioId: portfolio.id }, orderBy: { createdAt: "desc" } }));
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
    const investment = await prisma.investment.findUnique({ where: { id: inv.id } });
    return json({ contribution: created, investment }, { status: 201 });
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
  return json(await prisma.investment.findUnique({ where: { id: created.id } }), { status: 201 });
}

// ────────────────────────────────
// PATCH
// ────────────────────────────────

export async function PATCH(req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) return err("No autenticado.", 401);
  const [id, sub] = params.id ?? [];
  if (!id || sub) return err("Falta el id de la inversión.", 400);

  const existing = await findOwned(userId, id);
  if (!existing) return err("Inversión no encontrada.", 404);

  const parsed = BaseSchema.partial().safeParse(await readBody(req));
  if (!parsed.success) return err(parsed.error.flatten(), 400);
  // Solo los campos que vinieron en el body
  const body = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as Partial<InvestmentData>;

  const merged: Partial<InvestmentData> = {
    valuation: existing.valuation as "UNITS" | "VALUE",
    quoteSymbol: existing.quoteSymbol,
    recurringAmount: existing.recurringAmount != null ? Number(existing.recurringAmount) : null,
    recurringFrequency: existing.recurringFrequency as "WEEKLY" | "MONTHLY" | null,
    recurringNextDate: existing.recurringNextDate?.toISOString() ?? null,
    ...body,
  };
  const problem = checkConsistency(merged);
  if (problem) return err(problem, 400);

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
  await recordWealthSnapshot(userId);
  return json(await prisma.investment.findUnique({ where: { id } }));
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
    return json({ deleted: true, investment: await prisma.investment.findUnique({ where: { id: inv.id } }) });
  }

  if (sub) return err("Recurso no encontrado.", 404);

  await prisma.$transaction([
    prisma.transaction.deleteMany({ where: { investmentId: inv.id } }),
    prisma.investment.delete({ where: { id: inv.id } }),
  ]);
  await recordWealthSnapshot(userId);
  return json({ deleted: true });
}
