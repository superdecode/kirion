import * as XLSX from 'xlsx'
import { Download } from 'lucide-react'
import { useI18nStore } from '../stores/i18nStore'
import { useToastStore } from '../stores/toastStore'
import { rejectedRowsForDownload } from './importFlow'
import { buildRejectedWorkbook } from './rejectedWorkbook'

export default function RejectedDownloadButton({ definition, fileRows, groups }) {
  const t = useI18nStore((s) => s.t)

  const download = () => {
    try {
      const records = rejectedRowsForDownload(fileRows, groups, t, definition.errorKeys)
      XLSX.writeFile(
        buildRejectedWorkbook(records), `filas-rechazadas-${definition.id}.xlsx`, { compression: true },
      )
    } catch (err) {
      console.error('import: rejected rows download error', err)
      useToastStore.getState().error(t('import.download.error'))
    }
  }

  return (
    <button type="button" onClick={download}
      className="inline-flex items-center gap-1.5 text-xs text-primary-600 font-bold hover:text-primary-700 transition-colors">
      <Download className="w-3.5 h-3.5" /> {t('import.download.rejected')}
    </button>
  )
}
