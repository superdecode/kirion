/**
 * Largo maximo por columna de texto de la importacion de inventario.
 * Copia gemela de INVENTORY_CELL_LIMITS en
 * backend/src/modules/wms/routes/inventoryImport.routes.js: el servidor rechaza todo
 * el archivo con INVALID_ROWS si una celda lo excede, asi que el cliente lo avisa
 * antes por fila (TOO_LONG). Un test en cada lado compara ambas tablas.
 */
const TEXT_CELL = 255

export const INVENTORY_CELL_LIMITS = Object.freeze(Object.fromEntries([
  ...['codigo', 'codigo_2', 'referencia', 'ubicacion_origen', 'ubicacion_destino', 'operador', 'tipo', 'estado', 'fecha_hora']
    .map((key) => [key, TEXT_CELL]),
  ['notas', 1000],
]))
