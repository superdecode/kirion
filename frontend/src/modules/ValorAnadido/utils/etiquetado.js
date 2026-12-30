import { autoNeedsLabeling, boxCountOf, labelPlan } from './labelPlan'
import { normalizeCodeFast } from '../../Shared/Wms/normalizeCode'

// Un pedido esta surtido cuando Surtido lo cerro (completo o parcial).
export const SURTIDO_DONE_STATUSES = new Set(['complete', 'partial'])

export const VA_TABS = ['pendientes', 'asignadas', 'anomalias', 'completadas', 'todas']

/**
 * Una orden requiere etiquetado segun la regla que ya usa Validacion de Despacho
 * (orderNeedsRelabel). Una vez registrada en Valor Anadido manda el valor guardado:
 * asi hay una sola fuente de verdad y no se contradicen Despacho y Rastreo.
 */
export function requiresLabeling(record, va) {
  if (va && typeof va.requiere_etiquetado === 'boolean') return va.requiere_etiquetado
  return autoNeedsLabeling(record)
}

function vaStateOf(requiere, va) {
  if (!requiere) return 'no_aplica'
  if (va?.status === 'completed') return 'completed'
  if (va?.status === 'assigned') return 'assigned'
  return 'pending'
}

/**
 * Fila de la tabla: une la hoja de salidas, el seguimiento de Surtido, el registro de
 * Valor Anadido y el estado de Despacho. No inventa operador ni fechas si no hay registro.
 */
export function buildRow(record, { tracking, va, dispatch }) {
  const requiere = requiresLabeling(record, va)
  const surtidoStatus = tracking?.status || 'pending_assignment'
  const members = Array.isArray(va?.members) ? va.members : []
  const cancelled = surtidoStatus === 'cancelled'
  return {
    obc: record.outboundOrderNo,
    record,
    cajas: boxCountOf(record),
    plan: labelPlan(record, va),
    tracking: tracking ?? null,
    va: va ?? null,
    hasRecord: Boolean(va),
    requiere,
    surtidoStatus,
    surtidoDone: SURTIDO_DONE_STATUSES.has(surtidoStatus),
    vaState: vaStateOf(requiere, va),
    // La anormalidad es rastreo: sigue visible aunque la orden ya este completada.
    anomaly: requiere && va?.anomalia_at
      ? { motivo: va.anomalia_motivo, nota: va.anomalia_nota ?? '', at: va.anomalia_at, por: va.anomalia_por ?? '' }
      : null,
    descuento: va?.status === 'completed' && va.completado_tipo === 'parcial'
      ? { cajas: va.cajas_descontadas ?? 0, sku: va.sku_descontadas ?? 0 }
      : null,
    members,
    operatorLabel: members.map((m) => m.nombre).join(', '),
    teamNombre: va?.team_nombre ?? null,
    assignedAt: va?.assigned_at ?? null,
    completedAt: va?.completed_at ?? null,
    dispatch: dispatch ?? null,
    cancelled,
    closedForWork: cancelled,
  }
}

export function buildRows(records, { trackingMap = {}, vaMap = {}, dispatchMap = {} } = {}) {
  return records.map((record) => buildRow(record, {
    tracking: trackingMap[record.outboundOrderNo],
    va: vaMap[record.outboundOrderNo],
    dispatch: dispatchMap[record.outboundOrderNo],
  }))
}

/** Lo descontado en un completado parcial: "-3 cajas, -60 etiquetas SKU". */
export function partialDetail(t, { cajas, sku }) {
  return [cajas > 0 && t('va.partial.boxes').replace('{n}', cajas), sku > 0 && t('va.partial.sku').replace('{n}', sku)].filter(Boolean).join(', ')
}

/** Texto del completado parcial, o cadena vacia si la orden cuenta completa. */
export const partialText = (t, descuento) => (descuento ? `${t('va.partial')} (${partialDetail(t, descuento)})` : '')

/** Pertenencia a cada pestana. Pendientes: requiere etiquetado, sin operador y todavia trabajable. */
export function matchesTab(row, tab) {
  switch (tab) {
    case 'pendientes': return row.vaState === 'pending' && !row.closedForWork
    case 'asignadas': return row.vaState === 'assigned'
    case 'anomalias': return Boolean(row.anomaly)
    case 'completadas': return row.vaState === 'completed'
    default: return true
  }
}

export function countTabs(rows) {
  const counts = { pendientes: 0, asignadas: 0, anomalias: 0, completadas: 0, todas: rows.length }
  for (const row of rows) {
    if (matchesTab(row, 'pendientes')) counts.pendientes += 1
    if (row.vaState === 'assigned') counts.asignadas += 1
    if (row.anomaly) counts.anomalias += 1
    if (row.vaState === 'completed') counts.completadas += 1
  }
  return counts
}

/** Una orden requiere etiquetado pero Surtido aun no la termina: se marca visualmente. */
export const isWaitingSurtido = (row) => row.requiere && !row.surtidoDone && !row.cancelled && row.vaState !== 'completed'

/** Carga de trabajo por operador: ordenes que tiene y cuantas ha completado. */
export function workloadByOperator(rows) {
  const map = new Map()
  const entry = (m) => {
    if (!map.has(m.id)) map.set(m.id, { id: m.id, nombre: m.nombre, asignadas: 0, completadas: 0, obcs: [] })
    return map.get(m.id)
  }
  for (const row of rows) {
    if (row.vaState !== 'assigned' && row.vaState !== 'completed') continue
    for (const m of row.members) {
      const e = entry(m)
      if (row.vaState === 'assigned') { e.asignadas += 1; e.obcs.push(row.obc) } else e.completadas += 1
    }
  }
  return [...map.values()].sort((a, b) => b.asignadas - a.asignadas || a.nombre.localeCompare(b.nombre, 'es'))
}

// ── Resolucion de lo que se escanea o pega ────────────────────────────────

/** Indice por numero de orden (normalizado) y, si es unico, por referencia de tercero. */
export function buildOrderIndex(records) {
  const primary = new Map()
  const secondary = new Map()
  for (const record of records) {
    const key = normalizeCodeFast(record.outboundOrderNo || '')
    if (key) primary.set(key, record)
    const third = normalizeCodeFast(record.thirdOrderNo || '')
    if (third && third !== key) secondary.set(third, secondary.has(third) ? null : record)
  }
  return { primary, secondary }
}

/** Cada codigo -> su orden de la hoja, o null si no existe. */
export function resolveCodes(codes, index) {
  return codes.map((input) => {
    const key = normalizeCodeFast(input)
    const record = index.primary.get(key) ?? index.secondary.get(key) ?? null
    return { input, record }
  })
}

function autoFields(record) {
  const plan = labelPlan(record)
  return { auto_cajas: plan.cajas.on, auto_sku: plan.sku.on, auto_sku_codigo: plan.sku.codigo || null }
}

/** Datos que se guardan al registrar una orden: la regla de etiquetado y las cantidades que SI existen. */
export function orderPayload(record, va) {
  return {
    obc: record.outboundOrderNo,
    requiere_etiquetado: requiresLabeling(record, va),
    cajas: boxCountOf(record),
    ...autoFields(record),
    piezas: null, // la hoja no trae piezas por orden: no se estima
  }
}

/**
 * Resumen de etiquetado de UNA orden para Rastreo y Despacho. Una sola fuente de verdad: el
 * registro de Valor Anadido. Sin registro, solo se afirma "No aplica" si la regla de Despacho
 * dice que no requiere; en cualquier otro caso es "Sin registro" (nunca se inventa operador).
 * El registro es por orden: no se afirma que una caja se etiquetara individualmente.
 */
export function etiquetadoSummary(va, record) {
  const requiere = va ? va.requiere_etiquetado : (record ? autoNeedsLabeling(record) : null)
  const members = Array.isArray(va?.members) ? va.members : []
  let state = 'sin_registro'
  if (requiere === false) state = 'no_aplica'
  else if (va?.status === 'completed') state = 'completed'
  else if (va?.anomalia_at) state = 'anomaly'
  else if (va?.status === 'assigned') state = 'assigned'
  else if (va && requiere) state = 'pending'
  return {
    requiere, state, members,
    anomaly: requiere && va?.anomalia_at ? va.anomalia_motivo : null,
    operador: members.map((m) => m.nombre).join(', '),
    team: va?.team_nombre ?? null,
    assignedAt: va?.assigned_at ?? null,
    completedAt: va?.completed_at ?? null,
    assignedBy: va?.assigned_by_nombre ?? null,
    completedBy: va?.completed_by_nombre ?? null,
  }
}

/** Despacho: avisa (sin bloquear) si requiere etiquetado y aun no esta completado. */
export function despachoLabelWarning(va, record) {
  const s = etiquetadoSummary(va, record)
  if (s.state === 'completed' || s.state === 'no_aplica') return null
  return s.requiere === true ? 'pending' : null
}

/**
 * Rastreo: ordenes alcanzadas por la busqueda (por orden o por caja -> orden) con su etiquetado.
 * `results` es la respuesta de /rastreo/buscar; `sheetRecords` la hoja de salidas (opcional).
 */
export function etiquetadoRowsForSearch(results, sheetRecords = [], extraOrderNos = []) {
  const orderNos = new Set(extraOrderNos.filter(Boolean))
  for (const key of ['surtido_validacion', 'surtido_validacion_estado', 'rastreo', 'despacho', 'despacho_ordenes']) {
    for (const row of results?.[key] ?? []) {
      const no = row.outbound_order_no || row.matched_order_no
      if (no) orderNos.add(no)
    }
  }
  const vaByObc = Object.fromEntries((results?.etiquetado ?? []).map((v) => [v.outbound_order_no, v]))
  const sheetByObc = Object.fromEntries(sheetRecords.map((r) => [r.outboundOrderNo, r]))
  return [...orderNos].sort().map((obc) => ({ obc, summary: etiquetadoSummary(vaByObc[obc], sheetByObc[obc]) }))
}
