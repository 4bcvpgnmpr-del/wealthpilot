// Compras a plazos y préstamos en cuotas.
//
// Una compra a plazos se describe con tres datos que aparecen en cualquier
// contrato o en la app de la financiera: importe de cada cuota, número de cuotas
// y fecha de la primera. A partir de ahí todo se calcula por fecha: cuántas van
// pagadas, cuánto queda, cuándo es la próxima y cuándo termina.

export type InstallmentPlan = {
  installmentAmount: number;
  installmentsTotal: number;
  firstInstallmentDate: Date | string;
};

export type InstallmentStatus = {
  paid: number; // cuotas cuya fecha ya ha llegado
  remaining: number;
  outstanding: number; // lo que queda por pagar
  totalCost: number; // cuota × número de cuotas
  nextDate: Date | null; // próxima cuota (null si ya ha terminado)
  endDate: Date; // fecha de la última cuota
  finished: boolean;
  thisMonth: number; // lo que se paga en cuotas en el mes de referencia
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Suma meses conservando el día; si el mes es más corto, el último día (31 ene + 1 → 28 feb). */
export function addMonths(date: Date | string, months: number): Date {
  const d = new Date(date);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay)));
}

const dayStart = (d: Date | string) => {
  const x = new Date(d);
  return Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
};

/** Fecha de la cuota número k (empezando en 0). */
export const installmentDate = (plan: InstallmentPlan, k: number) => addMonths(plan.firstInstallmentDate, k);

/** Estado de una compra a plazos en una fecha (por defecto, hoy). */
export function installmentStatus(plan: InstallmentPlan, today: Date = new Date()): InstallmentStatus {
  const total = Math.max(1, Math.floor(plan.installmentsTotal));
  const amount = plan.installmentAmount;
  const now = dayStart(today);

  let paid = 0;
  while (paid < total && dayStart(installmentDate(plan, paid)) <= now) paid++;

  const month = new Date(today).toISOString().slice(0, 7);
  let inMonth = 0;
  for (let k = 0; k < total; k++) {
    const key = installmentDate(plan, k).toISOString().slice(0, 7);
    if (key === month) inMonth++;
    else if (key > month) break;
  }

  const remaining = total - paid;
  return {
    paid,
    remaining,
    outstanding: round2(remaining * amount),
    totalCost: round2(total * amount),
    nextDate: remaining > 0 ? installmentDate(plan, paid) : null,
    endDate: installmentDate(plan, total - 1),
    finished: remaining === 0,
    thisMonth: round2(inMonth * amount),
  };
}

/** ¿Este cargo del banco es una cuota de este plan? Mismo importe (±5 céntimos) y plan sin terminar. */
export function matchesInstallment(plan: InstallmentPlan, amount: number, today: Date = new Date()): boolean {
  if (Math.abs(amount - plan.installmentAmount) > 0.05) return false;
  // Se admite el cobro de la última cuota unos días después de su fecha
  const graceEnd = dayStart(installmentStatus(plan, today).endDate) + 10 * 86_400_000;
  return dayStart(today) <= graceEnd;
}
