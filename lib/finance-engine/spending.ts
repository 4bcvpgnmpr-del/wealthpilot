// Gastos reales: pagos con tarjeta que llegan desde el móvil.
//
// Funciones puras (sin base de datos), para poder probarlas a fondo:
// - parsePaymentText: lee el texto de la notificación del banco (importe y comercio).
// - normalizeMerchant / findRule: reconocen un comercio aunque el banco añada
//   número de tienda, ciudad o forma jurídica, y aplican la categoría aprendida.
// - monthlySpending: lo gastado en el mes por categoría frente a lo previsto.

export type ParsedPayment =
  | { ok: true; amount: number; merchant: string | null }
  | { ok: false; reason: string };

// Notificaciones que NO son un pago: devoluciones, ingresos, códigos de
// verificación, retiradas en cajero o compras rechazadas.
const IGNORE: [RegExp, string][] = [
  [/devoluci|reembols|\babono\b|abonad/i, "Es una devolución, no un gasto."],
  [/has recibido|te ha (enviado|pagado)|te han (enviado|pagado)|ingreso|n[oó]mina|transferencia recibida|bizum recibido/i, "Es un ingreso, no un gasto."],
  [/c[oó]digo|\bclave\b|\botp\b|verifica|contrase/i, "Es un código de verificación, no un pago."],
  [/cajero|retirada|reintegro/i, "Es una retirada de efectivo."],
  [/transferencia|bizum|traspaso|domiciliad|\brecibo\b/i, "No es un pago con tarjeta."],
  [/rechazad|denegad|no se ha podido|no autorizad|cancelad|anulad/i, "La compra no se completó."],
];

const NUM = String.raw`\d{1,3}(?:[.\s ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const AMOUNT_AFTER = new RegExp(String.raw`(${NUM})\s*(?:€|eur(?:os?)?\b)`, "i");
const AMOUNT_BEFORE = new RegExp(String.raw`(?:€|\beur\b)\s*(${NUM})`, "i");

/** "1.234,56" → 1234.56 · "12,5" → 12.5 · "12.50" → 12.5 · "1.234" → 1234 */
export function parseAmount(raw: string): number | null {
  let s = raw.replace(/[\s ]/g, "");
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    // El último separador es el decimal; el otro, de miles
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    s = s.replace(",", ".");
  } else if (lastDot >= 0 && /^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ""); // "1.234" en español = mil doscientos treinta y cuatro
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

// Palabras tras las que acaba el nombre del comercio en las notificaciones
const MERCHANT_END = /\s+(?:con\s+(?:tu|la|su)|por\s+(?:un\s+)?(?:importe|valor)|por\s+\d|el\s+d[ií]a|a\s+las|desde|mediante|usando|tarjeta|\(|-\s)|\.\s+(?=[A-ZÁÉÍÓÚÑ][a-záéíóúñ])|[;|·•]\s|\.$|$/;

/** Lee importe y comercio del texto de una notificación de pago. */
export function parsePaymentText(text: string): ParsedPayment {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return { ok: false, reason: "La notificación llegó vacía." };
  for (const [re, reason] of IGNORE) if (re.test(t)) return { ok: false, reason };

  const m = t.match(AMOUNT_AFTER) ?? t.match(AMOUNT_BEFORE);
  const amount = m ? parseAmount(m[1]) : null;
  if (amount == null) return { ok: false, reason: "No encuentro el importe en la notificación." };

  return { ok: true, amount, merchant: extractMerchant(t) };
}

function extractMerchant(t: string): string | null {
  const candidates: string[] = [];
  // "… en MERCADONA con tu tarjeta …" — puede haber varios "en"; nos quedamos con
  // el primero que no sea "en tu cuenta", "en la app", etc.
  for (const m of t.matchAll(/\ben\s+(?=(.+))/gi)) candidates.push(m[1]);
  // "Comercio: MERCADONA" / "Establecimiento MERCADONA"
  const labelled = t.match(/(?:comercio|establecimiento|merchant)\s*:?\s*(.+)/i);
  if (labelled) candidates.unshift(labelled[1]);

  for (const c of candidates) {
    const name = cleanMerchant(c.split(MERCHANT_END)[0]);
    if (name && !/^(tu|su|la|el|los|las|un|una)\b/i.test(name) && !/\d+(?:[.,]\d+)?\s*(€|eur)/i.test(name)) return name;
  }
  // "MERCADONA: 12,50 €" — el comercio va delante del importe
  const lead = t.match(/^([A-ZÁÉÍÓÚÑ0-9][A-ZÁÉÍÓÚÑ0-9 &'.*-]{2,40}?)\s*[:-]\s*\d/);
  return lead ? cleanMerchant(lead[1]) : null;
}

function cleanMerchant(s: string): string | null {
  const name = s
    .replace(/^["'«“]+|["'»”.,:;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return name.length >= 2 ? name : null;
}

// ─────────────────────────── comercios ───────────────────────────

const LEGAL = new Set(["sl", "sa", "slu", "sau", "sarl", "ltd", "gmbh", "inc", "llc", "bv", "sociedad", "limitada", "anonima", "es", "eu", "spain", "espana", "www", "com"]);

/** "MERCADONA, S.A. 2034 VALENCIA" → "mercadona valencia" (sin tildes, números ni forma jurídica). */
export function normalizeMerchant(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\b(s\.?\s?l\.?\s?u?|s\.?\s?a\.?\s?u?)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !/\d/.test(w) && !LEGAL.has(w))
    .join(" ")
    .trim();
}

// Primeras palabras demasiado genéricas para reconocer un comercio por sí solas
const GENERIC = new Set(["bar", "cafe", "cafeteria", "restaurante", "rest", "tienda", "farmacia", "el", "la", "los", "las", "the", "de", "del", "casa", "super", "supermercado", "panaderia", "pago", "compra", "paypal", "sumup", "zettle", "sq", "pos", "tpv"]);

export type Rule = { merchant: string; category: string };

/**
 * Busca la categoría aprendida para un comercio. Por orden:
 * 1) mismo nombre; 2) la regla es el principio del nombre ("mercadona" ⊂ "mercadona valencia");
 * 3) el nombre es el principio de la regla; 4) misma primera palabra, si es distintiva.
 */
export function findRule<R extends Rule>(rules: R[], merchant: string): R | null {
  const key = normalizeMerchant(merchant);
  if (!key) return null;
  const startsWith = (a: string, b: string) => a === b || a.startsWith(b + " ");
  const exact = rules.find((r) => r.merchant === key);
  if (exact) return exact;
  const prefix = rules
    .filter((r) => startsWith(key, r.merchant) || startsWith(r.merchant, key))
    .sort((a, b) => b.merchant.length - a.merchant.length)[0];
  if (prefix) return prefix;
  const first = key.split(" ")[0];
  if (first.length >= 4 && !GENERIC.has(first)) {
    return rules.find((r) => r.merchant.split(" ")[0] === first) ?? null;
  }
  return null;
}

// Comercios conocidos que se clasifican solos desde el primer día. Lo que
// aprendas tú (al clasificar un pago) siempre tiene prioridad sobre esta lista.
const KNOWN: Record<string, string[]> = {
  alimentacion: ["mercadona", "carrefour", "lidl", "aldi", "dia", "eroski", "alcampo", "hipercor", "consum", "bonpreu", "caprabo", "condis", "ahorramas", "gadis", "froiz", "masymas", "spar", "coviran", "simply", "family cash", "supercor", "bm supermercados", "el corte ingles supermercado", "glovo", "just eat", "uber eats", "deliveroo"],
  transporte: ["repsol", "cepsa", "moeve", "galp", "bp", "shell", "petronor", "ballenoil", "plenoil", "renfe", "ouigo", "iryo", "alsa", "cabify", "uber", "bolt", "freenow", "free now", "emt", "metro", "tmb", "parking", "empark", "telpark", "saba", "autopista", "via t", "blablacar"],
  suscripciones: ["netflix", "spotify", "hbo", "max", "disney", "amazon prime", "prime video", "apple com bill", "apple com", "itunes", "google", "youtube", "dazn", "movistar", "filmin", "icloud", "chatgpt", "openai", "anthropic", "claude", "microsoft", "adobe", "audible", "kindle"],
  viajes: ["ryanair", "vueling", "iberia", "air europa", "easyjet", "binter", "volotea", "booking", "airbnb", "expedia", "edreams", "trainline", "nh hotels", "melia", "hotel"],
  ocio: ["cines", "cinesa", "yelmo", "kinepolis", "steam", "playstation", "nintendo", "xbox", "ticketmaster", "entradas", "fever", "decathlon"],
  seguros: ["mapfre", "mutua madrilena", "linea directa", "axa", "allianz", "generali", "sanitas", "adeslas", "dkv", "asisa"],
  vivienda: ["iberdrola", "endesa", "naturgy", "holaluz", "totalenergies", "canal de isabel", "aguas de", "ikea", "leroy merlin", "bricomart", "brico depot"],
};

export const KNOWN_RULES: Rule[] = Object.entries(KNOWN).flatMap(([category, names]) =>
  names.map((n) => ({ merchant: normalizeMerchant(n), category })),
);

/** Categoría para un comercio: primero lo aprendido, luego la lista de conocidos. */
export function categorize(learned: Rule[], merchant: string | null): { category: string; learned: boolean } | null {
  if (!merchant) return null;
  const mine = findRule(learned, merchant);
  if (mine) return { category: mine.category, learned: true };
  const known = findRule(KNOWN_RULES, merchant);
  return known ? { category: known.category, learned: false } : null;
}

/** Nombre bonito para mostrar: "MERCADONA VALENCIA" → "Mercadona Valencia". */
export function prettyMerchant(raw: string): string {
  const s = raw.trim();
  if (s !== s.toUpperCase()) return s; // ya viene con mayúsculas y minúsculas
  return s.toLowerCase().replace(/(^|[\s\-/&])([a-zà-ÿ])/g, (_, p, c) => p + c.toUpperCase());
}

// ─────────────────────────── resumen del mes ───────────────────────────

export type SpendItem = {
  amount: number | string;
  category: string;
  recurrence: string;
  startDate: Date | string;
  pending?: boolean;
};

export type CategorySpend = { category: string; spent: number; planned: number; count: number };

export type MonthSummary = {
  month: string; // "2026-12"
  spent: number; // gastos reales del mes (pagos con tarjeta + gastos puntuales)
  pendingCount: number;
  pendingAmount: number;
  categories: CategorySpend[]; // ordenadas por gastado (desc)
};

export const monthKey = (d: Date | string) => new Date(d).toISOString().slice(0, 7);

/**
 * Gastado en el mes por categoría frente a lo previsto.
 * - Gastado: gastos puntuales (ONE_TIME) con fecha dentro del mes, incluidos los
 *   pagos con tarjeta. Los que aún no tienen categoría se cuentan aparte.
 * - Previsto: los gastos recurrentes de esa categoría pasados a mes (los anuales /12).
 */
export function monthlySpending(items: SpendItem[], month: string): MonthSummary {
  const byCat = new Map<string, CategorySpend>();
  const row = (category: string) => {
    let r = byCat.get(category);
    if (!r) byCat.set(category, (r = { category, spent: 0, planned: 0, count: 0 }));
    return r;
  };
  let spent = 0;
  let pendingCount = 0;
  let pendingAmount = 0;

  for (const i of items) {
    const amount = Number(i.amount);
    if (i.recurrence === "MONTHLY") row(i.category).planned += amount;
    else if (i.recurrence === "ANNUAL") row(i.category).planned += amount / 12;
    else if (monthKey(i.startDate) === month) {
      spent += amount;
      if (i.pending) {
        pendingCount += 1;
        pendingAmount += amount;
      } else {
        const r = row(i.category);
        r.spent += amount;
        r.count += 1;
      }
    }
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    month,
    spent: round(spent),
    pendingCount,
    pendingAmount: round(pendingAmount),
    categories: [...byCat.values()]
      .filter((r) => r.spent > 0)
      .map((r) => ({ ...r, spent: round(r.spent), planned: round(r.planned) }))
      .sort((a, b) => b.spent - a.spent),
  };
}
