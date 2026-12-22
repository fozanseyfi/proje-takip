-- ════════════════════════════════════════════════════════════════════
-- Proje Takip — ortak projelerde personel / makine havuzu görünürlüğü
--
-- Personel ve makine havuzu kullanıcıya bağlıdır (records.project_id = null).
-- Davetli bir kullanıcı, proje sahibinin havuzunu göremediği için puantajda
-- isimler boş görünüyordu. Aynı projede üye olunan kişilerin kullanıcıya bağlı
-- kayıtları artık OKUNABİLİR (yazma yetkisi değişmez: yalnızca sahibi).
-- ════════════════════════════════════════════════════════════════════

create or replace function public.shares_project_with(other uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.project_members a
    join public.project_members b on a.project_id = b.project_id
    where a.user_id = auth.uid() and b.user_id = other
  );
$$;

drop policy if exists records_select on public.records;
create policy records_select on public.records for select using (
  (project_id is not null and public.is_project_member(project_id))
  or (project_id is null and owner_id = auth.uid())
  or (project_id is null and kind in ('personnelMaster', 'machinesMaster') and public.shares_project_with(owner_id))
);
