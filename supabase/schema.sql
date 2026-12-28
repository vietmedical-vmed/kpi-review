-- =============================================================
--  SCHEMA — Ứng dụng đánh giá KPI hàng tháng
--
--  Toàn bộ bảng riêng của app nằm trong schema app_kpi (đã tách khỏi public
--  để tách bạch với các app khác trong cùng project). DÙNG CHUNG bảng
--  shared.users sẵn có của DA project (login + khoá ngoại).
--  Đăng nhập qua Edge Function (verify sha256) → cấp JWT có claim "username".
--  Chạy toàn bộ file này trong Supabase: SQL Editor > New query
--
--  LƯU Ý: sau khi chạy, thêm "app_kpi" vào Settings → API → Exposed schemas
--  thì web (anon/authenticated) mới đọc được.
-- =============================================================

-- ---------- 0a. SCHEMA RIÊNG CHO APP ----------
create schema if not exists app_kpi;
grant usage on schema app_kpi to anon, authenticated, service_role;
-- anon (chưa đăng nhập) không được quyền mặc định nào; revoke để gỡ quyền đã cấp ở lần chạy cũ.
alter default privileges in schema app_kpi revoke all on tables from anon;
alter default privileges in schema app_kpi revoke all on sequences from anon;
alter default privileges in schema app_kpi
  grant select, insert, update, delete on tables to authenticated, service_role;
alter default privileges in schema app_kpi
  grant usage, select on sequences to authenticated, service_role;

-- ---------- 0b. ĐẢM BẢO users.username là UNIQUE/PK (bảng dùng chung) ----------
-- (Cần thiết để các bảng KPI tạo khoá ngoại trỏ tới username)
do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    where t.relname = 'users'
      and t.relnamespace = 'shared'::regnamespace
      and c.contype in ('p', 'u')
      and c.conkey = array[
        (select attnum from pg_attribute
          where attrelid = t.oid and attname = 'username')
      ]
  ) then
    alter table shared.users
      add constraint users_username_key unique (username);
  end if;
end $$;

-- ---------- 1. BẢNG HỒ SƠ KPI (companion, không đụng bảng users) ----------
-- Lưu quan hệ quản lý trực tiếp + quyền admin cho riêng phần KPI
create table if not exists app_kpi.kpi_profiles (
  username          text primary key
                    references shared.users (username) on delete cascade,
  manager_username  text references shared.users (username) on delete set null,
  is_admin          boolean not null default false,
  created_at        timestamptz not null default now()
);

-- ---------- 2. BẢNG KỲ ĐÁNH GIÁ ----------
create table if not exists app_kpi.kpi_periods (
  period      text primary key,          -- 'YYYY-MM'
  is_open     boolean not null default true,
  note        text,
  created_at  timestamptz not null default now()
);

-- ---------- 3. BẢNG PHIẾU ĐÁNH GIÁ ----------
create table if not exists app_kpi.evaluations (
  id              uuid primary key default gen_random_uuid(),
  username        text not null references shared.users (username) on delete cascade,
  period          text not null references app_kpi.kpi_periods (period),
  status          text not null default 'draft'
                  check (status in ('draft', 'submitted', 'reviewed', 'approved')),
  self_total      numeric(6, 2) not null default 0,
  manager_total   numeric(6, 2) not null default 0,
  manager_comment text,                    -- "ĐÁNH GIÁ CỦA N+1"
  registration_comment text,               -- "Ý KIẾN CỦA N+1" lúc đăng ký đầu tháng
  source_file     text,                    -- file Excel nhập gần nhất
  imported_at     timestamptz,
  imported_by     text,
  -- KẾT QUẢ CUỐI CÙNG theo mẫu chuẩn: IF(KQ N+1 = 0, KQ N, KQ N+1)
  final_total     numeric(6, 2) generated always as (
                    case when coalesce(manager_total, 0) = 0 then self_total
                         else manager_total end
                  ) stored,
  submitted_at    timestamptz,
  reviewed_at     timestamptz,
  approved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (username, period)
);

-- ---------- 4. BẢNG DÒNG MỤC TIÊU KPI ----------
create table if not exists app_kpi.objectives (
  id                uuid primary key default gen_random_uuid(),
  evaluation_id     uuid not null references app_kpi.evaluations (id) on delete cascade,
  position          int not null default 1,
  category          text,
  name              text,
  target            text,
  measure_method    text,
  weight            numeric(5, 2) not null default 0,
  reference_doc     text,
  self_result       numeric(5, 2) not null default 0,
  self_explanation  text,
  manager_result    numeric(5, 2),
  manager_note      text,
  created_at        timestamptz not null default now()
);

create index if not exists idx_objectives_eval on app_kpi.objectives (evaluation_id);
create index if not exists idx_evaluations_user on app_kpi.evaluations (username);
create index if not exists idx_evaluations_period on app_kpi.evaluations (period);
create index if not exists idx_kpi_profiles_mgr on app_kpi.kpi_profiles (manager_username);

-- ---------- 5. VIEW an toàn để đọc thông tin người dùng ----------
-- Chỉ lộ cột không nhạy cảm (KHÔNG có password_hash / salt).
-- View chạy quyền owner nên bỏ qua RLS (nếu có) trên bảng users.
create or replace view app_kpi.kpi_users as
  select username, ho_va_ten, role as da_role, mien, bu
  from shared.users;

-- Thu hết rồi chỉ cấp SELECT cho người đã đăng nhập. Bắt buộc có revoke: quyền mặc định của schema
-- cấp cả insert/update/delete, mà view này ghi thẳng được vào shared.users (kể cả cột role).
revoke all on app_kpi.kpi_users from public, anon, authenticated;
grant select on app_kpi.kpi_users to authenticated;

-- =============================================================
--  HÀM HỖ TRỢ — nhận diện người dùng qua claim "username" trong JWT
--  (giữ ở schema public: dùng chung, ổn định OID cho RLS policy)
-- =============================================================
create or replace function public.current_username()
returns text
language sql
stable
as $$
  select coalesce(auth.jwt() ->> 'username', '');
$$;

create or replace function public.kpi_is_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from app_kpi.kpi_profiles
    where username = public.current_username() and is_admin
  ) or exists (
    -- Admin của DA cũng là admin KPI
    select 1 from shared.users
    where username = public.current_username() and role = 'admin'
  );
$$;

create or replace function public.kpi_is_manager_of(target text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from app_kpi.kpi_profiles
    where username = target and manager_username = public.current_username()
  );
$$;

-- Quản lý trực tiếp HOẶC gián tiếp (mọi cấp) của target — chỉ dùng cho quyền XEM
create or replace function public.kpi_is_above(target text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  with recursive chain as (
    select p.manager_username, 1 as depth
    from app_kpi.kpi_profiles p
    where p.username = target
    union all
    select p.manager_username, c.depth + 1
    from chain c
    join app_kpi.kpi_profiles p on p.username = c.manager_username
    where c.manager_username is not null and c.depth < 15
  )
  select exists (
    select 1 from chain
    where manager_username = public.current_username()
  );
$$;

grant execute on function public.kpi_is_above(text) to authenticated;

-- Tự cập nhật updated_at
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_eval_touch on app_kpi.evaluations;
create trigger trg_eval_touch
  before update on app_kpi.evaluations
  for each row execute function public.touch_updated_at();

-- =============================================================
--  ROW LEVEL SECURITY
-- =============================================================
alter table app_kpi.kpi_profiles enable row level security;
alter table app_kpi.kpi_periods  enable row level security;
alter table app_kpi.evaluations  enable row level security;
alter table app_kpi.objectives   enable row level security;

-- ---------- RLS: kpi_profiles ----------
-- Ai đăng nhập cũng xem được (để hiển thị quản lý, danh sách)
drop policy if exists kpi_profiles_select on app_kpi.kpi_profiles;
create policy kpi_profiles_select on app_kpi.kpi_profiles
  for select to authenticated using (true);

-- Chỉ admin được sửa quan hệ quản lý / quyền admin
drop policy if exists kpi_profiles_admin_write on app_kpi.kpi_profiles;
create policy kpi_profiles_admin_write on app_kpi.kpi_profiles
  for all to authenticated
  using (kpi_is_admin())
  with check (kpi_is_admin());

-- ---------- RLS: kpi_periods ----------
drop policy if exists periods_select on app_kpi.kpi_periods;
create policy periods_select on app_kpi.kpi_periods
  for select to authenticated using (true);

drop policy if exists periods_admin_all on app_kpi.kpi_periods;
create policy periods_admin_all on app_kpi.kpi_periods
  for all to authenticated
  using (kpi_is_admin())
  with check (kpi_is_admin());

-- ---------- RLS: evaluations ----------
drop policy if exists eval_select on app_kpi.evaluations;
-- Xem: bản thân, quản lý mọi cấp phía trên (skip-level), admin.
-- Sửa/chấm vẫn chỉ quản lý TRỰC TIẾP (eval_update bên dưới).
create policy eval_select on app_kpi.evaluations
  for select to authenticated using (
    username = (select current_username())
    or kpi_is_above(username)
    or (select kpi_is_admin())
  );

-- Kỳ đánh giá TỰ TẠO: trigger thêm dòng kpi_periods khi tạo phiếu đầu tiên của kỳ
-- (định dạng YYYY-MM, trong khoảng 24 tháng trước .. tháng sau). Khớp src/lib/periods.js.
create or replace function app_kpi.kpi_autocreate_period()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  cur  date := date_trunc('month', (now() at time zone 'Asia/Ho_Chi_Minh'))::date;
  per  date;
begin
  if new.period is null or new.period !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Kỳ đánh giá không hợp lệ: "%" (định dạng YYYY-MM)', new.period;
  end if;
  per := to_date(new.period || '-01', 'YYYY-MM-DD');
  if per > cur + interval '1 month' or per < cur - interval '24 months' then
    raise exception 'Kỳ % nằm ngoài khoảng cho phép (24 tháng trước đến tháng sau)', new.period;
  end if;
  insert into app_kpi.kpi_periods (period, is_open, note)
  values (new.period, true, 'Tự tạo')
  on conflict (period) do nothing;
  return new;
end;
$$;

revoke all on function app_kpi.kpi_autocreate_period() from public, anon, authenticated;

drop trigger if exists trg_eval_autoperiod on app_kpi.evaluations;
create trigger trg_eval_autoperiod
  before insert on app_kpi.evaluations
  for each row execute function app_kpi.kpi_autocreate_period();

-- Tạo phiếu: cho chính mình, hoặc quản lý tạo cho cấp dưới (nhập Excel hàng loạt),
-- với điều kiện kỳ KHÔNG bị khoá (kỳ chưa có dòng = đang mở, trigger trên tự tạo).
-- Admin tạo được mọi trường hợp.
drop policy if exists eval_insert on app_kpi.evaluations;
create policy eval_insert on app_kpi.evaluations
  for insert to authenticated with check (
    ((username = (select current_username()) or kpi_is_manager_of(username))
      and not exists (select 1 from app_kpi.kpi_periods p
                      where p.period = evaluations.period and not p.is_open))
    or (select kpi_is_admin())
  );

drop policy if exists eval_update on app_kpi.evaluations;
create policy eval_update on app_kpi.evaluations
  for update to authenticated
  using (
    username = current_username()
    or kpi_is_manager_of(username)
    or kpi_is_admin()
  )
  with check (
    username = current_username()
    or kpi_is_manager_of(username)
    or kpi_is_admin()
  );

drop policy if exists eval_delete on app_kpi.evaluations;
create policy eval_delete on app_kpi.evaluations
  for delete to authenticated using (
    (username = current_username() and status = 'draft')
    or kpi_is_admin()
  );

-- ---------- RLS: objectives (suy ra từ phiếu chứa nó) ----------
drop policy if exists obj_select on app_kpi.objectives;
create policy obj_select on app_kpi.objectives
  for select to authenticated using (
    exists (
      select 1 from app_kpi.evaluations e
      where e.id = objectives.evaluation_id
        and (e.username = (select current_username())
             or kpi_is_above(e.username)
             or (select kpi_is_admin()))
    )
  );

drop policy if exists obj_write on app_kpi.objectives;
create policy obj_write on app_kpi.objectives
  for all to authenticated
  using (
    exists (
      select 1 from app_kpi.evaluations e
      where e.id = objectives.evaluation_id
        and (e.username = current_username()
             or kpi_is_manager_of(e.username)
             or kpi_is_admin())
    )
  )
  with check (
    exists (
      select 1 from app_kpi.evaluations e
      where e.id = objectives.evaluation_id
        and (e.username = current_username()
             or kpi_is_manager_of(e.username)
             or kpi_is_admin())
    )
  );

-- =============================================================
--  KHỞI TẠO DỮ LIỆU
-- =============================================================
-- Tạo hồ sơ KPI cho toàn bộ user hiện có của DA
insert into app_kpi.kpi_profiles (username)
select username from shared.users
on conflict (username) do nothing;

-- Mở kỳ tháng hiện tại (các kỳ sau tự tạo qua trigger)
insert into app_kpi.kpi_periods (period, is_open, note)
values (to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM'), true, 'Tự tạo')
on conflict (period) do nothing;

-- ĐẶT ADMIN ĐẦU TIÊN: thay 'ten_dang_nhap_cua_ban' bằng username của bạn
-- update app_kpi.kpi_profiles set is_admin = true where username = 'ten_dang_nhap_cua_ban';

-- =============================================================
--  NHÂN VIÊN KHÔNG CÓ TÀI KHOẢN
--  (thay thế các policy evaluations/objectives ở trên; xem migration
--   20261120030000_employees_without_account.sql)
-- =============================================================
alter table app_kpi.evaluations alter column username drop not null;

alter table app_kpi.evaluations
  add column if not exists employee_name    text,
  add column if not exists employee_key     text,
  add column if not exists manager_username text
    references shared.users (username) on delete set null;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'evaluations_identity_chk'
                   and conrelid = 'app_kpi.evaluations'::regclass) then
    alter table app_kpi.evaluations
      add constraint evaluations_identity_chk
      check (username is not null
             or (employee_key is not null and manager_username is not null));
  end if;
end $$;

create unique index if not exists uq_eval_noaccount_period
  on app_kpi.evaluations (employee_key, manager_username, period)
  where username is null;

create index if not exists idx_evaluations_manager
  on app_kpi.evaluations (manager_username);

-- ─── Hàm quyền ───────────────────────────────────────────────────────────
create or replace function public.kpi_can_view_eval(u text, m text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when u is not null then
      u = public.current_username() or public.kpi_is_above(u) or public.kpi_is_admin()
    else
      m = public.current_username() or public.kpi_is_above(m) or public.kpi_is_admin()
  end;
$$;

create or replace function public.kpi_can_edit_eval(u text, m text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when u is not null then
      u = public.current_username() or public.kpi_is_manager_of(u) or public.kpi_is_admin()
    else
      m = public.current_username() or public.kpi_is_admin()
  end;
$$;

grant execute on function public.kpi_can_view_eval(text, text) to authenticated;
grant execute on function public.kpi_can_edit_eval(text, text) to authenticated;

-- ─── Policies evaluations ────────────────────────────────────────────────
drop policy if exists eval_select on app_kpi.evaluations;
create policy eval_select on app_kpi.evaluations
  for select to authenticated
  using (public.kpi_can_view_eval(username, manager_username));

drop policy if exists eval_insert on app_kpi.evaluations;
create policy eval_insert on app_kpi.evaluations
  for insert to authenticated with check (
    (select public.kpi_is_admin())
    or (public.kpi_can_edit_eval(username, manager_username)
        and not exists (select 1 from app_kpi.kpi_periods p
                        where p.period = evaluations.period and not p.is_open))
  );

drop policy if exists eval_update on app_kpi.evaluations;
create policy eval_update on app_kpi.evaluations
  for update to authenticated
  using (public.kpi_can_edit_eval(username, manager_username))
  with check (public.kpi_can_edit_eval(username, manager_username));

drop policy if exists eval_delete on app_kpi.evaluations;
create policy eval_delete on app_kpi.evaluations
  for delete to authenticated using (
    (select public.kpi_is_admin())
    or (status = 'draft' and (
          username = (select public.current_username())
          or (username is null and manager_username = (select public.current_username()))))
  );

-- ─── Policies objectives ─────────────────────────────────────────────────
drop policy if exists obj_select on app_kpi.objectives;
create policy obj_select on app_kpi.objectives
  for select to authenticated using (
    exists (select 1 from app_kpi.evaluations e
            where e.id = objectives.evaluation_id
              and public.kpi_can_view_eval(e.username, e.manager_username))
  );

drop policy if exists obj_write on app_kpi.objectives;
create policy obj_write on app_kpi.objectives
  for all to authenticated
  using (
    exists (select 1 from app_kpi.evaluations e
            where e.id = objectives.evaluation_id
              and public.kpi_can_edit_eval(e.username, e.manager_username))
  )
  with check (
    exists (select 1 from app_kpi.evaluations e
            where e.id = objectives.evaluation_id
              and public.kpi_can_edit_eval(e.username, e.manager_username))
  );
