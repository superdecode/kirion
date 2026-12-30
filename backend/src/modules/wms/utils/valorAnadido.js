import { normalizeDecision } from './valorAnadidoDecision.js'

// Reglas puras de Valor Anadido (etiquetado): sin acceso a base de datos.

export const VA_STATUSES = ['pending', 'assigned', 'completed']
export const MAX_ORDERS_PER_REQUEST = 500
export const MAX_REASON_LENGTH = 500
export const ANOMALY_REASONS = ['orden_no_encontrada', 'material_no_encontrado', 'otro']

/**
 * Separa una lista pegada: acepta saltos de linea, comas, punto y coma, tabulaciones y
 * espacios. Quita vacios y duplicados (sin distinguir mayusculas) conservando el orden.
 */
export function parseOrderList(input) {
  const raw = Array.isArray(input) ? input.join('\n') : String(input ?? '')
  const seen = new Set()
  const out = []
  for (const token of raw.split(/[\s,;]+/)) {
    const code = token.trim()
    if (!code) continue
    const key = code.toUpperCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(code)
  }
  return out
}

/**
 * Integrantes de una asignacion: [{id, nombre}] sin repetidos y con id entero positivo.
 * Devuelve { members } o { error }.
 */
export function normalizeMembers(input) {
  if (!Array.isArray(input) || input.length === 0) return { error: 'members_required' }
  const seen = new Set()
  const members = []
  for (const item of input) {
    const id = Number(item?.id)
    if (!Number.isInteger(id) || id <= 0) return { error: 'member_invalid' }
    if (seen.has(id)) continue
    seen.add(id)
    members.push({ id, nombre: String(item?.nombre ?? '').trim() })
  }
  return { members }
}

/** Parte que se acredita a cada integrante: 1 orden entre n. Sin redondear. */
export function shareOf(memberCount) {
  const n = Number(memberCount)
  return Number.isInteger(n) && n > 0 ? 1 / n : 0
}

/** Redondeo solo para mostrar. */
export function roundForDisplay(value, decimals = 2) {
  const factor = 10 ** decimals
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor
}

export function operatorLabel(members) {
  return (members ?? []).map((m) => m.nombre).filter(Boolean).join(', ')
}

/** Normaliza un numero opcional (cajas/piezas): null si no existe o no es valido. */
export function optionalCount(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** Lo detectado desde la hoja (que se etiqueta); solo se guarda si el cliente lo envia. */
function autoDetected(item) {
  if (typeof item?.auto_cajas !== 'boolean') return {}
  const code = typeof item.auto_sku_codigo === 'string' ? item.auto_sku_codigo.trim().slice(0, 300) : ''
  return { auto_cajas: item.auto_cajas, auto_sku: item.auto_sku === true, auto_sku_codigo: code || null }
}

/**
 * Normaliza las ordenes de una peticion. Cada una: { obc, requiere_etiquetado, cajas, piezas }.
 * `requiere_etiquetado` lo calcula el cliente con la regla de Despacho (relabelUtils) y se
 * guarda como copia en la orden; ahi queda la unica fuente de verdad.
 */
export function normalizeOrdersPayload(input) {
  if (!Array.isArray(input)) return { error: 'orders_required' }
  const seen = new Set()
  const orders = []
  for (const item of input) {
    const obc = String(typeof item === 'string' ? item : item?.obc ?? '').trim()
    if (!obc) continue
    const key = obc.toUpperCase()
    if (seen.has(key)) continue
    seen.add(key)
    const decision = normalizeDecision(item?.decision)
    orders.push({
      obc,
      requiere_etiquetado: typeof item === 'object' && item?.requiere_etiquetado === false ? false : true,
      cajas: typeof item === 'object' ? optionalCount(item?.cajas) : null,
      piezas: typeof item === 'object' ? optionalCount(item?.piezas) : null,
      ...autoDetected(item),
      ...(decision ? { decision } : {}),
    })
  }
  if (orders.length === 0) return { error: 'orders_required' }
  if (orders.length > MAX_ORDERS_PER_REQUEST) return { error: 'too_many_orders' }
  return { orders }
}

export function normalizeReason(value) {
  const reason = String(value ?? '').trim()
  return reason.length > 0 && reason.length <= MAX_REASON_LENGTH ? reason : null
}

const labelCount = (value) => {
  const n = optionalCount(value)
  return n === null ? null : Number.isInteger(n) && n <= 1000000 ? n : undefined
}

/** Configuracion capturada a mano: que se etiqueta y cuantas etiquetas. */
export function normalizeLabelConfig(body) {
  const { etiqueta_cajas: boxes, etiqueta_sku: sku } = body ?? {}
  if (typeof boxes !== 'boolean' || typeof sku !== 'boolean') return { error: 'Indica qué se va a etiquetar' }
  const cajasEtiquetas = boxes ? labelCount(body.cajas_etiquetas) : null
  const skuEtiquetas = sku ? labelCount(body.sku_etiquetas) : null
  if (cajasEtiquetas === undefined || skuEtiquetas === undefined) return { error: 'La cantidad de etiquetas debe ser un número entero' }
  const code = sku ? String(body.sku_codigo ?? '').trim() : ''
  if (code.length > 300) return { error: 'El SKU es demasiado largo' }
  return {
    config: {
      etiqueta_cajas: boxes, cajas_etiquetas: cajasEtiquetas,
      etiqueta_sku: sku, sku_codigo: code || null, sku_etiquetas: skuEtiquetas,
      cajas: optionalCount(body.cajas),
    },
  }
}

export function describeLabelConfig(c) {
  const qty = (n) => (n === null || n === undefined ? 'sin cantidad' : n)
  const parts = []
  if (c.etiqueta_cajas) parts.push(`Cajas exteriores: ${qty(c.cajas_etiquetas)}`)
  if (c.etiqueta_sku) parts.push(`SKU interno${c.sku_codigo ? ` ${c.sku_codigo}` : ''}: ${qty(c.sku_etiquetas)}`)
  return parts.join(' · ') || 'No requiere etiquetado'
}
