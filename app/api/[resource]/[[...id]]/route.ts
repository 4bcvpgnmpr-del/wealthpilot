import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getSessionUserId } from "@/lib/session";
import { collidesWithDefault, type CategoryKind } from "@/lib/money/categories";
import { recordWealthSnapshot } from "@/lib/wealth/snapshot";
import { installmentStatus } from "@/lib/finance-engine/installments";
import {
  MAX_TOKENS,
  capturePayment,
  learnFromClassification,
  newToken,
  readCaptureBody,
  adjustBalance,
  authenticateCapture,
  undoRoundup,
} from "@/lib/spending/capture";

// Ruta unificada de Mi Dinero: /api/income, /api/expenses, /api/assets,
// /api/liabilities y /api/categories — cada uno con colección (GET/POST) e
// item /{id} (GET/PATCH/DELETE). Antes eran 4 archivos = 4 funciones serverless;
// juntarlos en uno deja el proyecto en 9 de las 12 que permite Vercel Hobby, con
// las mismas URLs de siempre.
//
// Además:
//   POST /api/capture   — el móvil envía un pago con tarjeta (clave personal, sin sesión)
//   /api/tokens          — crear, listar y revocar esas claves personales
//
// Las rutas estáticas (/api/goals, /api/alerts, /api/auth…) tienen prioridad en
// Next.js sobre este segmento dinámico, así que no hay interferencias. Cualquier
// recurso que no esté en RESOURCES devuelve 404.

const optionalIcon = z
  .string()
  .trim()
  .max(16, "Icono no válido.")
  .nullable()
  .optional()
  .transform((v) => (v ? v : null)); // "" o null → icono por defecto de la categoría

const categoryText = (msg: string) =>
  z.string().trim().min(1, msg).max(40, "El nombre de la categoría es demasiado largo.");

const recurrence = z.enum(["ONE_TIME", "MONTHLY", "ANNUAL"]);

const IncomeSchema = z.object({
  label: z.string().trim().min(1, "Ponle un nombre a este ingreso."),
  category: categoryText("Elige una categoría."),
  icon: optionalIcon,
  amount: z.number().positive("El importe debe ser mayor que 0."),
  recurrence,
  startDate: z.string().datetime().optional(), // fecha de un ingreso puntual
});

const ExpenseSchema = z.object({
  label: z.string().trim().min(1, "Ponle un nombre a este gasto."),
  category: categoryText("Elige una categoría."),
  icon: optionalIcon,
  amount: z.number().positive("El importe debe ser mayor que 0."),
  type: z.enum(["FIXED", "VARIABLE"]),
  recurrence,
  startDate: z.string().datetime().optional(), // fecha de un gasto puntual
});

const TokenSchema = z.object({
  name: z.string().trim().min(1, "Ponle un nombre (por ejemplo, «Mi móvil»).").max(40, "Nombre demasiado largo."),
});
const TOKEN_FIELDS = { id: true, name: true, prefix: true, lastUsedAt: true, createdAt: true } as const;

const AssetSchema = z.object({
  label: z.string().trim().min(1, "Ponle un nombre a este activo."),
  type: categoryText("Elige un tipo."),
  icon: optionalIcon,
  amount: z.number().nonnegative("El importe no puede ser negativo."),
  bank: z.string().trim().max(30, "Nombre demasiado largo.").optional().nullable(), // app del banco que la actualiza sola
});

const LiabilitySchema = z.object({
  label: z.string().trim().min(1, "Ponle un nombre a esta deuda."),
  type: categoryText("Elige un tipo."),
  icon: optionalIcon,
  outstanding: z.number().nonnegative("El importe pendiente no puede ser negativo."),
  interestRate: z.number().min(0).max(100, "El interés debe estar entre 0 y 100."),
  monthlyPayment: z.number().nonnegative("La cuota mensual no puede ser negativa."),
  endDate: z.string().datetime().optional().nullable(),
  // Compra a plazos: con estos datos, pendiente, cuota y fin se calculan en el servidor
  provider: z.string().trim().max(40, "Nombre demasiado largo.").optional().nullable(),
  installmentAmount: z.number().positive("La cuota debe ser mayor que 0.").optional().nullable(),
  installmentsTotal: z.number().int("El número de cuotas debe ser entero.").min(1, "Al menos 1 cuota.").max(600, "Demasiadas cuotas.").optional().nullable(),
  firstInstallmentDate: z.string().datetime().optional().nullable(),
});

const CategorySchema = z.object({
  kind: z.enum(["INCOME", "EXPENSE", "ASSET", "LIABILITY"]),
  name: categoryText("Ponle un nombre a la categoría."),
  icon: z.string().trim().min(1, "Elige un icono.").max(16, "Icono no válido."),
});
const CategoryUpdateSchema = CategorySchema.omit({ kind: true }).partial();

type ResourceConfig = {
  model: "income" | "expense" | "asset" | "liability";
  schema: z.ZodObject<any>;
  notFound: string;
  // Campo donde el registro guarda su categoría (para renombrar en cascada)
  categoryField: "category" | "type";
  kind: CategoryKind;
};

const RESOURCES: Record<string, ResourceConfig> = {
  income: { model: "income", schema: IncomeSchema, notFound: "Ingreso no encontrado.", categoryField: "category", kind: "INCOME" },
  expenses: { model: "expense", schema: ExpenseSchema, notFound: "Gasto no encontrado.", categoryField: "category", kind: "EXPENSE" },
  assets: { model: "asset", schema: AssetSchema, notFound: "Activo no encontrado.", categoryField: "type", kind: "ASSET" },
  liabilities: { model: "liability", schema: LiabilitySchema, notFound: "Deuda no encontrada.", categoryField: "type", kind: "LIABILITY" },
};

// Solo activos y deudas cambian el patrimonio (ingresos y gastos son flujo mensual)
/**
 * Compra a plazos: si vienen cuota, número de cuotas y primera fecha, lo pendiente,
 * la cuota mensual y la fecha de fin se calculan (lo que mande el cliente se ignora).
 * Si falta alguno de los tres, es una deuda normal y se guarda tal cual.
 */
function withInstallments(d: Record<string, any>): Record<string, any> {
  const amount = d.installmentAmount == null ? null : Number(d.installmentAmount);
  const total = d.installmentsTotal == null ? null : Number(d.installmentsTotal);
  if (!amount || !total || !d.firstInstallmentDate) {
    return { ...d, installmentAmount: null, installmentsTotal: null, firstInstallmentDate: null };
  }
  const s = installmentStatus({ installmentAmount: amount, installmentsTotal: total, firstInstallmentDate: d.firstInstallmentDate });
  return { ...d, outstanding: s.outstanding, monthlyPayment: s.finished ? 0 : amount, endDate: s.endDate };
}

async function afterWealthChange(cfg: ResourceConfig, userId: string) {
  if (cfg.model === "asset" || cfg.model === "liability") await recordWealthSnapshot(userId);
}

const KIND_TO_RESOURCE: Record<CategoryKind, ResourceConfig> = {
  INCOME: RESOURCES.income,
  EXPENSE: RESOURCES.expenses,
  ASSET: RESOURCES.assets,
  LIABILITY: RESOURCES.liabilities,
};

type Params = { params: { resource: string; id?: string[] } };

const json = NextResponse.json;
const err = (message: string, status: number) => json({ error: message }, { status });

function getId(params: Params["params"]): string | null {
  return params.id?.[0] ?? null;
}

// Los delegados de Prisma (prisma.income, prisma.expense…) comparten la misma API
// para estas operaciones; los tratamos de forma genérica.
function delegate(model: ResourceConfig["model"]): any {
  return (prisma as any)[model];
}

async function readBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

function validationError(error: z.ZodError) {
  return json({ error: error.flatten() }, { status: 400 });
}

// ────────────────────────────────
// HANDLERS
// ────────────────────────────────

export async function GET(_req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) return err("No autenticado.", 401);
  const id = getId(params);

  if (params.resource === "categories") {
    const categories = await prisma.userCategory.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
    return json(categories);
  }
  if (params.resource === "tokens") {
    return json(await prisma.apiToken.findMany({ where: { userId }, select: TOKEN_FIELDS, orderBy: { createdAt: "desc" } }));
  }

  const cfg = RESOURCES[params.resource];
  if (!cfg) return err("Recurso no encontrado.", 404);

  if (id) {
    const item = await delegate(cfg.model).findFirst({ where: { id, userId } });
    return item ? json(item) : err(cfg.notFound, 404);
  }
  const items = await delegate(cfg.model).findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  return json(items);
}

export async function POST(req: Request, { params }: Params) {
  if (params.resource === "capture") return capture(req);

  const userId = await getSessionUserId();
  if (!userId) return err("No autenticado.", 401);
  if (getId(params)) return err("Método no permitido en este recurso.", 405);

  if (params.resource === "tokens") {
    const parsed = TokenSchema.safeParse(await readBody(req));
    if (!parsed.success) return validationError(parsed.error);
    if ((await prisma.apiToken.count({ where: { userId } })) >= MAX_TOKENS) {
      return err(`Como máximo ${MAX_TOKENS} claves. Borra alguna que ya no uses.`, 409);
    }
    const { token, tokenHash, prefix } = newToken();
    const created = await prisma.apiToken.create({ data: { userId, name: parsed.data.name, tokenHash, prefix }, select: TOKEN_FIELDS });
    // La clave completa solo se devuelve ahora: en la base de datos queda su hash
    return json({ ...created, token }, { status: 201 });
  }

  if (params.resource === "categories") {
    const parsed = CategorySchema.safeParse(await readBody(req));
    if (!parsed.success) return validationError(parsed.error);
    const { kind, name, icon } = parsed.data;

    if (collidesWithDefault(kind, name)) return err("Ya existe una categoría predefinida con ese nombre.", 409);
    const duplicate = await prisma.userCategory.findFirst({
      where: { userId, kind, name: { equals: name, mode: "insensitive" } },
    });
    if (duplicate) return err("Ya tienes una categoría con ese nombre.", 409);

    const created = await prisma.userCategory.create({ data: { userId, kind, name, icon } });
    return json(created, { status: 201 });
  }

  const cfg = RESOURCES[params.resource];
  if (!cfg) return err("Recurso no encontrado.", 404);

  const parsed = cfg.schema.safeParse(await readBody(req));
  if (!parsed.success) return validationError(parsed.error);

  const input =
    cfg.model === "liability"
      ? withInstallments(parsed.data as Record<string, unknown>)
      : cfg.model === "asset"
        ? { ...parsed.data, bank: (parsed.data as any).bank || null, balanceDate: new Date() }
        : parsed.data;
  const created = await delegate(cfg.model).create({ data: { ...input, userId } });
  await afterWealthChange(cfg, userId);
  return json(created, { status: 201 });
}

export async function PATCH(req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) return err("No autenticado.", 401);
  const id = getId(params);
  if (!id) return err("Falta el id.", 400);

  if (params.resource === "categories") {
    const existing = await prisma.userCategory.findFirst({ where: { id, userId } });
    if (!existing) return err("Categoría no encontrada.", 404);

    const parsed = CategoryUpdateSchema.safeParse(await readBody(req));
    if (!parsed.success) return validationError(parsed.error);
    const { name, icon } = parsed.data;
    const renaming = name !== undefined && name !== existing.name;

    if (renaming) {
      if (collidesWithDefault(existing.kind as CategoryKind, name)) {
        return err("Ya existe una categoría predefinida con ese nombre.", 409);
      }
      const duplicate = await prisma.userCategory.findFirst({
        where: { userId, kind: existing.kind, name: { equals: name, mode: "insensitive" }, NOT: { id } },
      });
      if (duplicate) return err("Ya tienes una categoría con ese nombre.", 409);
    }

    // Al renombrar, los movimientos que usaban el nombre antiguo pasan al nuevo
    // en la misma transacción, para que no queden "huérfanos" de su categoría.
    const target = KIND_TO_RESOURCE[existing.kind as CategoryKind];
    const oldName = existing.name; // capturado antes de actualizar
    const [updated] = await prisma.$transaction([
      prisma.userCategory.update({ where: { id }, data: { ...(name !== undefined && { name }), ...(icon !== undefined && { icon }) } }),
      ...(renaming
        ? [
            delegate(target.model).updateMany({
              where: { userId, [target.categoryField]: oldName },
              data: { [target.categoryField]: name },
            }),
          ]
        : []),
    ]);
    return json(updated);
  }

  const cfg = RESOURCES[params.resource];
  if (!cfg) return err("Recurso no encontrado.", 404);

  const existing = await delegate(cfg.model).findFirst({ where: { id, userId } });
  if (!existing) return err(cfg.notFound, 404);

  const parsed = cfg.schema.partial().safeParse(await readBody(req));
  if (!parsed.success) return validationError(parsed.error);

  // Solo se actualizan los campos que vinieron en el body. Un "icon" ausente queda
  // undefined (no se toca); un icon "" o null vuelve al icono de la categoría.
  let data = Object.fromEntries(
    Object.entries(parsed.data as Record<string, unknown>).filter(([, v]) => v !== undefined),
  );
  if (cfg.model === "liability") {
    // Se recalcula con los datos del plan ya guardados más los que cambian
    const merged = withInstallments({ ...existing, ...data });
    data = { ...data, outstanding: merged.outstanding, monthlyPayment: merged.monthlyPayment, endDate: merged.endDate };
  }
  // Escribir el saldo a mano lo fija: los avisos del móvil se suman desde ahora
  if (cfg.model === "asset" && data.amount !== undefined) data.balanceDate = new Date();
  if (cfg.model === "asset" && data.bank === "") data.bank = null;
  // Elegir la categoría de un movimiento lo da por clasificado
  const captured = cfg.model === "expense" || cfg.model === "income";
  if (captured && data.category !== undefined) data.pending = false;
  const updated = await delegate(cfg.model).update({ where: { id }, data });
  await afterWealthChange(cfg, userId);

  // Movimiento del banco: recordar el comercio o pagador y clasificar sus otros pendientes
  if (captured && existing.source && existing.source !== "MANUAL" && typeof data.category === "string") {
    const kind = cfg.model === "income" ? "INCOME" : "EXPENSE";
    const alsoClassified = await learnFromClassification(userId, kind, existing, data.category);
    return json({ ...updated, alsoClassified });
  }
  return json(updated);
}

export async function DELETE(_req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) return err("No autenticado.", 401);
  const id = getId(params);
  if (!id) return err("Falta el id.", 400);

  if (params.resource === "categories") {
    const existing = await prisma.userCategory.findFirst({ where: { id, userId } });
    if (!existing) return err("Categoría no encontrada.", 404);
    // Los movimientos que la usan NO se borran: conservan el nombre como texto.
    await prisma.userCategory.delete({ where: { id } });
    return json({ deleted: true });
  }
  if (params.resource === "tokens") {
    const { count } = await prisma.apiToken.deleteMany({ where: { id, userId } });
    return count ? json({ deleted: true }) : err("Clave no encontrada.", 404);
  }

  const cfg = RESOURCES[params.resource];
  if (!cfg) return err("Recurso no encontrado.", 404);

  const existing = await delegate(cfg.model).findFirst({ where: { id, userId } });
  if (!existing) return err(cfg.notFound, 404);

  await delegate(cfg.model).delete({ where: { id } });
  // Un movimiento del banco borrado deja de contar en el saldo de la cuenta
  if ((cfg.model === "expense" || cfg.model === "income") && existing.source !== "MANUAL" && existing.card) {
    const amount = Number(existing.amount);
    await adjustBalance(userId, existing.card, cfg.model === "expense" ? amount : -amount, existing.startDate);
    if (cfg.model === "expense" && existing.source === "CARD") await undoRoundup(userId, existing.card, amount, existing.startDate);
  }
  await afterWealthChange(cfg, userId);
  return json({ deleted: true });
}

// ────────────────────────────────
// CAPTURA DESDE EL MÓVIL
// ────────────────────────────────

// POST /api/capture con la clave en "Authorization: Bearer wp_…" o al principio
// del texto enviado ("wp_… BBVA Pago aceptado…"). Acepta JSON
// ({ text, amount, merchant, card }), formulario o el texto de la notificación tal
// cual. Responde 200 también cuando la notificación no es un pago (status
// "ignored"), para que el móvil no lo trate como un fallo. Con ?format=text
// devuelve solo la frase para mostrarla en una notificación.
async function capture(req: Request) {
  const raw = await req.text().catch(() => "");
  if (raw.length > 4000) return err("Notificación demasiado larga.", 413);
  const { userId, body } = await authenticateCapture(req, raw);
  if (!userId) return err("Clave no válida. Genera una nueva en Plataformas → Conectar tu móvil.", 401);
  const result = await capturePayment(userId, readCaptureBody(body, req.headers.get("content-type")));

  if (new URL(req.url).searchParams.get("format") === "text") {
    return new NextResponse(result.message, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  return json(result, { status: result.status === "saved" ? 201 : 200 });
}
