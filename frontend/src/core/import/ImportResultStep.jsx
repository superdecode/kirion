import { AlertCircle, Check } from 'lucide-react'
import { useI18nStore } from '../stores/i18nStore'
import { checkBeforeRetryText, errorText, resultNeedsCheck, resultTotals } from './importFlow'
import ImportStats from './ImportStats'
import ImportPreviewTable from './ImportPreviewTable'
import RejectedDownloadButton from './RejectedDownloadButton'

function CheckWarning({ t, definition }) {
  return (
    <div role="alert" className="flex items-start gap-3 p-4 bg-warning-50 border border-warning-100 rounded-2xl">
      <AlertCircle className="w-5 h-5 text-warning-500 shrink-0" />
      <p className="text-sm font-semibold text-warning-800">{checkBeforeRetryText(t, definition)}</p>
    </div>
  )
}

function CreatedList({ created, getRecordCode, t }) {
  return (
    <div className="border border-warm-100 rounded-2xl overflow-hidden">
      <div className="overflow-auto max-h-48 scrollbar-thin">
        <table className="w-full text-xs">
          <thead className="bg-warm-50 sticky top-0 z-[5] border-b border-warm-100">
            <tr>
              <th className="table-header">{t('import.result.code')}</th>
              <th className="table-header">{t('import.col.reference')}</th>
              <th className="table-header">{t('import.col.rows')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-warm-50">
            {created.map((record) => (
              <tr key={getRecordCode(record)}>
                <td className="px-4 py-2 font-mono font-semibold text-primary-700">{getRecordCode(record)}</td>
                <td className="px-4 py-2 text-xs text-warm-700 font-medium break-words">{record.reference || '-'}</td>
                <td className="px-4 py-2 tabular-nums text-warm-700">{record.rows}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export default function ImportResultStep({ definition, review, outcome }) {
  const t = useI18nStore((s) => s.t)
  const { result, failure } = outcome

  if (failure) {
    return (
      <div className="space-y-4">
        <div role="alert" className="p-4 bg-danger-50 border border-danger-100 rounded-2xl text-danger-700">
          <p className="text-sm font-bold">{t('import.result.failed')}</p>
          <p className="text-xs mt-1">{errorText(t, failure.code, definition.errorKeys)}</p>
        </div>
        {failure.needsCheck && <CheckWarning t={t} definition={definition} />}
      </div>
    )
  }

  const totals = resultTotals(result)
  return (
    <div className="space-y-4">
      <p className="flex items-center gap-2 text-sm font-bold text-warm-800">
        {totals.records > 0
          ? <><Check className="w-5 h-5 text-success-600" /> {t('import.result.done')}</>
          : <><AlertCircle className="w-5 h-5 text-danger-500" /> {t('import.result.none')}</>}
      </p>
      <ImportStats items={[
        { label: t('import.result.records'), value: totals.records, tone: 'success' },
        { label: t('import.result.rows'), value: totals.rows, tone: 'neutral' },
        { label: t('import.result.rejectedRows'), value: totals.rejectedRows, tone: 'danger' },
      ]} />
      {resultNeedsCheck(result) && <CheckWarning t={t} definition={definition} />}
      {result.created.length > 0 && <CreatedList created={result.created} getRecordCode={definition.getRecordCode} t={t} />}
      {result.rejected.length > 0 && (
        <div className="space-y-2">
          <div className="flex justify-end">
            <RejectedDownloadButton definition={definition} fileRows={review.fileRows} groups={result.rejected} />
          </div>
          <ImportPreviewTable definition={definition} groups={result.rejected} rows={review.sentRows} />
        </div>
      )}
    </div>
  )
}
