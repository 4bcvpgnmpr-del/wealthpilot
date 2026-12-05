"use client";

import { useState } from "react";
import { clsx } from "clsx";
import { basketWeights } from "@/lib/finance-engine/basket";
import {
  apiError,
  formatEUR,
  formatShortDate,
  formatUnits,
  normalizeInvestment,
  type Component,
  type Investment,
} from "@/lib/investments/client";

type Draft = { name: string; quoteSymbol: string; mode: "statement" | "units"; balance: string; nav: string; units: string };

const emptyDraft = (): Draft => ({ name: "", quoteSymbol: "", mode: "statement", balance: "", nav: "", units: "" });

/** Admite "1.733,09", "1733,09" y "1733.09". */
const num = (s: string) => {
  const t = s.trim();
  return Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
};
const numPlain = num;

/** Convierte el borrador en body de la API (participaciones exactas = saldo ÷ VL). */
function draftToBody(d: Draft): { error: string } | { body: Record<string, unknown> } {
  if (!d.name.trim()) return { error: "Ponle nombre al fondo (como aparece en el extracto)." };
  let units: number;
  let price: number | null = null;
  if (d.mode === "statement") {
    const balance = num(d.balance);
    const nav = num(d.nav);
    if (!(balance >= 0) || d.balance === "") return { error: "Introduce el saldo del fondo en el extracto." };
    if (!(nav > 0)) return { error: "Introduce el valor liquidativo (VL) del extracto." };
    units = balance / nav;
    price = nav;
  } else {
    units = numPlain(d.units);
    if (!(units >= 0) || d.units === "") return { error: "Introduce las participaciones." };
  }
  return {
    body: {
      name: d.name.trim(),
      quoteSymbol: d.quoteSymbol.trim() || null,
      units: Math.round(units * 1e8) / 1e8,
      ...(price ? { price } : {}),
    },
  };
}

function ComponentForm({
  draft,
  setDraft,
  onSubmit,
  onCancel,
  saving,
  error,
  submitLabel,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
  saving: boolean;
  error: string | null;
  submitLabel: string;
}) {
  const set = (p: Partial<Draft>) => setDraft({ ...draft, ...p });
  return (
    <form onSubmit={onSubmit} className="rounded-lg bg-white dark:bg-ink-900 border border-mist-200 dark:border-ink-700 p-3 space-y-2.5">
      <div className="grid sm:grid-cols-2 gap-2">
        <div>
          <label className="field-label">Nombre del fondo</label>
          <input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="JPM GLOBAL SELECT EQUITY A (EUR)" className="field-input" />
        </div>
        <div>
          <label className="field-label">Símbolo de cotización</label>
          <input
            value={draft.quoteSymbol}
            onChange={(e) => set({ quoteSymbol: e.target.value.toUpperCase() })}
            placeholder="LU0157178582.EUFUND"
            className="field-input mono-data"
          />
        </div>
      </div>
      <p className="text-[11px] text-ink-600 dark:text-mist-400">
        Para fondos, el símbolo es el <strong>ISIN</strong> seguido de <span className="mono-data">.EUFUND</span>. Sin símbolo, el fondo se queda con el precio que le des.
      </p>

      <div role="radiogroup" className="flex gap-1 p-0.5 rounded-md bg-mist-100 dark:bg-ink-800 w-fit text-xs">
        {(
          [
            ["statement", "Con el extracto (saldo y VL)"],
            ["units", "Participaciones exactas"],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={draft.mode === m}
            onClick={() => set({ mode: m })}
            className={clsx("px-2.5 py-1 rounded", draft.mode === m ? "bg-white dark:bg-ink-700 shadow-sm font-medium" : "text-ink-600 dark:text-mist-400")}
          >
            {label}
          </button>
        ))}
      </div>

      {draft.mode === "statement" ? (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="field-label">Saldo actual (€)</label>
            <input inputMode="decimal" value={draft.balance} onChange={(e) => set({ balance: e.target.value })} placeholder="273,59" className="field-input" />
          </div>
          <div>
            <label className="field-label">VL (€)</label>
            <input inputMode="decimal" value={draft.nav} onChange={(e) => set({ nav: e.target.value })} placeholder="282,46" className="field-input" />
          </div>
          {num(draft.balance) >= 0 && num(draft.nav) > 0 && (
            <p className="col-span-2 text-[11px] text-ink-600 dark:text-mist-400">
              = <span className="mono-data">{formatUnits(num(draft.balance) / num(draft.nav))}</span> participaciones (exactas: el extracto las redondea)
            </p>
          )}
        </div>
      ) : (
        <div className="w-48">
          <label className="field-label">Participaciones</label>
          <input inputMode="decimal" value={draft.units} onChange={(e) => set({ units: e.target.value })} placeholder="0,96859729" className="field-input" />
        </div>
      )}

      {error && <p className="text-xs text-signal-red">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={saving} className="btn-primary !py-1.5 !px-3 text-xs">
          {saving ? "Guardando…" : submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="px-3 text-xs text-ink-600 dark:text-mist-400 hover:text-ink-900 dark:hover:text-mist-100">
          Cancelar
        </button>
      </div>
    </form>
  );
}

/** Composición de una cartera de fondos: valor, peso y estado de precio de cada fondo. */
export function BasketPanel({ inv, onChanged }: { inv: Investment; onChanged: (inv: Investment) => void }) {
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const comps = inv.components;
  const weights = basketWeights(comps.map((c) => ({ id: c.id, units: Number(c.units), price: c.price != null ? Number(c.price) : null })));

  function startAdd() {
    setEditingId(null);
    setDraft(emptyDraft());
    setError(null);
    setAdding(true);
  }

  function startEdit(c: Component) {
    setAdding(false);
    setEditingId(c.id);
    setDraft({
      name: c.name,
      quoteSymbol: c.quoteSymbol ?? "",
      mode: "statement",
      balance: "",
      nav: c.price ? String(Number(c.price)) : "",
      units: String(Number(c.units)),
    });
    setError(null);
  }

  function close() {
    setAdding(false);
    setEditingId(null);
    setError(null);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const r = draftToBody(draft);
    if ("error" in r) return setError(r.error);
    setSaving(true);
    setError(null);
    const res = await fetch(editingId ? `/api/investments/${inv.id}/components/${editingId}` : `/api/investments/${inv.id}/components`, {
      method: editingId ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(r.body),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setSaving(false);
    if (!res?.ok) return setError(apiError(data, "No se pudo guardar el fondo."));
    onChanged(normalizeInvestment(data));
    close();
  }

  async function remove(c: Component) {
    if (!window.confirm(`¿Quitar "${c.name}" de la cartera? Su valor dejará de sumar.`)) return;
    const res = await fetch(`/api/investments/${inv.id}/components/${c.id}`, { method: "DELETE" }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) return setError(apiError(data, "No se pudo quitar el fondo."));
    onChanged(normalizeInvestment(data.investment));
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs font-medium">Fondos de la cartera</p>
        {!adding && !editingId && (
          <button onClick={startAdd} className="text-xs font-medium text-wealth-500 hover:underline inline-flex items-center gap-1">
            <i className="ti ti-plus text-sm" aria-hidden="true" />
            Añadir fondo
          </button>
        )}
      </div>

      {comps.length === 0 && !adding && (
        <p className="text-xs text-ink-600 dark:text-mist-400">
          Añade los fondos de tu extracto (nombre, ISIN, saldo y valor liquidativo). Desde ese momento el valor de la cartera se calcula solo cada día.
        </p>
      )}

      {comps.length > 0 && (
        <ul className="divide-y divide-mist-200 dark:divide-ink-700">
          {comps.map((c) =>
            editingId === c.id ? (
              <li key={c.id} className="py-2">
                <ComponentForm
                  draft={draft}
                  setDraft={setDraft}
                  onSubmit={save}
                  onCancel={close}
                  saving={saving}
                  error={error}
                  submitLabel="Guardar fondo"
                />
              </li>
            ) : (
              <li key={c.id} className="py-2 flex items-center gap-3 text-xs">
                <span className="w-10 shrink-0 text-right mono-data text-ink-600 dark:text-mist-400">{Math.round(weights[c.id] ?? 0)}%</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ink-900 dark:text-mist-100">{c.name}</span>
                  <span className="block text-[11px] text-ink-600 dark:text-mist-400 truncate">
                    {formatUnits(Number(c.units))} uds
                    {c.price ? ` × ${formatEUR(Number(c.price))}` : " · sin precio"}
                    {c.priceError ? (
                      <span className="text-signal-amber" title={c.priceError}>
                        {" "}
                        · <i className="ti ti-alert-triangle text-[12px]" aria-hidden="true" /> precio no automático
                      </span>
                    ) : c.priceDate ? (
                      ` · ${formatShortDate(c.priceDate)}`
                    ) : (
                      ""
                    )}
                  </span>
                </span>
                <span className="mono-data shrink-0">{c.price ? formatEUR(Number(c.units) * Number(c.price)) : "—"}</span>
                <span className="flex shrink-0">
                  <button
                    onClick={() => startEdit(c)}
                    aria-label={`Ajustar ${c.name}`}
                    className="h-7 w-7 flex items-center justify-center rounded-md text-mist-400 hover:text-wealth-500 hover:bg-white dark:hover:bg-ink-900"
                  >
                    <i className="ti ti-pencil text-sm" aria-hidden="true" />
                  </button>
                  <button
                    onClick={() => remove(c)}
                    aria-label={`Quitar ${c.name}`}
                    className="h-7 w-7 flex items-center justify-center rounded-md text-mist-400 hover:text-signal-red hover:bg-white dark:hover:bg-ink-900"
                  >
                    <i className="ti ti-trash text-sm" aria-hidden="true" />
                  </button>
                </span>
              </li>
            ),
          )}
        </ul>
      )}

      {adding && (
        <ComponentForm draft={draft} setDraft={setDraft} onSubmit={save} onCancel={close} saving={saving} error={error} submitLabel="Añadir fondo" />
      )}
      {!adding && !editingId && error && <p className="text-xs text-signal-red">{error}</p>}

      {comps.length > 0 && (
        <p className="text-[11px] text-ink-600 dark:text-mist-400">
          Cuando te llegue un extracto nuevo, pulsa el lápiz de cada fondo y escribe su saldo y VL: así las participaciones quedan exactas (las comisiones de la entidad las van reduciendo poco a poco).
        </p>
      )}
    </div>
  );
}
