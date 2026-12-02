import { formatFolioSalida } from '../import/salidaDate'
import { extractBaseCode } from '../../Shared/Wms/extractBaseCode'
import { parseDeliveryDate } from '../../Shared/Wms/deliveryDate'

function fmtDate(dt) {
  if (!dt) return '—'
  return new Date(dt).toLocaleDateString('es-MX', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

function getOrderDate(order, folio) {
  if (order.outbound_date) return String(order.outbound_date)
  try {
    const meta = typeof order.notas === 'string' ? JSON.parse(order.notas) : null
    if (meta?.outbound_date) return String(meta.outbound_date)
  } catch {}
  if (folio?.fecha_salida) return String(folio.fecha_salida).slice(0, folio.import_batch_id ? 10 : undefined)
  if (folio?.created_at) return String(folio.created_at)
  return null
}

// Requires a clock time before the offset, so a dashed date like "13-10-2026" isn't read as a zone.
const HAS_TZ = /\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}(:?\d{2})?)$/i

function fmtClock(str) {
  const time = str.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?\s*m?\.?/i)
  if (!time) return ''
  let hour = Number(time[1])
  const meridiem = time[3]?.toLowerCase()
  if (meridiem === 'p' && hour < 12) hour += 12
  if (meridiem === 'a' && hour === 12) hour = 0
  return ` ${String(hour).padStart(2, '0')}:${time[2]}`
}

function fmtOrderDate(raw) {
  if (!raw) return '—'
  const str = String(raw).trim()

  // Raw WMS strings ("13/10/2026 08:30:00") are D/M/Y, which new Date() can't parse.
  // Zone-aware ISO timestamps (folio created_at) still go through Date.
  if (!HAS_TZ.test(str)) {
    const { dateKey } = parseDeliveryDate(str)
    if (dateKey) {
      const [y, m, d] = dateKey.split('-')
      return `${d}/${m}/${y}${fmtClock(str)}`
    }
  }

  const parsed = new Date(str.length > 10 ? str : str + 'T12:00:00')
  if (isNaN(parsed.getTime())) return str
  return str.length > 10 ? fmtDateTime(str) : fmtDate(str + 'T12:00:00')
}

function fmtDateTime(dt) {
  if (!dt) return '—'
  return new Date(dt).toLocaleString('es-MX', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

// SKU-cascade scans document a box already listed right before them — never a
// physical box on its own, so the printed packing list counts them as part of that
// box's line instead of a separate entry.
function boxScansOf(order) {
  return (order.scans ?? []).filter(s => !s.es_sku)
}

// base(box code) -> SKU value. Current format: sku_valor lives on the box's own
// scan row. Legacy format (older test data): a separate es_sku=true cascade row
// chained onto the box via codigo_caja_previo.
function skuByBoxBase(order) {
  const map = new Map()
  for (const s of order.scans ?? []) {
    if (s.sku_valor && !s.es_sku) {
      const base = extractBaseCode(s.codigo_caja) || s.codigo_caja
      if (base) map.set(base, s.sku_valor)
      continue
    }
    if (!s.es_sku || !s.codigo_caja_previo) continue
    const base = extractBaseCode(s.codigo_caja_previo) || s.codigo_caja_previo
    if (base) map.set(base, s.codigo_caja)
  }
  return map
}

// Returns [base, count, sku] — sku is the product code validated for that box, or
// null when the box didn't need one. Always keeps the real box code as the primary
// value; the SKU is an annotation on it, never a replacement for it.
export function getOrderCodes(order) {
  const scans = boxScansOf(order)
  if (scans.length === 0) return []
  const skuByBase = skuByBoxBase(order)
  const map = new Map()
  for (const s of scans) {
    const base = extractBaseCode(s.codigo_caja) || s.codigo_caja
    if (!base) continue
    map.set(base, (map.get(base) || 0) + 1)
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([base, count]) => [base, count, skuByBase.get(base) || null])
}

export function getOrderTarimas(order) {
  const scans = boxScansOf(order)
  const refs = new Set()
  for (const s of scans) {
    if (s.tarima_ref) refs.add(s.tarima_ref)
  }
  return Array.from(refs).sort()
}

function getTarimaScans(order) {
  const scans = boxScansOf(order)
  const map = new Map()
  for (const s of scans) {
    const ref = s.tarima_ref || 'Sin tarima'
    if (!map.has(ref)) map.set(ref, [])
    const base = extractBaseCode(s.codigo_caja) || s.codigo_caja
    if (base) map.get(ref).push(base)
  }
  return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b))
}

const TH = {
  background: '#eef2ff',
  color: '#4c1d95',
  padding: '5px 8px',
  fontSize: '9px',
  fontWeight: '700',
  borderBottom: '1px solid #c7d2fe',
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  textAlign: 'left',
  whiteSpace: 'nowrap',
}

const TD = {
  padding: '6px 8px',
  borderBottom: '1px solid #e0e7ff',
  fontSize: '10px',
  verticalAlign: 'top',
}

const REJECTION_ROWS = 12

function getUniqueDestinations(orders) {
  const seen = new Set()
  const result = []
  for (const o of orders) {
    const d = (o.destinatario || '').trim()
    if (d && !seen.has(d)) { seen.add(d); result.push(d) }
  }
  return result
}

export default function PrintFolioContent({ folio, orders }) {
  if (!folio) return null

  const totalBultos = orders.reduce((s, o) => s + (Number(o.bultos) || 0), 0)
  const showTarimas = !!folio.validar_por_tarimas
  const destinations = getUniqueDestinations(orders)
  const destinationsLabel = destinations.length > 0 ? destinations.join(' / ') : '—'

  return (
    <div id="print-folio-content" style={{ fontFamily: 'Arial, Helvetica, sans-serif', fontSize: '10px', color: '#1a1a1a' }}>

      {/* ── Cabecera ─────────────────────────────────────────────────────── */}
      <div style={{ border: '1px solid #c7d2fe', marginBottom: '14px' }}>
        <div style={{ background: 'linear-gradient(90deg, #eef2ff 0%, #eff6ff 100%)', color: '#3730a3', padding: '7px 10px', textAlign: 'center', fontWeight: '800', fontSize: '13px', letterSpacing: '0.5px' }}>
          FOLIO DE DESPACHO
        </div>
        {/* Row 1 */}
        <div style={{ display: 'flex', borderTop: '1px solid #c7d2fe' }}>
          {[
            { label: 'Folio',      value: folio.folio_numero },
            { label: 'Conductor',  value: folio.conductor_nombre || '—' },
            { label: 'Unidad',     value: folio.unidad_placa || '—' },
          ].map(({ label, value }, i, arr) => (
            <div key={label} style={{ flex: 1, padding: '5px 8px', borderRight: i < arr.length - 1 ? '1px solid #c7d2fe' : 'none' }}>
              <span style={{ fontWeight: '600', color: '#6366f1', fontSize: '8px', display: 'block', textTransform: 'uppercase', letterSpacing: '0.08em' }}>{label}</span>
              <span style={{ fontWeight: '700', fontSize: '10px', color: '#1e1b4b' }}>{value}</span>
            </div>
          ))}
        </div>
        {/* Row 2 */}
        <div style={{ display: 'flex', borderTop: '1px solid #c7d2fe' }}>
          {[
            { label: 'Fecha Salida', value: folio.import_batch_id ? formatFolioSalida(folio) : fmtDate(folio.fecha_salida) },
            { label: 'Operador',     value: folio.operador_nombre || '—' },
            { label: destinations.length > 1 ? 'Destinos' : 'Destino', value: destinationsLabel },
          ].map(({ label, value }, i, arr) => (
            <div key={label} style={{ flex: 1, padding: '5px 8px', borderRight: i < arr.length - 1 ? '1px solid #c7d2fe' : 'none' }}>
              <span style={{ fontWeight: '600', color: '#6366f1', fontSize: '8px', display: 'block', textTransform: 'uppercase', letterSpacing: '0.08em' }}>{label}</span>
              <span style={{ fontWeight: '700', fontSize: '10px', color: '#1e1b4b' }}>{value}</span>
            </div>
          ))}
        </div>
      </div>

      {/* ── Tabla de órdenes ─────────────────────────────────────────────── */}
      <table style={{ width: '100%', borderCollapse: 'collapse', border: '1px solid #c7d2fe', marginBottom: '16px' }}>
        <thead>
          <tr>
            <th style={{ ...TH, width: '30px', textAlign: 'center' }}>#</th>
            <th style={TH}>Orden</th>
            <th style={{ ...TH, whiteSpace: 'nowrap' }}>Fecha Entrega</th>
            <th style={TH}>Código</th>
            {showTarimas && <th style={{ ...TH, textAlign: 'center', width: '70px' }}># Tarima</th>}
            <th style={TH}>Destinatario</th>
            <th style={{ ...TH, textAlign: 'center' }}>Bultos</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o, i) => {
            const codes = getOrderCodes(o)
            const tarimas = showTarimas ? getOrderTarimas(o) : []
            const orderDate = getOrderDate(o, folio)
            return (
              <tr key={o.id || i} style={{ background: i % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                <td style={{ ...TD, textAlign: 'center', color: '#94a3b8', fontWeight: '600' }}>{i + 1}</td>
                <td style={{ ...TD, fontFamily: 'monospace', fontWeight: '700', color: '#1e3a5f', whiteSpace: 'nowrap' }}>
                  {o.outbound_order_no || '—'}
                </td>
                <td style={{ ...TD, whiteSpace: 'nowrap', color: '#475569', fontSize: '9px' }}>
                  {fmtOrderDate(orderDate)}
                </td>
                <td style={TD}>
                  {codes.length > 0
                    ? codes.map(([base, count, sku]) => (
                        <div key={base} style={{ display: 'flex', alignItems: 'baseline', gap: '6px', lineHeight: '1.65' }}>
                          <span style={{ fontFamily: 'monospace', fontSize: '9px', fontWeight: '700', color: '#1e3a5f' }}>{base}</span>
                          {sku && <span style={{ fontFamily: 'monospace', fontSize: '8.5px', color: '#15803d', fontWeight: '600' }}>(SKU: {sku})</span>}
                          <span style={{ fontSize: '8.5px', color: '#64748b' }}>({count})</span>
                        </div>
                      ))
                    : <span style={{ color: '#94a3b8' }}>—</span>
                  }
                </td>
                {showTarimas && (
                  <td style={{ ...TD, textAlign: 'center' }}>
                    {tarimas.length > 0
                      ? tarimas.map(ref => (
                          <div key={ref} style={{ fontFamily: 'monospace', fontSize: '9px', fontWeight: '700', color: '#4338ca', lineHeight: '1.6' }}>{ref}</div>
                        ))
                      : <span style={{ color: '#94a3b8' }}>—</span>
                    }
                  </td>
                )}
                <td style={{ ...TD, color: '#334155' }}>{o.destinatario || '—'}</td>
                <td style={{ ...TD, textAlign: 'center', fontWeight: '600' }}>{o.bultos ?? '—'}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={showTarimas ? 5 : 4} style={{ ...TD, background: '#eef2ff', fontWeight: '800', color: '#3730a3', borderBottom: 'none' }}>
              TOTALES
            </td>
            <td style={{ ...TD, background: '#eef2ff', fontWeight: '600', color: '#3730a3', borderBottom: 'none' }}>
              {orders.length} orden{orders.length !== 1 ? 'es' : ''}
            </td>
            <td style={{ ...TD, background: '#eef2ff', fontWeight: '800', color: '#3730a3', textAlign: 'center', borderBottom: 'none' }}>
              {totalBultos}
            </td>
          </tr>
        </tfoot>
      </table>

      {/* ── Detallado por Tarima ─────────────────────────────────────────── */}
      {showTarimas && orders.some(o => getOrderTarimas(o).length > 0) && (
        <>
          <div style={{ background: '#eef2ff', color: '#3730a3', padding: '5px 8px', fontWeight: '700', fontSize: '10px', border: '1px solid #c7d2fe', marginBottom: '8px' }}>
            DETALLADO POR TARIMA
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', border: '1px solid #c7d2fe', marginBottom: '16px' }}>
            <thead>
              <tr>
                <th style={{ ...TH, width: '80px' }}>Orden</th>
                <th style={{ ...TH, width: '70px', textAlign: 'center' }}># Tarima</th>
                <th style={TH}>Códigos escaneados</th>
                <th style={{ ...TH, textAlign: 'center', width: '50px' }}>Cant</th>
              </tr>
            </thead>
            <tbody>
              {orders.flatMap((o, oi) =>
                getTarimaScans(o).map(([ref, codes], ti) => (
                  <tr key={`${oi}-${ref}`} style={{ background: oi % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                    {ti === 0
                      ? <td style={{ ...TD, fontFamily: 'monospace', fontWeight: '700', color: '#1e3a5f', whiteSpace: 'nowrap', verticalAlign: 'top' }}
                            rowSpan={getTarimaScans(o).length}>
                          {o.outbound_order_no || '—'}
                        </td>
                      : null
                    }
                    <td style={{ ...TD, textAlign: 'center', fontFamily: 'monospace', fontWeight: '700', color: '#4338ca' }}>
                      {ref}
                    </td>
                    <td style={{ ...TD, fontSize: '9px' }}>
                      {codes.map((c, ci) => (
                        <span key={ci} style={{ fontFamily: 'monospace', marginRight: '6px', color: '#1e3a5f' }}>{c}</span>
                      ))}
                    </td>
                    <td style={{ ...TD, textAlign: 'center', fontWeight: '600' }}>{codes.length}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </>
      )}

      {/* ── Detallado de rechazos ─────────────────────────────────────────── */}
      <div style={{ background: '#eef2ff', color: '#3730a3', padding: '5px 8px', fontWeight: '700', fontSize: '10px', border: '1px solid #c7d2fe', marginBottom: '8px' }}>
        DETALLADO DE RECHAZOS
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', border: '1px solid #c7d2fe', marginBottom: '24px' }}>
        <thead>
          <tr>
            <th style={{ ...TH, width: '30px', textAlign: 'center' }}>#</th>
            <th style={{ ...TH, width: '35%' }}>Código</th>
            <th style={{ ...TH, textAlign: 'center', width: '60px' }}>Cant</th>
            <th style={TH}>Observación</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: REJECTION_ROWS }, (_, i) => (
            <tr key={i} style={{ background: i % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
              <td style={{ ...TD, textAlign: 'center', color: '#94a3b8' }}>{i + 1}</td>
              <td style={TD}>&nbsp;</td>
              <td style={TD}>&nbsp;</td>
              <td style={TD}>&nbsp;</td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* ── Firmas ───────────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '8px' }}>
        {['Conductor — ' + (folio.conductor_nombre || ''), 'Recibe'].map(label => (
          <div key={label} style={{ flex: 1, textAlign: 'center' }}>
            <div style={{ borderTop: '1px solid #334155', margin: '55px 24px 7px' }} />
            <span style={{ fontSize: '8.5px', color: '#78716c', fontWeight: '600' }}>{label}</span>
          </div>
        ))}
      </div>

      {/* ── Footer ───────────────────────────────────────────────────────── */}
      <div style={{ marginTop: '14px', borderTop: '1px solid #c7d2fe', textAlign: 'center', fontSize: '8px', color: '#64748b', paddingTop: '7px' }}>
        Generado el {new Date().toLocaleString('es-MX')} · Sistema Kirion WMS Auxiliar
      </div>
    </div>
  )
}
