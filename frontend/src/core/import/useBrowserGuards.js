import { useEffect } from 'react'

const preventDefault = (event) => event.preventDefault()

/** Mientras `active`, el navegador pide confirmar antes de recargar o cerrar. */
export function useUnloadWarning(active) {
  useEffect(() => {
    if (!active) return undefined
    const warn = (event) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active])
}

/**
 * Mientras `active`, un archivo soltado fuera de la zona no abre otra pagina.
 * Va en window porque el modal tiene encabezado, margenes y fondo propios.
 */
export function useFileDropGuard(active) {
  useEffect(() => {
    if (!active) return undefined
    window.addEventListener('dragover', preventDefault)
    window.addEventListener('drop', preventDefault)
    return () => {
      window.removeEventListener('dragover', preventDefault)
      window.removeEventListener('drop', preventDefault)
    }
  }, [active])
}
