// ĐĂNG KÝ ĐÃ DUYỆT — nhập lại file thì chỉ lấy kết quả, mục tiêu giữ theo bản đã duyệt.
import { normalizeName } from './constants'
import { computeTotals } from './excel'

const khoa = (o) => ({
  o,
  ten: normalizeName(o.name),
  dich: normalizeName(o.target),
  do: normalizeName(o.measure_method),
})

// Mức khớp, từ chắc tới lỏng. Tên mục tiêu hay trùng nhau (vd. nhiều dòng "Công việc") nên từ mức 2
// trở đi chỉ ghép khi hai bên đều còn đúng 1 ứng viên; mập mờ thì để người nhập tự sửa file.
const MUC = [
  (a, b) => a.ten === b.ten && a.dich === b.dich && a.do === b.do && Number(a.o.weight) === Number(b.o.weight),
  (a, b) => a.ten === b.ten && a.dich === b.dich && a.do === b.do,
  (a, b) => a.ten === b.ten && (a.dich === b.dich || a.do === b.do),
  (a, b) => !!(a.dich || a.do) && a.dich === b.dich && a.do === b.do,
  (a, b) => a.ten === b.ten,
]

/**
 * Ghép kết quả trong file vào mục tiêu đã duyệt.
 *  daDuyet: mục tiêu của phiếu (có id). parsed: 1 entry của parseWorkbookFile.
 * Trả { loi, canhBao, mucTieu, totals }: mucTieu theo thứ tự đã duyệt, đủ id để gọi nhap_phieu.
 */
export function ghepKetQua(daDuyet, parsed) {
  if (!parsed.hasSelfResults && !parsed.hasManagerResults)
    return {
      loi: 'Đăng ký đã duyệt và file chưa có kết quả nên không có gì để nhập. Muốn đổi mục tiêu, người duyệt cần "Bỏ duyệt đăng ký" trước.',
      canhBao: [],
    }

  const goc = daDuyet.map(khoa)
  const file = parsed.objectives.map(khoa)
  const cap = new Map() // mục tiêu đã duyệt -> dòng trong file
  const conLai = () => [goc.filter((g) => !cap.has(g)), file.filter((f) => ![...cap.values()].includes(f))]
  MUC.forEach((khop, muc) => {
    for (const g of conLai()[0]) {
      const [cacGoc, cacFile] = conLai()
      const ungVien = cacFile.filter((f) => khop(g, f))
      if (!ungVien.length) continue
      if (muc >= 2 && (ungVien.length > 1 || cacGoc.filter((x) => khop(x, ungVien[0])).length > 1)) continue
      cap.set(g, ungVien[0])
    }
  })

  const [thieu, thua] = conLai()
  if (thieu.length || thua.length) {
    const ten = (xs) => xs.map((x) => `"${x.o.name || '(trống)'}"`).join(', ')
    return {
      loi:
        'Đăng ký đã duyệt nhưng mục tiêu trong file không khớp.' +
        (thieu.length ? ` Không tìm thấy trong file: ${ten(thieu)}.` : '') +
        (thua.length ? ` Không có trong đăng ký đã duyệt: ${ten(thua)}.` : '') +
        ' Xuất Excel từ phiếu để lấy file đúng mục tiêu rồi điền kết quả.',
      canhBao: [],
    }
  }

  const canhBao = []
  const mucTieu = goc.map((g) => {
    const f = cap.get(g)
    const khac = []
    if (g.ten !== f.ten) khac.push('tên')
    if (g.dich !== f.dich) khac.push('mục tiêu cần đạt')
    if (g.do !== f.do) khac.push('cách thức đo')
    if (Number(g.o.weight) !== Number(f.o.weight)) khac.push(`trọng số (file ${f.o.weight}%, đã duyệt ${Number(g.o.weight)}%)`)
    if (khac.length) canhBao.push(`"${g.o.name}": file khác ${khac.join(', ')} — giữ theo đăng ký đã duyệt.`)
    return {
      id: g.o.id,
      category: g.o.category,
      name: g.o.name,
      target: g.o.target,
      measure_method: g.o.measure_method,
      weight: Number(g.o.weight),
      reference_doc: f.o.reference_doc || g.o.reference_doc,
      self_result: f.o.self_result,
      manager_result: f.o.manager_result,
    }
  })
  return { loi: null, canhBao, mucTieu, totals: computeTotals(mucTieu) }
}
