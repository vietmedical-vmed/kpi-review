// DANH SÁCH PHIẾU — 1 màn hình chung cho người nhập, người duyệt, admin.
// RLS chỉ trả phiếu người dùng được xem (mình nhập, mình duyệt, cấp dưới, admin: tất cả).
//  • Người nhập: theo dõi trạng thái, mở phiếu để sửa khi còn Chờ duyệt.
//  • Người duyệt / admin: mở phiếu để điều chỉnh rồi duyệt, hoặc duyệt nhiều phiếu.
//  • Chế độ duyệt (/duyet): duyệt đăng ký từng người theo danh sách đang lọc.
//  • Xuất Excel theo dữ liệu mới nhất, đúng biểu mẫu file đã upload.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { docHet } from '../lib/docHet'
import { docMucTieu } from '../lib/objectives'
import { useAuth } from '../context/AuthContext'
import {
  displayName,
  evalPermissions,
  finalScore,
  formatPeriod,
  gradeOf,
  hasResult,
  isApproved,
  isRegApproved,
  isWaiting,
  round2,
  STAGE_LABELS,
  stageOf,
} from '../lib/constants'
import { loadPeriods } from '../lib/periods'
import { loadPeople, userLabel } from '../lib/people'
import { exportEvaluations } from '../lib/exportKpi'
import { loadDirectory, orgOf } from '../lib/employees'
import { deleteEvaluations } from '../lib/evaluations'
import { Alert, Field, GradeBadge, StageBadge, pct } from '../components/ui'
import Spinner from '../components/Spinner'

export default function KpiList() {
  const { username, isAdmin, canUpload, canReviewAll } = useAuth()
  const navigate = useNavigate()

  const [periods, setPeriods] = useState([])
  const [people, setPeople] = useState(null)
  const [period, setPeriod] = useState(null) // null = đang xác định kỳ mới nhất
  const [rows, setRows] = useState([])
  const [weights, setWeights] = useState(new Map()) // evaluation_id -> tổng trọng số (%)
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState('') // '' | waiting | done | 1 giai đoạn (STAGE_LABELS)
  const [role, setRole] = useState('') // '' | mine | approve
  const [search, setSearch] = useState('')
  const [dir, setDir] = useState(new Map()) // danh mục nhân viên: Miền / Team / Vị trí
  const [org, setOrg] = useState({ mien: '', team: '', vi_tri: '' })
  const [selected, setSelected] = useState(new Set())
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    ;(async () => {
      const [ps, pp, d, { data: latest }] = await Promise.all([
        loadPeriods(12),
        loadPeople(),
        loadDirectory(),
        supabase.from('evaluations').select('period').order('period', { ascending: false }).limit(1),
      ])
      setDir(d)
      setPeriods(ps)
      setPeople(pp)
      setPeriod(latest?.[0]?.period || '') // mặc định kỳ mới nhất có phiếu
    })()
  }, [])

  async function load() {
    setLoading(true)
    let list = []
    try {
      list = await docHet(() => {
        const q = supabase
          .from('evaluations')
          .select('*')
          .order('period', { ascending: false })
          .order('employee_name')
          .order('id')
        return period ? q.eq('period', period) : q
      })
      setError((cu) => (cu.startsWith('Không tải được danh sách') ? '' : cu))
    } catch (e) {
      setError('Không tải được danh sách: ' + (e.message || e))
    }
    // Tổng trọng số mỗi phiếu = cộng trọng số các mục tiêu
    const w = new Map()
    try {
      for (const o of await docMucTieu(list.map((e) => e.id), 'evaluation_id, weight'))
        w.set(o.evaluation_id, (w.get(o.evaluation_id) || 0) + (Number(o.weight) || 0))
      setError((cu) => (cu.startsWith('Không tải được trọng số') ? '' : cu))
    } catch (e) {
      setError('Không tải được trọng số mục tiêu: ' + (e.message || e))
    }
    setWeights(w)
    setRows(list)
    setSelected(new Set())
    setLoading(false)
  }

  useEffect(() => {
    if (period === null) return
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period])

  const managerOf = useMemo(
    () => new Map((people?.profiles || []).map((p) => [p.username, p.manager_username])),
    [people]
  )

  const enriched = useMemo(() => {
    if (!people) return []
    return rows.map((ev) => {
      const perm = evalPermissions(ev, {
        username,
        isAdmin,
        canUpload,
        canReviewAll,
        directManager: ev.username ? managerOf.get(ev.username) : null,
      })
      const approverUn = ev.username ? managerOf.get(ev.username) : ev.manager_username
      const fin = hasResult(ev) ? finalScore(ev) : null
      const o = orgOf(dir, ev)
      return {
        ev,
        perm,
        stage: stageOf(ev),
        mien: o?.mien || '',
        team: o?.team || '',
        vi_tri: o?.vi_tri || '',
        name: displayName(ev, people.userMap.get(ev.username)),
        approver: userLabel(people.userMap, approverUn) || '—',
        approverUn,
        uploader: userLabel(people.userMap, ev.imported_by) || '—',
        final: fin,
        grade: fin === null ? null : gradeOf(fin),
      }
    })
  }, [rows, people, username, isAdmin, canUpload, canReviewAll, managerOf, dir])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return enriched.filter(
      (r) =>
        (!status || (status in STAGE_LABELS ? r.stage === status : isWaiting(r.stage) === (status === 'waiting'))) &&
        (!role || (role === 'mine' ? r.ev.imported_by === username : r.approverUn === username)) &&
        (!org.mien || r.mien === org.mien) &&
        (!org.team || r.team === org.team) &&
        (!org.vi_tri || r.vi_tri === org.vi_tri) &&
        (!q || r.name.toLowerCase().includes(q) || r.approver.toLowerCase().includes(q))
    )
  }, [enriched, status, role, search, username, org])

  // Lựa chọn lọc theo danh mục nhân viên (chỉ hiện khi đã có dữ liệu)
  const orgOptions = useMemo(() => {
    const pick = (k) => [...new Set(enriched.map((r) => r[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi'))
    return { mien: pick('mien'), team: pick('team'), vi_tri: pick('vi_tri') }
  }, [enriched])

  const counts = useMemo(() => {
    const pending = enriched.filter((r) => isWaiting(r.stage))
    return {
      toApprove: pending.filter((r) => r.approverUn === username).length,
      pending: pending.length,
      approved: enriched.length - pending.length,
      mine: enriched.filter((r) => r.ev.imported_by === username).length,
    }
  }, [enriched, username])

  const selRows = filtered.filter((r) => selected.has(r.ev.id))
  const exportTargets = selRows.length ? selRows : filtered
  const approvable = selRows.filter((r) => r.perm.approve && isWaiting(r.stage))

  function toggle(id) {
    setSelected((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }
  const allChecked = filtered.length > 0 && filtered.every((r) => selected.has(r.ev.id))
  function toggleAll() {
    setSelected(allChecked ? new Set() : new Set(filtered.map((r) => r.ev.id)))
  }
  // Chọn / bỏ chọn cả nhóm
  function toggleMany(list, on) {
    setSelected((prev) => {
      const next = new Set(prev)
      for (const r of list) on ? next.add(r.ev.id) : next.delete(r.ev.id)
      return next
    })
  }

  // ---- Dòng mẹ theo Team
  const [groupTeam, setGroupTeam] = useState(true)
  const [collapsed, setCollapsed] = useState(new Set())
  const teamGroups = useMemo(() => {
    const m = new Map()
    for (const r of filtered) {
      const k = r.team || NO_TEAM
      if (!m.has(k)) m.set(k, [])
      m.get(k).push(r)
    }
    return [...m.entries()]
      .sort(([a], [b]) => (a === NO_TEAM) - (b === NO_TEAM) || a.localeCompare(b, 'vi'))
      .map(([team, list]) => ({ team, list, sum: groupSummary(list, weights) }))
  }, [filtered, weights])
  function toggleCollapse(team) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      next.has(team) ? next.delete(team) : next.add(team)
      return next
    })
  }

  async function handleExport() {
    setBusy('export')
    setError('')
    setMessage('')
    try {
      const res = await exportEvaluations(exportTargets.map((r) => r.ev))
      const fb = res.fallback.length
        ? ` ${res.fallback.length} phiếu xuất theo mẫu chuẩn vì: ${res.fallback.map((f) => `${f.name} (${f.reason})`).join('; ')}.`
        : ''
      setMessage(`Đã xuất ${res.files} file.${fb}`)
    } catch (e) {
      setError('Không xuất được file: ' + (e.message || e))
    } finally {
      setBusy('')
    }
  }

  async function handleApproveSelected() {
    if (!approvable.length) return
    // Mỗi phiếu duyệt đúng giai đoạn đang chờ. Đăng ký lệch trọng số không duyệt được (database cũng chặn).
    const lech = (r) => Math.abs(round2(weights.get(r.ev.id)) - 100) > 0.01
    const choDangKy = approvable.filter((r) => r.stage === 'reg_pending')
    const dangKy = choDangKy.filter((r) => !lech(r))
    const boQua = choDangKy.filter(lech)
    const ketQua = approvable.filter((r) => r.stage === 'result_pending')
    const skipped = boQua.length ? `Bỏ qua ${boQua.length} phiếu có tổng trọng số khác 100%: ${boQua.map((r) => r.name).join(', ')}.` : ''
    if (!dangKy.length && !ketQua.length) return setError(skipped)
    const viec = [
      dangKy.length && `duyệt đăng ký ${dangKy.length} phiếu (khoá mục tiêu)`,
      ketQua.length && `duyệt kết quả ${ketQua.length} phiếu (khoá cả phiếu)`,
    ].filter(Boolean)
    if (!window.confirm(`Các phiếu đã chọn: ${viec.join(', ')}. ${skipped}\n\nTiếp tục?`)) return
    setBusy('approve')
    setError('')
    const now = new Date().toISOString()
    const ghi = (list, upd) =>
      list.length ? supabase.from('evaluations').update(upd).in('id', list.map((r) => r.ev.id)) : { error: null }
    const { error: err1 } = await ghi(dangKy, { registration_approved_at: now })
    const { error: err2 } = await ghi(ketQua, { status: 'approved', approved_at: now, reviewed_at: now })
    setBusy('')
    const loi = [err1 && `Không duyệt được đăng ký: ${err1.message}`, err2 && `Không duyệt được kết quả: ${err2.message}`]
    setError(loi.filter(Boolean).join('. '))
    const xong = [
      !err1 && dangKy.length && `Đã duyệt đăng ký ${dangKy.length} phiếu.`,
      !err2 && ketQua.length && `Đã duyệt kết quả ${ketQua.length} phiếu.`,
      skipped,
    ]
    setMessage(xong.filter(Boolean).join(' '))
    load()
  }

  // Chế độ duyệt: theo đúng danh sách và thứ tự đang hiện, mở ở người chưa duyệt đăng ký đầu tiên
  const trinhChieu = (groupTeam ? teamGroups.flatMap((g) => g.list) : filtered).filter((r) => r.perm.approve && !isApproved(r.ev))
  function moCheDoDuyet() {
    const ds = trinhChieu.map((r) => ({
      id: r.ev.id,
      ten: r.name,
      phu: [r.vi_tri, r.team, r.mien, !period && formatPeriod(r.ev.period)].filter(Boolean).join(', '),
      daDuyet: isRegApproved(r.ev),
    }))
    navigate('/duyet', { state: { ds, i: Math.max(0, ds.findIndex((x) => !x.daDuyet)) } })
  }

  // Admin: xoá hẳn các phiếu đã chọn (kể cả phiếu đã duyệt)
  async function handleDeleteSelected() {
    if (!selRows.length) return
    const nApproved = selRows.filter((r) => isApproved(r.ev)).length
    const names = [...new Set(selRows.map((r) => r.name))]
    const preview = names.slice(0, 8).join(', ') + (names.length > 8 ? `, … (+${names.length - 8})` : '')
    if (
      !window.confirm(
        `XOÁ VĨNH VIỄN ${selRows.length} phiếu` +
          (nApproved ? ` (trong đó ${nApproved} phiếu ĐÃ DUYỆT)` : '') +
          ` của: ${preview}?

Mục tiêu và kết quả của các phiếu này bị xoá theo. Không khôi phục được.`
      )
    )
      return
    setBusy('delete')
    setError('')
    setMessage('')
    try {
      const n = await deleteEvaluations(selRows.map((r) => r.ev))
      setMessage(`Đã xoá ${n} phiếu.`)
    } catch (e) {
      setError('Không xoá được: ' + (e.message || e))
    }
    setBusy('')
    load()
  }

  if (!people) return <Spinner />

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800">Phiếu KPI</h1>
          <p className="text-sm text-slate-500">
            Nhập đăng ký → <b>Duyệt đăng ký</b> (khoá mục tiêu) → nhập kết quả → <b>Duyệt kết quả</b> → xuất Excel theo
            biểu mẫu gốc.
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          {canUpload && (
            <Link to="/nhap" className="rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">
              + Nhập KPI
            </Link>
          )}
          {enriched.some((r) => r.perm.approve) && (
            <button
              onClick={moCheDoDuyet}
              disabled={!trinhChieu.length}
              title={trinhChieu.length ? 'Duyệt đăng ký từng người theo danh sách đang lọc' : 'Danh sách đang lọc không có phiếu nào cần duyệt đăng ký'}
              className="flex items-center gap-2 rounded-md bg-green-700 px-4 py-2 text-sm font-medium text-white hover:bg-green-800 disabled:opacity-50"
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M1.5 2.5 H16.5 M2.5 2.5 V11.5 H15.5 V2.5 M9 11.5 V14 M5.5 16.5 L9 14 L12.5 16.5" />
              </svg>
              Chế độ duyệt
            </button>
          )}
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Cần tôi duyệt" value={counts.toApprove} active={role === 'approve' && status === 'waiting'} onClick={() => { setRole('approve'); setStatus('waiting') }} />
        <Tile label="Chờ duyệt" value={counts.pending} active={!role && status === 'waiting'} onClick={() => { setRole(''); setStatus('waiting') }} />
        <Tile label="Đã duyệt" value={counts.approved} active={!role && status === 'done'} onClick={() => { setRole(''); setStatus('done') }} />
        <Tile label="Tôi đã nhập" value={counts.mine} active={role === 'mine' && !status} onClick={() => { setRole('mine'); setStatus('') }} />
      </div>

      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3">
        <Field label="Kỳ">
          <select value={period ?? ''} onChange={(e) => setPeriod(e.target.value)} className="input">
            <option value="">Tất cả kỳ</option>
            {period && !periods.some((p) => p.period === period) && <option value={period}>{formatPeriod(period)}</option>}
            {periods.map((p) => (
              <option key={p.period} value={p.period}>
                {formatPeriod(p.period)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Trạng thái">
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="input">
            <option value="">Tất cả</option>
            <option value="waiting">Chờ duyệt (tất cả)</option>
            <option value="done">Đã duyệt (tất cả)</option>
            {Object.entries(STAGE_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Phiếu">
          <select value={role} onChange={(e) => setRole(e.target.value)} className="input">
            <option value="">Tất cả phiếu tôi xem được</option>
            <option value="mine">Tôi đã nhập</option>
            <option value="approve">Tôi là người duyệt</option>
          </select>
        </Field>
        {[
          ['mien', 'Miền'],
          ['team', 'Team'],
          ['vi_tri', 'Vị trí'],
        ].map(
          ([k, label]) =>
            orgOptions[k].length > 0 && (
              <Field key={k} label={label}>
                <select value={org[k]} onChange={(e) => setOrg((o) => ({ ...o, [k]: e.target.value }))} className="input">
                  <option value="">Tất cả</option>
                  {orgOptions[k].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </Field>
            )
        )}
        <Field label="Tìm">
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tên nhân viên / người duyệt" className="input w-56" />
        </Field>
        <div className="ml-auto flex flex-wrap gap-2">
          {approvable.length > 0 && (
            <button
              onClick={handleApproveSelected}
              disabled={!!busy}
              className="rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-60"
            >
              {busy === 'approve' ? 'Đang duyệt...' : `✓ Duyệt ${approvable.length} phiếu`}
            </button>
          )}
          {isAdmin && selRows.length > 0 && (
            <button
              onClick={handleDeleteSelected}
              disabled={!!busy}
              className="rounded-md border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-60"
            >
              {busy === 'delete' ? 'Đang xoá...' : `🗑 Xoá ${selRows.length} phiếu`}
            </button>
          )}
          <button
            onClick={handleExport}
            disabled={!!busy || !exportTargets.length}
            className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {busy === 'export' ? 'Đang xuất...' : `⬇ Xuất Excel (${selRows.length ? `${selRows.length} đã chọn` : `${filtered.length} phiếu`})`}
          </button>
        </div>
      </div>

      <Alert kind="success">{message}</Alert>
      <Alert>{error}</Alert>

      {loading ? (
        <Spinner />
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-4 text-sm text-slate-600">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={groupTeam} onChange={(e) => setGroupTeam(e.target.checked)} />
              Gom theo Team
            </label>
            {groupTeam && teamGroups.length > 1 && (
              <>
                <button onClick={() => setCollapsed(new Set())} className="text-brand-600 hover:underline">
                  Mở tất cả
                </button>
                <button
                  onClick={() => setCollapsed(new Set(teamGroups.map((g) => g.team)))}
                  className="text-brand-600 hover:underline"
                >
                  Thu gọn tất cả
                </button>
              </>
            )}
          </div>
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full min-w-[1000px] text-sm">
            <thead className="bg-slate-50 text-left text-slate-600">
              <tr>
                <th className="w-10 px-3 py-3">
                  <input type="checkbox" checked={allChecked} onChange={toggleAll} />
                </th>
                <th className="px-3 py-3 font-medium">Nhân viên</th>
                <th className="px-3 py-3 font-medium">Vị trí</th>
                <th className="px-3 py-3 font-medium">Người duyệt</th>
                <th className="px-3 py-3 font-medium">Trạng thái</th>
                <th className="px-3 py-3 text-right font-medium">Trọng số %</th>
                <th className="px-3 py-3 text-right font-medium">KQ N</th>
                <th className="px-3 py-3 text-right font-medium">KQ N+1</th>
                <th className="px-3 py-3 font-medium">Cuối cùng</th>
                <th className="px-3 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-400">
                    Không có phiếu nào.{canUpload ? ' Bấm "Nhập KPI" để bắt đầu.' : ''}
                  </td>
                </tr>
              )}
              {groupTeam
                ? teamGroups.map((g) => {
                    const open = !collapsed.has(g.team)
                    const nSel = g.list.filter((r) => selected.has(r.ev.id)).length
                    return [
                      <GroupRow
                        key={`g:${g.team}`}
                        group={g}
                        open={open}
                        checked={nSel === g.list.length}
                        partial={nSel > 0 && nSel < g.list.length}
                        onCheck={(on) => toggleMany(g.list, on)}
                        onToggle={() => toggleCollapse(g.team)}
                      />,
                      ...(open ? g.list.map(renderRow) : []),
                    ]
                  })
                : filtered.map(renderRow)}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  )

  function renderRow(r) {
                const ev = r.ev
                const needMe = isWaiting(r.stage) && r.perm.approve
                return (
                  <tr key={ev.id} className="hover:bg-slate-50">
                    <td className={`px-3 py-2 ${groupTeam ? 'pl-6' : ''}`}>
                      <input type="checkbox" checked={selected.has(ev.id)} onChange={() => toggle(ev.id)} />
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-slate-800">{r.name}</div>
                      <div className="text-xs text-slate-400">
                        {!period && `${formatPeriod(ev.period)} · `}
                        {[r.mien, r.team].filter(Boolean).join(' · ')}
                        {(r.mien || r.team) && ' · '}
                        Nhập bởi {r.uploader}
                        {ev.imported_at ? ` · ${new Date(ev.imported_at).toLocaleDateString('vi-VN')}` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-slate-700">{r.vi_tri || <span className="text-slate-300">—</span>}</td>
                    <td className="px-3 py-2 text-slate-600">{r.approver}</td>
                    <td className="px-3 py-2">
                      <StageBadge stage={r.stage} />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <WeightCell value={weights.get(ev.id)} />
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{pct(Number(ev.self_total) || null)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{pct(Number(ev.manager_total) || null)}</td>
                    <td className="px-3 py-2">
                      <GradeBadge grade={r.grade} score={r.final} />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        onClick={() => navigate(`/phieu/${ev.id}`)}
                        className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                          needMe
                            ? 'bg-blue-600 text-white hover:bg-blue-700'
                            : 'border border-slate-300 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {needMe ? 'Xem & duyệt' : r.perm.edit ? 'Sửa' : 'Xem'}
                      </button>
                    </td>
                  </tr>
                )
  }
}

const NO_TEAM = '(Chưa có team)'

// Tổng hợp 1 nhóm phiếu cho dòng mẹ
function groupSummary(list, weights) {
  const avg = (xs) => (xs.length ? round2(xs.reduce((a, b) => a + b, 0) / xs.length) : null)
  const approved = list.filter((r) => !isWaiting(r.stage)).length
  const finals = list.map((r) => r.final).filter((x) => x !== null)
  return {
    n: list.length,
    approved,
    pending: list.length - approved,
    badWeight: list.filter((r) => {
      const w = weights.get(r.ev.id)
      return w !== undefined && Math.abs(round2(w) - 100) > 0.01
    }).length,
    self: avg(list.map((r) => Number(r.ev.self_total)).filter((x) => x > 0)),
    mgr: avg(list.map((r) => Number(r.ev.manager_total)).filter((x) => x > 0)),
    final: avg(finals),
    pass: list.filter((r) => r.grade === 'ĐẠT').length,
    graded: finals.length,
    miens: [...new Set(list.map((r) => r.mien).filter(Boolean))],
  }
}

function TriCheckbox({ checked, partial, onChange }) {
  const ref = useRef(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = partial
  }, [partial])
  return <input ref={ref} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
}

// Dòng mẹ: tên team, số phiếu, trạng thái, trung bình KQ, tỷ lệ ĐẠT — bấm để thu gọn / mở
function GroupRow({ group, open, checked, partial, onCheck, onToggle }) {
  const s = group.sum
  return (
    <tr className="cursor-pointer bg-slate-100 font-medium text-slate-800 hover:bg-slate-200/70" onClick={onToggle}>
      <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
        <TriCheckbox checked={checked} partial={partial} onChange={onCheck} />
      </td>
      <td className="px-3 py-2" colSpan={3}>
        <span className="mr-2 inline-block w-3 text-slate-500">{open ? '▾' : '▸'}</span>
        {group.team}
        <span className="ml-2 text-xs font-normal text-slate-500">
          {s.n} phiếu{s.miens.length ? ` · ${s.miens.join(', ')}` : ''}
        </span>
      </td>
      <td className="px-3 py-2 text-xs font-normal">
        {s.pending > 0 && <span className="text-amber-700">{s.pending} chờ duyệt</span>}
        {s.pending > 0 && s.approved > 0 && <span className="text-slate-400"> · </span>}
        {s.approved > 0 && <span className="text-green-700">{s.approved} đã duyệt</span>}
      </td>
      <td className="px-3 py-2 text-right text-xs font-normal">
        {s.badWeight > 0 ? (
          <span className="font-semibold text-red-600">{s.badWeight} phiếu lệch</span>
        ) : (
          <span className="text-slate-400">Đủ 100%</span>
        )}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{pct(s.self)}</td>
      <td className="px-3 py-2 text-right tabular-nums">{pct(s.mgr)}</td>
      <td className="px-3 py-2 text-xs">
        {s.final === null ? (
          <span className="text-slate-400">—</span>
        ) : (
          <>
            <span className="font-semibold tabular-nums">TB {s.final}%</span>
            <span className="ml-1 font-normal text-slate-500">
              · ĐẠT {s.pass}/{s.graded}
            </span>
          </>
        )}
      </td>
      <td></td>
    </tr>
  )
}

// Tổng trọng số: đỏ khi khác 100% để người duyệt thấy ngay
function WeightCell({ value }) {
  if (value === undefined) return <span className="text-xs text-slate-400">—</span>
  const w = round2(value)
  const ok = Math.abs(w - 100) <= 0.01
  return (
    <span className={`tabular-nums ${ok ? 'text-slate-700' : 'font-semibold text-red-600'}`} title={ok ? '' : 'Tổng trọng số phải bằng 100%'}>
      {w}%
    </span>
  )
}

function Tile({ label, value, onClick, active }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-xl border bg-white p-4 text-left transition ${
        active ? 'border-brand-500 ring-1 ring-brand-500' : 'border-slate-200 hover:border-brand-300'
      }`}
    >
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{value}</div>
    </button>
  )
}
