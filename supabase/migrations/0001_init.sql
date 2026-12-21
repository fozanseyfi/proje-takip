-- ════════════════════════════════════════════════════════════════════
-- Proje Takip — Supabase şeması v1
--
-- Uygulamanın istemci veri modeli (Zustand store) birebir korunur:
--   projects        — her proje bir satır (data jsonb = Project)
--   project_members — kim hangi projede, hangi rolde
--   records         — tüm koleksiyonlar (wbs, puantaj, günlük rapor, satın alma…)
--                     kind + id ile tek tabloda; data jsonb = kaydın kendisi
--   project_maps    — proje başına büyük haritalar (planned, realized, baseline…)
--   profiles        — auth.users ile eşleşen kullanıcı profili
--   Storage: "photos" bucket'ı — yol: {projectId}/{dosya}
--
-- Güvenlik (RLS): kullanıcı yalnızca üyesi olduğu projelerin verisini görür.
-- "viewer" rolü yalnızca okur; diğer roller yazabilir. Proje sahibi her şeyi yapar.
--
-- Çalıştırma: Supabase → SQL Editor → bu dosyanın tamamını yapıştır → Run.
-- Tekrar çalıştırılabilir (idempotent).
-- ════════════════════════════════════════════════════════════════════

-- ─── Profiller ───
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text not null default '',
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ─── Projeler ───
create table if not exists public.projects (
  id text primary key,
  owner_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.project_members (
  project_id text not null references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'viewer'
    check (role in ('owner', 'project_manager', 'field_engineer', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index if not exists project_members_user_idx on public.project_members (user_id);

-- Proje oluşturulunca sahibi otomatik üye olur
create or replace function public.add_project_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.project_members (project_id, user_id, role)
  values (new.id, new.owner_id, 'owner')
  on conflict (project_id, user_id) do update set role = 'owner';
  return new;
end;
$$;

drop trigger if exists on_project_created on public.projects;
create trigger on_project_created
  after insert on public.projects
  for each row execute function public.add_project_owner();

-- ─── Yetki yardımcıları (RLS döngüsünü önlemek için security definer) ───
create or replace function public.is_project_member(pid text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.project_members m
    where m.project_id = pid and m.user_id = auth.uid()
  );
$$;

create or replace function public.can_edit_project(pid text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.project_members m
    where m.project_id = pid and m.user_id = auth.uid() and m.role <> 'viewer'
  );
$$;

create or replace function public.is_project_owner(pid text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.projects p where p.id = pid and p.owner_id = auth.uid()
  );
$$;

-- ─── Kayıtlar (tüm koleksiyonlar) ───
create table if not exists public.records (
  kind text not null,                 -- 'wbs', 'dailyReports', 'personnelAttendance', …
  id text not null,
  project_id text references public.projects (id) on delete cascade,  -- null = kullanıcıya ait (personel/makine havuzu)
  owner_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (kind, id)
);
create index if not exists records_project_idx on public.records (project_id, kind);
create index if not exists records_owner_idx on public.records (owner_id, kind) where project_id is null;

-- ─── Proje haritaları (planned / realized / baseline / kilitler / teslim alma) ───
create table if not exists public.project_maps (
  project_id text not null references public.projects (id) on delete cascade,
  kind text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (project_id, kind)
);

-- ─── updated_at otomatik ───
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists touch_projects on public.projects;
create trigger touch_projects before update on public.projects
  for each row execute function public.touch_updated_at();
drop trigger if exists touch_records on public.records;
create trigger touch_records before update on public.records
  for each row execute function public.touch_updated_at();
drop trigger if exists touch_project_maps on public.project_maps;
create trigger touch_project_maps before update on public.project_maps
  for each row execute function public.touch_updated_at();

-- ════════════════════════════════════════════════════════════════════
-- RLS
-- ════════════════════════════════════════════════════════════════════
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.records enable row level security;
alter table public.project_maps enable row level security;

-- profiles: kendini ve aynı projedeki kişileri görür, yalnızca kendini düzenler
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select using (
  id = auth.uid()
  or exists (
    select 1 from public.project_members a
    join public.project_members b on a.project_id = b.project_id
    where a.user_id = auth.uid() and b.user_id = profiles.id
  )
);
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

-- projects
drop policy if exists projects_select on public.projects;
create policy projects_select on public.projects for select
  using (owner_id = auth.uid() or public.is_project_member(id));
drop policy if exists projects_insert on public.projects;
create policy projects_insert on public.projects for insert
  with check (owner_id = auth.uid());
drop policy if exists projects_update on public.projects;
create policy projects_update on public.projects for update
  using (public.can_edit_project(id)) with check (public.can_edit_project(id));
drop policy if exists projects_delete on public.projects;
create policy projects_delete on public.projects for delete
  using (owner_id = auth.uid());

-- project_members: üyeler listeyi görür; yalnızca proje sahibi üye ekler/çıkarır
drop policy if exists members_select on public.project_members;
create policy members_select on public.project_members for select
  using (user_id = auth.uid() or public.is_project_member(project_id));
drop policy if exists members_write on public.project_members;
create policy members_write on public.project_members for all
  using (public.is_project_owner(project_id)) with check (public.is_project_owner(project_id));

-- records
drop policy if exists records_select on public.records;
create policy records_select on public.records for select using (
  (project_id is not null and public.is_project_member(project_id))
  or (project_id is null and owner_id = auth.uid())
);
drop policy if exists records_insert on public.records;
create policy records_insert on public.records for insert with check (
  (project_id is not null and public.can_edit_project(project_id))
  or (project_id is null and owner_id = auth.uid())
);
drop policy if exists records_update on public.records;
create policy records_update on public.records for update using (
  (project_id is not null and public.can_edit_project(project_id))
  or (project_id is null and owner_id = auth.uid())
) with check (
  (project_id is not null and public.can_edit_project(project_id))
  or (project_id is null and owner_id = auth.uid())
);
drop policy if exists records_delete on public.records;
create policy records_delete on public.records for delete using (
  (project_id is not null and public.can_edit_project(project_id))
  or (project_id is null and owner_id = auth.uid())
);

-- project_maps
drop policy if exists maps_select on public.project_maps;
create policy maps_select on public.project_maps for select
  using (public.is_project_member(project_id));
drop policy if exists maps_write on public.project_maps;
create policy maps_write on public.project_maps for all
  using (public.can_edit_project(project_id)) with check (public.can_edit_project(project_id));

-- ════════════════════════════════════════════════════════════════════
-- Storage — saha fotoğrafları (yol: {projectId}/{dosya})
-- ════════════════════════════════════════════════════════════════════
insert into storage.buckets (id, name, public)
values ('photos', 'photos', false)
on conflict (id) do nothing;

drop policy if exists photos_select on storage.objects;
create policy photos_select on storage.objects for select
  using (bucket_id = 'photos' and public.is_project_member(split_part(name, '/', 1)));
drop policy if exists photos_insert on storage.objects;
create policy photos_insert on storage.objects for insert
  with check (bucket_id = 'photos' and public.can_edit_project(split_part(name, '/', 1)));
drop policy if exists photos_delete on storage.objects;
create policy photos_delete on storage.objects for delete
  using (bucket_id = 'photos' and public.can_edit_project(split_part(name, '/', 1)));
