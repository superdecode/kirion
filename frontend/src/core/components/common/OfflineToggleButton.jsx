import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { CloudOff } from 'lucide-react'
import { useOfflineStore } from '../../stores/offlineStore'
import { useI18nStore } from '../../stores/i18nStore'
import { moduleForPath } from '../../offline/offlineModules'
import OfflineModeModal from './OfflineModeModal'

/**
 * Header button for the manual offline mode, in the same row as the page actions.
 * It opens a modal that explains the mode and turns it on or off. It only shows on
 * the work screens that support offline; once the mode is active it shows anywhere
 * so the operator can always go back online.
 */
export default function OfflineToggleButton() {
  const { t } = useI18nStore()
  const { pathname } = useLocation()
  const manualOffline = useOfflineStore((s) => s.manualOffline)
  const [isOpen, setIsOpen] = useState(false)
  const moduleKey = moduleForPath(pathname)

  if (!manualOffline && !moduleKey) return null

  const label = manualOffline ? t('offline.button.active') : t('offline.button')

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        title={t('offline.toggle.hint')}
        aria-label={label}
        aria-haspopup="dialog"
        className={`btn-ghost text-xs flex shrink-0 items-center gap-1.5 ${
          manualOffline ? '!bg-red-900 !text-white hover:!bg-red-800' : ''
        }`}
      >
        <CloudOff className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">{label}</span>
      </button>
      <OfflineModeModal isOpen={isOpen} onClose={() => setIsOpen(false)} moduleKey={moduleKey} />
    </>
  )
}
