import { createHash, randomBytes } from "crypto";
import { prisma } from "@/lib/db/client";
import {
  categorize,
  findRule,
  normalizeMerchant,
  parseAmount,
  parsePaymentText,
  prettyMerchant,
} from "@/lib/finance-engine/spending";
import { DEFAULT_CATEGORIES } from "@/lib/money/categories";

// Pagos con tarjeta que llegan desde el móvil (MacroDroid u otra app que lea
// las notificaciones del banco) y su clasificación de un toque.

export const MAX_TOKENS = 5;
const DUPLICATE_WINDOW_MS = 3 * 60_000; // la misma notificación a veces llega dos veces

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Nueva clave personal: "wp_" + 32 caracteres aleatorios. */
export function newToken() {
  const token = `wp_${randomBytes(24).toString("base64url")}`;
  return { token, tokenHash: hashToken(token), prefix: token.slice(0, 7) };
}

const TOKEN_RE = /wp_[A-Za-z0-9_-]{32}/;

/**
 * Busca la clave personal y devuelve su usuario y el cuerpo sin la clave.
 * La clave puede ir en la cabecera "Authorization: Bearer wp_…" o, más fácil de
 * configurar en el móvil, al principio del propio texto que se envía.
 */
export async function authenticateCapture(
  req: Request,
  raw: string,
): Promise<{ userId: string | null; body: string }> {
  const header = (req.headers.get("authorization") ?? "").match(TOKEN_RE)?.[0];
  const inBody = header ? undefined : raw.match(TOKEN_RE)?.[0];
  const token = header ?? inBody;
  const body = inBody ? raw.replace(inBody, " ").trim() : raw;
  if (!token) return { userId: null, body };
  const row = await prisma.apiToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row) return { userId: null, body };
  await prisma.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
  return { userId: row.userId, body };
}

export type CaptureInput = {
  text?: string; // texto de la notificación (título + contenido)
  amount?: number | string;
  merchant?: string;
  card?: string; // nombre de la app o tarjeta (BBVA, WiZink…)
  date?: string;
};

export type CaptureResult =
  | { status: "ignored"; message: string }
  | { status: "saved" | "duplicate"; message: string; pending: boolean; expense: any };

/** Lee el cuerpo tal como lo mande el móvil: JSON, formulario o texto plano. */
export function readCaptureBody(raw: string, contentType: string | null): CaptureInput {
  const s = raw.trim();
  if (!s) return {};
  if (s.startsWith("{")) {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === "object") {
        const str = (v: unknown) => (v == null || v === "" ? undefined : String(v));
        return { text: str(o.text ?? o.notification), amount: str(o.amount), merchant: str(o.merchant), card: str(o.card ?? o.app), date: str(o.date) };
      }
    } catch {
      /* no era JSON: lo tratamos como texto */
    }
  }
  if (contentType?.includes("application/x-www-form-urlencoded")) {
    const f = new URLSearchParams(s);
    const get = (k: string) => f.get(k) || undefined;
    return { text: get("text") ?? get("notification"), amount: get("amount"), merchant: get("merchant"), card: get("card") ?? get("app"), date: get("date") };
  }
  return { text: s };
}

function cardName(input: CaptureInput): string | null {
  const hint = `${input.card ?? ""} ${input.text ?? ""}`;
  if (/wizink/i.test(hint)) return "WiZink";
  if (/bbva/i.test(hint)) return "BBVA";
  const c = input.card?.trim();
  return c ? c.slice(0, 30) : null;
}

const eur = (n: number) => new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(n);

function categoryLabel(key: string) {
  const def = DEFAULT_CATEGORIES.EXPENSE.find((c) => c.key === key);
  if (def) return def.label;
  return key; // las categorías propias se guardan por su nombre
}

/** Registra un pago con tarjeta como gasto real del día. */
export async function capturePayment(userId: string, input: CaptureInput): Promise<CaptureResult> {
  let amount: number | null = null;
  let merchant: string | null = input.merchant?.trim() || null;

  if (input.amount != null && input.amount !== "") {
    amount = typeof input.amount === "number" ? input.amount : parseAmount(String(input.amount));
    if (amount == null || amount <= 0) return { status: "ignored", message: "El importe no es válido." };
  } else {
    const parsed = parsePaymentText(input.text ?? "");
    if (!parsed.ok) return { status: "ignored", message: parsed.reason };
    amount = parsed.amount;
    merchant = merchant ?? parsed.merchant;
  }
  amount = Math.round(amount * 100) / 100;

  const when = input.date && !Number.isNaN(Date.parse(input.date)) ? new Date(input.date) : new Date();
  const label = merchant ? prettyMerchant(merchant) : "Pago con tarjeta";

  // ¿Ya lo tenemos? (misma cantidad y comercio hace un momento)
  const recent = await prisma.expense.findMany({
    where: {
      userId,
      source: "CARD",
      amount,
      startDate: { gte: new Date(when.getTime() - DUPLICATE_WINDOW_MS), lte: new Date(when.getTime() + DUPLICATE_WINDOW_MS) },
    },
  });
  const key = merchant ? normalizeMerchant(merchant) : "";
  const dup = recent.find((e) => (e.merchant ? normalizeMerchant(e.merchant) : "") === key);
  if (dup) {
    return { status: "duplicate", pending: dup.pending, expense: dup, message: `${eur(amount)} en ${dup.label} ya estaba apuntado.` };
  }

  const rules = await prisma.merchantRule.findMany({ where: { userId }, select: { merchant: true, category: true } });
  const match = categorize(rules, merchant);

  const expense = await prisma.expense.create({
    data: {
      userId,
      label,
      category: match?.category ?? "otros",
      amount,
      type: "VARIABLE",
      recurrence: "ONE_TIME",
      startDate: when,
      source: "CARD",
      merchant,
      card: cardName(input),
      pending: !match,
    },
  });

  const message = match
    ? `${eur(amount)} en ${label} → ${categoryLabel(match.category)}`
    : `${eur(amount)} en ${label}. Toca para elegir en qué gasto va.`;
  return { status: "saved", pending: !match, expense, message };
}

/**
 * Tras elegir la categoría de un pago con tarjeta: aprende el comercio y
 * clasifica también los demás pagos pendientes del mismo comercio.
 * Devuelve los ids de esos otros pagos.
 */
export async function learnFromClassification(userId: string, expense: { id: string; merchant: string | null }, category: string) {
  if (!expense.merchant) return [];
  const merchant = normalizeMerchant(expense.merchant);
  if (!merchant) return [];
  await prisma.merchantRule.upsert({
    where: { userId_merchant: { userId, merchant } },
    create: { userId, merchant, category },
    update: { category },
  });

  const pending = await prisma.expense.findMany({
    where: { userId, source: "CARD", pending: true, NOT: { id: expense.id } },
    select: { id: true, merchant: true },
  });
  const rule = [{ merchant, category }];
  const same = pending.filter((p) => p.merchant && findRule(rule, p.merchant)).map((p) => p.id);
  if (same.length) {
    await prisma.expense.updateMany({ where: { id: { in: same }, userId }, data: { category, pending: false } });
  }
  return same;
}
