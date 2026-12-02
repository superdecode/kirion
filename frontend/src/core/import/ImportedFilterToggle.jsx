import { FileSpreadsheet } from 'lucide-react'
import { useI18nStore } from '../stores/i18nStore'

export default function ImportedFilterToggle({ active, onToggle }) {
  const t = useI18nStore((s) => s.t)
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={() => onToggle(!active)}
      className={`h-10 px-3 inline-flex items-center gap-1.5 rounded-xl text-sm font-medium border transition-colors ${
        active
          ? 'bg-primary-50 text-primary-700 border-primary-200'
          : 'bg-warm-50 text-warm-700 border-warm-200 hover:bg-warm-100'
      }`}
    >
      <FileSpreadsheet className="w-3.5 h-3.5" /> {t('import.filter.imported')}
    </button>
  )
}
