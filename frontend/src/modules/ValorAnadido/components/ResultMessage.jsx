import { fmtDateTime } from '../../../core/utils/dateFormat'

/** Texto de un resultado por orden (asignar, completar, reabrir). */
export function resultText(t, result) {
  const base = t(`va.code.${result.code}`)
  if (result.code !== 'already_completed') return base
  const who = result.operador || result.registrado_por
  const parts = [base]
  if (who) parts.push(t('va.code.by').replace('{who}', who))
  if (result.completed_at) parts.push(t('va.code.at').replace('{when}', fmtDateTime(result.completed_at)))
  return parts.join(' ')
}

export default function ResultMessage({ t, result }) {
  return <span>{resultText(t, result)}</span>
}
