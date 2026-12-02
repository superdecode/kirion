import { MAX_IMPORT_ROWS } from '../../../shared/import/importCore.js'
import { normalizeExpectedBoxes, normalizeOptionalText, parsePositiveInt } from './pickBoxes.js'

/**
 * Bloque `orders` de la peticion: el snapshot de cajas esperadas que el navegador
 * leyo de la hoja de salidas (mismo formato que POST /scan-session). Se valida su
 * forma y topes antes de planear; el servidor nunca lo lee de ninguna otra parte.
 */

export const SURTIDO_ORDER_LIMITS = {
  outbound_order_no: 255,
  text: 500,
  boxesPerOrder: 5000,
  codesPerBox: 20,
  codeLength: 100,
  maxOrders: MAX_IMPORT_ROWS,
  requestBytes: 4 * 1024 * 1024,
}

const TEXT_FIELDS = ['third_order_no', 'receiver_name', 'logistics_track_no', 'logistics_channel', 'outbound_delivery_at']
const MAX_TOTAL = 1_000_000

const isPlain = (value) => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
const okText = (value, max) => typeof value === 'string' && !value.includes('\u0000') && value.length <= max
const optionalText = (value, max) => value === undefined || value === null || okText(value, max)
const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max

function boxOk(box) {
  if (!isPlain(box)) return false
  const { codes } = box
  if (!Array.isArray(codes) || codes.length > SURTIDO_ORDER_LIMITS.codesPerBox) return false
  if (!codes.every((code) => okText(code, SURTIDO_ORDER_LIMITS.codeLength))) return false
  if (!optionalText(box.canonical, SURTIDO_ORDER_LIMITS.codeLength)) return false
  const quantity = box.quantity ?? box.qty ?? box.expectedQty
  return quantity === undefined || quantity === null || isInt(quantity, 1, MAX_TOTAL)
}

function orderOk(order) {
  if (!isPlain(order)) return false
  if (!okText(order.outbound_order_no, SURTIDO_ORDER_LIMITS.outbound_order_no) || !order.outbound_order_no.trim()) return false
  if (!TEXT_FIELDS.every((key) => optionalText(order[key], SURTIDO_ORDER_LIMITS.text))) return false
  if (order.total_expected !== undefined && order.total_expected !== null && !isInt(order.total_expected, 0, MAX_TOTAL)) return false
  const boxes = order.expected_boxes
  return Array.isArray(boxes) && boxes.length <= SURTIDO_ORDER_LIMITS.boxesPerOrder && boxes.every(boxOk)
    && boxes.reduce((sum, box) => sum + (box.quantity ?? box.qty ?? box.expectedQty ?? 1), 0) <= MAX_TOTAL
}

/**
 * @param {unknown} orders
 * @returns {'INVALID_ORDERS' | null}
 */
export function ordersError(orders) {
  if (!Array.isArray(orders) || orders.length > SURTIDO_ORDER_LIMITS.maxOrders) return 'INVALID_ORDERS'
  if (!orders.every(orderOk)) return 'INVALID_ORDERS'
  const numbers = new Set(orders.map((order) => order.outbound_order_no.trim()))
  return numbers.size === orders.length ? null : 'INVALID_ORDERS'
}

function toEntry(order) {
  const expectedBoxes = normalizeExpectedBoxes(order.expected_boxes)
  const sum = expectedBoxes.reduce((total, box) => total + box.quantity, 0)
  return {
    orderNo: order.outbound_order_no.trim(),
    thirdOrderNo: normalizeOptionalText(order.third_order_no),
    receiverName: normalizeOptionalText(order.receiver_name),
    logisticsTrackNo: normalizeOptionalText(order.logistics_track_no),
    logisticsChannel: normalizeOptionalText(order.logistics_channel),
    outboundDeliveryAt: normalizeOptionalText(order.outbound_delivery_at),
    // Igual que la captura: total_expected llega de la hoja; sin el, la suma de cantidades.
    totalExpected: parsePositiveInt(order.total_expected, sum),
    expectedBoxes,
  }
}

/**
 * @param {object[]} orders bloque ya validado con ordersError
 * @returns {Map<string, object>} por numero de orden
 */
export function normalizeOrdersBlock(orders) {
  return new Map(orders.map((order) => [order.outbound_order_no.trim(), toEntry(order)]))
}
