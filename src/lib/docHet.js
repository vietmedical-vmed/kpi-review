// Đọc hết mọi trang của một truy vấn. Supabase trả tối đa 1.000 dòng một lượt và không báo khi cắt.
// taoTruyVan phải tạo truy vấn mới mỗi lần gọi và có thứ tự cố định (kết thúc bằng .order('id')).
const TRANG = 1000

export async function docHet(taoTruyVan) {
  const out = []
  for (let from = 0; ; from += TRANG) {
    const { data, error } = await taoTruyVan().range(from, from + TRANG - 1)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < TRANG) return out
  }
}
