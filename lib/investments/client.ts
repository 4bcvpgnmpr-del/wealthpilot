// Tipos y utilidades de cliente para la pantalla de Inversiones.

export type Valuation = "UNITS" | "VALUE" | "BASKET" | "INTEREST";
export type Frequency = "WEEKLY" | "MONTHLY";

/** Fondo de una cartera (inversión BASKET). */
export type Component = {
  id: string;
  name: string;
  quoteSymbol: string | null;
  units: string;
  price: string | null;
  priceDate: string | null;
  priceError: string | null;
};

/** Inversión tal como la usa la interfaz (Decimals y fechas como string). */
export type Investment = {
  id: string;
  name: string;
  ticker: string | null;
  isin: string | null;
  category: string;
  icon: string | null;
  valuation: Valuation;
  quoteSymbol: string | null;
  priceUpdatedAt: string | null;
  priceError: string | null;
  recurringAmount: string | null;
  recurringFrequency: Frequency | null;
  recurringNextDate: string | null;
  quantity: string;
  purchasePrice: string;
  currentPrice: string;
  purchaseDate: string;
  createdAt: string | null; // alta en la app: las compras anteriores ya están en sus participaciones
  interestRate: string | null; // % anual neto (INTEREST)
  rateSetAt: string | null;
  anchorValue: string | null;
  anchorDate: string | null;
  components: Component[];
};

export type Contribution = {
  id: string;
  type: string;
  amount: string;
  quantity: string | null;
  price: string | null;
  date: string;
  automatic: boolean;
};

const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
const str = (n: unknown) => (n == null ? null : String(n));

/** Normaliza lo que llega de la API o del servidor al formato de la interfaz. */
export function normalizeInvestment(inv: any): Investment {
  return {
    id: inv.id,
    name: inv.name,
    ticker: inv.ticker ?? null,
    isin: inv.isin ?? null,
    category: inv.category,
    icon: inv.icon ?? null,
    valuation: ["VALUE", "BASKET", "INTEREST"].includes(inv.valuation) ? inv.valuation : "UNITS",
    quoteSymbol: inv.quoteSymbol ?? null,
    priceUpdatedAt: iso(inv.priceUpdatedAt),
    priceError: inv.priceError ?? null,
    recurringAmount: str(inv.recurringAmount),
    recurringFrequency: inv.recurringFrequency ?? null,
    recurringNextDate: iso(inv.recurringNextDate),
    quantity: String(inv.quantity),
    purchasePrice: String(inv.purchasePrice),
    currentPrice: String(inv.currentPrice),
    purchaseDate: iso(inv.purchaseDate)!,
    createdAt: iso(inv.createdAt),
    interestRate: str(inv.interestRate),
    rateSetAt: iso(inv.rateSetAt),
    anchorValue: str(inv.anchorValue),
    anchorDate: iso(inv.anchorDate),
    components: (inv.components ?? []).map(
      (c: any): Component => ({
        id: c.id,
        name: c.name,
        quoteSymbol: c.quoteSymbol ?? null,
        units: String(c.units),
        price: str(c.price),
        priceDate: iso(c.priceDate),
        priceError: c.priceError ?? null,
      }),
    ),
  };
}

export function normalizeContribution(c: any): Contribution {
  return {
    id: c.id,
    type: c.type,
    amount: String(c.amount),
    quantity: str(c.quantity),
    price: str(c.price),
    date: iso(c.date)!,
    automatic: Boolean(c.automatic),
  };
}

export function formatEUR(n: number, digits = 2) {
  return new Intl.NumberFormat("es-ES", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
}

export function formatUnits(n: number) {
  return new Intl.NumberFormat("es-ES", { maximumFractionDigits: n < 1 ? 4 : 3 }).format(n);
}

export function formatShortDate(isoDate: string) {
  return new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(isoDate));
}

export const FREQUENCY_LABEL: Record<Frequency, string> = { WEEKLY: "semana", MONTHLY: "mes" };

/** Mensaje legible de un error de la API (texto o error de Zod). */
export function apiError(data: any, fallback: string): string {
  const e = data?.error;
  if (typeof e === "string") return e;
  if (e?.formErrors?.[0]) return e.formErrors[0];
  const field = e?.fieldErrors && Object.values(e.fieldErrors as Record<string, string[]>).find((v) => v?.length);
  return field?.[0] ?? fallback;
}
