-- "Mellow picks": the companies the admin has been alerted about, so each one
-- is only alerted once. Written only by api/email.js through the service role
-- key. A row is claimed before the alert is sent, and taken back if the send
-- fails.

create table public.picks_alerts (
  employer_id uuid primary key references public.employer_profiles (id) on delete cascade,
  sent_at timestamptz not null default now()
);

-- No policies, and no grant to anon or authenticated (see migration 0085):
-- browsers can't reach this table at all.
alter table public.picks_alerts enable row level security;

revoke all on public.picks_alerts from anon, authenticated;
grant select, insert, delete on public.picks_alerts to service_role;
