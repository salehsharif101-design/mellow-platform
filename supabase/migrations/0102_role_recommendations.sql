-- "Mellow picks": the candidates picked for a role, and what the employer did
-- with each. A role gets one batch, drafted and approved on the admin page.
-- Written and read only by api/admin.js and api/recommendations.js through the
-- service role key.
--
-- status: draft        picked, not approved yet. The employer can't see it.
--         waiting      approved, waiting for the employer's decision.
--         shortlisted  the employer shortlisted them.
--         skipped      the employer passed. Not a rejection.
--         removed      taken out of a draft on the admin page.
-- A row is kept whatever its status, so nobody is picked twice for a role.

create table public.role_recommendations (
  id uuid primary key default gen_random_uuid(),
  role_id uuid not null references public.roles (id) on delete cascade,
  candidate_id uuid not null references public.candidate_profiles (id) on delete cascade,
  position integer not null,
  status text not null default 'draft'
    check (status in ('draft', 'waiting', 'shortlisted', 'skipped', 'removed')),
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  decided_at timestamptz,
  unique (role_id, candidate_id)
);

create index on public.role_recommendations (candidate_id);

-- No policies, and no grant to anon or authenticated (see migration 0085):
-- browsers can't reach this table at all.
alter table public.role_recommendations enable row level security;

revoke all on public.role_recommendations from anon, authenticated;
grant select, insert, update, delete on public.role_recommendations to service_role;
