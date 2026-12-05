"use client";

import { useState } from "react";
import { clsx } from "clsx";
import { INVESTMENT_CATEGORIES } from "@/lib/constants/investment-options";
import { INVESTMENT_CATEGORY_ICONS } from "@/lib/money/categories";
import { apiError, formatEUR, type Frequency, type Investment, type Valuation } from "@/lib/investments/client";
import { IconPicker } from "./icon-picker";

type SearchResult = {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
  currency: string;
  previousClose: number | null;
  previousCloseDate: string | null;
};

const today = () => new Date().toISOString().slice(0, 10);

export type FormState = {
  name: string;
  ticker: string;
  isin: string;
  category: string;
  icon: string | null;
  valuation: Valuation;
  quoteSymbol: string;
  quantity: string;
  purchasePrice: string;
  currentPrice: string;
  purchaseDate: string;
  recurring: boolean;
  recurringAmount: string;
  recurringFrequency: Frequency;
  recurringNextDate: string;
  // Interés garantizado
  interestRate: string;
  anchorValue: string; // saldo real conocido…
  anchorDate: string; // …y su fecha
  anchorTouched: boolean; // al editar, solo se envía si el usuario lo cambia
};

export const emptyForm = (): FormState => ({
  name: "",
  ticker: "",
  isin: "",
  category: "ETF",
  icon: null,
  valuation: "UNITS",
  quoteSymbol: "",
  quantity: "",
  purchasePrice: "",
  currentPrice: "",
  purchaseDate: today(),
  recurring: false,
  recurringAmount: "",
  recurringFrequency: "MONTHLY",
  recurringNextDate: today(),
  interestRate: "",
  anchorValue: "",
  anchorDate: today(),
  anchorTouched: true,
});

export function formFromInvestment(inv: Investment): FormState {
  return {
    name: inv.name,
    ticker: inv.ticker ?? "",
    isin: inv.isin ?? "",
    category: inv.category,
    icon: inv.icon,
    valuation: inv.valuation,
    quoteSymbol: inv.quoteSymbol ?? "",
    quantity: String(Number(inv.quantity)),
    purchasePrice: String(Number(inv.purchasePrice)),
    currentPrice: String(Number(inv.currentPrice)),
    purchaseDate: inv.purchaseDate.slice(0, 10),
    recurring: inv.recurringAmount != null,
    recurringAmount: inv.recurringAmount != null ? String(Number(inv.recurringAmount)) : "",
    recurringFrequency: inv.recurringFrequency ?? "MONTHLY",
    recurringNextDate: inv.recurringNextDate ? inv.recurringNextDate.slice(0, 10) : today(),
    interestRate: inv.interestRate != null ? String(Number(inv.interestRate)) : "",
    // Al editar, el saldo propuesto es el valor calculado de hoy; solo se guarda si lo cambias
    anchorValue: String(Number(inv.currentPrice)),
    anchorDate: today(),
    anchorTouched: inv.valuation !== "INTEREST",
  };
}

/** Valida el formulario y lo convierte en el body de la API. Devuelve un error legible o el body. */
export function formToBody(f: FormState): { error: string } | { body: Record<string, unknown> } {
  if (!f.name.trim()) return { error: "Ponle un nombre a esta inversión." };
  if (!f.purchaseDate) return { error: f.valuation === "VALUE" ? "Introduce la fecha de inicio." : "Introduce la fecha de compra." };

  const num = (s: string) => Number(s.replace(",", "."));
  let quantity: number, purchasePrice: number, currentPrice: number;

  let interest: Record<string, unknown> = {};
  if (f.valuation === "INTEREST") {
    const rate = num(f.interestRate);
    const anchor = num(f.anchorValue);
    purchasePrice = num(f.purchasePrice || "0");
    if (f.interestRate === "" || !Number.isFinite(rate) || rate < -5 || rate > 25) return { error: "Introduce el tipo de interés anual (p. ej. 1,3)." };
    if (f.anchorValue === "" || !(anchor >= 0)) return { error: "Introduce el saldo actual." };
    if (!f.anchorDate) return { error: "Indica la fecha de ese saldo." };
    if (!(purchasePrice >= 0)) return { error: "Introduce el total aportado hasta hoy." };
    quantity = 1;
    currentPrice = anchor; // lo recalcula el servidor con los intereses
    interest = {
      interestRate: rate,
      ...(f.anchorTouched
        ? { anchorValue: anchor, anchorDate: new Date(`${f.anchorDate}T00:00:00Z`).toISOString() }
        : {}),
    };
  } else if (f.valuation === "BASKET") {
    purchasePrice = num(f.purchasePrice || "0");
    if (!(purchasePrice >= 0)) return { error: "Introduce el total aportado hasta hoy." };
    quantity = 1;
    currentPrice = 0; // lo calcula el servidor con los fondos
  } else if (f.valuation === "VALUE") {
    purchasePrice = num(f.purchasePrice || "0");
    currentPrice = f.currentPrice === "" ? purchasePrice : num(f.currentPrice);
    quantity = 1;
    if (!(purchasePrice >= 0)) return { error: "Introduce el total aportado hasta hoy." };
    if (!(currentPrice >= 0)) return { error: "Introduce el valor actual." };
  } else {
    quantity = num(f.quantity);
    purchasePrice = num(f.purchasePrice);
    currentPrice = f.currentPrice === "" ? 0 : num(f.currentPrice);
    if (!(quantity > 0)) return { error: "Introduce cuántas participaciones tienes (mayor que 0)." };
    if (f.purchasePrice === "" || !(purchasePrice >= 0)) return { error: "Introduce el precio medio de compra." };
    if (!f.quoteSymbol && !(currentPrice > 0)) return { error: "Introduce el precio actual, o elige un símbolo para que se actualice solo." };
  }

  let recurring: Record<string, unknown> = { recurringAmount: null, recurringFrequency: null, recurringNextDate: null };
  if (f.recurring) {
    const amount = num(f.recurringAmount);
    if (!(amount > 0)) return { error: "Introduce el importe de la aportación periódica." };
    if (!f.recurringNextDate) return { error: "Indica la fecha de la próxima aportación periódica." };
    recurring = {
      recurringAmount: amount,
      recurringFrequency: f.recurringFrequency,
      recurringNextDate: new Date(`${f.recurringNextDate}T00:00:00Z`).toISOString(),
    };
  }

  return {
    body: {
      name: f.name.trim(),
      ticker: f.ticker.trim() || null,
      isin: f.isin.trim() || null,
      category: f.category,
      icon: f.icon,
      valuation: f.valuation,
      quoteSymbol: f.valuation === "UNITS" && f.quoteSymbol.trim() ? f.quoteSymbol.trim() : null,
      quantity,
      purchasePrice,
      currentPrice,
      purchaseDate: new Date(`${f.purchaseDate}T00:00:00Z`).toISOString(),
      ...recurring,
      ...interest,
    },
  };
}

export function InvestmentForm({
  form,
  setForm,
  editing,
  priceProviderEnabled,
  submitting,
  error,
  onSubmit,
  onCancel,
  formRef,
}: {
  form: FormState;
  setForm: (f: FormState) => void;
  editing: boolean;
  priceProviderEnabled: boolean;
  submitting: boolean;
  error: string | null;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
  formRef: React.RefObject<HTMLFormElement>;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const set = (patch: Partial<FormState>) => setForm({ ...form, ...patch });
  const isBasket = form.valuation === "BASKET";
  const isInterest = form.valuation === "INTEREST";
  const isValue = form.valuation === "VALUE" || isBasket || isInterest;
  const autoPrice = !isValue && Boolean(form.quoteSymbol) && priceProviderEnabled;

  async function search() {
    const q = query.trim() || form.isin.trim() || form.name.trim();
    if (q.length < 2) return setSearchError("Escribe el nombre, el ticker o el ISIN (2 letras como mínimo).");
    setSearching(true);
    setSearchError(null);
    const res = await fetch(`/api/investments/search?q=${encodeURIComponent(q)}`).catch(() => null);
    const data = await res?.json().catch(() => null);
    setSearching(false);
    if (!res?.ok) return setSearchError(apiError(data, "No se pudo buscar. Inténtalo de nuevo."));
    setResults(data);
  }

  function choose(r: SearchResult) {
    set({
      quoteSymbol: r.symbol,
      name: form.name.trim() ? form.name : r.name,
      ticker: form.ticker.trim() ? form.ticker : r.symbol.split(".")[0],
      ...(r.previousClose && r.currency === "EUR" ? { currentPrice: String(r.previousClose) } : {}),
    });
    setSearchOpen(false);
    setResults(null);
  }

  const label = "field-label";

  return (
    <form ref={formRef} onSubmit={onSubmit} className="card p-5 space-y-5 scroll-mt-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{editing ? "Editar inversión" : "Nueva inversión"}</p>
        {editing && <span className="eyebrow text-[10px] text-wealth-500">Editando</span>}
      </div>

      {/* Tipo de seguimiento */}
      <div>
        <span className={label}>¿Cómo la sigues?</span>
        <div role="radiogroup" className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
          {(
            [
              ["UNITS", "Por participaciones", "ETF, acciones, criptomonedas… Precio automático si eliges su símbolo."],
              ["BASKET", "Cartera de fondos", "PIAS o planes con varios fondos. Se valora sola con el precio de cada fondo."],
              ["INTEREST", "Interés garantizado", "Seguros de ahorro y depósitos con un tipo fijo. Los intereses se calculan solos."],
              ["VALUE", "Por valor total", "Cualquier otro producto. Su valor lo apuntas tú."],
            ] as const
          ).map(([value, title, hint]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={form.valuation === value}
              onClick={() =>
                set({
                  valuation: value,
                  // Categoría por defecto según el tipo (solo si no se había cambiado)
                  ...(["ETF", "FUND", "DEPOSIT"].includes(form.category)
                    ? { category: value === "INTEREST" ? "DEPOSIT" : value === "BASKET" ? "FUND" : value === "UNITS" ? "ETF" : form.category }
                    : {}),
                })
              }
              className={clsx(
                "text-left rounded-lg border p-3 transition-colors",
                form.valuation === value
                  ? "border-wealth-500 bg-wealth-100/60 dark:bg-wealth-500/10"
                  : "border-mist-200 dark:border-ink-700 hover:border-mist-400",
              )}
            >
              <span className="flex items-center gap-2 text-sm font-medium">
                <span
                  className={clsx(
                    "h-3.5 w-3.5 rounded-full border-2",
                    form.valuation === value ? "border-wealth-500 bg-wealth-500 ring-2 ring-inset ring-white" : "border-mist-300",
                  )}
                  aria-hidden="true"
                />
                {title}
              </span>
              <span className="block text-xs text-ink-600 dark:text-mist-400 mt-1 ml-[22px]">{hint}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-3">
        <div>
          <label className={label} htmlFor="inv-name">Nombre</label>
          <div className="flex gap-2">
            <IconPicker
              value={form.icon}
              onChange={(icon) => set({ icon })}
              fallbackIcon={INVESTMENT_CATEGORY_ICONS[form.category] ?? "💼"}
            />
            <input
              id="inv-name"
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
              placeholder={isInterest ? "Avanza Ahorro Flexible" : isBasket ? "PIAS AXA" : isValue ? "Mi seguro" : "S&P 500"}
              className="field-input flex-1"
            />
          </div>
        </div>
        <div>
          <label className={label} htmlFor="inv-category">Categoría</label>
          <select id="inv-category" value={form.category} onChange={(e) => set({ category: e.target.value })} className="field-input">
            {INVESTMENT_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {INVESTMENT_CATEGORY_ICONS[c.value] ?? ""} {c.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {!isValue && (
        <div className="rounded-lg bg-mist-100 dark:bg-ink-800/60 border border-mist-200 dark:border-ink-700 p-3.5 space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Precio automático</p>
              <p className="text-xs text-ink-600 dark:text-mist-400 mt-0.5">
                {priceProviderEnabled
                  ? "Con el símbolo de cotización, el precio se actualiza solo cada día al cierre de bolsa."
                  : "Aún no está activado: falta añadir la clave de precios (EODHD_API_KEY) en Vercel. Mientras, el precio se escribe a mano."}
              </p>
            </div>
            {priceProviderEnabled && !searchOpen && (
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(true);
                  setQuery(form.isin || form.name);
                }}
                className="btn-secondary !py-1.5 !px-3 text-xs shrink-0"
              >
                <i className="ti ti-search text-sm" aria-hidden="true" />
                Buscar
              </button>
            )}
          </div>

          {searchOpen && (
            <div className="space-y-2">
              <div className="flex gap-2">
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      search();
                    }
                  }}
                  placeholder="Nombre, ticker o ISIN (ej. IE00B5BMR087)"
                  aria-label="Buscar valor"
                  className="field-input flex-1"
                />
                <button type="button" onClick={search} disabled={searching} className="btn-primary !py-2 !px-3 text-xs">
                  {searching ? "Buscando…" : "Buscar"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSearchOpen(false);
                    setResults(null);
                    setSearchError(null);
                  }}
                  aria-label="Cerrar búsqueda"
                  className="px-2 text-mist-400 hover:text-ink-900 dark:hover:text-mist-100"
                >
                  <i className="ti ti-x text-base" aria-hidden="true" />
                </button>
              </div>
              <p className="text-[11px] text-ink-600 dark:text-mist-400">
                El ISIN aparece en la ficha del ETF en tu app de Trade Republic. Cada búsqueda gasta 1 de las 20 consultas diarias gratuitas.
              </p>
              {searchError && <p className="text-xs text-signal-red">{searchError}</p>}
              {results && results.length === 0 && <p className="text-xs text-ink-600 dark:text-mist-400">Sin resultados. Prueba con el ISIN.</p>}
              {results && results.length > 0 && (
                <ul className="max-h-56 overflow-y-auto divide-y divide-mist-200 dark:divide-ink-700 rounded-lg border border-mist-200 dark:border-ink-700 bg-white dark:bg-ink-900">
                  {results.map((r) => (
                    <li key={r.symbol}>
                      <button
                        type="button"
                        onClick={() => choose(r)}
                        className="w-full text-left px-3 py-2 hover:bg-mist-100 dark:hover:bg-ink-800 flex items-center justify-between gap-3"
                      >
                        <span className="min-w-0">
                          <span className="block text-sm truncate">{r.name}</span>
                          <span className="block text-[11px] text-ink-600 dark:text-mist-400">
                            <span className="mono-data">{r.symbol}</span> · {r.type} · {r.currency}
                          </span>
                        </span>
                        {r.previousClose != null && (
                          <span className="mono-data text-xs shrink-0">
                            {r.currency === "EUR" ? formatEUR(r.previousClose) : `${r.previousClose} ${r.currency}`}
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div>
            <label className={label} htmlFor="inv-symbol">Símbolo de cotización</label>
            <div className="flex gap-2">
              <input
                id="inv-symbol"
                value={form.quoteSymbol}
                onChange={(e) => set({ quoteSymbol: e.target.value.toUpperCase() })}
                placeholder="SXR8.XETRA"
                className="field-input flex-1 mono-data"
              />
              {form.quoteSymbol && (
                <button
                  type="button"
                  onClick={() => set({ quoteSymbol: "" })}
                  className="px-2 text-xs text-ink-600 dark:text-mist-400 hover:text-signal-red"
                >
                  Quitar
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {isInterest ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Field
              id="inv-anchor"
              label={editing ? "Saldo real (€)" : "Saldo actual (€)"}
              value={form.anchorValue}
              onChange={(v) => set({ anchorValue: v, anchorTouched: true })}
              placeholder="300"
            />
            <div>
              <label className={label} htmlFor="inv-anchor-date">A fecha de</label>
              <input
                id="inv-anchor-date"
                type="date"
                value={form.anchorDate}
                onChange={(e) => set({ anchorDate: e.target.value, anchorTouched: true })}
                className="field-input"
              />
            </div>
            <Field id="inv-rate" label="Interés anual neto (%)" value={form.interestRate} onChange={(v) => set({ interestRate: v })} placeholder="1,3" step="0.001" />
            <Field id="inv-paid" label="Total aportado (€)" value={form.purchasePrice} onChange={(v) => set({ purchasePrice: v })} placeholder="300" />
          </div>
          <p className="text-xs text-ink-600 dark:text-mist-400">
            {editing
              ? "Si te llega un extracto, escribe aquí su saldo y su fecha y la app se ajusta. Si la entidad cambia el tipo, cámbialo: lo ya generado no se recalcula."
              : "Lo encontrarás en el área de cliente de la entidad. A partir de aquí, la app suma los intereses cada día, y tus aportaciones y rescates."}
          </p>
          <div>
            <label className={label} htmlFor="inv-date">Fecha de inicio del producto</label>
            <input id="inv-date" type="date" value={form.purchaseDate} onChange={(e) => set({ purchaseDate: e.target.value })} className="field-input sm:max-w-[220px]" />
          </div>
        </div>
      ) : isBasket ? (
        <div className="space-y-2">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field id="inv-paid" label="Total aportado hasta hoy (€)" value={form.purchasePrice} onChange={(v) => set({ purchasePrice: v })} placeholder="1075" />
            <div>
              <label className={label} htmlFor="inv-date">Fecha de inicio</label>
              <input id="inv-date" type="date" value={form.purchaseDate} onChange={(e) => set({ purchaseDate: e.target.value })} className="field-input" />
            </div>
          </div>
          <p className="text-xs text-ink-600 dark:text-mist-400">
            El valor actual no se escribe: es la suma de sus fondos. {editing ? "" : "Al guardar, pulsa «Fondos» en la fila para añadirlos desde tu extracto."}
          </p>
        </div>
      ) : isValue ? (
        <div className="grid sm:grid-cols-3 gap-3">
          <Field id="inv-paid" label="Total aportado hasta hoy (€)" value={form.purchasePrice} onChange={(v) => set({ purchasePrice: v })} placeholder="900" />
          <Field id="inv-value" label="Valor actual (€)" value={form.currentPrice} onChange={(v) => set({ currentPrice: v })} placeholder="Lo que diga tu entidad" />
          <div>
            <label className={label} htmlFor="inv-date">Fecha de inicio</label>
            <input id="inv-date" type="date" value={form.purchaseDate} onChange={(e) => set({ purchaseDate: e.target.value })} className="field-input" />
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Field id="inv-qty" label="Participaciones" value={form.quantity} onChange={(v) => set({ quantity: v })} placeholder="0,5" step="0.000001" />
          <Field id="inv-buy" label="Precio medio de compra (€)" value={form.purchasePrice} onChange={(v) => set({ purchasePrice: v })} placeholder="100" step="0.0001" />
          <Field
            id="inv-now"
            label={autoPrice ? "Precio actual (automático)" : "Precio actual (€)"}
            value={form.currentPrice}
            onChange={(v) => set({ currentPrice: v })}
            placeholder={autoPrice ? "Se rellena solo" : "105"}
            step="0.0001"
            disabled={autoPrice}
          />
          <div>
            <label className={label} htmlFor="inv-date">Fecha de compra</label>
            <input id="inv-date" type="date" value={form.purchaseDate} onChange={(e) => set({ purchaseDate: e.target.value })} className="field-input" />
          </div>
        </div>
      )}

      {/* Aportación periódica */}
      <div className="rounded-lg border border-mist-200 dark:border-ink-700 p-3.5">
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={form.recurring}
            onChange={(e) => set({ recurring: e.target.checked })}
            className="mt-0.5 h-4 w-4 accent-wealth-500"
          />
          <span>
            <span className="block text-sm font-medium">Aportación periódica</span>
            <span className="block text-xs text-ink-600 dark:text-mist-400 mt-0.5">
              Se registra sola en cada fecha.{" "}
              {isBasket
                ? "Se reparte entre los fondos según su peso."
                : isInterest
                ? "Se suma al saldo y empieza a generar interés."
                : isValue
                ? "Se suma al total aportado y al valor."
                : "Compra participaciones al precio de ese día."}
            </span>
          </span>
        </label>
        {form.recurring && (
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mt-3">
            <Field id="inv-rec-amount" label="Importe (€)" value={form.recurringAmount} onChange={(v) => set({ recurringAmount: v })} placeholder="10" />
            <div>
              <label className={label} htmlFor="inv-rec-freq">Cada</label>
              <select
                id="inv-rec-freq"
                value={form.recurringFrequency}
                onChange={(e) => set({ recurringFrequency: e.target.value as Frequency })}
                className="field-input"
              >
                <option value="WEEKLY">Semana</option>
                <option value="MONTHLY">Mes</option>
              </select>
            </div>
            <div className="col-span-2 lg:col-span-1">
              <label className={label} htmlFor="inv-rec-next">Próxima aportación</label>
              <input
                id="inv-rec-next"
                type="date"
                value={form.recurringNextDate}
                onChange={(e) => set({ recurringNextDate: e.target.value })}
                className="field-input"
              />
            </div>
          </div>
        )}
      </div>

      {error && <p className="text-xs text-signal-red">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={submitting} className="btn-accent">
          {submitting ? "Guardando..." : editing ? "Guardar cambios" : "Añadir inversión"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-4 text-sm text-ink-600 dark:text-mist-400 hover:text-ink-900 dark:hover:text-mist-100"
        >
          Cancelar
        </button>
      </div>
    </form>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  placeholder,
  step = "0.01",
  disabled = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  step?: string;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="field-label" htmlFor={id}>{label}</label>
      <input
        id={id}
        type="number"
        step={step}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className={clsx("field-input", disabled && "opacity-60")}
      />
    </div>
  );
}
