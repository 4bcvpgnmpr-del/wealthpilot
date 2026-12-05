"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { formatEUR, saveRecord } from "@/lib/money/client";

export type LiquidAsset = {
  id: string;
  label: string;
  type: string;
  icon: string | null;
  amount: string;
  bank: string | null;
  balanceDate: string | null;
};

const LIQUID = new Set(["BANK_ACCOUNT", "CASH"]);
const ROUNDUP = "REDONDEO"; // cuenta que recibe el redondeo de las compras (ver lib/spending/capture.ts)
const num = (s: string) => Number(s.replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));

function ago(iso: string | null) {
  if (!iso) return null;
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "hoy";
  if (days === 1) return "ayer";
  return `hace ${days} días`;
}

/**
 * "Dinero disponible ahora": lo que tienes en el banco y en efectivo, sin
 * inversiones ni depósitos. La cuenta vinculada a una app del banco se mueve sola
 * con cada aviso que llega del móvil; el resto se actualiza a mano de un toque.
 */
export function AvailableMoney({ assets }: { assets: LiquidAsset[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const liquid = assets.filter((a) => LIQUID.has(a.type));
  const hucha = assets.find((a) => a.bank === ROUNDUP) ?? null;
  const bank = liquid.filter((a) => a.type === "BANK_ACCOUNT");
  const cash = liquid.filter((a) => a.type === "CASH");
  const other = assets.filter((a) => !LIQUID.has(a.type)).reduce((s, a) => s + Number(a.amount), 0);
  const total = liquid.reduce((s, a) => s + Number(a.amount), 0);

  async function save(id: string | null, body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    const r = await saveRecord<any>("assets", body, id, "No se pudo guardar.");
    setBusy(false);
    if (!r.ok) return setError(r.error), null;
    router.refresh();
    return r.data;
  }

  async function saveAmount(a: LiquidAsset) {
    const amount = num(value);
    if (Number.isNaN(amount) || amount < 0) return setError("Escribe una cantidad válida (por ejemplo, 1.250,40).");
    if (await save(a.id, { amount })) setEditing(null);
  }

  async function create(kind: "BANK_ACCOUNT" | "CASH" | "ROUNDUP") {
    const created = await save(null, kind === "CASH"
      ? { label: "Efectivo", type: "CASH", amount: 0 }
      : kind === "ROUNDUP"
        ? { label: "Hucha redondeo", type: "OTHER", icon: "🐷", amount: 0, bank: ROUNDUP }
        : { label: "BBVA", type: "BANK_ACCOUNT", amount: 0, bank: "BBVA" });
    if (created) {
      setEditing(created.id);
      setValue("");
    }
  }

  const row = (a: LiquidAsset) => (
    <li key={a.id} className="py-2.5 border-b border-mist-100 dark:border-ink-700 last:border-0">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="h-9 w-9 shrink-0 flex items-center justify-center rounded-lg bg-mist-100 dark:bg-ink-800 text-lg">
          {a.icon ?? (a.type === "CASH" ? "💵" : "🏦")}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium truncate">{a.label}</p>
          <p className="text-[11px] text-ink-600 dark:text-mist-400 truncate">
            {a.bank === ROUNDUP ? (
              <span className="text-wealth-500">
                <i className="ti ti-pig-money mr-0.5" aria-hidden="true" />
                Recibe el redondeo al euro de cada pago con la tarjeta
              </span>
            ) : a.bank ? (
              <span className="text-wealth-500">
                <i className="ti ti-refresh mr-0.5" aria-hidden="true" />
                Se actualiza sola con los avisos de {a.bank}
              </span>
            ) : (
              `Actualizado ${ago(a.balanceDate) ?? "a mano"}`
            )}
          </p>
        </div>
        {editing === a.id ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveAmount(a);
            }}
            className="flex items-center gap-1.5"
          >
            <input
              autoFocus
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={Number(a.amount).toFixed(2).replace(".", ",")}
              className="field-input w-28 text-right"
              aria-label={`Saldo de ${a.label}`}
            />
            <button type="submit" disabled={busy} aria-label="Guardar" className="h-9 w-9 rounded-md bg-ink-900 dark:bg-mist-100 text-white dark:text-ink-900 flex items-center justify-center">
              <i className="ti ti-check" aria-hidden="true" />
            </button>
            <button type="button" onClick={() => setEditing(null)} aria-label="Cancelar" className="h-9 w-7 text-mist-400 flex items-center justify-center">
              <i className="ti ti-x" aria-hidden="true" />
            </button>
          </form>
        ) : (
          <button
            onClick={() => {
              setEditing(a.id);
              setValue("");
              setError(null);
            }}
            className="text-right group"
            aria-label={`Actualizar saldo de ${a.label}`}
          >
            <span className={clsx("mono-data text-base font-medium", Number(a.amount) < 0 && "text-signal-red")}>
              {formatEUR(Number(a.amount))}
            </span>
            <span className="block text-[11px] text-wealth-500 group-hover:underline">Actualizar</span>
          </button>
        )}
      </div>
      {a.type === "BANK_ACCOUNT" && a.bank !== ROUNDUP && editing !== a.id && (
        <button
          onClick={() => save(a.id, { bank: a.bank ? null : "BBVA" })}
          disabled={busy}
          className="ml-12 mt-1 text-[11px] text-ink-600 dark:text-mist-400 hover:text-wealth-500"
        >
          {a.bank ? `Dejar de actualizar con ${a.bank}` : "Actualizar sola con los avisos de BBVA"}
        </button>
      )}
    </li>
  );

  return (
    <section className="card p-5" aria-labelledby="available-title">
      <p id="available-title" className="eyebrow text-mist-400">Dinero disponible ahora</p>
      <p className={clsx("figure text-4xl font-medium mt-1", total < 0 ? "text-signal-red" : "text-ink-900 dark:text-mist-100")}>
        {formatEUR(total)}
      </p>
      <p className="text-xs text-ink-600 dark:text-mist-400 mt-1">
        En el banco {formatEUR(bank.reduce((s, a) => s + Number(a.amount), 0))} · En efectivo{" "}
        {formatEUR(cash.reduce((s, a) => s + Number(a.amount), 0))}
        {other > 0 && ` · Aparte, ${formatEUR(other)} en depósitos y otros ahorros`}. Sin contar inversiones.
      </p>

      {error && <p className="text-xs text-signal-red mt-3">{error}</p>}

      {liquid.length > 0 && <ul className="mt-3">{liquid.map(row)}</ul>}

      {hucha && !LIQUID.has(hucha.type) && (
        <>
          <p className="eyebrow text-mist-400 mt-4">Ahorro aparte</p>
          <ul className="mt-1">{row(hucha)}</ul>
        </>
      )}

      {(bank.length === 0 || cash.length === 0 || !hucha) && (
        <div className="flex flex-wrap gap-2 mt-3">
          {bank.length === 0 && (
            <button onClick={() => create("BANK_ACCOUNT")} disabled={busy} className="inline-flex items-center gap-1.5 rounded-full border border-mist-200 dark:border-ink-700 px-3 py-1.5 text-xs hover:border-wealth-500">
              <span aria-hidden="true">🏦</span> Añadir mi cuenta BBVA
            </button>
          )}
          {cash.length === 0 && (
            <button onClick={() => create("CASH")} disabled={busy} className="inline-flex items-center gap-1.5 rounded-full border border-mist-200 dark:border-ink-700 px-3 py-1.5 text-xs hover:border-wealth-500">
              <span aria-hidden="true">💵</span> Añadir efectivo
            </button>
          )}
          {!hucha && (
            <button onClick={() => create("ROUNDUP")} disabled={busy} className="inline-flex items-center gap-1.5 rounded-full border border-mist-200 dark:border-ink-700 px-3 py-1.5 text-xs hover:border-wealth-500">
              <span aria-hidden="true">🐷</span> Añadir hucha del redondeo
            </button>
          )}
        </div>
      )}
    </section>
  );
}
