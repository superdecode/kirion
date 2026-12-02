import { Fragment, useMemo } from 'react'
import { useI18nStore } from '../stores/i18nStore'
import { errorText, fill, previewCellValue } from './importFlow'

// Un archivo de 5000 filas puede dar miles de registros y errores.
const MAX_VISIBLE_GROUPS = 200
const MAX_VISIBLE_ERRORS = 20

function GroupErrors({ errors, rowsByNumber, errorKeys, t }) {
  const hidden = errors.length - MAX_VISIBLE_ERRORS
  return (
    <ul className="space-y-0.5 text-[11px] text-danger-700">
      {errors.slice(0, MAX_VISIBLE_ERRORS).map(({ row, field, code }, index) => {
        const value = field ? rowsByNumber.get(row)?.[field] : ''
        return (
          <li key={`${row}-${field}-${code}-${index}`} className="break-words">
            <span className="font-semibold">{fill(t('import.rowLabel'), { row })}</span>
            {field && <span className="font-mono">{` · ${field}`}</span>}
            {value && <span className="font-mono text-warm-500">{` (${value})`}</span>}
            {`: ${errorText(t, code, errorKeys)}`}
          </li>
        )
      })}
      {hidden > 0 && <li className="font-semibold">{fill(t('import.more'), { count: hidden })}</li>}
    </ul>
  )
}

/**
 * Registros resultantes de agrupar el archivo, con sus errores por fila.
 * Las columnas propias del modulo salen de `definition.previewColumns`, con el
 * valor de la primera fila de cada grupo o el de su `getValue(group, firstRow)`.
 */
export default function ImportPreviewTable({ definition, groups, rows }) {
  const t = useI18nStore((s) => s.t)
  const rowsByNumber = useMemo(() => new Map(rows.map((row) => [row.row, row])), [rows])
  const visible = useMemo(() => [
    ...groups.filter((group) => !group.valid),
    ...groups.filter((group) => group.valid),
  ].slice(0, MAX_VISIBLE_GROUPS), [groups])
  const previewColumns = definition.previewColumns ?? []
  const columnCount = previewColumns.length + 3

  return (
    <div className="space-y-2">
      <div className="border border-warm-100 rounded-2xl overflow-hidden">
        <div className="overflow-auto max-h-[20rem] scrollbar-thin">
          <table className="w-full text-xs">
            <thead className="bg-warm-50 sticky top-0 z-[5] border-b border-warm-100">
              <tr>
                <th className="table-header">{t('import.col.reference')}</th>
                <th className="table-header">{t('import.col.rows')}</th>
                {previewColumns.map(({ key, labelKey }) => (
                  <th key={key} className="table-header">{t(labelKey)}</th>
                ))}
                <th className="table-header">{t('import.col.status')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-warm-50">
              {visible.map((group) => {
                const first = rowsByNumber.get(group.rowNumbers[0])
                return (
                  <Fragment key={group.key}>
                    <tr className={group.valid ? '' : 'bg-danger-50/30'}>
                      <td className="px-4 py-2.5 text-xs text-warm-700 font-medium break-words">
                        {group.reference || <span className="text-warm-400">{t('import.noReference')}</span>}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-warm-700">{group.rowNumbers.length}</td>
                      {previewColumns.map((column) => (
                        <td key={column.key} className="px-4 py-2.5 text-xs text-warm-700 font-medium break-all">
                          {previewCellValue(column, group, first)}
                        </td>
                      ))}
                      <td className="px-4 py-2.5">
                        <span className={`badge text-[11px] font-semibold ${
                          group.valid ? 'bg-success-100 text-success-700' : 'bg-danger-100 text-danger-700'
                        }`}>
                          {group.valid ? t('import.status.valid') : t('import.status.rejected')}
                        </span>
                      </td>
                    </tr>
                    {!group.valid && (
                      <tr className="bg-danger-50/30">
                        <td colSpan={columnCount} className="px-4 pb-2.5">
                          <GroupErrors errors={group.errors} rowsByNumber={rowsByNumber}
                            errorKeys={definition.errorKeys} t={t} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
      {groups.length > visible.length && (
        <p className="text-xs text-warm-500">
          {fill(t('import.table.truncated'), { shown: visible.length, total: groups.length })}
        </p>
      )}
    </div>
  )
}
