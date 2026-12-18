import { orderNeedsRelabel } from '../../Shared/Wms/relabelUtils'
import { orderNeedsProductLabel, productSkuCandidates } from '../../Shared/Wms/productLabelUtils'

/** Deteccion automatica, con las mismas reglas que usa Despacho: cambio de guia y cambio de etiqueta de producto. */
export const autoNeedsLabeling = (record) => orderNeedsRelabel(record) || orderNeedsProductLabel(record)

export function boxCountOf(record) {
  const n = Number(record?.outboundBoxCount ?? record?.packageCount ?? record?.totalBoxQty)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * Que se etiqueta en una orden: cajas exteriores, SKU interno, ambos o nada.
 * Lo capturado a mano manda; lo que no se ha capturado sale de la hoja.
 * La hoja no trae la cantidad de etiquetas de SKU: solo se muestra si alguien la capturo.
 */
export function labelPlan(record, va) {
  const boxes = va?.etiqueta_cajas ?? orderNeedsRelabel(record)
  const sku = va?.etiqueta_sku ?? orderNeedsProductLabel(record)
  return {
    manual: typeof va?.etiqueta_cajas === 'boolean',
    cajas: { on: boxes, cantidad: boxes ? (va?.cajas_etiquetas ?? va?.cajas ?? boxCountOf(record)) : null },
    sku: {
      on: sku,
      codigo: sku ? (va?.sku_codigo ?? productSkuCandidates(record).join(', ')) : '',
      cantidad: sku ? (va?.sku_etiquetas ?? null) : null,
    },
  }
}
