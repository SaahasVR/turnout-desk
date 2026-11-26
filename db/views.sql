-- Turnout Desk: the metric layer. Every number in the dashboard, in Usher and in the deck export is read from sem.*.
-- Raw rows (src.*) are never cleaned in place; every rule lives here, once:
--   * import-retry duplicates: one row per stable id (lowest row_id wins)
--   * people who are not external (internal, staff, test) are left out of every count
--   * attendance = a check-in that is admitted AND verified; counted as distinct people, not as entries
--   * as-of: a selected date means the end of that day in Asia/Kolkata; nothing later is visible
-- Scope is set per transaction:  set local app.workspace_id = 'original' | 'live';  set local app.as_of = 'YYYY-MM-DD';
-- This file is re-run on every setup: the sem schema is dropped and re-created.
drop schema if exists sem cascade;
create schema sem;

-- ---------------------------------------------------------------- scope helpers
create function sem.ws() returns text language sql stable parallel safe as
  $$ select coalesce(nullif(current_setting('app.workspace_id', true), ''), 'original') $$;
create function sem.as_of() returns date language sql stable parallel safe as
  $$ select coalesce(nullif(current_setting('app.as_of', true), '')::date, date '2025-04-20') $$;
-- exclusive cutoff = the midnight (Asia/Kolkata) that ends the as-of day
create function sem.cutoff() returns timestamptz language sql stable parallel safe as
  $$ select ((sem.as_of() + 1)::timestamp at time zone 'Asia/Kolkata') $$;
-- end of any given day in Asia/Kolkata (exclusive)
create function sem.day_end(d date) returns timestamptz language sql immutable parallel safe as
  $$ select ((d + 1)::timestamp at time zone 'Asia/Kolkata') $$;
create function sem.ist_day(t timestamptz) returns date language sql immutable parallel safe as
  $$ select (t at time zone 'Asia/Kolkata')::date $$;
-- Monday of the week containing d (weeks run Monday to Sunday)
create function sem.week_start(d date) returns date language sql immutable parallel safe as
  $$ select d - (extract(isodow from d)::int - 1) $$;
-- assumptions: the Working copy reads the editable value, the locked Original always reads the default
create function sem.num(k text) returns numeric language sql stable as
  $$ select case when sem.ws() = 'live' then value else default_value end from app.assumptions where key = k $$;
create function sem.txt(k text) returns text language sql stable as
  $$ select case when sem.ws() = 'live' then value_text else default_value_text end from app.assumptions where key = k $$;

create view sem.assumptions as
  select key,
         case when sem.ws() = 'live' then value else default_value end as value,
         case when sem.ws() = 'live' then value_text else default_value_text end as value_text,
         unit, label, kind, note, default_value, default_value_text,
         (sem.ws() = 'live' and (value is distinct from default_value or value_text is distinct from default_value_text)) as is_edited,
         sort_order
  from app.assumptions;

-- ---------------------------------------------------------------- clean entities (de-duplicated, as-of)
create view sem.event as
  select event_name, history_start, history_end, event_starts_at, event_ends_at,
         sem.ist_day(event_starts_at) as event_start_day, sem.ist_day(event_ends_at) as event_end_day
  from src.event where workspace_id = sem.ws() order by row_id limit 1;

create view sem.people as
  select distinct on (person_id) person_id, person_type, (person_type = 'external') as is_external, first_seen_at,
         sem.ist_day(first_seen_at) as first_seen_day, first_touch_source, first_campaign_id
  from src.people where workspace_id = sem.ws() and first_seen_at < sem.cutoff() order by person_id, row_id;

create view sem.campaigns as
  with c as (select distinct on (campaign_id) campaign_id, campaign_name, channel, target_audience, objective, owner_name, owner_id,
                    planned_start_at, planned_end_at
             from src.campaigns where workspace_id = sem.ws() order by campaign_id, row_id)
  select c.campaign_id, c.campaign_name, c.channel, c.target_audience, c.objective, c.owner_name as source_owner, c.owner_id,
         sem.ist_day(c.planned_start_at) as planned_start_day, sem.ist_day(c.planned_end_at) as planned_end_day,
         coalesce(m.status, 'active') as status, coalesce(m.owner, c.owner_name) as owner, m.planned_budget_inr,
         coalesce(m.decision_tag, 'none') as decision_tag, m.notes
  from c left join app.campaign_meta m on m.campaign_id = c.campaign_id and sem.ws() = 'live';

-- latest eligible full-state version per registration as of the cutoff
create view sem.registration_status as
  select distinct on (registration_id) registration_id, status, effective_at as status_effective_at
  from (select distinct on (history_id) history_id, registration_id, status, effective_at
        from src.registration_history where workspace_id = sem.ws() and effective_at < sem.cutoff() order by history_id, row_id) h
  order by registration_id, effective_at desc, history_id desc;

create view sem.checkins as
  select distinct on (event_id) event_id, person_id, registration_id, occurred_at, sem.ist_day(occurred_at) as event_day,
         result, verification, source, (result = 'admitted' and verification = 'verified') as is_verified_admission
  from src.checkins where workspace_id = sem.ws() and occurred_at < sem.cutoff() order by event_id, row_id;

-- distinct verified EXTERNAL visitors (the target metric)
create view sem.attendees as
  with c as materialized (select person_id, occurred_at, event_day from sem.checkins where is_verified_admission),
       p as materialized (select person_id from sem.people where is_external)
  select c.person_id, min(c.occurred_at) as first_admitted_at, min(c.event_day) as first_admitted_day,
         count(distinct c.event_day) as days_attended
  from c join p using (person_id) group by c.person_id;

-- one row per external registration known at the cutoff (no status, no outcome): used by the weekly rules
create view sem.registrations_base as
  with p as materialized (select person_id from sem.people where is_external),
       r as materialized (select distinct on (registration_id) registration_id, person_id, campaign_id, registered_at
                          from src.registrations where workspace_id = sem.ws() and registered_at < sem.cutoff()
                          order by registration_id, row_id)
  select r.registration_id, r.person_id, r.campaign_id, r.registered_at, sem.ist_day(r.registered_at) as reg_day
  from r join p using (person_id);

-- the same rows with the as-of status and whether the person has a verified admission as of the cutoff
create view sem.registrations as
  with a as materialized (select person_id from sem.attendees),
       s as materialized (select registration_id, status from sem.registration_status),
       r as materialized (select * from sem.registrations_base)
  select r.registration_id, r.person_id, r.campaign_id, r.registered_at, r.reg_day, s.status, (a.person_id is not null) as attended
  from r left join s using (registration_id) left join a using (person_id);

create view sem.campaign_daily as
  select distinct on (activity_id) activity_id, campaign_id, activity_date, impressions, clicks, reported_reach,
         landing_page_sessions, registration_starts, marketing_spend_inr, platform
  from src.campaign_daily where workspace_id = sem.ws() and activity_date <= sem.as_of() order by activity_id, row_id;

create view sem.interactions as
  select distinct on (interaction_id) interaction_id, person_id, campaign_id, occurred_at, sem.ist_day(occurred_at) as event_day, event_type
  from src.interactions where workspace_id = sem.ws() and occurred_at < sem.cutoff() order by interaction_id, row_id;

-- every targets version in force at some point up to the cutoff, and the one in force at the cutoff
create view sem.targets as
  select target_version, effective_at, sem.ist_day(effective_at) as effective_day, identified_external_people_goal as goal_people,
         registration_goal as goal_regs, unique_external_visitors_goal as goal_visitors, marketing_budget_inr as budget,
         unique_external_visitors_goal::float8 / nullif(registration_goal, 0) as plan_show_rate
  from src.targets where workspace_id = sem.ws() and effective_at < sem.cutoff();
create view sem.targets_current as
  select * from sem.targets order by effective_at desc, target_version desc limit 1;

-- ---------------------------------------------------------------- campaign table and funnel
create view sem.campaign_metrics as
  with d as (select campaign_id, sum(impressions) impressions, sum(clicks) clicks, sum(reported_reach) reported_reach,
                    sum(landing_page_sessions) sessions, sum(registration_starts) reg_starts, sum(marketing_spend_inr) spend
             from sem.campaign_daily group by 1),
       pp as (select first_campaign_id campaign_id, count(*) people from sem.people where is_external group by 1),
       bro as materialized (select distinct person_id from sem.interactions where event_type = 'brochure_download'),
       rr as (select r.campaign_id, count(*) regs, count(*) filter (where status = 'confirmed') confirmed,
                     count(*) filter (where status = 'cancelled') cancelled, count(*) filter (where status = 'waitlisted') waitlisted,
                     count(*) filter (where status = 'interested') interested, count(*) filter (where attended) attended,
                     count(*) filter (where attended and status = 'confirmed') attended_confirmed,
                     count(*) filter (where b.person_id is not null) brochure_regs
              from sem.registrations r left join bro b using (person_id) group by 1),
       t as materialized (select plan_show_rate from sem.targets_current),
       x as (select c.campaign_id, c.campaign_name, c.channel, c.owner, c.status, c.planned_budget_inr, c.decision_tag, c.notes,
                    coalesce(d.impressions, 0)::bigint impressions, coalesce(d.clicks, 0)::bigint clicks,
                    coalesce(d.reported_reach, 0)::bigint reported_reach, coalesce(d.sessions, 0)::bigint sessions,
                    coalesce(d.reg_starts, 0)::bigint reg_starts, coalesce(d.spend, 0)::bigint spend,
                    coalesce(pp.people, 0) people, coalesce(rr.regs, 0) regs, coalesce(rr.confirmed, 0) confirmed,
                    coalesce(rr.cancelled, 0) cancelled, coalesce(rr.waitlisted, 0) waitlisted, coalesce(rr.interested, 0) interested,
                    coalesce(rr.attended, 0) attended, coalesce(rr.attended_confirmed, 0) attended_confirmed,
                    coalesce(rr.brochure_regs, 0) brochure_regs, (select plan_show_rate from t) plan_show_rate
             from sem.campaigns c left join d using (campaign_id) left join pp using (campaign_id) left join rr using (campaign_id))
  select x.*,
         clicks::float8 / nullif(impressions, 0) as ctr,
         reg_starts::float8 / nullif(sessions, 0) as session_to_start,
         regs::float8 / nullif(reg_starts, 0) as start_to_registration,
         confirmed::float8 / nullif(regs, 0) as confirm_rate,
         cancelled::float8 / nullif(regs, 0) as cancel_rate,
         attended::float8 / nullif(regs, 0) as show_rate,
         attended_confirmed::float8 / nullif(confirmed, 0) as show_rate_confirmed,
         brochure_regs::float8 / nullif(regs, 0) as brochure_rate,
         spend::float8 / nullif(regs, 0) as cost_per_registration,
         spend::float8 / nullif(attended, 0) as cost_per_attendee,
         regs * plan_show_rate as expected_attendees,
         spend::float8 / nullif(regs * plan_show_rate, 0) as cost_per_expected_attendee
  from x;

create view sem.funnel as
  with r as materialized (select * from sem.registrations), a as materialized (select * from sem.attendees),
       d as materialized (select * from sem.campaign_daily), t as materialized (select * from sem.targets_current),
       x as (select sem.as_of() as as_of,
    (select count(*) from sem.people where is_external) identified_people,
    (select count(distinct person_id) from r) registrations,
    (select count(*) from r where status = 'confirmed') confirmed, (select count(*) from r where status = 'cancelled') cancelled,
    (select count(*) from r where status = 'waitlisted') waitlisted, (select count(*) from r where status = 'interested') interested,
    (select count(*) from a) verified_attendees,
    (select count(*) from r where attended) attendees_registered,
    (select count(*) from r where attended and status = 'confirmed') attendees_confirmed,
    (select count(*) from a left join r using (person_id) where r.person_id is null) attendees_walkin,
    (select coalesce(sum(days_attended), 0) from a)::bigint person_days,
    (select coalesce(sum(impressions), 0) from d)::bigint impressions, (select coalesce(sum(clicks), 0) from d)::bigint clicks,
    (select coalesce(sum(reported_reach), 0) from d)::bigint reported_reach,
    (select coalesce(sum(landing_page_sessions), 0) from d)::bigint sessions,
    (select coalesce(sum(registration_starts), 0) from d)::bigint reg_starts,
    (select coalesce(sum(marketing_spend_inr), 0) from d)::bigint spend,
    (select target_version from t) target_version, (select effective_day from t) target_effective_day,
    (select goal_people from t) goal_people, (select goal_regs from t) goal_regs, (select goal_visitors from t) goal_visitors,
    (select budget from t) budget, (select plan_show_rate from t) plan_show_rate)
  select x.*,
         clicks::float8 / nullif(impressions, 0) as ctr,
         reg_starts::float8 / nullif(sessions, 0) as session_to_start,
         registrations::float8 / nullif(reg_starts, 0) as start_to_registration,
         confirmed::float8 / nullif(registrations, 0) as confirm_rate,
         attendees_registered::float8 / nullif(registrations, 0) as show_rate,
         attendees_confirmed::float8 / nullif(confirmed, 0) as show_rate_confirmed,
         spend::float8 / nullif(registrations, 0) as cost_per_registration,
         spend::float8 / nullif(verified_attendees, 0) as cost_per_verified_attendee,
         spend::float8 / nullif(attendees_registered, 0) as cost_per_attributed_attendee,
         budget - spend as budget_remaining,
         spend::float8 / nullif(budget, 0) as budget_used_share,
         identified_people::float8 / nullif(goal_people, 0) as people_attainment,
         registrations::float8 / nullif(goal_regs, 0) as registration_attainment,
         verified_attendees::float8 / nullif(goal_visitors, 0) as visitor_attainment,
         registrations * plan_show_rate as projected_attendees,
         registrations * plan_show_rate / nullif(goal_visitors, 0) as projected_attainment
  from x;

-- what the rules above removed, as of the selected date (shown on the Data screen)
create view sem.exclusions as
  with p as materialized (select distinct on (person_id) person_id, person_type from src.people
                          where workspace_id = sem.ws() and first_seen_at < sem.cutoff() order by person_id, row_id),
       dm as materialized (select activity_id from src.campaign_daily where workspace_id = sem.ws() and activity_date <= sem.as_of()),
       rh as materialized (select history_id from src.registration_history where workspace_id = sem.ws() and effective_at < sem.cutoff()),
       ck as materialized (select event_id, person_id, result, verification from src.checkins where workspace_id = sem.ws() and occurred_at < sem.cutoff()),
       rg as materialized (select registration_id, person_id from src.registrations where workspace_id = sem.ws() and registered_at < sem.cutoff())
  select 1 as sort_order, 'dup_daily_marketing' as rule_key, 'Repeated daily-marketing rows (same activity id)' as rule,
         (select count(*) - count(distinct activity_id) from dm) as n union all
  select 2, 'dup_reg_history', 'Repeated registration-history rows (same history id)',
         (select count(*) - count(distinct history_id) from rh) union all
  select 3, 'dup_checkins', 'Repeated check-in rows (same event id)',
         (select count(*) - count(distinct event_id) from ck) union all
  select 4, 'non_external_people', 'People who are not external (internal, staff, test)',
         (select count(*) from p where person_type <> 'external') union all
  select 5, 'non_external_registrations', 'Registrations of people who are not external',
         (select count(distinct rg.registration_id) from rg join p using (person_id) where p.person_type <> 'external') union all
  select 6, 'checkins_denied', 'Check-ins that were denied',
         (select count(distinct event_id) from ck where result = 'denied') union all
  select 7, 'checkins_pending_unverified', 'Check-ins pending or not verified',
         (select count(distinct event_id) from ck where verification <> 'verified') union all
  select 8, 'checkins_admitted_verified_non_external', 'Verified admissions of people who are not external',
         (select count(distinct ck.event_id) from ck join p using (person_id)
          where ck.result = 'admitted' and ck.verification = 'verified' and p.person_type <> 'external');

-- clean row counts as of the selected date: external people only, repeats removed (evidence cards)
create view sem.row_counts as
  select (select count(*) from sem.people where is_external) as people,
         (select count(*) from sem.registrations_base) as registrations,
         (select count(*) from sem.registrations where status is not null) as registration_statuses,
         (select count(*) from (select person_id from sem.checkins offset 0) c
            join (select person_id from sem.people where is_external offset 0) p using (person_id)) as checkins,
         (select count(*) from sem.campaign_daily) as daily_rows,
         (select count(*) from sem.interactions) as interactions,
         (select count(*) from sem.targets) as target_versions,
         (select count(*) from sem.campaigns) as campaigns;

-- ---------------------------------------------------------------- stop rule
-- One row per channel per Sunday from the season start up to the as-of date.
-- reading = net spend in the window / (registrations in the window x plan show rate in force on the reading day)
create view sem.stop_rule_readings as
  with prm as materialized (select sem.num('stop_line')::float8 stop_line, sem.num('scale_line')::float8 scale_line,
                                   sem.num('min_window_regs')::int min_regs, sem.num('window_days')::int win,
                                   sem.txt('season_start')::date s0),
       c as materialized (select campaign_id, campaign_name from sem.campaigns),
       rd as materialized (select campaign_id, reg_day d, count(*) n from sem.registrations_base group by 1, 2),
       sd as materialized (select campaign_id, activity_date d, sum(marketing_spend_inr) amt from sem.campaign_daily group by 1, 2),
       tg as materialized (select effective_at, plan_show_rate, target_version from sem.targets),
       sun as materialized (select g::date as sunday, row_number() over (order by g)::int as season_week
               from prm, generate_series((prm.s0 + ((7 - extract(dow from prm.s0)::int) % 7))::timestamp, sem.as_of()::timestamp, interval '7 days') g),
       w as (select c.campaign_id, c.campaign_name, sun.sunday, sun.season_week, (sun.sunday - (prm.win - 1)) as window_start,
                    prm.stop_line, prm.scale_line, prm.min_regs,
                    (select coalesce(sum(amt), 0) from sd where sd.campaign_id = c.campaign_id and sd.d between sun.sunday - (prm.win - 1) and sun.sunday)::bigint as spend,
                    (select coalesce(sum(n), 0) from rd where rd.campaign_id = c.campaign_id and rd.d between sun.sunday - (prm.win - 1) and sun.sunday)::int as regs,
                    (select plan_show_rate from tg where effective_at < sem.day_end(sun.sunday) order by effective_at desc, target_version desc limit 1) as plan_show_rate
             from c cross join sun cross join prm),
       x as (select w.*, case when regs >= min_regs and regs > 0 and plan_show_rate > 0
                              then greatest(spend, 0)::float8 / (regs * plan_show_rate) end as reading from w),
       y as (select x.*, (reading is not null) as is_valid, coalesce(reading > stop_line, false) as over_stop_line,
                    case when reading is null then null when reading <= scale_line then 'scale' when reading <= stop_line then 'change' else 'stop' end as band
             from x)
  select campaign_id, campaign_name, sunday, season_week, window_start, spend, regs, plan_show_rate, regs * plan_show_rate as expected_attendees,
         reading, is_valid, band, over_stop_line,
         -- true on the second of two consecutive calendar Sundays that both have a valid reading strictly over the stop line
         (over_stop_line and coalesce(lag(over_stop_line) over (partition by campaign_id order by sunday), false)) as second_over_in_a_row,
         stop_line, scale_line, min_regs
  from y;

create view sem.stop_rule_status as
  with prm as materialized (select sem.num('stop_line')::float8 stop_line, sem.num('scale_line')::float8 scale_line,
                                   sem.num('min_window_regs')::int min_regs, sem.num('window_days')::int win),
       r as materialized (select * from sem.stop_rule_readings),
       c as materialized (select campaign_id, campaign_name from sem.campaigns),
       -- re-opening is an edit to the Working copy; the locked Original never sees it
       ro as materialized (select campaign_id, max(as_of_date) reopened_on from app.channel_reopen
                           where sem.ws() = 'live' and as_of_date <= sem.as_of() group by 1),
       f as (select r.campaign_id, min(r.sunday) filter (where r.second_over_in_a_row) as first_fired_on,
                    min(r.sunday) filter (where r.second_over_in_a_row and (ro.reopened_on is null or r.sunday - 7 > ro.reopened_on)) as fired_on
             from r left join ro using (campaign_id) group by 1),
       l as (select distinct on (campaign_id) campaign_id, reading as last_reading, sunday as last_reading_date, band as last_band
             from r where is_valid order by campaign_id, sunday desc),
       tshow as materialized (select plan_show_rate from sem.targets_current),
       rd as materialized (select campaign_id, count(*) n from sem.registrations_base, prm where reg_day between sem.as_of() - (prm.win - 1) and sem.as_of() group by 1),
       sd as materialized (select campaign_id, sum(marketing_spend_inr) amt from sem.campaign_daily, prm where activity_date between sem.as_of() - (prm.win - 1) and sem.as_of() group by 1),
       -- every de-duplicated ledger row in the workspace, including rows dated after the as-of date (used only for "unspent after the stop")
       alld as materialized (select distinct on (activity_id) campaign_id, activity_date, marketing_spend_inr
                             from src.campaign_daily where workspace_id = sem.ws() order by activity_id, row_id),
       t as (select c.campaign_id, c.campaign_name, coalesce(sd.amt, 0)::bigint today_spend, coalesce(rd.n, 0)::int today_regs,
                    (select plan_show_rate from tshow) today_show_rate
             from c left join rd using (campaign_id) left join sd using (campaign_id))
  select t.campaign_id, t.campaign_name,
         case when f.fired_on is not null then 'stopped' else coalesce(l.last_band, 'no reading') end as status,
         (f.fired_on is not null) as latched,
         f.fired_on, f.first_fired_on, ro.reopened_on,
         l.last_reading, l.last_reading_date, l.last_band,
         case when t.today_regs >= prm.min_regs and t.today_regs > 0 and t.today_show_rate > 0
              then greatest(t.today_spend, 0)::float8 / (t.today_regs * t.today_show_rate) end as today_value,
         t.today_spend, t.today_regs, t.today_show_rate,
         -- net spend dated strictly after the stop, through the latest data in the workspace (hindsight: not limited by as-of)
         case when f.fired_on is not null then
           (select coalesce(sum(marketing_spend_inr), 0) from alld where alld.campaign_id = t.campaign_id and alld.activity_date > f.fired_on)::bigint end as unspent_after_fire,
         -- the same, but only what was already known on the as-of date
         case when f.fired_on is not null then
           (select coalesce(sum(marketing_spend_inr), 0) from alld where alld.campaign_id = t.campaign_id and alld.activity_date > f.fired_on and alld.activity_date <= sem.as_of())::bigint end as spent_after_fire_to_as_of,
         (select max(activity_date) from alld) as latest_data_day,
         prm.stop_line, prm.scale_line, prm.min_regs
  from t cross join prm left join f using (campaign_id) left join l using (campaign_id) left join ro using (campaign_id);

-- ---------------------------------------------------------------- release test for the second tranche
-- Checkpoints at the Sunday close of season weeks 4 and 6 (week 1 = the week containing season_start).
-- Cost: pooled relationship-channel cost per registration over the window, on that Sunday and the Sunday before, each at
-- or under its fixed line. Pace: cumulative external registrations / registration goal in force on that Sunday.
create view sem.release_test as
  with prm as materialized (select sem.week_start(sem.txt('season_start')::date) wk1, sem.num('min_window_regs')::int min_regs,
                                   sem.num('window_days')::int win,
                                   string_to_array(replace(coalesce(sem.txt('release_excluded_campaigns'), ''), ' ', ''), ',') excluded),
       rd as materialized (select campaign_id, reg_day d, count(*) n from sem.registrations_base group by 1, 2),
       sd as materialized (select campaign_id, activity_date d, sum(marketing_spend_inr) amt from sem.campaign_daily group by 1, 2),
       tg as materialized (select effective_at, goal_regs, target_version from sem.targets),
       wk as (select w as season_week, (prm.wk1 + 7 * w - 1) as sunday, prm.* from prm, generate_series(3, 6) w),
       x as (select wk.season_week, wk.sunday, wk.min_regs, (wk.sunday - (wk.win - 1)) as window_start, (wk.sunday <= sem.as_of()) as closed,
                    (select coalesce(sum(amt), 0) from sd where not (sd.campaign_id = any (wk.excluded)) and sd.d between wk.sunday - (wk.win - 1) and wk.sunday)::bigint as spend,
                    (select coalesce(sum(n), 0) from rd where not (rd.campaign_id = any (wk.excluded)) and rd.d between wk.sunday - (wk.win - 1) and wk.sunday)::int as regs,
                    (select coalesce(sum(n), 0) from rd where rd.d <= wk.sunday)::int as cum_regs,
                    (select goal_regs from tg where effective_at < sem.day_end(wk.sunday) order by effective_at desc, target_version desc limit 1) as reg_goal,
                    sem.num('release_line_wk' || wk.season_week)::float8 as line
             from wk),
       y as (select x.*, case when closed and regs >= min_regs and regs > 0 then greatest(spend, 0)::float8 / regs end as reading from x),
       z as (select cur.season_week as checkpoint_week, cur.sunday as checkpoint_sunday, prev.sunday as prev_sunday, cur.closed,
                    prev.reading as prev_reading, prev.line as prev_line, case when prev.closed then prev.spend end as prev_spend,
                    case when prev.closed then prev.regs end as prev_regs,
                    cur.reading, cur.line, case when cur.closed then cur.spend end as spend, case when cur.closed then cur.regs end as regs,
                    case when cur.closed then cur.cum_regs end as cum_regs, cur.reg_goal,
                    sem.num('pace_wk' || cur.season_week)::float8 as pace_needed_share
             from y cur join y prev on prev.season_week = cur.season_week - 1 where cur.season_week in (4, 6))
  select checkpoint_week, checkpoint_sunday, prev_sunday, prev_reading, prev_line, prev_spend, prev_regs, reading, line, spend, regs,
         cum_regs, reg_goal, cum_regs::float8 / nullif(reg_goal, 0) as pace_share, pace_needed_share,
         ceil(pace_needed_share::numeric * reg_goal)::int as pace_needed_regs,
         case when closed then coalesce(reading <= line and prev_reading <= prev_line, false) end as cost_ok,
         case when closed then coalesce(cum_regs >= pace_needed_share::numeric * reg_goal, false) end as pace_ok,
         case when not closed then 'pending'
              when coalesce(reading <= line and prev_reading <= prev_line, false)
                   and coalesce(cum_regs >= pace_needed_share::numeric * reg_goal, false) then 'released'
              else 'not released' end as status
  from z;

-- ---------------------------------------------------------------- leak ledger
-- Where registrants who did not attend were lost, by channel (meaningful once the event has started).
create view sem.leak_ledger as
  with r as materialized (select * from sem.registrations),
       g as materialized (select person_id, bool_or(result = 'denied') as any_denied from sem.checkins group by 1),
       x as (select r.campaign_id, r.status, r.attended, (g.person_id is not null) as at_gate, coalesce(g.any_denied, false) as denied
             from r left join g using (person_id))
  select c.campaign_id, c.campaign_name,
         count(x.campaign_id) as registrations,
         count(*) filter (where x.attended) as attended,
         count(*) filter (where not x.attended) as not_attended,
         count(*) filter (where not x.attended and x.status = 'confirmed') as confirmed_no_show,
         count(*) filter (where not x.attended and x.status = 'confirmed' and not x.at_gate) as confirmed_never_at_gate,
         count(*) filter (where not x.attended and x.status = 'confirmed' and x.at_gate) as confirmed_at_gate,
         count(*) filter (where not x.attended and x.status = 'confirmed' and x.at_gate and x.denied) as gate_denied,
         count(*) filter (where not x.attended and x.status = 'confirmed' and x.at_gate and not x.denied) as gate_pending_unverified,
         count(*) filter (where not x.attended and x.status = 'cancelled') as cancelled,
         count(*) filter (where not x.attended and x.status = 'waitlisted') as waitlisted,
         count(*) filter (where not x.attended and x.status = 'interested') as interested,
         count(*) filter (where not x.attended and (x.status is null or x.status not in ('confirmed', 'cancelled', 'waitlisted', 'interested'))) as other_status
  from sem.campaigns c left join x using (campaign_id)
  group by c.campaign_id, c.campaign_name;

-- ---------------------------------------------------------------- weekly table
-- Per channel per Monday-to-Sunday week. Activity counts by activity date; registrations by the Asia/Kolkata day they
-- were made; attended_to_date = of that week's registrations, how many have a verified admission as of the as-of date.
create view sem.weekly_channel as
  with prm as materialized (select sem.week_start(sem.txt('season_start')::date) wk1),
       d as materialized (select campaign_id, sem.week_start(activity_date) wk, sum(marketing_spend_inr) spend, sum(impressions) impressions,
                                 sum(clicks) clicks, sum(reported_reach) reported_reach, sum(landing_page_sessions) sessions,
                                 sum(registration_starts) reg_starts
                          from sem.campaign_daily group by 1, 2),
       r as materialized (select campaign_id, sem.week_start(reg_day) wk, count(*) regs, count(*) filter (where attended) attended
                          from sem.registrations group by 1, 2),
       lo as (select least((select wk1 from prm), (select min(wk) from d), (select min(wk) from r)) as first_wk),
       wks as materialized (select g::date as wk from lo, generate_series(lo.first_wk::timestamp, sem.week_start(sem.as_of())::timestamp, interval '7 days') g)
  select c.campaign_id, c.campaign_name, wks.wk as week_start, wks.wk + 6 as week_end,
         ((wks.wk - (select wk1 from prm)) / 7 + 1) as season_week,
         (wks.wk + 6 > sem.as_of()) as is_partial,
         coalesce(d.spend, 0)::bigint as spend, coalesce(d.impressions, 0)::bigint as impressions, coalesce(d.clicks, 0)::bigint as clicks,
         coalesce(d.reported_reach, 0)::bigint as reported_reach, coalesce(d.sessions, 0)::bigint as sessions,
         coalesce(d.reg_starts, 0)::bigint as reg_starts, coalesce(r.regs, 0) as registrations, coalesce(r.attended, 0) as attended_to_date,
         d.spend::float8 / nullif(r.regs, 0) as cost_per_registration
  from sem.campaigns c cross join wks
  left join d on d.campaign_id = c.campaign_id and d.wk = wks.wk
  left join r on r.campaign_id = c.campaign_id and r.wk = wks.wk;
