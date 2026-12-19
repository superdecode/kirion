import api from '../../../core/services/api'

const BASE = '/wmshub/surtido-productividad'
const data = (r) => r.data

export const getConfig = () => api.get(`${BASE}/config`).then(data)
export const saveConfig = (settings) => api.put(`${BASE}/config`, { settings }).then(data)

export const getPickers = () => api.get(`${BASE}/pickers`).then(data)
export const createPicker = (body) => api.post(`${BASE}/pickers`, body).then(data)
export const updatePicker = (id, body) => api.put(`${BASE}/pickers/${id}`, body).then(data)

export const getPickerReport = (from, to) => api.get(`${BASE}/surtidores`, { params: { from, to } }).then(data)
export const saveCaptura = (rows) => api.put(`${BASE}/surtidores/captura`, { rows }).then(data)
export const deleteCaptura = (id) => api.delete(`${BASE}/surtidores/captura/${id}`).then(data)

export const getBono = (date) => api.get(`${BASE}/bono`, { params: { date } }).then(data)
export const getValidatorReport = (from, to) => api.get(`${BASE}/validadores`, { params: { from, to } }).then(data)
