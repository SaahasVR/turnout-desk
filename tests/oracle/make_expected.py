"""Independent pandas oracle for the Turnout Desk metric layer.

Reads the ORIGINAL WORKBOOK directly (not the database, not the seed CSVs, not the SQL) and re-implements every
definition in plain pandas, then writes tests/oracle/expected.json. The node test (tests/metrics.test.ts) calls every
function in lib/metrics.ts at the same as-of dates on a seeded local Postgres and compares.

Usage: python3 -I tests/oracle/make_expected.py [workbook.xlsx] [out.json]
Defaults: $WORKBOOK or /home/claude/data/Attendee_Dataset.xlsx ; tests/oracle/expected.json

Timestamps in the workbook are Asia/Kolkata wall-clock values, so "as of the end of day D" is simply "< D + 1 day".
"""
import json, math, os, sys
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
WORKBOOK = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("WORKBOOK", "/home/claude/data/Attendee_Dataset.xlsx")
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "expected.json")
AS_OF_DATES = ["2025-02-16", "2025-03-02", "2025-03-15", "2025-03-30", "2025-04-12", "2025-04-20"]

# ---- assumptions (the oracle's own copy of the contract's constants; the app keeps its copy in app.assumptions)
ASSUME = {
    "season_start": "2025-01-20", "window_days": 28, "min_window_regs": 50, "scale_line": 130, "stop_line": 250,
    "release_excluded_campaigns": "C02,C03",
    "release_line_wk3": 135, "release_line_wk4": 123, "release_line_wk5": 113, "release_line_wk6": 103,
    "pace_wk4": 0.22, "pace_wk6": 0.41,
    "plan_budget_inr": 300000, "plan_base_budget_inr": 300000, "plan_base_attendees": 2470, "plan_base_registrations": 3013,
    "plan_stretch_attendees": 2990, "plan_walkins": 125, "plan_tranche_cost_per_attendee": 155, "plan_tranche_cost_low": 144,
    "plan_tranche_cost_mid": 192, "plan_tranche_cost_high": 250,
}
SEASON_START = pd.Timestamp(ASSUME["season_start"])
WIN = ASSUME["window_days"]
EXCLUDED = ASSUME["release_excluded_campaigns"].split(",")

book = pd.read_excel(WORKBOOK, sheet_name=None)
RAW = {k: book[k] for k in ["Daily Marketing", "People", "Interest and Engagement", "Registrations", "Registration History", "Check-ins", "Targets", "Campaigns", "Event"]}

# ---- clean entities: one row per stable id (first occurrence)
DM = RAW["Daily Marketing"].drop_duplicates("activity_id").copy()
DM["d"] = pd.to_datetime(DM.activity_date).dt.normalize()
PEOPLE = RAW["People"].drop_duplicates("person_id").copy()
PEOPLE["t"] = pd.to_datetime(PEOPLE.first_seen_at)
IE = RAW["Interest and Engagement"].drop_duplicates("interaction_id").copy()
IE["t"] = pd.to_datetime(IE.occurred_at)
REG = RAW["Registrations"].drop_duplicates("registration_id").copy()
REG["t"] = pd.to_datetime(REG.registered_at)
REG["d"] = REG.t.dt.normalize()
HIST = RAW["Registration History"].drop_duplicates("history_id").copy()
HIST["t"] = pd.to_datetime(HIST.effective_at)
CHK = RAW["Check-ins"].drop_duplicates("event_id").copy()
CHK["t"] = pd.to_datetime(CHK.occurred_at)
CHK["d"] = CHK.t.dt.normalize()
TGT = RAW["Targets"].copy()
TGT["t"] = pd.to_datetime(TGT.effective_at)
CAMPAIGNS = RAW["Campaigns"].drop_duplicates("campaign_id").sort_values("campaign_id")
CAMP_IDS = list(CAMPAIGNS.campaign_id)
CAMP_NAME = dict(zip(CAMPAIGNS.campaign_id, CAMPAIGNS.campaign_name))
EVENT_START = pd.to_datetime(RAW["Event"].event_starts_at.iloc[0]).normalize()


def ds(ts):
    return None if ts is None or pd.isna(ts) else pd.Timestamp(ts).strftime("%Y-%m-%d")


def div(a, b):
    if a is None or b is None:
        return None
    b = float(b)
    return None if b == 0 else float(a) / b


def monday(ts):
    ts = pd.Timestamp(ts).normalize()
    return ts - pd.Timedelta(days=ts.weekday())


def target_at(end_of_day):
    """Latest targets row effective before the end of that day."""
    t = TGT[TGT.t < pd.Timestamp(end_of_day) + pd.Timedelta(days=1)].sort_values(["t", "target_version"])
    return None if t.empty else t.iloc[-1]


def plan_rate_at(day):
    t = target_at(day)
    return None if t is None else div(t.unique_external_visitors_goal, t.registration_goal)


class Snap:
    """Everything visible as of the end of day `d`."""

    def __init__(self, d):
        self.d = pd.Timestamp(d)
        cut = self.d + pd.Timedelta(days=1)
        self.cut = cut
        self.people_all = PEOPLE[PEOPLE.t < cut]
        self.people = self.people_all[self.people_all.person_type == "external"]
        ext = set(self.people.person_id)
        self.ext = ext
        self.dm = DM[DM.d <= self.d]
        self.reg_all = REG[REG.t < cut]
        reg = self.reg_all[self.reg_all.person_id.isin(ext)].copy()
        hist = HIST[HIST.t < cut].sort_values(["registration_id", "t", "history_id"])
        self.hist = hist
        reg["status"] = reg.registration_id.map(hist.groupby("registration_id").status.last())
        self.chk_all = CHK[CHK.t < cut]
        self.chk = self.chk_all[self.chk_all.person_id.isin(ext)]
        ok = self.chk[(self.chk.result == "admitted") & (self.chk.verification == "verified")]
        self.ok = ok
        self.att = set(ok.person_id)
        reg["attended"] = reg.person_id.isin(self.att)
        self.reg = reg
        self.ie = IE[(IE.t < cut) & IE.person_id.isin(ext)]
        self.tgt = TGT[TGT.t < cut].sort_values(["t", "target_version"])
        self.target = None if self.tgt.empty else self.tgt.iloc[-1]
        self.rate = None if self.target is None else div(self.target.unique_external_visitors_goal, self.target.registration_goal)

    # ---------------------------------------------------------------- funnel
    def funnel(self):
        r, dm, t = self.reg, self.dm, self.target
        n_reg = int(r.person_id.nunique())
        conf = int((r.status == "confirmed").sum())
        att_reg = int(r.attended.sum())
        att_conf = int((r.attended & (r.status == "confirmed")).sum())
        spend = int(dm.marketing_spend_inr.sum())
        person_days = int(self.ok.drop_duplicates(["person_id", "d"]).shape[0])
        goal = lambda c: None if t is None else int(t[c])
        out = {
            "asOf": ds(self.d), "identifiedPeople": len(self.people), "registrations": n_reg, "confirmed": conf,
            "cancelled": int((r.status == "cancelled").sum()), "waitlisted": int((r.status == "waitlisted").sum()),
            "interested": int((r.status == "interested").sum()), "verifiedAttendees": len(self.att),
            "attendeesRegistered": att_reg, "attendeesConfirmed": att_conf, "attendeesWalkin": len(self.att - set(r.person_id)),
            "personDays": person_days, "impressions": int(dm.impressions.sum()), "clicks": int(dm.clicks.sum()),
            "reportedReach": int(dm.reported_reach.sum()), "sessions": int(dm.landing_page_sessions.sum()),
            "regStarts": int(dm.registration_starts.sum()), "spend": spend,
            "targetVersion": None if t is None else t.target_version, "targetEffectiveDay": None if t is None else ds(t.t),
            "goalPeople": goal("identified_external_people_goal"), "goalRegs": goal("registration_goal"),
            "goalVisitors": goal("unique_external_visitors_goal"), "budget": goal("marketing_budget_inr"), "planShowRate": self.rate,
        }
        out.update({
            "ctr": div(out["clicks"], out["impressions"]), "sessionToStart": div(out["regStarts"], out["sessions"]),
            "startToRegistration": div(n_reg, out["regStarts"]), "confirmRate": div(conf, n_reg), "showRate": div(att_reg, n_reg),
            "showRateConfirmed": div(att_conf, conf), "costPerRegistration": div(spend, n_reg),
            "costPerVerifiedAttendee": div(spend, len(self.att)), "costPerAttributedAttendee": div(spend, att_reg),
            "budgetRemaining": None if t is None else out["budget"] - spend, "budgetUsedShare": div(spend, out["budget"]),
            "peopleAttainment": div(len(self.people), out["goalPeople"]), "registrationAttainment": div(n_reg, out["goalRegs"]),
            "visitorAttainment": div(len(self.att), out["goalVisitors"]),
            "projectedAttendees": None if self.rate is None else n_reg * self.rate,
            "projectedAttainment": None if self.rate is None else div(n_reg * self.rate, out["goalVisitors"]),
        })
        return out

    def targets_and_pace(self):
        f = self.funnel()
        versions = [{"targetVersion": v.target_version, "effectiveDay": ds(v.t), "goalPeople": int(v.identified_external_people_goal),
                     "goalRegs": int(v.registration_goal), "goalVisitors": int(v.unique_external_visitors_goal), "budget": int(v.marketing_budget_inr),
                     "planShowRate": div(v.unique_external_visitors_goal, v.registration_goal)} for v in self.tgt.itertuples()]
        return {
            "inForce": versions[-1] if versions else None,
            "actuals": {"identifiedPeople": f["identifiedPeople"], "registrations": f["registrations"], "confirmed": f["confirmed"],
                        "verifiedAttendees": f["verifiedAttendees"], "spend": f["spend"]},
            "attainment": {"people": f["peopleAttainment"], "registrations": f["registrationAttainment"], "visitors": f["visitorAttainment"]},
            "budget": {"budgetInr": f["budget"], "spendInr": f["spend"], "usedShare": f["budgetUsedShare"], "remainingInr": f["budgetRemaining"]},
            "projection": {"registrations": f["registrations"], "planShowRate": f["planShowRate"], "projectedAttendees": f["projectedAttendees"],
                           "goalVisitors": f["goalVisitors"], "projectedAttainment": f["projectedAttainment"], "kind": "target"},
            "versions": versions,
            "event": {"startDay": ds(EVENT_START), "daysToEvent": int((EVENT_START - self.d).days)},
        }

    # ---------------------------------------------------------------- campaign table
    def campaign_row(self, cid):
        r = self.reg[self.reg.campaign_id == cid]
        dm = self.dm[self.dm.campaign_id == cid]
        bro = set(self.ie[self.ie.event_type == "brochure_download"].person_id) | set(
            IE[(IE.t < self.cut) & (IE.event_type == "brochure_download")].person_id)
        regs, conf, att = len(r), int((r.status == "confirmed").sum()), int(r.attended.sum())
        spend = int(dm.marketing_spend_inr.sum())
        att_conf = int((r.attended & (r.status == "confirmed")).sum())
        canc = int((r.status == "cancelled").sum())
        bro_regs = int(r.person_id.isin(bro).sum())
        exp = None if self.rate is None else regs * self.rate
        return {
            "campaignId": cid, "campaignName": CAMP_NAME[cid], "impressions": int(dm.impressions.sum()), "clicks": int(dm.clicks.sum()),
            "reportedReach": int(dm.reported_reach.sum()), "sessions": int(dm.landing_page_sessions.sum()),
            "regStarts": int(dm.registration_starts.sum()), "spend": spend, "people": int((self.people.first_campaign_id == cid).sum()),
            "regs": regs, "confirmed": conf, "cancelled": canc, "waitlisted": int((r.status == "waitlisted").sum()),
            "interested": int((r.status == "interested").sum()), "attended": att, "attendedConfirmed": att_conf, "brochureRegs": bro_regs,
            "planShowRate": self.rate, "ctr": div(dm.clicks.sum(), dm.impressions.sum()),
            "sessionToStart": div(dm.registration_starts.sum(), dm.landing_page_sessions.sum()),
            "startToRegistration": div(regs, dm.registration_starts.sum()), "confirmRate": div(conf, regs), "cancelRate": div(canc, regs),
            "showRate": div(att, regs), "showRateConfirmed": div(att_conf, conf), "brochureRate": div(bro_regs, regs),
            "costPerRegistration": div(spend, regs), "costPerAttendee": div(spend, att), "expectedAttendees": exp,
            "costPerExpectedAttendee": None if exp is None else div(spend, exp),
        }

    def campaign_metrics(self):
        rows = [self.campaign_row(c) for c in CAMP_IDS]
        keys = {"spend": "spend", "regs": "regs", "confirmed": "confirmed", "attended": "attended", "people": "people", "impressions": "impressions",
                "clicks": "clicks", "sessions": "sessions", "regStarts": "regStarts", "reportedReach": "reportedReach"}
        return {"campaigns": rows, "totals": {k: sum(r[v] for r in rows) for k, v in keys.items()}}

    # ---------------------------------------------------------------- weekly table
    def weekly(self, cid=None, frm=None, to=None):
        wk1 = monday(SEASON_START)
        firsts = [wk1]
        if len(self.dm):
            firsts.append(monday(self.dm.d.min()))
        if len(self.reg):
            firsts.append(monday(self.reg.d.min()))
        weeks = pd.date_range(min(firsts), monday(self.d), freq="7D")
        rows, totals = [], []
        for wk in weeks:
            we = wk + pd.Timedelta(days=6)
            if frm is not None and we < pd.Timestamp(frm):
                continue
            if to is not None and wk > pd.Timestamp(to):
                continue
            week_rows = []
            for c in ([cid] if cid else CAMP_IDS):
                dm = self.dm[(self.dm.campaign_id == c) & (self.dm.d >= wk) & (self.dm.d <= we)]
                r = self.reg[(self.reg.campaign_id == c) & (self.reg.d >= wk) & (self.reg.d <= we)]
                week_rows.append({
                    "campaignId": c, "campaignName": CAMP_NAME[c], "weekStart": ds(wk), "weekEnd": ds(we), "seasonWeek": int((wk - wk1).days // 7 + 1),
                    "isPartial": bool(we > self.d), "spend": int(dm.marketing_spend_inr.sum()), "impressions": int(dm.impressions.sum()),
                    "clicks": int(dm.clicks.sum()), "reportedReach": int(dm.reported_reach.sum()), "sessions": int(dm.landing_page_sessions.sum()),
                    "regStarts": int(dm.registration_starts.sum()), "registrations": len(r), "attendedToDate": int(r.attended.sum()),
                    "costPerRegistration": div(dm.marketing_spend_inr.sum(), len(r)) if len(dm) else None,
                })
            rows += week_rows
            tot = {k: sum(x[k] for x in week_rows) for k in ["spend", "impressions", "clicks", "reportedReach", "sessions", "regStarts", "registrations", "attendedToDate"]}
            tot.update({"weekStart": ds(wk), "weekEnd": ds(we), "seasonWeek": week_rows[0]["seasonWeek"], "isPartial": week_rows[0]["isPartial"],
                        "costPerRegistration": div(tot["spend"], tot["registrations"])})
            totals.append(tot)
        return {"rows": rows, "totals": totals}

    # ---------------------------------------------------------------- stop rule
    def window(self, cids, end):
        """Net spend and external registrations in the reading window ending on `end`, for a set of campaigns."""
        start = end - pd.Timedelta(days=WIN - 1)
        sp = self.dm[self.dm.campaign_id.isin(cids) & (self.dm.d >= start) & (self.dm.d <= end)].marketing_spend_inr.sum()
        n = int((self.reg.campaign_id.isin(cids) & (self.reg.d >= start) & (self.reg.d <= end)).sum())
        return int(sp), n

    @staticmethod
    def band(v):
        if v is None:
            return None
        return "scale" if v <= ASSUME["scale_line"] else ("change" if v <= ASSUME["stop_line"] else "stop")

    def stop_rule(self):
        first_sunday = SEASON_START + pd.Timedelta(days=(6 - SEASON_START.weekday()) % 7)
        sundays = list(pd.date_range(first_sunday, self.d, freq="7D"))
        readings, status = [], []
        all_dm = DM  # every de-duplicated ledger row, including rows after the as-of date (hindsight field only)
        for c in CAMP_IDS:
            series, prev_over = [], False
            for i, s in enumerate(sundays):
                sp, n = self.window([c], s)
                rate = plan_rate_at(s)
                val = max(sp, 0) / (n * rate) if (n >= ASSUME["min_window_regs"] and n > 0 and rate) else None
                over = val is not None and val > ASSUME["stop_line"]
                series.append({
                    "campaignId": c, "campaignName": CAMP_NAME[c], "sunday": ds(s), "seasonWeek": i + 1, "windowStart": ds(s - pd.Timedelta(days=WIN - 1)),
                    "spend": sp, "regs": n, "planShowRate": rate, "expectedAttendees": None if rate is None else n * rate, "reading": val,
                    "isValid": val is not None, "band": self.band(val), "overStopLine": over, "secondOverInARow": bool(over and prev_over),
                })
                prev_over = over
            readings += series
            fired = next((x["sunday"] for x in series if x["secondOverInARow"]), None)
            valid = [x for x in series if x["isValid"]]
            last = valid[-1] if valid else None
            tsp, tn = self.window([c], self.d)
            today = max(tsp, 0) / (tn * self.rate) if (tn >= ASSUME["min_window_regs"] and tn > 0 and self.rate) else None
            mine = all_dm[all_dm.campaign_id == c]
            status.append({
                "campaignId": c, "campaignName": CAMP_NAME[c],
                "status": "stopped" if fired else (last["band"] if last else "no reading"), "latched": fired is not None,
                "firedOn": fired, "firstFiredOn": fired, "reopenedOn": None,
                "lastReading": last["reading"] if last else None, "lastReadingDate": last["sunday"] if last else None, "lastBand": last["band"] if last else None,
                "todayValue": today, "todaySpend": tsp, "todayRegs": tn, "todayShowRate": self.rate,
                "unspentAfterFire": int(mine[mine.d > pd.Timestamp(fired)].marketing_spend_inr.sum()) if fired else None,
                "spentAfterFireToAsOf": int(mine[(mine.d > pd.Timestamp(fired)) & (mine.d <= self.d)].marketing_spend_inr.sum()) if fired else None,
            })
        readings.sort(key=lambda x: (x["sunday"], x["campaignId"]))
        return {
            "status": status, "readings": readings,
            "lines": {"stopLine": ASSUME["stop_line"], "scaleLine": ASSUME["scale_line"], "minWindowRegs": ASSUME["min_window_regs"], "windowDays": WIN},
            "totalUnspentAfterFire": sum(x["unspentAfterFire"] or 0 for x in status),
        }

    # ---------------------------------------------------------------- release test
    def release_test(self):
        wk1 = monday(SEASON_START)
        pooled = [c for c in CAMP_IDS if c not in EXCLUDED]

        def reading(week):
            s = wk1 + pd.Timedelta(days=7 * week - 1)
            closed = s <= self.d
            sp, n = self.window(pooled, s)
            val = max(sp, 0) / n if (closed and n >= ASSUME["min_window_regs"] and n > 0) else None
            return s, closed, sp, n, val

        out = []
        for week in (4, 6):
            s, closed, sp, n, val = reading(week)
            ps, pclosed, psp, pn, pval = reading(week - 1)
            line, pline = ASSUME[f"release_line_wk{week}"], ASSUME[f"release_line_wk{week - 1}"]
            t = target_at(s)
            goal = None if t is None else int(t.registration_goal)
            cum = int((self.reg.d <= s).sum()) if closed else None
            need = ASSUME[f"pace_wk{week}"]
            cost_ok = (val is not None and pval is not None and val <= line and pval <= pline) if closed else None
            pace_ok = (cum is not None and goal is not None and cum >= need * goal) if closed else None
            out.append({
                "checkpointWeek": week, "checkpointSunday": ds(s), "prevSunday": ds(ps), "prevReading": pval, "prevLine": pline,
                "prevSpend": psp if pclosed else None, "prevRegs": pn if pclosed else None, "reading": val, "line": line,
                "spend": sp if closed else None, "regs": n if closed else None, "cumRegs": cum, "regGoal": goal,
                "paceShare": div(cum, goal) if cum is not None else None, "paceNeededShare": need,
                "paceNeededRegs": None if goal is None else int(math.ceil(round(need * goal, 9))),
                "costOk": cost_ok, "paceOk": pace_ok,
                "status": "pending" if not closed else ("released" if (cost_ok and pace_ok) else "not released"),
            })
        ref = lambda ids: [{"campaignId": c, "campaignName": CAMP_NAME[c]} for c in ids]
        return {"checkpoints": out, "pooledChannels": ref(pooled), "excludedChannels": ref([c for c in CAMP_IDS if c in EXCLUDED])}

    # ---------------------------------------------------------------- leak ledger
    def leak_ledger(self):
        gate = self.chk_all.groupby("person_id").result.agg(lambda s: (s == "denied").any())  # person -> any denied
        rows = []
        for c in CAMP_IDS:
            r = self.reg[self.reg.campaign_id == c]
            na = r[~r.attended]
            conf = na[na.status == "confirmed"]
            at_gate = conf[conf.person_id.isin(gate.index)]
            denied = int(at_gate.person_id.map(gate).sum()) if len(at_gate) else 0
            rows.append({
                "campaignId": c, "campaignName": CAMP_NAME[c], "registrations": len(r), "attended": int(r.attended.sum()), "notAttended": len(na),
                "confirmedNoShow": len(conf), "confirmedNeverAtGate": len(conf) - len(at_gate), "confirmedAtGate": len(at_gate),
                "gateDenied": denied, "gatePendingUnverified": len(at_gate) - denied,
                "cancelled": int((na.status == "cancelled").sum()), "waitlisted": int((na.status == "waitlisted").sum()),
                "interested": int((na.status == "interested").sum()),
                "otherStatus": int((~na.status.isin(["confirmed", "cancelled", "waitlisted", "interested"])).sum()),
            })
        total = {k: sum(x[k] for x in rows) for k in rows[0] if k not in ("campaignId", "campaignName")}
        total.update({"campaignId": None})
        return {"rows": rows, "total": total, "eventStarted": bool(len(self.chk_all) > 0)}

    # ---------------------------------------------------------------- exclusions (raw rows, as of the date)
    def exclusions(self):
        cut = self.cut
        raw_dm = RAW["Daily Marketing"]; raw_dm = raw_dm[pd.to_datetime(raw_dm.activity_date) <= self.d]
        raw_h = RAW["Registration History"]; raw_h = raw_h[pd.to_datetime(raw_h.effective_at) < cut]
        raw_c = RAW["Check-ins"]; raw_c = raw_c[pd.to_datetime(raw_c.occurred_at) < cut]
        non_ext = set(self.people_all[self.people_all.person_type != "external"].person_id)
        ck = self.chk_all
        vals = [
            ("dup_daily_marketing", len(raw_dm) - raw_dm.activity_id.nunique()),
            ("dup_reg_history", len(raw_h) - raw_h.history_id.nunique()),
            ("dup_checkins", len(raw_c) - raw_c.event_id.nunique()),
            ("non_external_people", len(non_ext)),
            ("non_external_registrations", int(self.reg_all.person_id.isin(non_ext).sum())),
            ("checkins_denied", int((ck.result == "denied").sum())),
            ("checkins_pending_unverified", int((ck.verification != "verified").sum())),
            ("checkins_admitted_verified_non_external", int(((ck.result == "admitted") & (ck.verification == "verified") & ck.person_id.isin(non_ext)).sum())),
        ]
        return {"rows": [{"ruleKey": k, "n": int(v)} for k, v in vals],
                "rawRows": {"people": len(RAW["People"]), "registrations": len(RAW["Registrations"]), "registrationHistory": len(RAW["Registration History"]),
                            "checkins": len(RAW["Check-ins"]), "interactions": len(RAW["Interest and Engagement"]), "campaignDaily": len(RAW["Daily Marketing"]),
                            "campaigns": len(RAW["Campaigns"]), "targets": len(RAW["Targets"])}}

    # ---------------------------------------------------------------- generic measure query
    def frames(self):
        """One frame per kind of record, each with a date column `d`, campaign column `c` and its other attributes."""
        dm = self.dm.rename(columns={"campaign_id": "c"})
        reg = self.reg.rename(columns={"campaign_id": "c"})
        ppl = self.people.assign(d=self.people.t.dt.normalize()).rename(columns={"first_campaign_id": "c"})
        first_reg = self.reg.sort_values(["t", "registration_id"]).drop_duplicates("person_id").set_index("person_id").campaign_id
        g = self.ok.groupby("person_id")
        att = pd.DataFrame({"d": g.d.min(), "days": g.d.nunique()}).reset_index()
        att["c"] = att.person_id.map(first_reg)
        att["registered"] = att.person_id.isin(first_reg.index)
        ie = self.ie.assign(d=self.ie.t.dt.normalize()).rename(columns={"campaign_id": "c"})
        gate = self.chk.assign(c=self.chk.person_id.map(first_reg))
        return {"daily": dm, "regs": reg, "people": ppl, "attendees": att, "interactions": ie, "gate": gate}

    MEASURES = {
        # key: (numerator part, denominator part or None); part = (frame, row filter, aggregate)
        "spend": (("daily", None, "marketing_spend_inr"), None),
        "impressions": (("daily", None, "impressions"), None),
        "clicks": (("daily", None, "clicks"), None),
        "reported_reach": (("daily", None, "reported_reach"), None),
        "sessions": (("daily", None, "landing_page_sessions"), None),
        "registration_starts": (("daily", None, "registration_starts"), None),
        "identified_people": (("people", None, "count"), None),
        "registrations": (("regs", None, "count"), None),
        "confirmed": (("regs", lambda f: f.status == "confirmed", "count"), None),
        "cancelled": (("regs", lambda f: f.status == "cancelled", "count"), None),
        "waitlisted": (("regs", lambda f: f.status == "waitlisted", "count"), None),
        "interested": (("regs", lambda f: f.status == "interested", "count"), None),
        "attended_registrations": (("regs", lambda f: f.attended, "count"), None),
        "not_attended_registrations": (("regs", lambda f: ~f.attended, "count"), None),
        "verified_attendees": (("attendees", None, "count"), None),
        "walk_in_attendees": (("attendees", lambda f: ~f.registered, "count"), None),
        "attendee_days": (("attendees", None, "days"), None),
        "interactions": (("interactions", None, "count"), None),
        "gate_records": (("gate", None, "count"), None),
        "expected_attendees": (("regs", None, "count_x_rate"), None),
        "ctr": (("daily", None, "clicks"), ("daily", None, "impressions")),
        "session_to_start": (("daily", None, "registration_starts"), ("daily", None, "landing_page_sessions")),
        "start_to_registration": (("regs", None, "count"), ("daily", None, "registration_starts")),
        "confirm_rate": (("regs", lambda f: f.status == "confirmed", "count"), ("regs", None, "count")),
        "cancel_rate": (("regs", lambda f: f.status == "cancelled", "count"), ("regs", None, "count")),
        "show_rate": (("regs", lambda f: f.attended, "count"), ("regs", None, "count")),
        "show_rate_confirmed": (("regs", lambda f: f.attended & (f.status == "confirmed"), "count"), ("regs", lambda f: f.status == "confirmed", "count")),
        "cost_per_registration": (("daily", None, "marketing_spend_inr"), ("regs", None, "count")),
        "cost_per_attendee": (("daily", None, "marketing_spend_inr"), ("regs", lambda f: f.attended, "count")),
        "cost_per_verified_attendee": (("daily", None, "marketing_spend_inr"), ("attendees", None, "count")),
        "cost_per_expected_attendee": (("daily", None, "marketing_spend_inr"), ("regs", None, "count_x_rate")),
    }
    DIM_COL = {"campaign": "c", "status": "status", "platform": "platform", "event_type": "event_type", "first_touch_source": "first_touch_source", "result": "result"}
    FILTER_COL = {"campaignId": "c", "status": "status", "platform": "platform", "eventType": "event_type", "firstTouchSource": "first_touch_source", "result": "result"}

    def part(self, frames, part, dim, filters, frm, to):
        name, cond, agg = part
        f = frames[name]
        if cond is not None:
            f = f[cond(f)]
        if frm:
            f = f[f.d >= pd.Timestamp(frm)]
        if to:
            f = f[f.d <= pd.Timestamp(to)]
        for k, vals in (filters or {}).items():
            f = f[f[self.FILTER_COL[k]].isin(vals if isinstance(vals, list) else [vals])]

        def value(x):
            if agg == "count":
                return float(len(x))
            if agg == "count_x_rate":
                return None if self.rate is None else len(x) * self.rate
            return float(x[agg].sum())

        if dim == "none":
            return {"~all": value(f)}
        if dim == "day":
            keys = f.d.dt.strftime("%Y-%m-%d")
        elif dim == "week":
            keys = (f.d - pd.to_timedelta(f.d.dt.weekday, unit="D")).dt.strftime("%Y-%m-%d")
        elif dim == "month":
            keys = f.d.dt.strftime("%Y-%m")
        else:
            keys = f[self.DIM_COL[dim]]
        keys = keys.where(keys.notna(), "~none")
        return {k: value(x) for k, x in f.groupby(keys.values)}

    def query_measure(self, measure, dimension="none", filters=None, frm=None, to=None, frames=None):
        frames = frames or self.frames()
        num_p, den_p = self.MEASURES[measure]

        def run(dim):
            n = self.part(frames, num_p, dim, filters, frm, to)
            if den_p is None:
                return {k: {"value": v, "numerator": None, "denominator": None} for k, v in n.items()}
            d = self.part(frames, den_p, dim, filters, frm, to)
            out = {}
            for k in set(n) | set(d):
                a, b = n.get(k) or 0.0, d.get(k) or 0.0
                out[k] = {"value": div(a, b), "numerator": a, "denominator": b}
            return out

        rows = []
        if dimension != "none":
            got = run(dimension)
            if dimension == "campaign":
                keep = filters["campaignId"] if filters and "campaignId" in filters else CAMP_IDS
                for c in keep:
                    got.setdefault(c, {"value": None if den_p else 0, "numerator": 0 if den_p else None, "denominator": 0 if den_p else None})
            for k in sorted(got, key=lambda k: (k == "~none", k)):
                rows.append({"key": None if k == "~none" else k, **got[k]})
        total = run("none")["~all"]
        return {"dimension": dimension, "rows": rows, "total": total}

    # ---------------------------------------------------------------- compare, what-if
    def compare(self, ids, measure, better):
        frames = self.frames()
        q = self.query_measure(measure, "campaign", {"campaignId": ids}, frames=frames)
        by = {r["key"]: r for r in q["rows"]}
        rows = [{"campaignId": c, "campaignName": CAMP_NAME[c], "value": by[c]["value"], "numerator": by[c]["numerator"], "denominator": by[c]["denominator"]} for c in ids]
        known = sorted([r for r in rows if r["value"] is not None], key=lambda r: -r["value"] if better == "higher" else r["value"])
        rank, prev = {}, None
        for i, r in enumerate(known):
            rank[r["campaignId"]] = rank[prev["campaignId"]] if (prev is not None and prev["value"] == r["value"]) else i + 1
            prev = r
        for r in rows:
            r["rank"] = rank.get(r["campaignId"])
        ref = lambda r: {"campaignId": r["campaignId"], "campaignName": r["campaignName"]}
        return {
            "rows": rows, "best": ref(known[0]) if known else None, "worst": ref(known[-1]) if known else None,
            "difference": rows[0]["value"] - rows[1]["value"] if len(rows) == 2 and rows[0]["value"] is not None and rows[1]["value"] is not None else None,
        }

    def reallocation(self, frm, to, amount):
        def side(c, sign):
            row = self.campaign_row(c)
            cost = row["costPerExpectedAttendee"]
            return {"campaignId": c, "campaignName": CAMP_NAME[c], "spend": row["spend"], "regs": row["regs"], "costPerExpectedAttendee": cost,
                    "expectedAttendeesChange": sign * amount / cost if cost else None}
        t = side(to, 1)
        f = side(frm, -1) if frm else None
        net = None if t["expectedAttendeesChange"] is None or (f and f["expectedAttendeesChange"] is None) else t["expectedAttendeesChange"] + (f["expectedAttendeesChange"] if f else 0)
        return {"amountInr": amount, "from": f, "to": t, "netExpectedAttendees": net, "planShowRate": self.rate, "kind": "assumption"}


def plan_targets(budget):
    b = ASSUME["plan_budget_inr"] if budget is None else budget
    base_b, base_a = ASSUME["plan_base_budget_inr"], ASSUME["plan_base_attendees"]
    extra = max(b - base_b, 0)
    line = lambda cost: base_a + extra / cost
    rungs = [
        {"key": "base", "budgetInr": base_b, "attendees": base_a, "costPerAttendee": base_b / base_a, "kind": "target", "committed": True},
        {"key": "stretch", "budgetInr": base_b, "attendees": ASSUME["plan_stretch_attendees"], "costPerAttendee": base_b / ASSUME["plan_stretch_attendees"], "kind": "assumption", "committed": False},
    ]
    if extra > 0:
        rungs.append({"key": "second_tranche", "budgetInr": b, "attendees": line(ASSUME["plan_tranche_cost_per_attendee"]),
                      "costPerAttendee": b / line(ASSUME["plan_tranche_cost_per_attendee"]), "kind": "assumption", "committed": False})
    rng = [{"key": k, "costPerAddedAttendee": ASSUME[a], "attendees": line(ASSUME[a])} for k, a in
           (("low", "plan_tranche_cost_low"), ("central", "plan_tranche_cost_per_attendee"), ("mid", "plan_tranche_cost_mid"), ("high", "plan_tranche_cost_high"))]
    return {
        "budgetInr": b, "baseBudgetInr": base_b, "extraInr": extra, "belowBase": b < base_b, "rungs": rungs,
        "secondTrancheRange": rng if extra > 0 else [],
        "release": [{"checkpointWeek": 4, "amountInr": extra / 2}, {"checkpointWeek": 6, "amountInr": extra / 2}] if extra > 0 else [],
        "planShowRate": base_a / ASSUME["plan_base_registrations"], "baseRegistrations": ASSUME["plan_base_registrations"], "walkinsAssumed": ASSUME["plan_walkins"],
    }


QUERY_CASES = [
    {"measure": "spend", "dimension": "campaign"},
    {"measure": "spend", "dimension": "platform"},
    {"measure": "spend", "dimension": "month"},
    {"measure": "registrations", "dimension": "week"},
    {"measure": "registrations", "dimension": "status"},
    {"measure": "registrations", "dimension": "day", "filters": {"campaignId": ["C04"]}, "from": "2025-03-01", "to": "2025-03-10"},
    {"measure": "confirmed", "dimension": "month", "filters": {"campaignId": ["C02"]}},
    {"measure": "show_rate", "dimension": "campaign"},
    {"measure": "show_rate", "dimension": "week"},
    {"measure": "confirm_rate", "dimension": "campaign", "filters": {"campaignId": ["C01", "C05"]}},
    {"measure": "cost_per_registration", "dimension": "campaign", "from": "2025-02-01", "to": "2025-02-28"},
    {"measure": "cost_per_registration", "dimension": "week", "filters": {"campaignId": ["C02"]}},
    {"measure": "cost_per_attendee", "dimension": "campaign"},
    {"measure": "cost_per_expected_attendee", "dimension": "campaign"},
    {"measure": "ctr", "dimension": "week", "filters": {"campaignId": ["C02"]}},
    {"measure": "ctr", "dimension": "platform"},
    {"measure": "session_to_start", "dimension": "month"},
    {"measure": "verified_attendees", "dimension": "day"},
    {"measure": "verified_attendees", "dimension": "campaign"},
    {"measure": "attendee_days", "dimension": "campaign"},
    {"measure": "identified_people", "dimension": "first_touch_source"},
    {"measure": "identified_people", "dimension": "campaign"},
    {"measure": "interactions", "dimension": "event_type"},
    {"measure": "interactions", "dimension": "campaign", "filters": {"eventType": ["brochure_download"]}},
    {"measure": "gate_records", "dimension": "result"},
    {"measure": "gate_records", "dimension": "campaign", "filters": {"result": ["denied", "pending"]}},
    {"measure": "not_attended_registrations", "dimension": "status", "filters": {"campaignId": ["C01"]}},
    {"measure": "expected_attendees", "dimension": "campaign"},
    {"measure": "cancelled", "dimension": "none", "filters": {"status": ["cancelled", "confirmed"]}, "from": "2025-02-01"},
]
COMPARE_CASES = [
    {"ids": ["C04", "C02"], "measure": "cost_per_attendee", "better": "lower"},
    {"ids": ["C02", "C03", "C01"], "measure": "registrations", "better": "higher"},
    {"ids": ["C05", "C06", "C07", "C03"], "measure": "show_rate", "better": "higher"},
    {"ids": ["C03", "C02"], "measure": "cost_per_expected_attendee", "better": "lower"},
]
REALLOCATION_CASES = [
    {"from": "C02", "to": "C04", "amountInr": 50000},
    {"from": "C03", "to": "C05", "amountInr": 12500},
    {"from": None, "to": "C01", "amountInr": 60000},
]
WEEKLY_CASES = [
    {"campaignId": None, "from": None, "to": None},
    {"campaignId": "C02", "from": None, "to": None},
    {"campaignId": None, "from": "2025-02-10", "to": "2025-02-20"},
]
PLAN_BUDGETS = [None, 300000, 600000, 450000, 200000]


def clean(o):
    """JSON-safe: numpy scalars to Python, NaN to null."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if o is None or isinstance(o, (str, bool)):
        return o
    if hasattr(o, "item"):
        o = o.item()
    if isinstance(o, float):
        return None if math.isnan(o) else o
    return o


def main():
    out = {"generatedFrom": os.path.basename(WORKBOOK), "asOfDates": AS_OF_DATES, "assumptions": ASSUME, "snapshots": {},
           "planTargets": [{"args": {"budgetInr": b}, "expected": plan_targets(b)} for b in PLAN_BUDGETS]}
    for d in AS_OF_DATES:
        s = Snap(d)
        frames = s.frames()
        snap = {
            "funnel": s.funnel(), "targetsAndPace": s.targets_and_pace(), "campaignMetrics": s.campaign_metrics(),
            "campaignMetricsOne": {c: {"campaigns": [s.campaign_row(c)]} for c in ("C02", "C04")},
            "weeklyChannel": [{"args": w, "expected": s.weekly(w["campaignId"], w["from"], w["to"])} for w in WEEKLY_CASES],
            "stopRule": s.stop_rule(), "releaseTest": s.release_test(), "leakLedger": s.leak_ledger(), "exclusions": s.exclusions(),
            "queryMeasure": [{"args": q, "expected": s.query_measure(q["measure"], q.get("dimension", "none"), q.get("filters"), q.get("from"), q.get("to"), frames)} for q in QUERY_CASES]
            + [{"args": {"measure": m}, "expected": s.query_measure(m, frames=frames)} for m in Snap.MEASURES],
            "compareCampaigns": [{"args": {"ids": c["ids"], "measure": c["measure"]}, "expected": s.compare(c["ids"], c["measure"], c["better"])} for c in COMPARE_CASES],
            "simulateReallocation": [{"args": r, "expected": s.reallocation(r["from"], r["to"], r["amountInr"])} for r in REALLOCATION_CASES],
        }
        out["snapshots"][d] = snap
        f = snap["funnel"]
        print(d, {k: f[k] for k in ("identifiedPeople", "registrations", "confirmed", "verifiedAttendees", "spend")})
    with open(OUT, "w") as fh:
        json.dump(clean(out), fh, separators=(",", ":"), allow_nan=False)
        fh.write("\n")
    print("wrote", OUT)


if __name__ == "__main__":
    main()
