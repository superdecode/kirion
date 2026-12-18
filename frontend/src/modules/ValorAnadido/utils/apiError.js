// El servidor responde con codigos o con frases en espanol. Aqui se traducen al idioma activo;
// lo que no se reconoce se muestra tal cual para no perder el dato.
const KEYS = {
  team_invalid: 'team_invalid', team_not_found: 'team_not_found', team_empty: 'team_empty',
  operator_not_found: 'operator_not_found', members_required: 'members_required', member_invalid: 'member_invalid',
  orders_required: 'orders_required', too_many_orders: 'too_many_orders',
  'Indica qué se va a etiquetar': 'label_choice',
  'La cantidad de etiquetas debe ser un número entero': 'label_qty',
  'El SKU es demasiado largo': 'sku_long',
  'Hay operadores que no existen o están inactivos': 'operators_missing',
  'Equipo no encontrado': 'team_not_found',
  'Un equipo necesita al menos un integrante válido': 'team_needs_member',
  'El motivo es obligatorio': 'reason_required',
  'El rango máximo es de tres meses': 'range_max',
  'Elige el motivo y escribe qué pasó': 'anomaly_required',
  'Equipo inválido': 'team_bad',
  'Escribe una nota de hasta 500 caracteres': 'note_bad',
  'Fecha inválida': 'date_bad',
  'Nombre de equipo requerido': 'team_name_required',
  'Nombre de operador requerido': 'operator_name_required',
  'Operador inválido': 'operator_bad',
  'Orden inválida': 'order_bad',
  'Orden requerida': 'order_required',
  'Parámetros inválidos': 'params_bad',
  'Rango de fechas inválido': 'range_bad',
  'No tienes permisos para asignar': 'no_assign_permission',
  'Operador no encontrado': 'operator_not_found_one',
  'Ya existe un equipo con ese nombre': 'team_exists',
  'Ya existe un operador con ese nombre': 'operator_exists',
  'Error en Valor Añadido': 'server_error',
}

/** Texto de un error de API de Valor Anadido en el idioma activo. */
export function apiErrorText(err, t) {
  const raw = err?.response?.data?.error
  if (!raw) return t('toast.error')
  const key = KEYS[raw]
  return key ? t(`va.err.${key}`) : raw
}
