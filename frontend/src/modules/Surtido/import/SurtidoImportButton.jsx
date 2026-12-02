import ImportRecordsButton from '../../../core/import/ImportRecordsButton'
import { useSurtidoStore } from '../stores/surtidoStore'
import { surtidoImportDefinition } from './surtidoImportDefinition'

const affectedQueries = [
  'surtido-sessions', 'surtido-session-detail', 'surtido-order-tracking-obc', 'surtido-order-logs',
  'wms-scan-sessions-quick', 'wms-scan-sessions-obc', 'wms-order-tracking', 'wms-sessions-list',
  'wms-tracking-obc', 'wms-box-status', 'wms-box-status-detail-quick', 'wms-surtido-sessions', 'dash-surtido', 'dash-surtido-weekly', 'dash-surtido-monthly',
]

export default function SurtidoImportButton({ queryClient, backendOnline }) {
  const pending = useSurtidoStore((state) => state.pendingSync)
  return <ImportRecordsButton definition={surtidoImportDefinition} extraQueue={pending} unavailable={backendOnline === false}
    onImported={() => affectedQueries.forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }))} />
}
