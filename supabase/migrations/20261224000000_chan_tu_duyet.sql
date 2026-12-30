-- ════════════════════════════════════════════════════════════════════════
-- CHẶN TỰ DUYỆT VÀ TỰ CHẤM ĐIỂM N+1 QUA API
--
-- Vấn đề: RLS chỉ xét từng dòng, không so dòng cũ với dòng mới và không phân
-- biệt cột. Gọi thẳng API thì một nhân viên bất kỳ có thể:
--   a) tạo phiếu username = null, manager_username = chính mình, 'approved';
--   b) đổi phiếu CHƯA duyệt của mình (username = mình) sang dạng (a);
--   c) sửa manager_result / manager_total / manager_comment của phiếu mình.
--
-- Quy tắc sau migration này:
--   * Admin, người "duyệt tất cả", người có quyền nhập (can_upload): như cũ.
--     Người nhập vẫn ghi thẳng 'approved' được khi file đã có KQ của N+1
--     (chủ ý của migration 20261130010000).
--   * Tạo phiếu không gắn tài khoản: phải có quyền nhập (giao diện vốn đã vậy).
--   * Người duyệt không có quyền nhập: chấm, duyệt, bỏ duyệt như cũ, nhưng
--     không đổi được username, manager_username, period, imported_by.
--   * Chủ phiếu gắn tài khoản: chỉ sửa phần tự chấm khi phiếu chưa duyệt.
--
-- service_role, SQL Editor và thao tác khoá ngoại (on delete ...) không bị
-- trigger chặn, vì các ngữ cảnh đó không chịu RLS.
--
-- Migration KHÔNG sửa dữ liệu cũ. KIỂM TRA TRƯỚC (chỉ đọc): phiếu đã duyệt mà
-- không có người nhập, hoặc người nhập hiện không có quyền nhập. Kết quả cần
-- xem tay: có thể là phiếu cũ hợp lệ, hoặc người nhập đã bị thu quyền.
--
--   select e.id, e.period, e.employee_name, e.manager_username, e.imported_by,
--          e.final_total, e.created_at, e.approved_at
--   from app_kpi.evaluations e
--   left join app_kpi.kpi_profiles p on p.username = e.imported_by
--   left join shared.users u on u.username = e.imported_by
--   where e.username is null and e.status = 'approved'
--     and not (coalesce(p.can_upload, false) or coalesce(p.can_review_all, false)
--              or coalesce(p.is_admin, false) or coalesce(u.role = 'admin', false))
--   order by e.created_at desc;
--
-- Idempotent, 1 transaction. Rollback: cuối file.
-- ════════════════════════════════════════════════════════════════════════

begin;

-- ─── 1) Quyền TẠO phiếu, tách khỏi quyền sửa ─────────────────────────────
create or replace function public.kpi_can_create_eval(u text, imp text, st text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public.kpi_can_review_all()
    or (imp is not null and imp = public.current_username() and public.kpi_can_upload())
    or (u is not null and public.kpi_is_manager_of(u))
    or (u is not null and u = public.current_username() and st <> 'approved');
$$;
grant execute on function public.kpi_can_create_eval(text, text, text) to authenticated;

drop policy if exists eval_insert on app_kpi.evaluations;
create policy eval_insert on app_kpi.evaluations
  for insert to authenticated with check (
    public.kpi_can_create_eval(username, imported_by, status)
    and ((select public.kpi_is_admin())
         or not exists (select 1 from app_kpi.kpi_periods p
                        where p.period = evaluations.period and not p.is_open))
  );

-- ─── 2) Người đang đăng nhập có phải người duyệt của phiếu không ─────────
create or replace function public.kpi_is_approver_of(u text, m text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when u is null then coalesce(m = public.current_username(), false)
    else public.kpi_is_manager_of(u)
  end;
$$;
grant execute on function public.kpi_is_approver_of(text, text) to authenticated;

-- ─── 3) Trigger trên evaluations ─────────────────────────────────────────
-- SECURITY INVOKER (mặc định) là bắt buộc: row_security_active() phải xét
-- người gọi thật, không phải chủ hàm.
create or replace function app_kpi.kpi_guard_evaluation()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  j_new jsonb;
  j_old jsonb;
  k     text;
begin
  if not row_security_active('app_kpi.evaluations'::regclass) then
    return new;
  end if;
  if public.kpi_can_review_all() or public.kpi_can_upload() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.username is not null and public.kpi_is_manager_of(new.username) then
      return new;
    end if;
    -- Chủ phiếu tự tạo: phần của N+1 phải để trống
    if new.status not in ('draft', 'submitted')
       or coalesce(new.manager_total, 0) <> 0
       or nullif(new.manager_comment, '') is not null
       or nullif(new.registration_comment, '') is not null
       or new.reviewed_at is not null
       or new.approved_at is not null then
      raise exception 'Bạn không được điền phần đánh giá của N+1'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE
  j_new := to_jsonb(new);
  j_old := to_jsonb(old);

  if public.kpi_is_approver_of(old.username, old.manager_username) then
    foreach k in array array['id', 'username', 'manager_username', 'period', 'imported_by'] loop
      if j_new ->> k is distinct from j_old ->> k then
        raise exception 'Người duyệt không được đổi cột "%" của phiếu', k
          using errcode = '42501';
      end if;
    end loop;
    return new;
  end if;

  -- Chủ phiếu: mọi cột đều khoá, trừ các cột dưới đây. Cột thêm sau này cũng
  -- tự động bị khoá. final_total là cột tính sẵn, chưa có giá trị ở BEFORE.
  for k in
    select key from jsonb_object_keys(j_new) as t(key)
    where key not in ('self_total', 'final_total', 'updated_at', 'submitted_at', 'status')
  loop
    if nullif(j_new ->> k, '') is distinct from nullif(j_old ->> k, '') then
      raise exception 'Bạn không được đổi cột "%" trên phiếu của mình', k
        using errcode = '42501';
    end if;
  end loop;
  if new.status is distinct from old.status
     and not (old.status = 'draft' and new.status = 'submitted') then
    raise exception 'Bạn không được đổi trạng thái phiếu của mình'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_eval_guard on app_kpi.evaluations;
create trigger trg_eval_guard
  before insert or update on app_kpi.evaluations
  for each row execute function app_kpi.kpi_guard_evaluation();

-- ─── 4) Trigger trên objectives ──────────────────────────────────────────
create or replace function app_kpi.kpi_guard_objective()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_eval uuid;
  e      record;
begin
  if not row_security_active('app_kpi.objectives'::regclass)
     or public.kpi_can_review_all() or public.kpi_can_upload() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'UPDATE' and new.evaluation_id is distinct from old.evaluation_id then
    raise exception 'Không được chuyển mục tiêu sang phiếu khác'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then v_eval := old.evaluation_id;
  else v_eval := new.evaluation_id;
  end if;

  select ev.username, ev.manager_username into e
  from app_kpi.evaluations ev where ev.id = v_eval;

  if found and public.kpi_is_approver_of(e.username, e.manager_username) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  -- Từ đây là chủ phiếu: không đụng vào phần N+1 đã chấm.
  if tg_op = 'INSERT' then
    if coalesce(new.manager_result, 0) <> 0 or nullif(new.manager_note, '') is not null then
      raise exception 'Bạn không được điền KQ của N+1' using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.manager_result is distinct from old.manager_result
       or nullif(new.manager_note, '') is distinct from nullif(old.manager_note, '') then
      raise exception 'Bạn không được sửa KQ của N+1' using errcode = '42501';
    end if;
    if coalesce(old.manager_result, 0) <> 0 and new.weight is distinct from old.weight then
      raise exception 'N+1 đã chấm mục tiêu này, không đổi được trọng số'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if coalesce(old.manager_result, 0) <> 0 then
    raise exception 'N+1 đã chấm mục tiêu này, không xoá được' using errcode = '42501';
  end if;
  return old;
end;
$$;

drop trigger if exists trg_obj_guard on app_kpi.objectives;
create trigger trg_obj_guard
  before insert or update or delete on app_kpi.objectives
  for each row execute function app_kpi.kpi_guard_objective();

commit;

-- ─── ROLLBACK (chạy tay nếu cần; mở lại đúng lỗ hổng trên) ───────────────
-- begin;
-- drop trigger if exists trg_eval_guard on app_kpi.evaluations;
-- drop trigger if exists trg_obj_guard on app_kpi.objectives;
-- drop function if exists app_kpi.kpi_guard_evaluation();
-- drop function if exists app_kpi.kpi_guard_objective();
-- drop policy if exists eval_insert on app_kpi.evaluations;
-- create policy eval_insert on app_kpi.evaluations
--   for insert to authenticated with check (
--     public.kpi_can_write_eval(username, manager_username, imported_by, status)
--     and ((select public.kpi_is_admin())
--          or not exists (select 1 from app_kpi.kpi_periods p
--                         where p.period = evaluations.period and not p.is_open))
--   );
-- drop function if exists public.kpi_can_create_eval(text, text, text);
-- drop function if exists public.kpi_is_approver_of(text, text);
-- commit;
