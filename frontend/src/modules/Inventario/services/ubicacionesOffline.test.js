import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../core/services/api', () => ({ default: { get: vi.fn() } }));
vi.mock('../../WmsHub/services/googleSheetsService', () => ({ getInventoryList: vi.fn() }));

import api from '../../../core/services/api';
import { getInventarioUbicaciones, findUbicacionInSnapshot } from './inventarioService';

const catalog = Array.from({ length: 1500 }, (_, i) => ({ id: i, codigo: `A-${i}`, nombre: `Rack ${i}` }));

describe('offline location catalog', () => {
  it('a forced download stores the whole catalog, not only the first page', async () => {
    api.get.mockImplementation(async (_url, { params }) => ({
      data: { data: params.snapshot ? catalog : catalog.slice(0, 20) },
    }));
    await getInventarioUbicaciones({ forceFresh: true });
    expect(await findUbicacionInSnapshot('a-1499')).toMatchObject({ id: 1499 });
    expect(await findUbicacionInSnapshot('rack 700')).toMatchObject({ id: 700 });
    expect(await findUbicacionInSnapshot('zzz')).toBeNull();
  });
});
