"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { formatEUR, saveRecord } from "@/lib/money/client";
import { addMonths, installmentStatus } from "@/lib/finance-engine/installments";

export type InstallmentLiability = {
  id: string;
  label: string;
  type: string;
  icon: string | null;
  outstanding: string;
  interestRate: string;
  monthlyPayment: string;
  provider: string | null;
  installmentAmount: string | null;
  installmentsTotal: number | null;
  firstInstallmentDate: string | null;
};

// Dónde se paga: icono y tipo de deuda que se guarda
const PROVIDERS = [
  { name: "PayPal", icon: "🅿️" },
  { name: "Aplázame", icon: "🗓️" },
  { name: "Klarna", icon: "🛍️" },
  { name: "WiZink", icon: "💳" },
  { name: "Préstamo", icon: "🤝" },
] as const;

const providerIcon = (p: string | null) => PROVIDERS.find((x) => x.name === p)?.icon ?? "🧾";

const today = () => new Date().toISOString().slice(0, 10);
const num = (s: string) => Number(s.replace(/\s/g, "").replace(",", "."));
const shortDate = (d: Date) =>
  new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
const monthYear = (d: Date) =>
  new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric", timeZone: "UTC" }).format(d).replace(" de ", " ");

const EMPTY = { label: "", provider: "PayPal", otherProvider: "", amount: "", total: "", paid: "0", next: today(), interest: "" };

const planOf = (l: InstallmentLiability) => ({
  installmentAmount: Number(l.installmentAmount),
  installmentsTotal: l.installmentsTotal ?? 1,
  firstInstallmentDate: l.firstInstallmentDate ?? new Date().toISOString(),
});

/**
 * Cuotas: compras a plazos (PayPal, Aplázame, Klarna, WiZink aplazado) y
 * préstamos. Se apuntan con la cuota, cuántas son y cuál toca ahora; lo pagado,
 * lo pendiente y el final se calculan solos cada día.
 */
export function InstallmentsTab({ initialPlans }: { initialPlans: InstallmentLiability[] }) {
  const [plans, setPlans] = useState(initialPlans);
  const [form, setForm] = useState(EMPTY);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const router = useRouter();

  const rows = useMemo(
    () =>
      plans
        .map((p) => ({ p, s: installmentStatus(planOf(p)) }))
        .sort((a, b) => (a.s.nextDate?.getTime() ?? Infinity) - (b.s.nextDate?.getTime() ?? Infinity)),
    [plans],
  );
  const active = rows.filter((r) => !r.s.finished);
  const finished = rows.filter((r) => r.s.finished);
  const thisMonth = active.reduce((sum, r) => sum + r.s.thisMonth, 0);
  const outstanding = active.reduce((sum, r) => sum + r.s.outstanding, 0);
  const next = active[0];

  // Vista previa del formulario
  const preview = (() => {
    const amount = num(form.amount);
    const total = Math.floor(num(form.total));
    const paid = Math.floor(num(form.paid || "0"));
    if (!amount || !total || paid < 0 || paid > total || !form.next) return null;
    const first = addMonths(`${form.next}T00:00:00Z`, -paid);
    return installmentStatus({ installmentAmount: amount, installmentsTotal: total, firstInstallmentDate: first });
  })();

  function startEdit(l: InstallmentLiability) {
    const s = installmentStatus(planOf(l));
    const known = PROVIDERS.some((x) => x.name === l.provider);
    setEditingId(l.id);
    setForm({
      label: l.label,
      provider: known ? (l.provider as string) : "Otro",
      otherProvider: known ? "" : l.provider ?? "",
      amount: String(Number(l.installmentAmount)),
      total: String(l.installmentsTotal),
      paid: String(s.paid),
      next: addMonths(planOf(l).firstInstallmentDate, s.paid).toISOString().slice(0, 10),
      interest: Number(l.interestRate) ? String(Number(l.interestRate)) : "",
    });
    setError(null);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(EMPTY);
    setError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const amount = num(form.amount);
    const total = num(form.total);
    const paid = num(form.paid || "0");
    const interest = form.interest ? num(form.interest) : 0;
    const provider = form.provider === "Otro" ? form.otherProvider.trim() : form.provider;
    if (!form.label.trim()) return setError("Pon qué estás pagando (por ejemplo, «Billete Renfe»).");
    if (!amount || amount <= 0) return setError("Introduce el importe de cada cuota.");
    if (!Number.isInteger(total) || total < 1) return setError("Introduce cuántas cuotas son en total.");
    if (!Number.isInteger(paid) || paid < 0 || paid > total) return setError("Las cuotas pagadas deben estar entre 0 y el total.");
    if (!form.next) return setError("Elige la fecha de la próxima cuota.");
    if (Number.isNaN(interest) || interest < 0 || interest > 100) return setError("El interés debe estar entre 0 y 100.");

    const first = addMonths(`${form.next}T00:00:00Z`, -paid);
    const body = {
      label: form.label.trim(),
      type: provider === "Préstamo" ? "prestamo_personal" : "compra_plazos",
      icon: providerIcon(provider),
      provider: provider || null,
      installmentAmount: amount,
      installmentsTotal: total,
      firstInstallmentDate: first.toISOString(),
      interestRate: interest,
      // El servidor recalcula estos tres a partir del plan
      outstanding: 0,
      monthlyPayment: 0,
    };
    setSubmitting(true);
    const result = await saveRecord<any>("liabilities", body, editingId, "No se pudo guardar.");
    setSubmitting(false);
    if (!result.ok) return setError(result.error);
    const d = result.data;
    const saved: InstallmentLiability = {
      ...d,
      outstanding: String(d.outstanding),
      interestRate: String(d.interestRate),
      monthlyPayment: String(d.monthlyPayment),
      installmentAmount: d.installmentAmount == null ? null : String(d.installmentAmount),
      firstInstallmentDate: d.firstInstallmentDate ? new Date(d.firstInstallmentDate).toISOString() : null,
    };
    setPlans(editingId ? plans.map((p) => (p.id === editingId ? saved : p)) : [saved, ...plans]);
    cancelEdit();
    router.refresh();
  }

  async function handleDelete(l: InstallmentLiability) {
    if (!window.confirm(`¿Eliminar "${l.label}"?`)) return;
    const previous = plans;
    setPlans(plans.filter((p) => p.id !== l.id));
    if (editingId === l.id) cancelEdit();
    const res = await fetch(`/api/liabilities/${l.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) {
      setPlans(previous);
      setError("No se pudo eliminar.");
    } else router.refresh();
  }

  return (
    <div className="space-y-5">
      {/* ── Resumen ── */}
      <section className="card p-5 grid grid-cols-2 gap-4">
        <div>
          <p className="eyebrow text-mist-400">Este mes en cuotas</p>
          <p className="figure text-2xl font-medium mt-1">{formatEUR(thisMonth)}</p>
        </div>
        <div>
          <p className="eyebrow text-mist-400">Te queda por pagar</p>
          <p className="figure text-2xl font-medium mt-1 text-signal-red">{formatEUR(outstanding)}</p>
        </div>
        <p className="col-span-2 text-xs text-ink-600 dark:text-mist-400">
          {next?.s.nextDate
            ? `Próxima: ${next.p.label}, ${formatEUR(Number(next.p.installmentAmount))} el ${shortDate(next.s.nextDate)}.`
            : "No tienes cuotas pendientes."}
          {active.length > 0 && ` ${active.length} ${active.length === 1 ? "compra" : "compras"} en curso.`}
        </p>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-5">
        {/* ── Formulario ── */}
        <form ref={formRef} onSubmit={handleSubmit} className="card p-5 space-y-4 h-fit scroll-mt-4">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">{editingId ? "Editar compra a plazos" : "Añadir compra a plazos"}</p>
            {editingId && <span className="eyebrow text-[10px] text-wealth-500">Editando</span>}
          </div>
          <div>
            <label className="field-label" htmlFor="inst-label">Qué es</label>
            <input
              id="inst-label"
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
              placeholder="Billete Renfe, móvil, sofá…"
              className="field-input"
            />
          </div>
          <div>
            <p className="field-label">Dónde lo pagas</p>
            <div className="flex flex-wrap gap-1.5">
              {[...PROVIDERS.map((p) => p.name), "Otro"].map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setForm({ ...form, provider: name })}
                  className={clsx(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 text-xs transition-colors",
                    form.provider === name
                      ? "border-wealth-500 bg-wealth-100 dark:bg-wealth-500/15"
                      : "border-mist-200 dark:border-ink-700 hover:border-wealth-500",
                  )}
                >
                  <span aria-hidden="true">{providerIcon(name)}</span>
                  {name}
                </button>
              ))}
            </div>
            {form.provider === "Otro" && (
              <input
                value={form.otherProvider}
                onChange={(e) => setForm({ ...form, otherProvider: e.target.value })}
                placeholder="Nombre de la financiera o tienda"
                className="field-input mt-2"
                aria-label="Nombre de la financiera o tienda"
              />
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label" htmlFor="inst-amount">Cada cuota (€)</label>
              <input id="inst-amount" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="29,99" className="field-input" />
            </div>
            <div>
              <label className="field-label" htmlFor="inst-total">Nº de cuotas</label>
              <input id="inst-total" inputMode="numeric" value={form.total} onChange={(e) => setForm({ ...form, total: e.target.value })} placeholder="12" className="field-input" />
            </div>
            <div>
              <label className="field-label" htmlFor="inst-paid">Ya pagadas</label>
              <input id="inst-paid" inputMode="numeric" value={form.paid} onChange={(e) => setForm({ ...form, paid: e.target.value })} placeholder="0" className="field-input" />
            </div>
            <div>
              <label className="field-label" htmlFor="inst-next">Próxima cuota</label>
              <input id="inst-next" type="date" value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} className="field-input" />
            </div>
          </div>
          {form.provider === "Préstamo" && (
            <div>
              <label className="field-label" htmlFor="inst-interest">Interés TAE (%) · opcional</label>
              <input id="inst-interest" inputMode="decimal" value={form.interest} onChange={(e) => setForm({ ...form, interest: e.target.value })} placeholder="7,5" className="field-input" />
            </div>
          )}
          {preview && (
            <p className="text-xs text-ink-600 dark:text-mist-400 rounded-lg bg-mist-100 dark:bg-ink-800 px-3 py-2">
              {preview.finished
                ? "Ya estaría pagada del todo."
                : `Te quedan ${preview.remaining} ${preview.remaining === 1 ? "cuota" : "cuotas"} (${formatEUR(preview.outstanding)}). Terminas en ${monthYear(preview.endDate)}. Total: ${formatEUR(preview.totalCost)}.`}
            </p>
          )}
          {error && <p className="text-xs text-signal-red">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={submitting} className="btn-primary flex-1">
              {submitting ? "Guardando..." : editingId ? "Guardar cambios" : "Añadir"}
            </button>
            {editingId && (
              <button type="button" onClick={cancelEdit} className="px-4 text-sm text-ink-600 dark:text-mist-400 hover:text-ink-900 dark:hover:text-mist-100">
                Cancelar
              </button>
            )}
          </div>
        </form>

        {/* ── Lista ── */}
        <div className="card p-5">
          <p className="text-sm font-medium mb-1">En curso</p>
          {active.length === 0 ? (
            <p className="text-sm text-ink-600 dark:text-mist-400 py-10 text-center">
              Añade aquí lo que pagas a plazos: PayPal, Aplázame, Klarna, WiZink aplazado o un préstamo.
            </p>
          ) : (
            <ul>
              {active.map(({ p, s }) => (
                <PlanRow key={p.id} plan={p} status={s} editing={editingId === p.id} onEdit={() => startEdit(p)} onDelete={() => handleDelete(p)} />
              ))}
            </ul>
          )}
          {finished.length > 0 && (
            <details className="mt-4 group">
              <summary className="text-xs text-ink-600 dark:text-mist-400 cursor-pointer select-none">
                Terminadas ({finished.length})
              </summary>
              <ul className="mt-2 opacity-70">
                {finished.map(({ p, s }) => (
                  <PlanRow key={p.id} plan={p} status={s} editing={editingId === p.id} onEdit={() => startEdit(p)} onDelete={() => handleDelete(p)} />
                ))}
              </ul>
            </details>
          )}
          <p className="text-[11px] text-ink-600 dark:text-mist-400 mt-4 leading-relaxed">
            Lo pendiente cuenta como deuda en tu patrimonio y baja solo cada mes. Si el recibo de una cuota te llega por el
            móvil (PayPal, Aplázame, Klarna…), se apunta solo como gasto de «Préstamos». Las compras con la WiZink ya se
            apuntaron enteras al pagarlas, así que aquí solo ves lo que queda.
          </p>
        </div>
      </div>
    </div>
  );
}

function PlanRow({
  plan,
  status: s,
  editing,
  onEdit,
  onDelete,
}: {
  plan: InstallmentLiability;
  status: ReturnType<typeof installmentStatus>;
  editing: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const total = plan.installmentsTotal ?? 1;
  const pct = Math.round((s.paid / total) * 100);
  return (
    <li
      className={clsx(
        "group py-3 border-b border-mist-100 dark:border-ink-700 last:border-0 -mx-2 px-2 rounded-lg",
        editing && "bg-wealth-100/70 dark:bg-wealth-500/10",
      )}
    >
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="h-9 w-9 shrink-0 flex items-center justify-center rounded-lg bg-mist-100 dark:bg-ink-800 text-lg">
          {plan.icon ?? providerIcon(plan.provider)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium truncate">{plan.label}</p>
          <p className="text-[11px] text-ink-600 dark:text-mist-400 truncate">
            {plan.provider ? `${plan.provider} · ` : ""}
            {formatEUR(Number(plan.installmentAmount))} × {total}
            {s.nextDate ? ` · próxima ${shortDate(s.nextDate)}` : " · pagada"}
          </p>
        </div>
        <div className="text-right shrink-0">
          <p className="mono-data text-sm text-signal-red">{formatEUR(s.outstanding)}</p>
          <p className="text-[11px] text-ink-600 dark:text-mist-400">
            {s.finished ? "terminada" : `cuota ${Math.min(s.paid + 1, total)} de ${total}`}
          </p>
        </div>
        <div className="flex shrink-0">
          <button onClick={onEdit} aria-label={`Editar ${plan.label}`} className="h-8 w-8 flex items-center justify-center rounded-md text-mist-400 hover:text-ink-900 dark:hover:text-mist-100 lg:opacity-60 lg:group-hover:opacity-100">
            <i className="ti ti-pencil text-base" aria-hidden="true" />
          </button>
          <button onClick={onDelete} aria-label={`Eliminar ${plan.label}`} className="h-8 w-8 flex items-center justify-center rounded-md text-mist-400 hover:text-signal-red lg:opacity-60 lg:group-hover:opacity-100">
            <i className="ti ti-trash text-base" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="h-1.5 mt-2 ml-12 rounded-full bg-mist-100 dark:bg-ink-800 overflow-hidden" role="img" aria-label={`${s.paid} de ${total} cuotas pagadas`}>
        <div className="h-full rounded-full bg-wealth-500" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-[11px] text-ink-600 dark:text-mist-400 mt-1 ml-12">
        {s.paid} de {total} pagadas{!s.finished && ` · terminas en ${monthYear(s.endDate)}`}
      </p>
    </li>
  );
}
