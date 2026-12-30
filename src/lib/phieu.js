// Tính điểm, kiểm tra và lưu 1 phiếu — dùng chung cho trang Chi tiết và Chế độ duyệt.
import { supabase } from './supabase'
import { gradeOf, round2 } from './constants'

let tempId = 0
export const emptyRow = () => ({
  id: `tmp-${tempId++}`,
  _new: true,
  category: 'Khác',
  name: '',
  target: '',
  measure_method: '',
  weight: '',
  reference_doc: '',
  self_result: '',
  manager_result: '',
})

const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v))
export const coeff = (w, r) => round2(((Number(w) || 0) * (Number(r) || 0)) / 100)

export function tongPhieu(rows) {
  const weight = round2(rows.reduce((s, r) => s + (Number(r.weight) || 0), 0))
  const self = round2(rows.reduce((s, r) => s + coeff(r.weight, r.self_result), 0))
  const manager = round2(rows.reduce((s, r) => s + coeff(r.weight, r.manager_result), 0))
  const final = manager === 0 ? self : manager
  const hasAny = self > 0 || manager > 0
  return { weight, weightOk: Math.abs(weight - 100) <= 0.01, self, manager, final, grade: hasAny ? gradeOf(final) : null }
}

// Lý do chưa lưu / duyệt được, null = hợp lệ
export function loiPhieu(ev, employeeName, rows) {
  if (!ev.username && !employeeName.trim()) return 'Chưa có tên nhân viên.'
  if (!rows.length) return 'Phiếu chưa có mục tiêu nào.'
  if (rows.some((r) => !String(r.name || '').trim())) return 'Có dòng chưa nhập Tên mục tiêu.'
  for (const r of rows)
    for (const [k, label] of [['weight', 'Trọng số'], ['self_result', 'KQ của N'], ['manager_result', 'KQ của N+1']]) {
      const v = num(r[k])
      if (v !== null && (Number.isNaN(v) || v < 0 || v > 100)) return `${label} phải trong 0–100%.`
    }
  const t = tongPhieu(rows)
  if (!t.weightOk) return `Tổng trọng số phải bằng 100% (đang ${t.weight}%).`
  return null
}

// Mục tiêu và phiếu ghi trong 1 giao dịch: lỗi giữa chừng thì phiếu còn nguyên.
// Phiếu đã đổi từ lúc mở (updated_at khác) thì database từ chối.
export async function luuPhieu(ev, rows, removed, upd) {
  const t = tongPhieu(rows)
  const { error } = await supabase.rpc('luu_phieu', {
    p_id: ev.id,
    p_mo_luc: ev.updated_at,
    p_phieu: { self_total: t.self, manager_total: t.manager, ...upd },
    p_muc_tieu: rows.map((r) => ({
      id: r._new ? null : r.id,
      category: r.category || 'Khác',
      name: r.name,
      target: r.target,
      measure_method: r.measure_method,
      weight: num(r.weight) ?? 0,
      reference_doc: r.reference_doc,
      self_result: num(r.self_result) ?? 0,
      manager_result: num(r.manager_result),
    })),
    p_xoa: removed,
  })
  if (error) throw error
}

// Mở lại đăng ký để sửa mục tiêu. Giờ và người duyệt do database ghi / xoá.
export async function boDuyetDangKy(id) {
  const { data, error } = await supabase.from('evaluations').update({ registration_approved_at: null }).eq('id', id).select('id')
  if (error) throw error
  if (!data.length) throw new Error('bạn không có quyền sửa phiếu này')
}

export function loiLuu(e) {
  const msg = e.message || String(e)
  return /duplicate|uq_eval/i.test(msg)
    ? 'Đã có phiếu khác cùng tên nhân viên, kỳ và người duyệt.'
    : 'Không lưu được: ' + msg
}
