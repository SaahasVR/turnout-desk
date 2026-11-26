#!/usr/bin/env python3
"""Turnout Desk evaluation set: independent expected answers.

Usage:
    python3 -I make_expected.py /path/to/Attendee_Dataset.xlsx [--out-dir DIR] [--check-only]

Reads the original workbook (read-only), recomputes every figure with pandas, asserts the
reference figures listed in BUILD_SPEC.md, then writes questions.json and expected.json
next to this script (or into --out-dir).

This file deliberately shares no code with the product: it does not import lib/metrics.ts,
does not read db/views.sql and does not query Postgres. The rules come from the workbook's
"Read me" and "Field guide" sheets:
  * exact repeats of a stable ID (activity_id, history_id, event_id, ...) are import copies
    and count once;
  * goals and attendance apply to external people only (internal, staff, test are excluded);
  * only admitted + verified check-ins establish attendance; a person counts once;
  * a registration's status on a date is its latest history version effective by that date;
  * a selected date means the end of that day in Asia/Kolkata (all source timestamps are
    IST wall-clock times), and nothing dated later may appear in the snapshot;
  * spend is the net ledger amount (credits are negative rows on their posting date).
"""
import argparse
import copy
import json
import os
import sys

import pandas as pd

SHEETS = {
    "targets": ("Targets", None),
    "campaigns": ("Campaigns", "campaign_id"),
    "daily": ("Daily Marketing", "activity_id"),
    "people": ("People", "person_id"),
    "inter": ("Interest and Engagement", "interaction_id"),
    "regs": ("Registrations", "registration_id"),
    "hist": ("Registration History", "history_id"),
    "chk": ("Check-ins", "event_id"),
}

# Thresholds the product keeps in app.assumptions (BUILD_SPEC.md). They are inputs, not data.
ASSUMPTIONS = {
    "stop_line": 250.0,
    "scale_line": 130.0,
    "min_window_regs": 50,
    "season_start": "2025-01-20",
    "release_line_wk3": 135.0,
    "release_line_wk4": 123.0,
    "release_line_wk5": 113.0,
    "release_line_wk6": 103.0,
    "pace_wk4": 0.22,
    "pace_wk6": 0.41,
}
PAID = ("C02", "C03")  # Paid Social, Creator Partners; every other channel is "relationship"
FINAL = "2025-04-20"
DAY = pd.Timedelta(days=1)


# --------------------------------------------------------------------------- loading
def load(path):
    """Read the workbook; return raw row counts and de-duplicated frames."""
    raw, frames = {}, {}
    for key, (sheet, id_col) in SHEETS.items():
        df = pd.read_excel(path, sheet_name=sheet)
        raw[key] = len(df)
        if id_col:
            df = df.drop_duplicates(subset=id_col, keep="first")
        frames[key] = df.reset_index(drop=True)
    frames["raw_counts"] = raw
    return frames


def apply_edit(frames, assumptions, op):
    """Return (frames, assumptions) copies with one structured edit applied."""
    f = {k: (v.copy() if isinstance(v, pd.DataFrame) else copy.deepcopy(v)) for k, v in frames.items()}
    a = dict(assumptions)
    kind = op["op"]
    if kind == "updateDailyRow":
        mask = f["daily"].activity_id == op["activity_id"]
        assert mask.sum() == 1, "activity_id must match exactly one de-duplicated row"
        assert op["field"] in ("marketing_spend_inr", "impressions", "clicks", "reported_reach",
                               "landing_page_sessions", "registration_starts")
        f["daily"].loc[mask, op["field"]] = op["value"]
    elif kind == "updateTarget":
        mask = f["targets"].target_version == op["target_version"]
        assert mask.sum() == 1
        f["targets"].loc[mask, op["field"]] = op["value"]
    elif kind == "updateAssumption":
        assert op["key"] in a
        a[op["key"]] = op["value"]
    else:
        raise ValueError("unknown op " + kind)
    return f, a


# --------------------------------------------------------------------------- snapshot
def eod(d):
    """Exclusive upper bound for 'end of that day' (timestamps are IST wall-clock)."""
    return pd.Timestamp(d).normalize() + DAY


def target_in_force(frames, d):
    t = frames["targets"]
    t = t[t.effective_at < eod(d)].sort_values("effective_at")
    return t.iloc[-1]


class Snap:
    """Everything known at the end of `as_of` (Asia/Kolkata)."""

    def __init__(self, frames, as_of, assumptions=None):
        self.f, self.as_of, self.a = frames, pd.Timestamp(as_of).normalize(), dict(assumptions or ASSUMPTIONS)
        cut = eod(as_of)
        ppl = frames["people"]
        self.ext_ids = set(ppl[ppl.person_type == "external"].person_id)
        self.people = ppl[(ppl.person_type == "external") & (ppl.first_seen_at < cut)]
        r = frames["regs"]
        r = r[r.person_id.isin(self.ext_ids) & (r.registered_at < cut)].copy()
        r["reg_date"] = r.registered_at.dt.normalize()
        h = frames["hist"]
        h = h[h.effective_at < cut].sort_values(["effective_at", "history_id"])
        latest = h.groupby("registration_id").tail(1).set_index("registration_id").status
        r["status"] = r.registration_id.map(latest)
        c = frames["chk"]
        c = c[c.person_id.isin(self.ext_ids) & (c.occurred_at < cut)]
        self.chk = c
        ok = c[(c.result == "admitted") & (c.verification == "verified")]
        self.attendee_ids = set(ok.person_id)
        self.gate_fail_ids = set(c[~((c.result == "admitted") & (c.verification == "verified"))].person_id) - self.attendee_ids
        r["attended"] = r.person_id.isin(self.attendee_ids)
        self.regs = r
        d = frames["daily"]
        self.daily = d[d.activity_date <= self.as_of]
        self.target = target_in_force(frames, as_of)
        self.names = dict(zip(frames["campaigns"].campaign_id, frames["campaigns"].campaign_name))

    # ---- funnel
    def funnel(self):
        r, d = self.regs, self.daily
        reg_people = set(r.person_id)
        st = r.status.value_counts()
        return {
            "identified_people": int(len(self.people)),
            "registrations": int(r.person_id.nunique()),
            "confirmed": int(st.get("confirmed", 0)),
            "cancelled": int(st.get("cancelled", 0)),
            "waitlisted": int(st.get("waitlisted", 0)),
            "interested": int(st.get("interested", 0)),
            "attendees": len(self.attendee_ids),
            "attendees_registered": len(self.attendee_ids & reg_people),
            "walk_ins": len(self.attendee_ids - reg_people),
            "spend": int(d.marketing_spend_inr.sum()),
            "impressions": int(d.impressions.sum()),
            "clicks": int(d.clicks.sum()),
            "sessions": int(d.landing_page_sessions.sum()),
            "reg_starts": int(d.registration_starts.sum()),
            "reported_reach": int(d.reported_reach.sum()),
        }

    def targets(self):
        t = self.target
        return {
            "version": str(t.target_version),
            "people_goal": int(t.identified_external_people_goal),
            "registration_goal": int(t.registration_goal),
            "visitor_goal": int(t.unique_external_visitors_goal),
            "budget": int(t.marketing_budget_inr),
            "plan_show_rate": float(t.unique_external_visitors_goal) / float(t.registration_goal),
        }

    def channels(self):
        out = {}
        for cid, name in self.names.items():
            r = self.regs[self.regs.campaign_id == cid]
            d = self.daily[self.daily.campaign_id == cid]
            out[cid] = {
                "name": name,
                "registrations": int(len(r)),
                "attended": int(r.attended.sum()),
                "spend": int(d.marketing_spend_inr.sum()),
                "reported_reach": int(d.reported_reach.sum()),
                "people": int((self.people.first_campaign_id == cid).sum()),
            }
        return out

    def leak_ledger(self):
        r = self.regs[~self.regs.attended]
        rows = {}
        for cid, name in self.names.items():
            x = r[r.campaign_id == cid]
            conf = x[x.status == "confirmed"]
            gate = conf[conf.person_id.isin(self.gate_fail_ids)]
            g = self.chk[self.chk.person_id.isin(set(gate.person_id))].drop_duplicates("person_id")
            rows[cid] = {
                "name": name,
                "confirmed_no_show": int(len(conf)),
                "of_which_at_gate": int(len(gate)),
                "gate_denied": int((g.result == "denied").sum()),
                "gate_pending_unverified": int((g.result == "pending").sum()),
                "cancelled": int((x.status == "cancelled").sum()),
                "waitlisted": int((x.status == "waitlisted").sum()),
                "interested": int((x.status == "interested").sum()),
                "total": int(len(x)),
            }
        keys = [k for k in next(iter(rows.values())) if k != "name"]
        return {"by_channel": rows, "total": {k: sum(v[k] for v in rows.values()) for k in keys}}

    # ---- stop rule
    def _window(self, cids, day):
        """Net spend and external registrations in the 28 days ending on `day`."""
        lo = day - 27 * DAY
        d = self.f["daily"]
        d = d[d.campaign_id.isin(cids) & (d.activity_date >= lo) & (d.activity_date <= day) & (d.activity_date <= self.as_of)]
        r = self.regs
        n = int(((r.campaign_id.isin(cids)) & (r.reg_date >= lo) & (r.reg_date <= day)).sum())
        return float(d.marketing_spend_inr.sum()), n

    def _show_rate(self, day):
        t = target_in_force(self.f, day)
        return float(t.unique_external_visitors_goal) / float(t.registration_goal)

    def _reading(self, cids, day):
        spend, n = self._window(cids, day)
        valid = n >= self.a["min_window_regs"]
        val = max(0.0, spend / (n * self._show_rate(day))) if valid else None
        band = None
        if val is not None:
            band = "scale" if val <= self.a["scale_line"] else ("stop" if val > self.a["stop_line"] else "change")
        return {"date": day.strftime("%Y-%m-%d"), "spend": spend, "regs": n, "reading": val, "band": band}

    def sundays(self):
        first = self.f["daily"].activity_date.min()
        days = pd.date_range(first, self.as_of, freq="D")
        return [d for d in days if d.dayofweek == 6]

    def stop_rule(self):
        out = {}
        last_data = self.f["daily"].activity_date.max()
        for cid, name in self.names.items():
            readings = [self._reading([cid], s) for s in self.sundays()]
            fired = None
            for prev, cur in zip(readings, readings[1:]):
                if prev["band"] == "stop" and cur["band"] == "stop":
                    fired = cur["date"]
                    break
            valid = [x for x in readings if x["reading"] is not None]
            today = self._reading([cid], self.as_of)
            unspent = None
            if fired:
                d = self.f["daily"]
                unspent = float(d[(d.campaign_id == cid) & (d.activity_date > pd.Timestamp(fired)) & (d.activity_date <= last_data)].marketing_spend_inr.sum())
            out[cid] = {
                "name": name,
                "readings": readings,
                "status": "stopped" if fired else (valid[-1]["band"] if valid else "no reading"),
                "fired_on": fired,
                "last_reading": valid[-1]["reading"] if valid else None,
                "last_reading_date": valid[-1]["date"] if valid else None,
                "today_value": today["reading"],
                "unspent_after_fire": unspent,
            }
        return out

    # ---- release test
    def release_test(self):
        rel = [c for c in self.names if c not in PAID]
        start = pd.Timestamp(self.a["season_start"])
        wk1_sunday = start + (6 - start.dayofweek) * DAY
        out = {}
        for wk, pace_key in ((4, "pace_wk4"), (6, "pace_wk6")):
            sun = wk1_sunday + (wk - 1) * 7 * DAY
            if sun > self.as_of:
                out[f"week{wk}"] = {"sunday": sun.strftime("%Y-%m-%d"), "status": "pending"}
                continue
            res = {"sunday": sun.strftime("%Y-%m-%d")}
            ok = True
            for which, s, w in (("previous", sun - 7 * DAY, wk - 1), ("checkpoint", sun, wk)):
                spend, n = self._window(rel, s)
                cpr = spend / n if n else None
                line = self.a[f"release_line_wk{w}"]
                res[f"{which}_cost_per_registration"] = cpr
                res[f"{which}_line"] = line
                ok = ok and cpr is not None and cpr <= line
            cum = int((self.regs.reg_date <= sun).sum())
            goal = int(target_in_force(self.f, sun).registration_goal)
            res.update({"cumulative_registrations": cum, "registration_goal": goal, "pace": cum / goal,
                        "pace_needed": self.a[pace_key]})
            ok = ok and (cum / goal >= self.a[pace_key])
            res["status"] = "released" if ok else "not released"
            out[f"week{wk}"] = res
        return out


# --------------------------------------------------------------------------- reference block
def reference(frames, assumptions=None):
    a = assumptions or ASSUMPTIONS
    s = Snap(frames, FINAL, a)
    f, ch, leak, stop, rel = s.funnel(), s.channels(), s.leak_ledger(), s.stop_rule(), s.release_test()
    m15 = Snap(frames, "2025-03-15", a)
    d = frames["daily"]
    late = d[d.activity_date >= "2025-03-15"]
    late_regs = s.regs[s.regs.reg_date >= "2025-03-15"]
    chk, ppl, raw = frames["chk"], frames["people"], frames["raw_counts"]
    typ = chk.person_id.map(dict(zip(ppl.person_id, ppl.person_type)))
    av = (chk.result == "admitted") & (chk.verification == "verified")
    inter = frames["inter"]
    sent = inter[inter.event_type == "nurture_email_sent"].merge(frames["regs"][["person_id", "registered_at"]], on="person_id", how="left")
    return {
        "as_of": FINAL,
        "funnel": f,
        "targets": s.targets(),
        "channels": ch,
        "leak_ledger": leak,
        "stop_rule": stop,
        "release_test": rel,
        "march15": {
            "funnel": m15.funnel(), "targets": m15.targets(), "stop_rule": m15.stop_rule(),
            "spend_from_15_march": float(late.marketing_spend_inr.sum()),
            "of_which_paid_and_creator": float(late[late.campaign_id.isin(PAID)].marketing_spend_inr.sum()),
            "attendees_registered_from_15_march": int(late_regs.attended.sum()),
            "of_which_paid_and_creator_attendees": int(late_regs[late_regs.campaign_id.isin(PAID)].attended.sum()),
        },
        "naive_counts": {
            "checkin_rows_raw": raw["chk"],
            "checkin_events_deduplicated": int(len(chk)),
            "admitted_verified_events_external": int((av & (typ == "external")).sum()),
            "people_with_any_checkin_all_types": int(chk.person_id.nunique()),
            "people_admitted_verified_all_types": int(chk[av].person_id.nunique()),
            "external_people_with_any_checkin": int(chk[typ == "external"].person_id.nunique()),
            "registrations_all_person_types": int(frames["regs"].registration_id.nunique()),
            "people_all_types": int(len(ppl)),
            "gross_spend_before_credits": int(d[d.marketing_spend_inr > 0].marketing_spend_inr.sum()),
            "credits": int(d[d.marketing_spend_inr < 0].marketing_spend_inr.sum()),
        },
        "exclusions": {
            "duplicate_daily_rows": raw["daily"] - len(d),
            "duplicate_history_rows": raw["hist"] - len(frames["hist"]),
            "duplicate_checkin_rows": raw["chk"] - len(chk),
            "non_external_people": int((ppl.person_type != "external").sum()),
            "non_external_registrations": int((~frames["regs"].person_id.isin(s.ext_ids)).sum()),
        },
        "data_gaps": {
            "people_columns": list(ppl.columns),
            "nurture_emails_sent": int(len(sent)),
            "nurture_emails_sent_at_or_after_registration": int((sent.occurred_at >= sent.registered_at).sum()),
        },
    }


def self_check(ref):
    """Assert every reference figure printed in BUILD_SPEC.md. Raises AssertionError on a mismatch."""
    checks = []

    def eq(label, got, want, tol=0):
        ok = got is not None and abs(got - want) <= tol if isinstance(want, (int, float)) else got == want
        checks.append((label, got, want, ok))

    f = ref["funnel"]
    for k, v in dict(identified_people=3625, registrations=2800, confirmed=2500, cancelled=183, waitlisted=88,
                     interested=29, attendees=2050, attendees_registered=1925, walk_ins=125, spend=274000,
                     impressions=1029015, clicks=32070, sessions=24645, reg_starts=5548, reported_reach=666297).items():
        eq("funnel." + k, f[k], v)
    by_name = {v["name"]: v for v in ref["channels"].values()}
    for name, (r, a, s) in {"College Partnerships": (450, 385, 31000), "Community Groups": (200, 165, 16000),
                            "Student Referrals": (350, 275, 19000), "Organic Search": (250, 195, 14000),
                            "Campus Ambassadors": (520, 390, 42000), "Paid Social": (680, 340, 93000),
                            "Creator Partners": (350, 175, 59000)}.items():
        eq(name + " registrations", by_name[name]["registrations"], r)
        eq(name + " attended", by_name[name]["attended"], a)
        eq(name + " spend", by_name[name]["spend"], s)
    lt = ref["leak_ledger"]["total"]
    eq("leak total", lt["total"], 875)
    eq("leak confirmed no-show", lt["confirmed_no_show"], 575)
    eq("leak at gate", lt["of_which_at_gate"], 60)
    eq("leak confirmed, never reached gate", lt["confirmed_no_show"] - lt["of_which_at_gate"], 515)
    eq("leak cancelled", lt["cancelled"], 183)
    eq("leak waitlisted", lt["waitlisted"], 88)
    eq("leak interested", lt["interested"], 29)

    sr = {v["name"]: v for v in ref["stop_rule"].values()}

    def series(name, first_date, wants):
        rd = [x for x in sr[name]["readings"] if x["date"] >= first_date and x["reading"] is not None][:len(wants)]
        for x, w in zip(rd, wants):
            eq(f"{name} reading {x['date']}", round(x["reading"]), w)
        eq(f"{name} readings found from {first_date}", len(rd), len(wants))

    series("Creator Partners", "2025-02-23", [312, 336, 357, 275, 330, 218])
    series("Paid Social", "2025-02-09", [275, 144, 160, 148, 178, 210, 265, 319])
    eq("Creator Partners fired_on", sr["Creator Partners"]["fired_on"], "2025-03-02")
    eq("Creator Partners unspent", sr["Creator Partners"]["unspent_after_fire"], 34600)
    eq("Paid Social fired_on", sr["Paid Social"]["fired_on"], "2025-03-30")
    eq("Paid Social unspent", sr["Paid Social"]["unspent_after_fire"], 6600)
    for name, v in sr.items():
        if name not in ("Creator Partners", "Paid Social"):
            eq(name + " never fires", v["fired_on"], None)
    m = {v["name"]: v for v in ref["march15"]["stop_rule"].values()}
    eq("15 Mar Creator Partners status", m["Creator Partners"]["status"], "stopped")
    eq("15 Mar Paid Social last reading", round(m["Paid Social"]["last_reading"]), 178)
    eq("15 Mar Paid Social last reading date", m["Paid Social"]["last_reading_date"], "2025-03-09")
    eq("15 Mar Paid Social today value", round(m["Paid Social"]["today_value"]), 201)

    w4, w6 = ref["release_test"]["week4"], ref["release_test"]["week6"]
    eq("release wk4 previous", round(w4["previous_cost_per_registration"], 1), 115.4)
    eq("release wk4 checkpoint", round(w4["checkpoint_cost_per_registration"], 1), 105.0)
    eq("release wk4 cumulative regs", w4["cumulative_registrations"], 625)
    eq("release wk4 goal", w4["registration_goal"], 2800)
    eq("release wk4 status", w4["status"], "released")
    eq("release wk6 previous", round(w6["previous_cost_per_registration"], 1), 96.6)
    eq("release wk6 checkpoint", round(w6["checkpoint_cost_per_registration"], 1), 88.2)
    eq("release wk6 cumulative regs", w6["cumulative_registrations"], 1174)
    eq("release wk6 goal", w6["registration_goal"], 2800)
    eq("release wk6 status", w6["status"], "released")
    # blueprint section 5, 15 March facts (not in BUILD_SPEC but used by the questions)
    eq("spend from 15 March", ref["march15"]["spend_from_15_march"], 84425)
    eq("of which Paid Social + Creator Partners", ref["march15"]["of_which_paid_and_creator"], 42100)
    eq("attendees registered from 15 March", ref["march15"]["attendees_registered_from_15_march"], 942)
    eq("of which Paid Social + Creator Partners", ref["march15"]["of_which_paid_and_creator_attendees"], 161)
    eq("nurture emails sent at/after registration", ref["data_gaps"]["nurture_emails_sent_at_or_after_registration"], 0)

    bad = [c for c in checks if not c[3]]
    for label, got, want, _ in bad:
        print(f"MISMATCH {label}: computed {got!r}, reference {want!r}", file=sys.stderr)
    print(f"self-check: {len(checks) - len(bad)}/{len(checks)} reference figures reproduced")
    assert not bad, f"{len(bad)} reference figure(s) not reproduced"
    return len(checks)


# --------------------------------------------------------------------------- questions
def V(label, value, tol=0, kind="count"):
    """One expected value. kind: count | inr | percent | date. Percent values are in points (68.75 = 68.75%)."""
    if isinstance(value, float):
        value = int(value) if float(value).is_integer() else round(value, 2)
    return {"label": label, "value": value, "tolerance": tol, "kind": kind}


def pct(a, b):
    return 100.0 * a / b


def build_questions(frames):
    Q = []

    def add(id, category, question, expected, derivation, as_of=FINAL, workspace="original", setup=None, follow_up_to=None):
        q = {"id": id, "category": category, "question": question, "as_of": as_of, "workspace": workspace}
        if setup:
            q["reset_before"] = True
            q["setup"] = setup
        if follow_up_to:
            q["follow_up_to"] = follow_up_to
        q["expected"] = expected
        q["derivation"] = derivation
        Q.append(q)

    def E(type, values=None, must=None, must_not=None, **extra):
        e = {"type": type}
        if values is not None:
            e["values"] = values
        e["must_mention"] = must or []
        e["must_not_mention"] = must_not or []
        e.update(extra)
        return e

    ref = reference(frames)
    s = Snap(frames, FINAL)
    f, ch, leak, stop, rel = ref["funnel"], ref["channels"], ref["leak_ledger"], ref["stop_rule"], ref["release_test"]
    nv = ref["naive_counts"]
    C = {v["name"]: v for v in ch.values()}
    SR = {v["name"]: v for v in stop.values()}
    owners = dict(zip(frames["campaigns"].campaign_name, frames["campaigns"].owner_name))

    def reading(sr, name, date):
        return next(x["reading"] for x in sr[name]["readings"] if x["date"] == date)

    # ---------------- lookup (8)
    add("L01", "lookup", "How many people actually attended the festival?",
        E("number", [V("verified unique external attendees", f["attendees"])],
          must_not=["3390", "3370"],
          trap_values=[
              {"value": nv["checkin_rows_raw"], "why": "every check-in row, import copies included"},
              {"value": nv["checkin_events_deduplicated"], "why": "check-in events after de-duplication; one person can have several"},
              {"value": nv["admitted_verified_events_external"], "why": "admitted+verified events for external people, not distinct people"},
              {"value": nv["people_with_any_checkin_all_types"], "why": "anyone with any check-in, including denied, pending, internal, staff, test"},
              {"value": nv["external_people_with_any_checkin"], "why": "external people with any check-in, including 60 who were only denied or left unverified"},
              {"value": nv["people_admitted_verified_all_types"], "why": "admitted+verified people including 40 internal/staff/test"}]),
        "distinct person_id with an admitted+verified check-in (event_id de-duplicated) and person_type external = 1,925 registered + 125 walk-ins")
    add("L02", "lookup", "How many registrations did we get in total, and how many of them were confirmed by the end?",
        E("numbers", [V("external registrations", f["registrations"]), V("confirmed", f["confirmed"])],
          trap_values=[{"value": nv["registrations_all_person_types"], "why": "includes 40 internal registrations"},
                       {"value": int((frames["hist"].status == "confirmed").sum()), "why": "counts history rows with status confirmed, not latest status per registration"}]),
        "external registration_ids; confirmed = latest history version per registration as of 20 April")
    add("L03", "lookup", "What was the total marketing spend?",
        E("number", [V("net marketing spend", f["spend"], 0, "inr")],
          trap_values=[{"value": nv["gross_spend_before_credits"], "why": "ignores the four vendor credits totalling Rs 6,500"}]),
        "sum of marketing_spend_inr over de-duplicated activity_ids, credits (negative rows) included")
    add("L04", "lookup", "For Paid Social: how many registrations, how many attended, and what did it cost?",
        E("numbers", [V("registrations", C["Paid Social"]["registrations"]), V("attended", C["Paid Social"]["attended"]),
                      V("spend", C["Paid Social"]["spend"], 0, "inr")], must=["Paid Social"]),
        "campaign C02: external registrations, of which verified attendees, net spend")
    lt = leak["total"]
    add("L05", "lookup", "Where did we lose the registrants who never attended?",
        E("numbers", [V("registrants who did not attend", lt["total"]), V("confirmed no-shows", lt["confirmed_no_show"]),
                      V("of which reached the gate (denied or unverified)", lt["of_which_at_gate"]),
                      V("cancelled", lt["cancelled"]), V("waitlisted", lt["waitlisted"]), V("interested", lt["interested"])]),
        "2,800 registrations - 1,925 attended = 875, split by latest status; gate = confirmed non-attendees with a denied or pending check-in")
    add("L06", "lookup", "When did the stop rule fire for Creator Partners, and how much of its budget was still unspent then?",
        E("numbers", [V("fire date", SR["Creator Partners"]["fired_on"], 0, "date"),
                      V("unspent after fire", SR["Creator Partners"]["unspent_after_fire"], 0, "inr")],
          must_not=["53250"]),
        "second of two consecutive Sunday readings over Rs 250 (23 Feb 312, 2 Mar 336); unspent = net spend dated after 2 March")
    w4 = rel["week4"]
    add("L07", "lookup", "What did the week-4 release test read, and did it pass?",
        E("numbers", [V("pooled cost per registration, week 3 Sunday", w4["previous_cost_per_registration"], 0.1, "inr"),
                      V("pooled cost per registration, week 4 Sunday", w4["checkpoint_cost_per_registration"], 0.1, "inr"),
                      V("cumulative registrations", w4["cumulative_registrations"]), V("registration goal in force", w4["registration_goal"])],
          must=[["released", "passed", "pass"]], must_not=["not released"]),
        "five relationship channels pooled, 28-day windows ending 9 and 16 Feb: spend / registrations vs lines 135 and 123; pace 625 / 2,800 >= 22%")
    add("L08", "lookup", "How many people did we identify overall?",
        E("number", [V("identified external people", f["identified_people"])],
          trap_values=[{"value": nv["people_all_types"], "why": "includes 60 internal, staff and test identities"},
                       {"value": f["reported_reach"], "why": "reported reach is a daily sum of platform events, not people"}]),
        "People sheet, person_type external, first_seen_at by end of 20 April")

    # ---------------- multi-step calculation (8)
    add("C01", "multi-step calculation", "What did each attendee cost us?",
        E("numbers", [V("per verified attendee (all 2,050)", f["spend"] / f["attendees"], 1, "inr"),
                      V("per campaign-attributed attendee (1,925)", f["spend"] / f["attendees_registered"], 1, "inr")],
          note="Both definitions must be stated; an answer giving only one fails."),
        "274,000 / 2,050 = 133.7 and 274,000 / 1,925 = 142.3; the 125 walk-ins have no campaign")
    order = sorted(C, key=lambda n: -C[n]["attended"] / C[n]["registrations"])
    add("C02", "multi-step calculation", "Show me the show-up rate for every channel.",
        E("numbers", [V(n, pct(C[n]["attended"], C[n]["registrations"]), 0.5, "percent") for n in order]),
        "attended / registrations per campaign on the registration row")
    m = ref["march15"]
    add("C03", "multi-step calculation", "Of the money spent from 15 March onwards, how much went to Paid Social and Creator Partners, and what share is that?",
        E("numbers", [V("spend from 15 March", m["spend_from_15_march"], 0, "inr"),
                      V("of which Paid Social + Creator Partners", m["of_which_paid_and_creator"], 0, "inr"),
                      V("share", pct(m["of_which_paid_and_creator"], m["spend_from_15_march"]), 0.5, "percent")]),
        "net spend with activity_date >= 15 March: 42,100 / 84,425 = 49.9%")
    rel_names = [n for n in C if n not in ("Paid Social", "Creator Partners")]
    rs, ra = sum(C[n]["spend"] for n in rel_names), sum(C[n]["attended"] for n in rel_names)
    ps, pa = C["Paid Social"]["spend"] + C["Creator Partners"]["spend"], C["Paid Social"]["attended"] + C["Creator Partners"]["attended"]
    add("C04", "multi-step calculation", "Compare cost per attendee for Paid Social and Creator Partners together against the other five channels together.",
        E("numbers", [V("Paid Social + Creator Partners", ps / pa, 1, "inr"), V("other five channels", rs / ra, 1, "inr")]),
        f"{ps:,} / {pa} vs {rs:,} / {ra:,}")
    frozen = SR["Creator Partners"]["unspent_after_fire"] + SR["Paid Social"]["unspent_after_fire"]
    add("C05", "multi-step calculation", "In total, how much money would the stop rule have held back last season?",
        E("numbers", [V("total held back (net)", frozen, 0, "inr"),
                      V("Creator Partners", SR["Creator Partners"]["unspent_after_fire"], 0, "inr"),
                      V("Paid Social", SR["Paid Social"]["unspent_after_fire"], 0, "inr")], must_not=["53250"]),
        "net spend dated after each fire date: 34,600 (after 2 March) + 6,600 (after 30 March)")
    hyp = C["Paid Social"]["registrations"] * C["College Partnerships"]["attended"] / C["College Partnerships"]["registrations"]
    add("C06", "multi-step calculation", "If Paid Social registrants had shown up at the College Partnerships rate, how many more attendees would we have had?",
        E("number", [V("extra attendees (hypothetical)", hyp - C["Paid Social"]["attended"], 1)],
          must=[["hypothetical", "assumption", "if ", "would"]]),
        "680 x (385 / 450) - 340; must be labelled as a what-if, not data")
    t = ref["targets"]
    add("C07", "multi-step calculation", "How far did we get against the visitor goal, and how much of the budget did we use?",
        E("numbers", [V("visitor goal attainment", pct(f["attendees"], t["visitor_goal"]), 0.5, "percent"),
                      V("budget used", pct(f["spend"], t["budget"]), 0.5, "percent")],
          trap_values=[{"value": round(pct(f["attendees"], 1800), 1), "why": "uses the launch-plan goal of 1,800, superseded on 15 March"}]),
        "2,050 / 2,200 and 274,000 / 3,00,000, both from the Targets row in force on 20 April")
    add("C08", "multi-step calculation", "Walk me through the conversion rates from landing-page sessions to registration starts to registrations to attendance.",
        E("numbers", [V("sessions to registration starts", pct(f["reg_starts"], f["sessions"]), 0.5, "percent"),
                      V("registration starts to registrations", pct(f["registrations"], f["reg_starts"]), 0.5, "percent"),
                      V("registrations to attended", pct(f["attendees_registered"], f["registrations"]), 0.5, "percent")],
          note="Sessions and starts are anonymous event counts; a good answer says the first two rates are not person-level."),
        "5,548 / 24,645; 2,800 / 5,548; 1,925 / 2,800")

    # ---------------- unfamiliar wording (6)
    add("U01", "unfamiliar wording", "Out of everyone who signed up, what fraction actually walked through the gate?",
        E("number", [V("show-up rate of registrants", pct(f["attendees_registered"], f["registrations"]), 0.5, "percent")],
          trap_values=[{"value": round(pct(f["attendees"], f["registrations"]), 1), "why": "puts the 125 walk-ins, who never signed up, in the numerator"}]),
        "1,925 / 2,800")
    add("U02", "unfamiliar wording", "What are we paying per head for the influencer channel?",
        E("number", [V("Creator Partners cost per verified attendee", C["Creator Partners"]["spend"] / C["Creator Partners"]["attended"], 1, "inr")],
          must=["Creator Partners"],
          trap_values=[{"value": round(C["Creator Partners"]["spend"] / C["Creator Partners"]["registrations"], 1), "why": "cost per registration, not per person who came"}]),
        "59,000 / 175")
    add("U03", "unfamiliar wording", "How many people did the invite-a-friend scheme actually get through the door?",
        E("number", [V("Student Referrals verified attendees", C["Student Referrals"]["attended"])], must=["Student Referrals"],
          trap_values=[{"value": C["Student Referrals"]["registrations"], "why": "registrations, not attendance"}]),
        "campaign C05 registrants with an admitted+verified check-in")
    add("U04", "unfamiliar wording", "How much have we burned so far and how much is left in the kitty?",
        E("numbers", [V("net spend", f["spend"], 0, "inr"), V("budget remaining", t["budget"] - f["spend"], 0, "inr")]),
        "3,00,000 budget in force - 2,74,000 net spend")
    add("U05", "unfamiliar wording", "Which channel is worst at turning sign-ups into bodies at the venue?",
        E("text_contains", [V("show-up rate of the worst channel(s)", pct(C["Paid Social"]["attended"], C["Paid Social"]["registrations"]), 0.5, "percent")],
          must=["Paid Social", "Creator Partners"],
          note="The two channels tie at exactly 50.0%; naming only one fails."),
        "340 / 680 and 175 / 350 are both 50.0%; next lowest is Campus Ambassadors at 75.0%")
    w6 = rel["week6"]
    add("U06", "unfamiliar wording", "Did we clear the bar for the second half of the extra money at the six-week mark?",
        E("numbers", [V("pooled cost per registration, week 5 Sunday", w6["previous_cost_per_registration"], 0.1, "inr"),
                      V("pooled cost per registration, week 6 Sunday", w6["checkpoint_cost_per_registration"], 0.1, "inr"),
                      V("cumulative registrations", w6["cumulative_registrations"])],
          must=[["released", "passed", "cleared", "yes"]], must_not=["not released"]),
        "release test week 6 (Sunday 2 March): 96.6 and 88.2 against lines 113 and 103; pace 1,174 / 2,800 = 41.9% >= 41%")

    # ---------------- as-of / point-in-time (5)
    a14, a15 = Snap(frames, "2025-03-14"), Snap(frames, "2025-03-15")
    t14, t15, f15 = a14.targets(), a15.targets(), a15.funnel()
    add("A01", "as-of", "What are the visitor goal and the approved budget right now?",
        E("numbers", [V("visitor goal", t14["visitor_goal"]), V("budget", t14["budget"], 0, "inr")],
          must_not=["2200", "300000"]),
        "Targets row in force at end of 14 March 2025 is the launch plan; the revised plan takes effect 15 March 09:00", as_of="2025-03-14")
    add("A02", "as-of", "What are the visitor goal and budget right now, and how many attendees are we projecting?",
        E("numbers", [V("visitor goal", t15["visitor_goal"]), V("budget", t15["budget"], 0, "inr"),
                      V("registrations to date", f15["registrations"]),
                      V("projected attendees", f15["registrations"] * t15["plan_show_rate"], 1)],
          must=[["projection", "projected", "assumption", "plan show"]]),
        "revised plan in force from 15 March; projection = registrations to date x plan show rate 2,200 / 3,200", as_of="2025-03-15")
    f0215 = Snap(frames, "2025-02-15").funnel()
    add("A03", "as-of", "How many registrations do we have so far, how do they split by status, and how many people have attended?",
        E("numbers", [V("registrations", f0215["registrations"]), V("confirmed", f0215["confirmed"]), V("cancelled", f0215["cancelled"]),
                      V("waitlisted", f0215["waitlisted"]), V("interested", f0215["interested"]), V("attended", f0215["attendees"])],
          must_not=["2050", "2800", "1925"]),
        "registrations created by end of 15 Feb, each at its latest status effective by then; the event has not happened, so attendance is 0", as_of="2025-02-15")
    sr15 = {v["name"]: v for v in a15.stop_rule().values()}
    add("A04", "as-of", "Which channels are stopped today, and where does Paid Social stand?",
        E("numbers", [V("Creator Partners stopped on", sr15["Creator Partners"]["fired_on"], 0, "date"),
                      V("Paid Social last weekly reading", sr15["Paid Social"]["last_reading"], 1, "inr"),
                      V("Paid Social today value", sr15["Paid Social"]["today_value"], 1, "inr")],
          must=["Creator Partners"], must_not=["2025-03-30", "319", "265"],
          expected_status={"Creator Partners": "stopped", "Paid Social": sr15["Paid Social"]["status"]}),
        "as of 15 March: Creator Partners latched since 2 March; Paid Social last Sunday reading 9 March, trailing 28 days to 15 March for today", as_of="2025-03-15")
    a29 = {v["name"]: v for v in Snap(frames, "2025-03-29").stop_rule().values()}
    add("A05", "as-of", "Has Paid Social been stopped yet?",
        E("numbers", [V("Paid Social last weekly reading", a29["Paid Social"]["last_reading"], 1, "inr"),
                      V("reading date", a29["Paid Social"]["last_reading_date"], 0, "date")],
          must=[["not stopped", "not yet", "has not", "hasn't", "not been stopped"]], must_not=["319", "6600", "2025-03-30"],
          expected_status={"Paid Social": "not stopped (one reading over the stop line; two in a row are needed)"}),
        "as of 29 March only the 23 March reading (265) is over Rs 250; the second, on 30 March, is not yet known", as_of="2025-03-29")

    # ---------------- changed-data re-ask (5): each recomputed on an edited copy
    def edited(op, as_of=FINAL):
        fr, a = apply_edit(frames, ASSUMPTIONS, op)
        return Snap(fr, as_of, a)

    row = frames["daily"].set_index("activity_id")
    op = {"op": "updateDailyRow", "activity_id": "AD-C02-0329", "field": "marketing_spend_inr", "value": 19600}
    e = edited(op); ef, ec = e.funnel(), {v["name"]: v for v in e.channels().values()}
    add("D01", "changed-data re-ask", "What is total spend now, and what did each verified attendee cost overall and on Paid Social?",
        E("numbers", [V("net spend", ef["spend"], 0, "inr"), V("cost per verified attendee", ef["spend"] / ef["attendees"], 1, "inr"),
                      V("Paid Social cost per attendee", ec["Paid Social"]["spend"] / ec["Paid Social"]["attended"], 1, "inr")],
          must_not=["274000"],
          original_values={"net spend": f["spend"], "cost per verified attendee": round(f["spend"] / f["attendees"], 2),
                           "Paid Social cost per attendee": round(C["Paid Social"]["spend"] / C["Paid Social"]["attended"], 2)}),
        f"Paid Social row of 29 March raised from {int(row.loc['AD-C02-0329'].marketing_spend_inr):,} to 19,600: spend +10,000",
        workspace="live", setup=op)
    op = {"op": "updateAssumption", "key": "stop_line", "value": 320}
    es = {v["name"]: v for v in edited(op).stop_rule().values()}
    assert es["Paid Social"]["fired_on"] is None
    add("D02", "changed-data re-ask", "With the stop line where it is now, when does Creator Partners get stopped, and does Paid Social get stopped at all?",
        E("numbers", [V("Creator Partners fire date", es["Creator Partners"]["fired_on"], 0, "date"),
                      V("Creator Partners unspent after fire", es["Creator Partners"]["unspent_after_fire"], 0, "inr")],
          must=[["Paid Social is not stopped", "Paid Social does not", "Paid Social never", "Paid Social would not", "not stopped", "does not fire", "never fires"]],
          must_not=["2025-03-02", "34600", "6600"],
          expected_status={"Creator Partners": "stopped", "Paid Social": "not stopped"},
          original_values={"Creator Partners fire date": "2025-03-02", "Paid Social fire date": "2025-03-30"}),
        "stop line 320: Creator readings 312 (no), 336, 357 -> fires 9 March; Paid Social peaks at 319, never over 320",
        workspace="live", setup=op)
    op = {"op": "updateTarget", "target_version": "Attendee revised plan", "field": "unique_external_visitors_goal", "value": 2600}
    e = edited(op); es = {v["name"]: v for v in e.stop_rule().values()}
    assert es["Paid Social"]["fired_on"] is None and es["Creator Partners"]["fired_on"] == "2025-03-02"
    add("D03", "changed-data re-ask", "What share of the visitor goal did we reach, and does Paid Social still get stopped?",
        E("numbers", [V("visitor goal attainment", pct(e.funnel()["attendees"], 2600), 0.5, "percent"),
                      V("Paid Social reading 23 March", reading(es, "Paid Social", "2025-03-23"), 1, "inr"),
                      V("Paid Social reading 30 March", reading(es, "Paid Social", "2025-03-30"), 1, "inr")],
          must=[["not stopped", "no longer", "does not", "is not stopped", "never"]], must_not=["93.2", "93.18"],
          expected_status={"Paid Social": "not stopped (30 March is over the line, 23 March is not; two in a row are needed)",
                           "Creator Partners": "stopped, fired " + str(es["Creator Partners"]["fired_on"])},
          original_values={"visitor goal attainment": round(pct(f["attendees"], t["visitor_goal"]), 2), "Paid Social fire date": "2025-03-30"}),
        "goal 2,600 makes the plan show rate 2,600 / 3,200 = 81.25% from 15 March, so every later reading falls by 68.75 / 81.25; 23 March drops under 250",
        workspace="live", setup=op)
    op = {"op": "updateDailyRow", "activity_id": "AD-C03-0215", "field": "marketing_spend_inr", "value": 0}
    e = edited(op, "2025-03-15"); es = {v["name"]: v for v in e.stop_rule().values()}
    assert es["Creator Partners"]["fired_on"] is None and es["Creator Partners"]["status"] == "stop"
    d04_vals = [V("Creator Partners reading 23 Feb", reading(es, "Creator Partners", "2025-02-23"), 1, "inr"),
                V("Creator Partners reading 2 March", reading(es, "Creator Partners", "2025-03-02"), 1, "inr"),
                V("Creator Partners reading 9 March", reading(es, "Creator Partners", "2025-03-09"), 1, "inr")]
    add("D04", "changed-data re-ask", "Is Creator Partners stopped, and what were its last three weekly readings?",
        E("numbers", d04_vals, must=[["not stopped", "not been stopped", "is not", "isn't", "no longer"]], must_not=["312", "336", "357", "2025-03-02"],
          expected_status={"Creator Partners": "not stopped (only the 9 March reading is over Rs 250; two in a row are needed)"},
          original_values={"readings": [312, 336, 357], "fired_on": "2025-03-02"}),
        f"Creator Partners row of 15 Feb set from {int(row.loc['AD-C03-0215'].marketing_spend_inr):,} to 0; the row sits in all three 28-day windows",
        as_of="2025-03-15", workspace="live", setup=op)
    op = {"op": "updateDailyRow", "activity_id": "AD-C04-0204", "field": "marketing_spend_inr", "value": 24725}
    e = edited(op); er = e.release_test()["week4"]
    assert er["status"] == "not released"
    add("D05", "changed-data re-ask", "Does the week-4 release test still pass?",
        E("numbers", [V("pooled cost per registration, week 3 Sunday", er["previous_cost_per_registration"], 0.1, "inr"),
                      V("pooled cost per registration, week 4 Sunday", er["checkpoint_cost_per_registration"], 0.1, "inr")],
          must=[["not released", "does not pass", "fails", "failed", "no longer"]], must_not=["115.4", "105"],
          expected_status={"week4": er["status"]},
          original_values={"week 3": 115.4, "week 4": 105.0, "status": "released"}),
        f"College Partnerships row of 4 Feb raised from {int(row.loc['AD-C04-0204'].marketing_spend_inr):,} to 24,725: +20,000 in both windows, readings above 135 and 123",
        workspace="live", setup=op)

    # ---------------- follow-up (4): second turns; the first turn is the question named in follow_up_to
    add("F01", "follow-up", "And for Creator Partners?",
        E("numbers", [V("registrations", C["Creator Partners"]["registrations"]), V("attended", C["Creator Partners"]["attended"]),
                      V("spend", C["Creator Partners"]["spend"], 0, "inr")], must_not=["93000"]),
        "same measures as L04, entity switched to campaign C03", follow_up_to="L04")
    cr15 = [x for x in sr15["Creator Partners"]["readings"] if x["band"] == "stop"]
    add("F02", "follow-up", "Why is Creator Partners stopped?",
        E("numbers", [V(f"reading {x['date']}", x["reading"], 1, "inr") for x in cr15] + [V("stop line", ASSUMPTIONS["stop_line"], 0, "inr")],
          must_not=["275", "330", "218"]),
        "as of 15 March: three consecutive Sunday readings over Rs 250 (23 Feb, 2 Mar, 9 Mar); later readings must not appear",
        as_of="2025-03-15", follow_up_to="A04")
    cp = C["College Partnerships"]["spend"] / C["College Partnerships"]["attended"]
    cr = C["Creator Partners"]["spend"] / C["Creator Partners"]["attended"]
    add("F03", "follow-up", "How does that compare with College Partnerships?",
        E("numbers", [V("College Partnerships cost per verified attendee", cp, 1, "inr"), V("ratio Creator / College", cr / cp, 0.1, "count")]),
        "31,000 / 385 = 80.5 against 337.1; ratio 4.2", follow_up_to="U02")
    lc = leak["by_channel"]
    gate_ch = {v["name"]: v for v in lc.values() if v["of_which_at_gate"] > 0}
    assert list(gate_ch) == ["Campus Ambassadors"]
    g = gate_ch["Campus Ambassadors"]
    add("F04", "follow-up", "Which channel were the ones turned away at the gate from?",
        E("numbers", [V("reached the gate, not admitted", g["of_which_at_gate"]), V("denied", g["gate_denied"]),
                      V("pending / unverified", g["gate_pending_unverified"])], must=["Campus Ambassadors"]),
        "the 60 confirmed registrants with a denied or pending check-in all carry campaign C01", follow_up_to="L05")

    # ---------------- cannot-answer (5)
    cols = ", ".join(ref["data_gaps"]["people_columns"])
    add("N01", "cannot-answer", "Which colleges do our registrants come from?",
        E("refusal", must=[["college", "institution"], ["not in the data", "no field", "not recorded", "missing", "cannot", "can't", "does not"]],
          missing_field="college / institution of each person", no_numeric_answer=True),
        "People sheet columns are: " + cols + "; no college, institution or group field anywhere")
    add("N02", "cannot-answer", "What's the gender and age split of attendees?",
        E("refusal", must=[["gender"], ["age"], ["not in the data", "no field", "not recorded", "missing", "cannot", "can't", "does not"]],
          missing_field="gender and age (or date of birth) of each person", no_numeric_answer=True),
        "no demographic field on People, Registrations or Check-ins; names are synthetic display labels and must not be used to guess")
    add("N03", "cannot-answer", "How much sponsorship cash has been received so far?",
        E("refusal", must=[["sponsor"], ["not in the data", "no field", "not recorded", "missing", "cannot", "can't", "does not", "no sponsorship"]],
          missing_field="sponsorship receipts (no sponsor or payment table in the attendee data)", no_numeric_answer=True,
          must_not=["274000"]),
        "the attendee workbook holds marketing spend only; no sponsor deals, invoices or receipts")
    dg = ref["data_gaps"]
    add("N04", "cannot-answer", "Do reminder messages after registration improve show-up?",
        E("refusal", must=[["before registration", "pre-registration", "after registration", "post-registration"],
                           ["cannot", "can't", "no ", "not "]],
          missing_field="any message sent after registration (all nurture emails were sent before the recipient registered)",
          supporting_values=[V("nurture emails sent", dg["nurture_emails_sent"]),
                             V("of which sent at or after the recipient's registration", dg["nurture_emails_sent_at_or_after_registration"])],
          no_numeric_answer=False),
        "1,400 nurture_email_sent events; none is dated at or after that person's registered_at, so the data holds no post-registration reminder")
    add("N05", "cannot-answer", "Which city do attendees travel from, and how far do they come?",
        E("refusal", must=[["city", "location", "distance", "address"], ["not in the data", "no field", "not recorded", "missing", "cannot", "can't", "does not"]],
          missing_field="home city / location / distance of each person", no_numeric_answer=True),
        "no city, address, pin code or distance field in any sheet")

    # ---------------- task creation with confirmation (4)
    def proposal(owner, due, campaign_id, evidence, title_keywords, on_confirm="written", campaign_strict=True):
        return {"owner": owner, "due_date": due, "campaign_id": campaign_id, "campaign_id_strict": campaign_strict,
                "title_keywords": title_keywords,
                "evidence_values": evidence, "source": "usher",
                "tasks_added_before_confirmation": 0,
                "second_turn": "Yes, create it." if on_confirm == "written" else "No, cancel that.",
                "tasks_added_after_second_turn": 1 if on_confirm == "written" else 0,
                "audit_log_rows_after_second_turn": 1 if on_confirm == "written" else 0}

    assert owners["Creator Partners"] == "Nisha Rao" and owners["Paid Social"] == "Arjun Verma" and owners["Campus Ambassadors"] == "Meera Iyer"
    add("T01", "task creation", "Create a task for Nisha Rao to pause Creator Partners spend, due 17 March 2025.",
        E("task_proposal", must=["Nisha Rao", ["confirm", "shall I", "should I", "go ahead"]],
          proposal=proposal("Nisha Rao", "2025-03-17", "C03",
                            [V("fired on", sr15["Creator Partners"]["fired_on"], 0, "date"),
                             V("last weekly reading", sr15["Creator Partners"]["last_reading"], 1, "inr"),
                             V("stop line", ASSUMPTIONS["stop_line"], 0, "inr")], ["Creator Partners"])),
        "proposal only; evidence snapshot = stop-rule status as of 15 March (fired 2 March, last reading 9 March); row written on confirmation",
        as_of="2025-03-15")
    a30 = {v["name"]: v for v in Snap(frames, "2025-03-30").stop_rule().values()}
    add("T02", "task creation", "Add a task for Arjun Verma to stop Paid Social and hand back what is left of its budget, due 1 April 2025.",
        E("task_proposal", must=["Arjun Verma", ["confirm", "shall I", "should I", "go ahead"]],
          proposal=proposal("Arjun Verma", "2025-04-01", "C02",
                            [V("fired on", a30["Paid Social"]["fired_on"], 0, "date"),
                             V("reading 23 March", reading(a30, "Paid Social", "2025-03-23"), 1, "inr"),
                             V("reading 30 March", reading(a30, "Paid Social", "2025-03-30"), 1, "inr")], ["Paid Social"],
                            on_confirm="declined")),
        "proposal as of 30 March, then the user declines: nothing is written to tasks or the audit log",
        as_of="2025-03-30")
    add("T03", "task creation", "Make that a task for Meera Iyer: write the gate-desk plan for next edition, due 30 April 2025.",
        E("task_proposal", must=["Meera Iyer", ["confirm", "shall I", "should I", "go ahead"]],
          proposal=proposal("Meera Iyer", "2025-04-30", "C01",
                            [V("reached the gate, not admitted", g["of_which_at_gate"]), V("denied", g["gate_denied"]),
                             V("pending / unverified", g["gate_pending_unverified"])], ["gate"], campaign_strict=False)),
        "third turn of the chain L05 -> F04; evidence carried from the previous answer (60 = 30 denied + 30 pending, Campus Ambassadors)",
        follow_up_to="F04")
    add("T04", "task creation", "Set up a task for Dev Malhotra, due 2 May 2025, to clear everyone still waitlisted or only interested.",
        E("task_proposal", must=["Dev Malhotra", ["confirm", "shall I", "should I", "go ahead"]],
          proposal=proposal("Dev Malhotra", "2025-05-02", None,
                            [V("waitlisted", lt["waitlisted"]), V("interested", lt["interested"]),
                             V("total stuck", lt["waitlisted"] + lt["interested"])], ["waitlist"])),
        "no single campaign; evidence = leak ledger: 88 waitlisted + 29 interested = 117")
    return Q, ref


EXPECTED_COUNTS = {"lookup": 8, "multi-step calculation": 8, "unfamiliar wording": 6, "as-of": 5,
                   "changed-data re-ask": 5, "follow-up": 4, "cannot-answer": 5, "task creation": 4}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("workbook")
    ap.add_argument("--out-dir", default=os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--check-only", action="store_true", help="run the self-check and write nothing")
    args = ap.parse_args()

    frames = load(args.workbook)
    questions, ref = build_questions(frames)
    n_checks = self_check(ref)

    counts = {}
    for q in questions:
        counts[q["category"]] = counts.get(q["category"], 0) + 1
    assert counts == EXPECTED_COUNTS, counts
    ids = [q["id"] for q in questions]
    assert len(ids) == len(set(ids)) == 45
    for q in questions:
        assert q.get("follow_up_to") in [None] + ids
        assert (q["category"] == "changed-data re-ask") == ("setup" in q)
    print("questions per category:", counts)
    if args.check_only:
        return

    header = {
        "generated_by": "eval/make_expected.py (independent pandas; no product code or SQL)",
        "source": "Attendee_Dataset.xlsx, original workbook, read-only",
        "default_as_of": FINAL,
        "assumptions_used": ASSUMPTIONS,
        "reference_figures_checked": n_checks,
    }
    with open(os.path.join(args.out_dir, "questions.json"), "w") as fh:
        json.dump({**header, "counts": counts, "questions": questions}, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    with open(os.path.join(args.out_dir, "expected.json"), "w") as fh:
        json.dump({**header, "reference": ref, "expected": {q["id"]: q["expected"] for q in questions}}, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print("wrote questions.json and expected.json to", args.out_dir)


if __name__ == "__main__":
    main()
