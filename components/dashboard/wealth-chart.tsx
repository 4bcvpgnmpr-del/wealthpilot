"use client";

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { WealthSeries, WealthSnapshotPoint } from "@/lib/finance-engine/wealth";

// Verde de la marca (wealth-500). Validado con el validador de paletas: contraste
// ≥ 3:1 y banda de luminosidad correcta tanto sobre blanco como sobre ink-900.
const LINE = "#0E9F6E";
const GRID = "#D7DBE2"; // mist-200, igual que el simulador
const AXIS = "#A6AFBD"; // mist-300

function formatEUR(n: number, digits = 0) {
  return new Intl.NumberFormat("es-ES", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  }).format(n);
}

function formatEURCompact(n: number) {
  return new Intl.NumberFormat("es-ES", {
    style: "currency",
    currency: "EUR",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
}

// Las fechas son días (YYYY-MM-DD) guardados en UTC: se formatean en UTC para que
// "4 dic" no se convierta en "3 dic" según la zona horaria del navegador.
function formatDay(date: string, opts: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("es-ES", { ...opts, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

// Paso "redondo" (1, 2, 2,5 o 5 × 10^n) para que el eje vertical muestre cifras limpias
function niceStep(raw: number) {
  const exp = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
}

const toTime = (date: string) => Date.parse(`${date}T00:00:00Z`);
const fromTime = (t: number) => new Date(t).toISOString().slice(0, 10);

const tickLabel = (date: string, monthly: boolean) =>
  monthly ? formatDay(date, { month: "short", year: "2-digit" }) : formatDay(date, { day: "numeric", month: "short" });

const fullLabel = (date: string, monthly: boolean) =>
  monthly ? `Cierre de ${formatDay(date, { month: "long", year: "numeric" })}` : formatDay(date, { day: "numeric", month: "long", year: "numeric" });

function ChartTooltip({ active, payload, monthly }: any) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload as WealthSnapshotPoint;
  return (
    <div className="rounded-lg border border-mist-200 dark:border-ink-700 bg-white dark:bg-ink-900 shadow-card-hover px-3 py-2.5 min-w-[190px]">
      <p className="text-[11px] text-ink-600 dark:text-mist-400 mb-1">{fullLabel(p.date, monthly)}</p>
      <p className="mono-data text-base font-medium text-ink-900 dark:text-mist-100">{formatEUR(p.netWorth)}</p>
      <div className="mt-2 pt-2 border-t border-mist-100 dark:border-ink-700 space-y-0.5 text-xs">
        <Row label="Efectivo y activos" value={formatEUR(p.assets)} />
        <Row label="Inversiones" value={formatEUR(p.investments)} />
        <Row label="Deudas" value={p.liabilities > 0 ? `−${formatEUR(p.liabilities)}` : formatEUR(0)} />
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-ink-600 dark:text-mist-400">{label}</span>
      <span className="mono-data text-ink-900 dark:text-mist-100">{value}</span>
    </div>
  );
}

export function WealthChart({ series }: { series: WealthSeries }) {
  const { points, change, granularity } = series;
  const monthly = granularity === "month";

  // Menos de 2 fotos: no hay línea que dibujar. Lo decimos en vez de inventarla.
  if (points.length < 2) {
    const first = points[0];
    return (
      <div className="card p-5">
        <p className="text-sm font-medium mb-1">Evolución del patrimonio</p>
        <div className="mt-3 rounded-lg border border-dashed border-mist-300 dark:border-ink-700 p-6 text-center">
          <i className="ti ti-chart-line text-2xl text-mist-400" aria-hidden="true" />
          {first ? (
            <>
              <p className="text-sm font-medium mt-2">
                Primera foto guardada: {formatEUR(first.netWorth)} el {formatDay(first.date, { day: "numeric", month: "long" })}
              </p>
              <p className="text-xs text-ink-600 dark:text-mist-400 mt-1 max-w-sm mx-auto">
                Cada día que abras la app o cambies tus cuentas se guarda una nueva. La línea aparecerá a partir del
                segundo día.
              </p>
            </>
          ) : (
            <p className="text-sm text-ink-600 dark:text-mist-400 mt-2">
              Añade tus ahorros, deudas o inversiones para empezar a registrar tu evolución.
            </p>
          )}
        </div>
      </div>
    );
  }

  const values = points.map((p) => p.netWorth);
  const min = Math.min(...values);
  const max = Math.max(...values);
  // Margen vertical para que una línea casi plana no parezca un desplome o un salto,
  // y límites redondeados a un paso "limpio" (3 tramos) para que el eje se lea bien.
  const pad = Math.max((max - min) * 0.15, Math.abs(max) * 0.02, 10);
  const step = niceStep((max - min + 2 * pad) / 3);
  const lo = Math.floor((min - pad) / step) * step;
  const hi = Math.ceil((max + pad) / step) * step;
  const domain: [number, number] = [lo, hi];
  const yTicks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step);

  // Eje X de tiempo real: dos fotos separadas una semana quedan separadas una semana
  const data = points.map((p) => ({ ...p, t: toTime(p.date) }));

  const up = (change?.amount ?? 0) >= 0;
  const first = points[0];

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 mb-4">
        <p className="text-sm font-medium">Evolución del patrimonio</p>
        {change && (
          <p className="text-xs text-ink-600 dark:text-mist-400 flex items-center gap-1">
            <span className={`mono-data font-medium flex items-center gap-0.5 ${up ? "text-wealth-500" : "text-signal-red"}`}>
              <i className={`ti ${up ? "ti-trending-up" : "ti-trending-down"} text-sm`} aria-hidden="true" />
              {up ? "+" : "−"}
              {formatEUR(Math.abs(change.amount))}
              {change.pct !== null && ` (${up ? "+" : "−"}${Math.abs(change.pct).toLocaleString("es-ES")}%)`}
            </span>
            desde el {formatDay(change.since, { day: "numeric", month: "short", ...(monthly && { year: "numeric" }) })}
          </p>
        )}
      </div>

      <div className="h-56 -ml-2" role="img" aria-label={`Gráfica de evolución del patrimonio neto, de ${formatEUR(first.netWorth)} a ${formatEUR(points[points.length - 1].netWorth)}`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="wealthFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={LINE} stopOpacity={0.14} />
                <stop offset="100%" stopColor={LINE} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="2 4" stroke={GRID} vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              tickFormatter={(t) => tickLabel(fromTime(t), monthly)}
              stroke={AXIS}
              fontSize={11}
              tickLine={false}
              axisLine={false}
              minTickGap={24}
              tickMargin={8}
            />
            <YAxis
              domain={domain}
              ticks={yTicks}
              tickFormatter={formatEURCompact}
              stroke={AXIS}
              fontSize={11}
              tickLine={false}
              axisLine={false}
              width={60}
            />
            <Tooltip
              content={<ChartTooltip monthly={monthly} />}
              cursor={{ stroke: AXIS, strokeWidth: 1, strokeDasharray: "3 3" }}
            />
            <Area
              type="monotone"
              dataKey="netWorth"
              stroke={LINE}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="url(#wealthFill)"
              baseValue={domain[0]}
              dot={points.length <= 12 ? { r: 3, fill: LINE, stroke: "#fff", strokeWidth: 2 } : false}
              activeDot={{ r: 5, fill: LINE, stroke: "#fff", strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-ink-600 dark:text-mist-400">
          {monthly ? "Un punto por mes (valor de cierre)" : "Un punto por cada día con foto"} · historia desde el{" "}
          {formatDay(first.date, { day: "numeric", month: "long", year: "numeric" })}
        </p>
        <details className="text-[11px] text-ink-600 dark:text-mist-400">
          <summary className="cursor-pointer hover:text-ink-900 dark:hover:text-mist-100">Ver datos en tabla</summary>
          <div className="mt-2 max-h-56 overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-ink-600 dark:text-mist-400">
                  <th className="font-medium py-1 pr-3">{monthly ? "Mes" : "Día"}</th>
                  <th className="font-medium py-1 pr-3 text-right">Activos</th>
                  <th className="font-medium py-1 pr-3 text-right">Inversiones</th>
                  <th className="font-medium py-1 pr-3 text-right">Deudas</th>
                  <th className="font-medium py-1 text-right">Patrimonio</th>
                </tr>
              </thead>
              <tbody className="mono-data text-ink-900 dark:text-mist-100">
                {[...points].reverse().map((p) => (
                  <tr key={p.date} className="border-t border-mist-100 dark:border-ink-700">
                    <td className="py-1 pr-3 font-sans">{tickLabel(p.date, monthly)}</td>
                    <td className="py-1 pr-3 text-right">{formatEUR(p.assets)}</td>
                    <td className="py-1 pr-3 text-right">{formatEUR(p.investments)}</td>
                    <td className="py-1 pr-3 text-right">{formatEUR(p.liabilities)}</td>
                    <td className="py-1 text-right font-medium">{formatEUR(p.netWorth)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </div>
  );
}
