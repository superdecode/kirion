import { addDaysKey, weekStart, weekEnd, shortDay } from '../../ValorAnadido/utils/productivity'

export { addDaysKey, weekStart, weekEnd, shortDay }

/** Primer dia de la semana de bono (0 domingo ... 6 sabado) que contiene la fecha. Igual que el servidor. */
export function weekStartOn(dateKey, startDow) {
  const [y, m, d] = dateKey.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return addDaysKey(dateKey, -((dow - startDow + 7) % 7))
}

export const SEMAFORO_COLOR = { verde: '#22c55e', amarillo: '#f59e0b', rojo: '#ef4444', sin_meta: '#a8a29e' }
export const ASISTENCIA = ['Asistió', 'Falta injustificada', 'Falta justificada', 'Descanso']

/** Meta y piso en PS: igual que el servidor y el Excel (se redondean a puntos enteros). */
export const metaPsOf = (s) => Math.round(s.meta_obc * s.peso_obc + s.meta_cajas * s.peso_caja)
export const pisoPsOf = (s) => Math.round(s.piso_obc * s.peso_obc + s.piso_cajas * s.peso_caja)

/** Totales por persona en el rango (surtidores: `picker`; validadores: `nombre`). */
export function aggregateByPerson(rows, nameKey) {
  const map = new Map()
  for (const r of rows) {
    const name = r[nameKey]
    const e = map.get(name) ?? { nombre: name, dias: 0, obc: 0, cajas: 0, errores: 0, ps: 0, horas: 0, verdes: 0, diasConMeta: 0 }
    e.dias += 1
    e.obc += Number(r.obc) || 0
    e.cajas += Number(r.cajas) || 0
    e.errores += Number(r.errores) || 0
    e.ps += Number(r.ps) || 0
    e.horas += Number(r.horas_activas) || 0
    if (r.semaforo === 'verde') e.verdes += 1
    if (r.semaforo && r.semaforo !== 'sin_meta') e.diasConMeta += 1
    map.set(name, e)
  }
  return [...map.values()].map((e) => ({
    ...e,
    ps: Math.round(e.ps * 100) / 100,
    psPromedio: e.dias > 0 ? Math.round((e.ps / e.dias) * 100) / 100 : 0,
    cajasPromedio: e.dias > 0 ? Math.round(e.cajas / e.dias) : 0,
    cajasHora: e.horas > 0 ? Math.round((e.cajas / e.horas) * 10) / 10 : 0,
  }))
}

/** Serie diaria de ordenes y cajas de uno o varios reportes: [{ fecha, a_obc, a_cajas, ... }]. */
export function dailySeries(reports) {
  const days = new Map()
  for (const [key, rows] of Object.entries(reports)) {
    for (const r of rows) {
      const d = days.get(r.fecha) ?? { fecha: r.fecha }
      d[`${key}_obc`] = (d[`${key}_obc`] || 0) + (Number(r.obc) || 0)
      d[`${key}_cajas`] = (d[`${key}_cajas`] || 0) + (Number(r.cajas) || 0)
      days.set(r.fecha, d)
    }
  }
  return [...days.values()].sort((a, b) => (a.fecha < b.fecha ? -1 : 1))
}

export function semaforoCounts(rows) {
  const out = { verde: 0, amarillo: 0, rojo: 0 }
  for (const r of rows) if (out[r.semaforo] !== undefined) out[r.semaforo] += 1
  return out
}

const dmy = (key) => (key ? `${key.slice(8)}/${key.slice(5, 7)}/${key.slice(0, 4)}` : '')

/** Filas del Excel de surtidores, con el formato del reporte "Productividad diaria - Surtido". */
export function pickerExportRows(report, t) {
  const head = [t('sprod.col.fecha'), t('sprod.col.colaborador'), 'OBC', t('sprod.col.cajas'), t('sprod.col.ps'), t('sprod.col.meta'), t('sprod.col.cumple'), t('sprod.col.semaforo'), t('sprod.col.ranking'), t('sprod.col.cajasHora'), t('sprod.col.errores'), t('sprod.col.asistencia')]
  const body = report.rows.map((r) => [dmy(r.fecha), r.picker, r.obc, r.cajas, r.ps, r.meta_ps, r.cumple === null ? '' : t(r.cumple ? 'sprod.si' : 'sprod.no'), t(`sprod.sem.${r.semaforo}`), r.ranking, r.cajas_hora, r.errores, r.asistencia])
  return [head, ...body, [], [t('sprod.total'), '', report.totals.obc, report.totals.cajas, report.totals.ps]]
}

/** Filas del Excel de validadores, con el formato del reporte "Indicador de productividad diaria - Validacion". */
export function validatorExportRows(report, metaCajas, t) {
  const head = [t('sprod.col.fecha'), t('sprod.col.colaborador'), t('sprod.col.obcVal'), t('sprod.col.cajasVal'), t('sprod.col.rechazos'), t('sprod.col.horasActivas'), t('sprod.col.cumple'), t('sprod.col.productividad'), t('sprod.col.ranking')]
  const body = report.rows.map((r) => [dmy(r.fecha), r.nombre, r.obc, r.cajas, r.errores, r.horas_activas, r.cumple === null ? '' : t(r.cumple ? 'sprod.si' : 'sprod.no'), r.productividad, r.ranking])
  return [[t('sprod.metaDiaria'), metaCajas], head, ...body, [], [t('sprod.total'), '', report.totals.obc, report.totals.cajas, report.totals.errores]]
}

export function bonoExportRows(bono, t) {
  const head = [t('sprod.col.surtidor'), t('sprod.bono.bono'), t('sprod.col.estatus'), t('sprod.bono.psPromedio'), t('sprod.bono.productividad'), t('sprod.bono.compromiso'), t('sprod.bono.dias'), t('sprod.bono.faltas')]
  const body = bono.people.map((p) => [p.picker, p.bono, t(`sprod.estatus.${p.estatus}`), p.ps_promedio, p.productividad, p.compromiso, p.dias_trabajados, p.faltas])
  return [[`${dmy(bono.from)} - ${dmy(bono.to)}`], head, ...body, [], [t('sprod.total'), bono.total]]
}

/** Totales de las filas visibles (para exportar la tabla tal como se ve, con buscador aplicado). */
export function sumRows(rows) {
  return rows.reduce((t, r) => ({
    obc: t.obc + (Number(r.obc) || 0), cajas: t.cajas + (Number(r.cajas) || 0),
    errores: t.errores + (Number(r.errores) || 0), ps: Math.round((t.ps + (Number(r.ps) || 0)) * 100) / 100,
  }), { obc: 0, cajas: 0, errores: 0, ps: 0 })
}

/** Descarga una sola tabla como Excel. `aoa` es una matriz de filas. */
export async function downloadTable(aoa, sheetName, fileName) {
  const XLSX = await import('xlsx')
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(aoa), String(sheetName).slice(0, 31))
  XLSX.writeFile(book, fileName)
}

/** Filas del Excel de metas del dia (meta del equipo contra lo surtido). */
export function diasExportRows(dias, t) {
  const head = [t('sprod.col.fecha'), t('sprod.dias.metaObc'), t('sprod.dias.metaCajas'), t('sprod.dias.realObc'), t('sprod.dias.realCajas'), t('sprod.dias.avance'), t('sprod.dias.presentes'), t('sprod.dias.indice'), t('sprod.dias.tipo'), t('sprod.dias.completa'), t('sprod.col.obs')]
  const body = dias.map((d) => [dmy(d.fecha), d.meta_obc ?? '', d.meta_cajas ?? '', d.real_obc, d.real_cajas, d.avance_cajas === null ? '' : Math.round(d.avance_cajas * 100) / 100, d.presentes, d.indice_carga ?? '', t(`sprod.dias.tipo.${d.tipo}`), d.completa === null ? '' : t(d.completa ? 'sprod.si' : 'sprod.no'), d.nota ?? ''])
  return [head, ...body]
}
