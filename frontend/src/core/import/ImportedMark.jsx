import { useI18nStore } from '../stores/i18nStore'

/** Etiqueta y referencia de un registro que llego por importacion. */
export default function ImportedMark({ record }) {
  const t = useI18nStore((s) => s.t)
  if (!record.import_batch_id && !record.is_imported) return null
  return (
    <span className="mt-1 flex items-center gap-1.5 min-w-0">
      <span className="badge text-[11px] font-semibold bg-accent-100 text-accent-700">{t('import.badge')}</span>
      {record.import_reference && (
        <span className="truncate max-w-[14rem] text-xs text-warm-700 font-medium"
          title={`${t('import.badge.reference')}: ${record.import_reference}`}>
          {record.import_reference}
        </span>
      )}
    </span>
  )
}
