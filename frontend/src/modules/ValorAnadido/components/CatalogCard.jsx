import { useState } from 'react'
import { ChevronDown, ChevronUp, Plus, Search, X } from 'lucide-react'
import { useI18nStore } from '../../../core/stores/i18nStore'

/** Marco de catalogo (buscar, "Crear Nuevo", lista y conteo), como la gestion de surtidores. */
export default function CatalogCard({ search, onSearch, searchPlaceholder, canCreate, createForm, open, onToggle, visible, total, children }) {
  const { t } = useI18nStore()
  return (
    <div className="card overflow-hidden">
      <div className="space-y-2 border-b border-warm-100 bg-warm-50/60 p-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-warm-200 bg-white px-3 focus-within:border-primary-400">
            <Search size={15} className="shrink-0 text-warm-400" />
            <input className="min-w-0 flex-1 bg-transparent text-sm text-warm-800 outline-none" placeholder={searchPlaceholder} aria-label={searchPlaceholder}
              value={search} onChange={(e) => onSearch(e.target.value)} />
            {search && <button type="button" className="rounded-lg p-1 text-warm-300 hover:text-warm-600" aria-label={t('common.clear')} onClick={() => onSearch('')}><X size={14} /></button>}
          </div>
          {canCreate && (
            <button type="button" aria-expanded={open} onClick={onToggle}
              className="inline-flex h-10 items-center gap-1 self-start rounded-xl px-3 text-sm font-semibold text-primary-600 hover:bg-primary-50 sm:self-auto">
              <Plus size={15} /> {t('va.catalog.new')} {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
          )}
        </div>
        {canCreate && open && <div className="rounded-xl border border-primary-100 bg-white p-3">{createForm}</div>}
      </div>
      <ul className="divide-y divide-warm-100">{children}</ul>
      <p className="border-t border-warm-100 px-4 py-2 text-xs text-warm-400">
        {t('va.catalog.count').replace('{visible}', String(visible)).replace('{total}', String(total))}
      </p>
    </div>
  )
}

export function useCatalogSearch(items) {
  const [search, setSearch] = useState('')
  const q = search.trim().toLocaleLowerCase('es-MX')
  const filtered = q ? items.filter((i) => String(i.nombre).toLocaleLowerCase('es-MX').includes(q)) : items
  return { search, setSearch, filtered }
}

export const upper = (value) => value.toLocaleUpperCase('es-MX')
