/**
 * Permission resolution for 4-action level system:
 *
 * Level stored in DB          Actions allowed
 * ─────────────────────────────────────────────
 * sin_acceso                  (none)
 * ver                         ver
 * crear                       ver, crear, editar, imprimir
 * actualizar                  ver, crear, editar, imprimir, cancelar, exportar, desbloquear
 * eliminar                    ALL (ver, crear, editar, imprimir, cancelar, exportar, desbloquear, eliminar)
 *
 * Legacy level mapping (for data that wasn't fully migrated):
 *   total → eliminar, gestion → actualizar, escritura → crear, lectura → ver
 *
 * Frontend admin UI maps checkboxes to these same level names:
 *   [✓Ver] [✓Crear] [✓Actualizar] [✓Eliminar]
 * Checking "Crear" also checks "Ver", checking "Actualizar" checks all previous, etc.
 */

const LEVEL_HIERARCHY = ['sin_acceso', 'ver', 'crear', 'actualizar', 'eliminar']

// Warn once per user (per process) about the legacy admin bypass instead of on
// every request — a tenant that hasn't re-logged in would otherwise log this on
// each authorized call. Bounded to avoid unbounded growth in a long-lived process.
const _legacyAdminWarned = new Set()
function warnLegacyAdminOnce(userId) {
  if (_legacyAdminWarned.has(userId)) return
  if (_legacyAdminWarned.size > 5000) _legacyAdminWarned.clear()
  _legacyAdminWarned.add(userId)
  console.warn('[permissions] admin bypass via legacy rol_nombre — user should re-login', userId)
}

// Legacy level mapping (for data that wasn't fully migrated)
const LEGACY_MAP = { total: 'eliminar', gestion: 'actualizar', escritura: 'crear', lectura: 'ver' }
const MODULE_ALIASES = {
  'dropscan.historial': 'dropscan.tarimas',
  'inventory.historial': 'inventory.tarimas',
}

// Fallback paths: if the primary path is absent (not explicitly sin_acceso), try the alternate path.
// Handles roles created before/after FEP was merged into DropScan (mig 011 vs mig 048).
const MODULE_FALLBACKS = {
  'fep.folios': 'dropscan.folios',
  'dropscan.folios': 'fep.folios',
  'inventario.registros': 'inventory.tarimas',
  'despacho.validar': 'despacho.folios',
  'recepcion.validacion': 'recepcion.recibir',
  // Valor Anadido hereda el acceso de Surtido Ordenes mientras el rol no defina sus propios permisos.
  'valor_anadido.ordenes': 'surtido.ordenes',
  'valor_anadido.asignar': 'surtido.ordenes',
  'valor_anadido.completar': 'surtido.ordenes',
  'valor_anadido.reabrir': 'surtido.ordenes',
  'valor_anadido.exportar': 'surtido.ordenes',
  'valor_anadido.equipos': 'surtido.ordenes',
  'valor_anadido.productividad': 'surtido.ordenes',
  // Productividad de Surtido hereda el acceso de Surtido Registros (consultar y, con actualizar, editar metas y captura).
  'surtido.productividad': 'surtido.registros',
}

function normalizeLevel(level) {
  if (!level) return 'sin_acceso'
  const lvl = String(level).toLowerCase()
  return LEGACY_MAP[lvl] || lvl
}

const ACTION_MIN_LEVEL = {
  ver:         'ver',
  crear:       'crear',
  editar:      'crear',
  imprimir:    'crear',
  actualizar:  'actualizar',
  cancelar:    'actualizar',
  exportar:    'actualizar',
  desbloquear: 'actualizar',
  eliminar:    'eliminar',
}

function resolvePermission(level, action) {
  const lvl = normalizeLevel(level)

  if (lvl === 'eliminar') return true
  if (lvl === 'sin_acceso' || lvl === '') return false

  const minLevel = ACTION_MIN_LEVEL[action]
  if (!minLevel) return false

  const currentIdx = LEVEL_HIERARCHY.indexOf(lvl)
  const requiredIdx = LEVEL_HIERARCHY.indexOf(minLevel)

  return currentIdx >= requiredIdx
}

// Returns null when the path is absent, so callers can tell "not configured"
// from an explicit 'sin_acceso'.
function findLevel(permisos, path) {
  const parts = path.split('.')
  let current = permisos
  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = current[part]
    } else {
      return null
    }
  }
  return typeof current === 'string' && current !== '' ? normalizeLevel(current) : null
}

function lookupPath(permisos, path) {
  return findLevel(permisos, path) ?? 'sin_acceso'
}

// Modulos nuevos que heredan el acceso de otro mientras el rol no defina el suyo: solo para consultar.
// Editar (metas, captura, asignar) siempre se concede de forma explicita en el rol.
const heredaSoloVer = (modulePath) => modulePath.startsWith('valor_anadido.') || modulePath === 'surtido.productividad'
const capToView = (level) => (['crear', 'actualizar', 'eliminar'].includes(level) ? 'ver' : level)

function getPermissionLevel(permisos, modulePath) {
  if (!permisos || !modulePath) return 'sin_acceso'

  const resolvedModule = MODULE_ALIASES[modulePath] || modulePath
  const level = findLevel(permisos, resolvedModule)
  // An explicit level (even sin_acceso) wins; the fallback only covers an absent path.
  if (level !== null) return level

  const fallback = MODULE_FALLBACKS[modulePath]
  if (!fallback) return 'sin_acceso'
  const inherited = lookupPath(permisos, fallback)
  // En Surtido asignar y cambiar estado exigen "actualizar": heredar "crear" no debe dar mas que ver.
  return heredaSoloVer(modulePath) ? capToView(inherited) : inherited
}

/**
 * Middleware factory: requirePermission('dropscan.escaneo', 'crear')
 */
export function requirePermission(modulePath, action) {
  return (req, res, next) => {
    const user = req.fullUser
    if (!user) {
      return res.status(401).json({ error: 'No autenticado' })
    }

    // Admin bypass: prefer es_admin_tenant flag; fall back to rol_nombre string for
    // tokens issued before migration 041 (backward compat for 1 release cycle).
    const isAdmin = user.es_admin_tenant === true ||
      (user.es_admin_tenant === undefined && user.rol_nombre === 'Administrador')
    if (isAdmin) {
      if (user.es_admin_tenant === undefined) {
        warnLegacyAdminOnce(user.id)
      }
      return next()
    }

    const level = getPermissionLevel(user.permisos, modulePath)
    const hasPermission = resolvePermission(level, action)

    if (!hasPermission) {
      console.warn('[permissions] denied user=%s tenant=%s module=%s action=%s level=%s route=%s',
        user.id, req.tenantId, modulePath, action, level, req.originalUrl)
      return res.status(403).json({ error: 'No tienes permisos para esta acción' })
    }

    next()
  }
}

export function requireAnyPermission(candidates) {
  return (req, res, next) => {
    const user = req.fullUser
    if (!user) {
      return res.status(401).json({ error: 'No autenticado' })
    }

    const isAdmin = user.es_admin_tenant === true ||
      (user.es_admin_tenant === undefined && user.rol_nombre === 'Administrador')
    if (isAdmin) {
      if (user.es_admin_tenant === undefined) {
        warnLegacyAdminOnce(user.id)
      }
      return next()
    }

    const hasAnyPermission = Array.isArray(candidates) && candidates.some(({ modulePath, action }) => {
      const level = getPermissionLevel(user.permisos, modulePath)
      return resolvePermission(level, action)
    })

    if (!hasAnyPermission) {
      console.warn('[permissions] denied(any) user=%s tenant=%s candidates=%s route=%s',
        user.id, req.tenantId, JSON.stringify(candidates), req.originalUrl)
      return res.status(403).json({ error: 'No tienes permisos para esta acción' })
    }

    next()
  }
}

export { resolvePermission, getPermissionLevel, normalizeLevel, LEVEL_HIERARCHY, ACTION_MIN_LEVEL }
