import { describe, it, expect } from 'vitest'
import { assignedAtExpression } from '../modules/wms/utils/orderTracking.js'

describe('assignedAtExpression', () => {
  it('moves the date to now when an order is explicitly (re)assigned', () => {
    expect(assignedAtExpression({ surtidorId: 7, surtidorParam: '$1' })).toBe('now()')
  })
  it('clears the date when the surtidor is removed', () => {
    expect(assignedAtExpression({ surtidorId: null, status: 'pending_assignment', surtidorParam: '$2' })).toBe('NULL')
  })
  it('in the quick edit only moves the date if the surtidor changed', () => {
    expect(assignedAtExpression({ surtidorId: 7, status: 'assigned', surtidorParam: '$2' }))
      .toBe('CASE WHEN surtidor_id IS DISTINCT FROM $2 THEN now() ELSE COALESCE(assigned_at, now()) END')
  })
  it('sets it on a status-only change to assigned and leaves it alone otherwise', () => {
    expect(assignedAtExpression({ status: 'assigned' })).toBe('now()')
    expect(assignedAtExpression({ status: 'sorting' })).toBeNull()
    expect(assignedAtExpression({})).toBeNull()
  })
})
