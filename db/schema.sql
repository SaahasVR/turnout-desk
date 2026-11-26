-- Turnout Desk: tables. Idempotent (create ... if not exists); safe to run on every build.
-- Schemas:  src = raw source rows, never cleaned in place, one copy per workspace ('original' locked, 'live' editable)
--           app = application state (assumptions, tasks, campaign notes, audit log, data version)
--           sem = the metric layer (db/views.sql); re-created on every setup run
create schema if not exists src;
create schema if not exists app;

-- ---------------------------------------------------------------- raw source tables (columns exactly as supplied)
create table if not exists src.event (row_id bigserial primary key, workspace_id text not null default 'original',
  event_name text, history_start date, history_end date, event_starts_at timestamptz, event_ends_at timestamptz,
  timezone text, currency text, fictional boolean);
create table if not exists src.targets (row_id bigserial primary key, workspace_id text not null default 'original',
  effective_at timestamptz, identified_external_people_goal int, registration_goal int, unique_external_visitors_goal int,
  marketing_budget_inr int, target_version text);
create table if not exists src.campaigns (row_id bigserial primary key, workspace_id text not null default 'original',
  campaign_name text, channel text, target_audience text, objective text, owner_name text, created_at timestamptz,
  planned_start_at timestamptz, planned_end_at timestamptz, campaign_id text, owner_id text);
create table if not exists src.campaign_daily (row_id bigserial primary key, workspace_id text not null default 'original',
  campaign_name text, owner_name text, activity_date date, impressions int, clicks int, reported_reach int,
  landing_page_sessions int, registration_starts int, marketing_spend_inr int, platform text, activity_id text,
  campaign_id text, owner_id text);
create table if not exists src.people (row_id bigserial primary key, workspace_id text not null default 'original',
  person_name text, person_type text, first_seen_at timestamptz, first_touch_source text, first_campaign_name text,
  owner_name text, person_id text, first_campaign_id text, owner_id text);
create table if not exists src.interactions (row_id bigserial primary key, workspace_id text not null default 'original',
  person_name text, campaign_name text, owner_name text, occurred_at timestamptz, event_type text, detail text,
  interaction_id text, person_id text, campaign_id text, owner_id text);
create table if not exists src.registrations (row_id bigserial primary key, workspace_id text not null default 'original',
  person_name text, campaign_name text, owner_name text, registered_at timestamptz, registration_id text, person_id text,
  campaign_id text, owner_id text);
create table if not exists src.registration_history (row_id bigserial primary key, workspace_id text not null default 'original',
  person_name text, campaign_name text, owner_name text, effective_at timestamptz, status text, history_id text,
  registration_id text, person_id text, campaign_id text, owner_id text);
create table if not exists src.checkins (row_id bigserial primary key, workspace_id text not null default 'original',
  person_name text, campaign_name text, owner_name text, occurred_at timestamptz, result text, verification text,
  source text, event_id text, person_id text, registration_id text, campaign_id text, owner_id text);

-- indexes (the prototype went from minutes to ~100 ms per snapshot with these plus materialized CTEs in the views)
create index if not exists people_ws_pid on src.people (workspace_id, person_id, row_id);
create index if not exists registrations_ws_rid on src.registrations (workspace_id, registration_id, row_id);
create index if not exists reg_history_ws_hid on src.registration_history (workspace_id, history_id, row_id);
create index if not exists reg_history_ws_rid on src.registration_history (workspace_id, registration_id, effective_at);
create index if not exists checkins_ws_eid on src.checkins (workspace_id, event_id, row_id);
create index if not exists checkins_ws_pid on src.checkins (workspace_id, person_id);
create index if not exists interactions_ws_iid on src.interactions (workspace_id, interaction_id, row_id);
create index if not exists interactions_ws_type on src.interactions (workspace_id, event_type, person_id);
create index if not exists campaign_daily_ws_aid on src.campaign_daily (workspace_id, activity_id, row_id);
create index if not exists campaign_daily_ws_cid on src.campaign_daily (workspace_id, campaign_id, activity_date);
create index if not exists targets_ws on src.targets (workspace_id, effective_at);

-- The Original workspace is locked: only the seed loader (which sets app.seeding = 'on' for its own transaction)
-- may insert, update or delete rows whose workspace_id is 'original'.
create or replace function src.guard_original() returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('app.seeding', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if (tg_op in ('UPDATE', 'DELETE') and old.workspace_id = 'original')
     or (tg_op in ('INSERT', 'UPDATE') and new.workspace_id = 'original') then
    raise exception 'The Original data is locked and cannot be changed (table %.%)', tg_table_schema, tg_table_name
      using errcode = 'insufficient_privilege';
  end if;
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['event','targets','campaigns','campaign_daily','people','interactions','registrations','registration_history','checkins'] loop
    execute format('drop trigger if exists guard_original on src.%I', t);
    execute format('create trigger guard_original before insert or update or delete on src.%I for each row execute function src.guard_original()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- application tables
create table if not exists app.meta (key text primary key, value text not null);

-- Assumptions, targets and thresholds. `value`/`value_text` are what the Working copy (workspace 'live') uses and are
-- editable; `default_value`/`default_value_text` are what the locked Original uses and what Reset restores.
create table if not exists app.assumptions (
  key text primary key,
  value numeric,
  value_text text,
  unit text,
  label text not null,
  kind text not null check (kind in ('data', 'target', 'assumption', 'benchmark')),
  note text,
  default_value numeric,
  default_value_text text,
  sort_order int not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists app.tasks (
  id bigserial primary key,
  title text not null,
  owner text,
  due_date date,
  campaign_id text,
  status text not null default 'todo' check (status in ('todo', 'doing', 'done', 'dropped')),
  source text not null default 'manual' check (source in ('manual', 'usher')),
  evidence jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Planning notes per campaign for the Working copy (the Original shows the defaults from the Campaigns sheet).
create table if not exists app.campaign_meta (
  campaign_id text primary key,
  status text not null default 'active' check (status in ('planned', 'active', 'paused', 'stopped', 'done')),
  owner text,
  planned_budget_inr int check (planned_budget_inr is null or planned_budget_inr >= 0),
  decision_tag text not null default 'none' check (decision_tag in ('none', 'scale', 'change', 'stop')),
  notes text,
  updated_at timestamptz not null default now()
);

create table if not exists app.audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  entity text not null,
  entity_id text,
  before jsonb,
  after jsonb,
  data_version int not null
);
create index if not exists audit_log_at on app.audit_log (at desc);

-- A person re-opening a channel the stop rule has stopped. as_of_date is the "viewing as of" date at which it was
-- re-opened: weekly readings on or before it no longer count towards a stop.
create table if not exists app.channel_reopen (
  id bigserial primary key,
  campaign_id text not null,
  as_of_date date not null,
  reopened_at timestamptz not null default now(),
  reason text
);
create index if not exists channel_reopen_campaign on app.channel_reopen (campaign_id, as_of_date);

-- ---------------------------------------------------------------- seeded assumptions
-- Re-running refreshes labels, notes and defaults but never overwrites a value someone edited
-- (value is only filled when the row is new).
insert into app.assumptions (key, value, value_text, unit, label, kind, note, default_value, default_value_text, sort_order) values
  ('season_start', null, '2025-01-20', 'date', 'Season start (Monday of the week of first spend)', 'data',
     'Week 1 is the week containing this date. First spend row in the 2025 data is dated 20 January 2025.', null, '2025-01-20', 10),
  ('window_days', 28, null, 'days', 'Reading window (last 4 weeks)', 'assumption',
     'Each weekly reading covers the Sunday and the 27 days before it.', 28, null, 20),
  ('min_window_regs', 50, null, 'registrations', 'Fewest registrations in the window for a reading to count', 'assumption',
     'A reading on fewer registrations is shown as "too few to read" and breaks a run of stop readings.', 50, null, 30),
  ('scale_line', 130, null, 'INR per expected attendee', 'Scale line', 'assumption',
     'At or under this cost per expected attendee a channel is in the scale band. Calibrated on 2025, not validated.', 130, null, 40),
  ('stop_line', 250, null, 'INR per expected attendee', 'Stop line', 'assumption',
     'Two Sunday readings in a row strictly over this line stop a channel until someone reopens it. Calibrated on 2025, not validated.', 250, null, 50),
  ('release_excluded_campaigns', null, 'C02,C03', 'campaign ids', 'Channels left out of the release test', 'assumption',
     'The release test pools the relationship channels: every channel except Paid Social (C02) and Creator Partners (C03).', null, 'C02,C03', 60),
  ('release_line_wk3', 135, null, 'INR per registration', 'Release line, week 3', 'assumption',
     '2025 pooled relationship-channel cost per registration for the same season week x 1.17. Fixed; not recomputed from the Working copy.', 135, null, 70),
  ('release_line_wk4', 123, null, 'INR per registration', 'Release line, week 4', 'assumption',
     '2025 pooled relationship-channel cost per registration for the same season week x 1.17. Fixed; not recomputed from the Working copy.', 123, null, 71),
  ('release_line_wk5', 113, null, 'INR per registration', 'Release line, week 5', 'assumption',
     '2025 pooled relationship-channel cost per registration for the same season week x 1.17. Fixed; not recomputed from the Working copy.', 113, null, 72),
  ('release_line_wk6', 103, null, 'INR per registration', 'Release line, week 6', 'assumption',
     '2025 pooled relationship-channel cost per registration for the same season week x 1.17. Fixed; not recomputed from the Working copy.', 103, null, 73),
  ('pace_wk4', 0.22, null, 'share of registration goal', 'Registration pace needed by week 4', 'assumption',
     'Cumulative external registrations as a share of the registration goal in force. 2025 reached 22.3%.', 0.22, null, 80),
  ('pace_wk6', 0.41, null, 'share of registration goal', 'Registration pace needed by week 6', 'assumption',
     'Cumulative external registrations as a share of the registration goal in force. 2025 reached 41.9%.', 0.41, null, 81),
  ('plan_budget_inr', 300000, null, 'INR', 'Plan budget for the next season', 'target',
     'Change this to see the target ladder at another budget (for example 6,00,000).', 300000, null, 100),
  ('plan_base_budget_inr', 300000, null, 'INR', 'Base plan budget', 'target',
     'The committed plan is built on this budget.', 300000, null, 110),
  ('plan_base_attendees', 2470, null, 'verified attendees', 'Base plan: verified unique external attendees', 'target',
     'Committed target on the base budget (2,050 in 2025 - 233 + 521 + 132).', 2470, null, 120),
  ('plan_base_registrations', 3013, null, 'registrations', 'Base plan: registrations', 'target',
     'Registrations behind the base plan; plan show-up rate for next season = 2,470 / 3,013 = 82.0%.', 3013, null, 130),
  ('plan_stretch_attendees', 2990, null, 'verified attendees', 'Stretch on the same budget', 'assumption',
     'What the base budget could reach if every stretch condition holds. Not committed.', 2990, null, 140),
  ('plan_walkins', 125, null, 'verified attendees', 'Walk-ins assumed in the plan', 'assumption',
     'Verified external attendees with no registration; 125 in 2025, held flat.', 125, null, 150),
  ('plan_tranche_cost_per_attendee', 155, null, 'INR per added attendee', 'Second tranche: cost per added attendee', 'assumption',
     '1.8 x the relationship channels'' 2025 average of Rs 86.5. Weakest evidence grade.', 155, null, 160),
  ('plan_tranche_cost_low', 144, null, 'INR per added attendee', 'Second tranche: optimistic cost per added attendee', 'assumption',
     'Low end of the printed range.', 144, null, 170),
  ('plan_tranche_cost_mid', 192, null, 'INR per added attendee', 'Second tranche: twice the 2025 cost after 10% overlap', 'assumption',
     '2 x 86.5 / 0.9.', 192, null, 180),
  ('plan_tranche_cost_high', 250, null, 'INR per added attendee', 'Second tranche: pessimistic cost per added attendee', 'assumption',
     'High end of the printed range; equal to the stop line.', 250, null, 190)
on conflict (key) do update set
  unit = excluded.unit, label = excluded.label, kind = excluded.kind, note = excluded.note,
  default_value = excluded.default_value, default_value_text = excluded.default_value_text, sort_order = excluded.sort_order;

insert into app.meta (key, value) values ('data_version', '0') on conflict (key) do nothing;

-- Reset helper: replace every Working-copy row with a fresh copy of the Original (same transaction as the caller).
create or replace function app.copy_original_to_live() returns int language plpgsql as $$
declare t text; cols text; n int; total int := 0;
begin
  foreach t in array array['event','targets','campaigns','campaign_daily','people','interactions','registrations','registration_history','checkins'] loop
    select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
      from information_schema.columns
      where table_schema = 'src' and table_name = t and column_name not in ('row_id', 'workspace_id');
    execute format('delete from src.%I where workspace_id = ''live''', t);
    execute format('insert into src.%I (workspace_id, %s) select ''live'', %s from src.%I where workspace_id = ''original'' order by row_id', t, cols, cols, t);
    get diagnostics n = row_count;
    total := total + n;
  end loop;
  return total;
end $$;

-- Campaign notes back to their defaults (owner from the Campaigns sheet, status active, no planned budget, no tag).
create or replace function app.reset_campaign_meta() returns void language plpgsql as $$
begin
  delete from app.campaign_meta;
  insert into app.campaign_meta (campaign_id, owner)
    select distinct on (campaign_id) campaign_id, owner_name from src.campaigns where workspace_id = 'original' order by campaign_id, row_id;
end $$;
