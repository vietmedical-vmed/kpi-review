-- =====================================================================
-- Lưu / duyệt phiếu ở màn Chi tiết: ghi mục tiêu và phiếu trong một giao dịch
--   Trước: xoá mục tiêu, sửa từng mục tiêu, thêm mục tiêu, cập nhật phiếu bằng nhiều lệnh rời.
--   Lỗi giữa chừng thì mục tiêu đã đổi một phần mà điểm tổng vẫn là số cũ. Hai người cùng mở
--   một phiếu thì người lưu sau ghi đè người trước mà không biết.
--   Sau:  một lệnh. Lỗi ở đâu thì phiếu còn nguyên. Phiếu đã đổi từ lúc mở thì từ chối.
--
-- Hàm chạy bằng quyền của người lưu (security invoker): RLS và các trigger chặn tự duyệt
-- vẫn áp dụng như khi gọi từng lệnh.
--
-- Chạy file này TRƯỚC khi phát hành giao diện mới. Chạy lại nhiều lần được.
-- Rollback: phát hành lại giao diện cũ, rồi
--   drop function if exists app_kpi.luu_phieu(uuid, timestamptz, jsonb, jsonb, uuid[]);
-- =====================================================================
begin;

-- p_mo_luc  : updated_at của phiếu lúc người dùng mở.
-- p_phieu   : các cột cần đổi của evaluations; cột không có trong này thì giữ nguyên.
-- p_muc_tieu: mục tiêu theo thứ tự trên màn. Có id = sửa, không có id = thêm mới.
-- p_xoa     : id các mục tiêu bị xoá.
create or replace function app_kpi.luu_phieu(
  p_id uuid, p_mo_luc timestamptz, p_phieu jsonb, p_muc_tieu jsonb, p_xoa uuid[] default '{}')
returns void
language plpgsql
security invoker
set search_path to ''
as $$
declare
  r         app_kpi.evaluations%rowtype := jsonb_populate_record(null::app_kpi.evaluations, p_phieu);
  v_luc     timestamptz;
  v_can_sua int;
  v_da_sua  int;
begin
  if jsonb_typeof(p_muc_tieu) is distinct from 'array' or jsonb_array_length(p_muc_tieu) = 0 then
    raise exception 'phiếu chưa có mục tiêu nào';
  end if;

  select updated_at into v_luc from app_kpi.evaluations where id = p_id for update;
  if not found then
    raise exception 'phiếu không còn hoặc bạn không có quyền sửa' using errcode = '42501';
  end if;
  if v_luc is distinct from p_mo_luc then
    raise exception 'phiếu vừa được người khác sửa, hãy tải lại trang rồi nhập lại';
  end if;

  delete from app_kpi.objectives where evaluation_id = p_id and id = any(p_xoa);

  select count(*) into v_can_sua from jsonb_array_elements(p_muc_tieu) j where j ->> 'id' is not null;
  update app_kpi.objectives o set
    position       = m.stt,
    category       = m.j ->> 'category',
    name           = m.j ->> 'name',
    target         = m.j ->> 'target',
    measure_method = m.j ->> 'measure_method',
    weight         = coalesce((m.j ->> 'weight')::numeric, 0),
    reference_doc  = m.j ->> 'reference_doc',
    self_result    = coalesce((m.j ->> 'self_result')::numeric, 0),
    manager_result = (m.j ->> 'manager_result')::numeric
  from jsonb_array_elements(p_muc_tieu) with ordinality as m(j, stt)
  where o.id = (m.j ->> 'id')::uuid and o.evaluation_id = p_id;
  get diagnostics v_da_sua = row_count;
  if v_da_sua <> v_can_sua then
    raise exception 'có mục tiêu đã bị xoá hoặc bạn không có quyền sửa, hãy tải lại trang';
  end if;

  insert into app_kpi.objectives
    (evaluation_id, position, category, name, target, measure_method, weight, reference_doc, self_result, manager_result)
  select p_id, m.stt, m.j ->> 'category', m.j ->> 'name', m.j ->> 'target', m.j ->> 'measure_method',
         coalesce((m.j ->> 'weight')::numeric, 0), m.j ->> 'reference_doc',
         coalesce((m.j ->> 'self_result')::numeric, 0), (m.j ->> 'manager_result')::numeric
    from jsonb_array_elements(p_muc_tieu) with ordinality as m(j, stt)
   where m.j ->> 'id' is null;

  -- Cập nhật phiếu sau cùng: đổi sang "đã duyệt" trước thì policy chặn sửa mục tiêu.
  update app_kpi.evaluations e set
    self_total           = case when p_phieu ? 'self_total'           then r.self_total           else e.self_total end,
    manager_total        = case when p_phieu ? 'manager_total'        then r.manager_total        else e.manager_total end,
    registration_comment = case when p_phieu ? 'registration_comment' then r.registration_comment else e.registration_comment end,
    manager_comment      = case when p_phieu ? 'manager_comment'      then r.manager_comment      else e.manager_comment end,
    employee_name        = case when p_phieu ? 'employee_name'        then r.employee_name        else e.employee_name end,
    employee_key         = case when p_phieu ? 'employee_key'         then r.employee_key         else e.employee_key end,
    manager_username     = case when p_phieu ? 'manager_username'     then r.manager_username     else e.manager_username end,
    status               = case when p_phieu ? 'status'               then r.status               else e.status end,
    reviewed_at          = case when p_phieu ? 'reviewed_at'          then r.reviewed_at          else e.reviewed_at end,
    approved_at          = case when p_phieu ? 'approved_at'          then r.approved_at          else e.approved_at end
  where e.id = p_id;
  if not found then
    raise exception 'không có quyền cập nhật phiếu' using errcode = '42501';
  end if;
end $$;

revoke all on function app_kpi.luu_phieu(uuid, timestamptz, jsonb, jsonb, uuid[]) from public, anon;
grant execute on function app_kpi.luu_phieu(uuid, timestamptz, jsonb, jsonb, uuid[]) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
