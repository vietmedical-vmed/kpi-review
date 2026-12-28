-- =====================================================================
-- Nhập KPI từ file: ghi phiếu và mục tiêu trong một giao dịch
--   Trước: trang Nhập KPI xoá mục tiêu cũ, thêm mục tiêu mới, cập nhật phiếu bằng ba lệnh rời.
--   Mất mạng sau bước xoá thì phiếu trống mục tiêu nhưng điểm tổng vẫn là số cũ.
--   Sau:  một lệnh. Lỗi ở đâu thì phiếu cũ còn nguyên; phiếu mới không được tạo.
--
-- Hàm chạy bằng quyền của người nhập (security invoker): RLS và các trigger chặn tự duyệt
-- vẫn áp dụng như khi gọi từng lệnh.
--
-- Chạy file này TRƯỚC khi phát hành giao diện mới.
-- Rollback: phát hành lại giao diện cũ, rồi
--   drop function if exists app_kpi.nhap_phieu(uuid, jsonb, jsonb);
-- =====================================================================
begin;

-- p_id      : phiếu cần ghi đè; null = tạo phiếu mới.
-- p_phieu   : các cột của evaluations sau khi nhập.
-- p_muc_tieu: danh sách mục tiêu theo thứ tự.
create or replace function app_kpi.nhap_phieu(p_id uuid, p_phieu jsonb, p_muc_tieu jsonb)
returns uuid
language plpgsql
security invoker
set search_path to ''
as $$
declare
  v_id uuid := p_id;
  r    app_kpi.evaluations%rowtype := jsonb_populate_record(null::app_kpi.evaluations, p_phieu);
begin
  if jsonb_typeof(p_muc_tieu) is distinct from 'array' or jsonb_array_length(p_muc_tieu) = 0 then
    raise exception 'không có mục tiêu nào để ghi';
  end if;

  if v_id is null then
    insert into app_kpi.evaluations
      (username, employee_name, employee_key, manager_username, period, status, imported_by)
    values (null, r.employee_name, r.employee_key, r.manager_username, r.period, 'submitted', r.imported_by)
    returning id into v_id;
  else
    perform 1 from app_kpi.evaluations where id = v_id for update;
    if not found then
      raise exception 'phiếu không còn hoặc bạn không có quyền sửa' using errcode = '42501';
    end if;
  end if;

  delete from app_kpi.objectives where evaluation_id = v_id;
  insert into app_kpi.objectives
    (evaluation_id, position, category, name, target, measure_method, weight, reference_doc, self_result, manager_result)
  select v_id, o.stt, o.j ->> 'category', o.j ->> 'name', o.j ->> 'target', o.j ->> 'measure_method',
         coalesce((o.j ->> 'weight')::numeric, 0), o.j ->> 'reference_doc',
         coalesce((o.j ->> 'self_result')::numeric, 0), (o.j ->> 'manager_result')::numeric
    from jsonb_array_elements(p_muc_tieu) with ordinality as o(j, stt);

  update app_kpi.evaluations e set
    username             = null,  -- phiếu cũ gắn tài khoản chuyển sang luồng không gắn TK
    employee_name        = r.employee_name,
    employee_key         = r.employee_key,
    manager_username     = r.manager_username,
    status               = r.status,
    self_total           = r.self_total,
    manager_total        = r.manager_total,
    registration_comment = r.registration_comment,
    manager_comment      = r.manager_comment,
    source_file          = r.source_file,
    source_file_id       = r.source_file_id,
    source_sheet         = r.source_sheet,
    imported_at          = r.imported_at,
    imported_by          = r.imported_by,
    submitted_at         = r.submitted_at,
    reviewed_at          = r.reviewed_at,
    approved_at          = r.approved_at
  where e.id = v_id;
  if not found then
    raise exception 'không có quyền cập nhật phiếu' using errcode = '42501';
  end if;
  return v_id;
end $$;

revoke all on function app_kpi.nhap_phieu(uuid, jsonb, jsonb) from public, anon;
grant execute on function app_kpi.nhap_phieu(uuid, jsonb, jsonb) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
