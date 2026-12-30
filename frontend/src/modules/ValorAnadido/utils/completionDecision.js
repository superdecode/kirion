import { suggestedSkuDiscount } from './completeFlow'

const isCount = (text) => /^\d+$/.test(text)

/** Respuesta inicial: con cajas faltantes se propone parcial; una cancelada no se responde sola. */
export const initialAnswer = (question) => ({
  procesada: null,
  tipo: 'parcial',
  boxes: String(question.cajas_faltantes?.length || ''),
  sku: null, // null = sugerencia proporcional; al escribir manda lo capturado
})

/** Lo que se muestra en los campos y la decision que se envia (null si falta algo o no es valido). */
export function readAnswer(question, answer) {
  if (question.cancelled) return { decision: answer.procesada === null ? null : { procesada: answer.procesada } }
  const hasSku = question.sku_etiquetas !== null && question.sku_etiquetas !== undefined
  const maxBoxes = question.cajas ?? Infinity
  const boxes = answer.boxes
  const sku = answer.sku ?? String(suggestedSkuDiscount(question, Number(boxes) || 0))
  const boxesOk = isCount(boxes) && Number(boxes) <= maxBoxes
  const skuOk = !hasSku || (isCount(sku) && Number(sku) <= question.sku_etiquetas)
  const skuCount = hasSku ? Number(sku) : 0
  const partialOk = boxesOk && skuOk && Number(boxes) + skuCount > 0
  const partial = partialOk ? { tipo: 'parcial', cajas_descontadas: Number(boxes), sku_descontadas: skuCount } : null
  return { boxes, sku, hasSku, boxesOk, skuOk, decision: answer.tipo === 'total' ? { tipo: 'total' } : partial }
}
