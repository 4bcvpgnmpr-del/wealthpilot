"use client";

import { useEffect, useState } from "react";
import { extractApiError } from "@/lib/money/client";

type Token = { id: string; name: string; prefix: string; lastUsedAt: string | null; createdAt: string };

const when = (iso: string) =>
  new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

/**
 * Conectar tu móvil: una clave personal para que MacroDroid (Android) envíe cada
 * notificación de pago del banco a /api/capture. El banco no interviene y no se
 * comparte ninguna contraseña; la clave se puede revocar cuando quieras.
 */
export function PhoneConnect() {
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [origin, setOrigin] = useState("https://tu-app.vercel.app");

  useEffect(() => {
    setOrigin(window.location.origin);
    fetch("/api/tokens")
      .then((r) => (r.ok ? r.json() : []))
      .then(setTokens)
      .catch(() => setTokens([]));
  }, []);

  async function create() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Mi móvil" }),
    }).catch(() => null);
    setBusy(false);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) return setError(extractApiError(data, "No se pudo crear la clave."));
    const { token, ...row } = data;
    setFresh(token);
    setTokens([row, ...(tokens ?? [])]);
  }

  async function revoke(t: Token) {
    if (!window.confirm(`¿Desconectar «${t.name}» (${t.prefix}…)? El móvil dejará de poder enviar pagos.`)) return;
    const res = await fetch(`/api/tokens/${t.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) return setError("No se pudo revocar la clave.");
    setTokens((tokens ?? []).filter((x) => x.id !== t.id));
  }

  const url = `${origin}/api/capture?format=text`;
  // La clave va al principio del texto: así no hace falta configurar cabeceras
  const body = `${fresh ?? "TU_CLAVE"} [app_name] [notification_title] [notification]`;
  const classifyUrl = `${origin}/mi-dinero?tab=gastos#por-clasificar`;

  return (
    <section id="movil" className="card p-5 scroll-mt-4">
      <div className="flex items-center gap-3 mb-3">
        <div className="w-10 h-10 rounded-lg bg-wealth-100 dark:bg-wealth-500/15 flex items-center justify-center shrink-0">
          <i className="ti ti-device-mobile text-lg text-wealth-500" aria-hidden="true" />
        </div>
        <div>
          <p className="text-sm font-medium">Conectar tu móvil</p>
          <p className="text-xs text-ink-600 dark:text-mist-400">Pagos e ingresos del banco apuntados solos (Android)</p>
        </div>
      </div>

      <p className="text-sm text-ink-600 dark:text-mist-400 leading-relaxed">
        Cuando pagas, tu banco te manda una notificación. La app gratuita <strong className="font-medium text-ink-900 dark:text-mist-100">MacroDroid</strong> la
        lee y la envía aquí: pagos y recibos se apuntan en <em>Gastos</em>; transferencias, Bizum, nómina o pensión, en{" "}
        <em>Ingresos</em>. Si el comercio o quien te paga es nuevo, eliges la categoría de un toque y la próxima vez se
        clasifica solo. No das ninguna contraseña del banco.
      </p>

      {error && <p className="text-xs text-signal-red mt-3">{error}</p>}

      {tokens && tokens.length > 0 && (
        <ul className="mt-4 divide-y divide-mist-100 dark:divide-ink-700">
          {tokens.map((t) => (
            <li key={t.id} className="flex items-center gap-3 py-2.5">
              <i className="ti ti-key text-mist-400" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-sm">{t.name} <span className="mono-data text-xs text-mist-400">{t.prefix}…</span></p>
                <p className="text-[11px] text-ink-600 dark:text-mist-400">
                  {t.lastUsedAt ? `Último pago recibido: ${when(t.lastUsedAt)}` : "Todavía no ha enviado ningún pago"}
                </p>
              </div>
              <button onClick={() => revoke(t)} className="text-xs text-ink-600 dark:text-mist-400 hover:text-signal-red">
                Desconectar
              </button>
            </li>
          ))}
        </ul>
      )}

      {fresh ? (
        <div className="mt-4 rounded-lg border border-wealth-500/40 bg-wealth-100/60 dark:bg-wealth-500/10 p-3">
          <p className="text-xs font-medium mb-1.5">Tu clave (cópiala ahora: no se volverá a mostrar)</p>
          <CopyField value={fresh} />
        </div>
      ) : (
        <button onClick={create} disabled={busy} className="btn-accent w-full mt-4">
          <i className="ti ti-plus" aria-hidden="true" />
          {busy ? "Generando…" : tokens?.length ? "Generar otra clave" : "Generar clave para el móvil"}
        </button>
      )}

      <details className="mt-4 group" open={Boolean(fresh)}>
        <summary className="text-sm font-medium cursor-pointer select-none list-none flex items-center gap-1.5">
          <i className="ti ti-chevron-right transition-transform group-open:rotate-90" aria-hidden="true" />
          Cómo configurarlo en MacroDroid (5 minutos)
        </summary>
        <ol className="mt-3 space-y-4 text-sm text-ink-600 dark:text-mist-400 list-decimal pl-5 marker:text-mist-400">
          <li>
            Instala <strong className="font-medium text-ink-900 dark:text-mist-100">MacroDroid</strong> desde Google Play y,
            cuando te lo pida, dale <em>Acceso a notificaciones</em>.
          </li>
          <li>
            <strong className="font-medium text-ink-900 dark:text-mist-100">Añadir macro → Disparador:</strong> Notificación →
            <em> Notificación recibida</em> → Seleccionar aplicaciones: <strong className="font-medium">BBVA</strong> y{" "}
            <strong className="font-medium">WiZink</strong>. Texto: <em>cualquiera</em> (WealthPilot descarta solo lo que no es
            un pago: transferencias, recibos, extractos, códigos…).
          </li>
          <li>
            <strong className="font-medium text-ink-900 dark:text-mist-100">Acción:</strong> Conectividad →{" "}
            <em>Petición HTTP</em>:
            <dl className="mt-2 space-y-2">
              <Row label="Método">POST</Row>
              <Row label="URL"><CopyField value={url} /></Row>
              <Row label="Cuerpo">
                <span className="block text-[11px] mb-1">
                  Pestaña «Cuerpo de contenido», tipo <code className="mono-data">text/plain</code>, con este texto (empieza por tu
                  clave{fresh ? ", ya incluida" : ": cambia TU_CLAVE por la tuya"}):
                </span>
                <CopyField value={body} />
              </Row>
              <Row label="Respuesta">
                Crea en la macro una variable local de texto llamada <code className="mono-data">respuesta</code> y, en la pestaña
                «Respuesta», guarda ahí el contenido. Marca también «Bloquear las siguientes acciones hasta completar».
              </Row>
            </dl>
          </li>
          <li>
            <strong className="font-medium text-ink-900 dark:text-mist-100">Acción:</strong> Notificación →{" "}
            <em>Mostrar notificación</em> con el texto <code className="mono-data">{"{lv=respuesta}"}</code>. Verás, por ejemplo,
            «3,70 € en Bar Central. Toca para elegir en qué gasto va». Para que al tocarla se abra la pantalla de clasificar,
            elige como acción al pulsar abrir esta dirección:
            <div className="mt-2"><CopyField value={classifyUrl} /></div>
          </li>
          <li>
            En Ajustes de Android → Aplicaciones → MacroDroid, activa sus <em>Notificaciones</em> (si no, no verás nada).
          </li>
          <li>Guarda la macro y paga algo pequeño: en unos segundos aparecerá en <em>Mi dinero → Gastos</em>.</li>
        </ol>
      </details>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[72px_1fr] gap-2 items-start">
      <dt className="eyebrow text-mist-400 pt-1.5">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* el navegador no deja copiar: el texto se puede seleccionar a mano */
    }
  }
  return (
    <div className="flex items-stretch gap-1.5">
      <code className="mono-data flex-1 min-w-0 break-all rounded-md bg-mist-100 dark:bg-ink-800 px-2 py-1.5 text-[11px] text-ink-900 dark:text-mist-100 select-all">
        {value}
      </code>
      <button
        onClick={copy}
        aria-label="Copiar"
        className="shrink-0 w-8 rounded-md border border-mist-200 dark:border-ink-700 flex items-center justify-center text-ink-600 dark:text-mist-400 hover:text-wealth-500"
      >
        <i className={`ti ${copied ? "ti-check text-wealth-500" : "ti-copy"}`} aria-hidden="true" />
      </button>
    </div>
  );
}
