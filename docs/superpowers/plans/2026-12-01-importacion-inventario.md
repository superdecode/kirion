# Importador de registros externos: base comun e Inventario

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Importar desde CSV/Excel tarimas de inventario capturadas fuera de Kirion, ya validadas, con plantilla, vista previa y confirmacion; dejar lista la base comun para los otros cuatro modulos.

**Architecture:** Backend: nucleo puro de validacion y agrupado en `shared/import/`, un adaptador de Inventario y dos rutas (preview, commit) que usan el mismo plan. Frontend: modal generico dirigido por una definicion de modulo (columnas, normalizacion, API).

**Tech Stack:** Express, PostgreSQL, vitest (backend 4.x, frontend 1.6), React 18, xlsx 0.18.5, @tanstack/react-query 5.

**Spec:** `docs/superpowers/specs/2026-12-01-importacion-registros-externos-design.md`

## Global Constraints

- Maximo 5000 filas por archivo.
- `operador`: correo de un usuario del tenant con `estado = 'ACTIVO'`.
- `fecha_hora`: `AAAA-MM-DD HH:MM` en la zona del usuario que importa (`req.fullUser.zona_horaria`, por omision `America/Mexico_City`). No futuras.
- Codigos internos los genera el sistema. `referencia` es opcional, libre, y nunca se compara contra codigos internos.
- Un grupo con una fila con error no se importa; los demas si. Cada grupo es una transaccion.
- Preview no escribe. Commit vuelve a validar todo.
- Confirmacion, texto es: "Se van a importar {records} registros ({rows} filas). Esta acción no se puede deshacer."
- Permiso: `requirePermission('inventario.registros', 'eliminar')` (cambio del usuario; sustituye a las menciones de `inventario.escaneo` `crear` en las tareas).
- Sin emojis ni em-dashes. Textos de UI por `t()` en `es.js` y `zh.js`. UI segun `frontend/CLAUDE.md`. Archivos nuevos de menos de 400 lineas. Inmutabilidad.
- Rama actual `feat/offline-data-layer`. Commits solo si el usuario los pide: el arbol tiene cambios sin commit ajenos.
- No ejecutar la migracion contra ninguna base ni desplegar.

## Review Focus

- Excel entrega `fecha_hora` como numero de serie o como texto `1/12/2026 9:05`: el serial se convierte; el texto ambiguo se rechaza con el formato esperado, nunca se interpreta al reves. (Task 4)
- Codigos largos que Excel muestra en notacion cientifica o pierde ceros iniciales: la plantilla fuerza formato texto y una celda numerica que ya perdio precision (mayor que `Number.MAX_SAFE_INTEGER`) se rechaza. (Task 4)
- Mismo codigo dos veces en el archivo, o en una tarima ya guardada: se rechaza ese grupo con el motivo. (Task 2)
- Doble clic en confirmar o reintento tras timeout: no debe duplicar; el commit toma un advisory lock por tenant y revalida duplicados dentro de la transaccion. (Task 3)
- Cambio de horario o zona distinta de UTC: `2026-04-05 23:30` en `America/Mexico_City` cae el mismo dia local en los filtros. (Task 2)

---

### Task 1: Extraer los helpers de sesion de inventario

**Files:**
- Create: `backend/src/modules/wms/utils/inventorySession.js`
- Modify: `backend/src/modules/wms/routes/wms.routes.js`
- Test: `backend/src/tests/inventorySession.test.js`

**Interfaces:**
- Produces: `tenantLockKey(tenantId, suffix): string`, `isValidSectionCode(code): boolean`, `generateInventorySectionCode(client, tenantId, tz, referenceDate): Promise<string>`, `generatedTarimaCode(sectionCode, index): string`, `insertInventoryScanRows(client, {sessionId, tenantId, operatorId, rows, fallbackAt}): Promise<void>`, `recordInventoryContribution(client, {sessionId, tenantId, operatorId, scansAdded, firstScanAt, lastScanAt, activeSeconds}): Promise<number>`.

- [ ] **Step 1:** Prueba: `generatedTarimaCode('SEC-20261201M03', 0) === 'PAL-20261201-01'`; `isValidSectionCode('SEC-20261201M03')` true y `('abc')` false; con un `client` falso que devuelve `{rows:[{n:4}]}`, `generateInventorySectionCode(client,'t','America/Mexico_City','2026-12-01T18:00:00Z')` devuelve `SEC-20261201M04`.
- [ ] **Step 2:** `cd backend && npx vitest run src/tests/inventorySession.test.js` falla por modulo inexistente.
- [ ] **Step 3:** Mover (no copiar) las funciones y `dateKeyInTZ` desde `wms.routes.js`; importarlas en las rutas. `tenantLockKey` tambien lo usan otras rutas del archivo.
- [ ] **Step 4:** `npm test` en verde (89 previas mas las nuevas) y `node --check src/modules/wms/routes/wms.routes.js`.

### Task 2: Nucleo comun y plan de Inventario

**Files:**
- Create: `backend/src/shared/import/importCore.js`, `backend/src/modules/wms/utils/inventoryImportPlan.js`
- Test: `backend/src/tests/inventoryImportPlan.test.js`

**Interfaces:**
- Produces en `importCore.js`: `MAX_IMPORT_ROWS = 5000`; `parseLocalDateTime(value: string, tz: string): Date | null`; `groupRows(rows, headerKeys: string[]): {key, reference: string|null, rows}[]` (misma `referencia` forma grupo; sin referencia, mismas `headerKeys` y mismo dia de `fecha_hora`); `summarize(groups): {records, rows, rejectedRows}`.
- Produces: `buildInventoryImportPlan(rows, ctx): {groups: PlanGroup[], summary}` puro.
  - Fila: `{row:number, referencia?, fecha_hora, operador, tipo, ubicacion_origen, codigo, codigo_2?, estado, ubicacion_destino?, notas?}`.
  - `ctx = {tz, now: Date, operators: Map<emailLower, {id}>, ubicaciones: Map<codigoLower, {id}>, existingCodes: Set<normalized>}`.
  - `PlanGroup = {key, reference, valid, errors: {row, field, code}[], record: {scanType, operatorId, originLocation, ubicacionId, notes, scans[]} | null}`; cada scan con la forma que consume `prepareInventoryScanRows` (`scanned_code`, `normalized_code` via `normalizeScanCode`, `code2`, `scan_status`, `scanned_at` ISO).
  - Codigos de error: `REQUIRED`, `BAD_DATE`, `FUTURE_DATE`, `UNKNOWN_OPERATOR`, `BAD_TYPE`, `BAD_STATUS`, `UNKNOWN_UBICACION`, `DUPLICATE_IN_FILE`, `ALREADY_REGISTERED`, `MIXED_HEADER` (grupo con misma referencia y cabecera distinta).
  - `estado` acepta `ok`, `bloqueado`, `no_wms` y se traduce a `ok`, `blocked`, `nowms`. Vacio es `REQUIRED` en el servidor (el navegador lo calcula antes).
  - `operatorId` es el de la primera fila del grupo; un grupo con dos operadores es `MIXED_HEADER`.

- [ ] **Step 1:** Pruebas, una por codigo de error, mas: dos filas con `referencia 'X'` forman un grupo; dos sin referencia con igual cabecera y dia forman un grupo y con distinto dia, dos; un grupo con una fila mala queda `valid:false` y el otro `valid:true`; `parseLocalDateTime('2026-04-05 23:30','America/Mexico_City').toISOString() === '2026-04-06T05:30:00.000Z'`; `parseLocalDateTime('5/4/2026 9:05', tz) === null`; `parseLocalDateTime('2026-02-30 10:00', tz) === null`.
- [ ] **Step 2:** Correr, esperar FAIL.
- [ ] **Step 3:** Implementar. La conversion de zona usa `Intl.DateTimeFormat` (sin dependencias nuevas).
- [ ] **Step 4:** Correr, esperar PASS.

### Task 3: Migracion y rutas preview y commit

**Files:**
- Create: `backend/migrations/117_import_batches.sql`, `backend/src/modules/wms/routes/inventoryImport.routes.js`
- Modify: el montaje de rutas `wmshub` en `backend/src/server.js`
- Test: `backend/src/tests/inventoryImportRoutes.test.js`

**Interfaces:**
- Consumes: Task 1 y Task 2.
- Produces: `POST /api/wmshub/inventory-import/preview` y `/commit`, cuerpo `{rows, file_name}`. Preview: `{success:true, data: plan}` sin `record.scans` (solo `scanCount`). Commit: `{success:true, data:{batch_id, created: [{reference, tarima_code, rows}], rejected: PlanGroup[]}}`. 400 `TOO_MANY_ROWS` o `NO_ROWS`.
- SQL: tabla `import_batches (id uuid pk default gen_random_uuid(), tenant_id uuid not null references tenants(id), modulo text not null, file_name text, total_rows int not null, created_count int not null default 0, rejected_count int not null default 0, imported_by <tipo de usuarios.id> not null references usuarios(id), created_at timestamptz not null default now())`; en `inv_sessions`: `import_batch_id uuid references import_batches(id)`, `import_reference text`; en `inv_scans`: `import_batch_id uuid`. Todo con `IF NOT EXISTS`. Confirmar el tipo de `usuarios.id` y como las migraciones previas declaran RLS en tablas nuevas, y seguir ese patron.

- [ ] **Step 1:** Pruebas con `req`/`client` falsos sobre los handlers exportados `previewInventoryImport` y `commitInventoryImport`: preview no ejecuta ningun `INSERT`; commit con un grupo valido y uno invalido inserta una sola sesion con `status 'saved'`, `operator_id` del archivo, `tarima_code` generado y `import_batch_id`; un fallo SQL en el grupo 2 hace `ROLLBACK` solo de ese grupo; el commit toma `pg_advisory_xact_lock` antes de consultar codigos existentes (orden verificado sobre las llamadas); 5001 filas responde 400.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. Por grupo: `BEGIN`, lock `tenantLockKey(tenantId,'inventory-section')`, revalidar duplicados, generar codigo con la fecha del primer escaneo, insertar sesion, escaneos y contribucion, `COMMIT`. `ALREADY_REGISTERED` = existe en `inv_scans` del tenant con igual `normalized_code`. Registrar `auditLog(req,'INVENTARIO_IMPORT','import_batch', batchId, {...})`.
- [ ] **Step 4:** `npm test` en verde.
- [ ] **Step 5:** `GET /inventory-sessions` acepta `imported=1` (filtro `s.import_batch_id IS NOT NULL`) y `q` busca tambien `s.import_reference`; prueba del filtro.

Nota de despliegue: las rutas y el filtro requieren la migracion 117 aplicada antes de publicar el backend.

### Task 4: Frontend, lectura de archivo y plantilla

**Files:**
- Create: `frontend/src/core/import/parseSheet.js`, `frontend/src/core/import/buildTemplate.js`, `frontend/src/modules/Inventario/import/inventoryImportDefinition.js`
- Test: `frontend/src/core/import/parseSheet.test.js`, `frontend/src/modules/Inventario/import/inventoryImportDefinition.test.js`

**Interfaces:**
- Definicion: `{id, templateName, columns: {key, required, example, helpKey}[], prepareRows(rows): Promise<rows>, preview(payload), commit(payload)}`.
- `rowsFromWorkbook(workbook, columns): {rows, missingColumns: string[]}`; encabezados sin importar mayusculas, acentos o `*`; agrega `row` (numero de fila en el archivo); omite filas vacias y la fila de ejemplo (la que tiene `referencia === 'EJEMPLO'`).
- `cellToText(value, key): {text, error: 'UNSAFE_NUMBER' | null}`; `fecha_hora` numerica de Excel se convierte a `AAAA-MM-DD HH:MM`.
- `buildTemplateWorkbook(definition, t)`: hojas `Datos` e `Instrucciones`, columnas de codigo con formato texto (`z: '@'`), encabezados obligatorios con `*`.
- `prepareRows` de Inventario: si `estado` esta vacio, busca `codigo` en `getBoxStock()` con `generateCodeVariations` y usa `classifyItem` (`blocked` se escribe `bloqueado`, `nowms` como `no_wms`). Si el stock no carga, falla con error visible; no asume `no_wms`.

- [ ] **Step 1:** Pruebas de los puntos anteriores, incluidos serial `46357.5` a `2026-12-01 12:00`, codigo numerico `9007199254740993` a `UNSAFE_NUMBER`, texto `'00123'` intacto, columna obligatoria ausente, y `prepareRows` con los tres estados y con fallo de stock.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** `cd frontend && npx vitest run` en verde.

### Task 5: Modal comun y pantalla Inventario > Registros

**Files:**
- Create: `frontend/src/core/import/ImportRecordsModal.jsx`, `frontend/src/core/import/ImportPreviewTable.jsx`, `frontend/src/core/import/importFlow.js`
- Modify: `frontend/src/modules/Inventario/pages/Registros.jsx`, `frontend/src/modules/Inventario/services/inventarioService.js`, `es.js`, `zh.js`
- Test: `frontend/src/core/import/importFlow.test.js`

**Interfaces:**
- `<ImportRecordsModal isOpen onClose definition onImported />`; pasos `upload`, `review`, `confirm`, `result`.
- `importFlow.js` (puro): `canContinue(summary): boolean` (al menos un registro valido), `confirmText(t, summary): string`, `rejectedRowsForDownload(rows, groups, t): object[]`.

- [ ] **Step 1:** Pruebas de las tres funciones, con el texto exacto de confirmacion y `canContinue({records:0}) === false`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. El boton de confirmar se deshabilita mientras envia; si el commit falla sin respuesta, el mensaje pide revisar Registros antes de reintentar. Sin red (`status === 'offline'`) el boton Importar se deshabilita.
- [ ] **Step 4:** En Registros: boton "Importar registros" en `headerActions` visible con permiso `inventario.escaneo` `crear`; interruptor "Importados" en filtros (`imported: 1`, incluido en `hasActiveFilters` y `resetFilters`); etiqueta "Importado" en filas con `import_batch_id` y la referencia visible.
- [ ] **Step 5:** `npx vitest run` y `npm run build` en verde.
- [ ] **Step 6:** Prueba manual en navegador, solo contra una base de desarrollo con la migracion aplicada: descargar plantilla, importar un archivo con una fila mala, confirmar, filtrar por Importados y eliminar la tarima. Si no hay base de desarrollo, reportarlo como no probado.

## Despues de este plan
Un plan por modulo, en este orden: DropScan, Recepcion, Surtido, Despacho.
