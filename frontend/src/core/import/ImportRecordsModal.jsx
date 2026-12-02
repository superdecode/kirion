import { AlertCircle, Loader2, Upload } from 'lucide-react'
import Modal from '../components/common/Modal'
import { useI18nStore } from '../stores/i18nStore'
import { useOfflineStore } from '../stores/offlineStore'
import { canCommit, canContinue, confirmText, fill, reviewNotesFor } from './importFlow'
import { useFileDropGuard, useUnloadWarning } from './useBrowserGuards'
import { useImportFlow } from './useImportFlow'
import ImportUploadStep from './ImportUploadStep'
import ImportPreviewTable from './ImportPreviewTable'
import ImportResultStep from './ImportResultStep'
import ImportStats from './ImportStats'
import RejectedDownloadButton from './RejectedDownloadButton'

function ReviewStep({ definition, review }) {
  const t = useI18nStore((s) => s.t)
  const { groups, summary } = review.preview
  const notes = reviewNotesFor(definition, review.preview, t)
  return (
    <div className="space-y-4">
      <p className="text-xs text-warm-500 font-mono break-all">{review.fileName}</p>
      <ImportStats items={[
        { label: t('import.review.records'), value: summary.records, tone: 'success' },
        { label: t('import.review.rows'), value: summary.rows, tone: 'neutral' },
        { label: t('import.review.rejectedRows'), value: summary.rejectedRows, tone: 'danger' },
      ]} />
      {notes.length > 0 && (
        <ul className="space-y-1 text-xs text-warm-600">
          {notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
      {!canContinue(summary) && (
        <p role="alert" className="text-sm font-semibold text-danger-700">{t('import.review.nothing')}</p>
      )}
      {summary.rejectedRows > 0 && (
        <div className="flex justify-end">
          <RejectedDownloadButton definition={definition} fileRows={review.fileRows} groups={groups} />
        </div>
      )}
      <ImportPreviewTable definition={definition} groups={groups} rows={review.sentRows} />
    </div>
  )
}

function ConfirmStep({ summary, acknowledged, onAcknowledge, sending, blockedKey }) {
  const t = useI18nStore((s) => s.t)
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3 p-4 bg-warning-50 border border-warning-100 rounded-2xl">
        <AlertCircle className="w-5 h-5 text-warning-500 shrink-0" />
        <div className="space-y-1.5">
          <p className="text-sm font-bold text-warning-800">{confirmText(t, summary)}</p>
          {summary.rejectedRows > 0 && (
            <p className="text-xs text-warning-700">
              {fill(t('import.confirm.leftOut'), { count: summary.rejectedRows })}
            </p>
          )}
        </div>
      </div>
      <label className="flex items-center gap-2.5 text-sm text-warm-700 cursor-pointer">
        <input type="checkbox" className="cb" checked={acknowledged} disabled={sending}
          onChange={(event) => onAcknowledge(event.target.checked)} />
        {t('import.confirm.acknowledge')}
      </label>
      {blockedKey && <p role="alert" className="text-xs font-semibold text-danger-700">{t(blockedKey)}</p>}
      {sending && <p role="status" className="text-xs text-warm-500">{t('import.confirm.sending')}</p>}
    </div>
  )
}

/**
 * Importacion de registros en pasos: upload, review, confirm y result.
 * Todo lo propio del modulo llega en `definition`.
 */
export default function ImportRecordsModal({ isOpen, onClose, definition, onImported, blockedKey }) {
  const t = useI18nStore((s) => s.t)
  const flow = useImportFlow({ definition, onClose, onImported })
  const { step, review } = flow
  const sending = flow.busy === 'sending'
  const offline = useOfflineStore((s) => s.status === 'offline')
  useUnloadWarning(sending)
  useFileDropGuard(isOpen)

  // Cada boton lleva su propia clave: si React reutilizara el nodo, un doble clic o
  // Enter repetido en "Continuar" caeria sobre "Importar".
  const footers = {
    review: () => (
      <>
        <button key="review-other-file" type="button" onClick={flow.reset} className="btn-ghost text-xs">
          {t('import.action.otherFile')}
        </button>
        <button key="review-continue" type="button" onClick={flow.goToConfirm} className="btn-primary text-xs"
          disabled={!canContinue(review.preview.summary)}>
          {t('import.action.continue')}
        </button>
      </>
    ),
    confirm: () => (
      <>
        <button key="confirm-back" type="button" onClick={flow.backToReview} disabled={sending}
          className="btn-ghost text-xs disabled:opacity-50 disabled:cursor-not-allowed">
          {t('import.action.back')}
        </button>
        <button key="confirm-submit" type="button" onClick={flow.commit}
          disabled={!canCommit({
            summary: review.preview.summary, acknowledged: flow.acknowledged, sending, offline, unsynced: Boolean(blockedKey),
          })}
          title={blockedKey ? t(blockedKey) : undefined}
          className="btn-primary inline-flex items-center gap-2 text-xs">
          {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
          {t('import.confirm.button')}
        </button>
      </>
    ),
    result: () => (
      <button key="result-close" type="button" onClick={flow.close} className="btn-primary text-xs">
        {t('import.action.close')}
      </button>
    ),
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={flow.close}
      preventBackdropClose={sending || step !== 'upload'}
      title={t('import.title')}
      icon={Upload}
      size="xl"
      footer={footers[step]?.()}
    >
      {step === 'upload' && (
        <ImportUploadStep definition={definition} reading={flow.busy === 'reading'}
          problem={flow.problem} onFile={flow.selectFile} />
      )}
      {step === 'review' && <ReviewStep definition={definition} review={review} />}
      {step === 'confirm' && (
        <ConfirmStep summary={review.preview.summary} acknowledged={flow.acknowledged}
          onAcknowledge={flow.setAcknowledged} sending={sending} blockedKey={blockedKey} />
      )}
      {step === 'result' && (
        <ImportResultStep definition={definition} review={review} outcome={flow.outcome} />
      )}
    </Modal>
  )
}
