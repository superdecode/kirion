// What the device still has to send to the server, for the "save before sign-out" flow:
// counting it, and exporting it as a spreadsheet-friendly CSV safety copy.
import { useOfflineStore } from '../stores/offlineStore'
import { useSurtidoStore } from '../../modules/Surtido/stores/surtidoStore'
import { getCurrentOwner, isReplayableBy } from '../offline/currentOwner'

const SECTIONS = [
  ['DropScan', () => useOfflineStore.getState().queue],
  ['Modulos', () => useOfflineStore.getState().moduleQueue],
  ['Surtido', () => useSurtidoStore.getState().pendingSync],
]

/** Pending items the current user may replay (own or unstamped legacy), by section. */
export function collectPendingWork(owner = getCurrentOwner()) {
  return SECTIONS.map(([modulo, read]) => ({
    modulo,
    items: (read() || []).filter((item) => isReplayableBy(item, owner)),
  }))
}

export function countPendingWork(owner = getCurrentOwner()) {
  return collectPendingWork(owner).reduce((total, s) => total + s.items.length, 0)
}

function csvCell(value) {
  const text = value == null ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function itemTime(item) {
  return item.timestamp || item.createdAt || item.scanned_at || item.at || ''
}

/** CSV with one row per pending item; `datos` holds the full item as JSON so nothing is lost. */
export function buildPendingCsv(sections) {
  const rows = [['modulo', 'tipo', 'fecha', 'datos']]
  for (const { modulo, items } of sections) {
    for (const item of items) {
      rows.push([modulo, item.type || item.tipo || '', itemTime(item), JSON.stringify(item)])
    }
  }
  // BOM so Excel reads the accents correctly.
  return `﻿${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`
}

export function pendingExportFileName(now = new Date()) {
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-')
  return `kirion-pendientes-${stamp}.csv`
}

/** Saves the pending work as a CSV file. Returns how many items it contains. */
export function downloadPendingWork() {
  const sections = collectPendingWork()
  const count = sections.reduce((n, s) => n + s.items.length, 0)
  const blob = new Blob([buildPendingCsv(sections)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = pendingExportFileName()
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return count
}
