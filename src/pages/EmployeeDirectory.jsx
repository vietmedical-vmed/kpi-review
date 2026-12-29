// Quản trị → Danh mục nhân viên: Miền / Team / Vị trí / Người duyệt / Trạng thái.
// Tải file (điền sẵn người đã có) → sửa trên Excel → upload → xem trước → xác nhận.
import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { docHet } from '../lib/docHet'
import { normalizeName } from '../lib/constants'
import { downloadBlob } from '../lib/excel'
import { editDistance, loadPeople, userLabel } from '../lib/people'
import {
  buildDirectoryTemplate,
  loadDirectory,
  approverMismatches,
  syncApprovers,
  parseDirectoryFile,
  resolveApprover,
  STATUS_ACTIVE,
  STATUS_LEFT,
} from '../lib/employees'
import { Alert, Field } from '../components/ui'
import Spinner from '../components/Spinner'

let seq = 0
const same = (a, b) => (a || '') === (b || '')

export default function EmployeeDirectory() {
  const fileRef = useRef(null)
  const [loading, setLoading] = useState(true)
  const [dir, setDir] = useState(new Map())
  const [people, setPeople] = useState(null)
  const [evNames, setEvNames] = useState(new Map()) // employee_key -> tên trên phiếu (mới nhất)
  const [evRows, setEvRows] = useState([]) // phiếu (để so người duyệt với danh mục)
  const [items, setItems] = useState([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [search, setSearch] = useState('')
  const [fMien, setFMien] = useState('')
  const [fTeam, setFTeam] = useState('')

  async function load() {
    setLoading(true)
    const [d, pp, evs] = await Promise.all([
      loadDirectory(),
      loadPeople(),
      docHet(() =>
        supabase
          .from('evaluations')
          .select('id, employee_key, employee_name, period, manager_username, status, username')
          .order('period', { ascending: false })
          .order('id')
      ).catch((e) => {
        setError('Không tải được danh sách phiếu: ' + (e.message || e))
        return []
      }),
    ])
    const m = new Map()
    for (const e of evs) {
      const k = e.employee_key || normalizeName(e.employee_name)
      if (k && !m.has(k)) m.set(k, e.employee_name)
    }
    setDir(d)
    setPeople(pp)
    setEvNames(m)
    setEvRows(evs)
    setLoading(false)
  }

  useEffect(() => {
    load()
  }, [])

  const missing = useMemo(() => [...evNames.entries()].filter(([k]) => !dir.has(k)), [evNames, dir])
  const mismatched = useMemo(() => approverMismatches(dir, evRows), [dir, evRows])

  // Đổi người duyệt của các phiếu Chờ duyệt theo danh mục (phiếu đã duyệt giữ nguyên)
  async function handleSync(keys = null, d = dir) {
    setBusy('sync')
    const res = await syncApprovers(d, keys)
    setBusy('')
    if (res.failed.length) setError('Không đồng bộ được: ' + res.failed.join('; '))
    return res.updated
  }

  async function downloadTemplate() {
    setBusy('download')
    try {
      const rows = [
        ...[...dir.values()],
        ...missing.map(([, name]) => ({ ho_va_ten: name, active: true })),
      ].sort((a, b) => a.ho_va_ten.localeCompare(b.ho_va_ten, 'vi'))
      const approvers = people.users.filter((u) => people.managerSet.has(u.username))
      const blob = await buildDirectoryTemplate({ people: rows, approvers })
      downloadBlob(blob, 'Danh muc nhan vien KPI.xlsx')
    } finally {
      setBusy('')
    }
  }

  async function handleFile(file) {
    if (!file) return
    setError('')
    setMessage('')
    setBusy('parse')
    const { rows, error: err } = await parseDirectoryFile(file)
    setBusy('')
    if (fileRef.current) fileRef.current.value = ''
    if (err) return setError(err)
    setItems(rows.map((r) => ({ ...r, id: ++seq })))
  }

  function updateItem(id, name) {
    setItems((prev) => prev.map((x) => (x.id === id ? { ...x, name, key: normalizeName(name) } : x)))
  }

  // Kiểm tra 1 dòng: lỗi chặn + cảnh báo + thay đổi so với danh mục hiện có
  function check(it) {
    const errors = []
    const warnings = []
    if (!it.name) errors.push('Thiếu họ và tên.')
    const dup = items.filter((x) => x.key && x.key === it.key)
    if (it.key && dup.length > 1 && dup[0].id !== it.id) errors.push('Trùng họ tên với dòng phía trên.')
    const appr = resolveApprover(it.approverRaw, people.users)
    if (appr.error) errors.push(`Người duyệt: ${appr.error}.`)
    let suggest = null
    if (it.key && !evNames.has(it.key)) {
      const near = [...evNames.entries()]
        .map(([k, name]) => ({ name, d: editDistance(it.key, k) }))
        .filter((x) => x.d > 0 && x.d <= Math.max(2, Math.floor(it.key.length / 8)))
        .sort((a, b) => a.d - b.d)[0]
      suggest = near?.name || null
      warnings.push('Chưa có phiếu KPI nào mang tên này.')
    }
    const cur = dir.get(it.key)
    const next = {
      mien: it.mien || null,
      team: it.team || null,
      vi_tri: it.vi_tri || null,
      manager_username: appr.username || null,
      active: it.active,
    }
    const change = !cur
      ? 'new'
      : same(cur.ho_va_ten, it.name) &&
          same(cur.mien, next.mien) &&
          same(cur.team, next.team) &&
          same(cur.vi_tri, next.vi_tri) &&
          same(cur.manager_username, next.manager_username) &&
          cur.active === next.active
        ? 'same'
        : 'update'
    return { errors, warnings, suggest, next, change, approver: appr.username }
  }

  const checked = useMemo(
    () => (people ? items.map((it) => ({ it, ...check(it) })) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, people, dir, evNames]
  )
  const ready = checked.filter((c) => !c.errors.length && c.change !== 'same')

  async function handleApply() {
    setBusy('apply')
    setError('')
    const payload = ready.map((c) => ({
      employee_key: c.it.key,
      ho_va_ten: c.it.name,
      ...c.next,
      updated_at: new Date().toISOString(),
    }))
    const { error: err } = await supabase.from('kpi_employees').upsert(payload, { onConflict: 'employee_key' })
    setBusy('')
    if (err) return setError('Không lưu được: ' + err.message)
    // Áp người duyệt mới cho phiếu Chờ duyệt của những người vừa cập nhật
    const fresh = await loadDirectory()
    const n = await handleSync(
      payload.filter((x) => x.manager_username).map((x) => x.employee_key),
      fresh
    )
    setMessage(`Đã cập nhật ${payload.length} nhân viên${n ? `, đổi người duyệt cho ${n} phiếu Chờ duyệt` : ''}.`)
    setItems([])
    load()
  }

  async function removeRow(key) {
    if (!window.confirm('Xoá người này khỏi danh mục? (Phiếu KPI không bị ảnh hưởng)')) return
    const { error: err } = await supabase.from('kpi_employees').delete().eq('employee_key', key)
    if (err) setError('Không xoá được: ' + err.message)
    else load()
  }

  const list = useMemo(() => {
    const q = normalizeName(search)
    return [...dir.values()].filter(
      (e) =>
        (!fMien || e.mien === fMien) &&
        (!fTeam || e.team === fTeam) &&
        (!q || normalizeName(e.ho_va_ten).includes(q) || normalizeName(e.vi_tri).includes(q))
    )
  }, [dir, search, fMien, fTeam])
  const mienOptions = [...new Set([...dir.values()].map((e) => e.mien).filter(Boolean))].sort()
  const teamOptions = [...new Set([...dir.values()].map((e) => e.team).filter(Boolean))].sort()

  if (loading) return <Spinner />

  return (
    <div>
      <p className="mb-3 text-sm text-slate-500">
        Gắn <b>Miền / Team / Vị trí / Người duyệt</b> cho từng nhân viên (khớp theo họ tên trên phiếu) để lọc và gom
        nhóm ở Phiếu KPI và Báo cáo. Người duyệt ở đây là mặc định khi nhập phiếu của người đó.
      </p>

      <Alert>{error}</Alert>
      <Alert kind="success">{message}</Alert>
      {mismatched.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <span>
            <b>{mismatched.length} phiếu Chờ duyệt</b> đang có người duyệt khác với danh mục.
          </span>
          <button
            onClick={async () => {
              const n = await handleSync()
              setMessage(`Đã đổi người duyệt cho ${n} phiếu Chờ duyệt theo danh mục.`)
              load()
            }}
            disabled={!!busy}
            className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-60"
          >
            {busy === 'sync' ? 'Đang đồng bộ...' : 'Đồng bộ người duyệt theo danh mục'}
          </button>
          <span className="text-xs">Phiếu đã duyệt giữ nguyên người đã duyệt.</span>
        </div>
      )}

      <section className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <button
          onClick={downloadTemplate}
          disabled={!!busy}
          className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          {busy === 'download' ? 'Đang tạo...' : '⬇ Tải file danh mục'}
        </button>
        <label className="cursor-pointer rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">
          {busy === 'parse' ? 'Đang đọc...' : '⬆ Upload file đã sửa'}
          <input ref={fileRef} type="file" accept=".xlsx" className="hidden" onChange={(e) => handleFile(e.target.files?.[0])} />
        </label>
        <span className="text-sm text-slate-500">
          {dir.size} người trong danh mục
          {missing.length > 0 && (
            <>
              {' '}· <b className="text-amber-700">{missing.length} người có phiếu nhưng chưa có trong danh mục</b> (file tải
              về đã điền sẵn tên)
            </>
          )}
        </span>
      </section>

      {items.length > 0 && (
        <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-slate-800">
              Xem trước — {items.length} dòng · <span className="text-green-700">{ready.length} sẽ cập nhật</span>
              {checked.some((c) => c.errors.length) && (
                <span className="text-red-600"> · {checked.filter((c) => c.errors.length).length} lỗi</span>
              )}
            </h2>
            <button onClick={() => setItems([])} className="text-sm text-slate-500 hover:text-slate-700">
              Huỷ
            </button>
          </div>
          <div className="max-h-[32rem] overflow-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-medium">Dòng</th>
                  <th className="px-3 py-2 font-medium">Họ và tên</th>
                  <th className="px-3 py-2 font-medium">Miền</th>
                  <th className="px-3 py-2 font-medium">Team</th>
                  <th className="px-3 py-2 font-medium">Vị trí</th>
                  <th className="px-3 py-2 font-medium">Người duyệt</th>
                  <th className="px-3 py-2 font-medium">Trạng thái</th>
                  <th className="px-3 py-2 font-medium">Kết quả</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {checked.map(({ it, errors, warnings, suggest, change, approver }) => (
                  <tr key={it.id} className={errors.length ? 'bg-red-50/50 align-top' : 'align-top'}>
                    <td className="px-3 py-2 text-slate-400">{it.excelRow}</td>
                    <td className="px-3 py-2">
                      <input value={it.name} onChange={(e) => updateItem(it.id, e.target.value)} className="input w-52" />
                      {warnings.map((w, i) => (
                        <div key={i} className="text-[11px] text-amber-700">
                          • {w}
                          {suggest && (
                            <>
                              {' '}Có phải{' '}
                              <button onClick={() => updateItem(it.id, suggest)} className="font-medium underline">
                                {suggest}
                              </button>
                              ?
                            </>
                          )}
                        </div>
                      ))}
                      {errors.map((e, i) => (
                        <div key={i} className="text-[11px] text-red-700">
                          • {e}
                        </div>
                      ))}
                    </td>
                    <td className="px-3 py-2">{it.mien || '—'}</td>
                    <td className="px-3 py-2">{it.team || '—'}</td>
                    <td className="px-3 py-2">{it.vi_tri || '—'}</td>
                    <td className="px-3 py-2">{approver ? userLabel(people.userMap, approver) : <span className="text-slate-400">Mặc định</span>}</td>
                    <td className="px-3 py-2">{it.active ? STATUS_ACTIVE : <span className="text-slate-500">{STATUS_LEFT}</span>}</td>
                    <td className="px-3 py-2 text-xs">
                      {errors.length ? (
                        <span className="text-red-600">Lỗi</span>
                      ) : change === 'new' ? (
                        <span className="text-green-700">Thêm mới</span>
                      ) : change === 'update' ? (
                        <span className="text-blue-700">Cập nhật</span>
                      ) : (
                        <span className="text-slate-400">Không đổi</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            onClick={handleApply}
            disabled={!ready.length || busy === 'apply'}
            className="mt-3 rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {busy === 'apply' ? 'Đang lưu...' : `✓ Xác nhận cập nhật ${ready.length} người`}
          </button>
        </section>
      )}

      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Field label="Tìm">
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Họ tên / vị trí" className="input w-56" />
        </Field>
        <Field label="Miền">
          <select value={fMien} onChange={(e) => setFMien(e.target.value)} className="input">
            <option value="">Tất cả</option>
            {mienOptions.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </Field>
        <Field label="Team">
          <select value={fTeam} onChange={(e) => setFTeam(e.target.value)} className="input">
            <option value="">Tất cả</option>
            {teamOptions.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </Field>
        <span className="pb-2 text-xs text-slate-400">{list.length} người</span>
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-slate-600">
            <tr>
              <th className="px-3 py-2 font-medium">Họ và tên</th>
              <th className="px-3 py-2 font-medium">Miền</th>
              <th className="px-3 py-2 font-medium">Team</th>
              <th className="px-3 py-2 font-medium">Vị trí</th>
              <th className="px-3 py-2 font-medium">Người duyệt</th>
              <th className="px-3 py-2 font-medium">Trạng thái</th>
              <th className="px-3 py-2 font-medium">Phiếu</th>
              <th className="px-3 py-2"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-slate-400">
                  Chưa có ai. Bấm "Tải file danh mục", điền Miền / Team / Vị trí rồi upload lại.
                </td>
              </tr>
            )}
            {list.map((e) => (
              <tr key={e.employee_key} className={e.active ? '' : 'text-slate-400'}>
                <td className="px-3 py-2 font-medium">{e.ho_va_ten}</td>
                <td className="px-3 py-2">{e.mien || '—'}</td>
                <td className="px-3 py-2">{e.team || '—'}</td>
                <td className="px-3 py-2">{e.vi_tri || '—'}</td>
                <td className="px-3 py-2">{e.manager_username ? userLabel(people.userMap, e.manager_username) : 'Mặc định'}</td>
                <td className="px-3 py-2">{e.active ? STATUS_ACTIVE : STATUS_LEFT}</td>
                <td className="px-3 py-2 text-xs">{evNames.has(e.employee_key) ? '✓ Có' : <span className="text-amber-700">Chưa có</span>}</td>
                <td className="px-3 py-2 text-right">
                  <button onClick={() => removeRow(e.employee_key)} className="text-slate-400 hover:text-red-600" title="Xoá khỏi danh mục">
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
