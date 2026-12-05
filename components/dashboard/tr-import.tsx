"use client";

import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { parseTradeRepublicCsv, type TrTrade } from "@/lib/importers/trade-republic";
import { apiError, formatEUR, formatShortDate, normalizeInvestment, type Investment } from "@/lib/investments/client";

type Group = { isin: string; name: string; trades: TrTrade[] };

/** Parecido entre el nombre del broker y el de la inversión (palabras en común). */
function similarity(a: string, b: string) {
  const words = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .split(/[^a-z0-9&]+/)
        .filter((w) => w.length > 1 && !["usd", "eur", "acc", "etf", "ucits", "plc", "the", "fund"].includes(w)),
    );
  const A = words(a);
  const B = words(b);
  let common = 0;
  A.forEach((w) => B.has(w) && common++);
  return common / Math.max(1, Math.min(A.size, B.size));
}

function guessTarget(group: Group, candidates: Investment[]): string {
  const byIsin = candidates.find((i) => i.isin === group.isin);
  if (byIsin) return byIsin.id;
  const scored = candidates
    .map((i) => ({ id: i.id, s: similarity(group.name, i.name) }))
    .sort((a, b) => b.s - a.s);
  return scored[0] && scored[0].s >= 0.5 ? scored[0].id : "";
}

/** Fecha de alta: lo comprado antes ya está incluido en las participaciones que se introdujeron. */
const beforeBaseline = (t: TrTrade, inv: Investment | undefined) =>
  Boolean(inv?.createdAt && t.datetime && t.datetime < inv.createdAt);

export function TradeRepublicImport({
  investments,
  onImported,
  onClose,
}: {
  investments: Investment[];
  onImported: (inv: Investment) => void;
  onClose: () => void;
}) {
  const candidates = investments.filter((i) => i.valuation === "UNITS");
  const [fileName, setFileName] = useState<string | null>(null);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [meta, setMeta] = useState<{ ignored: number; warnings: string[] }>({ ignored: 0, warnings: [] });
  const [target, setTarget] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function onFile(file: File | undefined) {
    setError(null);
    setResult(null);
    setGroups(null);
    if (!file) return;
    setFileName(file.name);
    try {
      // Se lee aquí, en el navegador: el archivo no se envía a ningún servidor
      const parsed = parseTradeRepublicCsv(await file.text());
      const map = new Map<string, Group>();
      for (const t of parsed.trades) {
        const g = map.get(t.isin) ?? { isin: t.isin, name: t.name, trades: [] };
        g.trades.push(t);
        map.set(t.isin, g);
      }
      const gs = [...map.values()];
      const tgt: Record<string, string> = {};
      const sel: Record<string, boolean> = {};
      for (const g of gs) {
        tgt[g.isin] = guessTarget(g, candidates);
        const inv = candidates.find((i) => i.id === tgt[g.isin]);
        for (const t of g.trades) sel[t.externalId] = t.side === "BUY" && !beforeBaseline(t, inv);
      }
      setGroups(gs);
      setTarget(tgt);
      setSelected(sel);
      setMeta({ ignored: parsed.ignored, warnings: parsed.warnings });
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo leer el archivo.");
    }
  }

  function changeTarget(isin: string, invId: string) {
    setTarget((t) => ({ ...t, [isin]: invId }));
    const g = groups?.find((x) => x.isin === isin);
    const inv = candidates.find((i) => i.id === invId);
    if (g) {
      setSelected((s) => {
        const next = { ...s };
        for (const t of g.trades) next[t.externalId] = Boolean(invId) && t.side === "BUY" && !beforeBaseline(t, inv);
        return next;
      });
    }
  }

  const toImport = useMemo(
    () =>
      (groups ?? [])
        .filter((g) => target[g.isin])
        .map((g) => ({ g, trades: g.trades.filter((t) => t.side === "BUY" && selected[t.externalId]) }))
        .filter((x) => x.trades.length > 0),
    [groups, target, selected],
  );
  const total = toImport.reduce((n, x) => n + x.trades.length, 0);

  async function doImport() {
    setBusy(true);
    setError(null);
    let imported = 0;
    let duplicates = 0;
    let replaced = 0;
    for (const { g, trades } of toImport) {
      const res = await fetch(`/api/investments/${target[g.isin]}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isin: g.isin,
          trades: trades.map((t) => ({
            externalId: t.externalId,
            date: t.date,
            amount: Math.round((t.amount + t.fee) * 100) / 100, // lo que salió de tu cuenta, comisión incluida
            units: t.shares,
            price: t.price,
          })),
        }),
      }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (!res?.ok) {
        setBusy(false);
        return setError(apiError(data, `No se pudo importar ${g.name}.`));
      }
      imported += data.imported;
      duplicates += data.duplicates;
      replaced += data.replacedAutomatic;
      onImported(normalizeInvestment(data.investment));
    }
    setBusy(false);
    const parts = [`${imported} ${imported === 1 ? "compra importada" : "compras importadas"}`];
    if (replaced) parts.push(`${replaced} ${replaced === 1 ? "estimación automática sustituida" : "estimaciones automáticas sustituidas"} por la compra real`);
    if (duplicates) parts.push(`${duplicates} ya ${duplicates === 1 ? "estaba importada" : "estaban importadas"}`);
    setResult(parts.join(" · ") + ".");
    setGroups(null);
    setFileName(null);
  }

  return (
    <div className="card p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Importar de Trade Republic</p>
          <p className="text-xs text-ink-600 dark:text-mist-400 mt-1 max-w-xl">
            En la app de Trade Republic, exporta tus transacciones en <strong>CSV</strong> y súbelo aquí. Se lee en tu navegador: solo se
            guardan las compras que confirmes, con sus participaciones exactas. Puedes subir el mismo archivo varias veces: lo ya importado
            se salta.
          </p>
        </div>
        <button onClick={onClose} aria-label="Cerrar importación" className="text-mist-400 hover:text-ink-900 dark:hover:text-mist-100">
          <i className="ti ti-x text-lg" aria-hidden="true" />
        </button>
      </div>

      <label className="flex items-center gap-3 rounded-lg border border-dashed border-mist-300 dark:border-ink-600 p-4 cursor-pointer hover:border-wealth-400">
        <i className="ti ti-file-upload text-2xl text-wealth-500" aria-hidden="true" />
        <span className="text-sm">
          {fileName ? <span className="mono-data">{fileName}</span> : "Elegir el archivo CSV…"}
          <span className="block text-[11px] text-ink-600 dark:text-mist-400">transactions_AAAA-MM-DD_AAAA-MM-DD.csv</span>
        </span>
        <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
      </label>

      {error && <p className="text-xs text-signal-red">{error}</p>}
      {result && (
        <p role="status" className="text-xs text-wealth-500 flex items-center gap-1.5">
          <i className="ti ti-circle-check text-sm" aria-hidden="true" />
          {result}
        </p>
      )}

      {groups && groups.length === 0 && (
        <p className="text-xs text-ink-600 dark:text-mist-400">El archivo no tiene compras ni ventas ({meta.ignored} movimientos de efectivo ignorados).</p>
      )}

      {groups && groups.length > 0 && (
        <div className="space-y-4">
          <p className="text-[11px] text-ink-600 dark:text-mist-400">
            {meta.ignored} movimientos de efectivo (recargas, pagos con tarjeta, intereses…) no se importan.
          </p>
          {meta.warnings.map((w) => (
            <p key={w} className="text-[11px] text-signal-amber">{w}</p>
          ))}

          {groups.map((g) => {
            const inv = candidates.find((i) => i.id === target[g.isin]);
            return (
              <div key={g.isin} className="rounded-lg border border-mist-200 dark:border-ink-700 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 bg-mist-100 dark:bg-ink-800/60">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{g.name}</p>
                    <p className="text-[11px] mono-data text-ink-600 dark:text-mist-400">{g.isin}</p>
                  </div>
                  <label className="flex items-center gap-2 text-xs">
                    <span className="text-ink-600 dark:text-mist-400">Importar en</span>
                    <select value={target[g.isin] ?? ""} onChange={(e) => changeTarget(g.isin, e.target.value)} className="field-input !py-1.5 !w-auto text-xs">
                      <option value="">— No importar —</option>
                      {candidates.map((i) => (
                        <option key={i.id} value={i.id}>{i.name}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <ul className="divide-y divide-mist-100 dark:divide-ink-700">
                  {g.trades.map((t) => {
                    const old = beforeBaseline(t, inv);
                    const sell = t.side === "SELL";
                    return (
                      <li key={t.externalId} className={clsx("flex items-center gap-3 px-3 py-2 text-xs", (!inv || sell) && "opacity-50")}>
                        <input
                          type="checkbox"
                          checked={Boolean(selected[t.externalId])}
                          disabled={!inv || sell}
                          onChange={(e) => setSelected((s) => ({ ...s, [t.externalId]: e.target.checked }))}
                          aria-label={`Importar compra del ${t.date}`}
                          className="h-4 w-4 accent-wealth-500"
                        />
                        <span className="w-14 shrink-0 text-ink-600 dark:text-mist-400">{formatShortDate(`${t.date}T00:00:00Z`)}</span>
                        <span className="mono-data shrink-0">{formatEUR(t.amount + t.fee)}</span>
                        <span className="text-ink-600 dark:text-mist-400 min-w-0 truncate">
                          {t.shares.toLocaleString("es-ES", { maximumFractionDigits: 6 })} uds a {formatEUR(t.price)}
                          {t.fee > 0 ? ` · comisión ${formatEUR(t.fee)}` : ""}
                          {t.savingsPlan ? " · plan de inversión" : ""}
                        </span>
                        <span className="ml-auto shrink-0 text-[11px] text-ink-600 dark:text-mist-400">
                          {sell ? "Venta: aún no se importa" : old ? "Anterior al alta: ya incluida" : ""}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}

          <div className="flex flex-wrap items-center gap-3">
            <button onClick={doImport} disabled={busy || total === 0} className="btn-accent">
              {busy ? "Importando…" : `Importar ${total} ${total === 1 ? "compra" : "compras"}`}
            </button>
            <p className="text-[11px] text-ink-600 dark:text-mist-400 max-w-md">
              Las compras anteriores a cuando diste de alta la inversión vienen desmarcadas: ya están dentro de las participaciones que
              introdujiste. Márcalas solo si no lo estaban.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
