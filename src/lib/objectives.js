// Đọc mục tiêu của nhiều phiếu. Supabase trả tối đa 1.000 dòng một lượt và không báo khi cắt, nên
// phải đọc theo trang; chia lô id để URL không quá dài. Thứ tự: theo phiếu, rồi theo vị trí.
import { supabase } from './supabase'

const LO = 150
const TRANG = 1000

export async function docMucTieu(ids, columns = '*') {
  const out = []
  for (let i = 0; i < ids.length; i += LO) {
    for (let from = 0; ; from += TRANG) {
      const { data, error } = await supabase
        .from('objectives')
        .select(columns)
        .in('evaluation_id', ids.slice(i, i + LO))
        .order('evaluation_id')
        .order('position')
        .order('id')
        .range(from, from + TRANG - 1)
      if (error) throw error
      out.push(...(data || []))
      if (!data || data.length < TRANG) break
    }
  }
  return out
}
