-- ════════════════════════════════════════════════════════════════════════
-- NHẬP FILE ĐÃ CÓ KẾT QUẢ N+1 -> PHIẾU "ĐÃ DUYỆT"
--
-- File tổng hợp thường làm SAU khi N+1 đã chấm/duyệt. Quy tắc mới: phiếu nhập có
-- KQ của N+1 được ghi thẳng trạng thái 'approved'. Trước đây WITH CHECK cấm người
-- nhập (không phải người duyệt) ghi status = 'approved'.
--
-- Tách quyền:
--   kpi_can_edit_eval  (USING, dòng CŨ)  — như cũ: người nhập chỉ sửa phiếu CHƯA duyệt
--   kpi_can_write_eval (WITH CHECK, dòng MỚI) — người nhập (còn quyền nhập) được ghi
--                       phiếu ở mọi trạng thái, kể cả 'approved'
-- => người nhập tạo / cập nhật phiếu chưa duyệt thành "Đã duyệt" được, nhưng phiếu
--    ĐÃ duyệt thì vẫn chỉ người duyệt / admin sửa hoặc bỏ duyệt.
-- Idempotent, 1 transaction. Rollback: cuối file.
-- ════════════════════════════════════════════════════════════════════════

begin;

create or replace function public.kpi_can_write_eval(u text, m text, imp text, st text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public.kpi_is_admin()
    or (u is null and m = public.current_username())
    or (u is not null and public.kpi_is_manager_of(u))
    or (imp is not null and imp = public.current_username() and public.kpi_can_upload())
    or (u is not null and u = public.current_username() and st <> 'approved');
$$;
grant execute on function public.kpi_can_write_eval(text, text, text, text) to authenticated;

drop policy if exists eval_insert on app_kpi.evaluations;
create policy eval_insert on app_kpi.evaluations
  for insert to authenticated with check (
    public.kpi_can_write_eval(username, manager_username, imported_by, status)
    and ((select public.kpi_is_admin())
         or not exists (select 1 from app_kpi.kpi_periods p
                        where p.period = evaluations.period and not p.is_open))
  );

drop policy if exists eval_update on app_kpi.evaluations;
create policy eval_update on app_kpi.evaluations
  for update to authenticated
  using (public.kpi_can_edit_eval(username, manager_username, imported_by, status))
  with check (public.kpi_can_write_eval(username, manager_username, imported_by, status));

commit;

-- ─── ROLLBACK (chạy tay nếu cần) ─────────────────────────────────────────
-- begin;
-- drop policy if exists eval_insert on app_kpi.evaluations;
-- create policy eval_insert on app_kpi.evaluations for insert to authenticated with check (
--   public.kpi_can_edit_eval(username, manager_username, imported_by, status)
--   and ((select public.kpi_is_admin()) or not exists (select 1 from app_kpi.kpi_periods p
--        where p.period = evaluations.period and not p.is_open)));
-- drop policy if exists eval_update on app_kpi.evaluations;
-- create policy eval_update on app_kpi.evaluations for update to authenticated
--   using (public.kpi_can_edit_eval(username, manager_username, imported_by, status))
--   with check (public.kpi_can_edit_eval(username, manager_username, imported_by, status));
-- drop function if exists public.kpi_can_write_eval(text, text, text, text);
-- commit;
