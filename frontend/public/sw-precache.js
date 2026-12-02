/* Pure helpers for caching the app's built assets. Loaded by sw.js through
 * importScripts and by the unit tests through module.exports. */
(function (root, factory) {
  var api = factory()
  if (typeof module === 'object' && module && module.exports) module.exports = api
  else root.KirionPrecache = api
})(typeof self !== 'undefined' ? self : this, function () {
  var ASSET_PREFIX = '/assets/'

  /** Same-origin /assets/ paths only, without query/hash, deduplicated. */
  function sanitizeAssetUrls(urls, origin) {
    if (!Array.isArray(urls)) return []
    var seen = {}
    var out = []
    for (var i = 0; i < urls.length; i++) {
      if (typeof urls[i] !== 'string' || !urls[i]) continue
      var parsed
      try { parsed = new URL(urls[i], origin) } catch (e) { continue }
      if (parsed.origin !== origin) continue
      if (parsed.pathname.indexOf(ASSET_PREFIX) !== 0) continue
      if (seen[parsed.pathname]) continue
      seen[parsed.pathname] = true
      out.push(parsed.pathname)
    }
    return out
  }

  /** Caches every missing asset. Never rejects; failures are counted. */
  function precacheAssets(cacheStorage, cacheName, urls, origin, fetchImpl) {
    var list = sanitizeAssetUrls(urls, origin)
    var result = { cached: 0, skipped: 0, failed: 0 }
    return cacheStorage.open(cacheName).then(function (cache) {
      return list.reduce(function (chain, url) {
        return chain.then(function () {
          return cache.match(url).then(function (hit) {
            if (hit) { result.skipped += 1; return null }
            return fetchImpl(url).then(function (response) {
              if (!response || !response.ok) { result.failed += 1; return null }
              return cache.put(url, response.clone()).then(function () { result.cached += 1 })
            })
          }).catch(function () { result.failed += 1 })
        })
      }, Promise.resolve())
    }).then(function () { return result }, function () {
      result.failed += list.length
      return result
    })
  }

  /**
   * Rebuilds a response from its body so it is not flagged as redirected: a
   * redirected response cannot be served for a navigation request.
   */
  function cleanResponse(response) {
    return response.blob().then(function (body) {
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    })
  }

  /** Evicts the oldest /assets/ entries beyond `max` (cache keys are in insertion order). Never rejects. */
  function trimAssetCache(cacheStorage, cacheName, max) {
    return cacheStorage.open(cacheName).then(function (cache) {
      return cache.keys().then(function (requests) {
        var assets = requests.filter(function (r) {
          try { return new URL(r.url).pathname.indexOf(ASSET_PREFIX) === 0 } catch (e) { return false }
        })
        var doomed = assets.slice(0, Math.max(0, assets.length - max))
        return Promise.all(doomed.map(function (r) { return cache.delete(r) })).then(function () {
          return { evicted: doomed.length }
        })
      })
    }).catch(function () { return { evicted: 0 } })
  }

  return {
    sanitizeAssetUrls: sanitizeAssetUrls,
    precacheAssets: precacheAssets,
    cleanResponse: cleanResponse,
    trimAssetCache: trimAssetCache,
  }
})
