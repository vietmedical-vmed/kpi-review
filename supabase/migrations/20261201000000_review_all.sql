-- ════════════════════════════════════════════════════════════════════════
-- QUYỀN "DUYỆT TẤT CẢ" (Quản lý Khối Ngoại khoa)
--
-- kpi_profiles.can_review_all: người có cờ này XEM, SỬA và DUYỆT / BỎ DUYỆT
-- mọi phiếu đánh giá, bất kể người duyệt (manager_username) là ai.
-- Khác admin: không vào Quản trị, không xoá phiếu đã duyệt.
-- Bật sẵn cho manager_knk (Quản lý Khối Ngoại khoa); admin bật/tắt ở Quản trị.
--
-- CREATE OR REPLACE giữ nguyên OID -> các RLS policy đang gọi hàm giữ nguyên.
-- Idempotent, 1 transaction. Rollback: cuối file.
-- ════════════════════════════════════════════════════════════════════════

begin;

alter table app_kpi.kpi_profiles
  add column if not exists can_review_all boolean not null default false;

create or replace function public.kpi_can_review_all()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public.kpi_is_admin() or exists (
    select 1 from app_kpi.kpi_profiles
    where username = public.current_username() and can_review_all
  );
$$;
grant execute on function public.kpi_can_review_all() to authenticated;

-- Xem
create or replace function public.kpi_can_view_eval(u text, m text, imp text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public.kpi_can_review_all()
    or (imp is not null and imp = public.current_username())
    or case
         when u is not null then u = public.current_username() or public.kpi_is_above(u)
         else m = public.current_username() or public.kpi_is_above(m)
       end;
$$;

-- Sửa (USING, dòng cũ) — gồm cả phiếu đã duyệt (bỏ duyệt)
create or replace function public.kpi_can_edit_eval(u text, m text, imp text, st text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public.kpi_can_review_all()
    or (u is null and m = public.current_username())
    or (u is not null and public.kpi_is_manager_of(u))
    or (st <> 'approved' and (
          (imp is not null and imp = public.current_username() and public.kpi_can_upload())
          or (u is not null and u = public.current_username())));
$$;

-- Ghi (WITH CHECK, dòng mới)
create or replace function public.kpi_can_write_eval(u text, m text, imp text, st text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public.kpi_can_review_all()
    or (u is null and m = public.current_username())
    or (u is not null and public.kpi_is_manager_of(u))
    or (imp is not null and imp = public.current_username() and public.kpi_can_upload())
    or (u is not null and u = public.current_username() and st <> 'approved');
$$;

-- Bật sẵn cho Quản lý Khối Ngoại khoa (nếu tài khoản tồn tại)
insert into app_kpi.kpi_profiles (username, can_review_all)
select username, true from shared.users where username = 'manager_knk'
on conflict (username) do update set can_review_all = true;

commit;

-- ─── ROLLBACK (chạy tay nếu cần) ─────────────────────────────────────────
-- Chạy lại định nghĩa kpi_can_view_eval / kpi_can_edit_eval ở migration
-- 20261127000000 và kpi_can_write_eval ở 20261130010000 (thay
-- kpi_can_review_all() bằng kpi_is_admin()), rồi:
-- drop function if exists public.kpi_can_review_all();
-- alter table app_kpi.kpi_profiles drop column if exists can_review_all;
