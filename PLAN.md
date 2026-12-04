# Plan: Fiabilidad offline de Surtido y auditoria de colas offline
Objetivo general: que ninguna captura hecha offline se pierda en silencio al sincronizar (bug reportado: cajas escaneadas offline en Surtido no aparecen despues de sincronizar), y auditar el resto de colas offline.

Requisitos:
- R1. Pruebas que reproducen cada hipotesis de perdida en `syncSurtidoPendingQueue` (RED primero): (a) `create_session` rechazado de forma permanente (409 por sesion abierta de otro operador sin `force`, 4xx) borra la sesion y todos sus escaneos como huerfanos; (b) 4xx permanente sobre un escaneo (409, 422, 400) lo borra de `pendingSync`; (c) NO es un problema: `ConnectionBanner` ya avisa con un aviso de cantidad (`connection.surtidoRejected`); el problema real es que el aviso solo da un numero y el item rechazado se borra sin dejar dead letter. Cubrelo con una prueba de regresion del aviso, sin cambiarlo salvo que haga falta.
- R2. Nada se descarta en silencio: todo item de `pendingSync` rechazado para siempre (incluidos los huerfanos por sesion no creada) se guarda como dead letter (`useDeadLetterStore` / `queueItemToLetter`) con motivo, y queda visible en la pantalla de pendientes rechazados existente; el aviso por cantidad existente se mantiene.
- R3. Un `create_session` rechazado con 409 por sesion abierta de otro operador NO descarta sus escaneos sin registro: van a dead letters con motivo claro y nombre de la orden; nunca se pierden sin rastro.
- R4. Los escaneos reenviados conservan la hora original: el cliente envia `scanned_at` (ISO) en cada evento encolado y el backend (`POST /scan-event` y `/scan-event/manual`) lo acepta solo si es valido, no futuro y no mas antiguo que 7 dias; si falta o es invalido usa la hora del servidor como hoy. Conteos, estados y reportes no cambian con eventos en linea.
- R5. Auditoria de DropScan, Despacho, Inventario y Recepcion (`offlineSync.js`, stores, pantallas de captura): informe en `docs/superpowers/plans/2026-12-03-auditoria-offline.md` con hallazgos por modulo (perdida de eventos, descartes silenciosos, remapeo de ids temporales, reintentos, propiedad del usuario, duplicados), cada uno con archivo y linea; las correcciones criticas se planean como pasos nuevos tras mostrar el informe.
- R6. Revision de seguridad y calidad del diff `main...HEAD` (backend de importadores, permisos, SQL parametrizado, multi-tenant, limites) en el mismo informe.
- R7. Suites completas en verde: backend 728, frontend 1164 como linea base (hoy 780 y 1183).
- R8. Correccion de Surtido (auditoria 30 y 31): el remapeo de sesion temporal a real llega a la pantalla desde CUALQUIER disparador de sync (banner o intervalo) y las capturas posteriores resuelven el id temporal por un mapa persistido; un escaneo `ok` que el servidor degrada a duplicado se reconcilia y se avisa.
- R9. `scanned_at` estricto (S4-11): sin tolerancia al futuro; si es futuro usa la hora del servidor.
- R10. Falsos exitos (auditoria 23, 7, 5): Recepcion no cuenta como sincronizado un escaneo cuyo resultado de negocio (HTTP 200) es `duplicado` o `no_encontrado`; DropScan no trata un duplicado en OTRA tarima como exito y conserva el peso en dead letters; un tipo de evento desconocido nunca se da por sincronizado.
- R11. Durabilidad (auditoria 1, 29, 2): un rechazo solo sale de la cola cuando su dead letter quedo guardado de forma durable; si falla el guardado, el elemento permanece en la cola y se reporta; el arranque de los reenvios libera `syncing` y el bloqueo aunque una escritura lance.
- R12. Captura sin red (auditoria 18, 26): el guardado de Inventario y la reubicacion de Recepcion ejecutan su rama offline y encolan aunque el navegador este offline (`networkMode: 'always'`), sin perder la intencion al recargar.

Supuestos de Claude (corregibles):
- S1. Tope de antiguedad de `scanned_at`: 7 dias.
- S2. Los pasos 3 y 4 los hace Codex en solo lectura y Claude verifica cada hallazgo contra el codigo antes de darlo por bueno.
- S3. Publicar (merge a `main`, push, despliegue) NO esta en este plan: se hace aparte, con confirmacion, tras la auditoria.

Contexto del proyecto: monorepo `backend` (Express, vitest) y `frontend` (React, vite, vitest). Reenvio de Surtido: `frontend/src/modules/Surtido/services/surtidoSync.js`, cola `frontend/src/modules/Surtido/stores/surtidoStore.js` (`pendingSync`), captura en `frontend/src/modules/Surtido/pages/Validacion.jsx` (`addEventMut`, `addManualEventMut`, creacion de sesion, intervalo de 30 s). Dead letters: `frontend/src/core/stores/deadLetterStore.js`, `core/services/offlineRejections.js` (`queueItemToLetter`), `core/stores/offlineStore.js` (`addDeadLetter`). Backend: `backend/src/modules/wms/routes/wms.routes.js` (`POST /scan-session`, `/scan-event`, `/scan-event/manual`). Banner: `ConnectionBanner` (ubicar con grep). Reglas: sin emojis ni guiones largos, inmutabilidad, archivos nuevos < 400 lineas (`Validacion.jsx` y `wms.routes.js` son enormes: ediciones minimas), textos con `t()` en es y zh, sin dependencias nuevas, sin conectarse a ninguna base.
Pruebas: backend `cd backend && npx vitest run --exclude '**/multiTenantIsolation.test.js'`; frontend `cd frontend && npx vitest run && npm run build`.

Fuera de alcance (segunda fase, anotado en la auditoria): idempotencia de extremo a extremo (9, 13, 16, 19, 24), propiedad por usuario (3, 21, 25), horas originales en DropScan/Despacho/Recepcion (11, 17, 28), vigencia de datos (6, 22, 27), concurrencia importador vs captura (S4-02, S4-04, S4-05, S4-06), lista de cajas de Surtido firmada por el servidor (S4-01, mismo modelo de confianza que la captura actual), limites de tamano del XLSX (S4-07, S4-08), presupuesto de commit (S4-09). Publicar, migraciones, cambiar flujos de captura de otros modulos sin aprobacion, idempotencia de sesiones y folios (queda anotada en la auditoria).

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

## Paso 4: Revision de seguridad y calidad del diff main...HEAD (solo lectura)   [hecho]
Objetivo: hallazgos de los importadores y del backend nuevo.
Cubre: R6
Archivos permitidos: `docs/superpowers/plans/2026-12-03-auditoria-offline.md` (agregar seccion). Ningun otro.
Contexto: `git diff main...HEAD --stat`, rutas y utils de importadores (inventory, dropscan, despacho, surtido, recepcion), `backend/src/shared/import/*`, permisos, SQL.
No hacer: editar codigo.
Aceptacion: seccion con hallazgos CRITICAL/HIGH/MEDIUM con archivo y linea, y lo que se verifico sin problema.
Comprobar con: `grep -c "^## " docs/superpowers/plans/2026-12-03-auditoria-offline.md`
Commit: 1deeb1eb

## Paso 5: Surtido, remapeo de sesion y escaneo degradado (frontend, pruebas primero)   [hecho]
Objetivo: la pantalla de Validacion nunca sigue usando el id de sesion temporal despues de un remapeo hecho por el banner, y un `ok` degradado a duplicado se reconcilia.
Cubre: R8
Archivos permitidos: `frontend/src/modules/Surtido/services/surtidoSync.js`, `frontend/src/modules/Surtido/stores/surtidoStore.js` (mapa persistido de sesiones remapeadas), `frontend/src/modules/Surtido/pages/Validacion.jsx` (ediciones minimas: escuchar el remapeo, resolver el id temporal al capturar, aviso), `frontend/src/core/components/common/ConnectionBanner.jsx` (solo el aviso), `frontend/src/core/stores/locales/es.js` y `zh.js`, pruebas nuevas `frontend/src/modules/Surtido/services/surtidoSync.remap.test.js` y similares
Contexto: auditoria hallazgos 30 y 31; `surtidoSync.js` (callback `onSessionRemap` solo lo pasa el intervalo de Validacion en la linea ~1825; el banner llama sin callback), `ConnectionBanner.jsx:33-35`, `scan-event` devuelve `data.scan_result` posiblemente distinto de `ok`.
No hacer: cambiar el backend ni el formato de los eventos; dejar de usar dead letters para rechazos permanentes.
Aceptacion: pruebas primero (fallan): sync lanzado por el banner con la pantalla abierta actualiza `sessionId` por evento; una captura despues del remapeo no usa el id temporal (mapa persistido, sobrevive a recarga); un `ok` degradado se cuenta y avisa. Luego verdes.
Comprobar con: `cd frontend && npx vitest run && npm run build`
Commit: c8eb3140

## Paso 6: scanned_at estricto (backend, pruebas primero)   [hecho]
Objetivo: sin tolerancia al futuro en `parseScannedAt`.
Cubre: R9
Archivos permitidos: `backend/src/modules/wms/utils/scannedAt.js`, `backend/src/tests/scanEventScannedAt.test.js`
Contexto: informe S4-11. No hacer: tocar rutas ni frontend.
Aceptacion: un valor 1 ms en el futuro cae a la hora del servidor; el instante actual y los pasados dentro de 7 dias se aceptan; pruebas ajustadas.
Comprobar con: `cd backend && npx vitest run --exclude '**/multiTenantIsolation.test.js'`
Commit: 93fafa82

## Paso 7: Falsos exitos en la cola compartida (frontend, pruebas primero)   [hecho]
Objetivo: Recepcion, DropScan y tipos desconocidos dejan de contarse como sincronizados cuando no lo estan.
Cubre: R10
Archivos permitidos: `frontend/src/core/services/offlineSync.js`, `frontend/src/modules/Recepcion/services/recepcionService.js` (solo si hace falta devolver el cuerpo), pruebas nuevas `frontend/src/core/services/offlineSync.falseSuccess.test.js`, `frontend/src/core/stores/locales/es.js` y `zh.js`
Contexto: auditoria 7, 23, 5; `offlineSync.js` lineas ~239-250 (DUPLICADO) y ~387-416 (cadena de tipos, dequeue incondicional); `backend/src/modules/dropscan/routes/scan.routes.js:381-444` distingue `tarima_actual` de `otra_tarima`; `backend/src/modules/recepcion/routes/validacion.routes.js:203-296` devuelve `resultado`.
No hacer: cambiar el backend; descartar sin dead letter.
Aceptacion: pruebas primero (fallan): `recepcion_scan` con `resultado: duplicado` o `no_encontrado` va a dead letter con codigo y ubicacion y no cuenta como `synced`; DropScan con duplicado en otra tarima va a dead letter con su peso, y un duplicado en la misma tarima sigue siendo exito; un tipo desconocido permanece en la cola y se reporta incompatibilidad. Luego verdes.
Comprobar con: `cd frontend && npx vitest run && npm run build`
Commit: ae0dbc18

## Paso 8: Durabilidad de rechazos y arranque del reenvio (frontend, pruebas primero)   [hecho]
Objetivo: un rechazo no sale de la cola hasta quedar guardado; `syncing` y el bloqueo siempre se liberan.
Cubre: R11
Archivos permitidos: `frontend/src/core/services/offlineSync.js`, `frontend/src/core/stores/offlineStore.js`, `frontend/src/core/stores/deadLetterStore.js`, `frontend/src/modules/Surtido/services/surtidoSync.js`, `frontend/src/core/offline/kvStore.js` y `kvStore.test.js` (solo para distinguir un guardado confirmado de una copia solo en memoria), `frontend/src/core/services/offlineSync.test.js`, `offlineSync.despacho.test.js`, `offlineSync.owner.test.js` y en general cualquier prueba existente bajo `frontend/src/core/**` o `frontend/src/modules/Surtido/**` que deba simular almacenamiento persistente (ajustarlas SIN debilitar ni borrar sus aserciones), pruebas nuevas junto a lo tocado, `frontend/src/core/stores/locales/es.js` y `zh.js`
Contexto: auditoria 1, 2, 29: `offlineSync.js:54-64` (archiva y retira sin esperar el resultado), `deadLetterStore.js` (`add` devuelve si persistio), `kvStore.js` (copia solo en memoria), `surtidoSync.js` (`addRejectedItem` sin comprobar el resultado), bloqueos tomados antes del `try` (lineas ~16-28, 165-178, 367-376).
No hacer: cambiar el limite de 500 entradas ni el formato de las dead letters.
Aceptacion: pruebas primero (fallan): si `add` devuelve `false` el elemento permanece en la cola y se reporta; si una escritura del store lanza al arrancar, `syncing` y el bloqueo se liberan. Luego verdes.
Comprobar con: `cd frontend && npx vitest run && npm run build`
Commit: 8fc8ceaa

## Paso 9: Captura sin red en Inventario y reubicacion de Recepcion (frontend, pruebas primero)   [hecho]
Objetivo: las mutaciones que deciden localmente se ejecutan aunque el navegador este offline.
Cubre: R12
Archivos permitidos: `frontend/src/modules/Inventario/pages/Escaneo.jsx` (ediciones minimas), `frontend/src/modules/Recepcion/pages/ValidacionRecepcion.jsx` (ediciones minimas), pruebas nuevas junto a lo tocado
Contexto: auditoria 18 y 26; patron ya usado en `Surtido/pages/Validacion.jsx` (`networkMode: 'always'` en `addEventMut`).
No hacer: cambiar el flujo en linea ni los payloads.
Aceptacion: pruebas primero (fallan): con el estado offline, `checkUbicacionMut` y `saveSessionMut` de Inventario y la mutacion de reubicacion de Recepcion ejecutan su rama offline y encolan; recargar conserva la cola.
Comprobar con: `cd frontend && npx vitest run && npm run build`
Commit: 05d0dbd8
