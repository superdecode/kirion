import { useState } from 'react'
import { AlertTriangle, Download, Trash2, Users } from 'lucide-react'
import Modal from './Modal'
import { useI18nStore } from '../../stores/i18nStore'
import { useToastStore } from '../../stores/toastStore'
import { useDeadLetterStore } from '../../stores/deadLetterStore'
import { usePendingItems, discardForeignItem } from '../../hooks/usePendingItems'
import { buildExportSheets, formatReasonTime, summarizePayload } from '../../services/pendingItems'

const exportName = () => `pendientes-rechazados-${new Date().toISOString().slice(0, 10)}.xlsx`

/** Text-only xlsx: every cell is a string so codes like 00123 keep their zeros. */
async function downloadXlsx(sheets) {
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  for (const { name, rows } of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(rows.map((r) => r.map((c) => ({ t: 's', v: String(c) }))))
    XLSX.utils.book_append_sheet(wb, ws, name)
  }
  XLSX.writeFile(wb, exportName())
}

function ConfirmBar({ message, onYes, onNo, t }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-danger-200 bg-danger-50 px-3 py-2 text-xs text-danger-700">
      <AlertTriangle className="w-4 h-4 shrink-0" />
      <span className="flex-1 min-w-0">{message}</span>
      <button type="button" className="btn-secondary !py-1 !px-3 !text-xs" onClick={onNo}>{t('common.cancel')}</button>
      <button type="button" className="btn-danger !py-1 !px-3 !text-xs" onClick={onYes}>{t('common.confirm')}</button>
    </div>
  )
}

function Th({ children }) {
  return <th className="table-header text-left px-3 py-2.5">{children}</th>
}

/** Rejected items (dead letters) and captures of another user. Nothing is deleted without a confirmation. */
export default function PendingItemsModal({ isOpen, onClose }) {
  const { t } = useI18nStore()
  const { letters, lost, foreign } = usePendingItems()
  // null | 'clear' | the foreign item awaiting its discard confirmation
  const [confirming, setConfirming] = useState(null)

  const labels = {
    rejectedSheet: t('connection.pendingRejectedSection'),
    foreignSheet: t('connection.pendingForeignSection'),
    type: t('connection.pendingColType'),
    reason: t('connection.pendingColReason'),
    time: t('connection.pendingColTime'),
    summary: t('connection.pendingColSummary'),
    payload: t('connection.pendingColData'),
    owner: t('connection.pendingColOwner'),
  }

  const handleExport = async () => {
    try {
      await downloadXlsx(buildExportSheets({ letters, foreign, labels }))
    } catch (err) {
      console.error('pending export failed', err?.message || err)
      useToastStore.getState().error(t('connection.pendingExportError'))
    }
  }

  const handleClear = async () => {
    setConfirming(null)
    await useDeadLetterStore.getState().clear()
  }

  const handleDiscard = (item) => {
    setConfirming(null)
    discardForeignItem(item)
  }

  const empty = letters.length === 0 && foreign.length === 0

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('connection.pendingModalTitle')} icon={AlertTriangle} size="xl"
      headerAction={!empty && (
        <button type="button" onClick={handleExport} className="btn-secondary !py-1.5 !px-3 !text-xs inline-flex items-center gap-1.5">
          <Download className="w-3.5 h-3.5" />{t('connection.pendingExport')}
        </button>
      )}>
      {empty && <p className="text-sm text-warm-500 py-6 text-center">{t('connection.pendingEmpty')}</p>}

      {letters.length > 0 && (
        <section className="space-y-2 mb-6">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-warm-800 flex-1">{t('connection.pendingRejectedSection')} ({letters.length})</h3>
            {lost > 0 && <span className="badge bg-amber-100 text-amber-800">{t('connection.pendingLost').replace('{count}', String(lost))}</span>}
            <button type="button" onClick={() => setConfirming('clear')} className="btn-danger !py-1.5 !px-3 !text-xs inline-flex items-center gap-1.5">
              <Trash2 className="w-3.5 h-3.5" />{t('connection.pendingClearAll')}
            </button>
          </div>
          {confirming === 'clear' && (
            <ConfirmBar t={t} message={t('connection.pendingClearConfirm').replace('{count}', String(letters.length))}
              onYes={handleClear} onNo={() => setConfirming(null)} />
          )}
          <div className="overflow-x-auto rounded-xl border border-warm-100">
            <table className="w-full text-xs">
              <thead className="bg-warm-50 sticky top-0 z-[5] border-b border-warm-100">
                <tr><Th>{t('connection.pendingColType')}</Th><Th>{t('connection.pendingColReason')}</Th><Th>{t('connection.pendingColSummary')}</Th><Th>{t('connection.pendingColTime')}</Th></tr>
              </thead>
              <tbody>
                {[...letters].reverse().map((l, i) => (
                  <tr key={`${l.id}-${i}`} className="border-b border-warm-50 align-top">
                    <td className="px-3 py-2 font-mono text-warm-600">{l.type}</td>
                    <td className="px-3 py-2 text-warm-700">{l.reason}</td>
                    <td className="px-3 py-2 font-mono text-warm-600 break-all">{summarizePayload(l)}</td>
                    <td className="px-3 py-2 text-warm-500 whitespace-nowrap">{formatReasonTime(l.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {foreign.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-bold text-warm-800 flex items-center gap-2">
            <Users className="w-4 h-4" />{t('connection.pendingForeignSection')} ({foreign.length})
          </h3>
          <p className="text-xs text-warm-500">{t('connection.pendingForeignHint')}</p>
          {confirming && confirming !== 'clear' && (
            <ConfirmBar t={t} message={t('connection.pendingDiscardConfirm')}
              onYes={() => handleDiscard(confirming)} onNo={() => setConfirming(null)} />
          )}
          <div className="overflow-x-auto rounded-xl border border-warm-100">
            <table className="w-full text-xs">
              <thead className="bg-warm-50 sticky top-0 z-[5] border-b border-warm-100">
                <tr><Th>{t('connection.pendingColType')}</Th><Th>{t('connection.pendingColSummary')}</Th><Th>{t('connection.pendingColOwner')}</Th><Th>{t('connection.pendingColTime')}</Th><Th>{''}</Th></tr>
              </thead>
              <tbody>
                {foreign.map((f) => (
                  <tr key={`${f.source}-${f.ref}`} className="border-b border-warm-50 align-top">
                    <td className="px-3 py-2 font-mono text-warm-600">{f.type}</td>
                    <td className="px-3 py-2 font-mono text-warm-600 break-all">{f.summary}</td>
                    <td className="px-3 py-2 text-warm-700">{`${f.owner.tenantId}/${f.owner.userId}`}</td>
                    <td className="px-3 py-2 text-warm-500 whitespace-nowrap">{formatReasonTime(f.at)}</td>
                    <td className="px-3 py-2 text-right">
                      <button type="button" onClick={() => setConfirming(f)} className="btn-danger !py-1 !px-2.5 !text-[11px]">{t('connection.pendingDiscard')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </Modal>
  )
}
