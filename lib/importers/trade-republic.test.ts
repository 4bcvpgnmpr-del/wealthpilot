import { describe, expect, it } from "vitest";
import { parseCsv, parseTradeRepublicCsv } from "./trade-republic";

// Mismo formato que el "Exportar transacciones" de Trade Republic (datos inventados)
const HEADER =
  '"datetime","date","account_type","category","type","asset_class","name","symbol","shares","price","amount","fee","tax","currency","original_amount","original_currency","fx_rate","description","transaction_id","counterparty_name","counterparty_iban","payment_reference","mcc_code"';
const topUp = (id: string, d: string) =>
  `"${d}T18:58:22.171013Z","${d}","DEFAULT","CASH","CUSTOMER_INPAYMENT","","Persona Ejemplo","","","","10.100000","-0.10","","EUR","","","","Card Top up with ****0000","${id}","Persona Ejemplo","","",""`;
const buy = (id: string, d: string, shares: string, price: string, amount = "-10.00", fee = "") =>
  `"${d}T15:19:15.058Z","${d}","DEFAULT","TRADING","BUY","FUND","Core S&P 500 USD (Acc)","IE00B5BMR087","${shares}","${price}","${amount}","${fee}","","EUR","","","","Savings plan execution IE00B5BMR087 iShares VII plc - iShares Core S&P 500 UCITS ETF USD (Acc), quantity: ${shares}","${id}","","","",""`;

const CSV = [
  HEADER,
  topUp("t-1", "2026-11-15"),
  buy("b-1", "2026-11-16", "0.0136450000", "732.8200000000"),
  topUp("t-2", "2026-11-16"),
  buy("b-2", "2026-11-23", "0.0139320000", "717.7600000000"),
  buy("b-3", "2026-12-02", "0.0135570000", "737.5800000000"),
  "",
].join("\n");

describe("parseCsv", () => {
  it("respeta comillas, comas dentro de campos y comillas escapadas", () => {
    expect(parseCsv('a,"b, c","d ""x"""\r\n1,2,3\n')).toEqual([
      ["a", "b, c", 'd "x"'],
      ["1", "2", "3"],
    ]);
  });
});

describe("CSV de Trade Republic", () => {
  it("extrae solo las compras, con participaciones, precio e importe exactos", () => {
    const r = parseTradeRepublicCsv(CSV);
    expect(r.ignored).toBe(2); // las recargas con tarjeta
    expect(r.trades).toHaveLength(3);
    expect(r.trades[0]).toEqual({
      externalId: "b-1",
      datetime: "2026-11-16T15:19:15.058Z",
      date: "2026-11-16",
      side: "BUY",
      isin: "IE00B5BMR087",
      name: "Core S&P 500 USD (Acc)",
      shares: 0.013645,
      price: 732.82,
      amount: 10,
      fee: 0,
      savingsPlan: true,
    });
  });

  it("ordena por fecha y no repite una operación duplicada en el archivo", () => {
    const r = parseTradeRepublicCsv([HEADER, buy("b-2", "2026-11-23", "0.5", "20"), buy("b-1", "2026-11-16", "0.5", "20"), buy("b-1", "2026-11-16", "0.5", "20")].join("\n"));
    expect(r.trades.map((t) => t.externalId)).toEqual(["b-1", "b-2"]);
  });

  it("guarda la comisión aparte (una compra puntual con 1 € de comisión)", () => {
    const r = parseTradeRepublicCsv([HEADER, buy("b-9", "2026-12-03", "0.1", "500", "-50.00", "-1.00")].join("\n"));
    expect(r.trades[0]).toMatchObject({ amount: 50, fee: 1 });
  });

  it("rechaza archivos que no son el CSV de Trade Republic", () => {
    expect(() => parseTradeRepublicCsv("fecha,importe\n2026-01-01,10")).toThrow(/Trade Republic/);
    expect(() => parseTradeRepublicCsv("")).toThrow(/vacío/);
  });

  it("avisa y omite operaciones en otra divisa o con datos incompletos", () => {
    const usd = buy("b-7", "2026-12-01", "1", "100").replace(',"EUR",', ',"USD",');
    const broken = buy("b-8", "2026-12-01", "", "100");
    const r = parseTradeRepublicCsv([HEADER, usd, broken].join("\n"));
    expect(r.trades).toHaveLength(0);
    expect(r.warnings).toHaveLength(2);
  });
});
