# Handoff: capa de datos offline (DropScan, Surtido, Despacho)

Repo: `/Users/quiron/CascadeProjects/kirion`, rama `feat/offline-data-layer` (HEAD `dbdb34d9`). Nada se ha subido ni mergeado. Frontend en `./frontend`, backend en `./backend`.

Plan completo: `docs/superpowers/plans/2026-11-24-offline-data-layer.md` (Tasks 10 y 11 estan ahi con archivos, interfaces y pasos).
Bitacora y decisiones (git-ignorada): `.superpowers/sdd/2026-11-24-offline-data-layer/progress.md`. Reportes por tarea: `task-N-report.md` en la misma carpeta.

## Reglas del proyecto (obligatorias)
- Sin emojis ni em-dashes en codigo, comentarios o textos.
- Inmutabilidad: nunca mutar estado de stores ni objetos en cache.
- Archivos de menos de 400 lineas; no reestructurar archivos grandes fuera de lo que pide la tarea.
- Textos de UI via `t()`; solo existen los idiomas `es.js` y `zh.js` en `frontend/src/core/stores/locales/`.
- UI segun `frontend/CLAUDE.md` (clases compartidas de tablas, modales, cabeceras).
- Commits convencionales (`feat:`, `fix:`, `test:`, `chore:`). No hacer push.
- TDD: test que falla, implementar, test en verde. Antes de cada commit: `npx vitest run` y `npm run build` desde `./frontend`.
- Nunca registrar PINs, hashes ni tokens en logs.

## Estado
Tareas 1 a 8 completas y revisadas. Tarea 9 implementada y confirmada (commits `f2c23700`, `dbdb34d9`, 230 tests, build OK) pero su revision independiente se corto por limite de uso y no se hizo.

Hecho hasta ahora:
- `frontend/src/core/offline/`: `kvStore.js` (IndexedDB con fallback en memoria), `cachedGet.js` (`cachedGet`, `readSnapshot`, `getSnapshotMeta`, opcion `forceFresh`), `prepararTurno.js` (boton "Preparar turno offline", meta de 24 h).
- Backend: `GET /DropScan/operadores/offline-snapshot` (hashes bcrypt de PIN de operadores activos).
- DropScan: PIN local con bloqueo (5 intentos, 5 min) en `offlinePin.js`; config y operadores desde snapshot; inicio de sesion offline con id temporal `offline-*` y remapeo al sincronizar (`sessionRemaps` persistido).
- Sync (`core/services/offlineSync.js`, `api.js`): un item malo no bloquea otras sesiones; un 401 durante sync no borra auth ni cola; contador de syncs en paralelo.
- Despacho (Tarea 9): lecturas via cachedGet, `createFolio` offline con id `offline-f-*`, tipo de cola `despacho_create_folio`, evento `despacho:folio-remap`, acciones solo-servidor bloqueadas en folios temporales.

## Pendiente (en orden)

### P1. Revisar Tarea 9 (rango `a3442718..dbdb34d9`, diff de unos 100 KB)
Criterios de revision (contra el plan, Tarea 9, y las decisiones de abajo):
- Una lectura de folio usa claves `despacho:folio:<id>`, `despacho:folios`, `despacho:conductores`, `despacho:unidades`, con la misma forma que `r.data` (lo mismo que guarda `prepararTurno.js`).
- `createFolio` pasa a modo offline SOLO si el estado es `offline` o el POST falla sin `err.response`; nunca ante 4xx/5xx del servidor. Encola exactamente una vez.
- Escaneos sobre folio temporal siempre se encolan (nunca POST), incluso si vuelve la conexion antes de sincronizar. Un escaneo encolado tarde con id temporal no se pierde tras el remapeo.
- Un 4xx al crear el folio descarta dependientes con entradas nombradas en `errors`; error de red/5xx/401/429 detiene y conserva todo.
- Ninguna accion contra `offline-f-*` llama a la API (ver lista en `task-9-report.md`).
- La pestana de un folio offline sobrevive a recargar (Validar.jsx guarda pestanas en localStorage).
Problemas ya reportados por el implementador (decidir si se arreglan):
- Un folio por_orden creado offline no tiene ordenes y no se puede escanear hasta sincronizar; por_destino si funciona.
- `estado:'borrador'` en el folio temporal, pero el servidor usa `en_proceso` cuando hay ordenes; el boton de cerrar folio en Destino se oculta en temporales.
- Timeout despues de que el servidor ya creo el folio se cuenta como offline y puede duplicar el folio al sincronizar.

### P2. Tarea 10: Surtido y deteccion de red inestable
Segun el plan (Task 10): `networkMode: 'always'` en la query de `getManualEntryReasons` (~linea 1467 de `Surtido/pages/Validacion.jsx`) y en las de `getOrderTracking`; en `ConnectionBanner.jsx`, re-ejecutar `syncModuleQueue` tras eventos `dropscan:session-remap`; en `core/hooks/useOnlineStatus.js`, tratar 3 fallos de red consecutivos como offline (`setOffline('unstable')`) y sondear cada 10 s para volver a online. Verificar antes en el backend si existe `/api/health`; si no, usar `GET /api/auth/me` con `validateStatus: () => true`. Probar la logica pura (`shouldGoOffline(failures)`).

### P3. Tarea 11: higiene de release
Subir `CACHE_NAME` en `frontend/public/sw.js` a `kirion-v21` y `APP_VERSION` en `frontend/src/main.jsx` a `2026-11-24-v21`. En `resetStaleClientState` (`main.jsx`) agregar `if (!navigator.onLine) return` despues de la linea de `isDev`, para no desregistrar el SW ni recargar sin red. Escribir `docs/superpowers/plans/2026-11-24-offline-data-layer-verify.md` con el checklist manual (Preparar turno, DevTools en Offline, recargar; DropScan: PIN, iniciar sesion, 5 guias con peso; Surtido: OBC en cache; Despacho: crear folio y escanear; volver online y confirmar que el banner sincroniza y los conteos coinciden).

### P4. Huecos conocidos que conviene cerrar antes de mergear
1. DropScan: la pestana de una sesion offline no se guarda si se recarga la pagina antes de sincronizar (la sesion y sus escaneos si se sincronizan, pero queda una sesion abierta en el servidor). Persistir las pestanas offline.
2. Sesion duplicada vacia si se pierde la respuesta del servidor tras crearla (mismo riesgo que folios). Considerar una clave de idempotencia.
3. `ConnectionBanner` solo muestra un conteo de fallos; los errores nombrados de sync no llegan a la UI.
4. Menores diferidos de tareas anteriores (ver `progress.md`): `kvStore` sin reset en `db.onclose`; `maxAgeMs` de `cachedGet` sin test; lockout offline con lectura-modificacion-escritura sin serializar; `sessionRemaps` nunca se poda; `setSyncError` fuera del `try` en `syncOfflineQueue`; items omitidos por sesion muerta sin entrada propia en `errors`; el modal `OperadorAuthModal` sin test de componente.
5. No se probo nada en un navegador real. Falta prueba manual de extremo a extremo (checklist de P3).

### P5. Revision final de la rama completa
Un revisor independiente sobre `git diff main...feat/offline-data-layer`, atento a: escaneos perdidos por remapeos, estados `syncing` trabados, datos obsoletos aceptados como frescos, fugas de `pin_hash`, mutaciones de estado, textos fuera de i18n.

## Decisiones tomadas (no reabrir sin avisar)
- Los hashes bcrypt de PIN se envian al dispositivo (el usuario pidio trabajar offline con las credenciales). Riesgo: un PIN de 4 digitos se puede forzar offline por quien tenga un login valido y el dispositivo. Mitigacion: endpoint autenticado con permiso `dropscan.escaneo`/`ver` y bloqueo local.
- Bloqueo offline: 5 intentos (el servidor usa 3).
- Fallback a modo offline solo ante errores sin `err.response`.
- En `api.js` el 401 se ignora mientras `offlineStore.syncing === true` (en vez de una bandera por peticion).

## Como supervisar al final (Claude)
1. `git log --oneline main..HEAD` y leer los reportes `task-N-report.md`.
2. `cd frontend && npx vitest run && npm run build`; `cd backend && npm test` (los tests de dropscan no necesitan base de datos).
3. Revisar el diff final contra la lista de P1, P4 y P5; confirmar que nadie hizo push ni merge.
4. Pedir al usuario la prueba manual del checklist de P3 antes de mergear.


---
## ACTUALIZACION (fin de sesion)
Rama `feat/offline-data-layer`, HEAD `cf0d0b19`. Sin push ni merge. Frontend 242 tests y build OK; backend 89 tests OK.

Hecho en esta sesion:
- P1: Tarea 9 revisada inline (cumple criterios; problemas conocidos sin cambio: por_orden offline no escaneable, estado borrador temporal, duplicado por timeout).
- P2 Tarea 10 (`49ef82fb`): `core/offline/connectionMonitor.js`, 3 fallos de red = offline `unstable`, sonda a `/api/health` cada 10 s, re-sync tras `dropscan:session-remap`, `networkMode:'always'` en Surtido.
- P3 Tarea 11 (`822ba9ab`): `kirion-v21`, `2026-11-24-v21`, guarda `!navigator.onLine` en `resetStaleClientState`, checklist `...-verify.md`.
- P4 parcial (`b6cb890e`): pestanas DropScan offline persistidas, errores de sync visibles, finalize de sync robusto, kvStore onclose, test maxAgeMs.
- P5 parcial (`cf0d0b19`): snapshots borrados al cerrar sesion (fuga de hashes PIN en dispositivo compartido).

Pendiente:
1. Prueba manual en navegador (checklist `...-verify.md`) antes de mergear.
2. Idempotencia de crear sesion DropScan / folio (requiere backend).
3. 9 archivos modificados sin commitear AJENOS al plan (polling, LIMIT 500 folios, lock migraciones, fallback 502/503/504 en cachedGet, telemetria offline). Decidir rama.
4. Menores: `sessionRemaps`/`folioRemaps` sin podar, lockout PIN sin serializar, OperadorAuthModal sin test.
5. Revision final independiente de `git diff main...HEAD`.
