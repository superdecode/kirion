export function orderImportFilters({ imported, q }, firstParam) {
  const clauses = []
  const params = []
  if (imported === '1') clauses.push('o.import_batch_id IS NOT NULL')
  if (q) {
    const p = `$${firstParam}`
    params.push(`%${q}%`)
    clauses.push(`(o.folio ILIKE ${p} OR o.cliente ILIKE ${p} OR o.inbound_order_no ILIKE ${p}
      OR o.tracking_no ILIKE ${p} OR o.reference_no ILIKE ${p} OR o.import_reference ILIKE ${p}
      OR EXISTS (SELECT 1 FROM inbound_lines il WHERE il.order_id=o.id AND il.tenant_id=o.tenant_id
        AND (il.custom_box_barcode ILIKE ${p} OR il.box_type ILIKE ${p} OR il.sku ILIKE ${p})))`)
  }
  return { clauses, params }
}
