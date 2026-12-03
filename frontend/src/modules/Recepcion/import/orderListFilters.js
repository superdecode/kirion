export function buildOrderListParams({
  q, estados, clientes, fechaDesde, fechaHasta, page, pageSize, importedOnly,
}) {
  return {
    q: q || undefined,
    estado: estados.length === 1 ? estados[0] : undefined,
    clientes: clientes.length ? clientes.join(',') : undefined,
    fecha_desde: fechaDesde || undefined,
    fecha_hasta: fechaHasta || undefined,
    page,
    limit: pageSize,
    ...(importedOnly && { imported: 1 }),
  }
}

export function rangeForImported(importedOnly, current, previous) {
  if (importedOnly) {
    return { range: { fechaDesde: '', fechaHasta: '' }, previous: previous ?? current }
  }
  return { range: previous ?? current, previous: null }
}
