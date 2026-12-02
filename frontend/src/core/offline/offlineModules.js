/** Screens that can keep working without a connection, by route (lower case). */
const OFFLINE_SCREENS = {
  '/dropscan/escaneo': 'dropscan',
  '/surtido/validacion': 'surtido',
  '/despacho/validar': 'despacho',
  '/despacho/folios': 'despacho',
  '/inventario/escaneo': 'inventario',
  '/recepcion/escanear': 'recepcion',
  '/recepcion/recibir': 'recepcion',
};

/**
 * @param {string} pathname
 * @returns {string | null} offline module key, or null when the screen needs a connection
 */
export function moduleForPath(pathname) {
  // The router matches case-insensitively and the sidebar links are capitalised
  // (/DropScan/escaneo), so the pathname must be compared in lower case.
  const path = (pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname).toLowerCase();
  return OFFLINE_SCREENS[path] ?? null;
}
