/**
 * Cliente mínimo de EODHD (https://eodhd.com) para precios de cierre.
 *
 * Plan gratuito: 20 consultas al día, cierres diarios de cualquier valor
 * (último año). Cada llamada de este archivo gasta 1 consulta. Los símbolos se
 * escriben CÓDIGO.BOLSA, p. ej. "VWCE.XETRA" o "SXR8.XETRA".
 *
 * La clave se lee de la variable de entorno EODHD_API_KEY.
 */

const BASE = "https://eodhd.com/api";

export class PriceProviderError extends Error {
  constructor(
    message: string,
    public readonly code: "NO_KEY" | "AUTH_OR_LIMIT" | "NOT_FOUND" | "NETWORK" | "BAD_RESPONSE",
  ) {
    super(message);
  }
}

export function hasPriceProvider(): boolean {
  return Boolean(process.env.EODHD_API_KEY);
}

function apiKey(): string {
  const key = process.env.EODHD_API_KEY;
  if (!key) {
    throw new PriceProviderError(
      "Falta configurar la clave de precios (EODHD_API_KEY) en Vercel.",
      "NO_KEY",
    );
  }
  return key;
}

/** Solo letras, números, punto, guion y guion bajo: evita inyectar rutas en la URL. */
export function isValidSymbol(symbol: string): boolean {
  return /^[A-Za-z0-9_\-]{1,20}\.[A-Za-z0-9_\-]{1,12}$/.test(symbol);
}

async function call(path: string, params: Record<string, string>): Promise<unknown> {
  const url = new URL(`${BASE}${path}`);
  url.searchParams.set("api_token", apiKey());
  url.searchParams.set("fmt", "json");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new PriceProviderError("No se pudo conectar con el servicio de precios.", "NETWORK");
  }
  if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 429) {
    throw new PriceProviderError(
      "El servicio de precios rechazó la consulta: clave no válida o límite diario de 20 consultas alcanzado.",
      "AUTH_OR_LIMIT",
    );
  }
  if (res.status === 404) throw new PriceProviderError("Símbolo no encontrado en el servicio de precios.", "NOT_FOUND");
  if (!res.ok) throw new PriceProviderError(`El servicio de precios respondió con un error (${res.status}).`, "BAD_RESPONSE");

  try {
    return await res.json();
  } catch {
    throw new PriceProviderError("Respuesta no válida del servicio de precios.", "BAD_RESPONSE");
  }
}

export interface Quote {
  close: number;
  date: string; // YYYY-MM-DD, día de bolsa del cierre
}

/** Último precio de cierre disponible (mira hasta 14 días atrás por festivos). */
export async function fetchLastClose(symbol: string, today = new Date()): Promise<Quote> {
  if (!isValidSymbol(symbol)) throw new PriceProviderError("Símbolo con formato no válido (ej. VWCE.XETRA).", "NOT_FOUND");
  const from = new Date(today.getTime() - 14 * 86_400_000).toISOString().slice(0, 10);
  const data = await call(`/eod/${encodeURIComponent(symbol)}`, { from, order: "d" });
  if (!Array.isArray(data) || data.length === 0) {
    throw new PriceProviderError("No hay cierres recientes para este símbolo.", "NOT_FOUND");
  }
  const last = data[0] as { date?: string; close?: number };
  const close = Number(last.close);
  if (!last.date || !(close > 0)) throw new PriceProviderError("Respuesta no válida del servicio de precios.", "BAD_RESPONSE");
  return { close, date: last.date };
}

export interface SearchResult {
  symbol: string; // CÓDIGO.BOLSA, listo para guardar
  name: string;
  exchange: string;
  type: string;
  currency: string;
  country: string;
  previousClose: number | null;
  previousCloseDate: string | null;
}

/** Busca por nombre, ticker o ISIN. Los resultados en EUR van primero. */
export async function searchSymbols(query: string): Promise<SearchResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const data = await call(`/search/${encodeURIComponent(q)}`, { limit: "15" });
  if (!Array.isArray(data)) return [];
  const results = data
    .map((r: any): SearchResult => ({
      symbol: `${r.Code}.${r.Exchange}`,
      name: String(r.Name ?? ""),
      exchange: String(r.Exchange ?? ""),
      type: String(r.Type ?? ""),
      currency: String(r.Currency ?? ""),
      country: String(r.Country ?? ""),
      previousClose: r.previousClose != null ? Number(r.previousClose) : null,
      previousCloseDate: r.previousCloseDate ?? null,
    }))
    .filter((r) => isValidSymbol(r.symbol));
  // EUR primero (la app trabaja en euros) y, dentro, XETRA primero (la principal bolsa europea de ETF)
  const score = (r: SearchResult) => (r.currency === "EUR" ? 0 : 2) + (r.exchange === "XETRA" ? 0 : 1);
  return results.sort((a, b) => score(a) - score(b));
}
