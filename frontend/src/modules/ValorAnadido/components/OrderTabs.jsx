import { useI18nStore } from '../../../core/stores/i18nStore'
import { VA_TABS } from '../utils/etiquetado'

/** Pestanas de estado con contador, mismo estilo que Surtido. */
export default function OrderTabs({ selected, counts, onChange }) {
  const { t } = useI18nStore()
  return (
    <div className="shrink-0 overflow-x-auto border-b border-warm-100/40 bg-white/70 px-6 scrollbar-none" role="tablist">
      <div className="flex">
        {VA_TABS.map((tab) => (
          <button key={tab} type="button" role="tab" aria-selected={selected === tab} onClick={() => onChange(tab)}
            className={`-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2.5 text-xs font-semibold transition-all ${
              selected === tab ? 'border-primary-500 text-primary-700' : 'border-transparent text-warm-500 hover:bg-warm-50 hover:text-warm-700'
            }`}>
            {t(`va.tab.${tab}`)}
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${selected === tab ? 'bg-primary-100 text-primary-700' : 'bg-warm-100 text-warm-500'}`}>{counts[tab]}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
