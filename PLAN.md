# Plan: Fiabilidad offline de Surtido y auditoria de colas offline
Objetivo general: que ninguna captura hecha offline se pierda en silencio al sincronizar (bug reportado: cajas escaneadas offline en Surtido no aparecen despues de sincronizar), y auditar el resto de colas offline.

Requisitos:
- R1. Pruebas que reproducen cada hipotesis de perdida en `syncSurtidoPendingQueue` (RED primero): (a) `create_session` rechazado de forma permanente (409 por sesion abierta de otro operador sin `force`, 4xx) borra la sesion y todos sus escaneos como huerfanos; (b) 4xx permanente sobre un escaneo (409, 422, 400) lo borra de `pendingSync`; (c) NO es un problema: `ConnectionBanner` ya avisa con un aviso de cantidad (`connection.surtidoRejected`); el problema real es que el aviso solo da un numero y el item rechazado se borra sin dejar dead letter. Cubrelo con una prueba de regresion del aviso, sin cambiarlo salvo que haga falta.
- R2. Nada se descarta en silencio: todo item de `pendingSync` rechazado para siempre (incluidos los huerfanos por sesion no creada) se guarda como dead letter (`useDeadLetterStore` / `queueItemToLetter`) con motivo, y queda visible en la pantalla de pendientes rechazados existente; el aviso por cantidad existente se mantiene.
- R3. Un `create_session` rechazado con 409 por sesion abierta de otro operador NO descarta sus escaneos sin registro: van a dead letters con motivo claro y nombre de la orden; nunca se pierden sin rastro.
- R4. Los escaneos reenviados conservan la hora original: el cliente envia `scanned_at` (ISO) en cada evento encolado y el backend (`POST /scan-event` y `/scan-event/manual`) lo acepta solo si es valido, no futuro y no mas antiguo que 7 dias; si falta o es invalido usa la hora del servidor como hoy. Conteos, estados y reportes no cambian con eventos en linea.
- R5. Auditoria de DropScan, Despacho, Inventario y Recepcion (`offlineSync.js`, stores, pantallas de captura): informe en `docs/superpowers/plans/2026-12-03-auditoria-offline.md` con hallazgos por modulo (perdida de eventos, descartes silenciosos, remapeo de ids temporales, reintentos, propiedad del usuario, duplicados), cada uno con archivo y linea; las correcciones criticas se planean como pasos nuevos tras mostrar el informe.
- R6. Revision de seguridad y calidad del diff `main...HEAD` (backend de importadores, permisos, SQL parametrizado, multi-tenant, limites) en el mismo informe.
- R7. Suites completas en verde: backend 728, frontend 1164 como linea base.

Supuestos de Claude (corregibles):
- S1. Tope de antiguedad de `scanned_at`: 7 dias.
- S2. Los pasos 3 y 4 los hace Codex en solo lectura y Claude verifica cada hallazgo contra el codigo antes de darlo por bueno.
- S3. Publicar (merge a `main`, push, despliegue) NO esta en este plan: se hace aparte, con confirmacion, tras la auditoria.

Contexto del proyecto: monorepo `backend` (Express, vitest) y `frontend` (React, vite, vitest). Reenvio de Surtido: `frontend/src/modules/Surtido/services/surtidoSync.js`, cola `frontend/src/modules/Surtido/stores/surtidoStore.js` (`pendingSync`), captura en `frontend/src/modules/Surtido/pages/Validacion.jsx` (`addEventMut`, `addManualEventMut`, creacion de sesion, intervalo de 30 s). Dead letters: `frontend/src/core/stores/deadLetterStore.js`, `core/services/offlineRejections.js` (`queueItemToLetter`), `core/stores/offlineStore.js` (`addDeadLetter`). Backend: `backend/src/modules/wms/routes/wms.routes.js` (`POST /scan-session`, `/scan-event`, `/scan-event/manual`). Banner: `ConnectionBanner` (ubicar con grep). Reglas: sin emojis ni guiones largos, inmutabilidad, archivos nuevos < 400 lineas (`Validacion.jsx` y `wms.routes.js` son enormes: ediciones minimas), textos con `t()` en es y zh, sin dependencias nuevas, sin conectarse a ninguna base.
Pruebas: backend `cd backend && npx vitest run --exclude '**/multiTenantIsolation.test.js'`; frontend `cd frontend && npx vitest run && npm run build`.

Fuera de alcance: publicar, migraciones, cambiar flujos de captura de otros modulos sin aprobacion, idempotencia de sesiones y folios (queda anotada en la auditoria).

## Paso 1: Reproducir y corregir el reenvio de Surtido (frontend, pruebas primero)   [hecho]
Objetivo: `syncSurtidoPendingQueue` no pierde escaneos en silencio y sus rechazos van a dead letters.
Cubre: R1, R2, R3
Archivos permitidos: `frontend/src/modules/Surtido/services/surtidoSync.js`, `frontend/src/modules/Surtido/services/surtidoSync.rejections.test.js` (nuevo), `frontend/src/modules/Surtido/stores/surtidoStore.js` (solo si hace falta), `frontend/src/core/stores/locales/es.js` y `zh.js` (textos), `frontend/src/modules/Surtido/pages/Validacion.jsx` (ediciones minimas: aviso del rechazo), `frontend/src/core/components/common/ConnectionBanner.jsx` (solo si hace falta)
Contexto: `surtidoSync.js`, `surtidoSync.owner.test.js`, `offlineRejections.js`, `deadLetterStore.js`, y como `offlineSync.js` descarta a dead letters (`discardModuleItem`).
No hacer: cambiar el backend, cambiar el formato de los eventos encolados, tocar otros modulos.
Aceptacion: pruebas escritas primero (fallan): create_session 409 y otros 4xx, escaneo 409/422/400, huerfanos por sesion no creada; el orden FIFO y el cierre al final se conservan; luego verdes. Todo rechazo permanente produce un dead letter con motivo y la cantidad rechazada se sigue avisando desde `Validacion` y desde el banner.
Comprobar con: `cd frontend && npx vitest run src/modules/Surtido`
Commit: 578e7a6f

## Paso 2: Hora original del escaneo reenviado (backend + frontend, pruebas primero)   [hecho]
Objetivo: `scanned_at` viaja en los eventos encolados y el servidor lo respeta con validacion.
Cubre: R4
Archivos permitidos: `backend/src/modules/wms/routes/wms.routes.js` (solo `POST /scan-event` y `/scan-event/manual`), `backend/src/modules/wms/utils/scannedAt.js` (nuevo), `backend/src/tests/scanEventScannedAt.test.js` (nuevo), `frontend/src/modules/Surtido/pages/Validacion.jsx` (solo agregar `scanned_at` al payload de los eventos), pruebas frontend nuevas junto a lo tocado
Contexto: rutas existentes, como persisten `pick_events.scanned_at`, helpers de prueba con base falsa.
No hacer: cambiar conteos, estados ni reportes; aceptar fechas futuras o de mas de 7 dias.
Aceptacion: el backend ignora `scanned_at` invalido, futuro o antiguo y usa la hora del servidor; con valor valido lo guarda; los eventos en linea siguen igual.
Comprobar con: `cd backend && npx vitest run --exclude '**/multiTenantIsolation.test.js' && cd ../frontend && npx vitest run`
Commit: ebf7a755

## Paso 3: Auditoria de las colas offline (solo lectura)   [hecho]
Objetivo: informe con hallazgos verificables de DropScan, Despacho, Inventario y Recepcion.
Cubre: R5
Archivos permitidos: `docs/superpowers/plans/2026-12-03-auditoria-offline.md` (nuevo). Ningun otro archivo.
Contexto: `frontend/src/core/services/offlineSync.js`, `core/stores/offlineStore.js`, `core/offline/*`, `modules/{DropScan,Despacho,Inventario,Recepcion}` (capturas offline y servicios), `docs/superpowers/plans/2026-11-24-offline-data-layer-HANDOFF.md`.
No hacer: editar codigo. Cada hallazgo con archivo, linea, escenario de perdida y severidad.
Aceptacion: informe con secciones por modulo, hallazgos numerados y lista priorizada.
Comprobar con: `test -s docs/superpowers/plans/2026-12-03-auditoria-offline.md`
Commit: d87632f3

## Paso 4: Revision de seguridad y calidad del diff main...HEAD (solo lectura)   [en curso]
Objetivo: hallazgos de los importadores y del backend nuevo.
Cubre: R6
Archivos permitidos: `docs/superpowers/plans/2026-12-03-auditoria-offline.md` (agregar seccion). Ningun otro.
Contexto: `git diff main...HEAD --stat`, rutas y utils de importadores (inventory, dropscan, despacho, surtido, recepcion), `backend/src/shared/import/*`, permisos, SQL.
No hacer: editar codigo.
Aceptacion: seccion con hallazgos CRITICAL/HIGH/MEDIUM con archivo y linea, y lo que se verifico sin problema.
Comprobar con: `grep -c "^## " docs/superpowers/plans/2026-12-03-auditoria-offline.md`
Commit:
