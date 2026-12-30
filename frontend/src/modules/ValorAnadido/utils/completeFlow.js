import { resolveCodes, orderPayload } from './etiquetado'

/**
 * Procesa una lectura o una lista pegada del modo "Completar ordenes".
 * Devuelve una entrada por codigo (correcta o con su motivo), nunca se detiene en la primera
 * falla, y las ordenes sin operador para poder asignarlas ahi mismo.
 *
 * @param {object} p
 * @param {string[]} p.codes  codigos leidos o pegados
 * @param {object} p.index    indice de la hoja de salidas (buildOrderIndex)
 * @param {object} p.vaMap    registros de Valor Anadido por orden
 * @param {object|null} p.assignment  { operator_ids } o { team_id } para asignar y completar
 * @param {(orders, assignment) => Promise<{data:{results:object[]}}>} p.complete  llamada al servidor
 * @param {(result: object) => string} p.describe  texto de un resultado del servidor
 * @param {(key: string) => string} p.t
 */
export async function processCompletion({ codes, index, vaMap, assignment, complete, describe, t }) {
  const items = resolveCodes(codes, index)
  const entries = items.filter((i) => !i.record).map((i) => ({ obc: i.input, ok: false, code: 'not_found_sheet', text: t('va.code.not_found_sheet') }))
  const orders = items.filter((i) => i.record).map((i) => orderPayload(i.record, vaMap[i.record.outboundOrderNo]))
  const sent = await submitCompletion({ orders, assignment, complete, describe, t })
  return { ...sent, entries: [...entries, ...sent.entries] }
}

/** Orden con la respuesta del usuario sumada a lo que ya habia contestado. */
export const withDecision = (order, decision) => ({ ...order, decision: { ...order.decision, ...decision } })

/** Etiquetas de SKU que corresponden a las cajas faltantes, en proporcion. Solo es una sugerencia editable. */
export function suggestedSkuDiscount({ cajas, sku_etiquetas: sku }, missing) {
  if (!cajas || !sku) return 0
  return Math.min(sku, Math.round((sku * missing) / cajas))
}

/** Envia ordenes ya resueltas. `needDecision` trae lo que hay que preguntar antes de completar. */
export async function submitCompletion({ orders, assignment, complete, describe, t }) {
  const entries = []
  const needAssign = []
  const needDecision = []
  if (orders.length > 0) {
    try {
      const res = await complete(orders, assignment)
      for (const r of res.data.results) {
        if (r.code === 'no_assignee') needAssign.push(orders.find((o) => o.obc === r.obc))
        if (r.code === 'needs_decision') needDecision.push({ order: orders.find((o) => o.obc === r.obc), assignment, question: r })
        const warning = r.ok && r.warning ? t(`va.warn.${r.warning}`) : null
        entries.push({ obc: r.obc, ok: r.ok, code: r.code, text: warning ? `${describe(r)}. ${warning}` : describe(r), operador: r.operador, warning: Boolean(warning) })
      }
    } catch {
      for (const o of orders) entries.push({ obc: o.obc, ok: false, code: 'error', text: t('va.code.error') })
    }
  }
  return { entries, needAssign: needAssign.filter(Boolean), needDecision: needDecision.filter((d) => d.order) }
}

export const countOutcomes = (log) => {
  const ok = log.filter((e) => e.ok).length
  return { ok, bad: log.length - ok }
}
