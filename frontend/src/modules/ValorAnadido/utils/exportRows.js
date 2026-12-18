import { fmtDateTime } from '../../../core/utils/dateFormat'

export const EXPORT_HEADERS = [
  'Orden', 'Destino', 'Requiere etiquetado', 'Estado surtido', 'Estado etiquetado', 'Operador / equipo',
  'Fecha asignación', 'Fecha término', 'Asignó (usuario)', 'Registró término (usuario)', 'Estado despacho', 'Cajas', 'Etiquetas cajas', 'SKU', 'Etiquetas SKU',
]

const yesNo = (v) => (v ? 'Sí' : 'No')

/** Filas para Excel. `serverRows` (del endpoint de exportacion) aporta el usuario que registro. */
export function buildExportRows(rows, serverRows, t) {
  const byObc = Object.fromEntries((serverRows ?? []).map((r) => [r.outbound_order_no, r]))
  return rows.map((r) => {
    const s = byObc[r.obc] ?? {}
    return [
      r.obc, r.record.receiverName || '', yesNo(r.requiere), t(`surtido.ordenes.status.${r.surtidoStatus}`),
      r.anomaly ? `${t('va.state.anomaly')}: ${r.anomaly.nota}` : t(`va.state.${r.vaState}`),
      r.members.length ? `${r.operatorLabel}${r.teamNombre ? ` (${r.teamNombre})` : ''}` : (r.hasRecord ? '' : t('va.noRecord')),
      r.assignedAt ? fmtDateTime(r.assignedAt) : '', r.completedAt ? fmtDateTime(r.completedAt) : '',
      s.assigned_by_nombre || '', s.completed_by_nombre || '', r.dispatch ? t(`va.despacho.${r.dispatch}`) : t('va.despacho.none'),
      r.cajas ?? '', r.requiere ? (r.plan.cajas.cantidad ?? '') : '', r.requiere ? r.plan.sku.codigo : '', r.requiere ? (r.plan.sku.cantidad ?? '') : '',
    ]
  })
}
