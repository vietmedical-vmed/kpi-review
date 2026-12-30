-- =====================================================================
-- DUYỆT ĐĂNG KÝ KPI, tách khỏi duyệt kết quả
--
--   Trước: phiếu chỉ có một trạng thái duyệt (status = 'approved'). Duyệt đăng ký đầu tháng
--   bằng trạng thái đó thì cuối tháng người nhập không ghi được kết quả.
--   Sau:  evaluations.registration_approved_at / registration_approved_by ghi việc duyệt đăng ký.
--   status giữ nghĩa cũ: duyệt kết quả.
--
-- Khi đăng ký đã duyệt:
--   * Mục tiêu khoá với MỌI người: tên, mục tiêu cần đạt, cách thức đo, trọng số, thêm / xoá dòng,
--     và "Ý kiến của N+1 khi đăng ký". Muốn đổi thì người duyệt bỏ duyệt đăng ký trước.
--   * Kết quả của N / N+1, tài liệu tham chiếu, đánh giá của N+1 vẫn ghi được như cũ.
--   * Người không phải người duyệt: không đổi được người duyệt, tên, kỳ; không xoá được phiếu.
--   * Nhập lại file chỉ ghi kết quả vào các mục tiêu đã duyệt.
-- Chỉ người duyệt của phiếu, người "duyệt tất cả" và admin được duyệt / bỏ duyệt đăng ký.
-- Tổng trọng số phải bằng 100% mới duyệt được.
--
-- service_role, SQL Editor và thao tác khoá ngoại (on delete cascade) không bị trigger chặn, vì
-- các ngữ cảnh đó không chịu RLS.
--
-- Không sửa dữ liệu cũ: mọi phiếu hiện có là "chưa duyệt đăng ký".
-- Chạy file này TRƯỚC khi phát hành giao diện mới; giao diện cũ vẫn chạy được sau khi có file này.
-- Chạy lại nhiều lần được. Rollback: cuối file.
-- =====================================================================
begin;

alter table app_kpi.evaluations
  add column if not exists registration_approved_at timestamptz,
  add column if not exists registration_approved_by text;

comment on column app_kpi.evaluations.registration_approved_at is 'Lúc duyệt đăng ký đầu tháng; null = chưa duyệt. Khác approved_at (duyệt kết quả).';
comment on column app_kpi.evaluations.registration_approved_by is 'Username người duyệt đăng ký, do trigger ghi.';

-- ─── 1) Người đang đăng nhập có phải người duyệt của phiếu không ─────────
create or replace function app_kpi.la_nguoi_duyet(u text, m text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select public.kpi_can_review_all()
    or case
         when u is null then coalesce(m = public.current_username(), false)
         else coalesce(public.kpi_is_manager_of(u), false)
       end;
$$;
revoke all on function app_kpi.la_nguoi_duyet(text, text) from public, anon;
grant execute on function app_kpi.la_nguoi_duyet(text, text) to authenticated, service_role;

-- ─── 2) Trigger trên evaluations ─────────────────────────────────────────
-- SECURITY INVOKER (mặc định) là bắt buộc: row_security_active() phải xét người gọi thật.
create or replace function app_kpi.khoa_dang_ky_phieu()
returns trigger
language plpgsql
set search_path to ''
as $$
declare
  v_duyet     boolean;
  v_trong_so  numeric;
begin
  if not row_security_active('app_kpi.evaluations'::regclass) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.registration_approved_at is not null then
      raise exception 'phiếu mới phải ở trạng thái chờ duyệt đăng ký' using errcode = '42501';
    end if;
    new.registration_approved_by := null;
    return new;
  end if;

  v_duyet := app_kpi.la_nguoi_duyet(old.username, old.manager_username);

  if tg_op = 'DELETE' then
    if old.registration_approved_at is not null and not v_duyet then
      raise exception 'đăng ký đã duyệt, chỉ người duyệt xoá được phiếu' using errcode = '42501';
    end if;
    return old;
  end if;

  -- Chưa duyệt, hoặc bỏ duyệt
  if new.registration_approved_at is null then
    if old.registration_approved_at is not null and not v_duyet then
      raise exception 'chỉ người duyệt được bỏ duyệt đăng ký' using errcode = '42501';
    end if;
    new.registration_approved_by := null;
    return new;
  end if;

  -- Duyệt
  if old.registration_approved_at is null then
    if not v_duyet then
      raise exception 'chỉ người duyệt được duyệt đăng ký' using errcode = '42501';
    end if;
    select coalesce(sum(o.weight), 0) into v_trong_so
      from app_kpi.objectives o where o.evaluation_id = new.id;
    if abs(v_trong_so - 100) > 0.01 then
      raise exception 'tổng trọng số phải bằng 100%% mới duyệt được đăng ký (đang %)', v_trong_so;
    end if;
    new.registration_approved_at := now();
    new.registration_approved_by := public.current_username();
    return new;
  end if;

  -- Đã duyệt từ trước
  new.registration_approved_at := old.registration_approved_at;
  new.registration_approved_by := old.registration_approved_by;
  if nullif(new.registration_comment, '') is distinct from nullif(old.registration_comment, '') then
    raise exception 'đăng ký đã duyệt, không đổi được ý kiến của N+1 khi đăng ký' using errcode = '42501';
  end if;
  if not v_duyet
     and (new.username, new.manager_username, new.employee_name, new.employee_key, new.period)
         is distinct from
         (old.username, old.manager_username, old.employee_name, old.employee_key, old.period) then
    raise exception 'đăng ký đã duyệt, không đổi được nhân viên, kỳ hoặc người duyệt' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_eval_khoa_dang_ky on app_kpi.evaluations;
create trigger trg_eval_khoa_dang_ky
  before insert or update or delete on app_kpi.evaluations
  for each row execute function app_kpi.khoa_dang_ky_phieu();

-- ─── 3) Trigger trên objectives ──────────────────────────────────────────
create or replace function app_kpi.khoa_dang_ky_muc_tieu()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if row_security_active('app_kpi.objectives'::regclass) then
    -- Sửa mà không đổi phần đăng ký (chỉ ghi kết quả) thì luôn được
    if tg_op = 'UPDATE'
       and new.evaluation_id = old.evaluation_id
       and new.weight is not distinct from old.weight
       and nullif(new.name, '') is not distinct from nullif(old.name, '')
       and nullif(new.target, '') is not distinct from nullif(old.target, '')
       and nullif(new.measure_method, '') is not distinct from nullif(old.measure_method, '') then
      return new;
    end if;
    if exists (
      select 1 from app_kpi.evaluations e
      where e.registration_approved_at is not null
        and e.id in (case when tg_op <> 'INSERT' then old.evaluation_id end,
                     case when tg_op <> 'DELETE' then new.evaluation_id end)
    ) then
      raise exception 'đăng ký đã duyệt, mục tiêu và trọng số đã khoá; người duyệt cần bỏ duyệt đăng ký trước'
        using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists trg_obj_khoa_dang_ky on app_kpi.objectives;
create trigger trg_obj_khoa_dang_ky
  before insert or update or delete on app_kpi.objectives
  for each row execute function app_kpi.khoa_dang_ky_muc_tieu();

-- ─── 4) Lưu phiếu: thêm cột duyệt đăng ký ────────────────────────────────
-- Khác bản 20261229200000 ở đúng một dòng: registration_approved_at.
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

  -- Cập nhật phiếu sau cùng: đổi sang "đã duyệt" trước thì không sửa được mục tiêu nữa.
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
    approved_at          = case when p_phieu ? 'approved_at'          then r.approved_at          else e.approved_at end,
    registration_approved_at = case when p_phieu ? 'registration_approved_at' then r.registration_approved_at else e.registration_approved_at end
  where e.id = p_id;
  if not found then
    raise exception 'không có quyền cập nhật phiếu' using errcode = '42501';
  end if;
end $$;

-- ─── 5) Nhập file: phiếu đã duyệt đăng ký thì chỉ ghi kết quả ────────────
-- p_muc_tieu của phiếu đã duyệt đăng ký phải có id của từng mục tiêu đã duyệt. Giao diện cũ không
-- gửi id nên bị từ chối, không ghi đè mục tiêu.
create or replace function app_kpi.nhap_phieu(p_id uuid, p_phieu jsonb, p_muc_tieu jsonb)
returns uuid
language plpgsql
security invoker
set search_path to ''
as $$
declare
  v_id     uuid := p_id;
  v_duyet  timestamptz;
  v_so     int;
  v_da_ghi int;
  r        app_kpi.evaluations%rowtype := jsonb_populate_record(null::app_kpi.evaluations, p_phieu);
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
    select registration_approved_at into v_duyet from app_kpi.evaluations where id = v_id for update;
    if not found then
      raise exception 'phiếu không còn hoặc bạn không có quyền sửa' using errcode = '42501';
    end if;
  end if;

  if v_duyet is not null then
    select count(*) into v_so from app_kpi.objectives where evaluation_id = v_id;
    update app_kpi.objectives o set
      reference_doc  = coalesce(nullif(m.j ->> 'reference_doc', ''), o.reference_doc),
      self_result    = coalesce((m.j ->> 'self_result')::numeric, 0),
      manager_result = (m.j ->> 'manager_result')::numeric
    from jsonb_array_elements(p_muc_tieu) as m(j)
    where o.id = (m.j ->> 'id')::uuid and o.evaluation_id = v_id;
    get diagnostics v_da_ghi = row_count;
    if v_da_ghi <> v_so or jsonb_array_length(p_muc_tieu) <> v_so then
      raise exception 'đăng ký đã duyệt nhưng mục tiêu trong file không khớp, hãy tải lại trang rồi chọn lại file';
    end if;

    update app_kpi.evaluations e set
      status          = r.status,
      self_total      = r.self_total,
      manager_total   = r.manager_total,
      manager_comment = r.manager_comment,
      source_file     = r.source_file,
      source_file_id  = r.source_file_id,
      source_sheet    = r.source_sheet,
      imported_at     = r.imported_at,
      imported_by     = r.imported_by,
      submitted_at    = r.submitted_at,
      reviewed_at     = r.reviewed_at,
      approved_at     = r.approved_at
    where e.id = v_id;
    if not found then
      raise exception 'không có quyền cập nhật phiếu' using errcode = '42501';
    end if;
    return v_id;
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

commit;

notify pgrst, 'reload schema';

-- ─── ROLLBACK (chạy tay nếu cần) ─────────────────────────────────────────
-- 1. Phát hành lại giao diện cũ.
-- 2. begin;
--    drop trigger if exists trg_eval_khoa_dang_ky on app_kpi.evaluations;
--    drop trigger if exists trg_obj_khoa_dang_ky on app_kpi.objectives;
--    drop function if exists app_kpi.khoa_dang_ky_phieu();
--    drop function if exists app_kpi.khoa_dang_ky_muc_tieu();
--    drop function if exists app_kpi.la_nguoi_duyet(text, text);
--    commit;
-- 3. Chạy lại 20261228000000_nhap_phieu_mot_giao_dich.sql và 20261229200000_luu_phieu_mot_giao_dich.sql.
-- 4. Hai cột mới để lại không ảnh hưởng gì. Xoá cột là mất lịch sử duyệt đăng ký:
--    alter table app_kpi.evaluations drop column registration_approved_at, drop column registration_approved_by;
