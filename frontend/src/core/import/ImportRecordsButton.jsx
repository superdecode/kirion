import { useState } from 'react'
import { Upload } from 'lucide-react'
import { useI18nStore } from '../stores/i18nStore'
import { useOfflineStore } from '../stores/offlineStore'
import ImportRecordsModal from './ImportRecordsModal'
import { hasPendingSync } from './importFlow'

/** Boton de encabezado con su modal. Quien lo usa revisa el permiso. */
export default function ImportRecordsButton({ definition, onImported, extraQueue, unavailable }) {
  const t = useI18nStore((s) => s.t)
  const offline = useOfflineStore((s) => s.status === 'offline') || unavailable
  const unsynced = useOfflineStore((s) => hasPendingSync(s, definition, undefined, extraQueue))
  const [isOpen, setIsOpen] = useState(false)
  const blockedKey = (offline && 'import.button.offline') || (unsynced && 'import.button.pendingSync') || null
  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        disabled={Boolean(blockedKey)}
        title={t(blockedKey || 'import.button')}
        aria-label={t('import.button')}
        className="btn-ghost text-xs flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <Upload className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">{t('import.button')}</span>
      </button>
      <ImportRecordsModal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        definition={definition}
        onImported={onImported}
        blockedKey={blockedKey}
      />
    </>
  )
}
