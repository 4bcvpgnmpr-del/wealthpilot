import { describe, expect, it } from "vitest";
import { addMonths, installmentStatus, matchesInstallment } from "./installments";

const d = (s: string) => new Date(`${s}T12:00:00Z`);
const iso = (x: Date | null) => x?.toISOString().slice(0, 10) ?? null;

describe("addMonths", () => {
  it("conserva el día y ajusta los meses cortos", () => {
    expect(iso(addMonths("2026-01-31T00:00:00Z", 1))).toBe("2026-02-28");
    expect(iso(addMonths("2028-01-31T00:00:00Z", 1))).toBe("2028-02-29");
    expect(iso(addMonths("2026-11-15T00:00:00Z", 3))).toBe("2027-02-15");
  });
});

describe("installmentStatus", () => {
  const plan = { installmentAmount: 30, installmentsTotal: 12, firstInstallmentDate: "2026-10-05T00:00:00Z" };

  it("antes de la primera cuota no hay nada pagado", () => {
    const s = installmentStatus(plan, d("2026-10-01"));
    expect([s.paid, s.remaining, s.outstanding, s.totalCost]).toEqual([0, 12, 360, 360]);
    expect(iso(s.nextDate)).toBe("2026-10-05");
    expect(iso(s.endDate)).toBe("2027-09-05");
    expect(s.thisMonth).toBe(30);
  });

  it("el día de la cuota cuenta como pagada", () => {
    const s = installmentStatus(plan, d("2026-12-05"));
    expect([s.paid, s.remaining, s.outstanding]).toEqual([3, 9, 270]);
    expect(iso(s.nextDate)).toBe("2027-01-05");
  });

  it("al terminar: nada pendiente y sin cuota este mes", () => {
    const s = installmentStatus(plan, d("2027-12-01"));
    expect(s.finished).toBe(true);
    expect([s.paid, s.outstanding, s.thisMonth]).toEqual([12, 0, 0]);
    expect(s.nextDate).toBeNull();
  });

  it("PayPal en 3 plazos con céntimos", () => {
    const s = installmentStatus({ installmentAmount: 0.96, installmentsTotal: 3, firstInstallmentDate: "2026-11-04T00:00:00Z" }, d("2026-12-05"));
    expect([s.paid, s.remaining, s.outstanding, s.totalCost]).toEqual([2, 1, 0.96, 2.88]);
  });
});

describe("matchesInstallment", () => {
  const plan = { installmentAmount: 0.96, installmentsTotal: 3, firstInstallmentDate: "2026-11-04T00:00:00Z" };
  it("mismo importe y plan en curso", () => {
    expect(matchesInstallment(plan, 0.96, d("2026-12-04"))).toBe(true);
    expect(matchesInstallment(plan, 1.5, d("2026-12-04"))).toBe(false);
  });
  it("acepta la última cuota cobrada unos días tarde, pero no meses después", () => {
    expect(matchesInstallment(plan, 0.96, d("2027-01-10"))).toBe(true);
    expect(matchesInstallment(plan, 0.96, d("2027-03-01"))).toBe(false);
  });
});
