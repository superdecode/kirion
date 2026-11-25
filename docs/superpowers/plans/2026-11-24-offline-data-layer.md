# Offline Data Layer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let DropScan (inventory scan), Surtido validation and Despacho validation start and run fully offline from a pre-downloaded snapshot, queue everything, and sync on reconnect.

**Architecture:** A shared IndexedDB-backed key-value store (`core/offline/`) holds a "shift snapshot" (operators with PIN hashes, empresas, canales, parametros, open folios, outbound orders). Reads go through `cachedGet` (network first, fall back to snapshot) and React Query uses `networkMode: 'always'` for those reads. Writes that create server entities offline (DropScan session, Despacho folio) get a temp id `offline-*` and a `create_*` item at the head of the queue, remapped on sync (same pattern Surtido already uses in `surtidoSync.js`).

**Tech Stack:** React 18, zustand 4, @tanstack/react-query 5, vitest 1.6 (`environment: 'node'`), native IndexedDB, `fake-indexeddb` (dev), `bcryptjs` (frontend, for local PIN check), Express backend.

**Spec:** Audit findings in this conversation (2026-11-24): no data cache, queries pause offline, DropScan session start and PIN need the server, Despacho folio load/create need the server, sync queue stops on first unknown error.

## Global Constraints

- Branch `feat/offline-data-layer`; conventional commits (`feat:`, `fix:`, `test:`); no emojis, no em-dashes in code, comments, or copy.
- Immutability: never mutate store state or cached objects; return new copies.
- New files under 400 lines. Do not restructure existing large files beyond the edits named.
- All new user-facing strings go through `useI18nStore` `t()` keys in both `core/stores/locales/` language files; match existing key style.
- Never log PINs, hashes, or tokens. Snapshot endpoint requires `authenticateToken, loadFullUser, requirePermission('dropscan.escaneo','ver')`.
- Service worker: bump `CACHE_NAME` and `APP_VERSION` (`main.jsx`) in the final task only.
- Reuse the existing id convention `offline-` prefix (`isOfflineSessionId` in `Surtido/services/surtidoSync.js`).

## Review Focus

- Offline PIN lockout: 5 wrong PINs offline must lock that operator locally and not reset on reload.
- Operator deactivated or PIN changed server-side while a device is offline: stale snapshot accepts old PIN until the next sync. Snapshot carries `fetchedAt`; UI shows its age.
- Snapshot older than 24h: `prepararTurno` status shows "stale"; scanning still allowed.
- IndexedDB unavailable (private mode): kvStore falls back to in-memory Map, no throw.
- Queue item for an offline session whose `create_session` failed permanently: dependent scans are reported as rejected, not silently dropped.
- 401 during sync must not wipe the offline queue and must keep the operator on the page until online auth is restored.

---

### Task 1: kvStore (IndexedDB wrapper)

**Files:**
- Create: `frontend/src/core/offline/kvStore.js`, `frontend/src/core/offline/kvStore.test.js`
- Modify: `frontend/package.json` (devDependency `fake-indexeddb`)

**Interfaces:**
- Produces: `kvGet(key: string): Promise<any|undefined>`, `kvSet(key: string, value: any): Promise<void>`, `kvDel(key: string): Promise<void>`, `kvKeys(prefix?: string): Promise<string[]>`. Values are structured-cloned. Falls back to a module-level `Map` when `indexedDB` is undefined or open fails.

- [ ] **Step 1:** `npm i -D fake-indexeddb`. Write tests: set/get round-trip returns an equal but not identical object; `kvDel` removes; `kvKeys('a:')` filters by prefix; with `globalThis.indexedDB` deleted (fallback path, re-import via `vi.resetModules()`) set/get still works.
- [ ] **Step 2:** Run `npx vitest run src/core/offline/kvStore.test.js`, expect FAIL (module missing). Test file imports `fake-indexeddb/auto` first.
- [ ] **Step 3:** Implement with one DB `kirion-offline`, one object store `kv`, lazily opened promise cached at module level.
- [ ] **Step 4:** Run the same command, expect PASS.
- [ ] **Step 5:** Commit `feat: add IndexedDB kvStore for offline data`.

### Task 2: cachedGet + snapshot registry

**Files:**
- Create: `frontend/src/core/offline/cachedGet.js`, `frontend/src/core/offline/cachedGet.test.js`

**Interfaces:**
- Consumes: `kvGet`, `kvSet` (Task 1).
- Produces: `cachedGet(key: string, fetcher: () => Promise<T>, opts?: { maxAgeMs?: number }): Promise<T>`. Behavior: call `fetcher`; on success store `{ data, fetchedAt }` under `snap:${key}` and return data; on a failure with no `error.response` (network/timeout/cooldown codes `ERR_BACKEND_UNAVAILABLE`, `ERR_RATE_LIMITED`) return cached data if present, else rethrow. Errors with `error.response` (4xx/5xx from the server) always rethrow. Also `getSnapshotMeta(key): Promise<{ fetchedAt:number }|null>` and `readSnapshot(key): Promise<T|undefined>`.

- [ ] **Step 1:** Tests: success writes and returns; network failure returns cached; network failure with empty cache rethrows; `{response:{status:403}}` rethrows even with cache; `getSnapshotMeta` returns `fetchedAt`.
- [ ] **Step 2:** Run, expect FAIL. **Step 3:** Implement. **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat: add cachedGet network-first with snapshot fallback`.

### Task 3: Backend operator snapshot endpoint

**Files:**
- Modify: `backend/src/modules/dropscan/routes/operadores.routes.js` (add route after `/activos`)
- Test: follow the backend's existing test layout if one exists for dropscan routes; otherwise a supertest-free handler unit test is not required, verify manually with curl in Step 3.

**Interfaces:**
- Produces: `GET /api/DropScan/operadores/offline-snapshot` returns `{ operadores: [{ id, nombre, pin_hash }], generated_at: ISO string }` for `activo = true AND eliminado = false AND tenant_id = $1`. Same middleware chain as `/activos`. Must be registered before any `/:id` route.

- [ ] **Step 1:** Add the route. Do not return inactive or deleted users. Do not log the response.
- [ ] **Step 2:** Start backend, call with a valid token, check shape and that a user without `dropscan.escaneo ver` gets 403.
- [ ] **Step 3:** Commit `feat: add dropscan operators offline snapshot endpoint`.

### Task 4: Local PIN verification

**Files:**
- Create: `frontend/src/modules/DropScan/services/offlinePin.js`, `offlinePin.test.js`
- Modify: `frontend/package.json` (dependency `bcryptjs`, same major as backend's)

**Interfaces:**
- Consumes: `kvGet/kvSet` (Task 1), snapshot key `dropscan:operadores`.
- Produces: `verifyPinOffline(operadorId: number, pin: string): Promise<{ ok: true, operador:{id:number,nombre:string} } | { ok:false, error:'PIN_INCORRECTO'|'BLOQUEADO'|'INACTIVO'|'SIN_SNAPSHOT', intentos_restantes?:number, lockout_minutes?:number }>`. Lockout: 5 failures lock that operator 5 minutes, persisted in kvStore key `dropscan:lockouts` so it survives reload. Success clears the counter. Error codes mirror the server's so `OperadorAuthModal` reuses its branches.

- [ ] **Step 1:** Tests using bcryptjs-generated hashes (cost 4 in tests): correct PIN ok; wrong PIN decrements `intentos_restantes`; fifth wrong PIN returns `BLOQUEADO`; lock persists after `vi.resetModules()`; unknown id returns `SIN_SNAPSHOT`; success resets the counter.
- [ ] **Step 2:** Run, expect FAIL. **Step 3:** Implement. **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat: verify operator PIN against local snapshot`.

### Task 5: DropScan offline reads and auth modal

**Files:**
- Modify: `frontend/src/modules/DropScan/services/dropscanService.js` (`getEmpresas`, `getCanales`, `getParametros` wrapped in `cachedGet` keys `dropscan:empresas|canales|parametros`), `operadoresService.js` (`getOperadoresActivos` wrapped with key `dropscan:operadores-activos`; add `getOperadoresSnapshot()`), `DropScan/pages/Escaneo.jsx:240-242` (add `networkMode: 'always'`, drop `enabled: backendOnline`), `DropScan/components/OperadorAuthModal.jsx:103-135` (query `networkMode:'always'`; in `handleSubmit` use `verifyPinOffline` when `useOfflineStore.getState().status==='offline'` or on a network error without `response`).

**Interfaces:**
- Consumes: `cachedGet` (Task 2), `verifyPinOffline` (Task 4).

- [ ] **Step 1:** Unit test `dropscanService` wrappers: with the axios instance mocked to reject with a no-response error after a prior success, `getCanales()` resolves from snapshot.
- [ ] **Step 2:** Implement edits. In the modal, the online error branches stay unchanged; the offline result maps `ok:false` codes onto the same state setters.
- [ ] **Step 3:** `npx vitest run` all green; `npm run build` passes.
- [ ] **Step 4:** Commit `feat: dropscan config and operator auth work from snapshot`.

### Task 6: DropScan offline session start and sync remap

**Files:**
- Modify: `frontend/src/core/stores/offlineStore.js` (add `enqueueSessionCreate`, see below), `frontend/src/core/services/offlineSync.js` (`syncOfflineQueue`), `frontend/src/modules/DropScan/pages/Escaneo.jsx` (`handleStartSession` ~line 483)
- Test: `frontend/src/core/services/offlineSync.test.js`

**Interfaces:**
- Produces: queue items in `queue` gain optional `kind: 'scan'|'create_session'` (default `'scan'`). `create_session` item: `{ id, kind:'create_session', tempSessionId:string, empresa_id, canal_id, operadorPayload, tarimaTempId, timestamp }`. `useOfflineStore.getState().enqueueSessionCreate(item)` appends it. `syncOfflineQueue` processes it first: `startSession(...)` then rewrites `sessionId` (and `tarimaId` when it equals `tarimaTempId`) on later queue items with that `tempSessionId` and emits `window.dispatchEvent(new CustomEvent('dropscan:session-remap',{detail:{tempSessionId,sesion,tarima}}))`.
- Offline start: when offline (or network error without `response`), build `session = { id: 'offline-<ts>', ... }`, `tarima = { id: 'offline-t-<ts>', codigo: 'OFFLINE' }`, call `enqueueSessionCreate`, open the tab as normal and `toast.info`. `Escaneo.jsx` listens for `dropscan:session-remap` and replaces ids in its tab state immutably.

- [ ] **Step 1:** Tests for `syncOfflineQueue`: (a) create_session then 2 scans: start called once, scans posted with the real session id; (b) create_session 4xx: dependents counted in `skipped` and `errors` mentions them; (c) unknown error on one scan no longer stops later scans of other sessions (see Task 7 for rule), here just assert order preserved.
- [ ] **Step 2:** Run, expect FAIL. **Step 3:** Implement store, sync, and `Escaneo.jsx` changes. **Step 4:** Run, expect PASS; `npm run build`.
- [ ] **Step 5:** Commit `feat: dropscan can start a session offline and remap on sync`.

### Task 7: Sync hardening

**Files:**
- Modify: `frontend/src/core/services/offlineSync.js`, `frontend/src/core/services/api.js:203-230`
- Test: extend `offlineSync.test.js`

**Interfaces:**
- Rules: in `syncOfflineQueue`/`syncModuleQueue`, a non-network, non-401/429 error on an item marks that item `failed` and **continues** with items of other sessions (same `sessionId` items after it are skipped to keep order); network errors (`!err.response`) and 5xx stop the loop and keep everything. 404 on a session only skips items of that session, and the skipped items are listed in `errors` (never silent). `api.js`: when `useOfflineStore` queue lengths are non-zero, a 401 must not call `clearPersistedAuth` for `wms-offline-queue` (it already does not) and must not redirect during a sync-triggered request (`config._fromSync === true`); sync requests set that flag via an axios config option.

- [ ] **Step 1:** Tests: a 500 on session A item continues? No: 5xx stops; a 422 on session A item continues with session B; 401 breaks the loop and leaves the queue intact and does not dispatch the redirect (mock `window`).
- [ ] **Step 2:** Run, expect FAIL. **Step 3:** Implement. **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `fix: offline sync no longer stops on one bad item or logs the user out`.

### Task 8: Prepare-shift snapshot (all three modules)

**Files:**
- Create: `frontend/src/core/offline/prepararTurno.js`, `prepararTurno.test.js`, `frontend/src/core/components/common/PrepareOfflineButton.jsx`
- Modify: `frontend/src/core/components/common/ConnectionBanner.jsx` (render the button when online), locale files (keys `offline.prepare`, `offline.preparing`, `offline.ready`, `offline.stale`, `offline.failed`)

**Interfaces:**
- Consumes: `cachedGet` (always forces a fetch and write here via `fetcher`), `getOperadoresSnapshot` (Task 5), DropScan `getEmpresas/getCanales/getParametros`, Surtido `getOutboundList`, `getManualEntryReasons`, `getOrderTracking`, Despacho `getFolios({estado:'abierto'})`, `getFolio(id)` for each open folio (Task 9 key), `getConductores`, `getUnidades`.
- Produces: `prepararTurno(onProgress?: (step:string)=>void): Promise<{ ok:string[], failed:{step:string,error:string}[], fetchedAt:number }>`; each step independent, one failure does not stop the rest. Stores `snap:turno-meta`. `getTurnoStatus(): Promise<{ fetchedAt:number|null, stale:boolean }>` where stale = older than 24h.

- [ ] **Step 1:** Tests: all steps succeed lists all `ok`; one rejecting step lands in `failed` while others still `ok`; `getTurnoStatus` stale boundary at 24h with fake timers.
- [ ] **Step 2:** Run, expect FAIL. **Step 3:** Implement module, button (shows age and result toast), banner hook. **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat: prepare offline shift snapshot button`.

### Task 9: Despacho offline folio read and create

**Files:**
- Modify: `frontend/src/modules/Despacho/services/despachoService.js` (`getFolio`, `getFolios`, `getConductores`, `getUnidades` via `cachedGet` keys `despacho:folio:<id>`, `despacho:folios`, `despacho:conductores`, `despacho:unidades`; `createFolio` offline path), `Despacho/pages/Validar.jsx` (queries `networkMode:'always'`, `doCreate` mutation `networkMode:'always'`), `Despacho/components/ValidarPorOrden.jsx:824`, `ValidarPorDestino.jsx` folio query (`networkMode:'always'`), `core/services/offlineSync.js` (`despacho_create_folio` item type)
- Test: `frontend/src/modules/Despacho/services/despachoService.offline.test.js`

**Interfaces:**
- Produces: when offline, `createFolio(body)` returns `{ folio: { id:'offline-f-<ts>', tipo, folio_numero:'OFF-<ts>', ...body }, orders: body.orders ?? [] }`, writes it to `despacho:folio:<id>` and enqueues `{ type:'despacho_create_folio', payload:{ tempFolioId, body } }`. Sync replays `createFolio` then rewrites `folioId` in queued `despacho_*_scan` items and emits `window` event `despacho:folio-remap` with `{ tempFolioId, folio }`; `Validar.jsx` tab state replaces `folioId` and label.
- Scans against an `offline-f-*` folio enqueue as today (payload carries `folioId` temp id; remapped on sync).

- [ ] **Step 1:** Tests: offline `getFolio` returns snapshot; offline `createFolio` returns temp folio and enqueues once; sync remaps `folioId` on dependent scan items; 4xx on create reports dependents as rejected.
- [ ] **Step 2:** Run, expect FAIL. **Step 3:** Implement. **Step 4:** Run, expect PASS; `npm run build`.
- [ ] **Step 5:** Commit `feat: despacho folios readable and creatable offline`.

### Task 10: Surtido warm-up and unified sync trigger

**Files:**
- Modify: `frontend/src/modules/Surtido/pages/Validacion.jsx` (remove nothing; add `networkMode:'always'` to the `getManualEntryReasons` query ~1467 and the `getOrderTracking` queries), `frontend/src/core/components/common/ConnectionBanner.jsx` (already calls all three syncs; add re-run of `syncModuleQueue` after DropScan remap events), `frontend/src/core/hooks/useOnlineStatus.js` (treat 3 consecutive network-failure interceptor reports as offline via `setOffline('unstable')` and probe `HEAD /api/health` every 10s to return online)

**Interfaces:**
- Produces: `useOnlineStatus` exports unchanged name; adds internal probe. Probe URL `/api/health`; verify the backend exposes it before using (read `backend/src/index.js` or equivalent); if absent use `GET /api/auth/me` with `validateStatus: () => true`.

- [ ] **Step 1:** Test the probe logic as a pure helper `shouldGoOffline(failures:number): boolean` (true at 3) and `nextProbeResult`.
- [ ] **Step 2:** Implement. **Step 3:** `npx vitest run`, `npm run build`.
- [ ] **Step 4:** Commit `feat: detect unstable connections and warm surtido queries offline`.

### Task 11: Release hygiene and verification

**Files:**
- Modify: `frontend/public/sw.js` (`CACHE_NAME` to `kirion-v21`), `frontend/src/main.jsx` (`APP_VERSION` to `2026-11-24-v21`), `frontend/src/main.jsx` `resetStaleClientState` (skip wiping when `moduleQueue`/`queue` non-empty is irrelevant to caches; only ensure it never deletes IndexedDB `kirion-offline` and does not reload while offline: add `if (!navigator.onLine) return` before the unregister/reload block)

- [ ] **Step 1:** Edit files. **Step 2:** `npx vitest run` and `npm run build` green.
- [ ] **Step 3:** Manual checklist documented in `docs/superpowers/plans/2026-11-24-offline-data-layer-verify.md`: press Prepare, go offline (DevTools Network Offline), reload, then (a) DropScan: PIN login, start session, scan 5 guias with weight; (b) Surtido: open cached OBC, scan; (c) Despacho: create folio, scan; go online and confirm banner syncs all and counts match in each module's history.
- [ ] **Step 4:** Commit `chore: bump service worker and guard stale reset while offline`.
