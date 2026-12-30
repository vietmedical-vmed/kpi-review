import { useEffect, useLayoutEffect, useRef } from 'react'
import { GRADE_COLORS, STAGE_COLORS, STAGE_LABELS } from '../lib/constants'

export function Field({ label, children, className = '' }) {
  return (
    <div className={className}>
      <label className="mb-1 block text-xs font-medium text-slate-600">{label}</label>
      {children}
    </div>
  )
}

export function StageBadge({ stage }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${STAGE_COLORS[stage]}`}>
      {STAGE_LABELS[stage]}
    </span>
  )
}

export function GradeBadge({ grade, score }) {
  if (!grade) return <span className="text-xs text-slate-400">—</span>
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${GRADE_COLORS[grade]}`}>
      {score !== undefined && score !== null ? `${score}% · ` : ''}
      {grade}
    </span>
  )
}

export function Alert({ kind = 'error', children }) {
  if (!children) return null
  const cls = {
    error: 'bg-red-50 text-red-700',
    success: 'bg-green-50 text-green-700',
    info: 'bg-blue-50 text-blue-700',
    warn: 'bg-amber-50 text-amber-800',
  }[kind]
  return <div className={`mb-4 rounded-md px-4 py-3 text-sm ${cls}`}>{children}</div>
}

export const pct = (v) => (v === null || v === undefined || v === '' ? '—' : `${v}%`)

// Chọn người duyệt (N+1): nhóm quản lý lên trước
export function ApproverSelect({ value, onChange, users, managerSet, me, className = 'input', emptyLabel = '— Chọn người duyệt —' }) {
  const managers = users.filter((u) => managerSet.has(u.username))
  const others = users.filter((u) => !managerSet.has(u.username))
  const label = (u) => `${u.ho_va_ten || u.username} (${u.username})${u.username === me ? ' — tôi' : ''}`
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)} className={className}>
      <option value="">{emptyLabel}</option>
      {managers.length > 0 && (
        <optgroup label="Quản lý">
          {managers.map((u) => (
            <option key={u.username} value={u.username}>
              {label(u)}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label={managers.length ? 'Khác' : 'Tất cả'}>
        {others.map((u) => (
          <option key={u.username} value={u.username}>
            {label(u)}
          </option>
        ))}
      </optgroup>
    </select>
  )
}

// Textarea tự giãn theo nội dung: không bị cắt, không cần cuộn trong ô
export function AutoTextarea({
  value,
  onChange,
  minRows = 1,
  className = 'block h-full w-full resize-none overflow-hidden rounded border border-slate-300 px-1.5 py-1 text-xs leading-5',
  ...rest
}) {
  const ref = useRef(null)
  const fit = () => {
    const el = ref.current
    if (!el) return
    // Đo chiều cao nội dung thật (bỏ kéo giãn), rồi trả lại cho CSS (h-full / flex-1)
    el.style.minHeight = '0'
    el.style.height = 'auto'
    el.style.minHeight = `${el.scrollHeight + 2}px`
    el.style.height = ''
  }
  useLayoutEffect(fit, [value])
  useEffect(() => {
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  return (
    <textarea
      ref={ref}
      value={value}
      rows={minRows}
      onChange={(e) => onChange(e.target.value)}
      className={className}
      {...rest}
    />
  )
}
