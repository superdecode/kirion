import { describe, it, expect, vi } from 'vitest';
import { activateManualOffline } from './activateManualOffline.js';

const deps = (result) => ({ prepare: vi.fn().mockResolvedValue(result), enable: vi.fn() });

describe('activateManualOffline', () => {
  it('goes offline only after every step of the module succeeded', async () => {
    const d = deps({ ok: ['a'], failed: [] });
    const res = await activateManualOffline('despacho', d);
    expect(d.prepare).toHaveBeenCalledWith('despacho');
    expect(d.enable).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ activated: true, failed: [] });
  });

  it('stays online and reports the failed steps', async () => {
    const failed = [{ step: 'x', error: 'boom' }];
    const d = deps({ ok: ['a'], failed });
    expect(await activateManualOffline('despacho', d)).toEqual({ activated: false, failed });
    expect(d.enable).not.toHaveBeenCalled();
  });

  it('stays online when nothing was downloaded', async () => {
    const d = deps({ ok: [], failed: [] });
    expect((await activateManualOffline('despacho', d)).activated).toBe(false);
    expect(d.enable).not.toHaveBeenCalled();
  });
});
