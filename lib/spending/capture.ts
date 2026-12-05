import { createHash, randomBytes } from "crypto";
import { prisma } from "@/lib/db/client";
import {
  categorize,
  categorizeIncome,
  findRule,
  type BalanceFlow,
  type MoneyKind,
  normalizeMerchant,
  parseAmount,
  roundupOf,
  parsePaymentText,
  prettyMerchant,
} from "@/lib/finance-engine/spending";
import { DEFAULT_CATEGORIES } from "@/lib/money/categories";
import { installmentStatus, matchesInstallment } from "@/lib/finance-engine/installments";
import { recordWealthSnapshot } from "@/lib/wealth/snapshot";

// Movimientos que llegan desde el móvil (MacroDroid u otra app que lea las
// notificaciones del banco): pagos y recibos como gastos; transferencias, Bizum
// o pensión como ingresos. Y su clasificación de un toque.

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
  kind?: MoneyKind; // solo cuando se envía el importe a mano (por defecto, gasto)
};

export type CaptureResult =
  | { status: "ignored"; message: string }
  | { status: "saved" | "duplicate"; kind: MoneyKind; message: string; pending: boolean; record: any };

/** Lee el cuerpo tal como lo mande el móvil: JSON, formulario o texto plano. */
export function readCaptureBody(raw: string, contentType: string | null): CaptureInput {
  const s = raw.trim();
  if (!s) return {};
  if (s.startsWith("{")) {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === "object") {
        const str = (v: unknown) => (v == null || v === "" ? undefined : String(v));
        const kind = o.kind === "INCOME" || o.kind === "EXPENSE" ? o.kind : undefined;
        return { text: str(o.text ?? o.notification), amount: str(o.amount), merchant: str(o.merchant), card: str(o.card ?? o.app), date: str(o.date), kind };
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
  // El nombre de la app va delante del texto: manda el primero que aparezca
  // (un recibo de WiZink llega por la app de BBVA y menciona las dos)
  const hint = `${input.card ?? ""} ${input.text ?? ""}`.toLowerCase();
  const found = [
    { name: "BBVA", at: hint.indexOf("bbva") },
    { name: "WiZink", at: hint.indexOf("wizink") },
  ].filter((x) => x.at >= 0).sort((a, b) => a.at - b.at)[0];
  if (found) return found.name;
  const c = input.card?.trim();
  return c ? c.slice(0, 30) : null;
}

const eur = (n: number) => new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(n);

function categoryLabel(kind: MoneyKind, key: string) {
  const def = DEFAULT_CATEGORIES[kind].find((c) => c.key === key);
  return def ? def.label : key; // las categorías propias se guardan por su nombre
}

// Gastos e ingresos se guardan en tablas distintas con los mismos campos de captura
const table = (kind: MoneyKind): any => (kind === "INCOME" ? prisma.income : prisma.expense);

/** Registra un movimiento del banco como gasto o ingreso real del día. */
export async function capturePayment(userId: string, input: CaptureInput): Promise<CaptureResult> {
  const bank = await bankOf(userId, input);
  let amount: number | null = null;
  let merchant: string | null = input.merchant?.trim() || null;
  let kind: MoneyKind = input.kind ?? "EXPENSE";
  let fallbackLabel: string | null = null;
  let isCard = true;

  if (input.amount != null && input.amount !== "") {
    amount = typeof input.amount === "number" ? input.amount : parseAmount(String(input.amount));
    if (amount == null || amount <= 0) return { status: "ignored", message: "El importe no es válido." };
  } else {
    const parsed = parsePaymentText(input.text ?? "");
    if (!parsed.ok) {
      // No es gasto ni ingreso, pero puede mover el saldo (Bizum enviado, cajero…)
      const balance = parsed.flow ? await applyFlow(userId, bank, parsed.flow, new Date()) : null;
      return { status: "ignored", message: parsed.reason + balanceNote(balance) };
    }
    amount = parsed.amount;
    kind = parsed.kind;
    merchant = merchant ?? parsed.merchant;
    fallbackLabel = parsed.label;
    isCard = kind === "EXPENSE" && !/recibo|adeudo|cargo/i.test(input.text ?? "");
  }
  amount = Math.round(amount * 100) / 100;

  const when = input.date && !Number.isNaN(Date.parse(input.date)) ? new Date(input.date) : new Date();
  const income = kind === "INCOME";
  const label = merchant ? prettyMerchant(merchant) : fallbackLabel ?? (income ? "Ingreso" : "Pago con tarjeta");
  const source = income || !isCard ? "BANK" : "CARD";

  // ¿Ya lo tenemos? (misma cantidad y comercio hace un momento)
  const recent = await table(kind).findMany({
    where: {
      userId,
      NOT: { source: "MANUAL" },
      amount,
      startDate: { gte: new Date(when.getTime() - DUPLICATE_WINDOW_MS), lte: new Date(when.getTime() + DUPLICATE_WINDOW_MS) },
    },
  });
  const key = merchant ? normalizeMerchant(merchant) : "";
  const dup = recent.find((e: any) => (e.merchant ? normalizeMerchant(e.merchant) : "") === key && (key || e.label === label));
  if (dup) {
    return { status: "duplicate", kind, pending: dup.pending, record: dup, message: `${eur(amount)} de ${dup.label} ya estaba apuntado.` };
  }

  // ¿Es la cuota de una compra a plazos? (recibo de PayPal, Aplázame, Klarna… con el mismo importe)
  const plan = income ? null : await findInstallmentPlan(userId, merchant, amount, when);
  if (plan) {
    const record = await table(kind).create({
      data: {
        userId, label: `Cuota ${plan.label}`, category: "prestamos", amount, type: "VARIABLE", recurrence: "ONE_TIME",
        startDate: when, source, merchant, card: bank, pending: false,
      },
    });
    const n = Math.min(plan.status.paid + (plan.status.paid < plan.total ? 1 : 0), plan.total);
    const balance = await adjustBalance(userId, record.card, -amount, when);
    return { status: "saved", kind, pending: false, record, message: `${eur(amount)} · cuota ${n} de ${plan.total} de ${plan.label} → Préstamos` + balanceNote(balance) };
  }

  const rules = await prisma.merchantRule.findMany({ where: { userId, kind }, select: { merchant: true, category: true } });
  const match = income ? categorizeIncome(rules, merchant, input.text ?? label) : categorize(rules, merchant);

  const data: Record<string, unknown> = {
    userId,
    label,
    category: match?.category ?? "otros",
    amount,
    recurrence: "ONE_TIME",
    startDate: when,
    source,
    merchant,
    card: bank,
    pending: !match,
  };
  if (!income) data.type = "VARIABLE";
  const record = await table(kind).create({ data });

  const message = income
    ? match
      ? `+${eur(amount)} de ${label} → ${categoryLabel(kind, match.category)}`
      : `+${eur(amount)} de ${label}. Toca para elegir qué ingreso es.`
    : match
      ? `${eur(amount)} en ${label} → ${categoryLabel(kind, match.category)}`
      : `${eur(amount)} en ${label}. Toca para elegir en qué gasto va.`;
  // Pago con la tarjeta de la cuenta: el redondeo al euro también sale y va a la hucha
  const roundup = source === "CARD" ? await roundupFor(userId, record.card, amount) : 0;
  const balance = await adjustBalance(userId, record.card, income ? amount : -(amount + roundup), when);
  if (roundup && balance) await moveToHucha(userId, roundup);
  return {
    status: "saved",
    kind,
    pending: !match,
    record,
    message: message + (roundup ? ` · Redondeo ${eur(roundup)} a la hucha` : "") + balanceNote(balance),
  };
}

// ─────────────── saldo de la cuenta que se actualiza sola ───────────────

/**
 * App del banco de la que viene el aviso. Si el texto no lo dice (MacroDroid no
 * envió el nombre de la app) y solo tienes una cuenta vinculada, se entiende que
 * es esa: los avisos de WiZink siempre mencionan "WiZink", así que no se confunden.
 */
async function bankOf(userId: string, input: CaptureInput): Promise<string | null> {
  const named = cardName(input);
  if (named) return named;
  const linked = await prisma.asset.findMany({ where: { userId, bank: { not: null }, NOT: { bank: ROUNDUP } }, select: { bank: true } });
  return linked.length === 1 ? linked[0].bank : null;
}

/** Marca de la cuenta que recibe el redondeo de las compras (hucha). */
export const ROUNDUP = "REDONDEO";

const sameBank = (a: string | null, b: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Cuenta del usuario vinculada a esa app del banco (BBVA…), si la hay. */
async function linkedAccount(userId: string, bank: string | null) {
  if (!bank) return null;
  const accounts = await prisma.asset.findMany({ where: { userId, bank: { not: null }, NOT: { bank: ROUNDUP } } });
  return accounts.find((a) => sameBank(a.bank, bank)) ?? null;
}

/**
 * Suma (o resta) un movimiento al saldo de la cuenta vinculada. Los movimientos
 * anteriores a la última vez que escribiste el saldo a mano ya están incluidos
 * en él, así que no se aplican. Devuelve la cuenta actualizada.
 */
export async function adjustBalance(userId: string, bank: string | null, delta: number, when: Date) {
  const account = await linkedAccount(userId, bank);
  if (!account || !delta) return null;
  const since = account.balanceDate ?? account.createdAt;
  if (when.getTime() < since.getTime()) return null;
  const updated = await prisma.asset.update({ where: { id: account.id }, data: { amount: { increment: delta } } });
  await recordWealthSnapshot(userId);
  return updated;
}

async function applyFlow(userId: string, bank: string | null, flow: BalanceFlow, when: Date) {
  if (flow.direction === "in") return adjustBalance(userId, bank, flow.amount, when);
  const updated = await adjustBalance(userId, bank, -flow.amount, when);
  if (flow.direction === "roundup") await moveToHucha(userId, flow.amount);
  if (flow.direction === "withdrawal" && updated) {
    // Lo que sacas del cajero pasa a tu efectivo
    const cash = await prisma.asset.findFirst({ where: { userId, type: "CASH" }, orderBy: { createdAt: "asc" } });
    if (cash) await prisma.asset.update({ where: { id: cash.id }, data: { amount: { increment: flow.amount } } });
  }
  return updated;
}

/** La hucha del redondeo (la cuenta marcada como destino), si existe. */
const findHucha = (userId: string) =>
  prisma.asset.findFirst({ where: { userId, bank: ROUNDUP }, orderBy: { createdAt: "asc" } });

async function moveToHucha(userId: string, amount: number) {
  const hucha = await findHucha(userId);
  if (hucha && amount) await prisma.asset.update({ where: { id: hucha.id }, data: { amount: { increment: amount } } });
}

/**
 * Redondeo al euro de un pago con la tarjeta de la cuenta vinculada. Solo si
 * tienes hucha del redondeo y el pago es de esa cuenta (no de la WiZink).
 */
export async function roundupFor(userId: string, card: string | null, amount: number) {
  if (!(await linkedAccount(userId, card)) || !(await findHucha(userId))) return 0;
  return roundupOf(amount);
}

/** Al borrar un pago con tarjeta, su redondeo vuelve de la hucha a la cuenta. */
export async function undoRoundup(userId: string, card: string | null, amount: number, when: Date) {
  const roundup = await roundupFor(userId, card, amount);
  if (!roundup) return;
  if (await adjustBalance(userId, card, roundup, when)) await moveToHucha(userId, -roundup);
}

const balanceNote = (a: { label: string; amount: unknown } | null) => (a ? ` · Saldo ${a.label}: ${eur(Number(a.amount))}` : "");

/** Compra a plazos en curso cuyo proveedor aparece en el comercio del cargo y con la misma cuota. */
async function findInstallmentPlan(userId: string, merchant: string | null, amount: number, when: Date) {
  if (!merchant) return null;
  const key = normalizeMerchant(merchant);
  const plans = await prisma.liability.findMany({
    where: { userId, installmentsTotal: { not: null }, provider: { not: null } },
    select: { label: true, provider: true, installmentAmount: true, installmentsTotal: true, firstInstallmentDate: true },
  });
  for (const p of plans) {
    const provider = normalizeMerchant(p.provider ?? "").split(" ")[0];
    if (!provider || !key.split(" ").includes(provider)) continue;
    if (!p.installmentAmount || !p.installmentsTotal || !p.firstInstallmentDate) continue;
    const plan = { installmentAmount: Number(p.installmentAmount), installmentsTotal: p.installmentsTotal, firstInstallmentDate: p.firstInstallmentDate };
    if (matchesInstallment(plan, amount, when)) {
      // El cargo puede llegar el mismo día de la cuota o un poco antes: cuenta la que toca
      return { label: p.label, total: p.installmentsTotal, status: installmentStatus(plan, new Date(when.getTime() - 86_400_000)) };
    }
  }
  return null;
}

/**
 * Tras elegir la categoría de un movimiento del banco: aprende el comercio (o
 * quién paga) y clasifica también los demás pendientes del mismo origen.
 * Devuelve los ids de esos otros movimientos.
 */
export async function learnFromClassification(
  userId: string,
  kind: MoneyKind,
  record: { id: string; merchant: string | null },
  category: string,
) {
  if (!record.merchant) return [];
  const merchant = normalizeMerchant(record.merchant);
  if (!merchant) return [];
  await prisma.merchantRule.upsert({
    where: { userId_kind_merchant: { userId, kind, merchant } },
    create: { userId, kind, merchant, category },
    update: { category },
  });

  const pending: { id: string; merchant: string | null }[] = await table(kind).findMany({
    where: { userId, NOT: [{ source: "MANUAL" }, { id: record.id }], pending: true },
    select: { id: true, merchant: true },
  });
  const rule = [{ merchant, category }];
  const same = pending.filter((p) => p.merchant && findRule(rule, p.merchant)).map((p) => p.id);
  if (same.length) {
    await table(kind).updateMany({ where: { id: { in: same }, userId }, data: { category, pending: false } });
  }
  return same;
}
