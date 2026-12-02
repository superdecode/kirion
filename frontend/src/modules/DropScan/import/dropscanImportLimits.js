/**
 * Largo maximo por columna de texto de la importacion de DropScan.
 * Copia gemela de DROPSCAN_CELL_LIMITS en
 * backend/src/modules/dropscan/routes/dropscanImport.routes.js: el servidor rechaza todo
 * el archivo con INVALID_ROWS si una celda lo excede, asi que el cliente lo avisa
 * antes por fila (TOO_LONG). Un test en cada lado compara ambas tablas.
 */
const TEXT_CELL = 255

export const DROPSCAN_CELL_LIMITS = Object.freeze(Object.fromEntries(
  ['referencia', 'empresa', 'canal', 'fecha_hora', 'operador', 'codigo_guia', 'peso_kg']
    .map((key) => [key, TEXT_CELL]),
))
