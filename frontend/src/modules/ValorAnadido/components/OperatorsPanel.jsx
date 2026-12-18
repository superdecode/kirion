import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Edit3, Plus, Save, Trash2 } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'
import { useToastStore } from '../../../core/stores/toastStore'
import { createOperator, updateOperator, deactivateOperator } from '../services/valorAnadidoService'
import CatalogCard, { useCatalogSearch, upper } from './CatalogCard'
import { apiErrorText } from '../utils/apiError'

/** Operadores de etiquetado: catalogo propio, no se mezcla con los surtidores. */
export default function OperatorsPanel({ operators, teams, canCreate, canUpdate, canDelete }) {
  const { t } = useI18nStore()
  const toast = useToastStore.getState()
  const qc = useQueryClient()
  const [nombre, setNombre] = useState('')
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(null) // { id, nombre }
  const { search, setSearch, filtered } = useCatalogSearch(operators)

  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['va-operators'] }),
    qc.invalidateQueries({ queryKey: ['va-teams'] }),
  ])
  const fail = (err) => toast.error(apiErrorText(err, t))
  const add = useMutation({ mutationFn: createOperator, onSuccess: () => { setNombre(''); refresh() }, onError: fail })
  const rename = useMutation({ mutationFn: (v) => updateOperator(v.id, { nombre: v.nombre }), onSuccess: () => { setEditing(null); refresh() }, onError: fail })
  const remove = useMutation({ mutationFn: deactivateOperator, onSuccess: refresh, onError: fail })

  const submitNew = () => { if (nombre.trim() && !add.isPending) add.mutate({ nombre: nombre.trim() }) }
  const submitEdit = () => { if (editing.nombre.trim() && !rename.isPending) rename.mutate({ id: editing.id, nombre: editing.nombre.trim() }) }
  const teamsOf = (id) => teams.filter((team) => team.members.some((m) => m.id === id)).map((team) => team.nombre)

  return (
    <CatalogCard search={search} onSearch={setSearch} searchPlaceholder={t('va.operators.search')} canCreate={canCreate}
      open={open} onToggle={() => setOpen((v) => !v)} visible={filtered.length} total={operators.length}
      createForm={(
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className="input-field min-w-0 flex-1" placeholder={t('va.operators.name')} aria-label={t('va.operators.name')} maxLength={80} autoFocus
            value={nombre} onChange={(e) => setNombre(upper(e.target.value))} onKeyDown={(e) => e.key === 'Enter' && submitNew()} />
          <button type="button" className="btn-primary inline-flex items-center justify-center gap-1.5 whitespace-nowrap" disabled={!nombre.trim() || add.isPending} onClick={submitNew}>
            <Plus size={14} /> {t('va.operators.add')}
          </button>
        </div>
      )}>
      {filtered.length === 0 && <li className="py-10 text-center text-sm text-warm-400">{t('common.noData')}</li>}
      {filtered.map((op) => {
        const memberOf = teamsOf(op.id)
        const isEditing = editing?.id === op.id
        return (
          <li key={op.id} className="flex min-h-[3.5rem] items-center justify-between gap-3 px-4 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-100 text-xs font-bold text-primary-700">{op.nombre[0]}</span>
              {isEditing ? (
                <input className="input-field min-w-0 max-w-sm flex-1 text-sm" autoFocus aria-label={t('va.operators.name')} value={editing.nombre}
                  onChange={(e) => setEditing({ id: op.id, nombre: upper(e.target.value) })}
                  onKeyDown={(e) => { if (e.key === 'Enter') submitEdit(); if (e.key === 'Escape') setEditing(null) }} />
              ) : (
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-warm-800">{op.nombre}</span>
                  {memberOf.length > 0 && <span className="block truncate text-[11px] text-warm-400">{t('va.operators.inTeams')}: {memberOf.join(', ')}</span>}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {canUpdate && (isEditing ? (
                <button type="button" className="rounded-lg p-2 text-primary-600 hover:bg-primary-50" aria-label={t('va.operators.save')} disabled={!editing.nombre.trim() || rename.isPending} onClick={submitEdit}><Save size={14} /></button>
              ) : (
                <button type="button" className="rounded-lg p-2 text-warm-400 hover:bg-warm-100 hover:text-primary-600" aria-label={`${t('va.operators.edit')} ${op.nombre}`} onClick={() => setEditing({ id: op.id, nombre: op.nombre })}><Edit3 size={14} /></button>
              ))}
              {canDelete && <button type="button" className="rounded-lg p-2 text-warm-300 hover:bg-danger-50 hover:text-danger-500" aria-label={`${t('va.operators.remove')} ${op.nombre}`} onClick={() => remove.mutate(op.id)}><Trash2 size={14} /></button>}
            </div>
          </li>
        )
      })}
    </CatalogCard>
  )
}
