/**
 * Filas del Excel de la depuradora del lote: una por orden, separando las que se guardan de las ya validadas
 * (con la decision tomada para cada una). `t` traduce los encabezados y estados al idioma activo.
 */
export function depuradoraHeaders(t) {
  return [
    t('surtido.lote.depura.xl.orden'), t('surtido.lote.depura.xl.situacion'), t('surtido.lote.depura.xl.accion'),
    t('surtido.lote.depura.xl.validadaPor'), t('surtido.lote.depura.xl.cajasSistema'), t('surtido.lote.depura.xl.cajasLote'),
  ]
}

export function buildDepuradoraRows({ toSave, conflicts, decisions }, t) {
  const nuevas = toSave.map((o) => [o.obc, t('surtido.lote.depura.porGuardar'), t('surtido.lote.depura.xl.guardar'), '', '', o.boxes])
  const yaValidadas = conflicts.map((o) => [
    o.outbound_order_no,
    t('surtido.lote.depura.yaValidadas'),
    t(`surtido.lote.depura.${decisions[o.outbound_order_no] === 'eliminar' ? 'eliminar' : 'dejar'}`),
    o.operator || '',
    `${o.total_scanned ?? ''}/${o.total_expected ?? ''}`,
    o.draftBoxes ?? 0,
  ])
  return [...nuevas, ...yaValidadas]
}
