"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { calculatePortfolioSummary } from "@/lib/finance-engine/portfolio";
import { INVESTMENT_CATEGORIES } from "@/lib/constants/investment-options";
import { INVESTMENT_CATEGORY_ICONS } from "@/lib/money/categories";
import { apiError, normalizeInvestment, type Investment } from "@/lib/investments/client";
import { PortfolioSummaryCards } from "./portfolio-summary-cards";
import { InvestmentForm, emptyForm, formFromInvestment, formToBody } from "./investment-form";
import { InvestmentRow } from "./investment-row";
import { TradeRepublicImport } from "./tr-import";

const CATEGORY_COLORS: Record<string, string> = {
  ETF: "bg-wealth-500",
  STOCK: "bg-signal-amber",
  FUND: "bg-ink-600",
  BOND: "bg-mist-400",
  DEPOSIT: "bg-mist-300",
  CRYPTO: "bg-signal-red",
  OTHER: "bg-ink-700",
};

const categoryLabel = (c: string) => INVESTMENT_CATEGORIES.find((x) => x.value === c)?.label ?? c;

export function InvestmentsManager({
  initialInvestments,
  priceProviderEnabled,
}: {
  initialInvestments: Investment[];
  priceProviderEnabled: boolean;
}) {
  const [investments, setInvestments] = useState(initialInvestments);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showForm, setShowForm] = useState(initialInvestments.length === 0);
  const [refreshing, setRefreshing] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const router = useRouter();

  const summary = useMemo(
    () =>
      calculatePortfolioSummary(
        investments.map((inv) => ({
          id: inv.id,
          name: inv.name,
          category: inv.category,
          quantity: Number(inv.quantity),
          purchasePrice: Number(inv.purchasePrice),
          currentPrice: Number(inv.currentPrice),
        })),
      ),
    [investments],
  );
  const metricsById = useMemo(() => new Map(summary.investments.map((m) => [m.id, m])), [summary]);

  const hasTracked = investments.some((i) => i.valuation !== "VALUE" && i.quoteSymbol);
  const hasRecurring = investments.some((i) => i.recurringAmount);

  function replace(inv: Investment) {
    setInvestments((list) => list.map((i) => (i.id === inv.id ? inv : i)));
    router.refresh(); // el Dashboard y la gráfica de patrimonio leen estos datos
  }

  function startEdit(inv: Investment) {
    setEditingId(inv.id);
    setForm(formFromInvestment(inv));
    setError(null);
    setShowForm(true);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  function closeForm() {
    setEditingId(null);
    setForm(emptyForm());
    setError(null);
    setShowForm(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const result = formToBody(form);
    if ("error" in result) return setError(result.error);

    setSubmitting(true);
    const res = await fetch(editingId ? `/api/investments/${editingId}` : "/api/investments", {
      method: editingId ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(result.body),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setSubmitting(false);
    if (!res?.ok) return setError(apiError(data, "No se pudo guardar la inversión."));

    const saved = normalizeInvestment(data);
    setInvestments((list) => (editingId ? list.map((i) => (i.id === editingId ? saved : i)) : [saved, ...list]));
    closeForm();
    router.refresh();
  }

  async function handleDelete(inv: Investment) {
    if (!window.confirm(`¿Eliminar "${inv.name}" de tu cartera? También se borrará su historial de aportaciones.`)) return;
    const previous = investments;
    setInvestments(investments.filter((i) => i.id !== inv.id));
    if (editingId === inv.id) closeForm();
    const res = await fetch(`/api/investments/${inv.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) {
      setInvestments(previous);
      window.alert("No se pudo eliminar la inversión. Inténtalo de nuevo.");
    } else {
      router.refresh();
    }
  }

  async function refreshPrices() {
    setRefreshing(true);
    setRefreshMsg(null);
    const res = await fetch("/api/investments/refresh", { method: "POST" }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) {
      setRefreshing(false);
      return setRefreshMsg({ tone: "warn", text: apiError(data, "No se pudieron actualizar los precios.") });
    }
    // Volvemos a leer la cartera ya actualizada
    const list = await fetch("/api/investments").then((r) => r.json()).catch(() => null);
    if (Array.isArray(list)) setInvestments(list.map(normalizeInvestment));
    setRefreshing(false);
    router.refresh();

    const parts: string[] = [];
    if (data.pricesUpdated > 0) parts.push(`${data.pricesUpdated} ${data.pricesUpdated === 1 ? "precio actualizado" : "precios actualizados"}`);
    if (data.contributionsAdded > 0) parts.push(`${data.contributionsAdded} ${data.contributionsAdded === 1 ? "aportación periódica registrada" : "aportaciones periódicas registradas"}`);
    if (data.priceErrors?.length > 0) {
      setRefreshMsg({ tone: "warn", text: `${parts.join(" · ") || "Sin cambios"}. ${data.priceErrors[0].error}` });
    } else {
      setRefreshMsg({ tone: "ok", text: parts.length ? `${parts.join(" · ")}.` : "Todo estaba al día." });
    }
  }

  return (
    <div className="space-y-6">
      <PortfolioSummaryCards
        totalCurrentValue={summary.totalCurrentValue}
        totalCostBasis={summary.totalCostBasis}
        totalGainLoss={summary.totalGainLoss}
        totalGainLossPct={summary.totalGainLossPct}
      />

      {Object.keys(summary.weightByCategory).length > 0 && (
        <div className="card p-5">
          <p className="text-sm font-medium mb-4">Distribución por categoría</p>
          <div className="h-2.5 rounded-full overflow-hidden flex gap-0.5 mb-4">
            {Object.entries(summary.weightByCategory).map(([category, pct]) => (
              <div
                key={category}
                className={CATEGORY_COLORS[category] ?? "bg-mist-400"}
                style={{ width: `${pct}%` }}
                title={`${categoryLabel(category)}: ${pct}%`}
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {Object.entries(summary.weightByCategory).map(([category, pct]) => (
              <div key={category} className="flex items-center gap-1.5 text-xs">
                <span className={`w-2 h-2 rounded-full ${CATEGORY_COLORS[category] ?? "bg-mist-400"}`} />
                <span className="text-ink-600 dark:text-mist-400">{categoryLabel(category)}</span>
                <span className="mono-data font-medium">{pct}%</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap justify-between items-center gap-3">
        <p className="text-sm text-ink-600 dark:text-mist-400">
          {investments.length} {investments.length === 1 ? "posición" : "posiciones"}
        </p>
        <div className="flex flex-wrap gap-2">
          {investments.some((i) => i.valuation === "UNITS") && (
            <button onClick={() => setShowImport((v) => !v)} className="btn-secondary" aria-expanded={showImport}>
              <i className="ti ti-file-import text-base" aria-hidden="true" />
              Importar de Trade Republic
            </button>
          )}
          {((priceProviderEnabled && hasTracked) || hasRecurring) && (
            <button onClick={refreshPrices} disabled={refreshing} className="btn-secondary">
              <i className={`ti ti-refresh text-base ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
              {refreshing ? "Actualizando…" : priceProviderEnabled && hasTracked ? "Actualizar precios" : "Registrar aportaciones"}
            </button>
          )}
          <button onClick={() => (showForm ? closeForm() : setShowForm(true))} className="btn-primary">
            <i className={`ti ${showForm ? "ti-x" : "ti-plus"} text-base`} aria-hidden="true" />
            {showForm ? "Cancelar" : "Añadir inversión"}
          </button>
        </div>
      </div>

      {refreshMsg && (
        <p
          role="status"
          className={`text-xs flex items-center gap-1.5 ${refreshMsg.tone === "ok" ? "text-wealth-500" : "text-signal-amber"}`}
        >
          <i className={`ti ${refreshMsg.tone === "ok" ? "ti-circle-check" : "ti-alert-triangle"} text-sm`} aria-hidden="true" />
          {refreshMsg.text}
        </p>
      )}

      {!priceProviderEnabled && investments.some((i) => i.valuation !== "VALUE") && (
        <p className="text-xs text-ink-600 dark:text-mist-400 flex items-start gap-1.5">
          <i className="ti ti-info-circle text-sm mt-px" aria-hidden="true" />
          Los precios automáticos están desactivados hasta que se añada la clave de precios (EODHD_API_KEY) en Vercel.
          Las aportaciones periódicas sí funcionan.
        </p>
      )}

      {showImport && (
        <TradeRepublicImport investments={investments} onImported={replace} onClose={() => setShowImport(false)} />
      )}

      {showForm && (
        <InvestmentForm
          form={form}
          setForm={setForm}
          editing={Boolean(editingId)}
          priceProviderEnabled={priceProviderEnabled}
          submitting={submitting}
          error={error}
          onSubmit={handleSubmit}
          onCancel={closeForm}
          formRef={formRef}
        />
      )}

      {investments.length === 0 && !showForm ? (
        <div className="border border-dashed border-mist-300 dark:border-ink-700 rounded-card p-8 text-center">
          <p className="font-medium mb-1">Todavía no tienes inversiones</p>
          <p className="text-sm text-ink-600 dark:text-mist-400">Añade una para ver tu cartera aquí.</p>
        </div>
      ) : investments.length > 0 ? (
        <div className="card divide-y divide-mist-100 dark:divide-ink-700 overflow-hidden">
          {investments.map((inv) => {
            const m = metricsById.get(inv.id);
            if (!m) return null;
            return (
              <InvestmentRow
                key={inv.id}
                inv={inv}
                metrics={m}
                categoryLabel={categoryLabel(inv.category)}
                categoryColor={CATEGORY_COLORS[inv.category] ?? "bg-mist-400"}
                icon={inv.icon || INVESTMENT_CATEGORY_ICONS[inv.category] || "💼"}
                isEditing={editingId === inv.id}
                onEdit={() => startEdit(inv)}
                onDelete={() => handleDelete(inv)}
                onChanged={replace}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
