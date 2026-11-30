// DANH MỤC NHÂN VIÊN — Miền / Team / Vị trí / Người duyệt / Trạng thái theo họ tên.
// Khoá = họ tên chuẩn hoá (normalizeName), khớp evaluations.employee_key.
// Admin cập nhật bằng file Excel: 1 sheet, mỗi dòng 1 người, dòng tiêu đề:
//   Họ và tên | Miền | Team | Vị trí | Người duyệt (N+1) | Trạng thái
import { supabase } from './supabase'
import { normalizeName } from './constants'
import { cellText } from './excel'

export const DIRECTORY_COLUMNS = ['Họ và tên', 'Miền', 'Team', 'Vị trí', 'Người duyệt (N+1)', 'Trạng thái']
export const STATUS_ACTIVE = 'Đang làm'
export const STATUS_LEFT = 'Nghỉ'

/** Map employee_key -> dòng danh mục. Bảng chưa tạo (chưa chạy migration) -> Map rỗng. */
export async function loadDirectory() {
  const { data, error } = await supabase.from('kpi_employees').select('*').order('ho_va_ten')
  if (error) return new Map()
  return new Map((data || []).map((e) => [e.employee_key, e]))
}

// Thông tin tổ chức của 1 phiếu
export function orgOf(dir, ev) {
  const key = ev?.employee_key || normalizeName(ev?.employee_name)
  return (key && dir.get(key)) || null
}

async function loadExcelJS() {
  return (await import('exceljs')).default
}

// Tiêu đề cột -> trường
function columnField(text) {
  const h = normalizeName(text)
  if (!h) return null
  if (/^(ho va ten|ho ten|ten nhan vien|nhan vien)\b/.test(h)) return 'name'
  if (/^ma nv|^ma nhan vien/.test(h)) return 'code'
  if (/^mien\b|^vung\b|^khu vuc\b/.test(h)) return 'mien'
  if (/^team\b|^nhom\b|^to\b|^doi\b/.test(h)) return 'team'
  if (/^vi tri\b|^chuc danh\b|^chuc vu\b/.test(h)) return 'vi_tri'
  if (/nguoi duyet|n\+1|quan ly/.test(h)) return 'approver'
  if (/^trang thai\b|^tinh trang\b/.test(h)) return 'status'
  return null
}

/**
 * Tìm người duyệt từ chuỗi trong file: username, "Họ tên (username)" hoặc họ tên.
 * Trả { username } hoặc { error }.
 */
export function resolveApprover(raw, users) {
  const s = String(raw || '').trim()
  if (!s) return { username: null }
  const inParen = s.match(/\(([^()]+)\)\s*$/)?.[1]?.trim().toLowerCase()
  const lower = s.toLowerCase()
  const byUn = users.find((u) => u.username.toLowerCase() === (inParen || lower))
  if (byUn) return { username: byUn.username }
  const key = normalizeName(s.replace(/\s*\([^()]*\)\s*$/, ''))
  const byName = users.filter((u) => normalizeName(u.ho_va_ten) === key)
  if (byName.length === 1) return { username: byName[0].username }
  if (byName.length > 1) return { error: `"${s}" trùng tên nhiều tài khoản — ghi username` }
  return { error: `không tìm thấy tài khoản "${s}"` }
}

/**
 * Đọc file danh mục. Trả { rows, error }.
 * rows: [{ excelRow, name, key, mien, team, vi_tri, approverRaw, active }]
 */
export async function parseDirectoryFile(file) {
  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(await file.arrayBuffer())
  } catch {
    return { rows: [], error: 'Không đọc được file. Hãy lưu dưới dạng .xlsx rồi thử lại.' }
  }
  for (const ws of wb.worksheets) {
    if (ws.state && ws.state !== 'visible') continue
    for (let r = 1; r <= Math.min(10, ws.rowCount); r++) {
      const cols = {}
      ws.getRow(r).eachCell({ includeEmpty: false }, (cell, c) => {
        const f = columnField(cellText(cell))
        if (f && !cols[f]) cols[f] = c
      })
      if (!cols.name) continue
      const rows = []
      for (let i = r + 1; i <= ws.rowCount; i++) {
        const row = ws.getRow(i)
        const get = (k) => (cols[k] ? cellText(row.getCell(cols[k])) : '')
        const name = get('name').replace(/\s+/g, ' ').trim()
        const rest = ['mien', 'team', 'vi_tri', 'approver', 'status'].map(get)
        if (!name && rest.every((x) => !x)) continue
        const status = normalizeName(get('status'))
        rows.push({
          excelRow: i,
          name,
          key: normalizeName(name),
          mien: get('mien'),
          team: get('team'),
          vi_tri: get('vi_tri'),
          approverRaw: get('approver'),
          active: !/^(nghi|da nghi|thoi viec|inactive)/.test(status),
        })
      }
      return { rows, error: rows.length ? null : `Sheet "${ws.name}" chưa có dòng nhân viên nào.` }
    }
  }
  return { rows: [], error: 'Không thấy dòng tiêu đề có cột "Họ và tên".' }
}

/**
 * Tạo file mẫu danh mục, điền sẵn các người đã có.
 * people: [{ ho_va_ten, mien, team, vi_tri, manager_username, active }]
 * approvers: [{ username, ho_va_ten }] — nguồn dropdown Người duyệt
 */
export async function buildDirectoryTemplate({ people, approvers }) {
  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  wb.creator = 'KPI Review'
  const ws = wb.addWorksheet('Nhân viên', { views: [{ state: 'frozen', ySplit: 1 }] })
  const widths = [28, 10, 18, 22, 26, 12]
  const thin = { style: 'thin', color: { argb: 'FFB7C4D4' } }
  const border = { top: thin, left: thin, bottom: thin, right: thin }
  DIRECTORY_COLUMNS.forEach((h, i) => {
    const c = ws.getCell(1, i + 1)
    c.value = h
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } }
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    c.border = border
    ws.getColumn(i + 1).width = widths[i]
  })
  ws.getRow(1).height = 22

  if (approvers.length) {
    const ref = wb.addWorksheet('_NguoiDuyet')
    approvers.forEach((u, i) => (ref.getCell(i + 1, 1).value = u.username))
    ref.state = 'veryHidden'
  }
  const n = Math.max(people.length + 50, 100)
  for (let i = 0; i < n; i++) {
    const r = i + 2
    const p = people[i]
    if (p) {
      ws.getRow(r).values = [
        p.ho_va_ten,
        p.mien || null,
        p.team || null,
        p.vi_tri || null,
        p.manager_username || null,
        p.active === false ? STATUS_LEFT : STATUS_ACTIVE,
      ]
    }
    for (let c = 1; c <= DIRECTORY_COLUMNS.length; c++) ws.getCell(r, c).border = border
    ws.getCell(r, 2).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"MB,MT,MN"'],
      showErrorMessage: true,
      errorStyle: 'warning',
      error: 'Gợi ý: MB / MT / MN. Bấm Yes để giữ giá trị khác.',
    }
    if (approvers.length)
      ws.getCell(r, 5).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [`=_NguoiDuyet!$A$1:$A$${approvers.length}`],
        showErrorMessage: true,
        errorStyle: 'warning',
        error: 'Username chưa có trong danh sách. Bấm Yes để giữ.',
      }
    ws.getCell(r, 6).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`"${STATUS_ACTIVE},${STATUS_LEFT}"`],
      showErrorMessage: true,
      errorStyle: 'stop',
      error: `Chọn "${STATUS_ACTIVE}" hoặc "${STATUS_LEFT}".`,
    }
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: DIRECTORY_COLUMNS.length } }

  const guide = wb.addWorksheet('Hướng dẫn')
  guide.getColumn(1).width = 110
  ;[
    'Mỗi dòng ở sheet "Nhân viên" là 1 người. Chỉ cột "Họ và tên" bắt buộc.',
    'Họ và tên phải trùng tên trên phiếu KPI (tên sheet / ô NHÂN VIÊN). App so khớp không phân biệt dấu, hoa/thường.',
    'Miền: MB / MT / MN (hoặc tên khác, miễn ghi thống nhất). Team, Vị trí: ghi tự do nhưng thống nhất để gom nhóm đúng.',
    'Người duyệt (N+1): username tài khoản. Để trống = người duyệt mặc định (Quản lý Khối Ngoại khoa).',
    'Trạng thái: "Đang làm" hoặc "Nghỉ". Người nghỉ không bị tính là thiếu phiếu ở các kỳ sau.',
    'Upload chỉ cập nhật/thêm người có trong file; người không có trong file giữ nguyên.',
  ].forEach((t, i) => (guide.getCell(i + 1, 1).value = `${i + 1}. ${t}`))

  const buffer = await wb.xlsx.writeBuffer()
  return new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

/**
 * Phiếu "Chờ duyệt" có người duyệt khác người duyệt trong danh mục.
 * evals: [{ id, employee_key, manager_username, status, username }]
 */
export function approverMismatches(dir, evals) {
  return evals.filter((e) => {
    if (e.username || e.status === 'approved' || !e.employee_key) return false
    const m = dir.get(e.employee_key)?.manager_username
    return !!m && m !== e.manager_username
  })
}

/**
 * Đồng bộ người duyệt từ danh mục sang các phiếu CHƯA DUYỆT của người đó
 * (phiếu đã duyệt giữ nguyên người đã duyệt). Chỉ admin chạy được (RLS).
 * keys: giới hạn theo employee_key (bỏ trống = tất cả người có người duyệt trong danh mục).
 * Trả { updated, failed: [chuỗi lỗi] }.
 */
export async function syncApprovers(dir, keys = null) {
  const byMgr = new Map()
  for (const d of dir.values()) {
    if (!d.manager_username || (keys && !keys.includes(d.employee_key))) continue
    if (!byMgr.has(d.manager_username)) byMgr.set(d.manager_username, [])
    byMgr.get(d.manager_username).push(d.employee_key)
  }
  let updated = 0
  const failed = []
  for (const [mgr, ks] of byMgr) {
    for (let i = 0; i < ks.length; i += 100) {
      const { data, error } = await supabase
        .from('evaluations')
        .update({ manager_username: mgr })
        .is('username', null)
        .in('employee_key', ks.slice(i, i + 100))
        .neq('status', 'approved')
        .neq('manager_username', mgr)
        .select('id')
      if (error) failed.push(`${mgr}: ${error.message}`)
      else updated += data?.length || 0
    }
  }
  return { updated, failed }
}
