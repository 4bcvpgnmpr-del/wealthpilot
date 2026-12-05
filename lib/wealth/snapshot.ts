import { prisma } from "@/lib/db/client";
import { calculateWealth, dayKey, type WealthResult } from "@/lib/finance-engine/wealth";
import { installmentStatus } from "@/lib/finance-engine/installments";

/**
 * Pone al día las compras a plazos: cada mes que pasa, lo pendiente baja una
 * cuota. Se llama antes de calcular el patrimonio (Dashboard, cron diario,
 * Mi dinero). Nunca lanza.
 */
export async function refreshInstallments(userId: string, today: Date = new Date()) {
  try {
    const plans = await prisma.liability.findMany({
      where: { userId, installmentsTotal: { not: null } },
      select: { id: true, outstanding: true, monthlyPayment: true, installmentAmount: true, installmentsTotal: true, firstInstallmentDate: true },
    });
    for (const p of plans) {
      if (!p.installmentAmount || !p.installmentsTotal || !p.firstInstallmentDate) continue;
      const amount = Number(p.installmentAmount);
      const s = installmentStatus({ installmentAmount: amount, installmentsTotal: p.installmentsTotal, firstInstallmentDate: p.firstInstallmentDate }, today);
      const monthlyPayment = s.finished ? 0 : amount;
      if (Number(p.outstanding) !== s.outstanding || Number(p.monthlyPayment) !== monthlyPayment) {
        await prisma.liability.update({ where: { id: p.id }, data: { outstanding: s.outstanding, monthlyPayment } });
      }
    }
  } catch (e) {
    console.error("refreshInstallments", e);
  }
}

/**
 * Calcula el patrimonio actual del usuario desde la base de datos y guarda (o
 * actualiza) la foto de hoy. Devuelve el patrimonio calculado.
 *
 * No guarda nada si el usuario no tiene ni datos ni fotos anteriores: así un
 * usuario recién registrado no empieza su gráfica con un 0 que no significa nada.
 * En cambio, si ya tenía historia y lo borra todo, el 0 sí se registra (es real).
 *
 * Nunca lanza: una foto que falla no debe romper el guardado de un movimiento
 * ni la carga del Dashboard.
 */
export async function recordWealthSnapshot(userId: string): Promise<WealthResult | null> {
  try {
    await refreshInstallments(userId);
    const [assets, liabilities, portfolio] = await Promise.all([
      prisma.asset.findMany({ where: { userId }, select: { amount: true } }),
      prisma.liability.findMany({ where: { userId }, select: { outstanding: true } }),
      prisma.portfolio.findUnique({
        where: { userId },
        select: { investments: { select: { quantity: true, currentPrice: true } } },
      }),
    ]);

    const investments = portfolio?.investments ?? [];
    const wealth = calculateWealth({
      assets: assets.map((a) => ({ amount: Number(a.amount) })),
      liabilities: liabilities.map((l) => ({ outstanding: Number(l.outstanding) })),
      investments: investments.map((i) => ({ quantity: Number(i.quantity), currentPrice: Number(i.currentPrice) })),
    });

    const hasData = assets.length > 0 || liabilities.length > 0 || investments.length > 0;
    if (!hasData) {
      const hasHistory = await prisma.wealthSnapshot.findFirst({ where: { userId }, select: { id: true } });
      if (!hasHistory) return wealth;
    }

    const date = new Date(`${dayKey(new Date())}T00:00:00.000Z`);
    const values = {
      assets: wealth.totalAssets,
      investments: wealth.investedValue,
      liabilities: wealth.totalLiabilities,
      netWorth: wealth.netWorth,
    };
    await prisma.wealthSnapshot.upsert({
      where: { userId_date: { userId, date } },
      create: { userId, date, ...values },
      update: values,
    });
    return wealth;
  } catch (e) {
    console.error("No se pudo guardar la foto del patrimonio:", e);
    return null;
  }
}
