import { useState } from 'react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import OperatorsPanel from './OperatorsPanel'
import TeamsPanel from './TeamsPanel'

/** Gestion de operadores: primero las personas; los equipos se arman a partir de ellas. */
export default function OperatorsView({ operators, teams, can }) {
  const { t } = useI18nStore()
  const [tab, setTab] = useState('operators')
  const tabs = [['operators', t('va.view.operators'), operators.length], ['teams', t('va.equipos'), teams.length]]
  return (
    <div className="space-y-3">
      <div className="flex border-b border-warm-100" role="tablist">
        {tabs.map(([key, label, count]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`-mb-px flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-semibold ${
              tab === key ? 'border-primary-500 text-primary-700' : 'border-transparent text-warm-500 hover:text-warm-700'
            }`}>
            {label}
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${tab === key ? 'bg-primary-100 text-primary-700' : 'bg-warm-100 text-warm-500'}`}>{count}</span>
          </button>
        ))}
      </div>
      <p className="text-xs text-warm-500">{t(tab === 'operators' ? 'va.operators.hint' : 'va.teams.hint')}</p>
      {tab === 'operators'
        ? <OperatorsPanel operators={operators} teams={teams} canCreate={can.operatorsCreate} canUpdate={can.operatorsUpdate} canDelete={can.operatorsDelete} />
        : <TeamsPanel teams={teams} operators={operators} canCreate={can.teamsCreate} canUpdate={can.teamsEdit} />}
    </div>
  )
}
