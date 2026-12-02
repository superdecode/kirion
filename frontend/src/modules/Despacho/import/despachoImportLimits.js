/**
 * Largo maximo por columna de texto de la importacion de Despacho.
 * Copia gemela de DESPACHO_CELL_LIMITS en
 * backend/src/modules/despacho/routes/despachoImport.routes.js: el servidor rechaza todo
 * el archivo con INVALID_ROWS si una celda lo excede, asi que el cliente lo avisa
 * antes por fila (TOO_LONG). Un test en cada lado compara ambas tablas.
 */
const TEXT_CELL = 255

export const DESPACHO_CELL_LIMITS = Object.freeze(Object.fromEntries(
  [
    'referencia', 'tipo', 'conductor', 'unidad', 'fecha_salida', 'destino',
    'orden_salida', 'codigo_caja', 'fecha_hora', 'operador', 'tarima_ref',
  ].map((key) => [key, TEXT_CELL]),
))
