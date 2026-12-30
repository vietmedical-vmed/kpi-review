// CHẾ ĐỘ DUYỆT — duyệt ĐĂNG KÝ đầu tháng theo kiểu trình chiếu, mỗi lần 1 người.
// Mở từ trang Phiếu KPI. Danh sách người và vị trí đang xem nằm trong location.state nên
// tải lại trang vẫn đứng đúng người: { ds: [{ id, ten, phu, daDuyet }], i }.
import { useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { formatPeriod, isApproved, isRegApproved, normalizeName } from '../lib/constants'
import { boDuyetDangKy, emptyRow, loiLuu, loiPhieu, luuPhieu, tongPhieu } from '../lib/phieu'
import { AutoTextarea } from '../components/ui'
import Spinner from '../components/Spinner'

const NUT = 'min-h-[44px] rounded-md px-4 font-semibold disabled:opacity-50'
const NUT_PHU = `${NUT} border border-slate-400 bg-white text-slate-700 hover:bg-slate-50`
const O_CHU =
  'block w-full resize-none overflow-hidden rounded-md border border-slate-400 bg-white px-2 py-1.5 text-slate-900'

export default function DuyetDangKy() {
  const { state } = useLocation()
  if (!state?.ds?.length) return <Navigate to="/phieu" replace />
  return <TrinhChieu ds={state.ds} i={state.i} />
}

function TrinhChieu({ ds, i }) {
  const navigate = useNavigate()
  const nguoi = ds[i]
  const [ev, setEv] = useState(null)
  const [rows, setRows] = useState([])
  const [removed, setRemoved] = useState([])
  const [form, setForm] = useState({ employee_name: '', registration_comment: '' })
  const [dirty, setDirty] = useState(false)
  const [edit, setEdit] = useState(false)
  const [hoi, setHoi] = useState(null) // chuyển khi chưa lưu: chỉ số người cần sang, hoặc 'thoat'
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState({ ok: true, text: '' })
  const [loadError, setLoadError] = useState('')

  const ghiDs = (thayDoi, viTri = i) =>
    navigate('/duyet', { replace: true, state: { ds: ds.map((x, k) => (k === i ? { ...x, ...thayDoi } : x)), i: viTri } })

  async function taiPhieu() {
    const [{ data, error }, { data: objs, error: objErr }] = await Promise.all([
      supabase.from('evaluations').select('*').eq('id', nguoi.id).maybeSingle(),
      supabase.from('objectives').select('*').eq('evaluation_id', nguoi.id).order('position'),
    ])
    if (error || objErr) throw error || objErr
    if (!data) throw new Error('phiếu đã bị xoá hoặc bạn không còn quyền xem')
    return { data, objs }
  }

  function hienPhieu({ data, objs }) {
    setEv(data)
    setRows(objs)
    setRemoved([])
    setForm({ employee_name: data.employee_name || '', registration_comment: data.registration_comment || '' })
    setDirty(false)
    setEdit(false)
    setHoi(null)
  }

  useEffect(() => {
    let huy = false
    setEv(null)
    setDirty(false)
    setHoi(null)
    setLoadError('')
    setNote({ ok: true, text: '' })
    taiPhieu()
      .then((p) => {
        if (huy) return
        hienPhieu(p)
        if (isRegApproved(p.data) !== nguoi.daDuyet) ghiDs({ daDuyet: isRegApproved(p.data) })
      })
      .catch((e) => !huy && setLoadError('Không tải được phiếu: ' + (e.message || e)))
    return () => {
      huy = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nguoi.id])

  const daDuyet = isRegApproved(ev)
  const daChot = isApproved(ev) // đã duyệt kết quả: khoá cả phiếu
  const choSua = !!ev && !daDuyet && !daChot
  const dangSua = choSua && edit
  const tong = tongPhieu(rows)
  const ten = ev ? (choSua && !ev.username ? form.employee_name : ev.employee_name || nguoi.ten) : nguoi.ten
  const soDaDuyet = ds.filter((x) => x.daDuyet).length

  function setField(k, v) {
    setForm((f) => ({ ...f, [k]: v }))
    setDirty(true)
    setNote({ ok: true, text: '' })
  }
  function updateRow(id, k, v) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, [k]: v } : r)))
    setDirty(true)
    setNote({ ok: true, text: '' })
  }
  function removeRow(r) {
    setRows((prev) => prev.filter((x) => x.id !== r.id))
    if (!r._new) setRemoved((prev) => [...prev, r.id])
    setDirty(true)
  }

  const denNoi = (dich) => (dich === 'thoat' ? navigate('/phieu') : ghiDs({}, dich))
  const chuyen = (dich) => (dirty ? setHoi(dich) : denNoi(dich))

  // Ghi xong thì tải lại phiếu (lấy updated_at mới) và cập nhật danh sách
  async function chay(ghi, text) {
    setBusy(true)
    setNote({ ok: true, text: '' })
    try {
      await ghi()
      const p = await taiPhieu()
      hienPhieu(p)
      ghiDs({ daDuyet: isRegApproved(p.data), ten: p.data.employee_name || nguoi.ten })
      setNote({ ok: true, text })
    } catch (e) {
      setNote({ ok: false, text: loiLuu(e) })
    } finally {
      setBusy(false)
    }
  }

  function luu(them = {}) {
    const upd = { registration_comment: form.registration_comment || null, ...them }
    if (!ev.username) {
      upd.employee_name = form.employee_name.trim()
      upd.employee_key = normalizeName(form.employee_name)
    }
    return luuPhieu(ev, rows, removed, upd)
  }

  // Trả false và báo lỗi nếu phiếu chưa hợp lệ
  function hopLe() {
    const loi = loiPhieu(ev, form.employee_name, rows)
    if (loi) setNote({ ok: false, text: loi })
    return !loi
  }

  function handleSave() {
    if (hopLe()) chay(() => luu(), 'Đã lưu thay đổi.')
  }
  function handleApprove() {
    if (hopLe()) chay(() => luu({ registration_approved_at: new Date().toISOString() }), '')
  }
  function handleUnapprove() {
    chay(() => boDuyetDangKy(ev.id), 'Đã bỏ duyệt đăng ký.')
  }
  async function handleSaveAndGo() {
    const dich = hoi
    if (!hopLe()) return setHoi(null)
    setBusy(true)
    try {
      await luu()
      if (dich === 'thoat') navigate('/phieu')
      else ghiDs({ ten: ev.username ? nguoi.ten : form.employee_name.trim() }, dich)
    } catch (e) {
      setHoi(null)
      setNote({ ok: false, text: loiLuu(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex h-screen min-h-[600px] flex-col bg-slate-900 text-[15px] text-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-2 text-white md:px-6">
        <div className="flex items-center gap-4">
          <button
            onClick={() => chuyen('thoat')}
            disabled={busy}
            className="flex min-h-[44px] items-center gap-2 rounded-md border border-slate-500 px-4 font-semibold hover:bg-slate-800"
          >
            <span aria-hidden="true">✕</span>Thoát
          </button>
          <span className="font-semibold">Duyệt đăng ký KPI{ev && `, ${formatPeriod(ev.period)}`}</span>
        </div>
        <div className="flex items-center gap-4 tabular-nums">
          <span className="text-lg font-bold">
            {i + 1} / {ds.length}
          </span>
          <span className="text-slate-300">
            Đã duyệt {soDaDuyet}/{ds.length}
          </span>
          <span aria-hidden="true" className="hidden h-2 w-36 overflow-hidden rounded bg-slate-600 sm:block">
            <span className="block h-2 bg-green-400" style={{ width: `${(soDaDuyet / ds.length) * 100}%` }} />
          </span>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 pb-5">
        <NutTamGiac huong="trai" ten={ds[i - 1]?.ten} disabled={i === 0 || busy} onClick={() => chuyen(i - 1)} />

        <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[10px] bg-white">
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pb-4 pt-5 md:px-7">
            <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
                  {dangSua && !ev.username ? (
                    <input
                      aria-label="Họ tên nhân viên"
                      value={form.employee_name}
                      onChange={(e) => setField('employee_name', e.target.value)}
                      className="w-[340px] max-w-full rounded-md border border-slate-400 px-2 py-1 text-[26px] font-bold"
                    />
                  ) : (
                    <h1 className="text-[28px] font-bold leading-tight md:text-[34px]">{ten}</h1>
                  )}
                  {ev && (
                    <span
                      className={`rounded-full px-3 py-0.5 text-sm font-semibold ${
                        daDuyet ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {daDuyet ? 'Đã duyệt đăng ký' : 'Chờ duyệt đăng ký'}
                    </span>
                  )}
                </div>
                {nguoi.phu && <p className="mt-1.5 text-base text-slate-600">{nguoi.phu}</p>}
              </div>
              {ev && (
                <div className="flex flex-wrap gap-x-10 gap-y-2 tabular-nums">
                  <div>
                    <div className="text-sm text-slate-500">Số mục tiêu</div>
                    <div className="text-[40px] font-bold leading-tight">{rows.length}</div>
                  </div>
                  <div>
                    <div className="text-sm text-slate-500">Tổng trọng số</div>
                    <div className="flex items-center gap-3">
                      <span className={`text-[40px] font-bold leading-tight ${tong.weightOk ? '' : 'text-red-700'}`}>{tong.weight}%</span>
                      <span
                        className={`rounded-full px-3 py-1 font-bold ${
                          tong.weightOk ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {tong.weightOk ? 'Đủ 100%' : 'Lệch'}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {loadError && <p className="font-semibold text-red-700">{loadError}</p>}
            {!ev && !loadError && <Spinner />}

            {ev && (
              <>
                <div className="shrink-0 overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full min-w-[860px] table-fixed text-left text-lg leading-normal">
                    <thead className="bg-slate-50 text-[15px] text-slate-600">
                      <tr>
                        <th className="w-[6%] px-3.5 py-2.5 font-semibold">STT</th>
                        <th className="w-[22%] px-3.5 py-2.5 font-semibold">Tên mục tiêu</th>
                        <th className="w-[30%] px-3.5 py-2.5 font-semibold">Cách thức đo</th>
                        <th className="w-[11%] px-3.5 py-2.5 text-right font-semibold">Trọng số %</th>
                        <th className="w-[31%] px-3.5 py-2.5 font-semibold">Mục tiêu cần đạt</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 border-y border-slate-100 align-top">
                      {rows.map((r, k) => (
                        <tr key={r.id}>
                          <td className="px-3.5 py-3">
                            {k + 1}
                            {dangSua && (
                              <button
                                onClick={() => removeRow(r)}
                                className="-ml-2 block min-h-[44px] px-2 text-[15px] text-red-700 hover:underline"
                              >
                                Xoá
                              </button>
                            )}
                          </td>
                          <td className="px-3.5 py-3 font-semibold">
                            <OChu nhan="Tên mục tiêu" value={r.name} sua={dangSua} onChange={(v) => updateRow(r.id, 'name', v)} />
                          </td>
                          <td className="px-3.5 py-3">
                            <OChu nhan="Cách thức đo" value={r.measure_method} sua={dangSua} onChange={(v) => updateRow(r.id, 'measure_method', v)} />
                          </td>
                          <td className="px-3.5 py-3 text-right font-bold tabular-nums">
                            {dangSua ? (
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="0.5"
                                aria-label="Trọng số"
                                value={r.weight ?? ''}
                                onChange={(e) => updateRow(r.id, 'weight', e.target.value)}
                                className="min-h-[44px] w-full rounded-md border border-slate-400 px-2 text-right"
                              />
                            ) : (
                              Number(r.weight) || 0
                            )}
                          </td>
                          <td className="px-3.5 py-3">
                            <OChu nhan="Mục tiêu cần đạt" value={r.target} sua={dangSua} onChange={(v) => updateRow(r.id, 'target', v)} />
                          </td>
                        </tr>
                      ))}
                      {!rows.length && (
                        <tr>
                          <td colSpan={5} className="px-3.5 py-6 text-center text-slate-500">
                            Phiếu chưa có mục tiêu nào.
                          </td>
                        </tr>
                      )}
                    </tbody>
                    <tfoot className="bg-slate-50 font-bold">
                      <tr>
                        <td className="px-3.5 py-3" />
                        <td className="px-3.5 py-3" colSpan={2}>
                          Tổng trọng số
                        </td>
                        <td className={`px-3.5 py-3 text-right tabular-nums ${tong.weightOk ? '' : 'text-red-700'}`}>{tong.weight}%</td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
                {dangSua && (
                  <button
                    onClick={() => {
                      setRows((prev) => [...prev, emptyRow()])
                      setDirty(true)
                    }}
                    className="min-h-[44px] shrink-0 self-start rounded-md border border-dashed border-slate-400 px-4 text-slate-700 hover:border-brand-400 hover:text-brand-600"
                  >
                    + Thêm mục tiêu
                  </button>
                )}
                <div className="shrink-0">
                  <label htmlFor="y-kien" className="mb-1.5 block text-base font-semibold">
                    Ý kiến của N+1 khi đăng ký
                  </label>
                  {choSua ? (
                    <AutoTextarea
                      id="y-kien"
                      minRows={2}
                      placeholder="Nhập ý kiến (nếu có)"
                      value={form.registration_comment}
                      onChange={(v) => setField('registration_comment', v)}
                      className={`${O_CHU} text-[17px]`}
                    />
                  ) : (
                    <div className="whitespace-pre-wrap break-words text-[17px] text-slate-700">
                      {ev.registration_comment || 'Không có ý kiến.'}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {ev && (
            <div
              className={`flex flex-wrap items-center gap-3 border-t border-slate-200 px-4 py-3 md:px-7 ${
                hoi !== null ? 'bg-amber-100' : 'bg-slate-50'
              }`}
            >
              {hoi !== null ? (
                <>
                  <span className="font-semibold text-amber-900">Phiếu của {ten} có thay đổi chưa lưu.</span>
                  <div className="ml-auto flex flex-wrap gap-3">
                    <button onClick={() => setHoi(null)} disabled={busy} className={NUT_PHU}>
                      Ở lại
                    </button>
                    <button
                      onClick={() => denNoi(hoi)}
                      disabled={busy}
                      className={`${NUT} border border-red-700 bg-white text-red-700 hover:bg-red-50`}
                    >
                      Bỏ thay đổi
                    </button>
                    <button onClick={handleSaveAndGo} disabled={busy} className={`${NUT} bg-brand-700 text-white hover:bg-brand-600`}>
                      {busy ? 'Đang lưu...' : hoi === 'thoat' ? 'Lưu rồi thoát' : 'Lưu rồi chuyển'}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {choSua && (
                    <>
                      <button onClick={() => setEdit((x) => !x)} disabled={busy} className={NUT_PHU}>
                        {edit ? 'Xong phần sửa' : 'Sửa nội dung'}
                      </button>
                      <button onClick={handleSave} disabled={busy || !dirty} className={NUT_PHU}>
                        Lưu thay đổi
                      </button>
                    </>
                  )}
                  <span role="status" className={`font-semibold ${note.text && !note.ok ? 'text-red-700' : dirty ? 'text-amber-800' : 'text-green-800'}`}>
                    {note.text ||
                      (dirty
                        ? 'Có thay đổi chưa lưu'
                        : daChot
                          ? 'Phiếu đã duyệt kết quả nên bị khoá.'
                          : daDuyet
                            ? 'Đăng ký đã duyệt, mục tiêu đã khoá.'
                            : '')}
                  </span>
                  {choSua && (
                    <button
                      onClick={handleApprove}
                      disabled={busy}
                      className="ml-auto min-h-[48px] min-w-[200px] rounded-md bg-green-700 px-7 text-[17px] font-bold text-white hover:bg-green-800 disabled:opacity-60"
                    >
                      {busy ? 'Đang xử lý...' : dirty ? 'Lưu & duyệt đăng ký' : 'Duyệt đăng ký'}
                    </button>
                  )}
                  {daDuyet && !daChot && (
                    <button
                      onClick={handleUnapprove}
                      disabled={busy}
                      className="ml-auto min-h-[48px] min-w-[180px] rounded-md border border-amber-800 bg-white px-7 text-[17px] font-bold text-amber-800 hover:bg-amber-50 disabled:opacity-60"
                    >
                      Bỏ duyệt
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </section>

        <NutTamGiac huong="phai" ten={ds[i + 1]?.ten} disabled={i === ds.length - 1 || busy} onClick={() => chuyen(i + 1)} />
      </main>
    </div>
  )
}

function NutTamGiac({ huong, ten, disabled, onClick }) {
  return (
    <div className="flex w-12 shrink-0 flex-col items-center justify-center gap-2 md:w-[104px]">
      <button
        onClick={onClick}
        disabled={disabled}
        aria-label={huong === 'trai' ? 'Người trước' : 'Người tiếp theo'}
        className="grid h-[140px] w-full place-items-center text-white hover:text-brand-300 disabled:text-slate-600"
      >
        <svg viewBox="0 0 44 72" className="h-[52px] w-8 md:h-[98px] md:w-[60px]" aria-hidden="true">
          <path
            d={huong === 'trai' ? 'M38 6 L6 36 L38 66 Z' : 'M6 6 L38 36 L6 66 Z'}
            fill="currentColor"
            stroke="currentColor"
            strokeWidth="6"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <span className="hidden min-h-[58px] px-2 text-center text-sm text-slate-300 md:block">{ten}</span>
    </div>
  )
}

// Ô chữ của mục tiêu: xem thì hiện đủ, trống thì báo đỏ để người duyệt thấy ngay
function OChu({ nhan, value, sua, onChange }) {
  if (sua) return <AutoTextarea aria-label={nhan} minRows={2} value={value || ''} onChange={onChange} className={O_CHU} />
  if (!value?.trim()) return <span className="font-normal text-red-700">Chưa điền</span>
  return <div className="whitespace-pre-wrap break-words">{value}</div>
}
