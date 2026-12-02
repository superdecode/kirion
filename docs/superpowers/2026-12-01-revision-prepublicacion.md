# Revision previa a publicar: offline + importador de Inventario

Fecha: 2026-12-01. Alcance: 18 commits de `feat/offline-data-layer` mas los cambios sin commit (importador, boton offline manual, lecturas de Recepcion e Inventario). Cuatro revisiones independientes (backend, importacion en pantalla, nucleo offline, modulos) mas un barrido propio. Fue lectura de codigo y pruebas enfocadas. Nada se ejecuto contra una base real ni en un navegador.

Veredicto: no publicar todavia. Hay 4 fallos graves y 8 altos.

## Graves (corregir antes de publicar)
1. Offline automatico que no vuelve solo. Tras 3 fallos de red en un GET, `setConnectionDegraded` sobrescribe el motivo `unstable` (api.js:187-199, offlineStore.js:30-34). La sonda nunca arranca y la cola no sincroniza hasta recargar. Reproducido con una prueba. Arreglo: no sobrescribir el motivo cuando ya esta offline y guardar la causa en un campo propio.
2. Folio de Despacho con tiempo de espera agotado: el servidor lo crea, el cliente lo reintenta, el servidor responde 409 y se descartan todos sus escaneos (offlineSync.js:316, despachoService.js:81, folios.routes.js:481). Arreglo minimo: ante 409 buscar el folio existente y remapear, y nunca borrar escaneos dependientes sin guardarlos.
3. Pantalla en blanco al recargar sin red justo despues de publicar. El service worker solo guarda `/` y el logo; el JS no queda en cache (sw.js, main.jsx). Arreglo: guardar en cache los archivos de `/assets/` del build.
4. Hashes de PIN de operadores (4 digitos) descargables por cualquier usuario con `dropscan.escaneo` ver (operadores.routes.js:102). Se pueden romper fuera de linea. Fue una decision documentada en el handoff; el revisor la califica grave. Decidir: aceptar el riesgo por escrito o cambiar el esquema.

## Altos
5. Copias guardadas y colas sin separar por empresa o usuario, y no se borran tras cierre de sesion forzado (authStore.js:359). Otro usuario en el mismo equipo podria ver operadores o folios, y mandar capturas ajenas.
6. Sin conexion, una recarga de datos en Despacho y Recepcion reemplaza lo recien escaneado por la copia vieja, y los contadores bajan (ValidarPorDestino.jsx:118, ValidarPorOrden.jsx:423, ValidacionRecepcion.jsx:365). Arreglo: si ya hay datos en pantalla, no sustituirlos.
7. Surtido "Reintentar" marca la app como en linea sin red, porque ahora la lectura de motivos responde con la copia (Validacion.jsx:2365, surtidoService.js:79). Arreglo: probar con `probeBackend`.
8. La preparacion falla siempre si la hoja de salidas no cabe en localStorage (~5 MB): `NOT_STORED` (googleSheetsService.js). Arreglo: guardar las filas en IndexedDB.
9. Importar sin hoja de inventario funcional es imposible, aunque todos los `estado` esten llenos, y el mensaje sugiere algo que no ayuda (inventoryImportDefinition.js:97).
10. Archivos grandes superan el limite de 4.5 MB de Vercel y el usuario ve un error generico. Medido: 2.9 MB con notas de 200 caracteres y 4.9 MB con 600. Arreglo: medir antes de enviar, recortar campos de stock, mapear el 413.
11. Migraciones: 117 sin `lock_timeout` puede bloquear la captura; 118 con indice normal bloquea escrituras. Orden: 117, 118 (indices con CONCURRENTLY a mano), backend, frontend.
12. Sesion de DropScan o folio de Despacho rechazados al sincronizar dejan una pestana que no se puede cerrar o que sigue aceptando escaneos que se pierden.

## Medios
- Contador de fallos de red solo dispara en exactamente 3 y no se reinicia al reconectar (connectionMonitor.js:22).
- "Preparar turno" puede decir "listo" sin almacenamiento persistente (prepararTurno.js:145).
- Un elemento con error 5xx constante bloquea toda la cola del modulo; los errores 4xx descartan datos sin dejar rastro.
- En offline manual cada lectura espera el timeout antes de usar la copia.
- La sonda considera "en linea" cualquier respuesta HTTP (502, portal cautivo).
- Copias por orden o folio nunca se limpian; en ordenes grandes se reescribe un registro de varios MB cada 15 a 20 s.
- Lista de folios en Despacho puede mostrar una copia vieja con 502/503/504 y estando en linea; la lista omite folios de mas de 30 dias o mas de 500 sin avisar.
- Doble pestana de DropScan por carrera al restaurar sesiones.
- Importador: sin limite de tamano de archivo ni de celda; encabezado apretado en celular y boton offline deshabilitado en pantallas sin soporte.
- `date::text` depende de DateStyle (usar `to_char`); `requireAnyPermission` local de wms no deja pasar al administrador del tenant; falta el respaldo de permiso `inventario.registros` en el backend.

## Bajos
Listas de remapeos que crecen; modal sin rol de dialogo; boton Atras durante la importacion oculta el resultado; `snapshot=false` cuenta como verdadero; tres guiones largos en comentarios; archivos de pagina muy grandes (preexistente).

## Pendiente de prueba real
Prueba manual en navegador y base de desarrollo (guiones de los cuatro informes), sobre todo: recarga sin red tras publicar, red inestable, Despacho con red lenta, importacion con Excel real, y operar de punta a punta con las migraciones aplicadas.

## Antes de commitear
No incluir `.claude/launch.json`. Separar los 9 archivos modificados que no pertenecen a este trabajo. Revisar `cachedGet.js` y `googleSheetsService.js`, que mezclan ambos trabajos.

## Estado de correcciones (2026-12-01, despues de la revision)
Corregido con pruebas (frontend 538, backend 282): graves 1, 2 y 3; altos 5 a 12; medios y bajos acotados de las tres revisiones, y los altos y medios de la segunda revision (propiedad por captura, pantalla de pendientes rechazados, filas en blanco al importar, limites de longitud, migracion 117 sin indices, costo de guardar la hoja de salidas, permiso de respaldo igual en frontend y backend).
Sin revision independiente: la ultima ronda (G1 y G2) y el ajuste de permisos. Sin probar en navegador ni en base real.
Pendiente: grave 4 (hashes de PIN, decision del dueno); `Surtido/pages/Validacion.jsx` escribe `pendingSync` sin marcar dueno; la cola de Inventario se marca pero nada la reenvia; el 409 de folios no se remapea solo; pruebas manuales de los cuatro informes.
Cache del service worker: `kirion-v23`, `APP_VERSION` `2026-12-01-v23`.
