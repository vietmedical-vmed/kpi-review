// Thao tác dữ liệu phiếu dùng chung nhiều trang.
import { supabase } from './supabase'

const CHUNK = 100

/**
 * Xoá các phiếu (mục tiêu xoá theo nhờ ON DELETE CASCADE), rồi dọn file gốc
 * không còn phiếu nào dùng. RLS: admin xoá được mọi phiếu / file.
 * @param {Array<{id: string, source_file_id?: string}>} evs
 * @returns {Promise<number>} số phiếu đã xoá
 */
export async function deleteEvaluations(evs) {
  const ids = evs.map((e) => e.id)
  const fileIds = [...new Set(evs.map((e) => e.source_file_id).filter(Boolean))]
  let deleted = 0
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    const { data, error } = await supabase.from('evaluations').delete().in('id', chunk).select('id')
    if (error) throw new Error(`đã xoá ${deleted}/${ids.length} phiếu rồi gặp lỗi: ${error.message}`)
    deleted += data?.length || 0
  }
  for (const fid of fileIds) {
    const { count } = await supabase
      .from('evaluations')
      .select('id', { count: 'exact', head: true })
      .eq('source_file_id', fid)
    if (!count) await supabase.from('kpi_files').delete().eq('id', fid)
  }
  return deleted
}
