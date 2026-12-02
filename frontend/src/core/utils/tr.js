import { useI18nStore } from '../stores/i18nStore'

/**
 * Translates a key outside React (services, sync) and fills `{name}` placeholders.
 * @param {string} key
 * @param {Record<string, string | number>} [params]
 * @returns {string}
 */
export function tr(key, params = {}) {
  const text = useI18nStore.getState().t(key)
  return Object.entries(params).reduce((out, [name, value]) => out.split(`{${name}}`).join(String(value ?? '')), text)
}
