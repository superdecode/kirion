import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Ban, Edit3, Users } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { createTeam, updateTeam, deactivateTeam } from '../services/valorAnadidoService'
import CatalogCard, { useCatalogSearch, upper } from './CatalogCard'
import AssigneePicker from './AssigneePicker'
import { apiErrorText } from '../utils/apiError'

const EMPTY = { id: null, nombre: '', operatorIds: [] }

/** Equipos armados con los operadores. No se borran, se desactivan: tienen historial. */
export default function TeamsPanel({ teams, operators, canCreate, canUpdate }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [draft, setDraft] = useState(null) // null = formulario cerrado
  const { search, setSearch, filtered } = useCatalogSearch(teams)
  const refresh = () => qc.invalidateQueries({ queryKey: ['va-teams'] })
  const fail = (err) => toast.error(apiErrorText(err, t))

  const save = useMutation({
    mutationFn: ({ id, nombre, operatorIds }) => {
      const body = { nombre: nombre.trim(), operator_ids: operatorIds }
      return id ? updateTeam(id, body) : createTeam(body)
    },
    onSuccess: () => { setDraft(null); refresh() },
    onError: fail,
  })
  const off = useMutation({ mutationFn: deactivateTeam, onSuccess: refresh, onError: fail })
  const ready = draft && draft.nombre.trim() && draft.operatorIds.length > 0

  return (
    <CatalogCard search={search} onSearch={setSearch} searchPlaceholder={t('va.teams.search')} canCreate={canCreate || (canUpdate && !!draft?.id)}
      open={!!draft} onToggle={() => setDraft((d) => (d ? null : EMPTY))} visible={filtered.length} total={teams.length}
      createForm={draft && (
        <div className="space-y-3">
          <input className="input-field w-full max-w-sm" placeholder={t('va.teams.name')} aria-label={t('va.teams.name')} maxLength={80} autoFocus
            value={draft.nombre} onChange={(e) => setDraft({ ...draft, nombre: upper(e.target.value) })} />
          <p className="text-xs font-semibold text-warm-600">{t('va.teams.members')}</p>
          <AssigneePicker operators={operators} teams={[]} value={{ operatorIds: draft.operatorIds, teamId: null }}
            onChange={(v) => setDraft({ ...draft, operatorIds: v.operatorIds })} />
          <div className="flex gap-2">
            <button type="button" className="btn-primary" disabled={!ready || save.isPending} onClick={() => save.mutate(draft)}>{t('va.teams.save')}</button>
            <button type="button" className="btn-secondary" onClick={() => setDraft(null)}>{t('common.cancel')}</button>
          </div>
        </div>
      )}>
      {filtered.length === 0 && <li className="py-10 text-center text-sm text-warm-400">{t('va.teams.empty')}</li>}
      {filtered.map((team) => (
        <li key={team.id} className="flex min-h-[3.5rem] items-center justify-between gap-3 px-4 py-2">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-100 text-accent-700"><Users size={14} /></span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold text-warm-800">{team.nombre}</span>
              <span className="block truncate text-[11px] text-warm-400">{team.members.map((m) => m.nombre).join(', ')}</span>
            </span>
          </div>
          {canUpdate && (
            <div className="flex shrink-0 items-center gap-1">
              <button type="button" className="rounded-lg p-2 text-warm-400 hover:bg-warm-100 hover:text-primary-600" aria-label={`${t('va.teams.edit')} ${team.nombre}`}
                onClick={() => setDraft({ id: team.id, nombre: team.nombre, operatorIds: team.members.map((m) => m.id) })}><Edit3 size={14} /></button>
              <button type="button" className="rounded-lg p-2 text-warm-300 hover:bg-danger-50 hover:text-danger-500" aria-label={`${t('va.teams.deactivate')} ${team.nombre}`}
                onClick={() => off.mutate(team.id)}><Ban size={14} /></button>
            </div>
          )}
        </li>
      ))}
    </CatalogCard>
  )
}
