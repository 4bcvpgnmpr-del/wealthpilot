/**
 * Lector del CSV oficial de Trade Republic ("Exportar transacciones").
 *
 * Función pura: recibe el texto del archivo y devuelve las compras importables.
 * Se ejecuta en el navegador: el archivo (con nombre, IBAN, pagos con tarjeta…)
 * nunca se envía al servidor; solo las compras que el usuario confirma.
 *
 * Columnas usadas: datetime, date, category, type, name, symbol (ISIN), shares,
 * price, amount (negativo en compras), fee, currency, transaction_id.
 */

export interface TrTrade {
  externalId: string; // transaction_id de Trade Republic (único)
  datetime: string; // ISO
  date: string; // YYYY-MM-DD
  side: "BUY" | "SELL";
  isin: string;
  name: string;
  shares: number;
  price: number; // por participación
  amount: number; // € pagados (sin signo)
  fee: number; // comisión (sin signo)
  savingsPlan: boolean;
}

export interface TrParseResult {
  trades: TrTrade[];
  ignored: number; // filas que no son compras/ventas (recargas, pagos, intereses…)
  warnings: string[];
}

const REQUIRED = ["datetime", "category", "type", "symbol", "shares", "price", "amount", "transaction_id"];

/** CSV estándar (RFC 4180): comas, comillas dobles, comillas escapadas "" y saltos dentro de comillas. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^﻿/, ""); // BOM
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const num = (s: string | undefined) => (s === undefined || s.trim() === "" ? NaN : Number(s));

export function parseTradeRepublicCsv(text: string): TrParseResult {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new Error("El archivo está vacío.");
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length > 0) {
    throw new Error(
      `No parece el CSV de transacciones de Trade Republic (faltan columnas: ${missing.join(", ")}). Expórtalo desde la app de Trade Republic.`,
    );
  }
  const col = (r: string[], name: string) => r[header.indexOf(name)] ?? "";

  const trades: TrTrade[] = [];
  const warnings: string[] = [];
  let ignored = 0;
  const seen = new Set<string>();

  for (const r of rows.slice(1)) {
    const category = col(r, "category").toUpperCase();
    const type = col(r, "type").toUpperCase();
    if (category !== "TRADING" || (type !== "BUY" && type !== "SELL")) {
      ignored++;
      continue;
    }
    const externalId = col(r, "transaction_id").trim();
    const isin = col(r, "symbol").trim().toUpperCase();
    const shares = num(col(r, "shares"));
    const price = num(col(r, "price"));
    const amount = Math.abs(num(col(r, "amount")));
    const feeRaw = num(col(r, "fee"));
    const fee = Number.isFinite(feeRaw) ? Math.abs(feeRaw) : 0;
    const currency = col(r, "currency").toUpperCase() || "EUR";
    const description = col(r, "description");

    if (!externalId || seen.has(externalId)) continue;
    if (!ISIN.test(isin) || !(shares > 0) || !(amount > 0)) {
      warnings.push(`Operación ${externalId.slice(0, 8)}… con datos incompletos: no se importa.`);
      continue;
    }
    if (currency !== "EUR") {
      warnings.push(`${col(r, "name") || isin}: operación en ${currency}, no se importa (la app trabaja en euros).`);
      continue;
    }
    seen.add(externalId);
    const datetime = col(r, "datetime");
    trades.push({
      externalId,
      datetime,
      date: col(r, "date") || datetime.slice(0, 10),
      side: type as "BUY" | "SELL",
      isin,
      name: col(r, "name") || isin,
      shares,
      price: price > 0 ? price : amount / shares,
      amount: Math.round(amount * 100) / 100,
      fee: Math.round(fee * 100) / 100,
      savingsPlan: /savings plan|plan de inversi/i.test(description),
    });
  }

  trades.sort((a, b) => a.datetime.localeCompare(b.datetime));
  return { trades, ignored, warnings };
}
