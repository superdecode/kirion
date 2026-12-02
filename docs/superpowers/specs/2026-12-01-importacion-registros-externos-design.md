# Importacion de registros validados fuera del sistema

Fecha: 2026-12-01. Estado: aprobado con cambios el 2026-12-01.

## Intencion
Cuando una validacion o captura se hace fuera de Kirion, poder cargarla desde CSV o Excel para que quede registrada en su modulo, con plantilla descargable que marque los datos obligatorios.

## Decidido por el usuario
- Modulos: DropScan, Surtido, Despacho, Recepcion e Inventario (escaneo).
- El boton de importar vive en la pantalla de registros de cada modulo.
- Los registros entran como ya validados (opcion A).
- No incluye archivos de ordenes, inventario ni bases de consulta.
- Los codigos internos (SEC, PAL, tarima DropScan, folio de despacho, folio de recepcion y demas que muestra el sistema) los genera Kirion al importar. Las referencias del archivo son opcionales y libres.
- Hay una pantalla de vista previa y una confirmacion que avisa cuantos registros se importan y que no se puede deshacer. Despues se pueden filtrar y eliminar a mano.

## No es parte de esto
Bandeja de aprobacion, importacion sin conexion, editar registros existentes, otros modulos.

## Enfoques
1. El navegador llama fila por fila a las rutas actuales de captura. Descartado: esas rutas ponen el usuario en sesion y la fecha actual, exigen sesiones activas y no son atomicas por registro.
2. **Elegido:** un importador comun en backend y frontend, con un adaptador por modulo (columnas, validacion, escritura). Reutiliza las reglas de cada modulo y permite fecha y operador originales.

## Flujo comun
1. Boton "Importar registros" en la pantalla de registros.
2. "Descargar plantilla": Excel con hoja de datos (obligatorios marcados con `*`), hoja de instrucciones y una fila de ejemplo que el importador ignora.
3. Subir .xlsx, .xls o .csv.
4. Vista previa validada por el servidor: errores por fila y resumen de registros a crear. No escribe nada.
5. Confirmacion aparte: "Se van a importar N registros (M filas). Esta accion no se puede deshacer." Al aceptar, el servidor vuelve a validar y escribe. Cada registro (grupo de filas) es una transaccion.
6. Resultado: creados, omitidos y archivo descargable con las filas rechazadas y su motivo.

## Reglas comunes
Propuestas mias, corregibles:
- Referencia (`referencia`, opcional): texto libre, puede repetirse entre archivos y nunca se compara contra codigos internos. Las filas con la misma referencia forman un registro. Sin referencia, forman un registro las filas con los mismos datos de cabecera del modulo y la misma fecha. La vista previa muestra los registros resultantes.
- La referencia se guarda con el registro importado y se puede buscar.
- Filtro "Importados" en cada pantalla de registros. Se elimina con las acciones y permisos actuales: en Despacho primero se cancela el folio y despues se elimina; en Recepcion, eliminar una orden con validaciones requiere administrador o permiso de eliminar.
- Si una fila de un grupo tiene error, no entra ese grupo completo. Los demas grupos si entran.
- `operador`: correo de un usuario activo del mismo tenant. Texto libre no se acepta.
- `fecha_hora`: `AAAA-MM-DD HH:MM` en la zona horaria del usuario que importa. No se aceptan fechas futuras.
- Un codigo se rechaza si se repite el mismo dia, en el archivo o en lo ya registrado (dia local de `fecha_hora`; se comparan codigo principal y secundario). En otro dia se acepta. Decidido por el usuario el 2026-12-01. Esto evita duplicar al subir dos veces el mismo archivo.
- Limites de plan: se aplican igual que en la captura normal.
- Maximo 5,000 filas por archivo.
- Permiso: nivel `eliminar` en la pantalla de registros del modulo (decidido por el usuario el 2026-12-01). Con `crear` o `editar` no se puede importar.
- Requiere conexion. Se bloquea si el equipo tiene capturas del modulo sin sincronizar.

## Marca de importado
Tabla nueva `import_batches` (tenant, modulo, nombre de archivo, filas, creados, omitidos, usuario que importa, fecha) y columna `import_batch_id` nula en la tabla principal de cada modulo y en sus filas de escaneo. En Surtido y Recepcion la orden ya puede existir, por lo que la marca va en cada escaneo. Las pantallas de registros muestran la etiqueta "Importado". Requiere migracion (siguiente numero: 117). El usuario que importa y el operador original se guardan por separado.

## Plantillas
`*` = obligatorio.

### Inventario (pantalla Inventario > Registros)
Un registro = una tarima. Codigos SEC y PAL generados por el sistema. Cabecera para agrupar sin referencia: operador, tipo, ubicacion_origen, ubicacion_destino.

| Columna | Nota |
|---|---|
| referencia | Opcional |
| fecha_hora* | Por escaneo |
| operador* | |
| tipo* | `unificado` o `clasificacion`; igual en todo el grupo |
| ubicacion_origen* | |
| codigo* | |
| codigo_2 | |
| estado | `ok`, `bloqueado`, `no_wms`. Vacio: se calcula contra el stock actual |
| ubicacion_destino | Codigo de una ubicacion activa |
| notas | |

### DropScan (pantalla DropScan > Tarimas)
Un registro = una tarima FINALIZADA con codigo generado. Cabecera para agrupar sin referencia: empresa, canal, operador.

| Columna | Nota |
|---|---|
| referencia | Opcional |
| empresa* | Nombre en configuracion |
| canal* | Nombre en configuracion |
| fecha_hora* | |
| operador* | |
| codigo_guia* | No puede existir en otra tarima |
| peso_kg | |

Si un grupo supera las guias por tarima configuradas, se reparte en varias tarimas y la vista previa lo muestra.

### Surtido (pantalla Surtido > Registros)
Un registro = una orden de salida. `orden_salida` es obligatoria porque Kirion no la genera: viene de la hoja de salidas.

| Columna | Nota |
|---|---|
| orden_salida* | Debe existir en la hoja de salidas |
| codigo_caja* | Debe pertenecer a la orden, misma regla que al escanear |
| fecha_hora* | |
| operador* | |
| cantidad | 1 si esta vacio |
| ubicacion | |
| notas | |

Si la orden ya tiene sesion, se agregan solo las cajas faltantes a esa sesion (una orden, una sesion). Una sesion cancelada rechaza el grupo. El estado final lo calcula la regla actual: completa o abierta segun lo validado.

### Despacho (pantalla Despacho > Folios)
Un registro = un folio con numero generado. Cabecera para agrupar sin referencia: tipo, conductor, unidad, fecha_salida, destino. `orden_salida` viene de la hoja de salidas.

| Columna | Nota |
|---|---|
| referencia | Opcional |
| tipo* | `por_orden` o `por_destino` |
| conductor* | Nombre en el catalogo |
| unidad* | Identificador en el catalogo |
| fecha_salida* | |
| destino | Obligatorio en `por_destino` |
| orden_salida | Obligatorio en `por_orden` |
| codigo_caja* | |
| fecha_hora* | |
| operador* | |
| tarima_ref | |

Propuesta: el folio entra cerrado. Los duplicados se revisan como al escanear, pero la comparacion entre folios del mismo dia usa la fecha original. Una orden cancelada rechaza el grupo.

### Recepcion (pantalla Recepcion > Recibir)
Un registro = una orden de recepcion. Por omision se crea una orden nueva con folio INB generado: cada fila es una linea esperada y ya validada. Cabecera para agrupar sin referencia: operador.

| Columna | Nota |
|---|---|
| referencia | Opcional |
| orden_existente | Opcional. Folio INB o IB Order ya registrados, para validar sus lineas pendientes. Si se llena y no existe, es error |
| codigo_caja* | Con `orden_existente`, debe coincidir con una linea pendiente |
| fecha_hora* | |
| operador* | |
| ubicacion* | Ubicacion o numero de tarima |
| cliente | |

Con `orden_existente`, una caja rechazada no bloquea las demas. Si esa orden no tiene modo de validacion, se rechaza con el aviso de elegirlo primero. El estado de la orden se calcula con la regla actual.

## Orden de construccion
1. Importador comun, marca de importado e Inventario.
2. DropScan.
3. Recepcion.
4. Surtido.
5. Despacho.

Cada paso queda utilizable y se prueba antes del siguiente.

## Riesgos
- Importar a nombre de otro operador altera sus reportes de productividad; por eso se guarda quien importo.
- Los registros cuentan de inmediato; no hay deshacer, solo eliminacion manual.
- Subir dos veces el mismo archivo se detiene por los codigos repetidos del mismo dia; si se cambian las fechas, se vuelven a crear.
- Un codigo secundario compartido por varias cajas del mismo dia (por ejemplo, una etiqueta de SKU) se rechaza.
- El estado de Inventario calculado contra el stock actual puede diferir del que habia al capturar.
- Publicar requiere correr la migracion y desplegar backend.

## Queda a criterio de quien construye
Nombres de rutas y archivos, diseno del modal (siguiendo `frontend/CLAUDE.md`), textos en `es.js` y `zh.js`.
