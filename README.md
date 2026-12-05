# WealthPilot

Aplicación de planificación financiera personal e inversión orientativa. Ver el brief original para el alcance completo (secciones 1–20).

## Estado actual — Fase 1 y arranque de Fase 2

Implementado en esta pasada:

- **Arquitectura**: Next.js 14 (App Router) + TypeScript + Prisma + PostgreSQL
- **Base de datos**: esquema Prisma completo (`prisma/schema.prisma`) con las 16 entidades del spec
- **Autenticación**: NextAuth (credentials + adapter Prisma), registro con contraseña hasheada (bcrypt)
- **Motor financiero** (`lib/finance-engine/core.ts`): funciones puras y testeadas —
  flujo mensual, progreso de objetivos, crecimiento compuesto con 3 escenarios
- **Sistema de puntuación de riesgo** (`lib/risk-profile/scoring.ts`): documentado, configurable, auditable
- **Arquitectura de brokers** (`lib/brokers/adapter.ts`): patrón adapter, todos marcados "Integración pendiente" (Fase 10, sin datos simulados)
- **Integración con Claude** (`lib/ai/financial-assistant.ts`): construye contexto real desde la BD, nunca inventa datos, guarda el historial
- **Dashboard**: server component con datos reales de Prisma, estados vacíos honestos cuando faltan datos (sin gráficas decorativas)
- **Login / registro**: funcionales contra la base de datos

## Cómo arrancar

**¿Quieres verla funcionando en una URL real sin instalar nada localmente?** Sigue **[DEPLOY.md](./DEPLOY.md)** — despliegue en Vercel + base de datos Neon, paso a paso.

Para desarrollo local:

```bash
cp .env.example .env
# rellenar DATABASE_URL, NEXTAUTH_SECRET, ANTHROPIC_API_KEY

npm install
npm run prisma:generate
npm run prisma:migrate   # crea las tablas
npm run dev
```

## Límite de funciones serverless en Vercel (plan Hobby)

El plan Hobby de Vercel permite un máximo de 12 funciones serverless por deployment.
Cada archivo `route.ts` dentro de `app/api` cuenta como una función independiente.
Los endpoints CRUD (income, expenses, assets, liabilities, goals) se consolidaron
usando rutas dinámicas opcionales de Next.js (`app/api/income/[[...id]]/route.ts`),
de modo que la colección (`GET`/`POST` sin id) y el recurso individual
(`GET`/`PATCH`/`DELETE` con id) viven en un mismo archivo. Esto bajó el conteo de
15 a 10 funciones, sin cambiar ninguna URL ni el comportamiento de la API — el
frontend sigue llamando a `/api/income` y `/api/income/{id}` exactamente igual.

## Validación contra base de datos real

El esquema (`prisma/schema.prisma`) se ha probado contra una instancia real de PostgreSQL 16:

- Las 19 tablas se crean sin errores (`prisma/migrations/0001_init/migration.sql`)
- Se insertaron datos reales (usuario, ingresos, gastos, un objetivo) y el motor financiero
  (`lib/finance-engine/core.ts`) calculó correctamente sobre ellos: capacidad de ahorro,
  disponible para invertir y progreso de objetivo
- Se verificó `ON DELETE CASCADE`: al borrar un usuario, sus ingresos/gastos/objetivos
  se eliminan automáticamente sin dejar registros huérfanos

**Nota honesta sobre este sandbox**: el motor binario de Prisma (`libquery_engine`) se
descarga de `binaries.prisma.sh`, un dominio fuera de la whitelist de red de este entorno,
así que `prisma generate` / `prisma migrate dev` no pueden ejecutarse aquí. Por eso el DDL
de `migration.sql` se escribió a mano (idéntico al schema) y se aplicó con `psql` directamente
para validar el modelo de datos. **En un entorno normal sin esa restricción de red, usa
`npm run prisma:migrate` como de costumbre** — no hace falta este rodeo.

Consecuencia de lo anterior: `npx tsc --noEmit` marca ~13 errores de tipo `implicit any` en
`dashboard/page.tsx` y `mi-dinero/page.tsx`, todos en callbacks de `.map()`/`.reduce()` sobre
resultados de Prisma. Esto ocurre porque sin el cliente generado, TypeScript no conoce los
tipos `Income`, `Expense`, etc. En cuanto se ejecute `npm run prisma:generate` en un entorno
con acceso de red normal, estos tipos se infieren automáticamente y los errores desaparecen
sin tocar el código.

## Tests

```bash
npm run test
```

Cubre el motor financiero (`lib/finance-engine/core.test.ts`): flujo mensual, progreso de objetivos y crecimiento compuesto.

## Estado — Fase 2 completa

- CRUD completo de ingresos, gastos, activos y deudas: API REST (`app/api/income`, `/expenses`, `/assets`, `/liabilities`, cada uno con colección + `[id]`) y UI en `/mi-dinero` con pestañas, formularios validados y listas con borrado
- Todas las rutas verifican sesión y filtran por `userId` (`lib/session.ts`)
- Validación de inputs con Zod en cada endpoint, tanto en creación como en edición
- La página `/mi-dinero` muestra un resumen en vivo (capacidad de ahorro, disponible para invertir, deudas totales) calculado con el mismo motor financiero puro y testeado de la Fase 1 — nunca se recalcula la lógica en el frontend

## Estado — Fase 3 completa

- CRUD completo de objetivos: API REST (`app/api/goals`, colección + `[id]`) y UI en `/objetivos`
- Cada tarjeta de objetivo usa `calculateGoalProgress` (motor de Fase 1) para mostrar: % completado, cantidad faltante, meses restantes, aportación necesaria y si la aportación actual del usuario es suficiente ("en camino" / "insuficiente")
- Validación con Zod, sesión verificada y filtrado por `userId` en cada endpoint
- **Hallazgo real durante la validación**: al probar con fechas reales que cruzan un año bisiesto, `monthsRemaining` da 25 en vez de 24 para un plazo "de 2 años" — es la aproximación esperada de 30,44 días/mes (no un error), pero se documentó con un test permanente para que no sorprenda más adelante

## Estado — Fase 4 completa

- Cuestionario de perfil de riesgo en `/perfil-riesgo`: 6 preguntas, selección tipo botón (no dropdowns), envía respuestas a `/api/risk-profile`
- El cálculo vive únicamente en `lib/risk-profile/scoring.ts` (Fase 1) — la ruta API nunca decide el resultado por su cuenta, solo lo persiste
- `upsert` por `userId`: repetir el cuestionario actualiza el perfil existente en vez de duplicarlo (verificado contra Postgres real)
- El resultado muestra la categoría, una explicación en lenguaje llano, y un desglose expandible con la contribución ponderada de cada pregunta — así el usuario puede ver por qué se le asignó ese perfil, no solo el resultado
- Tests permanentes añadidos en `lib/risk-profile/scoring.test.ts`: casos extremos (conservador/agresivo), verificación de que los pesos suman 1.0, y que el breakdown es consistente

## Estado — Fase 5 completa

- Cartera de inversiones: API consolidada en `app/api/investments/[[...id]]/route.ts` (11 funciones totales, dentro del límite de Vercel Hobby) — crea automáticamente el `Portfolio` del usuario si no existe
- UI en `/inversiones`: formulario con ticker/ISIN opcionales, categoría, cantidad, precios y fecha de compra
- Motor de cálculo puro y testeado (`lib/finance-engine/portfolio.ts`): rentabilidad €/%, peso de cada activo, distribución por categoría — validado contra Postgres real con una cartera ETF+Bitcoin

## Estado — Fase 6 completa

- Simulador en `/simulador`: recálculo instantáneo en el cliente (matemática pura, sin llamada a servidor), usando `simulateThreeScenarios` de Fase 1
- Sliders para capital inicial, aportación mensual, crecimiento anual de la aportación, años e inflación — actualiza el gráfico al instante al mover cualquiera
- Gráfico de líneas (Recharts) con los 3 escenarios (conservador 4%, moderado 7%, optimista 9%) superpuestos
- Tarjetas de resultado final por escenario: valor nominal, valor real ajustado a inflación, total aportado y crecimiento

## Estado — Fase 7 completa

- Motor de asignación de inversión (`lib/finance-engine/allocation.ts`): tabla documentada de distribución base por perfil de riesgo (5 categorías × 4 clases de activo), determinista y testeada — no es una caja negra ni una IA decidiendo cifras
- API en `app/api/investment-plan` (GET calcula sin guardar, POST genera y persiste `InvestmentPlan` + `Recommendation` con snapshot de los datos usados, para trazabilidad)
- UI en `/plan-inversion`: capital disponible, distribución propuesta con barra de composición, **por qué** de la propuesta, **qué riesgo tiene** explícito, y el disclaimer obligatorio de "propuesta orientativa, no es una orden de inversión" (spec sección 20)
- Validado contra Postgres real: usuario con 750€ disponibles y perfil EQUILIBRADO → 337,50€ ETF / 187,50€ renta fija / 112,50€ USA / 112,50€ liquidez
- **Nota de límite**: con esta fase llegamos a 12 funciones serverless — el máximo exacto del plan Hobby de Vercel. (Actualizado: tras unificar las rutas de Mi Dinero, el proyecto usa 9.)

## Estado — Fase 8 completa

- Chat de Análisis IA en `/analisis-ia`: historial de conversaciones en el lateral, sugerencias de preguntas, respuestas en streaming visual (indicador de "escribiendo")
- Reutiliza el endpoint `app/api/ai/chat` ya construido en Fase 1 (sin crear función nueva — seguimos en 12, el límite de Vercel Hobby) — le añadí un `GET` para listar/cargar conversaciones pasadas
- El motor (`lib/ai/financial-assistant.ts`) construye el contexto SIEMPRE desde datos reales de la base de datos; si algo falta, el system prompt le indica a Claude decirlo explícitamente en vez de inventar cifras
- Actualizado el modelo a `claude-sonnet-5` (el anterior estaba desactualizado)
- Guardado de historial validado contra Postgres real: conversación + mensajes usuario/asistente

## Estado — Fase 9 completa

- Motor de alertas (`lib/finance-engine/alerts.ts`): reglas puras y testeadas para cada tipo del spec — disponible mensual, progreso de objetivos (50/75/100%), fondo de emergencia bajo, cambio de cartera, aportación insuficiente
- API consolidada en `app/api/alerts/[[...id]]/route.ts`: el `GET` recalcula alertas candidatas a partir de datos reales, evita duplicados (clave `type+mensaje`), y las persiste; `PATCH` marca como leída o activa/desactiva; `DELETE` borra
- **Para hacer sitio a esta función nueva sin superar el límite de 12 de Vercel**, eliminé `app/api/finance/summary` — era código muerto, ningún componente lo llamaba (el Dashboard y Mi Dinero ya calculan el flujo directamente en el servidor)
- UI en `/alertas`: lista con icono por tipo, distinción visual leída/no leída, activar/desactivar por alerta, borrar
- Validado contra Postgres real: alerta de disponible mensual (500€) y de objetivo al 60% (cruza el umbral del 50%), más verificación de que la deduplicación por `type+message` evita duplicados

## Estado — Fase 10 completa (10 de 10 fases del plan original)

- UI de Plataformas en `/plataformas`: lee la lista de brokers **directamente del registro real** (`BROKER_ADAPTER_REGISTRY` en `lib/brokers/adapter.ts`), no de una lista duplicada — si algún adapter pasa a implementarse de verdad, se reflejaría aquí sin tocar la página
- Cada tarjeta muestra claramente "Integración pendiente" y explica, al pulsar "Conectar", que la arquitectura (adapters, tokenización) ya está lista pero la conexión real aún no — tal como exige el spec (sección 18: nada de integraciones simuladas)
- **Sin endpoints nuevos**: como no hay ninguna conexión real que gestionar todavía, esta fase es puramente informativa del lado del cliente — seguimos en 12 funciones

## Mejora — Edición, categorías propias e iconos en Mi Dinero

- **Edición**: cada ingreso, gasto, activo y deuda tiene un botón de lápiz que carga el movimiento en el formulario ("Guardar cambios" / "Cancelar"). Borrar ahora pide confirmación y, si falla, el movimiento vuelve a la lista en vez de desaparecer en silencio
- **Categorías propias**: chip "+ Nueva" en el selector de categoría (nombre + icono). Se pueden renombrar, cambiar de icono o borrar con el lápiz del chip. Al renombrar, los movimientos que la usaban pasan al nombre nuevo en la misma transacción; al borrar, los movimientos se conservan con su nombre como texto
- **Iconos**: cada movimiento puede tener su propio emoji; si no, usa el de su categoría. Fuente única de categorías e iconos predefinidos en `lib/money/categories.ts`
- **Esquema**: `Asset.type` deja de ser el enum rígido `AssetType` y pasa a texto (como el resto), columna `icon` en las 4 tablas y nueva tabla `user_categories` — migración `0002_custom_categories_icons`, validada contra Postgres 16 real con datos existentes
- **Funciones de Vercel: de 12 a 9.** Las 4 rutas de Mi Dinero más la nueva de categorías viven en un solo archivo, `app/api/[resource]/[[...id]]/route.ts`, con las mismas URLs de siempre (las rutas estáticas como `/api/goals` tienen prioridad sobre el segmento dinámico)
- **Arreglos encontrados por el camino**:
  - Al cambiar de pestaña se perdía lo recién añadido hasta recargar (las pestañas se desmontaban). Ahora permanecen montadas y las tarjetas de resumen se refrescan al guardar
  - Los mensajes de validación de campo (Zod `fieldErrors`) nunca se mostraban; ahora sí
  - Los botones de editar/borrar solo aparecían con hover, así que en el móvil eran invisibles; ahora se ven siempre en pantallas táctiles
  - `Alert.type` era enum en Prisma pero `TEXT` en la base de datos y el tipo `AlertType` no existía, lo que hacía fallar el guardado de alertas — migración `0003_fix_alert_type_enum`
- Por primera vez se generaron los tipos de Prisma en el sandbox (`prisma generate --no-engine`), así que el código nuevo y `mi-dinero/page.tsx` se han verificado con `tsc --strict` sin errores. La ruta unificada se probó con 13 tests contra una base de datos en memoria (validación, edición parcial, aislamiento entre usuarios, rename en cascada, duplicados); `lib/money/categories.test.ts` añade 5 tests permanentes

## Mejora — Edición e iconos en Objetivos e Inversiones

- Lápiz en cada objetivo y en cada posición de la cartera: el formulario de arriba pasa a modo edición ("Guardar cambios" / "Cancelar"). En Inversiones esto permite por fin actualizar el **precio actual** sin borrar y recrear la posición
- Icono propio (emoji) por objetivo e inversión, con icono por defecto según tipo/categoría (`GOAL_TYPE_ICONS`, `INVESTMENT_CATEGORY_ICONS` en `lib/money/categories.ts`). Migración `0004_goal_investment_icons`
- Aquí las categorías siguen siendo fijas a propósito: el tipo de objetivo y la categoría de inversión los usan el motor de alertas, la distribución de la cartera y el plan de inversión
- Borrar pide confirmación y, si falla, el elemento vuelve a la lista; botones visibles en pantallas táctiles; el Dashboard se refresca al guardar
- Sin endpoints nuevos (las rutas ya tenían PATCH): siguen siendo 9 funciones. Verificado con `tsc --strict` y 5 tests de ejecución de ambas rutas (edición parcial sin perder el icono, aislamiento entre usuarios, categoría fuera del enum rechazada)

## Mejora — Gráfica de evolución del patrimonio

- Nueva gráfica en el Dashboard con la evolución del patrimonio neto, con tooltip que desglosa activos, inversiones y deudas, variación desde el inicio y vista en tabla
- **Datos reales, nada inventado**: activos, deudas e inversiones solo guardan su valor actual, así que se añade la tabla `wealth_snapshots` (migración `0005_wealth_snapshots`) con una foto por usuario y día. Se guarda al abrir el Dashboard y al crear, editar o borrar activos, deudas o inversiones. La historia empieza el día en que se aplicó la migración; con una sola foto se muestra un estado vacío honesto en vez de una línea
- Hasta ~3 meses de historia, un punto por día con foto; después, un punto por mes (valor de cierre). Eje X de tiempo real (no rellena ni interpola huecos)
- El cálculo del patrimonio vive ahora en `lib/finance-engine/wealth.ts` (puro, 9 tests) y lo usan tanto el Dashboard como las fotos
- Color de la línea (wealth-500) validado para contraste y legibilidad en modo claro y oscuro. Sin endpoints nuevos: siguen siendo 9 funciones

## Mejora — Seguimiento de inversiones: precios automáticos y aportaciones

- **Dos formas de seguir una inversión**: *por participaciones* (ETF, acciones: participaciones × precio) o *por valor total* (PIAS, seguros de ahorro, planes: el valor lo apunta el usuario)
- **Precio automático** para inversiones por participaciones con símbolo de cotización (p. ej. `SXR8.XETRA`), vía EODHD (plan gratuito, 20 consultas/día). Buscador por nombre, ticker o ISIN en el formulario. Caché por símbolo (`price_quotes`) compartida: como mucho una consulta por símbolo y día
- **Tarea diaria** (`vercel.json`, 21:00 UTC): actualiza precios, registra las aportaciones periódicas vencidas y guarda la foto de patrimonio de todos los usuarios con datos. Protegida con `CRON_SECRET`. Vive dentro de `app/api/investments/[[...id]]`, así que **siguen siendo 9 funciones**
- **Aportaciones**: botón *Aportar* en cada inversión con historial (se pueden borrar y se deshacen). En ETF compran participaciones y recalculan el precio medio; en valor total suman al aportado y al valor. **Aportación periódica** opcional (semanal o mensual) que se registra sola, con recuperación de atrasadas (máx. 12) y sin duplicados
- **Recordatorios** en Alertas: valor manual sin actualizar en más de 35 días, y errores al obtener un precio
- Motor puro `lib/finance-engine/contributions.ts` (15 tests). La ruta se probó de punta a punta contra Postgres 16 real con el motor de consultas de Prisma (16 pruebas: precio al crear, caché, aportar y deshacer, periódicas atrasadas, recordatorios, aislamiento entre usuarios, cron con secreto)
- Variables nuevas en Vercel: `EODHD_API_KEY` (opcional: sin ella todo funciona con precios a mano) y `CRON_SECRET`. Migración `0006_investment_tracking` (solo añade columnas y una tabla)

## Mejora — Carteras de fondos (PIAS unit linked con valor automático)

- Tercer tipo de inversión, **Cartera de fondos** (`valuation = BASKET`): una lista de fondos (`investment_components`) con sus participaciones; el valor de la inversión es la suma de participaciones × valor liquidativo de cada fondo
- El precio de cada fondo se actualiza solo con su símbolo EODHD (`ISIN.EUFUND`) en la tarea diaria y en *Actualizar precios*, una consulta por fondo y día (caché compartida)
- Las aportaciones (manuales y periódicas) se reparten entre los fondos según su peso actual; se guarda el desglose (`transactions.breakdown`) para poder deshacerlas exactamente
- Panel *Fondos* en la fila: peso, participaciones, precio y estado de cada fondo; añadir fondo con saldo + VL del extracto (calcula las participaciones exactas, que el extracto redondea) y ajustar cuando llega un extracto nuevo
- Una cartera no genera el recordatorio de "actualiza el valor"; sí avisa si algún fondo no tiene precio automático
- Motor puro `lib/finance-engine/basket.ts` (9 tests). 14 pruebas de punta a punta contra Postgres 16 real (crear, añadir fondos con precio, reparto y deshacer, ajuste con extracto, periódica, cron, aislamiento). Migración `0007_fund_baskets`. Siguen siendo 9 funciones
- Los datos concretos de una cartera (fondos, participaciones) **no van en el código** (el repositorio es público): se cargan desde la app o con SQL directo en la base de datos

## Mejora — Importar compras de Trade Republic (CSV oficial)

- Botón *Importar de Trade Republic* en Inversiones: se sube el CSV de "Exportar transacciones" de la app de Trade Republic. **Se lee en el navegador** (`lib/importers/trade-republic.ts`): el archivo, con nombre, IBAN y pagos con tarjeta, nunca llega al servidor; solo las compras que se confirman
- Reconoce cada ETF por ISIN (o por parecido de nombre la primera vez, y guarda el ISIN para las siguientes). Compras con participaciones, precio y comisión exactos; ignora recargas, pagos e intereses; las ventas se muestran pero aún no se importan
- **Sin duplicados**: cada operación guarda el `transaction_id` de Trade Republic (`transactions.externalId`, índice único por inversión). Se puede subir el mismo archivo las veces que haga falta
- **Sustituye las estimaciones**: si la app registró una aportación periódica automática esa semana (±3 días, mismo importe), la compra real la reemplaza con las participaciones exactas
- Las compras anteriores al alta de la inversión vienen desmarcadas (ya están en las participaciones introducidas)
- Lógica pura en `lib/finance-engine/import.ts` (6 tests) y lector (6 tests, también contra un CSV real); 5 pruebas de punta a punta contra Postgres real. Migración `0008_import_external_ids`. Sin endpoints nuevos: siguen siendo 9 funciones
- Por qué no una conexión directa: Trade Republic no tiene API pública para la cartera (PSD2 solo cubre la cuenta de efectivo y exige licencia), y las APIs no oficiales obligarían a guardar el PIN del usuario

## Mejora — Interés garantizado (seguros de ahorro y depósitos) y rescates

- Cuarto tipo de inversión, **Interés garantizado** (`valuation = INTEREST`), pensado para seguros de ahorro flexibles con tipo revisable (p. ej. Avanza Previsión) y depósitos
- Valor calculado cada día sin consultar a nadie: último saldo real conocido (`anchorValue`/`anchorDate`) + aportaciones y rescates posteriores, todo capitalizado al tipo anual neto (`interestRate`) de forma compuesta diaria. Motor puro `lib/finance-engine/interest.ts` (8 tests)
- Cambiar el tipo **no recalcula el pasado**: se toma como nuevo saldo de referencia el valor de ese día al tipo anterior. Introducir el saldo de un extracto corrige cualquier desviación de céntimos
- **Rescates** (también en inversiones por valor total): botón Aportar/Rescatar en el panel, nunca más de lo que vale, contador de rescates del año, y se pueden deshacer
- Aviso en Alertas al empezar cada trimestre para comprobar si la entidad ha cambiado el tipo (`rateSetAt`); se apaga al confirmar el tipo en el formulario
- La tarea diaria recalcula el valor aunque no haya movimientos. 12 pruebas de punta a punta contra Postgres real. Migración `0009_guaranteed_interest`. Siguen siendo 9 funciones

## Mejora — Pagos con tarjeta desde el móvil (gasto real del mes)

- **Captura automática (Android):** MacroDroid lee la notificación de pago del banco y la envía a `POST /api/capture` con una clave personal (`Authorization: Bearer wp_…`). El servidor extrae importe y comercio (formatos de BBVA y WiZink probados) y descarta lo que no es un pago: transferencias, Bizum, recibos, extractos, devoluciones, códigos y compras rechazadas. La misma notificación repetida en menos de 3 minutos no se duplica.
- **Clasificación de un toque:** un comercio conocido (supermercados, gasolineras, suscripciones, aerolíneas…) o ya aprendido se clasifica solo. Si es nuevo, queda «Por clasificar» en *Mi dinero → Gastos* con botones de categoría. Al elegir una, se aprende ese comercio (`merchant_rules`) y se clasifican también sus otros pagos pendientes.
- **Gastado este mes:** gastos reales del mes (pagos con tarjeta y gastos puntuales) por categoría, comparados con lo previsto (gastos recurrentes), con aviso cuando una categoría se pasa. Se puede navegar entre meses.
- **Claves del móvil** en *Plataformas → Conectar tu móvil*: se generan, se ven solo una vez, se guardan como hash SHA-256 y se pueden revocar (máximo 5). Incluye la guía de MacroDroid con los valores listos para copiar.
- Sin funciones serverless nuevas: `capture` y `tokens` viven en la ruta unificada `[resource]` (siguen siendo 9 de 12).
- Migración `0010_card_spending` (aditiva): `expenses.source/merchant/card/pending`, tablas `merchant_rules` y `api_tokens`.
- Lógica pura en `lib/finance-engine/spending.ts` (lectura de notificaciones, comercios y resumen del mes) con tests.

## Mejora — Ingresos y recibos desde el móvil

- La misma macro del móvil ahora también apunta **ingresos** (abonos de transferencia, Bizum recibidos, ingresos en tarjeta, nómina, pensión) en *Mi dinero → Ingresos → «Ingresado este mes»*, con «Por clasificar» de un toque y aprendizaje por pagador.
- Los **recibos domiciliados** (por ejemplo, PayPal) cuentan como gasto real. El recibo de la tarjeta de crédito (WiZink) se ignora, porque sus compras ya están apuntadas una a una.
- Siguen sin apuntarse: transferencias o Bizum enviados, devoluciones, retiradas en cajero, el redondeo a la hucha, códigos y operaciones rechazadas.
- Del concepto de un ingreso se eliminan números de documento, cuenta o tarjeta antes de guardarlo.
- Nueva categoría de ingreso por defecto: «Pensiones y ayudas».
- Migración `0011_bank_incomes` (aditiva): `incomes.source/merchant/card/pending` y `merchant_rules.kind`, para que las reglas de gastos y de ingresos no se mezclen.

## Mejora — Cuotas (compras a plazos y préstamos)

- Nueva pestaña **Cuotas** en *Mi dinero*. Cada compra a plazos se apunta con qué es, dónde se paga (PayPal, Aplázame, Klarna, WiZink, préstamo u otro), el importe de cada cuota, el número de cuotas, las ya pagadas y la fecha de la próxima.
- La app calcula por fecha cuántas van pagadas, lo pendiente, la próxima cuota y el mes en que termina (`lib/finance-engine/installments.ts`, con tests). Lo pendiente se actualiza solo al abrir Mi dinero o el Dashboard, y con el cron diario.
- Lo pendiente cuenta como deuda en el patrimonio. Las compras a plazos no aparecen en la pestaña Deudas, para no salir dos veces.
- Si llega por el móvil un recibo de ese proveedor con el importe de la cuota, se apunta solo como «Cuota …» en la categoría Préstamos.
- Migración `0012_installments` (aditiva): `liabilities.provider/installmentAmount/installmentsTotal/firstInstallmentDate`.

## Mejora — Dinero disponible ahora (banco + efectivo)

- Arriba de *Mi dinero*, **«Dinero disponible ahora»** suma las cuentas bancarias y el efectivo, sin inversiones. Los depósitos y otros ahorros se muestran aparte. Cada saldo se actualiza de un toque, y acepta coma decimal y punto de miles.
- Una cuenta vinculada a una app del banco (`assets.bank`, por ejemplo «BBVA») **se actualiza sola** con los avisos del móvil:
  - los pagos y recibos restan y los ingresos suman;
  - Bizum o transferencias enviadas y el recibo de la tarjeta de crédito restan, aunque no cuenten como gasto;
  - una retirada en cajero pasa del banco al efectivo.
- La respuesta al móvil termina con el saldo nuevo («· Saldo BBVA: 843,27 €»).
- Escribir el saldo a mano lo fija (`assets.balanceDate`): los avisos de antes ya no se aplican. Borrar un movimiento capturado lo devuelve al saldo.
- Migración `0013_live_balance` (aditiva).

## Mejora — Hucha del redondeo

- BBVA no avisa del traspaso del redondeo (el aviso «Redondeo en compras» es publicitario y no trae importe), así que la app lo calcula ella misma.
- Con una «Hucha redondeo» creada (`assets.bank = "REDONDEO"`), cada pago con la tarjeta de la cuenta vinculada aparta el redondeo al euro: 6,24 € → 0,76 €, que se restan de la cuenta y se suman a la hucha.
- La WiZink y los recibos no redondean. Borrar el pago deshace también su redondeo.
- La hucha se muestra como «Ahorro aparte» y no cuenta en el dinero disponible, salvo que se le cambie el tipo a cuenta bancaria.

## Qué falta

Las 10 fases del plan de desarrollo original están completas. Quedan pendientes, para cuando se decida priorizarlas:

- Implementar el primer adapter de broker real (cuando se decida cuál, y tras revisión legal del acceso a cuentas de terceros)
- Formularios completos del flujo de onboarding guiado (spec sección 16) — actualmente el registro lleva directo al Dashboard con estados vacíos
- Activar `ANTHROPIC_API_KEY` en producción para el chat de Análisis IA (Fase 8), pendiente de que el usuario decida sobre el coste
- Revisión legal de los disclaimers de "propuesta orientativa" frente a normativa de asesoramiento financiero regulado (MiFID II), tal como se señaló en el análisis de arquitectura inicial, antes de cualquier lanzamiento con usuarios reales
- Fase 7: endpoint `/api/finance/plan` que combina objetivos + perfil + capital disponible
- Fase 9: motor de alertas (cron/job)
- Fase 10: implementar el primer adapter real de broker cuando se decida cuál priorizar

## Notas de seguridad

- Ninguna credencial de broker se almacena en texto plano — `BrokerConnection` solo guarda tokens
- Todas las rutas API verifican sesión y filtran por `userId`
- Contraseñas hasheadas con bcrypt (12 rounds)

## Notas legales

Como se señaló en el análisis de arquitectura: antes de lanzar con usuarios reales, conviene que un abogado especializado en fintech revise los disclaimers de "propuesta orientativa" frente a normativa de asesoramiento financiero regulado (MiFID II en la UE).
