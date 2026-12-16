import { buildPickList, NO_LOCATION } from './waves'

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const STYLE = `
*{box-sizing:border-box}
body{font-family:Arial,'PingFang SC','Microsoft YaHei',sans-serif;font-size:11px;color:#111;margin:0;padding:12px}
@page{size:A4 portrait;margin:12mm}
section{page-break-after:always}
section:last-child{page-break-after:auto}
h1{font-size:17px;margin:0 0 4px}
h2{font-size:13px;margin:14px 0 4px}
.meta{font-size:12px;margin-bottom:8px}
.note{border:2px solid #111;padding:6px 10px;font-weight:700;font-size:13px;margin-bottom:8px}
table{width:100%;border-collapse:collapse}
thead{display:table-header-group}
tr{page-break-inside:avoid}
th,td{border:1px solid #999;padding:4px 8px;text-align:left}
th{background:#eee;font-size:10px}
.n{text-align:center;font-weight:700}
.loc{font-family:'Courier New',monospace;font-weight:700;font-size:13px}
.code{font-family:'Courier New',monospace}
.check{width:34px}
`

const table = (heads, body) =>
  `<table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>`

function waveSections(wave, locations, printedAt) {
  const { summary, rows } = buildPickList(wave, locations)
  const meta = `<div class="meta">
    <strong>${esc(wave.waveNumber)}</strong> · Destino 目的地: <strong>${esc(wave.destination)}</strong><br>
    Surtidor 拣货员: <strong>${esc(wave.surtidorNombre || '________________')}</strong> · ${esc(printedAt)}<br>
    Órdenes 订单: <strong>${summary.length}</strong> · Cajas 箱数: <strong>${rows.length}</strong></div>`

  const mixed = new Set(summary.map((o) => o.destination)).size > 1
  const summaryBody = summary.map((o) =>
    `<tr><td class="n">${o.seq}</td><td class="code">${esc(o.obc)}</td>${mixed ? `<td>${esc(o.destination)}</td>` : ''}<td class="n">${o.boxCount}</td></tr>`).join('')
  const listBody = rows.map((r) =>
    `<tr><td class="loc">${esc(r.location === NO_LOCATION ? 'SIN UBICACIÓN 无库位' : r.location)}</td>`
    + `<td class="n">${r.seq}</td><td class="code">${esc(r.obc)}</td><td class="code">${esc(r.code)}</td><td class="check"></td></tr>`).join('')

  return `<section><h1>Surtido consolidado 合并拣货 — Resumen 汇总</h1>${meta}
    <div class="note">Todo va en UNA sola tarima. No armar tarimas separadas. 全部放在同一个托盘，不要分开打托。</div>
    ${table(['N.º 序号', 'Orden 订单号', ...(mixed ? ['Destino 目的地'] : []), 'Cajas 箱数'], summaryBody)}</section>
    <section><h1>Lista de surtido 拣货清单</h1>${meta}
    ${table(['Ubicación 库位', 'N.º 序号', 'Orden 订单号', 'Caja 箱号', '✓'], listBody)}</section>`
}

export function buildWaveReportHtml(waves, locations, printedAt = new Date().toLocaleString('es-MX')) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Surtido consolidado 合并拣货</title>`
    + `<style>${STYLE}</style></head><body>${waves.map((w) => waveSections(w, locations, printedAt)).join('')}</body></html>`
}

/** Sheet of the orders set aside because a box has no location. */
export function buildReviewReportHtml(unlocated, printedAt = new Date().toLocaleString('es-MX')) {
  const body = unlocated.map((o) =>
    `<tr><td class="code">${esc(o.obc)}</td><td>${esc(o.destination)}</td><td class="code">${o.missing.map(esc).join('<br>')}</td><td class="check"></td></tr>`).join('')
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Revisión sin ubicación 无库位复核</title><style>${STYLE}</style></head><body>`
    + `<section><h1>Órdenes apartadas sin ubicación 无库位待复核订单</h1><div class="meta">${unlocated.length} órdenes 订单 · ${esc(printedAt)}</div>`
    + table(['Orden 订单号', 'Destino 目的地', 'Cajas sin ubicación 无库位箱号', '✓'], body)
    + '</section></body></html>'
}
