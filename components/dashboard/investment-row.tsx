"use client";

import { useState } from "react";
import { clsx } from "clsx";
import { BasketPanel } from "./basket-panel";
import { rateMayHaveChanged } from "@/lib/finance-engine/interest";
import {
  apiError,
  formatEUR,
  formatShortDate,
  formatUnits,
  FREQUENCY_LABEL,
  normalizeContribution,
  normalizeInvestment,
  type Contribution,
  type Investment,
} from "@/lib/investments/client";

const ACTION =
  "h-8 w-8 flex items-center justify-center rounded-md text-mist-400 transition-all hover:bg-mist-100 dark:hover:bg-ink-800 lg:opacity-60 lg:group-hover:opacity-100 focus:opacity-100";

/** Estado del precio/valor: de dónde sale y cuándo se actualizó. */
function PriceStatus({ inv }: { inv: Investment }) {
  if (inv.valuation === "INTEREST") {
    const rate = inv.interestRate != null ? Number(inv.interestRate).toLocaleString("es-ES", { maximumFractionDigits: 3 }) : "—";
    const check = rateMayHaveChanged(inv.rateSetAt ? new Date(inv.rateSetAt) : null, new Date());
    return check ? (
      <span className="inline-flex items-center gap-1 text-signal-amber">
        <i className="ti ti-calendar-exclamation text-[13px]" aria-hidden="true" />
        Interés {rate} % · nuevo trimestre: comprueba el tipo
      </span>
    ) : (
      <span className="inline-flex items-center gap-1">
        <i className="ti ti-percentage text-[13px] text-wealth-500" aria-hidden="true" />
        Interés {rate} % anual · calculado a diario
      </span>
    );
  }
  if (inv.valuation === "BASKET") {
    const n = inv.components.length;
    if (n === 0) {
      return (
        <span className="inline-flex items-center gap-1 text-signal-amber">
          <i className="ti ti-list-details text-[13px]" aria-hidden="true" />
          Añade sus fondos para que se valore sola
        </span>
      );
    }
    if (inv.priceError) {
      return (
        <span className="inline-flex items-center gap-1 text-signal-amber" title={inv.priceError}>
          <i className="ti ti-alert-triangle text-[13px]" aria-hidden="true" />
          {n} fondos · alguno sin precio automático
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1">
        <i className="ti ti-refresh text-[13px] text-wealth-500" aria-hidden="true" />
        Valor automático · {n} fondos{inv.priceUpdatedAt ? ` · ${formatShortDate(inv.priceUpdatedAt)}` : ""}
      </span>
    );
  }
  if (inv.valuation !== "VALUE" && inv.quoteSymbol && inv.priceError) {
    return (
      <span className="inline-flex items-center gap-1 text-signal-amber" title={inv.priceError}>
        <i className="ti ti-alert-triangle text-[13px]" aria-hidden="true" />
        Precio no actualizado · {inv.quoteSymbol}
      </span>
    );
  }
  if (inv.valuation !== "VALUE" && inv.quoteSymbol) {
    return (
      <span className="inline-flex items-center gap-1">
        <i className="ti ti-refresh text-[13px] text-wealth-500" aria-hidden="true" />
        Precio automático{inv.priceUpdatedAt ? ` · ${formatShortDate(inv.priceUpdatedAt)}` : ""}
      </span>
    );
  }
  const days = inv.priceUpdatedAt ? (Date.now() - Date.parse(inv.priceUpdatedAt)) / 86_400_000 : null;
  const stale = days !== null && days > 35;
  return (
    <span className={clsx("inline-flex items-center gap-1", stale && "text-signal-amber")}>
      <i className={clsx("ti text-[13px]", stale ? "ti-clock-exclamation" : "ti-pencil")} aria-hidden="true" />
      {inv.valuation === "VALUE" ? "Valor" : "Precio"} a mano
      {inv.priceUpdatedAt ? ` · ${formatShortDate(inv.priceUpdatedAt)}` : ""}
      {stale ? " · conviene actualizarlo" : ""}
    </span>
  );
}

export function InvestmentRow({
  inv,
  metrics,
  categoryLabel,
  categoryColor,
  icon,
  isEditing,
  onEdit,
  onDelete,
  onChanged,
}: {
  inv: Investment;
  metrics: { currentValue: number; costBasis: number; gainLoss: number; gainLossPct: number; weightPct: number };
  categoryLabel: string;
  categoryColor: string;
  icon: string;
  isEditing: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onChanged: (inv: Investment) => void;
}) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<Contribution[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [units, setUnits] = useState("");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBasket = inv.valuation === "BASKET";
  const isInterest = inv.valuation === "INTEREST";
  const isValue = inv.valuation === "VALUE" || isBasket || isInterest; // sin participaciones propias
  const canWithdraw = inv.valuation === "VALUE" || isInterest;
  const [kind, setKind] = useState<"CONTRIBUTION" | "WITHDRAWAL">("CONTRIBUTION");
  const withdrawing = canWithdraw && kind === "WITHDRAWAL";
  const qty = Number(inv.quantity);

  async function loadHistory() {
    setLoadError(null);
    const res = await fetch(`/api/investments/${inv.id}/contributions`).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) return setLoadError("No se pudo cargar el historial.");
    setHistory(data.map(normalizeContribution));
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && history === null) loadHistory();
  }

  async function addContribution(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const a = Number(amount.replace(",", "."));
    if (!(a > 0)) return setError("Introduce el importe aportado.");
    const u = units ? Number(units.replace(",", ".")) : null;
    if (u !== null && !(u > 0)) return setError("Las participaciones deben ser mayores que 0.");

    setSaving(true);
    const res = await fetch(`/api/investments/${inv.id}/contributions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: withdrawing ? "WITHDRAWAL" : "CONTRIBUTION", amount: a, units: withdrawing ? null : u, date: new Date(`${date}T12:00:00Z`).toISOString() }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setSaving(false);
    if (!res?.ok) return setError(apiError(data, "No se pudo guardar la aportación."));

    onChanged(normalizeInvestment(data.investment));
    setHistory((h) => [normalizeContribution(data.contribution), ...(h ?? [])].sort((x, y) => y.date.localeCompare(x.date)));
    setAmount("");
    setUnits("");
  }

  async function removeContribution(c: Contribution) {
    const what = c.type === "SELL" ? "el rescate" : "la aportación";
    if (!window.confirm(`¿Borrar ${what} de ${formatEUR(Number(c.amount))} del ${formatShortDate(c.date)}? Se deshará su efecto en la inversión.`)) return;
    const res = await fetch(`/api/investments/${inv.id}/contributions/${c.id}`, { method: "DELETE" }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) return setError(apiError(data, "No se pudo borrar la aportación."));
    onChanged(normalizeInvestment(data.investment));
    setHistory((h) => (h ?? []).filter((x) => x.id !== c.id));
  }

  const actions = (
    <>
      <button
        onClick={toggle}
        aria-expanded={open}
        aria-label={`Aportaciones de ${inv.name}`}
        className={clsx(
          "h-8 px-2.5 flex items-center gap-1 rounded-md text-xs font-medium border transition-colors",
          open
            ? "border-wealth-500 text-wealth-500 bg-wealth-100/60 dark:bg-wealth-500/10"
            : "border-mist-200 dark:border-ink-700 text-ink-700 dark:text-mist-300 hover:border-wealth-400 hover:text-wealth-500",
        )}
      >
        <i className={`ti ${isBasket ? "ti-list-details" : "ti-plus"} text-sm`} aria-hidden="true" />
        {isBasket ? "Fondos" : "Aportar"}
      </button>
      <button onClick={onEdit} aria-label={`Editar ${inv.name}`} className={clsx(ACTION, "hover:text-wealth-500", isEditing && "!opacity-100 text-wealth-500")}>
        <i className="ti ti-pencil text-base" aria-hidden="true" />
      </button>
      <button onClick={onDelete} aria-label={`Eliminar ${inv.name}`} className={clsx(ACTION, "hover:text-signal-red")}>
        <i className="ti ti-trash text-base" aria-hidden="true" />
      </button>
    </>
  );

  const totalContributed = (history ?? []).reduce((s, c) => s + (c.type === "SELL" ? -1 : 1) * Number(c.amount), 0);
  const year = new Date().getUTCFullYear();
  const withdrawalsThisYear = (history ?? []).filter((c) => c.type === "SELL" && new Date(c.date).getUTCFullYear() === year).length;

  return (
    <div className={clsx("transition-colors", isEditing && "bg-wealth-100/70 dark:bg-wealth-500/10")}>
      <div className="group p-4">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="h-9 w-9 shrink-0 flex items-center justify-center rounded-lg bg-mist-100 dark:bg-ink-800 text-lg">
            {icon}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium truncate">{inv.name}</p>
            <p className="text-xs text-ink-600 dark:text-mist-400 mt-0.5 flex items-center gap-1.5 truncate">
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${categoryColor}`} />
              <span className="truncate">
                {categoryLabel}
                {!isValue && ` · ${formatUnits(qty)} uds`} · peso {metrics.weightPct}%
              </span>
            </p>
          </div>
          <div className="text-right shrink-0">
            <p className="mono-data text-sm font-medium">{formatEUR(metrics.currentValue)}</p>
            <p className={`mono-data text-xs ${metrics.gainLoss >= 0 ? "text-wealth-500" : "text-signal-red"}`}>
              {metrics.gainLoss >= 0 ? "+" : ""}
              {metrics.gainLossPct}%
            </p>
          </div>
          <div className="hidden sm:flex items-center gap-1.5 shrink-0 ml-1">{actions}</div>
        </div>
        <div className="mt-1.5 sm:ml-12 flex items-center justify-between gap-2">
          <p className="text-[11px] text-ink-600 dark:text-mist-400 flex flex-wrap gap-x-3 gap-y-0.5 min-w-0">
            <PriceStatus inv={inv} />
            {inv.recurringAmount && inv.recurringFrequency && (
              <span className="inline-flex items-center gap-1">
                <i className="ti ti-repeat text-[13px]" aria-hidden="true" />
                {formatEUR(Number(inv.recurringAmount), 0)}/{FREQUENCY_LABEL[inv.recurringFrequency]}
                {inv.recurringNextDate && ` · próxima ${formatShortDate(inv.recurringNextDate)}`}
              </span>
            )}
          </p>
          <div className="flex sm:hidden items-center gap-1 shrink-0">{actions}</div>
        </div>
      </div>

      {open && (
        <div className="px-4 pb-4 -mt-1">
          <div className="rounded-lg bg-mist-100 dark:bg-ink-800/60 border border-mist-200 dark:border-ink-700 p-3.5 space-y-3">
            {isBasket && (
              <div className="pb-3 border-b border-mist-200 dark:border-ink-700">
                <BasketPanel inv={inv} onChanged={onChanged} />
              </div>
            )}
            {isBasket && <p className="text-xs font-medium">Aportaciones</p>}
            {canWithdraw && (
              <div role="radiogroup" className="flex gap-1 p-0.5 rounded-md bg-white dark:bg-ink-900 border border-mist-200 dark:border-ink-700 w-fit text-xs">
                {(
                  [
                    ["CONTRIBUTION", "Aportar", "ti-plus"],
                    ["WITHDRAWAL", "Rescatar", "ti-arrow-back-up"],
                  ] as const
                ).map(([k, label, icon]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    onClick={() => setKind(k)}
                    className={clsx(
                      "px-2.5 py-1 rounded inline-flex items-center gap-1",
                      kind === k ? "bg-mist-100 dark:bg-ink-700 font-medium" : "text-ink-600 dark:text-mist-400",
                    )}
                  >
                    <i className={`ti ${icon} text-[13px]`} aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </div>
            )}
            <form onSubmit={addContribution} className="flex flex-wrap items-end gap-2">
              <div className="w-28">
                <label className="field-label" htmlFor={`c-amount-${inv.id}`}>Importe (€)</label>
                <input id={`c-amount-${inv.id}`} type="number" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="10" className="field-input" />
              </div>
              {!isValue && (
                <div className="w-36">
                  <label className="field-label" htmlFor={`c-units-${inv.id}`}>Participaciones</label>
                  <input
                    id={`c-units-${inv.id}`}
                    type="number"
                    step="0.000001"
                    inputMode="decimal"
                    value={units}
                    onChange={(e) => setUnits(e.target.value)}
                    placeholder="Opcional"
                    className="field-input"
                  />
                </div>
              )}
              <div className="w-40">
                <label className="field-label" htmlFor={`c-date-${inv.id}`}>Fecha</label>
                <input id={`c-date-${inv.id}`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className="field-input" />
              </div>
              <button type="submit" disabled={saving} className="btn-primary !py-2">
                {saving ? "Guardando…" : withdrawing ? "Registrar rescate" : "Añadir aportación"}
              </button>
            </form>
            <p className="text-[11px] text-ink-600 dark:text-mist-400">
              {withdrawing
                ? `Se resta del saldo (vale ahora ${formatEUR(Number(inv.currentPrice))}).${isInterest ? " Revisa en tu contrato cuántos rescates al año permite." : ""}`
                : isInterest
                ? "Se suma al saldo y empieza a generar interés desde su fecha."
                : isBasket
                ? "Se reparte entre los fondos según su peso actual y se suma al total aportado."
                : isValue
                ? "Se suma al total aportado y al valor actual. Cuando tu entidad te dé el valor real, actualízalo con el lápiz."
                : `Si no indicas participaciones, se calculan con el precio actual (${formatEUR(Number(inv.currentPrice))}). Para que cuadre al céntimo, copia las de tu broker.`}
            </p>
            {error && <p className="text-xs text-signal-red">{error}</p>}

            <div>
              <div className="flex items-baseline justify-between mb-1.5">
                <p className="text-xs font-medium">{canWithdraw ? "Movimientos" : "Historial de aportaciones"}</p>
                {history && history.length > 0 && (
                  <p className="text-[11px] text-ink-600 dark:text-mist-400">
                    {canWithdraw && withdrawalsThisYear > 0 && `${withdrawalsThisYear} ${withdrawalsThisYear === 1 ? "rescate" : "rescates"} en ${year} · `}
                    {history.length} · neto <span className="mono-data">{formatEUR(totalContributed)}</span>
                  </p>
                )}
              </div>
              {loadError && <p className="text-xs text-signal-red">{loadError}</p>}
              {history === null && !loadError && <p className="text-xs text-ink-600 dark:text-mist-400">Cargando…</p>}
              {history && history.length === 0 && (
                <p className="text-xs text-ink-600 dark:text-mist-400">
                  Aún no has registrado aportaciones. Lo que ya tenías al crearla cuenta como punto de partida.
                </p>
              )}
              {history && history.length > 0 && (
                <ul className="max-h-60 overflow-y-auto divide-y divide-mist-200 dark:divide-ink-700">
                  {history.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-3 py-1.5 text-xs">
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="text-ink-600 dark:text-mist-400 w-14 shrink-0">{formatShortDate(c.date)}</span>
                        <span className={clsx("mono-data", c.type === "SELL" && "text-signal-red")}>
                          {c.type === "SELL" ? "−" : ""}
                          {formatEUR(Number(c.amount))}
                        </span>
                        {c.type === "SELL" && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-white dark:bg-ink-900 border border-mist-200 dark:border-ink-700 text-[10px] text-ink-600 dark:text-mist-400">
                            <i className="ti ti-arrow-back-up text-[11px]" aria-hidden="true" />
                            rescate
                          </span>
                        )}
                        {c.quantity && (
                          <span className="text-ink-600 dark:text-mist-400 truncate">
                            {formatUnits(Number(c.quantity))} uds{c.price ? ` a ${formatEUR(Number(c.price))}` : ""}
                          </span>
                        )}
                        {c.automatic && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-white dark:bg-ink-900 border border-mist-200 dark:border-ink-700 text-[10px] text-ink-600 dark:text-mist-400">
                            <i className="ti ti-repeat text-[11px]" aria-hidden="true" />
                            automática
                          </span>
                        )}
                      </span>
                      <button
                        onClick={() => removeContribution(c)}
                        aria-label={`Borrar aportación del ${formatShortDate(c.date)}`}
                        className="h-7 w-7 flex items-center justify-center rounded-md text-mist-400 hover:text-signal-red hover:bg-white dark:hover:bg-ink-900"
                      >
                        <i className="ti ti-trash text-sm" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
