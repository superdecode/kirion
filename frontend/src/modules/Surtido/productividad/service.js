import api from '../../../core/services/api'

const BASE = '/wmshub/surtido-productividad'
const data = (r) => r.data

export const getConfig = () => api.get(`${BASE}/config`).then(data)
export const saveConfig = (settings) => api.put(`${BASE}/config`, { settings }).then(data)

export const getPickerReport = (from, to) => api.get(`${BASE}/surtidores`, { params: { from, to } }).then(data)
export const getDay = (fecha) => api.get(`${BASE}/dia`, { params: { fecha } }).then(data)
export const saveDay = (body) => api.put(`${BASE}/dia`, body).then(data)

// Con from y to se pide ese rango; sin ellos, la semana de bono que contiene `date`.
export const getBono = (from, to, date) => api.get(`${BASE}/bono`, { params: from && to ? { from, to } : { date } }).then(data)
export const getValidatorReport = (from, to) => api.get(`${BASE}/validadores`, { params: { from, to } }).then(data)
