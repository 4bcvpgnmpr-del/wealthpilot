import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { InvestmentsManager } from "@/components/dashboard/investments-manager";
import { normalizeInvestment } from "@/lib/investments/client";
import { hasPriceProvider } from "@/lib/prices/eodhd";

export default async function InversionesPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/login");
  const userId = (session.user as any).id as string;

  const portfolio = await prisma.portfolio.findUnique({
    where: { userId },
    include: { investments: { orderBy: { createdAt: "desc" }, include: { components: { orderBy: { createdAt: "asc" } } } } },
  });

  const serializedInvestments = (portfolio?.investments ?? []).map(normalizeInvestment);

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <header>
        <p className="eyebrow text-mist-400 mb-2">Cartera</p>
        <h1 className="figure text-3xl font-medium mb-1">Inversiones</h1>
        <p className="text-sm text-ink-600 dark:text-mist-400">
          Tu cartera: valor actual, lo que has aportado, rentabilidad y distribución. Los ETF con símbolo se actualizan solos cada día.
        </p>
      </header>

      <InvestmentsManager initialInvestments={serializedInvestments} priceProviderEnabled={hasPriceProvider()} />
    </div>
  );
}
