// NHẬP KPI — bước 1 của luồng chính (chỉ người được cấp quyền nhập + admin).
//   1. Chọn file (1 người/file theo mẫu chuẩn, hoặc file cả đội mỗi sheet 1 người).
//   2. Xem trước: tên lấy từ file (sửa tay được, có gợi ý khi gõ sai), kỳ, người
//      duyệt, số liệu, lỗi. Phiếu KHÔNG gắn tài khoản.
//   3. Xác nhận -> ghi vào hệ thống ở trạng thái "Chờ duyệt", lưu kèm file gốc để
//      xuất lại đúng biểu mẫu. Người nhập còn sửa được tới khi N+1/admin duyệt.
//      Phiếu đã duyệt đăng ký: chỉ ghi kết quả, mục tiêu giữ theo bản đã duyệt.
// Hoặc "Nhập trực tiếp": tạo phiếu trống (có thể chép mục tiêu kỳ gần nhất) rồi
// mở trang chi tiết phiếu để điền mục tiêu & kết quả ngay trên giao diện.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { docHet } from '../lib/docHet'
import { useAuth } from '../context/AuthContext'
import {
  DEFAULT_APPROVER,
  evalPermissions,
  formatPeriod,
  gradeOf,
  isApproved,
  isRegApproved,
  normalizeName,
  STAGE_LABELS,
  stageOf,
} from '../lib/constants'
import {
  buildStandardWorkbook,
  downloadBlob,
  fileToBase64,
  parseWorkbookFile,
  standardFileName,
} from '../lib/excel'
import { defaultPeriod, isPeriodAllowed, loadPeriods } from '../lib/periods'
import { editDistance, loadPeople, userLabel } from '../lib/people'
import { loadDirectory } from '../lib/employees'
import { docMucTieu } from '../lib/objectives'
import { ghepKetQua } from '../lib/dangKy'
import { Alert, ApproverSelect, Field, GradeBadge, StageBadge, pct } from '../components/ui'
import Spinner from '../components/Spinner'

const MAX_STORE_BYTES = 8 * 1024 * 1024 // file lớn hơn không lưu bản gốc (xuất theo mẫu chuẩn)
let seq = 0

// Người duyệt thực tế của 1 dòng: không chọn thì là người duyệt mặc định
// Trạng thái sau khi nhập: file có KQ của N+1 -> Đã duyệt, ngược lại Chờ duyệt
const statusAfterImport = (parsed) => (parsed.hasManagerResults ? 'approved' : 'submitted')
const stageAfterImport = (parsed, totals, ev) =>
  stageOf({
    status: statusAfterImport(parsed),
    self_total: totals.self,
    manager_total: totals.manager,
    registration_approved_at: ev?.registration_approved_at,
  })

// Người duyệt: chọn tay > người duyệt trong Danh mục nhân viên > mặc định (QL Khối Ngoại khoa)
const approverOf = (it, dir) =>
  it.approver || dir?.get(normalizeName(it.employeeName))?.manager_username || DEFAULT_APPROVER

// Khoá họ tên của 1 phiếu. Phiếu cũ gắn tài khoản (nhập trước khi bỏ gắn TK) chưa có
// employee_key -> chuẩn hoá từ employee_name, để nhập lại vẫn khớp đúng phiếu cũ.
const rowKey = (e) => e.employee_key || normalizeName(e.employee_name)

// Phiếu sẽ được cập nhật khi nhập lại: ưu tiên phiếu không TK cùng người duyệt,
// rồi phiếu không TK bất kỳ, cuối cùng phiếu cũ gắn tài khoản.
function pickExisting(list, key, approverUn) {
  const c = (list || []).filter((e) => rowKey(e) === key)
  return (
    c.find((e) => !e.username && e.manager_username === approverUn) ||
    c.find((e) => !e.username) ||
    c[0] ||
    null
  )
}

// Mọi phiếu của 1 kỳ có thể trùng các tên đã cho (không TK theo employee_key + phiếu cũ gắn TK)
async function findCandidates(period, keys, columns = '*') {
  const [a, b] = await Promise.all([
    supabase.from('evaluations').select(columns).eq('period', period).is('username', null).in('employee_key', keys),
    supabase
      .from('evaluations')
      .select(columns)
      .eq('period', period)
      .not('username', 'is', null)
      .not('employee_name', 'is', null),
  ])
  if (a.error) throw a.error
  if (b.error) throw b.error
  const set = new Set(keys)
  return [...(a.data || []), ...(b.data || []).filter((e) => set.has(rowKey(e)))]
}

// Tên nhân viên lấy từ file:
//   file cả đội  -> tên sheet (quy định: tên sheet là họ tên)
//   file 1 người -> ô NHÂN VIÊN > phần đầu tên file
function nameFromFile(parsed) {
  if (parsed.sheetName && parsed.personName) return { name: parsed.personName, from: 'Tên sheet' }
  const cell = (parsed.identity?.person || '').replace(/\s*\([^()]*\)\s*$/, '').trim()
  if (cell) return { name: cell, from: 'Ô NHÂN VIÊN trong file' }
  const fn = (parsed.personName || '').trim()
  const looksLikeName =
    fn && !/\d/.test(fn) && !/kpi|danh gia|dang ky|dang ki|template|mau/.test(normalizeName(fn))
  if (looksLikeName) return { name: fn, from: parsed.sheetName ? 'Tên sheet' : 'Tên file' }
  return { name: '', from: null }
}

export default function ImportKpi() {
  const { username, isAdmin, canUpload, canReviewAll } = useAuth()
  const fileRef = useRef(null)
  const filesRef = useRef(new Map()) // fileKey -> File

  const [loading, setLoading] = useState(true)
  const [periods, setPeriods] = useState([])
  const [period, setPeriod] = useState('')
  const [people, setPeople] = useState({ users: [], userMap: new Map(), managerSet: new Set() })
  const [dir, setDir] = useState(new Map()) // danh mục nhân viên (người duyệt mặc định theo tên)
  const [approver, setApprover] = useState('')
  const [known, setKnown] = useState(new Map()) // employee_key -> { name, period }
  const [items, setItems] = useState([])
  const [existing, setExisting] = useState({}) // "key|period" -> [evaluation]
  const [expanded, setExpanded] = useState(null)
  const [notes, setNotes] = useState([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [mode, setMode] = useState('file') // file | manual

  async function loadKnown() {
    const data = await docHet(() =>
      supabase
        .from('evaluations')
        .select('employee_key, employee_name, period')
        .not('employee_name', 'is', null)
        .order('period', { ascending: false })
        .order('id')
    ).catch((e) => {
      setError('Không tải được tên nhân viên đã có phiếu: ' + (e.message || e))
      return []
    })
    const m = new Map()
    for (const e of data) {
      const k = rowKey(e)
      if (k && !m.has(k)) m.set(k, { name: e.employee_name, period: e.period })
    }
    return m
  }

  useEffect(() => {
    ;(async () => {
      const [ps, pp, kn, d] = await Promise.all([loadPeriods(), loadPeople(), loadKnown(), loadDirectory()])
      setDir(d)
      setPeriods(ps)
      setPeriod(defaultPeriod(ps))
      setPeople(pp)
      setKnown(kn)
      setApprover('') // tự động theo danh mục
      setLoading(false)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const periodMap = useMemo(() => new Map(periods.map((p) => [p.period, p])), [periods])
  const knownList = useMemo(() => [...known.entries()].map(([key, v]) => ({ key, ...v })), [known])

  // ------------------------------------------------- ĐỌC FILE
  async function handleFiles(fileList) {
    const files = [...(fileList || [])].filter((f) => /\.xlsx$/i.test(f.name))
    if (!files.length) return
    setError('')
    setResult(null)
    setBusy('parse')
    try {
      const added = []
      const nn = []
      for (const f of files) {
        const fileKey = `f${++seq}`
        filesRef.current.set(fileKey, f)
        const { entries, skipped, templates } = await parseWorkbookFile(f)
        if (skipped.length)
          nn.push(`${f.name}: bỏ qua ${skipped.length} sheet không có bảng mục tiêu — ${skipped.join(', ')}`)
        if (templates.length)
          nn.push(
            `${f.name}: bỏ qua ${templates.length} sheet mẫu — ${templates.join(', ')}. ` +
              'Nếu đây là phiếu của 1 người, đổi tên sheet thành họ tên rồi chọn lại file.'
          )
        for (const parsed of entries) {
          const who = nameFromFile(parsed)
          added.push({
            id: ++seq,
            fileKey,
            parsed,
            employeeName: who.name,
            nameFrom: who.from,
            period: parsed.period || period,
            approver,
          })
        }
      }
      setItems((prev) => [...prev, ...added])
      setNotes(nn)
    } catch (err) {
      setError('Không đọc được file: ' + (err.message || err))
    } finally {
      setBusy('')
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  // Phiếu đã có trên hệ thống cho các cặp (tên, kỳ) trong danh sách
  useEffect(() => {
    const list = items.filter((it) => it.employeeName?.trim() && it.period)
    if (!list.length) return
    let cancelled = false
    ;(async () => {
      const next = {}
      const byPeriod = {}
      for (const it of list) (byPeriod[it.period] ||= new Set()).add(normalizeName(it.employeeName))
      for (const [p, keys] of Object.entries(byPeriod)) {
        const data = await findCandidates(
          p,
          [...keys],
          'id, employee_key, employee_name, manager_username, imported_by, username, period, status, self_total, manager_total, registration_approved_at'
        )
        // Đăng ký đã duyệt: cần mục tiêu đã duyệt để ghép kết quả trong file
        const daDuyet = data.filter(isRegApproved)
        const mucTieu = daDuyet.length ? await docMucTieu(daDuyet.map((ev) => ev.id)) : []
        for (const ev of daDuyet) ev.mucTieu = mucTieu.filter((o) => o.evaluation_id === ev.id)
        for (const ev of data) (next[`${rowKey(ev)}|${p}`] ||= []).push(ev)
      }
      if (!cancelled) setExisting(next)
    })()
    return () => {
      cancelled = true
    }
  }, [items])

  // Phiếu hiện có sẽ bị cập nhật: ưu tiên phiếu cùng người duyệt
  function existingOf(it, map = existing) {
    const key = normalizeName(it.employeeName)
    return pickExisting(map[`${key}|${it.period}`], key, approverOf(it, dir))
  }

  // Phiếu đã duyệt đăng ký: ghép kết quả trong file vào mục tiêu đã duyệt (null = nhập bình thường)
  function lockOf(it, ev = existingOf(it)) {
    return isRegApproved(ev) && !it.parsed.fatal ? ghepKetQua(ev.mucTieu, it.parsed) : null
  }

  function updateItem(id, changes) {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...changes } : it)))
  }

  function changeApprover(un) {
    setApprover(un)
    setItems((prev) => prev.map((it) => ({ ...it, approver: un })))
  }

  // Kiểm tra tên: đã có trong hệ thống, hay gợi ý tên gần giống
  function nameCheck(it) {
    const key = normalizeName(it.employeeName)
    if (!key) return null
    const hit = known.get(key)
    if (hit) return { ok: true, text: `Đã có trong hệ thống (gần nhất ${formatPeriod(hit.period)})` }
    const near = knownList
      .map((k) => ({ ...k, d: editDistance(key, k.key) }))
      .filter((k) => k.d > 0 && k.d <= Math.max(2, Math.floor(key.length / 8)))
      .sort((a, b) => a.d - b.d)[0]
    return { ok: false, text: 'Nhân viên mới', suggest: near?.name }
  }

  function blockers(it) {
    const p = it.parsed
    if (p.fatal) return [p.fatal]
    const out = [...p.errors]
    if (!it.employeeName?.trim()) out.push('Chưa có tên nhân viên — điền ô NHÂN VIÊN trong file hoặc nhập tay.')
    if (!it.period) out.push('Chưa xác định kỳ đánh giá.')
    else if (!isPeriodAllowed(it.period)) out.push(`Kỳ ${formatPeriod(it.period)} nằm ngoài khoảng cho phép.`)
    else if (periodMap.get(it.period)?.is_open === false && !isAdmin) out.push(`Kỳ ${formatPeriod(it.period)} đã bị khoá.`)
    const k = normalizeName(it.employeeName)
    if (k) {
      const dup = items.filter((x) => normalizeName(x.employeeName) === k && x.period === it.period)
      if (dup.length > 1 && dup[0].id !== it.id) out.push('Trùng nhân viên & kỳ với dòng phía trên.')
    }
    const ev = existingOf(it)
    if (ev) {
      const perm = evalPermissions(ev, { username, isAdmin, canUpload, canReviewAll })
      if (isApproved(ev) && !perm.approve)
        out.push('Phiếu kỳ này đã duyệt kết quả — người duyệt cần "Bỏ duyệt kết quả" trước khi nhập lại.')
      else if (!perm.edit) out.push(`Phiếu kỳ này do ${ev.imported_by || 'người khác'} nhập — bạn không có quyền ghi đè.`)
      else {
        const lock = lockOf(it, ev)
        if (lock?.loi) out.push(lock.loi)
      }
    }
    return out
  }

  const ready = items.filter((it) => blockers(it).length === 0)

  // ------------------------------------------------- XÁC NHẬN NHẬP
  async function storeFile(fileKey, cache) {
    if (cache.has(fileKey)) return cache.get(fileKey)
    const f = filesRef.current.get(fileKey)
    let id = null
    if (f && f.size <= MAX_STORE_BYTES) {
      const { data, error } = await supabase
        .from('kpi_files')
        .insert({ file_name: f.name, size_bytes: f.size, content_b64: await fileToBase64(f), uploaded_by: username })
        .select('id')
        .single()
      if (error) throw new Error('không lưu được file gốc: ' + error.message)
      id = data.id
    }
    cache.set(fileKey, id)
    return id
  }

  async function applyOne(it, fileCache, oldFiles) {
    const p = it.parsed
    const name = it.employeeName.trim()
    const key = normalizeName(name)
    const approverUn = approverOf(it, dir)
    const ev = pickExisting(await findCandidates(it.period, [key]), key, approverUn)
    if (ev && isApproved(ev) && !evalPermissions(ev, { username, isAdmin, canUpload, canReviewAll }).approve)
      throw new Error('phiếu đã được duyệt')
    const lock = isRegApproved(ev) ? ghepKetQua(await docMucTieu([ev.id]), p) : null
    if (lock?.loi) throw new Error(lock.loi)
    const totals = lock ? lock.totals : p.totals
    // File đã có KQ của N+1 = N+1 đã chấm/duyệt trước khi làm file tổng hợp -> Đã duyệt
    const status = statusAfterImport(p)

    const fileId = await storeFile(it.fileKey, fileCache)
    const now = new Date().toISOString()
    if (ev?.source_file_id) oldFiles.add(ev.source_file_id)

    const muc = (lock ? lock.mucTieu : p.objectives).map((o) => ({
      ...(lock ? { id: o.id } : {}),
      category: o.category,
      name: o.name,
      target: o.target,
      measure_method: o.measure_method,
      weight: o.weight,
      reference_doc: o.reference_doc,
      self_result: o.self_result ?? 0,
      manager_result: o.manager_result,
    }))
    // Tạo phiếu (nếu chưa có), thay mục tiêu và cập nhật phiếu trong 1 giao dịch:
    // lỗi hay mất mạng giữa chừng thì phiếu cũ còn nguyên.
    const { error } = await supabase.rpc('nhap_phieu', {
      p_id: ev?.id ?? null,
      p_phieu: {
        employee_name: name,
        employee_key: key,
        manager_username: lock ? ev.manager_username : approverUn,
        period: it.period,
        status,
        self_total: totals.self,
        manager_total: totals.manager,
        registration_comment: lock ? ev.registration_comment : p.registrationComment || null,
        manager_comment: p.managerComment || ev?.manager_comment || null,
        source_file: p.sheetName ? `${p.fileName} [${p.sheetName}]` : p.fileName,
        source_file_id: fileId,
        source_sheet: p.sheetName || null,
        imported_at: now,
        imported_by: username,
        submitted_at: ev?.submitted_at || now,
        reviewed_at: status === 'approved' ? ev?.reviewed_at || now : ev?.reviewed_at || null,
        approved_at: status === 'approved' ? ev?.approved_at || now : null,
      },
      p_muc_tieu: muc,
    })
    if (error) throw new Error('không ghi được phiếu: ' + error.message)
    return { created: !ev, rows: muc.length }
  }

  async function handleApply() {
    setBusy('apply')
    setError('')
    const summary = { created: 0, updated: 0, rows: 0, failed: [] }
    const done = new Set()
    const fileCache = new Map()
    const oldFiles = new Set()
    for (const it of ready) {
      try {
        const r = await applyOne(it, fileCache, oldFiles)
        r.created ? summary.created++ : summary.updated++
        summary.rows += r.rows
        done.add(it.id)
      } catch (e) {
        const src = it.parsed.sheetName ? `${it.parsed.fileName} › ${it.parsed.sheetName}` : it.parsed.fileName
        summary.failed.push(`${it.employeeName} (${src}): ${e.message || e}`)
      }
    }
    // Dọn file gốc cũ không còn phiếu nào dùng (RLS chỉ cho xoá file của mình)
    for (const fid of oldFiles) {
      const { count } = await supabase
        .from('evaluations')
        .select('id', { count: 'exact', head: true })
        .eq('source_file_id', fid)
      if (!count) await supabase.from('kpi_files').delete().eq('id', fid)
    }
    setItems((prev) => prev.filter((x) => !done.has(x.id)))
    setKnown(await loadKnown())
    setResult(summary)
    setBusy('')
  }

  async function downloadTemplate() {
    const blob = await buildStandardWorkbook({ personName: '', period })
    downloadBlob(blob, standardFileName('Mau', period))
  }

  if (loading) return <Spinner />

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800">Nhập KPI</h1>
          <p className="text-sm text-slate-500">
            Từ file Excel hoặc nhập trực tiếp trên giao diện. Bạn sửa được mục tiêu cho tới khi đăng ký
            được duyệt; sau đó file nhập lại chỉ ghi <b>kết quả</b>. File đã có <b>KQ của N+1</b> được ghi thẳng là{' '}
            <b>Đã duyệt kết quả</b>.
          </p>
        </div>
        {mode === 'file' && (
          <button onClick={downloadTemplate} className="text-sm text-brand-600 hover:underline">
            ⬇ Tải mẫu trống
          </button>
        )}
      </div>

      <div className="mb-4 flex gap-2 border-b border-slate-200">
        {[
          ['file', 'Từ file Excel'],
          ['manual', 'Nhập trực tiếp'],
        ].map(([k, label]) => (
          <button
            key={k}
            onClick={() => setMode(k)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
              mode === k ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === 'manual' && (
        <ManualCreate
          periods={periods}
          periodMap={periodMap}
          initialPeriod={period}
          people={people}
          dir={dir}
          known={known}
          knownList={knownList}
          username={username}
          isAdmin={isAdmin}
        />
      )}

      {mode === 'file' && (
      <>
      <Alert>{error}</Alert>

      <section className="mb-4 rounded-xl border border-slate-200 bg-white p-5">
        <div className="mb-4 flex flex-wrap items-end gap-4">
          <Field label="Người duyệt (N+1) — áp cho các file chọn tiếp theo">
            <ApproverSelect
              value={approver}
              onChange={changeApprover}
              users={people.users}
              managerSet={people.managerSet}
              me={username}
              className="input min-w-[18rem]"
              emptyLabel="— Tự động: theo danh mục nhân viên, không có thì QL Khối Ngoại khoa —"
            />
          </Field>
          <Field label="Kỳ mặc định (khi file không ghi kỳ)">
            <select value={period} onChange={(e) => setPeriod(e.target.value)} className="input">
              {periods.map((p) => (
                <option key={p.period} value={p.period}>
                  {formatPeriod(p.period)} {p.is_open ? '' : '(đã khoá)'}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <label
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            handleFiles(e.dataTransfer.files)
          }}
          className="flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-300 px-4 py-8 text-center hover:border-brand-400 hover:bg-brand-50/30"
        >
          <span className="text-sm font-medium text-slate-700">
            {busy === 'parse' ? 'Đang đọc file...' : 'Kéo thả hoặc bấm để chọn file .xlsx (chọn được nhiều file)'}
          </span>
          <span className="mt-1 text-xs text-slate-500">
            <b>File 1 người:</b> mẫu chuẩn "Đăng kí & đánh giá KPI tháng" (2 sheet Đăng ký / Đánh giá).{' '}
            <b>File cả đội:</b> mỗi sheet là 1 nhân viên, tên sheet là họ tên (vd "KPI 11 - Nguyễn Văn A"). Tên sai chính
            tả thì sửa ở bảng xem trước trước khi xác nhận nhập.
          </span>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx"
            multiple
            className="hidden"
            disabled={busy === 'parse'}
            onChange={(e) => handleFiles(e.target.files)}
          />
        </label>
        {notes.map((n, i) => (
          <p key={i} className="mt-2 text-xs text-amber-700">
            ⚠ {n}
          </p>
        ))}
      </section>

      {items.length > 0 && (
        <section className="mb-4 rounded-xl border border-slate-200 bg-white p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-slate-800">
              Xem trước — {items.length} phiếu · <span className="text-green-700">{ready.length} hợp lệ</span>
              {items.length > ready.length && <span className="text-red-600"> · {items.length - ready.length} cần sửa</span>}
            </h2>
            <button onClick={() => setItems([])} className="text-sm text-slate-500 hover:text-slate-700">
              Xoá danh sách
            </button>
          </div>

          <datalist id="known-names">
            {knownList.map((k) => (
              <option key={k.key} value={k.name} />
            ))}
          </datalist>

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[1080px] text-sm">
              <thead className="bg-slate-50 text-left text-slate-600">
                <tr>
                  <th className="px-2 py-2 font-medium">Nguồn</th>
                  <th className="px-2 py-2 font-medium">Nhân viên</th>
                  <th className="px-2 py-2 font-medium">Kỳ</th>
                  <th className="px-2 py-2 font-medium">Người duyệt</th>
                  <th className="px-2 py-2 text-right font-medium">Mục tiêu</th>
                  <th className="px-2 py-2 text-right font-medium">KQ N</th>
                  <th className="px-2 py-2 text-right font-medium">KQ N+1</th>
                  <th className="px-2 py-2 font-medium">Cuối cùng</th>
                  <th className="px-2 py-2 font-medium">Trên hệ thống</th>
                  <th className="px-2 py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((it) => (
                  <PreviewRows
                    key={it.id}
                    it={it}
                    errs={blockers(it)}
                    ev={existingOf(it)}
                    lock={lockOf(it)}
                    check={nameCheck(it)}
                    open={expanded === it.id}
                    periods={periods}
                    people={people}
                    dir={dir}
                    me={username}
                    onToggle={() => setExpanded(expanded === it.id ? null : it.id)}
                    onChange={(c) => updateItem(it.id, c)}
                    onRemove={() => setItems((prev) => prev.filter((x) => x.id !== it.id))}
                  />
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              onClick={handleApply}
              disabled={!ready.length || busy === 'apply'}
              className="rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
            >
              {busy === 'apply' ? 'Đang nhập...' : `✓ Xác nhận nhập ${ready.length} phiếu`}
            </button>
            {items.length > ready.length && (
              <span className="text-sm text-slate-500">Dòng có lỗi được giữ lại để sửa, không nhập.</span>
            )}
          </div>
        </section>
      )}

      {result && (
        <section className="rounded-xl border border-green-200 bg-green-50 p-5">
          <h2 className="mb-2 font-semibold text-green-800">Đã nhập xong</h2>
          <p className="text-sm text-green-800">
            Tạo mới {result.created} · cập nhật {result.updated} phiếu · {result.rows} dòng mục tiêu.{' '}
            <Link to="/phieu" className="font-medium underline">
              Xem danh sách phiếu →
            </Link>
          </p>
          {result.failed.length > 0 && (
            <ul className="mt-3 list-inside list-disc rounded-md bg-red-50 p-3 text-sm text-red-700">
              {result.failed.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          )}
        </section>
      )}
      </>
      )}
    </div>
  )
}

// ------------------------------------------------- NHẬP TRỰC TIẾP
// Tạo phiếu không gắn tài khoản (giống phiếu nhập từ file, chỉ không có file gốc),
// rồi chuyển sang trang chi tiết để điền mục tiêu / kết quả.
function ManualCreate({ periods, periodMap, initialPeriod, people, dir, known, knownList, username, isAdmin }) {
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [period, setPeriod] = useState(initialPeriod)
  const [approver, setApprover] = useState('') // tự động theo danh mục
  const [copyPrev, setCopyPrev] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dup, setDup] = useState(null) // phiếu đã có cùng tên + kỳ

  const key = normalizeName(name)
  const hit = key ? known.get(key) : null
  const suggest = useMemo(() => {
    if (!key || hit) return null
    return knownList
      .map((k) => ({ ...k, d: editDistance(key, k.key) }))
      .filter((k) => k.d > 0 && k.d <= Math.max(2, Math.floor(key.length / 8)))
      .sort((a, b) => a.d - b.d)[0]?.name
  }, [key, hit, knownList])

  useEffect(() => setDup(null), [key, period])

  // Phiếu gần nhất (trước kỳ đang tạo) của cùng nhân viên để chép mục tiêu
  async function previousObjectives() {
    const { data: evs } = await supabase
      .from('evaluations')
      .select('id, period')
      .eq('employee_key', key)
      .lt('period', period)
      .order('period', { ascending: false })
      .limit(1)
    if (!evs?.length) return []
    const { data: objs } = await supabase.from('objectives').select('*').eq('evaluation_id', evs[0].id).order('position')
    return objs || []
  }

  async function handleCreate() {
    setError('')
    const nm = name.trim()
    if (!nm) return setError('Chưa nhập họ tên nhân viên.')
    if (!isPeriodAllowed(period)) return setError(`Kỳ ${formatPeriod(period)} nằm ngoài khoảng cho phép.`)
    if (periodMap.get(period)?.is_open === false && !isAdmin) return setError(`Kỳ ${formatPeriod(period)} đã bị khoá.`)
    const approverUn = approverOf({ approver, employeeName: nm }, dir)
    setBusy(true)
    try {
      const cands = await findCandidates(period, [key], 'id, employee_key, employee_name, manager_username, username, status, self_total, manager_total, registration_approved_at')
      const ex = pickExisting(cands, key, approverUn)
      if (ex) {
        setDup(ex)
        return
      }
      const prev = copyPrev && hit ? await previousObjectives() : []
      const now = new Date().toISOString()
      const { data: ev, error: insErr } = await supabase
        .from('evaluations')
        .insert({
          username: null,
          employee_name: nm,
          employee_key: key,
          manager_username: approverUn,
          period,
          status: 'submitted',
          imported_by: username,
          imported_at: now,
          submitted_at: now,
          source_file: 'Nhập trực tiếp',
        })
        .select('id')
        .single()
      if (insErr) throw new Error('không tạo được phiếu: ' + insErr.message)

      if (prev.length) {
        const { error: objErr } = await supabase.from('objectives').insert(
          prev.map((o, i) => ({
            evaluation_id: ev.id,
            position: i + 1,
            category: o.category,
            name: o.name,
            target: o.target,
            measure_method: o.measure_method,
            weight: o.weight,
            reference_doc: o.reference_doc,
            self_result: 0, // kết quả kỳ mới để trống
            manager_result: null,
          }))
        )
        if (objErr) throw new Error('đã tạo phiếu nhưng không chép được mục tiêu: ' + objErr.message)
      }
      navigate(`/phieu/${ev.id}`)
    } catch (e) {
      setError('Không tạo được: ' + (e.message || e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mb-4 rounded-xl border border-slate-200 bg-white p-5">
      <p className="mb-4 text-sm text-slate-600">
        Tạo phiếu cho 1 nhân viên rồi điền <b>mục tiêu, trọng số, kết quả</b> ở trang chi tiết phiếu. Không cần file
        Excel — vẫn xuất Excel theo mẫu chuẩn được.
      </p>
      <Alert>{error}</Alert>
      <datalist id="known-names-manual">
        {knownList.map((k) => (
          <option key={k.key} value={k.name} />
        ))}
      </datalist>
      <div className="flex flex-wrap items-start gap-4">
        <Field label="Họ tên nhân viên">
          <input
            value={name}
            list="known-names-manual"
            onChange={(e) => setName(e.target.value)}
            placeholder="VD: Nguyễn Văn A"
            className="input w-64"
          />
          {key && (
            <div className={`mt-0.5 text-[11px] ${hit ? 'text-green-700' : 'text-amber-700'}`}>
              {hit ? `✓ Đã có trong hệ thống (gần nhất ${formatPeriod(hit.period)})` : '• Nhân viên mới'}
              {suggest && (
                <>
                  {' '}— có phải{' '}
                  <button onClick={() => setName(suggest)} className="font-medium underline">
                    {suggest}
                  </button>
                  ?
                </>
              )}
            </div>
          )}
        </Field>
        <Field label="Kỳ">
          <select value={period} onChange={(e) => setPeriod(e.target.value)} className="input">
            {periods.map((p) => (
              <option key={p.period} value={p.period}>
                {formatPeriod(p.period)} {p.is_open ? '' : '(đã khoá)'}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Người duyệt (N+1)">
          <ApproverSelect
            value={approver}
            onChange={setApprover}
            users={people.users}
            managerSet={people.managerSet}
            me={username}
            className="input min-w-[18rem]"
            emptyLabel="— Tự động: theo danh mục nhân viên, không có thì QL Khối Ngoại khoa —"
          />
        </Field>
      </div>
      {hit && (
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={copyPrev} onChange={(e) => setCopyPrev(e.target.checked)} />
          Chép mục tiêu & trọng số từ phiếu kỳ gần nhất (kết quả để trống)
        </label>
      )}
      {dup && (
        <div className="mt-3">
          <Alert kind="info">
            {dup.employee_name} đã có phiếu kỳ {formatPeriod(period)} ({STAGE_LABELS[stageOf(dup)]}).{' '}
            <Link to={`/phieu/${dup.id}`} className="font-medium underline">
              Mở phiếu đó →
            </Link>
          </Alert>
        </div>
      )}
      <button
        onClick={handleCreate}
        disabled={busy || !name.trim()}
        className="mt-4 rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
      >
        {busy ? 'Đang tạo...' : '+ Tạo phiếu & điền KPI'}
      </button>
    </section>
  )
}

function PreviewRows({ it, errs, ev, lock, check, open, periods, people, dir, me, onToggle, onChange, onRemove }) {
  const p = it.parsed
  const ok = errs.length === 0
  const hasResult = !p.fatal && (p.hasSelfResults || p.hasManagerResults)
  // Đăng ký đã duyệt: điểm tính theo trọng số đã duyệt, không theo trọng số trong file
  const totals = lock?.totals || p.totals
  const warnings = [...(lock?.canhBao || []), ...(p.warnings || [])]
  const grade = hasResult ? gradeOf(totals.final) : null
  return (
    <>
      <tr className={ok ? 'align-top' : 'bg-red-50/40 align-top'}>
        <td className="max-w-[15rem] px-2 py-2">
          <div className="truncate font-medium text-slate-800" title={p.fileName}>
            {ok ? '✓ ' : '⚠ '}
            {p.fileName}
          </div>
          {p.sheetName && <div className="truncate text-xs text-slate-600">Sheet: {p.sheetName}</div>}
        </td>
        <td className="px-2 py-2">
          <input
            value={it.employeeName}
            list="known-names"
            onChange={(e) => onChange({ employeeName: e.target.value, nameFrom: 'Nhập tay' })}
            placeholder="Họ tên nhân viên"
            className={`input w-56 ${it.employeeName.trim() ? '' : 'border-red-400'}`}
          />
          {it.nameFrom && <div className="mt-0.5 text-[11px] text-slate-500">Nguồn: {it.nameFrom}</div>}
          {check && (
            <div className={`text-[11px] ${check.ok ? 'text-green-700' : 'text-amber-700'}`}>
              {check.ok ? '✓ ' : '• '}
              {check.text}
              {check.suggest && (
                <>
                  {' '}— có phải{' '}
                  <button
                    onClick={() => onChange({ employeeName: check.suggest, nameFrom: 'Gợi ý từ hệ thống' })}
                    className="font-medium underline"
                  >
                    {check.suggest}
                  </button>
                  ?
                </>
              )}
            </div>
          )}
        </td>
        <td className="px-2 py-2">
          <select value={it.period} onChange={(e) => onChange({ period: e.target.value })} className="input">
            {it.period && !periods.some((x) => x.period === it.period) && (
              <option value={it.period}>{formatPeriod(it.period)}</option>
            )}
            {periods.map((x) => (
              <option key={x.period} value={x.period}>
                {formatPeriod(x.period)}
              </option>
            ))}
          </select>
        </td>
        <td className="px-2 py-2">
          <ApproverSelect
            value={it.approver}
            onChange={(v) => onChange({ approver: v })}
            users={people.users}
            managerSet={people.managerSet}
            me={me}
            className="input w-52 text-xs"
            emptyLabel="— Tự động (danh mục / QL Khối Ngoại khoa) —"
          />
          {!it.approver && (
            <div className="mt-0.5 text-[11px] text-slate-500">→ {userLabel(people.userMap, approverOf(it, dir))}</div>
          )}
        </td>
        <td className="px-2 py-2 text-right tabular-nums">{p.fatal ? '—' : p.objectives.length}</td>
        <td className="px-2 py-2 text-right tabular-nums">{p.fatal || !p.hasSelfResults ? '—' : pct(totals.self)}</td>
        <td className="px-2 py-2 text-right tabular-nums">{p.fatal || !p.hasManagerResults ? '—' : pct(totals.manager)}</td>
        <td className="px-2 py-2">{grade ? <GradeBadge grade={grade} score={totals.final} /> : <span className="text-xs text-slate-400">Chưa có KQ</span>}</td>
        <td className="px-2 py-2">
          {ev ? (
            <div>
              <StageBadge stage={stageOf(ev)} />
              <div className="mt-0.5 text-[11px] text-slate-500">
                {lock ? 'Chỉ cập nhật kết quả, giữ mục tiêu đã duyệt' : 'Sẽ cập nhật'}
                {!lock && ev.manager_username && ev.manager_username !== approverOf(it, dir) ?` · đang ở ${userLabel(people.userMap, ev.manager_username)}` : ''}
              </div>
            </div>
          ) : (
            <span className="text-xs text-slate-500">Tạo mới</span>
          )}
          {!p.fatal && (
            <div className="mt-1 text-[11px] text-slate-500">
              <span className="whitespace-nowrap">
                → <StageBadge stage={stageAfterImport(p, totals, ev)} />
              </span>
              {p.hasManagerResults && <div>Có KQ của N+1</div>}
            </div>
          )}
        </td>
        <td className="whitespace-nowrap px-2 py-2 text-right">
          {!p.fatal && (
            <button onClick={onToggle} className="mr-2 text-xs text-brand-600 hover:underline">
              {open ? 'Ẩn' : 'Chi tiết'}
            </button>
          )}
          <button onClick={onRemove} className="text-slate-400 hover:text-red-600" title="Bỏ dòng này">
            ✕
          </button>
        </td>
      </tr>
      {(errs.length > 0 || lock?.canhBao.length > 0 || (open && warnings.length > 0)) && (
        <tr className={ok ? '' : 'bg-red-50/40'}>
          <td colSpan={10} className="px-2 pb-2">
            {errs.map((e, i) => (
              <div key={i} className="text-xs text-red-700">
                • {e}
              </div>
            ))}
            {(open ? warnings : lock?.canhBao || []).map((w, i) => (
              <div key={i} className="text-xs text-amber-700">
                ⚠ {w}
              </div>
            ))}
          </td>
        </tr>
      )}
      {open && !p.fatal && (
        <tr>
          <td colSpan={10} className="bg-slate-50 px-3 py-3">
            <table className="w-full text-xs">
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="py-1 pr-2">#</th>
                  <th className="py-1 pr-2">Tên mục tiêu</th>
                  <th className="py-1 pr-2">Mục tiêu cần đạt</th>
                  <th className="py-1 pr-2">Cách thức đo</th>
                  <th className="py-1 pr-2 text-right">Trọng số</th>
                  <th className="py-1 pr-2">Tài liệu</th>
                  <th className="py-1 pr-2 text-right">KQ N</th>
                  <th className="py-1 text-right">KQ N+1</th>
                </tr>
              </thead>
              <tbody className="align-top text-slate-700">
                {(lock?.mucTieu || p.objectives).map((o, i) => (
                  <tr key={i} className="border-t border-slate-200">
                    <td className="py-1 pr-2">{i + 1}</td>
                    <td className="py-1 pr-2">{o.name}</td>
                    <td className="whitespace-pre-wrap py-1 pr-2">{o.target}</td>
                    <td className="whitespace-pre-wrap py-1 pr-2">{o.measure_method}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{o.weight}%</td>
                    <td className="py-1 pr-2">{o.reference_doc}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{pct(o.self_result)}</td>
                    <td className="py-1 text-right tabular-nums">{pct(o.manager_result)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(p.registrationComment || p.managerComment) && (
              <div className="mt-2 space-y-1 text-xs text-slate-600">
                {p.registrationComment && (
                  <div>
                    <b>Ý kiến N+1 (đăng ký):</b> {p.registrationComment}
                  </div>
                )}
                {p.managerComment && (
                  <div>
                    <b>Đánh giá của N+1:</b> {p.managerComment}
                  </div>
                )}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  )
}
