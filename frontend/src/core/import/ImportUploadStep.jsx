import * as XLSX from 'xlsx'
import { AlertCircle, Download, Loader2, Upload } from 'lucide-react'
import { useI18nStore } from '../stores/i18nStore'
import { useToastStore } from '../stores/toastStore'
import { ACCEPTED_FILE_TYPES } from './parseSheet'
import { buildTemplateWorkbook } from './buildTemplate'
import { describeError, fill } from './importFlow'

const MAX_VISIBLE_PROBLEMS = 50

function FileProblems({ problem, errorKeys, t }) {
  const { errors, missingColumns } = problem
  const hidden = errors.length - MAX_VISIBLE_PROBLEMS
  return (
    <div role="alert" className="flex items-start gap-3 p-4 bg-danger-50 border border-danger-100 rounded-2xl">
      <AlertCircle className="w-5 h-5 text-danger-500 shrink-0" />
      <div className="min-w-0 space-y-1.5 text-xs text-danger-700">
        <p className="text-sm font-bold">{t('import.upload.problems')}</p>
        {missingColumns.length > 0 && (
          <p>
            {t('import.upload.missingColumns')} <span className="font-mono font-semibold">{missingColumns.join(', ')}</span>
          </p>
        )}
        {errors.length > 0 && (
          <ul className="max-h-40 overflow-y-auto space-y-0.5 scrollbar-thin">
            {errors.slice(0, MAX_VISIBLE_PROBLEMS).map((error, index) => (
              <li key={`${error.row}-${error.field}-${error.code}-${index}`} className="break-words">
                {describeError(t, error, { withRow: true, errorKeys })}
              </li>
            ))}
            {hidden > 0 && <li className="font-semibold">{fill(t('import.more'), { count: hidden })}</li>}
          </ul>
        )}
      </div>
    </div>
  )
}

export default function ImportUploadStep({ definition, reading, problem, onFile }) {
  const t = useI18nStore((s) => s.t)

  const downloadTemplate = () => {
    try {
      XLSX.writeFile(buildTemplateWorkbook(definition, t), definition.templateName, { compression: true })
    } catch (err) {
      console.error('import: template error', err)
      useToastStore.getState().error(t('import.upload.templateError'))
    }
  }

  const handleChange = (event) => {
    const input = event.target
    const file = input.files?.[0]
    // Vaciarlo permite volver a elegir el mismo archivo ya corregido.
    input.value = ''
    onFile(file)
  }

  const handleDrop = (event) => {
    event.preventDefault()
    onFile(event.dataTransfer.files?.[0])
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button type="button" onClick={downloadTemplate}
          className="inline-flex items-center gap-1.5 text-xs text-primary-600 font-bold hover:text-primary-700 transition-colors">
          <Download className="w-3.5 h-3.5" /> {t('import.upload.template')}
        </button>
      </div>

      <label
        onDragOver={(event) => event.preventDefault()}
        onDrop={handleDrop}
        className="relative flex flex-col items-center justify-center gap-3 w-full h-48 px-4 border-2 border-dashed border-warm-200 rounded-3xl cursor-pointer hover:border-primary-400 hover:bg-primary-50/20 focus-within:ring-2 focus-within:ring-primary-300 focus-within:border-primary-400 transition-all group"
      >
        {reading ? (
          <>
            <Loader2 className="w-8 h-8 animate-spin text-primary-500" />
            <p className="text-sm font-medium text-warm-600">{t('import.upload.reading')}</p>
          </>
        ) : (
          <>
            <div className="w-12 h-12 rounded-full bg-warm-50 flex items-center justify-center group-hover:bg-primary-100 transition-colors">
              <Upload className="w-6 h-6 text-warm-400 group-hover:text-primary-600" />
            </div>
            <div className="text-center">
              <p className="text-sm font-bold text-warm-700">{t('import.upload.drop')}</p>
              <p className="text-xs text-warm-400 mt-1">{t('import.upload.formats')}</p>
            </div>
          </>
        )}
        <input type="file" accept={ACCEPTED_FILE_TYPES} className="sr-only"
          onChange={handleChange} disabled={reading} />
      </label>

      {problem && <FileProblems problem={problem} errorKeys={definition.errorKeys} t={t} />}
    </div>
  )
}
