import { useRef, useState } from 'react'
import { useOfflineStore } from '../stores/offlineStore'
import { readWorkbook, rowsFromWorkbook } from './parseSheet'
import {
  canCommit, canContinue, commitNeedsCheck, isCommitData, isFileTooLarge, isPayloadTooLarge, isPreviewData,
  hasPendingSync, makeImportPayload, requestErrorCode, rowCountError,
} from './importFlow'

const INITIAL_STATE = {
  step: 'upload',
  busy: null, // 'reading' | 'sending'
  problem: null, // {errors, missingColumns}
  review: null, // {fileName, fileRows, sentRows, preview}
  acknowledged: false,
  outcome: null, // {result} | {failure: {code, needsCheck}}
}

const codeProblem = (code) => ({ errors: [{ row: null, field: null, code }], missingColumns: [] })

/** Lee, valida y prepara el archivo. Devuelve `{problem}` o `{fileRows, sentRows}`. */
async function loadRows(file, definition) {
  // Antes de leer: un archivo enorme no debe llegar a SheetJS.
  if (isFileTooLarge(file)) return { problem: codeProblem('FILE_TOO_LARGE') }
  try {
    const workbook = readWorkbook(await file.arrayBuffer())
    const { rows, errors, missingColumns } = rowsFromWorkbook(workbook, definition.columns)
    // Con errores no se envia nada: la celda fallida va vacia y el servidor podria aceptarla.
    if (errors.length > 0 || missingColumns.length > 0) return { problem: { errors, missingColumns } }
    const countError = rowCountError(rows)
    if (countError) return { problem: codeProblem(countError) }
    const sentRows = definition.prepareRows ? await definition.prepareRows(rows) : rows
    // Vercel rechaza cuerpos de mas de 4.5 MB: se avisa antes de enviar.
    const payload = await makeImportPayload(definition, sentRows, file.name)
    if (isPayloadTooLarge(payload)) {
      return { problem: codeProblem('REQUEST_TOO_LARGE') }
    }
    return { fileRows: rows, sentRows, payload }
  } catch (err) {
    console.error('import: file error', err)
    return { problem: codeProblem(err?.code) }
  }
}

async function loadReview(file, definition) {
  const loaded = await loadRows(file, definition)
  if (loaded.problem) return loaded
  try {
    const preview = await definition.preview(loaded.payload)
    if (!isPreviewData(preview)) return { problem: codeProblem('UNKNOWN') }
    return { review: { ...loaded, fileName: file.name, preview } }
  } catch (err) {
    console.error('import: preview error', err)
    return { problem: codeProblem(requestErrorCode(err)) }
  }
}

async function sendCommit(definition, { payload }) {
  try {
    const result = await definition.commit(payload)
    if (!isCommitData(result)) return { failure: { code: 'UNKNOWN', needsCheck: true } }
    return { result }
  } catch (err) {
    console.error('import: commit error', err)
    return { failure: { code: requestErrorCode(err), needsCheck: commitNeedsCheck(err) } }
  }
}

export function useImportFlow({ definition, onClose, onImported }) {
  const [state, setState] = useState(INITIAL_STATE)
  // Los refs bloquean un segundo envio antes de que React vuelva a pintar.
  const sendingRef = useRef(false)
  const readingRef = useRef(false)
  // Cambia al reiniciar: descarta la respuesta de una lectura ya abandonada.
  const runRef = useRef(0)

  const patch = (changes) => setState((current) => ({ ...current, ...changes }))

  const reset = () => {
    runRef.current += 1
    readingRef.current = false
    setState(INITIAL_STATE)
  }

  const close = () => {
    if (sendingRef.current) return
    reset()
    onClose()
  }

  const selectFile = async (file) => {
    if (!file || readingRef.current || sendingRef.current) return
    readingRef.current = true
    runRef.current += 1
    const run = runRef.current
    patch({ busy: 'reading', problem: null })
    const { problem = null, review = null } = await loadReview(file, definition)
    if (run !== runRef.current) return
    readingRef.current = false
    patch({ busy: null, problem, review, step: review ? 'review' : 'upload' })
  }

  const goToConfirm = () => {
    // La casilla se pide de nuevo cada vez que se entra al paso.
    if (canContinue(state.review?.preview.summary)) patch({ step: 'confirm', acknowledged: false })
  }

  const setAcknowledged = (acknowledged) => patch({ acknowledged })

  const backToReview = () => {
    if (!sendingRef.current) patch({ step: 'review' })
  }

  const commit = async () => {
    const allowed = canCommit({
      summary: state.review?.preview.summary,
      acknowledged: state.acknowledged,
      sending: sendingRef.current,
      offline: useOfflineStore.getState().status === 'offline',
      unsynced: hasPendingSync(useOfflineStore.getState(), definition),
    })
    if (!allowed) return
    sendingRef.current = true
    patch({ busy: 'sending' })
    const outcome = await sendCommit(definition, state.review)
    sendingRef.current = false
    patch({ busy: null, outcome, step: 'result' })
    // Tras cualquier intento: aun con error el servidor pudo haber guardado registros.
    onImported?.()
  }

  return {
    ...state, close, reset, selectFile, goToConfirm, setAcknowledged, backToReview, commit,
  }
}
