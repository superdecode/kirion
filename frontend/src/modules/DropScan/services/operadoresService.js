import api from '../../../core/services/api'
import { cachedGet, readSnapshot } from '../../../core/offline/cachedGet'

// ==================== OPERADORES INTERNOS ====================

export const getOperadores = async () => {
  const { data } = await api.get('/DropScan/operadores')
  return data
}

// Full offline snapshot (includes pin_hash); consumed only by offlinePin.
export const getOperadoresSnapshot = () =>
  cachedGet('dropscan:operadores', () => api.get('/DropScan/operadores/offline-snapshot').then(r => r.data))

// Strips pin_hash: callers other than offlinePin only see id and nombre.
const snapshotToActivos = (snapshot) =>
  (Array.isArray(snapshot?.operadores) ? snapshot.operadores : [])
    .filter(op => op.activo !== false)
    .map(({ id, nombre }) => ({ id, nombre }))

export const getOperadoresActivos = async () => {
  try {
    return await cachedGet('dropscan:operadores-activos', () =>
      api.get('/DropScan/operadores/activos').then(r => r.data))
  } catch (error) {
    if (error?.response) throw error
    const snapshot = await readSnapshot('dropscan:operadores')
    if (!snapshot) throw error
    return snapshotToActivos(snapshot)
  }
}

export const createOperador = async (operadorData) => {
  const { data } = await api.post('/DropScan/operadores', operadorData)
  return data
}

export const updateOperador = async (id, operadorData) => {
  const { data } = await api.put(`/DropScan/operadores/${id}`, operadorData)
  return data
}

export const changePin = async (id, pin) => {
  const { data } = await api.put(`/DropScan/operadores/${id}/pin`, { pin })
  return data
}

export const deleteOperador = async (id) => {
  const { data } = await api.delete(`/DropScan/operadores/${id}`)
  return data
}

export const validarPin = async (usuario_interno_id, pin) => {
  const { data } = await api.post('/DropScan/operadores/validar-pin', { usuario_interno_id, pin })
  return data
}
