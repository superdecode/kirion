import { describe, it, expect } from 'vitest';
import {
  normalizeOwner, ownerFromUser, sameOwner, stampOwner, classifyOwnership, splitByOwner,
  setPendingOwnItemsProbe, hasPendingOwnItems,
} from './currentOwner.js';

const UUID = '3f1c8c0e-5b0a-4d0e-9a55-2a1f6f2c9a11';

describe('normalizeOwner', () => {
  it('yields the same owner for the login, /auth/me and JWT shapes of one person', () => {
    const login = { id: 7, slug: 'acme' };
    const me = { id: 7, slug: 'acme', tenant_id: UUID };
    const jwt = { id: 7, tenant_id: UUID, slug: 'acme' };
    const a = normalizeOwner(login);
    expect(a).toEqual({ tenantId: 'acme', userId: 7 });
    expect(normalizeOwner(me)).toEqual(a);
    expect(normalizeOwner(jwt)).toEqual(a);
  });

  it('prefers slug over a UUID tenant_id and falls back to tenant_id without slug', () => {
    expect(normalizeOwner({ id: 1, slug: 'acme', tenant_id: UUID }).tenantId).toBe('acme');
    expect(normalizeOwner({ id: 1, tenant_id: UUID }).tenantId).toBe(UUID);
    expect(normalizeOwner({ id: 1, tenantId: 'x' }).tenantId).toBe('x');
  });

  it('returns null without tenant or id, and ownerFromUser is the same function', () => {
    expect(normalizeOwner(null)).toBeNull();
    expect(normalizeOwner({ slug: 'a' })).toBeNull();
    expect(normalizeOwner({ id: 1 })).toBeNull();
    expect(ownerFromUser({ id: 1, slug: 'a' })).toEqual({ tenantId: 'a', userId: 1 });
  });

  it('compares ids as strings', () => {
    expect(sameOwner({ tenantId: 'a', userId: 1 }, { tenantId: 'a', userId: '1' })).toBe(true);
  });
});

describe('item ownership', () => {
  const A = { tenantId: 'acme', userId: 1 };
  const B = { tenantId: 'acme', userId: 2 };

  it('stampOwner returns a new object carrying the owner and never overwrites one', () => {
    const item = { id: 1 };
    const out = stampOwner(item, A);
    expect(out).toEqual({ id: 1, owner: A });
    expect(item).toEqual({ id: 1 });
    expect(stampOwner({ id: 2, owner: B }, A).owner).toEqual(B);
    expect(stampOwner(item, null)).toEqual({ id: 1 });
  });

  it('classifies mine, foreign and legacy (unstamped)', () => {
    expect(classifyOwnership({ owner: A }, A)).toBe('mine');
    expect(classifyOwnership({ owner: B }, A)).toBe('foreign');
    expect(classifyOwnership({}, A)).toBe('legacy');
    expect(classifyOwnership({ owner: A }, null)).toBe('foreign');
    expect(classifyOwnership({}, null)).toBe('legacy');
  });

  it('splitByOwner groups items without mutating', () => {
    const items = [{ id: 1, owner: A }, { id: 2, owner: B }, { id: 3 }];
    const { mine, foreign, legacy } = splitByOwner(items, A);
    expect(mine.map((i) => i.id)).toEqual([1]);
    expect(foreign.map((i) => i.id)).toEqual([2]);
    expect(legacy.map((i) => i.id)).toEqual([3]);
  });

  it('hasPendingOwnItems asks the registered probe', () => {
    setPendingOwnItemsProbe((owner) => owner?.userId === 1);
    expect(hasPendingOwnItems(A)).toBe(true);
    expect(hasPendingOwnItems(B)).toBe(false);
    setPendingOwnItemsProbe(null);
    expect(hasPendingOwnItems(A)).toBe(false);
  });
});
