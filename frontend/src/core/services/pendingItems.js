import { splitByOwner } from '../offline/currentOwner'

const SUMMARY_MAX = 120
const CELL_MAX = 32000
const CODE_FIELDS = ['codigo_guia', 'codigo_caja', 'codigo', 'code', 'guia', 'folio_numero']

function pickCode(payload) {
  for (const holder of [payload, payload?.body]) {
    if (!holder || typeof holder !== 'object') continue
    for (const field of CODE_FIELDS) {
      if (holder[field] != null && holder[field] !== '') return `${field}: ${holder[field]}`
    }
  }
  return ''
}

/**
 * One line describing what a rejected or foreign item carried: its code or guide
 * when it has one, else a short JSON. Never throws.
 * @param {{ payload?: object | null } | null | undefined} entry
 */
export function summarizePayload(entry) {
  const payload = entry?.payload
  if (payload == null) return ''
  const code = pickCode(payload)
  if (code) return code
  try {
    const json = JSON.stringify(payload)
    return json.length > SUMMARY_MAX ? `${json.slice(0, SUMMARY_MAX)}...` : json
  } catch {
    return ''
  }
}

/** 'YYYY-MM-DD HH:mm' in local time; empty for a missing or invalid time. */
export function formatReasonTime(ms) {
  const d = new Date(ms)
  if (ms == null || Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const toMs = (value) => {
  const ms = typeof value === 'number' ? value : Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

const ownerLabel = (owner) => `${owner.tenantId}/${owner.userId}`

/**
 * Items captured by a different user, across every pending store (DropScan queue,
 * module queue, Surtido and Inventario pendingSync). They are never replayed by
 * the current user; this list is what lets them be seen, exported or discarded.
 * @returns {{ source: 'queue'|'moduleQueue'|'surtido'|'inventario', ref: unknown, type: string, summary: string, owner: object, at: number | null }[]}
 */
export function listForeignItems({ queue = [], moduleQueue = [], surtido = [], inventario = [] }, current) {
  const foreign = (items) => splitByOwner(items, current).foreign
  return [
    ...foreign(queue).map((i) => ({
      source: 'queue', ref: i.id, owner: i.owner, at: toMs(i.timestamp),
      type: i.kind === 'create_session' ? 'dropscan_create_session' : 'dropscan_scan',
      summary: summarizePayload({ payload: i }),
    })),
    ...foreign(moduleQueue).map((i) => ({
      source: 'moduleQueue', ref: i.id, owner: i.owner, at: toMs(i.ts), type: i.type || 'unknown', summary: summarizePayload(i),
    })),
    ...foreign(surtido).map((i) => ({
      source: 'surtido', ref: i.key, owner: i.owner, at: toMs(i.ts ?? i.timestamp), type: `surtido_${i.kind || 'scan'}`, summary: summarizePayload(i),
    })),
    ...foreign(inventario).map((i) => ({
      source: 'inventario', ref: i.key, owner: i.owner, at: toMs(i.ts ?? i.timestamp), type: 'inventario_event', summary: summarizePayload(i),
    })),
  ]
}

const DEFAULT_LABELS = {
  rejectedSheet: 'Rechazados', foreignSheet: 'Otro usuario',
  type: 'Tipo', reason: 'Motivo', time: 'Fecha', summary: 'Resumen', payload: 'Datos', owner: 'Usuario',
}

const text = (value) => String(value ?? '').slice(0, CELL_MAX)

function jsonCell(value) {
  try {
    return text(JSON.stringify(value))
  } catch {
    return ''
  }
}

/**
 * Sheets for the xlsx export as arrays of rows of strings (so codes such as 00123
 * stay text). The second sheet exists only when there are foreign items.
 * @param {{ letters: object[], foreign: object[], labels?: Partial<typeof DEFAULT_LABELS> }} input
 * @returns {{ name: string, rows: string[][] }[]}
 */
export function buildExportSheets({ letters, foreign, labels = {} }) {
  const l = { ...DEFAULT_LABELS, ...labels }
  const sheets = [{
    name: l.rejectedSheet,
    rows: [
      [l.type, l.reason, l.time, l.summary, l.payload],
      ...letters.map((x) => [text(x.type), text(x.reason), formatReasonTime(x.at), text(summarizePayload(x)), jsonCell(x.payload)]),
    ],
  }]
  if (foreign.length > 0) {
    sheets.push({
      name: l.foreignSheet,
      rows: [
        [l.type, l.owner, l.time, l.summary, l.payload],
        ...foreign.map((x) => [text(x.type), ownerLabel(x.owner), formatReasonTime(x.at), text(x.summary), '']),
      ],
    })
  }
  return sheets
}
