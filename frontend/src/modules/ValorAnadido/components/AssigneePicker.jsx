import { useMemo } from 'react'
import { Users, User } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'

/**
 * Elige a quien se asigna. Lo principal son los operadores (varios = la orden se reparte entre
 * ellos); un equipo guardado es un atajo opcional. `value` = { operatorIds: number[], teamId: string|null }.
 */
export default function AssigneePicker({ operators, teams, value, onChange }) {
  const { t } = useI18nStore()
  const selected = useMemo(() => new Set(value.operatorIds), [value.operatorIds])

  const toggle = (id) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id); else next.add(id)
    onChange({ operatorIds: [...next], teamId: null })
  }

  return (
    <div className="space-y-2">
      {operators.length === 0 ? (
        <p className="text-xs text-warm-500">{t('va.assign.noOperators')}</p>
      ) : (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('va.assign.pickOperators')}>
          {operators.map((op) => {
            const on = selected.has(op.id)
            return (
              <button
                key={op.id} type="button" aria-pressed={on} onClick={() => toggle(op.id)}
                className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  on ? 'border-primary-500 bg-primary-600 text-white' : 'border-warm-200 bg-white text-warm-700 hover:border-primary-300'
                }`}
              >
                <User size={12} /> {op.nombre}
              </button>
            )
          })}
        </div>
      )}
      {value.operatorIds.length > 1 && (
        <p className="flex items-center gap-1 text-[11px] font-semibold text-primary-700">
          <Users size={12} /> {t('va.assign.shared').replace('{n}', value.operatorIds.length)}
        </p>
      )}
      {teams.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-[11px] text-warm-500" htmlFor="va-team-select">{t('va.assign.pickTeam')}</label>
          <select
            id="va-team-select" className="h-8 rounded-lg border border-warm-200 bg-warm-50 pl-2 pr-7 text-xs text-warm-700" value={value.teamId ?? ''}
            onChange={(e) => onChange({ operatorIds: [], teamId: e.target.value || null })}
          >
            <option value="">—</option>
            {teams.map((team) => (
              <option key={team.id} value={team.id}>{team.nombre} ({team.members.map((m) => m.nombre).join(', ')})</option>
            ))}
          </select>
        </div>
      )}
    </div>
  )
}

export const emptyAssignee = { operatorIds: [], teamId: null }
export const assigneeIsEmpty = (a) => !a.teamId && a.operatorIds.length === 0
export const toApiAssignee = (a) => (a.teamId ? { team_id: a.teamId } : { operator_ids: a.operatorIds })
