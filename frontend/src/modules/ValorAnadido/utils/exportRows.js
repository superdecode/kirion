import { fmtDateTime } from '../../../core/utils/dateFormat'
import { partialText } from './etiquetado'

/** Encabezados del Excel de ordenes, en el idioma activo. */
export const exportHeaders = (t) => [
  t('va.col.order'), t('va.col.destino'), t('va.xl.requiere'), t('va.xl.surtido'), t('va.xl.etiquetado'), t('va.xl.operator'),
  t('va.xl.assignedAt'), t('va.xl.completedAt'), t('va.xl.assignedBy'), t('va.xl.completedBy'), t('va.xl.despacho'),
  t('va.col.boxes'), t('va.xl.boxLabels'), 'SKU', t('va.xl.skuLabels'),
]

/** Filas para Excel. `serverRows` (del endpoint de exportacion) aporta el usuario que registro. */
export function buildExportRows(rows, serverRows, t) {
  const byObc = Object.fromEntries((serverRows ?? []).map((r) => [r.outbound_order_no, r]))
  return rows.map((r) => {
    const s = byObc[r.obc] ?? {}
    return [
      r.obc, r.record.receiverName || '', t(r.requiere ? 'va.xl.yes' : 'va.xl.no'), t(`surtido.ordenes.status.${r.surtidoStatus}`),
      [
        (!r.anomaly || r.vaState === 'completed') && t(`va.state.${r.vaState}`),
        partialText(t, r.descuento),
        r.anomaly && `${t('va.state.anomaly')}: ${r.anomaly.nota}`,
      ].filter(Boolean).join(' · '),
      r.members.length ? `${r.operatorLabel}${r.teamNombre ? ` (${r.teamNombre})` : ''}` : (r.hasRecord ? '' : t('va.noRecord')),
      r.assignedAt ? fmtDateTime(r.assignedAt) : '', r.completedAt ? fmtDateTime(r.completedAt) : '',
      s.assigned_by_nombre || '', s.completed_by_nombre || '', r.dispatch ? t(`va.despacho.${r.dispatch}`) : t('va.despacho.none'),
      r.cajas ?? '', r.requiere ? (r.plan.cajas.cantidad ?? '') : '', r.requiere ? r.plan.sku.codigo : '', r.requiere ? (r.plan.sku.cantidad ?? '') : '',
    ]
  })
}
