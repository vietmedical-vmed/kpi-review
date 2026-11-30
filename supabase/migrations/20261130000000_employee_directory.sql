-- ════════════════════════════════════════════════════════════════════════
-- DANH MỤC NHÂN VIÊN (Miền / Team / Vị trí / Người duyệt / Trạng thái)
--
-- Phần lớn nhân viên không có tài khoản, phiếu nhận diện theo họ tên chuẩn hoá
-- (evaluations.employee_key). Bảng này gắn thông tin tổ chức cho từng họ tên để
-- lọc / gom theo Miền, Team, Vị trí. Admin cập nhật bằng file Excel.
--
--   employee_key      họ tên chuẩn hoá (bỏ dấu, chữ thường) — khớp evaluations.employee_key
--   manager_username  người duyệt mặc định khi nhập phiếu (trống = mặc định của app)
--   active            false = đã nghỉ, không tính "chưa có phiếu" ở kỳ sau
--
-- Quyền: mọi người đăng nhập được đọc (họ tên + tổ chức, không nhạy cảm);
-- chỉ admin KPI ghi.
-- Idempotent, 1 transaction. Rollback: cuối file.
-- ════════════════════════════════════════════════════════════════════════

begin;

create table if not exists app_kpi.kpi_employees (
  employee_key      text primary key,
  ho_va_ten         text not null,
  mien              text,
  team              text,
  vi_tri            text,
  manager_username  text references shared.users (username) on delete set null,
  active            boolean not null default true,
  updated_at        timestamptz not null default now(),
  updated_by        text default public.current_username()
);

create index if not exists idx_kpi_employees_manager on app_kpi.kpi_employees (manager_username);

grant select, insert, update, delete on app_kpi.kpi_employees to authenticated;
alter table app_kpi.kpi_employees enable row level security;

drop policy if exists emp_select on app_kpi.kpi_employees;
create policy emp_select on app_kpi.kpi_employees
  for select to authenticated using (true);

drop policy if exists emp_write on app_kpi.kpi_employees;
create policy emp_write on app_kpi.kpi_employees
  for all to authenticated
  using ((select public.kpi_is_admin()))
  with check ((select public.kpi_is_admin()));

commit;

-- ─── ROLLBACK (chạy tay nếu cần) ─────────────────────────────────────────
-- drop table if exists app_kpi.kpi_employees;
