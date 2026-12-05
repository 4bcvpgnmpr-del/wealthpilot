"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { mergeCategories, resolveCategory } from "@/lib/money/categories";
import { formatEUR, extractApiError } from "@/lib/money/client";
import { monthKey, monthlySpending } from "@/lib/finance-engine/spending";
import type { UserCategory } from "./category-picker";

export type SpendExpense = {
  id: string;
  label: string;
  category: string;
  icon: string | null;
  amount: string;
  type?: "FIXED" | "VARIABLE";
  recurrence: "ONE_TIME" | "MONTHLY" | "ANNUAL";
  startDate: string;
  source: string;
  merchant: string | null;
  card: string | null;
  pending: boolean;
};

const monthLabel = (m: string) =>
  new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${m}-01T00:00:00Z`))
    .replace(" de ", " ");
const shiftMonth = (m: string, delta: number) => {
  const d = new Date(`${m}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return monthKey(d);
};
const dayLabel = (iso: string) =>
  new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

const TEXT = {
  EXPENSE: {
    title: "Gastado este mes",
    subtitle: "Pagos con tarjeta, recibos y gastos puntuales, frente a lo que tienes previsto.",
    api: "expenses",
    ask: "¿en qué gasto va?",
    notThis: "No es un gasto, eliminar",
    noun: "el pago",
    empty: "No hay gastos en",
    plannedHint: "Añade abajo tus gastos mensuales previstos (por ejemplo, 300 € de alimentación) para ver cuánto te queda en cada categoría.",
    connect: "y cada pago con tarjeta aparecerá aquí solo, ya clasificado.",
    sign: "",
    tone: "text-signal-red",
  },
  INCOME: {
    title: "Ingresado este mes",
    subtitle: "Transferencias, Bizum, nómina o pensión que han llegado, frente a lo que tienes previsto.",
    api: "income",
    ask: "¿qué ingreso es?",
    notThis: "No es un ingreso, eliminar",
    noun: "el ingreso",
    empty: "No hay ingresos en",
    plannedHint: "Añade abajo tus ingresos mensuales previstos (por ejemplo, tu nómina) para compararlos con lo que llega.",
    connect: "y cada transferencia, Bizum o nómina aparecerá aquí sola.",
    sign: "+",
    tone: "text-wealth-500",
  },
} as const;

/**
 * "Este mes": lo gastado (o ingresado) de verdad frente a lo previsto, y los
 * movimientos del banco que aún no tienen categoría, clasificables de un toque.
 */
export function CardSpending({
  kind = "EXPENSE",
  expenses,
  onChange,
  categories,
}: {
  kind?: "EXPENSE" | "INCOME";
  expenses: SpendExpense[];
  onChange: (next: SpendExpense[]) => void;
  categories: UserCategory[];
}) {
  const T = TEXT[kind];
  const router = useRouter();
  const [month, setMonth] = useState(() => monthKey(new Date()));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const options = mergeCategories(kind, categories);
  const summary = useMemo(() => monthlySpending(expenses, month), [expenses, month]);
  const thisMonth = monthKey(new Date());

  const pending = expenses
    .filter((e) => e.pending)
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
  const movements = expenses
    .filter((e) => e.recurrence === "ONE_TIME" && !e.pending && monthKey(e.startDate) === month)
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
  const hasCard = expenses.some((e) => e.source !== "MANUAL");

  async function classify(x: SpendExpense, category: string) {
    setBusy(x.id);
    setError(null);
    const res = await fetch(`/api/${T.api}/${x.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category }),
    }).catch(() => null);
    setBusy(null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) return setError(extractApiError(data, "No se pudo guardar la categoría."));
    // Los otros pagos pendientes del mismo comercio se clasifican a la vez
    const also = new Set<string>([x.id, ...(data?.alsoClassified ?? [])]);
    onChange(expenses.map((e) => (also.has(e.id) ? { ...e, category, pending: false } : e)));
    setEditing(null);
    router.refresh();
  }

  async function remove(x: SpendExpense) {
    if (!window.confirm(`¿Eliminar ${T.noun} "${x.label}" de ${formatEUR(Number(x.amount))}?`)) return;
    const res = await fetch(`/api/${T.api}/${x.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) return setError(`No se pudo eliminar ${T.noun}.`);
    onChange(expenses.filter((e) => e.id !== x.id));
  }

  const plannedTotal = summary.categories.reduce((s, c) => s + c.planned, 0);
  const visible = showAll ? movements : movements.slice(0, 6);

  return (
    <section className="card p-5 mb-5" aria-labelledby={`${kind}-title`}>
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <p id={`${kind}-title`} className="text-sm font-medium">{T.title}</p>
          <p className="text-xs text-ink-600 dark:text-mist-400 mt-0.5">
            {T.subtitle}
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Mes anterior" className="h-8 w-8 rounded-md flex items-center justify-center text-ink-600 dark:text-mist-400 hover:bg-mist-100 dark:hover:bg-ink-800">
            <i className="ti ti-chevron-left" aria-hidden="true" />
          </button>
          <span className="text-xs font-medium w-24 text-center first-letter:uppercase">{monthLabel(month)}</span>
          <button
            onClick={() => setMonth(shiftMonth(month, 1))}
            disabled={month >= thisMonth}
            aria-label="Mes siguiente"
            className="h-8 w-8 rounded-md flex items-center justify-center text-ink-600 dark:text-mist-400 hover:bg-mist-100 dark:hover:bg-ink-800 disabled:opacity-30"
          >
            <i className="ti ti-chevron-right" aria-hidden="true" />
          </button>
        </div>
      </div>

      <p className={clsx("figure text-3xl font-medium", T.tone)}>{T.sign}{formatEUR(summary.spent)}</p>
      {summary.pendingCount > 0 && (
        <p className="text-xs text-signal-amber mt-1">
          {formatEUR(summary.pendingAmount)} sin clasificar todavía
        </p>
      )}

      {error && <p className="text-xs text-signal-red mt-3">{error}</p>}

      {/* ── Por clasificar ── */}
      {pending.length > 0 && (
        <div id={kind === "EXPENSE" ? "por-clasificar" : "ingresos-por-clasificar"} className="mt-5 scroll-mt-4">
          <p className="eyebrow text-signal-amber mb-2">Por clasificar · {pending.length}</p>
          <div className="space-y-3">
            {pending.map((x) => (
              <div key={x.id} className="rounded-lg border border-signal-amber/30 bg-signal-amber/5 p-3">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-sm font-medium truncate">{x.label}</p>
                  <span className={clsx("mono-data text-sm shrink-0", T.tone)}>{T.sign}{formatEUR(Number(x.amount))}</span>
                </div>
                <p className="text-xs text-ink-600 dark:text-mist-400 mt-0.5">
                  {dayLabel(x.startDate)}{x.card ? ` · ${x.card}` : ""} · {T.ask}
                </p>
                <CategoryChips options={options} disabled={busy === x.id} onPick={(c) => classify(x, c)} />
                <button onClick={() => remove(x)} className="text-[11px] text-ink-600 dark:text-mist-400 hover:text-signal-red mt-2">
                  {T.notThis}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Por categoría ── */}
      {summary.categories.length > 0 && (
        <div className="mt-5">
          <p className="eyebrow text-mist-400 mb-2">Por categoría</p>
          <ul className="space-y-3">
            {summary.categories.map((c) => {
              const cat = resolveCategory(options, c.category);
              const ratio = c.planned > 0 ? c.spent / c.planned : null;
              const over = kind === "EXPENSE" && ratio != null && ratio > 1;
              return (
                <li key={c.category}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="truncate">
                      <span aria-hidden="true" className="mr-1.5">{cat.icon}</span>
                      {cat.label}
                    </span>
                    <span className="mono-data shrink-0">
                      {formatEUR(c.spent)}
                      {c.planned > 0 && <span className="text-ink-600 dark:text-mist-400"> de {formatEUR(c.planned)}</span>}
                    </span>
                  </div>
                  {ratio != null && (
                    <div className="h-1.5 mt-1.5 rounded-full bg-mist-100 dark:bg-ink-800 overflow-hidden" role="img" aria-label={`${Math.round(ratio * 100)} % de lo previsto`}>
                      <div
                        className={clsx("h-full rounded-full", over ? "bg-signal-red" : kind === "EXPENSE" && ratio > 0.8 ? "bg-signal-amber" : "bg-wealth-500")}
                        style={{ width: `${Math.min(100, ratio * 100)}%` }}
                      />
                    </div>
                  )}
                  {over && (
                    <p className="text-[11px] text-signal-red mt-1">
                      {formatEUR(c.spent - c.planned)} por encima de lo previsto
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {plannedTotal === 0 && (
            <p className="text-[11px] text-ink-600 dark:text-mist-400 mt-3">
              {T.plannedHint}
            </p>
          )}
        </div>
      )}

      {/* ── Movimientos ── */}
      {movements.length > 0 && (
        <div className="mt-5">
          <p className="eyebrow text-mist-400 mb-1">Movimientos</p>
          {visible.map((x) => {
            const cat = resolveCategory(options, x.category, x.icon);
            return (
              <div key={x.id} className="border-b border-mist-100 dark:border-ink-700 last:border-0">
                <div className="group flex items-center gap-3 py-2.5">
                  <button
                    onClick={() => setEditing(editing === x.id ? null : x.id)}
                    aria-label={`Cambiar categoría de ${x.label}`}
                    title="Cambiar categoría"
                    className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg bg-mist-100 dark:bg-ink-800 text-base hover:ring-1 hover:ring-wealth-500"
                  >
                    {cat.icon}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm truncate">{x.label}</p>
                    <p className="text-[11px] text-ink-600 dark:text-mist-400 truncate">
                      {dayLabel(x.startDate)} · {cat.label}{x.card ? ` · ${x.card}` : ""}
                    </p>
                  </div>
                  <span className={clsx("mono-data text-sm shrink-0", T.tone)}>{T.sign}{formatEUR(Number(x.amount))}</span>
                  <button
                    onClick={() => remove(x)}
                    aria-label={`Eliminar ${x.label}`}
                    className="h-8 w-8 flex items-center justify-center rounded-md text-mist-400 hover:text-signal-red hover:bg-mist-100 dark:hover:bg-ink-800 lg:opacity-60 lg:group-hover:opacity-100"
                  >
                    <i className="ti ti-trash text-base" aria-hidden="true" />
                  </button>
                </div>
                {editing === x.id && (
                  <div className="pb-3">
                    <CategoryChips options={options} current={x.category} disabled={busy === x.id} onPick={(c) => classify(x, c)} />
                  </div>
                )}
              </div>
            );
          })}
          {movements.length > 6 && (
            <button onClick={() => setShowAll(!showAll)} className="text-xs text-wealth-500 mt-2">
              {showAll ? "Ver menos" : `Ver los ${movements.length}`}
            </button>
          )}
        </div>
      )}

      {summary.spent === 0 && pending.length === 0 && (
        <p className="text-sm text-ink-600 dark:text-mist-400 mt-4">
          {T.empty} {monthLabel(month)}.
        </p>
      )}

      {!hasCard && (
        <Link
          href="/plataformas#movil"
          className="mt-4 flex items-center gap-2 rounded-lg bg-mist-100 dark:bg-ink-800 px-3 py-2.5 text-xs text-ink-600 dark:text-mist-400 hover:text-ink-900 dark:hover:text-mist-100"
        >
          <i className="ti ti-device-mobile text-base text-wealth-500" aria-hidden="true" />
          <span>
            <strong className="font-medium">Conecta tu móvil</strong> {T.connect}
          </span>
          <i className="ti ti-chevron-right ml-auto" aria-hidden="true" />
        </Link>
      )}
    </section>
  );
}

function CategoryChips({
  options,
  current,
  disabled,
  onPick,
}: {
  options: { key: string; label: string; icon: string }[];
  current?: string;
  disabled?: boolean;
  onPick: (key: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5 mt-2.5">
      {options.map((o) => (
        <button
          key={o.key}
          disabled={disabled}
          onClick={() => onPick(o.key)}
          className={clsx(
            "inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 text-xs transition-colors disabled:opacity-50",
            current === o.key
              ? "border-wealth-500 bg-wealth-100 dark:bg-wealth-500/15 text-ink-900 dark:text-mist-100"
              : "border-mist-200 dark:border-ink-700 bg-white dark:bg-ink-900 hover:border-wealth-500",
          )}
        >
          <span aria-hidden="true">{o.icon}</span>
          {o.label}
        </button>
      ))}
    </div>
  );
}
