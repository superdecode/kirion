const TONES = {
  neutral: 'bg-warm-50 text-warm-700 border-warm-200',
  success: 'bg-success-50 text-success-700 border-success-200',
  danger: 'bg-danger-50 text-danger-700 border-danger-200',
}

/** @param {{items: {label: string, value: number, tone: keyof typeof TONES}[]}} props */
export default function ImportStats({ items }) {
  return (
    <div className="grid grid-cols-3 gap-2 sm:gap-3">
      {items.map(({ label, value, tone }) => (
        <div key={label} className={`rounded-2xl border p-3 text-center ${TONES[tone]}`}>
          <p className="text-2xl font-bold leading-none tabular-nums">{value}</p>
          <p className="text-[10px] font-bold uppercase tracking-wide mt-1.5">{label}</p>
        </div>
      ))}
    </div>
  )
}
