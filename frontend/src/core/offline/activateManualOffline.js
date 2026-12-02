/**
 * Downloads the module data and only then switches to manual offline, so the
 * operator never cuts the network with an incomplete download.
 * @param {string} moduleKey
 * @param {{ prepare: (key: string) => Promise<{ ok: string[], failed: { step: string, error: string }[] }>,
 *   enable: () => void }} deps
 * @returns {Promise<{ activated: boolean, failed: { step: string, error: string }[] }>}
 */
export async function activateManualOffline(moduleKey, { prepare, enable }) {
  const { ok, failed } = await prepare(moduleKey);
  const activated = failed.length === 0 && ok.length > 0;
  if (activated) enable();
  return { activated, failed };
}
