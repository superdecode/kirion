# Plan: Importador de Recepcion (Recepcion > Recibir)
Objetivo general: cargar desde CSV/Excel recepciones validadas fuera de Kirion, con plantilla, vista previa, confirmacion y marca "Importado", igual que Inventario, DropScan, Surtido y Despacho. Es el ultimo importador pendiente de `docs/superpowers/plans/2026-12-02-HANDOFF.md`.

Requisitos:
- R1. Plantilla y reglas segun `docs/superpowers/specs/2026-12-01-importacion-registros-externos-design.md` (seccion Recepcion): columnas `referencia`, `orden_existente`, `codigo_caja*`, `fecha_hora*`, `operador*`, `ubicacion*`, `cliente`.
- R2. Sin `orden_existente`: cada grupo (misma `referencia`; sin referencia, mismo operador y misma fecha local) crea UNA orden nueva con folio INB generado, con una linea por fila ya `validada`, un `inbound_scan_events` `correcto` por linea (con `scanned_at`, `scanned_by` = operador, `ubicacion`) y estado final por `refreshRecepcionOrderState`. `total_cajas` = numero de filas.
- R3. Con `orden_existente` (folio INB o IB Order ya registrados): valida lineas pendientes de esa orden; una caja rechazada no bloquea las demas; orden inexistente = error; orden cancelada o sin modo de validacion = rechazo del grupo con aviso. Estado por `refreshRecepcionOrderState`.
- R4. Reglas comunes: operador = correo de usuario ACTIVO del tenant; `fecha_hora` `AAAA-MM-DD HH:MM` en la zona del importador y no futura; codigo repetido el mismo dia (en archivo o ya registrado) se rechaza; un grupo con error no entra, los demas si; tope 5000 filas; topes por celda (255, ubicacion y cliente incluidos); limite mensual del plan `recepcion_limit` contado en el mes de la recepcion (aprobado): solo las ordenes NUEVAS cuya fecha `created_at` cae en el mes actual (zona del importador) consumen cupo y se rechazan con `PLAN_LIMIT_REACHED`; las de meses anteriores no consumen ni se bloquean; vista previa y commit cuentan igual; `planLimit` en la vista previa; permiso `recepcion.recibir` nivel `eliminar`.
- R5. Marca de importado con las columnas ya creadas por la migracion 122 (`inbound_orders.import_batch_id/import_reference`, `inbound_lines.import_batch_id`, `inbound_scan_events.import_batch_id`) y `import_batches` (`modulo = 'recepcion'`). Listado de ordenes con `import_batch_id`, `import_reference`, filtro `imported=1` y busqueda por referencia. Sin migraciones nuevas de columnas.
- R6. Concurrencia y robustez como los otros importadores: advisory lock por tenant (`tenantLock.js`) compatible con el lock del folio de `POST /orders`, una transaccion por grupo, presupuesto de 90 s, `auditLog`, errores genericos al cliente.
- R7. Frontend: boton en Recepcion > Recibir (deshabilitado sin conexion, bloqueado con capturas de Recepcion sin sincronizar en este equipo), plantilla con instrucciones, vista previa, resultado con rechazadas descargables, interruptor "Importados", etiqueta "Importado", textos es y zh completos. Reutiliza `core/import/*` sin meter nada de Recepcion dentro.
- R8. La captura normal (`POST /orders`, `/scan`) no cambia de comportamiento; lo que se comparta se extrae a utils con pruebas. Suites completas en verde: backend 693 y frontend 1117 como linea base.

Supuestos de Claude (corregibles):
- S1. "Continua la tarea de kirion" = importador de Recepcion (primer pendiente del handoff). El resto (publicar Despacho y Surtido, pruebas en el sitio, prueba offline real, chino) queda fuera.
- S2. La rama parte de `wip/importadores-despacho-surtido` (tiene `core/import` extendido y los importadores previos, aun sin publicar).
- S3. Indices opcionales van en `127_import_recepcion_indexes.sql` (solo archivo, procedimiento CONCURRENTLY documentado, como 121/125/126). No se aplica nada.
- S4. Una orden existente se identifica por folio INB o `inbound_order_no` (IB Order), sin distinguir mayusculas. Si dos coinciden, error de fila.
- S5. Fecha de la orden nueva (`created_at`) = la primera `fecha_hora` del grupo; `responsable_id` = quien importa; `scanned_by` y `validated_by` = operador original.
- S6. Duplicados "mismo dia" se comparan por dia local de `fecha_hora` contra `inbound_scan_events` `correcto` de todo el tenant (codigo normalizado como `normalizedCodeSql`).

Contexto del proyecto: monorepo `backend` (Express, Postgres, vitest) y `frontend` (React, vite, vitest). Patron a seguir: `backend/src/modules/despacho/routes/despachoImport.routes.js` y `utils/despachoImport*.js`, `backend/src/shared/import/{importCore,importRequest,importCommit}.js`, `shared/utils/tenantLock.js`; frontend `core/import/*`, `modules/Despacho/import/*`, `modules/Despacho/pages/Folios.jsx`. Modelo y captura de Recepcion: `backend/migrations/061_recepcion_module.sql`, `122_import_recepcion.sql`, `modules/recepcion/routes/recepcion.routes.js` (`POST /orders`, listado `GET /orders`), `validacion.routes.js` (`POST /orders/:id/scan`), `utils/orderState.js`. Montaje de rutas en `backend/src/server.js` (patron `/api/despacho/folios/import`, ruta nueva `/api/recepcion/orders/import`, montada ANTES de `/api/recepcion`). Textos en `frontend/src/core/stores/locales/{es,zh}.js`. Reglas: sin emojis ni guiones largos, inmutabilidad, archivos nuevos < 400 lineas (`recepcion.routes.js`, `Recibir.jsx` ya son grandes: ediciones minimas, logica nueva en archivos nuevos), `t()` en es y zh, sin dependencias nuevas, NO conectarse a ninguna base ni aplicar migraciones.
Pruebas: backend `cd backend && npx vitest run --exclude '**/multiTenantIsolation.test.js'` (nunca `npm test` a secas ni ese archivo); frontend `cd frontend && npx vitest run && npm run build`. Linea base verificada hoy: 693 y 1117 en verde.

Limitacion conocida (aceptada): con el cupo mensual agotado, `ModuleLimitBanner` bloquea toda la pantalla de Recibir (igual que Despacho), asi que el boton Importar no es alcanzable desde la UI hasta el dia 1; el backend si admite meses anteriores y validaciones de ordenes existentes. El Paso 5 sigue el patron de Despacho y NO modifica `ModuleLimitBanner`.

Fuera de alcance: publicar/merge/push, migraciones, importacion offline, edicion de ordenes, revisar el chino con un hablante, otros importadores.

## Paso 1: Plan puro del importador (backend, pruebas primero)   [hecho]
Objetivo: `buildRecepcionImportPlan(rows, ctx)` valida y agrupa filas sin tocar la base, y `loadRecepcionImportLookups` reune lo que necesita (operadores activos, ordenes existentes citadas, codigos del dia ya registrados, uso del plan).
Cubre: R1, R2, R3, R4
Archivos permitidos: `backend/src/modules/recepcion/utils/recepcionImportPlan.js`, `recepcionImportData.js`, `recepcionImportRows.js` (nuevos, solo si hacen falta), `backend/src/tests/recepcionImportPlan.test.js` (nuevo)
Contexto: `despachoImportPlan.js`, `despachoImportData.js`, `despachoImportRows.js`, `despachoImportPlan.test.js`, `importCore.js`; `normalizeScanCode`/`generateCodeVariations` usados en `validacion.routes.js`.
No hacer: rutas, escritura a base, frontend, tocar `importCore.js` salvo que sea imprescindible y generico.
Aceptacion: pruebas escritas primero (fallan), luego en verde: cabeceras/obligatorios, operador activo, fecha futura, duplicado en archivo y mismo dia ya registrado, agrupacion con y sin referencia, `orden_existente` (existe, no existe, cancelada, sin modo de validacion, caja que no coincide no bloquea las demas), tope de filas, `PLAN_LIMIT_REACHED`.
Comprobar con: `cd backend && npx vitest run src/tests/recepcionImportPlan.test.js`
Commit: c847afe9

## Paso 2: Escritura, rutas, montaje y listado (backend)   [hecho]
Objetivo: `POST /api/recepcion/orders/import/preview` y `/commit` funcionando con base falsa; las ordenes importadas se ven en el listado con marca y filtro.
Cubre: R2, R3, R4, R5, R6, R8
Archivos permitidos: `backend/src/modules/recepcion/utils/recepcionImportPlan.js` y `backend/src/tests/recepcionImportPlan.test.js` (y `backend/src/modules/recepcion/utils/recepcionImportData.js` (SOLO para el cupo: el saldo usado debe contarse con el mismo mes en la zona del importador, compartido entre vista previa y revalidacion en la transaccion); `applyPlanLimit` debe contar unicamente grupos nuevos del mes actual; el commit revalida el cupo dentro de la transaccion con el mismo criterio), `backend/src/modules/recepcion/utils/recepcionImportWrite.js`, `recepcionImportRun.js` (nuevos), `backend/src/modules/recepcion/routes/recepcionImport.routes.js` (nuevo), `backend/src/server.js` (solo montar la ruta), `backend/src/modules/recepcion/routes/recepcion.routes.js` (solo listado `GET /orders`: columnas, `imported`, busqueda por referencia; ediciones minimas), `backend/src/modules/recepcion/utils/orderImportFilters.js` (nuevo), pruebas nuevas `backend/src/tests/recepcionImport{Routes,CellLimits,Stop,Filters}.test.js`
Contexto: `despachoImport.routes.js`, `despachoImportRun.js`, `despachoImportWrite.js`, `folioImportFilters.js`, sus pruebas gemelas y `helpers`; `POST /orders` y `/scan` para replicar lo que escribe la captura (columnas reales de `inbound_lines` via `getInboundLineColumns`, lock de folio `recepcion-folio:`).
No hacer: cambiar el comportamiento de `POST /orders` ni `/scan`; migraciones; frontend.
Aceptacion: grupo nuevo crea orden + lineas validadas + eventos con marcas de lote y estado correcto; orden existente valida solo pendientes; un error de un grupo no afecta a los demas; presupuesto de 90 s y lock por tenant; permiso `eliminar`; limites de celda; listado con `imported=1`, `import_batch_id`, `import_reference` y busqueda por referencia sin romper el listado actual.
Comprobar con: `cd backend && npx vitest run --exclude '**/multiTenantIsolation.test.js'`
Commit: 86b67aba

## Paso 3: Archivo de indices opcionales   [hecho]
Objetivo: `127_import_recepcion_indexes.sql` con indices parciales sobre las columnas de lote, solo archivo con el procedimiento CONCURRENTLY documentado.
Cubre: R5
Archivos permitidos: `backend/migrations/127_import_recepcion_indexes.sql` (nuevo), `backend/src/tests/recepcionImportIndexesMigration.test.js` (nuevo)
Contexto: `121_import_dropscan_indexes.sql`, `125_import_despacho_indexes.sql`, `126_import_surtido_indexes.sql` y la prueba de contenido de la 126.
No hacer: aplicar nada, tocar `README.md` de migraciones salvo que las anteriores lo hagan.
Aceptacion: mismo formato y prueba de contenido que la 126; el codigo no depende de los indices.
Comprobar con: `cd backend && npx vitest run src/tests/recepcionImportIndexesMigration.test.js`
Commit: 4468868b

## Paso 4: Definicion, servicios y textos (frontend)   [hecho]
Objetivo: definicion del importador de Recepcion para `core/import`, servicios preview/commit (timeout 120000), bloqueo por capturas pendientes y textos `import.recepcion.*` en es y zh.
Cubre: R1, R4, R7
Archivos permitidos: `frontend/src/modules/Recepcion/import/*` (nuevos, con pruebas), `frontend/src/modules/Recepcion/services/recepcionService.js` (solo agregar funciones), `frontend/src/core/stores/locales/es.js`, `zh.js` y una prueba de i18n nueva junto a `despachoImportI18n.test.js`, y la extension generica de `hasPendingSync` solo si hace falta
Contexto: `modules/Despacho/import/*`, `core/import/*`, `offlineSync.js` (nombres reales de colas de Recepcion y de `recepcionEscanearStore`).
No hacer: UI en `Recibir.jsx`, meter logica de Recepcion en `core/import`, tocar `offlineModules`.
Aceptacion: plantilla con obligatorios marcados y fila de ejemplo ignorada; limites de celda del cliente iguales a los del servidor (prueba de igualdad); bloqueo con capturas pendientes de otros usuarios ignoradas; es y zh completos.
Comprobar con: `cd frontend && npx vitest run`
Commit: 2844aa34

## Paso 5: Integracion en Recepcion > Recibir (frontend)   [hecho]
Objetivo: el usuario con permiso `eliminar` ve el boton Importar, el interruptor "Importados", la etiqueta "Importado" y la referencia, y el listado se refresca tras importar.
Cubre: R5, R7
Archivos permitidos: `frontend/src/modules/Recepcion/pages/Recibir.jsx` (ediciones minimas), archivos nuevos en `frontend/src/modules/Recepcion/import/` (parametros del listado, filtros) con pruebas
Contexto: `modules/Despacho/pages/Folios.jsx`, `folioListParams.js`, `importedFilters.js`, `ImportedFilterToggle.jsx`, `ImportedMark.jsx`.
No hacer: cambiar el flujo de captura, `Escanear.jsx`, `RecepcionDetalle.jsx`.
Aceptacion: boton deshabilitado sin conexion y oculto sin permiso; el filtro "Importados" envia `imported=1`; sin regresion en el listado.
Comprobar con: `cd frontend && npx vitest run && npm run build`
Commit: 38343a81
