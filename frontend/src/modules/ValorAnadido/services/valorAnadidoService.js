import api from '../../../core/services/api'

const BASE = '/wmshub/valor-anadido'
const data = (r) => r.data

export const getOverview = (days) => api.get(`${BASE}/overview`, { params: days ? { days } : {} }).then(data)
export const getOrderEvents = (obc) => api.get(`${BASE}/orders/${encodeURIComponent(obc)}/events`).then(data)
export const getEtiquetadoStatus = (obcs) => api.get(`${BASE}/status`, { params: { obcs: obcs.join(',') } }).then(data)
export const exportOrders = (days) => api.get(`${BASE}/export`, { params: { days } }).then(data)

export const saveLabelConfig = (obc, body) => api.put(`${BASE}/orders/${encodeURIComponent(obc)}/config`, body).then(data)
export const addOrderNote = (obc, nota) => api.post(`${BASE}/orders/${encodeURIComponent(obc)}/notes`, { nota }).then(data)

export const markAnomaly = (obc, body) => api.post(`${BASE}/orders/${encodeURIComponent(obc)}/anomaly`, body).then(data)
export const resolveAnomaly = (obc) => api.post(`${BASE}/orders/${encodeURIComponent(obc)}/anomaly/resolve`, {}).then(data)

export const getOperators = () => api.get(`${BASE}/operators`).then(data)
export const createOperator = (body) => api.post(`${BASE}/operators`, body).then(data)
export const updateOperator = (id, body) => api.put(`${BASE}/operators/${id}`, body).then(data)
export const deactivateOperator = (id) => api.delete(`${BASE}/operators/${id}`).then(data)

export const getTeams = (all = false) => api.get(`${BASE}/teams`, { params: all ? { all: 1 } : {} }).then(data)
export const createTeam = (body) => api.post(`${BASE}/teams`, body).then(data)
export const updateTeam = (id, body) => api.put(`${BASE}/teams/${id}`, body).then(data)
export const deactivateTeam = (id) => api.delete(`${BASE}/teams/${id}`).then(data)

// assignee: { operator_ids: [..] } o { team_id }. Los nombres los resuelve el servidor.
export const assignOrders = (orders, assignee) => api.post(`${BASE}/assign`, { orders, ...assignee }).then(data)
export const unassignOrders = (orders) => api.post(`${BASE}/unassign`, { orders }).then(data)
export const updateMembers = (obc, operatorIds, reason) =>
  api.post(`${BASE}/members`, { obc, operator_ids: operatorIds, reason }).then(data)
export const completeOrders = (orders, assignWith = null) =>
  api.post(`${BASE}/complete`, { orders, ...(assignWith ? { assign_with: assignWith } : {}) }, { timeout: 120000 }).then(data)
export const reopenOrder = (obc, reason) => api.post(`${BASE}/reopen`, { obc, reason }).then(data)

export const getProductivity = (view, date) => api.get(`${BASE}/productivity`, { params: { view, date } }).then(data)
export const getSummary = (from, to) => api.get(`${BASE}/productivity/summary`, { params: { from, to } }).then(data)
export const getPersonOrders = (id, from, to) =>
  api.get(`${BASE}/productivity/person/${id}`, { params: { from, to } }).then(data)
