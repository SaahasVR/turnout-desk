#!/usr/bin/env python3
"""model_of_record.py - the one script behind every figure on the three slides.

Usage:  python3 -I model_of_record.py <Attendee_Dataset.xlsx> [output_dir]

Reads the raw workbook (never writes to it), prints every figure, runs every
reconciliation as an assertion, and writes deck_numbers.json and
model_checks.txt next to this script (or into output_dir).
Exit status is non-zero, and nothing is written, if any check fails.

Each figure has: key, value, unit, label, derivation, display.
Labels: DATA (counted in the workbook), BENCHMARK (outside source, URL in the
derivation), ASSUMPTION (a choice made for the plan), DERIVED (arithmetic on
the other three; the derivation names its inputs).
"""
import sys, os, json, math
from statistics import NormalDist
import pandas as pd

if len(sys.argv) < 2:
    sys.exit("usage: python3 -I model_of_record.py <Attendee_Dataset.xlsx> [output_dir]")
SRC = sys.argv[1]
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.dirname(os.path.abspath(__file__))

# ----------------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------------
NUM, CHECKS = {}, []


def rh(x, nd=0):
    """round half up (Python's round() is half-to-even)."""
    m = 10 ** nd
    v = math.floor(abs(x) * m + 0.5 + 1e-9) / m
    v = -v if x < 0 else v
    return int(v) if nd <= 0 else v


def ind(n):
    """Indian digit grouping: 300000 -> 3,00,000."""
    n = int(rh(n)); s = str(abs(n))
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:]); head = head[:-2]
        if head: parts.insert(0, head)
        s = ",".join(parts + [tail])
    return ("-" if n < 0 else "") + s


def rs(x): return "Rs " + ind(x)
def pct(x, nd=1): return f"{rh(100 * x, nd):.{nd}f}%"
def sgn(x): return ("+" if x >= 0 else "-") + ind(abs(rh(x)))
def dmy(d): return f"{d.day} {d.strftime('%B')}"
def dmys(d): return f"{d.day} {d.strftime('%b')}"


def N(key, value, unit, label, derivation, display=None):
    assert key not in NUM, "duplicate key " + key
    assert label in ("DATA", "BENCHMARK", "ASSUMPTION", "DERIVED", "ESTIMATE", "CHOICE"), label
    for pre, lab in (("ESTIMATE. ", "ESTIMATE"), ("CHOICE. ", "CHOICE"), ("BENCHMARK-based. ", "BENCHMARK")):
        if label == "ASSUMPTION" and derivation.startswith(pre):
            label, derivation = lab, derivation[len(pre):]
    if hasattr(value, "item"): value = value.item()
    if display is None:
        display = ind(value) if isinstance(value, (int, float)) else str(value)
    NUM[key] = dict(key=key, value=value, unit=unit, label=label, derivation=derivation, display=display)
    return value


def check(name, ok, detail=""):
    CHECKS.append((name, bool(ok), detail))


def largest_remainder(values, target_total):
    """Round each value to an integer so the integers add to target_total."""
    floors = [math.floor(v) for v in values]
    need = int(target_total - sum(floors))
    order = sorted(range(len(values)), key=lambda i: values[i] - floors[i], reverse=True)
    out = floors[:]
    for i in order[:need]: out[i] += 1
    return out


# ----------------------------------------------------------------------------
# load: de-duplicate on stable ids, keep external people only
# ----------------------------------------------------------------------------
A = pd.read_excel(SRC, sheet_name=None)
dm = A["Daily Marketing"].drop_duplicates("activity_id").copy()
dm["d"] = pd.to_datetime(dm.activity_date).dt.normalize()
people = A["People"].drop_duplicates("person_id")
extp = people[people.person_type == "external"]
ext = set(extp.person_id)
ie = A["Interest and Engagement"].drop_duplicates("interaction_id")
reg = A["Registrations"].drop_duplicates("registration_id")
reg = reg[reg.person_id.isin(ext)].copy()
reg["ts"] = pd.to_datetime(reg.registered_at)          # workbook timestamps are Asia/Kolkata wall time
reg["d"] = reg.ts.dt.normalize()
hist = A["Registration History"].drop_duplicates("history_id").sort_values(["registration_id", "effective_at", "history_id"])
reg["final"] = reg.registration_id.map(hist.groupby("registration_id").status.last())
chk = A["Check-ins"].drop_duplicates("event_id")
chk = chk[chk.person_id.isin(ext)].copy()
okc = chk[(chk.result == "admitted") & (chk.verification == "verified")].copy()
att = set(okc.person_id)
reg["att"] = reg.person_id.isin(att)
reg["gate"] = reg.person_id.isin(set(chk.person_id))
targets = A["Targets"].sort_values("effective_at").reset_index(drop=True)
event = A["Event"].iloc[0]
EVENT_D1 = pd.Timestamp(event.event_starts_at).normalize()
EVENT_YEAR = int(EVENT_D1.year)

SLUG = {"Campus Ambassadors": "ca", "College Partnerships": "cp", "Community Groups": "cg", "Student Referrals": "sr",
        "Organic Search": "os", "Paid Social": "ps", "Creator Partners": "cr"}
COLD = ["Paid Social", "Creator Partners"]                 # the two channels the governing thought is about
REL = [c for c in SLUG if c not in COLD]                   # "relationship channels": the other five
CH = REL + COLD
check("workbook has exactly the seven known channels", set(dm.campaign_name) == set(SLUG) == set(reg.campaign_name))

g = pd.DataFrame({
    "spend": dm.groupby("campaign_name").marketing_spend_inr.sum(),
    "reach": dm.groupby("campaign_name").reported_reach.sum(),
    "impr": dm.groupby("campaign_name").impressions.sum(),
    "clicks": dm.groupby("campaign_name").clicks.sum(),
    "sess": dm.groupby("campaign_name").landing_page_sessions.sum(),
    "starts": dm.groupby("campaign_name").registration_starts.sum(),
    "people": extp.groupby("first_campaign_name").size(),
    "regs": reg.groupby("campaign_name").size(),
    "conf": reg[reg.final == "confirmed"].groupby("campaign_name").size(),
    "gate": reg[reg.gate].groupby("campaign_name").size(),
    "att": reg.groupby("campaign_name").att.sum(),
}).loc[CH]
g["show"] = g.att / g.regs
g["show_conf"] = g.att / g.conf
g["conf_reg"] = g.conf / g.regs
g["cpa"] = g.spend / g.att
T = g[["spend", "reach", "impr", "clicks", "sess", "starts", "people", "regs", "conf", "gate", "att"]].sum()
walk = len(att - set(reg.person_id))
ATT25 = len(att)

# ----------------------------------------------------------------------------
# 1. 2025 baseline funnel
# ----------------------------------------------------------------------------
N("y.event_year", EVENT_YEAR, "year", "DATA", "Event sheet, event_starts_at", str(EVENT_YEAR))
N("y.next_year", EVENT_YEAR + 1, "year", "ASSUMPTION", "the next edition is planned one year after the edition in the data", str(EVENT_YEAR + 1))
N("f25.reach", int(T.reach), "reach events", "DATA", "sum of reported_reach over de-duplicated Daily Marketing rows; summed over days, not unique people")
N("f25.reach_lakh", T.reach / 1e5, "lakh reach events", "DERIVED", "f25.reach / 1,00,000", f"{rh(T.reach / 1e5, 2):.2f} lakh")
N("f25.impressions", int(T.impr), "impressions", "DATA", "sum of impressions, Daily Marketing")
N("f25.clicks", int(T.clicks), "clicks", "DATA", "sum of clicks, Daily Marketing")
N("f25.sessions", int(T.sess), "sessions", "DATA", "sum of landing_page_sessions, Daily Marketing")
N("f25.starts", int(T.starts), "registration starts", "DATA", "sum of registration_starts, Daily Marketing (anonymous counts)")
N("f25.identified", int(T.people), "people", "DATA", "external people whose first touch is a campaign")
N("f25.identified_all", len(extp), "people", "DATA", "all external people incl. walk-ins")
N("f25.regs", int(T.regs), "registrations", "DATA", "external registrations, de-duplicated on registration_id")
N("f25.confirmed", int(T.conf), "registrations", "DATA", "registrations whose latest history status is confirmed")
N("f25.gate_arrivals", int(T.gate), "people", "DATA", "registrants with any check-in record")
N("f25.att_reg", int(T.att), "people", "DATA", "registrants with an admitted + verified check-in")
N("f25.walkins", walk, "people", "DATA", "admitted + verified external people with no registration")
N("f25.att", ATT25, "people", "DATA", "unique external people with an admitted + verified check-in")
N("f25.show_per_reg", T.att / T.regs, "ratio", "DERIVED", "f25.att_reg / f25.regs", pct(T.att / T.regs))
N("f25.sess_per_reach", T.sess / T.reach, "ratio", "DERIVED", "f25.sessions / f25.reach", pct(T.sess / T.reach))
N("f25.reg_per_start", T.regs / T.starts, "ratio", "DERIVED", "f25.regs / f25.starts", pct(T.regs / T.starts))
N("f25.reg_per_sess", T.regs / T.sess, "ratio", "DERIVED", "f25.regs / f25.sessions", pct(T.regs / T.sess))
N("f25.spend", int(T.spend), "Rs", "DATA", "sum of marketing_spend_inr, net of credits", rs(T.spend))
check("2025 attendees = registered attendees + walk-ins", ATT25 == T.att + walk, f"{ATT25} = {int(T.att)} + {walk}")
check("2025 reference totals (2,800 / 2,500 / 1,925 / 125 / 2,050 / Rs 2,74,000)",
      (int(T.regs), int(T.conf), int(T.att), walk, ATT25, int(T.spend)) == (2800, 2500, 1925, 125, 2050, 274000))
check("2025 funnel top (reach 6,66,297; sessions 24,645; starts 5,548)", (int(T.reach), int(T.sess), int(T.starts)) == (666297, 24645, 5548))

# targets
t0, t1 = targets.iloc[0], targets.iloc[-1]
RAISE_D = pd.Timestamp(t1.effective_at).normalize()
N("tg.budget_before", int(t0.marketing_budget_inr), "Rs", "DATA", "Targets row 1, marketing_budget_inr", rs(t0.marketing_budget_inr))
N("tg.budget_after", int(t1.marketing_budget_inr), "Rs", "DATA", "Targets row 2, marketing_budget_inr", rs(t1.marketing_budget_inr))
N("tg.raise", int(t1.marketing_budget_inr - t0.marketing_budget_inr), "Rs", "DERIVED", "tg.budget_after - tg.budget_before", rs(t1.marketing_budget_inr - t0.marketing_budget_inr))
N("tg.raise_date", str(RAISE_D.date()), "date", "DATA", "Targets row 2, effective_at", dmy(RAISE_D))
N("tg.raise_date_short", str(RAISE_D.date()), "date", "DATA", "Targets row 2, effective_at", dmys(RAISE_D))
N("tg.visitor_goal", int(t1.unique_external_visitors_goal), "people", "DATA", "Targets row 2, unique_external_visitors_goal")
N("tg.reg_goal_before", int(t0.registration_goal), "registrations", "DATA", "Targets row 1, registration_goal")
N("tg.reg_goal_after", int(t1.registration_goal), "registrations", "DATA", "Targets row 2, registration_goal")
SR0 = t0.unique_external_visitors_goal / t0.registration_goal
SR1 = t1.unique_external_visitors_goal / t1.registration_goal
N("tg.show_before", SR0, "ratio", "DERIVED", "visitor goal / registration goal, Targets row 1 (1,800 / 2,800)", pct(SR0))
N("tg.show_after", SR1, "ratio", "DERIVED", "visitor goal / registration goal, Targets row 2 (2,200 / 3,200)", pct(SR1, 2))
N("tg.goal_gap", int(t1.unique_external_visitors_goal) - ATT25, "people", "DERIVED", "tg.visitor_goal - f25.att")

# ----------------------------------------------------------------------------
# 2. per-channel table and audience table
# ----------------------------------------------------------------------------
PRIORITY = {"College Partnerships": (1, "1 grow"), "Student Referrals": (1, "1 grow"), "Community Groups": (1, "1 grow"),
            "Campus Ambassadors": (1, "1 grow"), "Organic Search": (2, "2 small pool"), "Paid Social": (3, "3 capped"),
            "Creator Partners": (4, "4 test only")}
AUDIENCE = dict(zip(A["Campaigns"].campaign_name, A["Campaigns"].target_audience))
for c in CH:
    s, r = SLUG[c], g.loc[c]
    N(f"ch.{s}.name", c, "text", "DATA", "Campaigns sheet, campaign_name", c)
    N(f"ch.{s}.audience", AUDIENCE[c], "text", "DATA", "Campaigns sheet, target_audience", AUDIENCE[c])
    N(f"ch.{s}.spend", int(r.spend), "Rs", "DATA", f"net spend, {c}", rs(r.spend))
    N(f"ch.{s}.reach", int(r.reach), "reach events", "DATA", f"sum of reported_reach, {c}; summed over days, not unique people")
    N(f"ch.{s}.reach_k", rh(r.reach / 1000) * 1000, "reach events", "DERIVED", f"ch.{s}.reach rounded to the nearest thousand")
    N(f"ch.{s}.sessions", int(r.sess), "sessions", "DATA", f"sum of landing_page_sessions, {c}")
    N(f"ch.{s}.identified", int(r.people), "people", "DATA", f"external people whose first campaign is {c}")
    N(f"ch.{s}.regs", int(r.regs), "registrations", "DATA", f"external registrations attributed to {c}")
    N(f"ch.{s}.confirmed", int(r.conf), "registrations", "DATA", f"latest status confirmed, {c}")
    N(f"ch.{s}.att", int(r.att), "people", "DATA", f"registrants of {c} with an admitted + verified check-in")
    N(f"ch.{s}.show", r.show, "ratio", "DERIVED", f"ch.{s}.att / ch.{s}.regs", pct(r.show))
    N(f"ch.{s}.cpa", r.cpa, "Rs per attendee", "DERIVED", f"ch.{s}.spend / ch.{s}.att", rs(r.cpa))
    N(f"ch.{s}.priority", PRIORITY[c][0], "rank", "ASSUMPTION", "priority set by cost per verified attendee and room to grow (judgement)", PRIORITY[c][1])
check("identified people per channel add to 3,500", int(T.people) == 3500 and len(extp) == 3500 + walk)
check("audience sizes match the blueprint (reach to nearest thousand / people identified)",
      [(NUM[f"ch.{SLUG[c]}.reach_k"]["value"], NUM[f"ch.{SLUG[c]}.identified"]["value"]) for c in CH] ==
      [(89000, 600), (98000, 500), (43000, 250), (49000, 410), (45000, 290), (201000, 960), (141000, 490)])

rel_spend, rel_att, rel_regs = g.loc[REL].spend.sum(), g.loc[REL].att.sum(), g.loc[REL].regs.sum()
cold_spend, cold_att, cold_regs = g.loc[COLD].spend.sum(), g.loc[COLD].att.sum(), g.loc[COLD].regs.sum()
REL_CPA = rel_spend / rel_att
N("rel.spend", int(rel_spend), "Rs", "DATA", "net spend, the five relationship channels (all except Paid Social and Creator Partners)", rs(rel_spend))
N("rel.att", int(rel_att), "people", "DATA", "verified attendees registered through the five relationship channels")
N("rel.cpa", REL_CPA, "Rs per attendee", "DERIVED", "rel.spend / rel.att", "Rs " + f"{rh(REL_CPA, 1):.1f}")
N("rel.show", rel_att / rel_regs, "ratio", "DERIVED", "rel.att / registrations of the five relationship channels", pct(rel_att / rel_regs))
N("rel.show_min", g.loc[REL].show.min(), "ratio", "DERIVED", "lowest show rate among the five relationship channels (Campus Ambassadors)", pct(g.loc[REL].show.min()))
N("cold.spend", int(cold_spend), "Rs", "DATA", "net spend, Paid Social + Creator Partners", rs(cold_spend))
N("cold.spend_share", cold_spend / T.spend, "ratio", "DERIVED", "cold.spend / f25.spend", pct(cold_spend / T.spend))
N("cold.att", int(cold_att), "people", "DATA", "verified attendees registered through Paid Social + Creator Partners")
N("cold.att_share", cold_att / ATT25, "ratio", "DERIVED", "cold.att / f25.att", pct(cold_att / ATT25))
N("cold.cpa", cold_spend / cold_att, "Rs per attendee", "DERIVED", "cold.spend / cold.att", rs(cold_spend / cold_att))
N("cold.show", cold_att / cold_regs, "ratio", "DERIVED", "cold.att / registrations of the two channels", pct(cold_att / cold_regs))
check("governing thought: 'only one in two registrants turned up' in both cold channels", all(abs(g.loc[c, "show"] - 0.5) < 1e-9 for c in COLD),
      "Paid Social %.3f, Creator Partners %.3f" % tuple(g.loc[COLD].show))
check("governing thought: 'at least three in four everywhere else'", g.loc[REL].show.min() >= 0.75, f"lowest of the other five = {g.loc[REL].show.min():.3f}")
check("relationship channels: Rs 1,22,000 / 1,410 = Rs 86.5", (int(rel_spend), int(rel_att), rh(REL_CPA, 1)) == (122000, 1410, 86.5))

# ----------------------------------------------------------------------------
# 3. cost per attendee, both definitions
# ----------------------------------------------------------------------------
CPA_ALL, CPA_CAMP = T.spend / ATT25, T.spend / T.att
N("cost.per_verified", CPA_ALL, "Rs per attendee", "DERIVED", "f25.spend / f25.att (all verified attendees incl. walk-ins): 2,74,000 / 2,050", rs(CPA_ALL))
N("cost.per_campaign", CPA_CAMP, "Rs per attendee", "DERIVED", "f25.spend / f25.att_reg (campaign-attributed attendees only): 2,74,000 / 1,925", rs(CPA_CAMP))
check("cost per attendee: Rs 134 (verified) and Rs 142 (campaign-attributed)", (rh(CPA_ALL), rh(CPA_CAMP)) == (134, 142))

# ----------------------------------------------------------------------------
# 4. plan allocation (Proposal A) and assumptions
# ----------------------------------------------------------------------------
BUDGET = int(t1.marketing_budget_inr)      # the 2025 revised budget, Rs 3,00,000
PLAN = {"Paid Social": 52800, "Creator Partners": 15000, "College Partnerships": 56000, "Student Referrals": 34000,
        "Campus Ambassadors": 60000, "Community Groups": 26000, "Organic Search": 19000}
TEST_LINE, SHOWUP_OPS, RESERVE = 12000, 15000, 10200
BASE = dict(mult=1.5, overlap=0.10, gate=0.70, stuck=0.60, pp_cold=0.04, pp_rel=0.00, warm=0.10, bounty_claimed=0.0)
STRETCH = dict(mult=1.0, overlap=0.05, gate=0.90, stuck=0.90, pp_cold=0.08, pp_rel=0.02, warm=0.20, bounty_claimed=1.0)
BOUNTY_PRICE = 130
PS_CUT = pd.Timestamp(f"{EVENT_YEAR}-03-03")

N("plan.budget", BUDGET, "Rs", "ASSUMPTION", "committed budget for the next edition = the 2025 revised budget (Targets row 2)", rs(BUDGET))
N("plan.budget_lakh", BUDGET / 1e5, "Rs lakh", "DERIVED", "plan.budget / 1,00,000", f"Rs {BUDGET / 1e5:g} lakh")
N("plan.budget_double", 2 * BUDGET, "Rs", "DERIVED", "2 x plan.budget", rs(2 * BUDGET))
for c in CH:
    N(f"plan.{SLUG[c]}.spend", PLAN[c], "Rs", "ASSUMPTION", f"plan allocation for {c} (Proposal A section 3.4)", rs(PLAN[c]))
    N(f"plan.{SLUG[c]}.change", PLAN[c] - int(g.loc[c, "spend"]), "Rs", "DERIVED", f"plan.{SLUG[c]}.spend - ch.{SLUG[c]}.spend", rs(PLAN[c] - int(g.loc[c, "spend"])))
N("plan.test_line", TEST_LINE, "Rs", "ASSUMPTION", "CHOICE. Crew test, paid per verified arrival; counted as zero attendees in the base", rs(TEST_LINE))
N("plan.showup_ops", SHOWUP_OPS, "Rs", "ASSUMPTION", "show-up operations: gate desk, rosters, follow-up, messaging", rs(SHOWUP_OPS))
N("plan.reserve", RESERVE, "Rs", "ASSUMPTION", "CHOICE. Money held back for scale steps; about one step (thr.step)", rs(RESERVE))
chan_total = sum(PLAN.values()); other_total = TEST_LINE + SHOWUP_OPS + RESERVE
N("plan.channel_lines", chan_total, "Rs", "DERIVED", "sum of the seven channel lines", rs(chan_total))
N("plan.other_lines", other_total, "Rs", "DERIVED", "plan.test_line + plan.showup_ops + plan.reserve", rs(other_total))
freed = sum(int(g.loc[c, "spend"]) - PLAN[c] for c in COLD)
N("plan.freed", freed, "Rs", "DERIVED", "2025 spend less plan spend in Paid Social and Creator Partners (40,200 + 44,000)", rs(freed))
check("allocation adds to Rs 3,00,000 (channel lines Rs 2,62,800 + other lines Rs 37,200)", chan_total + other_total == BUDGET and chan_total == 262800 and other_total == 37200)
check("money moved out of the two cold channels = Rs 84,200", freed == 84200)

for k, v, d, disp in [
    ("as.mult_base", BASE["mult"], "ESTIMATE. The dearest relationship channel in 2025 cost Rs 108 per attendee, 1.25 x the Rs 86.5 average. Added spend reaches students those channels did not, so it is set higher again: 1.5 x the average, about Rs 130", "1.5x"),
    ("as.mult_stretch", STRETCH["mult"], "ESTIMATE. Stretch: added spend holds the 2025 average cost (Rs 86.5), which four of the five relationship channels met or beat in 2025", "1.0x"),
    ("as.overlap_base", BASE["overlap"], "ESTIMATE. Overlap cannot be measured: the workbook credits each person to exactly one campaign (0 of 2,800 registrants touched by two). 10% is a guard for contingents and referrals reaching the same students", "10%"),
    ("as.overlap_stretch", STRETCH["overlap"], "ESTIMATE. Stretch overlap, half the base guard", "5%"),
    ("as.gate_base", BASE["gate"], "ESTIMATE. Of the 60 people lost at the gate, 30 were left unverified (a desk can resolve these) and 30 were denied; recovering all 30 unverified and a third of the denied gives 40 of 60, about 70%", "70%"),
    ("as.gate_stretch", STRETCH["gate"], "ESTIMATE. Stretch: all 30 unverified and 80% of the 30 denied, 54 of 60, about 90%", "90%"),
    ("as.stuck_base", BASE["stuck"], "ESTIMATE. Of the 117, 88 were waitlisted by the organiser (from the 81st registration onwards and all season, so not a venue limit) and 29 never moved past interested. Confirming four in five of the waitlisted and none of the interested recovers about 60%; some waitlisted people will have made other plans", "60%"),
    ("as.stuck_stretch", STRETCH["stuck"], "ESTIMATE. Stretch: all 88 waitlisted and half of the 29 interested, about 90%", "90%"),
    ("as.pp_cold_base", BASE["pp_cold"], "show-up lift from the 3-days-before prompt on Paid Social and Creator registrants (benchmark-anchored: Milkman et al. 2011, +4.0 points)", "4 points"),
    ("as.pp_cold_stretch", STRETCH["pp_cold"], "BENCHMARK-based. Stretch: 8 points on Paid Social and Creator registrants, about three quarters of the 10.8-point gain from text reminders in the Cochrane review", "8 points"),
    ("as.pp_rel_stretch", STRETCH["pp_rel"], "BENCHMARK-based. Stretch: 2 points on registrants who already show up at 75-86%, where there is little room left", "2 points"),
    ("as.warm_base", BASE["warm"], "ESTIMATE. 2025 turned 50.5% of form starts into registrations; these 293 people started and stopped, so a fifth of that rate, 10%", "10%"),
    ("as.warm_stretch", STRETCH["warm"], "ESTIMATE. Stretch: two fifths of the 2025 form-start conversion, 20%", "20%"),
]:
    N(k, v, "ratio", "ASSUMPTION", d, disp)
N("as.bounty_price", BOUNTY_PRICE, "Rs per verified arrival", "ASSUMPTION", "ESTIMATE. Equal to the scale line (Rs 130), the most the plan pays for an added attendee anywhere else", rs(BOUNTY_PRICE))
N("as.ps_cut_date", str(PS_CUT.date()), "date", "ASSUMPTION", "Paid Social is capped at what it had spent before this date in 2025", dmy(PS_CUT))

# ----------------------------------------------------------------------------
# 5. building blocks from the data
# ----------------------------------------------------------------------------
psr, psd = reg[reg.campaign_name == "Paid Social"], dm[dm.campaign_name == "Paid Social"]
ps_early = dict(spend=int(psd[psd.d < PS_CUT].marketing_spend_inr.sum()), regs=int((psr.d < PS_CUT).sum()),
                conf=int(((psr.d < PS_CUT) & (psr.final == "confirmed")).sum()), att=int(psr[psr.d < PS_CUT].att.sum()))
ps_late = dict(spend=int(psd[psd.d >= PS_CUT].marketing_spend_inr.sum()), regs=int((psr.d >= PS_CUT).sum()), att=int(psr[psr.d >= PS_CUT].att.sum()))
N("ps.early_spend", ps_early["spend"], "Rs", "DATA", "Paid Social net spend dated before as.ps_cut_date", rs(ps_early["spend"]))
N("ps.early_att", ps_early["att"], "people", "DATA", "attendees from Paid Social registrations dated before as.ps_cut_date")
N("ps.early_cpa", ps_early["spend"] / ps_early["att"], "Rs per attendee", "DERIVED", "ps.early_spend / ps.early_att", rs(ps_early["spend"] / ps_early["att"]))
N("ps.late_spend", ps_late["spend"], "Rs", "DATA", "Paid Social net spend dated from as.ps_cut_date", rs(ps_late["spend"]))
N("ps.late_att", ps_late["att"], "people", "DATA", "attendees from Paid Social registrations dated from as.ps_cut_date")
N("ps.late_cpa", ps_late["spend"] / ps_late["att"], "Rs per attendee", "DERIVED", "ps.late_spend / ps.late_att", rs(ps_late["spend"] / ps_late["att"]))
check("Paid Social plan line = its spend before 3 March (Rs 52,800)", ps_early["spend"] == PLAN["Paid Social"])
check("Paid Social: Rs 222 per attendee before 3 March, Rs 394 after", (rh(ps_early["spend"] / ps_early["att"]), rh(ps_late["spend"] / ps_late["att"])) == (222, 394))

# gate losses
bad = chk[~((chk.result == "admitted") & (chk.verification == "verified"))]
lost = set(bad.person_id) - att
lost_denied = set(bad[bad.result == "denied"].person_id) - att
lost_pending = set(bad[bad.result == "pending"].person_id) - att
N("gate.lost", len(lost), "people", "DATA", "people with a check-in record but no admitted + verified check-in")
N("gate.lost_denied", len(lost_denied), "people", "DATA", "of gate.lost: denied and never admitted")
N("gate.lost_pending", len(lost_pending), "people", "DATA", "of gate.lost: left pending and unverified")
N("gate.unresolved_rate", len(lost) / T.gate, "ratio", "DERIVED", "gate.lost / f25.gate_arrivals (60 / 1,985)", pct(len(lost) / T.gate))
lost_camps = set(reg[reg.person_id.isin(lost)].campaign_name)
N("gate.lost_channel", ", ".join(sorted(lost_camps)), "text", "DATA", "channels of the registrants lost at the gate")
check("gate: 60 lost = 30 denied + 30 pending, all confirmed Campus Ambassador registrants",
      (len(lost), len(lost_denied), len(lost_pending)) == (60, 30, 30) and lost_camps == {"Campus Ambassadors"}
      and set(reg[reg.person_id.isin(lost)].final) == {"confirmed"} and lost <= set(reg.person_id))

# stuck registrations (never confirmed)
n_wait, n_int = int((reg.final == "waitlisted").sum()), int((reg.final == "interested").sum())
exp_stuck = sum(g.loc[k, "show_conf"] * v for k, v in reg[reg.final.isin(["waitlisted", "interested"])].campaign_name.value_counts().items())
N("stuck.waitlisted", n_wait, "registrations", "DATA", "latest status waitlisted")
N("stuck.interested", n_int, "registrations", "DATA", "latest status interested")
N("stuck.total", n_wait + n_int, "registrations", "DERIVED", "stuck.waitlisted + stuck.interested")
N("stuck.attended", int(reg[reg.final.isin(["waitlisted", "interested"])].att.sum()), "people", "DATA", "of the stuck registrations, how many attended")
N("stuck.expected", exp_stuck, "people", "DERIVED", "stuck registrations x their channel's show rate per confirmed registration", f"{rh(exp_stuck, 1):.1f}")

# warm non-registrants
opt = set(ie[ie.event_type == "opted_out"].person_id)
st = set(ie[ie.event_type == "registration_start"].person_id)
bro = set(ie[ie.event_type == "brochure_download"].person_id)
nonreg = extp[(extp.first_touch_source == "campaign") & ~extp.person_id.isin(reg.person_id)]
warm = nonreg[~nonreg.person_id.isin(opt) & (nonreg.person_id.isin(st) | nonreg.person_id.isin(bro))]
warm_show = sum(g.loc[k, "show"] * v for k, v in warm.first_campaign_name.value_counts().items()) / len(warm)
N("warm.nonreg", len(nonreg), "people", "DATA", "identified campaign people who never registered")
N("warm.pool", len(warm), "people", "DATA", "non-registrants who started the form or took the brochure and did not opt out")
N("warm.show", warm_show, "ratio", "DERIVED", "channel-weighted 2025 show rate per registration for the warm pool", pct(warm_show))
_iex = ie[ie.person_id.isin(ext)]
_sent = int((_iex.event_type == "nurture_email_sent").sum()); _open = int((_iex.event_type == "nurture_email_opened").sum())
_click = int((_iex.event_type == "nurture_email_clicked").sum()); _optn = int((_iex.event_type == "opted_out").sum())
N("eng.email_open", _open / _sent, "ratio", "DATA", "2025 nurture emails opened / sent (%d / %d)" % (_open, _sent), pct(_open / _sent))
N("eng.email_click", _click / _sent, "ratio", "DATA", "2025 nurture emails clicked / sent (%d / %d)" % (_click, _sent), pct(_click / _sent))
N("eng.optout_rate", _optn / _sent, "ratio", "DATA", "2025 opt-outs / nurture emails sent (%d / %d)" % (_optn, _sent), pct(_optn / _sent))
N("f25.confirm_share", 2500 / 2800, "ratio", "DATA", "2025 confirmed registrations / registrations (2,500 / 2,800)", pct(2500 / 2800))

# referral weekly rate (new referral registrations in a week / registrants of other channels before that week)
reg["wk"] = reg.ts.dt.to_period("W-SUN").dt.start_time
ref, nref = reg[reg.campaign_name == "Student Referrals"], reg[reg.campaign_name != "Student Referrals"]
ks = [n / max(int((nref.ts < wk).sum()), 1) for wk, n in ref.groupby("wk").size().items()]
N("ref.k_min", min(ks), "ratio", "DATA", "lowest weekly value of referral registrations / prior registrants of other channels", f"{rh(min(ks), 3):.3f}")
N("ref.k_max", max(ks), "ratio", "DATA", "highest weekly value of referral registrations / prior registrants of other channels", f"{rh(max(ks), 3):.3f}")
N("ref.k_season", len(ref) / len(nref), "ratio", "DATA", "referral registrations / registrations of other channels, whole season (350 / 2,450)", f"{rh(len(ref) / len(nref), 3):.3f}")

# engagement before registration: pooled gap against the gap inside channels (why per-person engagement scoring is rejected)
reg["bro"] = reg.person_id.isin(bro)
pooled_gap = reg[reg.bro].att.mean() - reg[~reg.bro].att.mean()
gaps = [(grp.bro.sum(), grp[grp.bro].att.mean() - grp[~grp.bro].att.mean()) for _, grp in reg.groupby("campaign_name")]
within_gap = sum(n * gp for n, gp in gaps) / sum(n for n, _ in gaps)
N("eng.bro_yes", reg[reg.bro].att.mean(), "ratio", "DATA", "show rate of registrants who downloaded the brochure (all channels pooled)", pct(reg[reg.bro].att.mean()))
N("eng.bro_no", reg[~reg.bro].att.mean(), "ratio", "DATA", "show rate of registrants who did not", pct(reg[~reg.bro].att.mean()))
N("eng.bro_pooled_gap", pooled_gap, "ratio", "DERIVED", "eng.bro_yes - eng.bro_no, in points", f"{rh(100 * pooled_gap)} points")
N("eng.bro_within_gap", within_gap, "ratio", "DERIVED", "the same gap computed inside each channel, averaged with weights = downloaders per channel, in points", f"{rh(100 * within_gap, 1):.1f} points")
sent = set(ie[ie.event_type == "nurture_email_sent"].person_id)
post_reg = ie.merge(reg[["person_id", "ts"]], on="person_id")
post_reg = post_reg[(pd.to_datetime(post_reg.occurred_at) > post_reg.ts) & (post_reg.event_type != "opted_out")]
N("eng.nurture_yes", reg[reg.person_id.isin(sent)].att.mean(), "ratio", "DATA", "show rate of registrants who had been sent the nurture email (always before registration)", pct(reg[reg.person_id.isin(sent)].att.mean()))
N("eng.nurture_no", reg[~reg.person_id.isin(sent)].att.mean(), "ratio", "DATA", "show rate of registrants who had not", pct(reg[~reg.person_id.isin(sent)].att.mean()))
N("eng.post_reg_events", len(post_reg), "events", "DATA", "engagement events (other than opt-outs) recorded after the person's registration: the data holds no reminder after registration")
check("engagement: pooled brochure gap +13 points is +1.2 inside channels", (rh(100 * pooled_gap), rh(100 * within_gap, 1)) == (13, 1.2), f"pooled {100 * pooled_gap:.1f}, within {100 * within_gap:.2f}")
check("engagement: the data holds no engagement event after registration (so it says nothing about reminders after registration)", len(post_reg) == 0)

# ----------------------------------------------------------------------------
# 6. the plan function: one bridge, two parameter sets
# ----------------------------------------------------------------------------
def plan(a):
    o = {}
    o["cut_ps"] = -float(ps_late["att"])
    o["cut_cr"] = -(g.loc["Creator Partners", "spend"] - PLAN["Creator Partners"]) / g.loc["Creator Partners", "cpa"]
    o["gross"] = {c: (PLAN[c] - g.loc[c, "spend"]) / (g.loc[c, "cpa"] * a["mult"]) for c in REL}
    o["gross_total"] = sum(o["gross"].values())
    o["overlap"] = -o["gross_total"] * a["overlap"]
    o["rel_net"] = o["gross_total"] + o["overlap"]
    o["net"] = {c: v * (1 - a["overlap"]) for c, v in o["gross"].items()}
    o["gate"] = len(lost) * a["gate"]
    o["stuck"] = exp_stuck * a["stuck"]
    conf_cold = ps_early["conf"] + g.loc["Creator Partners", "conf"] * PLAN["Creator Partners"] / g.loc["Creator Partners", "spend"]
    conf_rel = g.loc[REL].conf.sum() + o["rel_net"] / (g.loc[REL].att.sum() / g.loc[REL].conf.sum())
    o["conf_cold"], o["conf_rel"] = conf_cold, conf_rel
    o["rsvp"] = conf_cold * a["pp_cold"] + conf_rel * a["pp_rel"]
    o["warm"] = len(warm) * a["warm"] * warm_show
    o["bounty"] = a["bounty_claimed"] * TEST_LINE / BOUNTY_PRICE
    o["total"] = ATT25 + o["cut_ps"] + o["cut_cr"] + o["rel_net"] + o["gate"] + o["stuck"] + o["rsvp"] + o["warm"] + o["bounty"]
    # implied funnel at 2025 per-channel rates
    catt = {c: float(g.loc[c, "att"]) + o["net"].get(c, 0.0) for c in CH}
    catt["Paid Social"] = float(ps_early["att"]); catt["Creator Partners"] = g.loc["Creator Partners", "att"] + o["cut_cr"]
    cregs = {c: catt[c] / g.loc[c, "show"] for c in CH}; cregs["Paid Social"] = float(ps_early["regs"])
    cconf = {c: cregs[c] * g.loc[c, "conf_reg"] for c in CH}; cconf["Paid Social"] = float(ps_early["conf"])
    o["ch_att"], o["ch_regs"], o["ch_conf"] = catt, cregs, cconf
    o["warm_regs"] = o["warm"] / warm_show
    o["regs"] = sum(cregs.values()) + o["warm_regs"]            # bounty arrivals are not modelled as registrations
    o["reg_att"] = sum(catt.values()) + o["gate"] + o["stuck"] + o["rsvp"] + o["warm"]
    o["reach"] = sum(cregs[c] * g.loc[c, "reach"] / g.loc[c, "regs"] for c in CH)
    o["sess"] = sum(cregs[c] * g.loc[c, "sess"] / g.loc[c, "regs"] for c in CH)
    o["starts"] = sum(cregs[c] * g.loc[c, "starts"] / g.loc[c, "regs"] for c in CH)
    return o


B, S = plan(BASE), plan(STRETCH)

# ---- base bridge, line by line
f1 = lambda x: f"{rh(x, 1):,.1f}"
N("br.start", ATT25, "people", "DATA", "f25.att")
N("br.cut_ps", B["cut_ps"], "people", "DATA", "Paid Social capped at its pre-3-March spend: the attendees its later registrations produced are given up", f1(-B["cut_ps"]))
N("br.cut_cr", B["cut_cr"], "people", "DERIVED", "Creator Partners cut by Rs 44,000 at its 2025 cost per attendee (44,000 / 337.1)", f1(-B["cut_cr"]))
N("br.cuts", B["cut_ps"] + B["cut_cr"], "people", "DERIVED", "br.cut_ps + br.cut_cr", f1(B["cut_ps"] + B["cut_cr"]))
for c in REL:
    N(f"br.gross.{SLUG[c]}", B["gross"][c], "people", "DERIVED",
      f"added spend / (2025 cost per attendee x as.mult_base): {PLAN[c] - int(g.loc[c, 'spend'])} / ({g.loc[c, 'cpa']:.1f} x 1.5)", f1(B["gross"][c]))
N("br.gross", B["gross_total"], "people", "DERIVED", "sum of the five br.gross lines", f1(B["gross_total"]))
N("br.overlap", B["overlap"], "people", "DERIVED", "- br.gross x as.overlap_base", f1(-B["overlap"]))
N("br.rel_net", B["rel_net"], "people", "DERIVED", "br.gross + br.overlap", f1(B["rel_net"]))
N("br.rel_net_exact", B["rel_net"], "people", "DERIVED", "br.rel_net to four decimals", f"{B['rel_net']:.4f}")
N("br.gate", B["gate"], "people", "DERIVED", "gate.lost x as.gate_base (60 x 70%)", f1(B["gate"]))
N("br.stuck", B["stuck"], "people", "DERIVED", "stuck.expected x as.stuck_base (83.6 x 60%)", f1(B["stuck"]))
N("br.rsvp", B["rsvp"], "people", "DERIVED", "confirmed Paid Social and Creator registrants left after the cuts (479.7) x as.pp_cold_base", f1(B["rsvp"]))
N("br.rsvp_pool", B["conf_cold"], "registrations", "DERIVED", "Paid Social confirmed before 3 March (406) + Creator confirmed scaled to the Rs 15,000 line (290 x 15,000 / 59,000)", ind(B["conf_cold"]))
N("br.warm", B["warm"], "people", "DERIVED", "warm.pool x as.warm_base x warm.show (293 x 10% x 69.4%)", f1(B["warm"]))
leak_fix = B["gate"] + B["stuck"] + B["rsvp"] + B["warm"]
N("br.leakfix", leak_fix, "people", "DERIVED", "br.gate + br.stuck + br.rsvp + br.warm", f1(leak_fix))
N("br.total_unrounded", B["total"], "people", "DERIVED", "br.start + br.cuts + br.rel_net + br.leakfix, before rounding", f1(B["total"]))
BASE_T = rh(B["total"])
N("base.att", BASE_T, "people", "DERIVED", f"br.total_unrounded ({B['total']:.1f}) rounded to a whole person")
p_cuts, p_rel, p_leak = largest_remainder([B["cut_ps"] + B["cut_cr"], B["rel_net"], leak_fix], BASE_T - ATT25)
N("br.print.cuts", p_cuts, "people", "DERIVED", f"br.cuts ({B['cut_ps'] + B['cut_cr']:.2f}) as printed", ind(abs(p_cuts)))
N("br.print.rel", p_rel, "people", "DERIVED",
  f"br.rel_net ({B['rel_net']:.4f}) as printed; the three printed lines are rounded so that they add to base.att (largest-remainder rounding), which takes this line up from {B['rel_net']:.2f}", ind(p_rel))
N("br.print.leak", p_leak, "people", "DERIVED", f"br.leakfix ({leak_fix:.2f}) as printed", ind(p_leak))
N("base.uplift", B["total"] / ATT25 - 1, "ratio", "DERIVED", "br.total_unrounded / f25.att - 1", pct(B["total"] / ATT25 - 1, 0))
N("base.added", BASE_T - ATT25, "people", "DERIVED", "base.att - f25.att")
N("base.cpa", BUDGET / BASE_T, "Rs per attendee", "DERIVED", "plan.budget / base.att", rs(BUDGET / BASE_T))
check("base bridge reproduces 2,470", BASE_T == 2470, f"unrounded {B['total']:.2f}")
check("printed base lines are 2,050 - 233 + 521 + 132 and add to 2,470", (ATT25, p_cuts, p_rel, p_leak) == (2050, -233, 521, 132) and ATT25 + p_cuts + p_rel + p_leak == BASE_T,
      f"unrounded lines {B['cut_ps'] + B['cut_cr']:.2f}, {B['rel_net']:.4f}, {leak_fix:.2f}")
check("no printed base line is more than 1 away from its unrounded value", all(abs(a - b) < 1 for a, b in [(p_cuts, B["cut_ps"] + B["cut_cr"]), (p_rel, B["rel_net"]), (p_leak, leak_fix)]))
check("base line parts as printed in the blueprint (102, 130.5; 578.3, 57.8; 42.0, 50.1, 19.2, 20.3)",
      [f1(x) for x in (-B["cut_ps"], -B["cut_cr"], B["gross_total"], -B["overlap"], B["gate"], B["stuck"], B["rsvp"], B["warm"])] ==
      ["102.0", "130.5", "578.3", "57.8", "42.0", "50.1", "19.2", "20.3"])
check("base cost per attendee = Rs 121", rh(BUDGET / BASE_T) == 121, f"{BUDGET / BASE_T:.2f}")

# ---- base sensitivity, one assumption at a time (for the speaker notes)
for k, par, v, disp in (("mult_1_0", "mult", 1.0, "1.0x"), ("mult_2_0", "mult", 2.0, "2.0x"), ("mult_3_0", "mult", 3.0, "3.0x"), ("overlap_25", "overlap", 0.25, "25%"),
                        ("gate_0", "gate", 0.0, "0%"), ("stuck_0", "stuck", 0.0, "0%")):
    a = dict(BASE); a[par] = v
    N(f"sens.base.{k}", rh(plan(a)["total"]), "people", "DERIVED", f"base bridge with {par} set to {disp}, everything else as in the base")
    N(f"sens.base.{k}.x", v, "ratio", "ASSUMPTION", f"value of {par} tested in sens.base.{k}", disp)
loss = -(B["cut_ps"] + B["cut_cr"]); gross_1x = B["gross_total"] * BASE["mult"]
N("sens.base.breakeven_mult", gross_1x * (1 - BASE["overlap"]) / loss, "ratio", "DERIVED", "cost multiple at which the reallocation adds nothing: gross adds at 1.0x less overlap / attendees given up by the cuts", f"{rh(gross_1x * (1 - BASE['overlap']) / loss, 2):.2f}x")
check("base sensitivity: 1.0x -> 2,730; 2.0x -> 2,340; 3.0x -> 2,209; 25% overlap -> 2,383; break-even 3.36x",
      [NUM[f"sens.base.{k}"]["value"] for k in ("mult_1_0", "mult_2_0", "mult_3_0", "overlap_25")] == [2730, 2340, 2209, 2383] and rh(NUM["sens.base.breakeven_mult"]["value"], 2) == 3.36)

# ---- base-plan funnel
N("bf.regs", B["regs"], "registrations", "DERIVED", "plan attendees per channel / that channel's 2025 show rate (Paid Social: its pre-3-March registrations) + warm follow-up registrations", ind(B["regs"]))
N("bf.confirmed", sum(B["ch_conf"].values()), "registrations", "DERIVED", "plan registrations per channel x that channel's 2025 confirmed share (excludes warm follow-up)", ind(sum(B["ch_conf"].values())))
N("bf.reg_att", B["reg_att"], "people", "DERIVED", "channel attendees + gate, stuck, prompt and warm follow-up lines", ind(B["reg_att"]))
N("bf.show", B["reg_att"] / B["regs"], "ratio", "DERIVED", "bf.reg_att / bf.regs", pct(B["reg_att"] / B["regs"]))
N("bf.show_mix_only", sum(B["ch_att"].values()) / sum(B["ch_regs"].values()), "ratio", "DERIVED", "channel attendees / channel registrations, before the leak fixes", pct(sum(B["ch_att"].values()) / sum(B["ch_regs"].values())))
N("bf.walkins", walk, "people", "ASSUMPTION", "walk-ins held at the 2025 count")
N("bf.plan_show", BASE_T / rh(B["regs"]), "ratio", "DERIVED", "base.att / bf.regs (2,470 / 3,013): the next season's plan show rate, attendees incl. walk-ins per registration", pct(BASE_T / rh(B["regs"])))
N("bf.reach", B["reach"], "reach events", "DERIVED", "EXTRAPOLATED: plan registrations per channel x that channel's 2025 reach per registration", ind(rh(B["reach"] / 1000) * 1000))
N("bf.reach_lakh", B["reach"] / 1e5, "lakh reach events", "DERIVED", "EXTRAPOLATED: bf.reach / 1,00,000", f"{rh(B['reach'] / 1e5, 2):.2f} lakh")
N("bf.sessions", B["sess"], "sessions", "DERIVED", "EXTRAPOLATED: plan registrations per channel x that channel's 2025 sessions per registration", ind(rh(B["sess"] / 100) * 100))
N("bf.starts", B["starts"], "registration starts", "DERIVED", "EXTRAPOLATED: plan registrations per channel x that channel's 2025 starts per registration", ind(rh(B["starts"] / 100) * 100))
N("bf.rel_reg_share", sum(B["ch_regs"][c] for c in REL) / sum(B["ch_regs"].values()), "ratio", "DERIVED", "share of channel registrations from the five relationship channels", pct(sum(B["ch_regs"][c] for c in REL) / sum(B["ch_regs"].values()), 0))
N("f25.rel_reg_share", rel_regs / T.regs, "ratio", "DERIVED", "2025 share of registrations from the five relationship channels", pct(rel_regs / T.regs, 0))
_cs = reg[reg.campaign_name.isin(["College Partnerships", "Student Referrals"])]
_pre = int(((_cs.d >= pd.Timestamp("2025-02-17")) & (_cs.d < pd.Timestamp("2025-03-03"))).sum())
_post = int(((_cs.d >= pd.Timestamp("2025-03-03")) & (_cs.d < pd.Timestamp("2025-03-17"))).sum())
N("attr.pre", _pre, "registrations", "DATA", "College Partnerships + Student Referrals registrations in the two weeks before 3 March 2025 (17 Feb to 2 Mar)")
N("attr.post", _post, "registrations", "DATA", "the same channels in the two weeks from 3 March 2025, when Paid Social's results fell (3 to 16 Mar)")
N("attr.half_gain", 0.5 * (_post / _pre - 1), "ratio", "ESTIMATE", "Half of the rise the same two channels showed over the same weeks in 2025 (74 to 125, +69%): a smaller rise means cold reach was feeding them", "%d%%" % round(50 * (_post / _pre - 1)))
check("base funnel: 3,013 registrations, 2,345 registered attendees, 77.8%", (rh(B["regs"]), rh(B["reg_att"]), rh(100 * B["reg_att"] / B["regs"], 1)) == (3013, 2345, 77.8))
check("base funnel: registered attendees + walk-ins = base total", abs(B["reg_att"] + walk - B["total"]) < 1e-6 and rh(B["reg_att"]) + walk == BASE_T)
check("next season's plan show rate = 82.0%", rh(100 * BASE_T / rh(B["regs"]), 1) == 82.0)
base_rel_att = rel_att + B["rel_net"]; base_rel_spend = sum(PLAN[c] for c in REL)
N("bf.rel_spend", base_rel_spend, "Rs", "DERIVED", "sum of the five relationship-channel plan lines", rs(base_rel_spend))
N("bf.rel_att", base_rel_att, "people", "DERIVED", "rel.att + br.rel_net", ind(base_rel_att))
N("bf.rel_cpa", base_rel_spend / base_rel_att, "Rs per attendee", "DERIVED", "bf.rel_spend / bf.rel_att", rs(base_rel_spend / base_rel_att))
COST_RATIO = base_rel_spend / base_rel_att / REL_CPA
N("bf.cost_ratio", COST_RATIO, "ratio", "DERIVED", "bf.rel_cpa / rel.cpa: the base plan's own planned cost against 2025", f"{rh(COST_RATIO, 2):.2f}")
N("bf.cost_ratio_pct", COST_RATIO - 1, "ratio", "DERIVED", "bf.cost_ratio - 1", pct(COST_RATIO - 1, 0))
check("base plan relationship cost: Rs 1,95,000 / 1,930 = Rs 101, 1.17 x 2025", (base_rel_spend, rh(base_rel_att, -1), rh(base_rel_spend / base_rel_att), rh(COST_RATIO, 2)) == (195000, 1930, 101, 1.17))

# ---- stretch (blueprint section 3, rung 2: idea 5 is the per-arrival test line, not paid retargeting)
N("st.total_unrounded", S["total"], "people", "DERIVED", "the same bridge at the stretch assumptions", f1(S["total"]))
STRETCH_T = int(math.floor(S["total"] / 10) * 10)
N("stretch.att", STRETCH_T, "people", "DERIVED", f"st.total_unrounded ({S['total']:.1f}) rounded DOWN to the nearest ten and stated as 'about'", ind(STRETCH_T))
parts = dict(rel=S["rel_net"] - B["rel_net"], bounty=S["bounty"] - B["bounty"], rsvp=S["rsvp"] - B["rsvp"], stuck=S["stuck"] - B["stuck"],
             warm=S["warm"] - B["warm"], gate=S["gate"] - B["gate"])
pdesc = dict(rel="relationship channels at 1.0x cost and 5% overlap, against 1.5x and 10%", bounty="Rs 12,000 test line fully claimed at Rs 130 per verified arrival (12,000 / 130)",
             rsvp="prompt lifts show-up 8 points (cold channels) and 2 points (others), against 4 and 0", stuck="90% against 60% realised on stuck registrations",
             warm="warm follow-up converts 20% against 10%", gate="90% against 70% of gate losses recovered")
for k, v in parts.items():
    N(f"st.part.{k}", v, "people", "DERIVED", "stretch less base: " + pdesc[k], sgn(v))
st_gap = S["total"] - B["total"]
N("st.gap", st_gap, "people", "DERIVED", "st.total_unrounded - br.total_unrounded = sum of the six st.part lines", sgn(st_gap))
N("st.gap_plain", st_gap, "people", "DERIVED", "st.gap without its sign", ind(st_gap))
N("stretch.uplift", S["total"] / ATT25 - 1, "ratio", "DERIVED", "st.total_unrounded / f25.att - 1", pct(S["total"] / ATT25 - 1, 0))
N("stretch.cpa", BUDGET / S["total"], "Rs per attendee", "DERIVED", "plan.budget / st.total_unrounded", rs(BUDGET / S["total"]))
N("st.rsvp", S["rsvp"], "people", "DERIVED", "479.7 x 8 points + confirmed registrants of the other channels in the stretch plan x 2 points", ind(S["rsvp"]))
N("st.bounty", S["bounty"], "people", "DERIVED", "plan.test_line / as.bounty_price (12,000 / 130)", ind(S["bounty"]))
check("stretch parts add to the gap between stretch and base", abs(sum(parts.values()) - st_gap) < 1e-6)
check("stretch parts as printed: +304, +92, +71, +25, +20, +12 = +524", [rh(parts[k]) for k in ("rel", "bounty", "rsvp", "stuck", "warm", "gate")] == [304, 92, 71, 25, 20, 12]
      and sum(rh(v) for v in parts.values()) == rh(st_gap) == 524, f"unrounded gap {st_gap:.2f}")
check("stretch = 2,994 before rounding (2,470 + 524), stated as about 2,990 (rounded down to the nearest ten)", rh(S["total"]) == 2994 == BASE_T + rh(st_gap) and STRETCH_T == 2990, f"unrounded {S['total']:.2f}")
check("stretch cost per attendee = Rs 100", rh(BUDGET / S["total"]) == 100 == rh(BUDGET / STRETCH_T))
check("stretch prompt line = 90 attendees against 19 in the base", (rh(S["rsvp"]), rh(B["rsvp"])) == (90, 19))

# ---- second Rs 3 lakh
T2_COST = 155
N("t2.cost", T2_COST, "Rs per added attendee", "ASSUMPTION",
  "cost of an attendee bought with the second Rs 3 lakh: 1.8 x the relationship channels' 2025 average (rel.cpa), at about four times their 2025 spend; weakest evidence grade", rs(T2_COST))
N("t2.cost_multiple", T2_COST / REL_CPA, "ratio", "DERIVED", "t2.cost / rel.cpa", f"{rh(T2_COST / REL_CPA, 1):.1f}x")
N("t2.spend_multiple", (base_rel_spend + BUDGET) / rel_spend, "ratio", "DERIVED", "(bf.rel_spend + second Rs 3,00,000) / rel.spend", f"about {rh((base_rel_spend + BUDGET) / rel_spend)} times")
t2_added = BUDGET / T2_COST
N("t2.added", t2_added, "people", "DERIVED", "plan.budget / t2.cost (3,00,000 / 155)", ind(t2_added))
t2_line = BASE_T + t2_added
N("t2.line", t2_line, "people", "DERIVED", "base.att + plan.budget / t2.cost = 2,470 + 3,00,000 / 155", ind(t2_line))
T2_T = rh(t2_line, -2)
N("t2.att", T2_T, "people", "DERIVED", f"t2.line ({t2_line:.1f}) rounded to the nearest hundred and stated as 'up to about'")
N("t2.blended_cpa", 2 * BUDGET / T2_T, "Rs per attendee", "DERIVED", "plan.budget_double / t2.att", rs(2 * BUDGET / T2_T))
sens = [("lo", BASE["mult"] * REL_CPA / (1 - BASE["overlap"]), "the base plan's own footing: 1.5 x rel.cpa / (1 - 10% overlap)"),
        ("mid", float(T2_COST), "t2.cost"),
        ("hi", 2 * REL_CPA / (1 - BASE["overlap"]), "twice the 2025 cost after 10% overlap: 2 x rel.cpa / 0.9"),
        ("stop", 250.0, "the stop line")]
for k, c, d in sens:
    cr = rh(c)
    N(f"t2.sens.{k}.cost", cr, "Rs per added attendee", "ASSUMPTION" if k in ("mid", "stop") else "DERIVED", d, rs(cr))
    if k == "mid":
        N("t2.sens.mid.att", T2_T, "people", "DERIVED", f"t2.att: base.att + plan.budget / {cr} = {BASE_T + BUDGET / cr:.0f}, stated to the nearest hundred as the headline (to the nearest ten it is {rh(BASE_T + BUDGET / cr, -1)})")
    else:
        N(f"t2.sens.{k}.att", rh((BASE_T + BUDGET / cr), -1), "people", "DERIVED", f"base.att + plan.budget / {cr}, to the nearest ten ({BASE_T + BUDGET / cr:.0f})")
check("second Rs 3 lakh: 2,470 + 3,00,000 / 155 = 4,405, stated as about 4,400", rh(t2_line) == 4405 and T2_T == 4400)
check("Rs 155 is 1.8 x the 2025 relationship average", rh(T2_COST / REL_CPA, 1) == 1.8)
check("sensitivity table: Rs 144 -> 4,550; Rs 155 -> 4,400; Rs 192 -> 4,030; Rs 250 -> 3,670",
      [(NUM[f"t2.sens.{k}.cost"]["value"], NUM[f"t2.sens.{k}.att"]["value"]) for k in ("lo", "mid", "hi", "stop")] == [(144, 4550), (155, 4400), (192, 4030), (250, 3670)])

# ---- day-1 loads
okc["day"] = pd.to_datetime(okc.occurred_at).dt.normalize()
day1 = okc[okc.day == EVENT_D1].person_id.nunique()
day2 = okc[okc.day == EVENT_D1 + pd.Timedelta(days=1)].person_id.nunique()
N("d1.obs", day1, "people", "DATA", "unique verified external people admitted on day 1")
N("d1.obs_day2", day2, "people", "DATA", "unique verified external people admitted on day 2")
N("d1.share", day1 / ATT25, "ratio", "DERIVED", "d1.obs / f25.att", pct(day1 / ATT25))
for k, unr, stated in (("base", B["total"], BASE_T), ("stretch", S["total"], STRETCH_T), ("t2", t2_line, T2_T)):
    v = rh(unr * day1 / ATT25, -1)
    N(f"d1.{k}", v, "people", "DERIVED", f"rung total x d1.share, to the nearest ten ({unr * day1 / ATT25:.0f}); assumes the 2025 day split", ind(v))
    check(f"day-1 load ({k}) is the same from the stated and the unrounded rung total", rh(stated * day1 / ATT25, -1) == v)
first = okc.sort_values("occurred_at").drop_duplicates(["person_id", "day"]).copy()      # first verified entry per person per day (Asia/Kolkata wall time)
first["hour"] = pd.to_datetime(first.occurred_at).dt.hour
by_dh = first.groupby(["day", "hour"]).size()
peak_day, peak_hour = by_dh.idxmax()
peak_n = int(by_dh.max()); peak_day_n = int((first.day == peak_day).sum())
PEAK = peak_n / peak_day_n
N("pk.obs", peak_n, "people", "DATA", f"most first entries in one hour, 2025: {peak_hour}:00 to {peak_hour + 1}:00 on {peak_day.date()} (first verified admitted entry per external person per day, by hour)")
N("pk.share", PEAK, "ratio", "DERIVED", "pk.obs / that day's first entries (251 / 1,430)", pct(PEAK))
for k, unr in (("base", B["total"]), ("stretch", S["total"]), ("t2", t2_line)):
    v = rh(unr * day1 / ATT25 * PEAK, -1)
    N(f"pk.{k}", v, "people", "DERIVED", f"rung total x d1.share x pk.share, to the nearest ten ({unr * day1 / ATT25 * PEAK:.0f}); assumes the 2025 day and hour pattern", ind(v))
    check(f"peak-hour arrivals ({k}) are the same from the printed day-one load", rh(NUM[f"d1.{k}"]["value"] * PEAK, -1) == v)
check("peak hour 2025: 251 of 1,430 first entries on day 1 = 17.6%", (peak_n, peak_day_n, peak_day, pct(PEAK)) == (251, 1430, EVENT_D1, "17.6%"), f"{100 * PEAK:.2f}%, hour {peak_hour}")
check("peak-hour arrivals: about 300 / 370 / 540", [NUM[f"pk.{k}"]["value"] for k in ("base", "stretch", "t2")] == [300, 370, 540])
check("day-1 loads: about 1,720 / 2,090 / 3,070 against 1,430 observed", (NUM["d1.base"]["value"], NUM["d1.stretch"]["value"], NUM["d1.t2"]["value"], day1) == (1720, 2090, 3070, 1430))

# ----------------------------------------------------------------------------
# 7. the five ideas: contributions and budgets
# ----------------------------------------------------------------------------
I1 = ["College Partnerships", "Campus Ambassadors", "Community Groups"]
def ideas(o):
    return {1: sum(o["net"][c] for c in I1), 2: o["gate"] + o["stuck"] + o["warm"], 3: o["net"]["Student Referrals"], 4: o["rsvp"], 5: o["bounty"],
            "organic": o["net"]["Organic Search"], "cuts": o["cut_ps"] + o["cut_cr"]}
IB, IS = ideas(B), ideas(S)
EVID = {1: 0.7, 2: 1.0, 3: 0.7, 4: 0.4, 5: 0.4}
IDEA_NAME = {1: "College contingents, captains paid per verified check-in", 2: "Nobody left in limbo", 3: "Bring-two-friends link at confirmation",
             4: "Commit-to-come prompt 3 days before", 5: "Compete as a crew: open-stage slots, crew lead paid per verified arrival"}
IDEA_DERIV = {1: "College Partnerships + Campus Ambassadors + Community Groups gross adds (207.0 + 111.4 + 68.8) less overlap",
              2: "gate desk + stuck registrations confirmed + warm follow-up (42.0 + 50.1 + 20.3 in the base)",
              3: "Student Referrals gross add (144.7 in the base) less overlap",
              4: "show-up lift from the prompt (br.rsvp in the base, st.rsvp in the stretch)",
              5: "crew test: zero in the base (no 2025 data), plan.test_line / as.bounty_price in the stretch"}
for i in range(1, 6):
    N(f"idea.{i}.name", IDEA_NAME[i], "text", "ASSUMPTION", "idea as named in the blueprint", IDEA_NAME[i])
    N(f"idea.{i}.base", IB[i], "people", "DERIVED", IDEA_DERIV[i], sgn(IB[i]) if rh(IB[i]) else "0")
    N(f"idea.{i}.base_plain", IB[i], "people", "DERIVED", f"idea.{i}.base without its sign", ind(IB[i]))
    N(f"idea.{i}.stretch", IS[i], "people", "DERIVED", IDEA_DERIV[i] + " at the stretch assumptions", sgn(IS[i]))
    N(f"idea.{i}.evidence", EVID[i], "weight", "ASSUMPTION", "strength of evidence: 1.0 counted in the data, 0.7 extrapolated from an observed channel, 0.4 outside benchmark only", f"{EVID[i]:.1f}")
    N(f"idea.{i}.score", rh(IB[i]) * EVID[i], "points", "DERIVED", f"idea.{i}.base (rounded) x idea.{i}.evidence", ind(rh(IB[i]) * EVID[i]))
    N(f"idea.{i}.score_stretch", rh(IS[i]) * EVID[i], "points", "DERIVED", f"idea.{i}.stretch (rounded) x idea.{i}.evidence", ind(rh(IS[i]) * EVID[i]))
N("idea.organic.base", IB["organic"], "people", "DERIVED", "Organic Search gross add (46.4) less overlap; a reallocation, not an idea", sgn(IB["organic"]))
N("idea.organic.base_plain", IB["organic"], "people", "DERIVED", "idea.organic.base without its sign", ind(IB["organic"]))
N("idea.organic.stretch", IS["organic"], "people", "DERIVED", "Organic Search at the stretch assumptions", sgn(IS["organic"]))
N("idea.cuts.base", IB["cuts"], "people", "DERIVED", "br.cuts; the same in base and stretch", ind(abs(rh(IB["cuts"]))))
rounded_sum = ATT25 + sum(rh(IB[k]) for k in IB)
N("idea.check_rounded", rounded_sum, "people", "DERIVED", "2,050 - 233 + 348 + 112 + 130 + 19 + 0 + 42 from the rounded lines")
N("idea.five_base", sum(IB[i] for i in range(1, 6)), "people", "DERIVED", "sum of the five ideas' base contributions, unrounded", sgn(sum(IB[i] for i in range(1, 6))))
check("per-idea base contributions: +348, +112, +130, +19, 0; Organic Search +42; cuts -233",
      [rh(IB[k]) for k in (1, 2, 3, 4, 5, "organic", "cuts")] == [348, 112, 130, 19, 0, 42, -233])
check("per-idea contributions add to the base bridge before rounding (2,470) and to 2,468 from rounded lines",
      abs(ATT25 + sum(IB.values()) - B["total"]) < 1e-6 and rounded_sum == 2468, f"unrounded {ATT25 + sum(IB.values()):.2f}; rounded lines {rounded_sum}")
check("per-idea stretch contributions add to the stretch total before rounding", abs(ATT25 + sum(IS.values()) - S["total"]) < 1e-6,
      "stretch by idea: " + ", ".join(f"{k}: {v:.1f}" for k, v in IS.items()))
check("per-idea stretch contributions: +552, +170, +206, +90, +92", [rh(IS[i]) for i in range(1, 6)] == [552, 170, 206, 90, 92])
_sc = [NUM[f"idea.{i}.score"]["value"] for i in range(1, 6)]
check("framework score order on the base is descending, idea 1 > 2 > 3 > 4 > 5, with idea 5 at zero by choice",
      all(_sc[i] > _sc[i + 1] for i in range(4)) and _sc[4] == 0,
      "scores " + ", ".join(f"{i}: {NUM[f'idea.{i}.score']['value']:.1f} (stretch {NUM[f'idea.{i}.score_stretch']['value']:.1f})" for i in range(1, 6)))
check("renumbering ideas 4 and 5 changed no total: base 2,470, stretch 2,993.8, budget Rs 3,00,000",
      BASE_T == 2470 and f1(S["total"]) == "2,993.8" and BUDGET == 300000)

# budgets. Channel lines belong to the idea that runs through them. The Rs 37,200 outside the channel lines:
#   idea 4: Rs 4,000 of show-up operations (messaging; Proposal A section 4.4).
#   idea 5: the Rs 12,000 per-arrival test line.
#   idea 2: the other Rs 11,000 of show-up operations (gate desk, rosters, follow-up calls) plus the Rs 10,200 reserve,
#           which is held against idea 2 because it is the only idea with nothing to stop: its people are already counted.
IDEA4_OPS = 4000
IDEA2_OPS = SHOWUP_OPS - IDEA4_OPS
N("bud.idea2_ops", IDEA2_OPS, "Rs", "ASSUMPTION", "show-up operations assigned to idea 2: gate desk, rosters, follow-up calls (plan.showup_ops less the idea 4 share)", rs(IDEA2_OPS))
bud = {1: sum(PLAN[c] for c in I1), 2: IDEA2_OPS + RESERVE, 3: PLAN["Student Referrals"], 4: IDEA4_OPS, 5: TEST_LINE}
bud_deriv = {1: "plan lines of College Partnerships + Campus Ambassadors + Community Groups (56,000 + 60,000 + 26,000)",
             2: "bud.idea2_ops + plan.reserve (11,000 + 10,200); split of the show-up operations line is an ASSUMPTION",
             3: "plan line of Student Referrals",
             4: "messaging share of plan.showup_ops (Proposal A section 4.4); split is an ASSUMPTION",
             5: "plan.test_line only: the crew test. The Rs 15,000 Creator Partners line is shown with the reduced lines (bud.reduced)"}
for i in range(1, 6):
    N(f"bud.idea.{i}", bud[i], "Rs", "DERIVED", bud_deriv[i], rs(bud[i]))
N("bud.ps", PLAN["Paid Social"], "Rs", "ASSUMPTION", "Paid Social capped; not an idea", rs(PLAN["Paid Social"]))
N("bud.os", PLAN["Organic Search"], "Rs", "ASSUMPTION", "Organic Search; a reallocation, not an idea", rs(PLAN["Organic Search"]))
N("bud.not_idea", PLAN["Paid Social"] + PLAN["Organic Search"], "Rs", "DERIVED", "bud.ps + bud.os", rs(PLAN["Paid Social"] + PLAN["Organic Search"]))
N("bud.reduced", PLAN["Paid Social"] + PLAN["Creator Partners"], "Rs", "DERIVED", "reduced lines: Paid Social capped + Creator Partners cut (52,800 + 15,000); their attendees are inside idea.cuts", rs(PLAN["Paid Social"] + PLAN["Creator Partners"]))
CREW_SIZE = 10
N("as.crew_size", CREW_SIZE, "people", "ASSUMPTION", "ESTIMATE. College-fest group-dance entries are commonly capped at 8 to 16 performers (10 at Manipal's Rubaru, 12 at Sangam's La Union, 16 at Aquaregia; a few allow 25); quiz and music crews are smaller, and each brings a few supporters, so 10 people per crew", str(CREW_SIZE))
N("as.crews", TEST_LINE / BOUNTY_PRICE / CREW_SIZE, "crews", "DERIVED", "ceiling the test buys: plan.test_line / as.bounty_price / as.crew_size", "about %d" % round(TEST_LINE / BOUNTY_PRICE / CREW_SIZE))
N("thr.crew_week", 4, "week", "ASSUMPTION", "ESTIMATE. Week 4 of 12, the same checkpoint as the release test, leaving eight weeks to fill slots", "4")
N("thr.crew_scale", 6, "crews", "ASSUMPTION", "ESTIMATE. Two thirds of the 9 crews the Rs 12,000 test can pay for", "6")
N("thr.crew_stop", 3, "crews", "ASSUMPTION", "ESTIMATE. A third of the 9 crews the test can pay for; below it the money goes back to the reserve", "3")
N("thr.crew_conf", 8, "people per crew", "ASSUMPTION", "ESTIMATE. 2025 confirmed 89% of registrations; 8 of a crew of 10 is that rate, rounded down", "8")
N("bud.outside_channels.2", bud[2], "Rs", "DERIVED", "part of the Rs 37,200 shown against idea 2", rs(bud[2]))
N("bud.outside_channels.4", bud[4], "Rs", "DERIVED", "part of the Rs 37,200 shown against idea 4", rs(bud[4]))
N("bud.outside_channels.5", TEST_LINE, "Rs", "DERIVED", "part of the Rs 37,200 shown against idea 5", rs(TEST_LINE))
N("bud.ideas_total", sum(bud.values()), "Rs", "DERIVED", "sum of the five idea budgets", rs(sum(bud.values())))
check("per-idea budgets + reduced lines (Paid Social, Creator Partners) + Organic Search = Rs 3,00,000", sum(bud.values()) + PLAN["Paid Social"] + PLAN["Creator Partners"] + PLAN["Organic Search"] == BUDGET,
      " + ".join(str(v) for v in bud.values()) + f" + {PLAN['Paid Social']} + {PLAN['Creator Partners']} + {PLAN['Organic Search']}")
check("the Rs 37,200 outside the channel lines is shown against ideas 2, 4 and 5 (21,200 + 4,000 + 12,000)", bud[2] + bud[4] + TEST_LINE == other_total == 37200)
N("idea.1.cost_lo", min(g.loc[c, "cpa"] * BASE["mult"] for c in I1), "Rs per attendee", "DERIVED", "lowest planned cost of added spend among the three idea-1 channels (1.5 x 2025 cost)", rs(min(g.loc[c, "cpa"] * BASE["mult"] for c in I1)))
N("idea.1.cost_hi", max(g.loc[c, "cpa"] * BASE["mult"] for c in I1), "Rs per attendee", "DERIVED", "highest planned cost of added spend among the three idea-1 channels (1.5 x 2025 cost)", rs(max(g.loc[c, "cpa"] * BASE["mult"] for c in I1)))

# ----------------------------------------------------------------------------
# 8. stop rule replay on 2025
# ----------------------------------------------------------------------------
SCALE_LINE, STOP_LINE, MIN_REGS, WINDOW_DAYS = 130, 250, 50, 28
N("rule.scale_line", SCALE_LINE, "Rs per expected attendee", "ASSUMPTION", "ESTIMATE. The cost the plan assumes for added spend: 1.5 x the relationship channels' 2025 average (Rs 86.5), set above the dearest channel's Rs 108. A channel reading under it is beating the plan", rs(SCALE_LINE))
N("rule.stop_line", STOP_LINE, "Rs per expected attendee", "ASSUMPTION", "ESTIMATE. Just under Paid Social's 2025 cost per attendee (Rs 274), so that channel's level is caught; two Sundays running are required so that a one-week spike (Campus Ambassadors read Rs 274 once) does not stop a good channel", rs(STOP_LINE))
N("rule.min_regs", MIN_REGS, "registrations", "ASSUMPTION", "ESTIMATE. Below 50 registrations, one registration moves a reading by more than 2%")
N("rule.window_days", WINDOW_DAYS, "days", "ASSUMPTION", "window = the Sunday plus the 27 days before it")
N("rule.window_weeks", WINDOW_DAYS // 7, "weeks", "DERIVED", "rule.window_days / 7")
N("rule.consecutive", 2, "Sundays", "ASSUMPTION", "stop fires on this many consecutive valid Sunday readings strictly over the stop line")


def show_rate_on(d):
    eod = d + pd.Timedelta(days=1)
    row = targets[pd.to_datetime(targets.effective_at) < eod].iloc[-1]
    return row.unique_external_visitors_goal / row.registration_goal


def window(camps, d):
    w0 = d - pd.Timedelta(days=WINDOW_DAYS - 1)
    sp = dm[dm.campaign_name.isin(camps) & (dm.d >= w0) & (dm.d <= d)].marketing_spend_inr.sum()
    n = int((reg.campaign_name.isin(camps) & (reg.d >= w0) & (reg.d <= d)).sum())
    return max(float(sp), 0.0), n


FIRST_SPEND = dm.d.min()
check("first spend falls on a Monday (week 1 = that Monday to Sunday)", FIRST_SPEND.day_name() == "Monday", str(FIRST_SPEND.date()))
SUNDAYS = [FIRST_SPEND + pd.Timedelta(days=7 * k - 1) for k in range(1, 13)]
N("season.first_spend", str(FIRST_SPEND.date()), "date", "DATA", "earliest activity_date in Daily Marketing", dmy(FIRST_SPEND))
N("season.weeks", len(SUNDAYS), "weeks", "DATA", "Monday-to-Sunday weeks from first spend to the event weekend")
check("week 12 closes on day 2 of the event", SUNDAYS[-1] == EVENT_D1 + pd.Timedelta(days=1))

readings, fired = {}, {}
for c in CH:
    rows, run = [], 0
    for d in SUNDAYS:
        sp, n = window([c], d)
        sr = show_rate_on(d)
        val = sp / (n * sr) if n > 0 else None
        valid = n >= MIN_REGS
        over = valid and val > STOP_LINE
        run = run + 1 if over else 0
        if run >= 2 and c not in fired: fired[c] = d
        rows.append((d, sp, n, sr, val, valid))
        key = f"stop.{SLUG[c]}.{d.date()}"
        N(key, None if val is None else val, "Rs per expected attendee", "DERIVED",
          f"{c}, Sunday {d.date()}: net spend in window Rs {sp:.0f} / ({n} registrations x plan show rate {sr:.4f}); " + ("counts" if valid else f"does NOT count (under {MIN_REGS} registrations)"),
          "-" if val is None else rs(val))
        N(key + ".regs", n, "registrations", "DATA", f"{c}: registrations in the 28 days to {d.date()}")
        N(key + ".valid", int(valid), "flag", "DERIVED", f"1 if the window holds at least {MIN_REGS} registrations")
    readings[c] = rows


def after(c, d, pred=lambda x: True):
    x = dm[(dm.campaign_name == c) & (dm.d > d)]
    x = x[x.d.map(pred)] if len(x) else x
    return x


for c in CH:
    s = SLUG[c]
    if c in fired:
        fd = fired[c]; x = after(c, fd)
        net, gross, credits = int(x.marketing_spend_inr.sum()), int(x[x.marketing_spend_inr > 0].marketing_spend_inr.sum()), int(-x[x.marketing_spend_inr < 0].marketing_spend_inr.sum())
        late = int(x[x.d >= RAISE_D].marketing_spend_inr.sum())
        N(f"stop.{s}.fired", str(fd.date()), "date", "DERIVED", f"{c}: second of two consecutive valid Sunday readings strictly over Rs {STOP_LINE}", dmy(fd))
        N(f"stop.{s}.fired_short", str(fd.date()), "date", "DERIVED", f"stop.{s}.fired", dmys(fd))
        N(f"stop.{s}.unspent", net, "Rs", "DATA", f"{c}: net ledger rows dated strictly after {fd.date()}, through {dm.d.max().date()}", rs(net))
        N(f"stop.{s}.unspent_gross", gross, "Rs", "DATA", f"{c}: debits dated strictly after {fd.date()}", rs(gross))
        N(f"stop.{s}.credits", credits, "Rs", "DATA", f"{c}: credits dated strictly after {fd.date()}", rs(credits))
        N(f"stop.{s}.unspent_after_raise", late, "Rs", "DATA", f"{c}: part of the unspent amount dated on or after {RAISE_D.date()}", rs(late))
    else:
        N(f"stop.{s}.fired", None, "date", "DERIVED", f"{c}: the rule never fires", "never")
    valid_vals = [v for (_, _, _, _, v, ok) in readings[c] if ok]
    N(f"stop.{s}.max_valid", max(valid_vals), "Rs per expected attendee", "DERIVED", f"{c}: highest reading that counts", rs(max(valid_vals)))
frozen_net = sum(NUM[f"stop.{SLUG[c]}.unspent"]["value"] for c in fired)
frozen_gross = sum(NUM[f"stop.{SLUG[c]}.unspent_gross"]["value"] for c in fired)
frozen_cred = sum(NUM[f"stop.{SLUG[c]}.credits"]["value"] for c in fired)
frozen_late = sum(NUM[f"stop.{SLUG[c]}.unspent_after_raise"]["value"] for c in fired)
N("stop.frozen_net", frozen_net, "Rs", "DERIVED", "stop.cr.unspent + stop.ps.unspent (34,600 + 6,600)", rs(frozen_net))
N("stop.frozen_gross", frozen_gross, "Rs", "DERIVED", "the same before later credits", rs(frozen_gross))
N("stop.frozen_credits", frozen_cred, "Rs", "DERIVED", "credits posted after the fire dates", rs(frozen_cred))
N("stop.frozen_after_raise", frozen_late, "Rs", "DERIVED", "part of stop.frozen_net dated on or after the budget raise (16,300 + 6,600)", rs(frozen_late))
N("stop.frozen_share", frozen_net / T.spend, "ratio", "DERIVED", "stop.frozen_net / f25.spend", pct(frozen_net / T.spend, 0))
N("stop.n_fired", len(fired), "channels", "DERIVED", "channels in which the rule fires")
N("stop.rel_fired", sum(1 for c in fired if c in REL), "channels", "DERIVED", "relationship channels in which the rule fires")

def R(c, date): return NUM[f"stop.{SLUG[c]}.{EVENT_YEAR}-{date}"]["value"]
def rd(c, dates): return [rh(R(c, d)) for d in dates]
check("replay: Creator Partners readings 312, 336, 357, 275, 330, 218 (23 Feb to 30 Mar)", rd("Creator Partners", ["02-23", "03-02", "03-09", "03-16", "03-23", "03-30"]) == [312, 336, 357, 275, 330, 218])
check("replay: Paid Social readings 275, 144, 160, 148, 178, 210, 265, 319 (9 Feb to 30 Mar)", rd("Paid Social", ["02-09", "02-16", "02-23", "03-02", "03-09", "03-16", "03-23", "03-30"]) == [275, 144, 160, 148, 178, 210, 265, 319])
check("replay: Campus Ambassadors Rs 274 on 2 Feb, then Rs 152", rd("Campus Ambassadors", ["02-02", "02-09"]) == [274, 152])
check("replay: stop fires for Creator Partners on 2 March and Paid Social on 30 March, and for no relationship channel",
      {c: str(d.date()) for c, d in fired.items()} == {"Creator Partners": f"{EVENT_YEAR}-03-02", "Paid Social": f"{EVENT_YEAR}-03-30"})
check("replay: Rs 34,600 + Rs 6,600 = Rs 41,200 net; Rs 46,200 gross less Rs 5,000 credits",
      (NUM["stop.cr.unspent"]["value"], NUM["stop.ps.unspent"]["value"], frozen_net, frozen_gross, frozen_cred) == (34600, 6600, 41200, 46200, 5000) and frozen_gross - frozen_cred == frozen_net)
check("replay: Rs 22,900 of the frozen money falls after 15 March", frozen_late == 22900)
check("replay: Creator Partners' 16 Feb window (39 registrations) and Paid Social's 2 Feb window (26) do not count",
      (NUM[f"stop.cr.{EVENT_YEAR}-02-16.regs"]["value"], NUM[f"stop.cr.{EVENT_YEAR}-02-16.valid"]["value"], NUM[f"stop.ps.{EVENT_YEAR}-02-02.regs"]["value"], NUM[f"stop.ps.{EVENT_YEAR}-02-02.valid"]["value"]) == (39, 0, 26, 0))

# ---- 15 March facts
last_sun = max(d for d in SUNDAYS if d < RAISE_D); next_sun = last_sun + pd.Timedelta(days=7)
cr_over = [d for (d, _, _, _, v, ok) in readings["Creator Partners"] if d < RAISE_D and ok and v > STOP_LINE]
N("m15.cr_over_count", len(cr_over), "readings", "DERIVED", "Creator Partners weekly readings over the stop line before the budget raise: " + ", ".join(dmys(d) for d in cr_over))
N("m15.cr_over_dates", ", ".join(dmys(d) for d in cr_over), "text", "DERIVED", "dates of those readings")
N("m15.ps_last", R("Paid Social", last_sun.strftime("%m-%d")), "Rs per expected attendee", "DERIVED", f"Paid Social weekly reading on {last_sun.date()}, the last before the raise", rs(R("Paid Social", last_sun.strftime("%m-%d"))))
N("m15.ps_last_date", str(last_sun.date()), "date", "DERIVED", "last Sunday before the budget raise", dmy(last_sun))
N("m15.ps_next", R("Paid Social", next_sun.strftime("%m-%d")), "Rs per expected attendee", "DERIVED", f"Paid Social weekly reading on {next_sun.date()}", rs(R("Paid Social", next_sun.strftime("%m-%d"))))
sp15, n15 = window(["Paid Social"], RAISE_D)
N("m15.ps_today", sp15 / (n15 * show_rate_on(RAISE_D)), "Rs per expected attendee", "DERIVED", f"Paid Social trailing 28 days to the close of 15 March: {sp15:.0f} / ({n15} x {show_rate_on(RAISE_D):.4f})", rs(sp15 / (n15 * show_rate_on(RAISE_D))))
spent_from = int(dm[dm.d >= RAISE_D].marketing_spend_inr.sum())
spent_from_cold = int(dm[(dm.d >= RAISE_D) & dm.campaign_name.isin(COLD)].marketing_spend_inr.sum())
late_reg = reg[reg.d >= RAISE_D]
att_from, att_from_cold = int(late_reg.att.sum()), int(late_reg[late_reg.campaign_name.isin(COLD)].att.sum())
N("m15.spent_from", spent_from, "Rs", "DATA", "net spend dated on or after 15 March", rs(spent_from))
N("m15.spent_from_cold", spent_from_cold, "Rs", "DATA", "of which Paid Social + Creator Partners", rs(spent_from_cold))
N("m15.spent_share", spent_from_cold / spent_from, "ratio", "DERIVED", "m15.spent_from_cold / m15.spent_from", pct(spent_from_cold / spent_from))
N("m15.att_from", att_from, "people", "DATA", "attendees who registered on or after 15 March (an outcome, known only after the event)")
N("m15.att_from_cold", att_from_cold, "people", "DATA", "of which registered through Paid Social + Creator Partners")
N("m15.att_share", att_from_cold / att_from, "ratio", "DERIVED", "m15.att_from_cold / m15.att_from", pct(att_from_cold / att_from))
check("15 March: budget raised from Rs 2,40,000 to Rs 3,00,000 (+Rs 60,000)", (int(t0.marketing_budget_inr), int(t1.marketing_budget_inr), str(RAISE_D.date())) == (240000, 300000, f"{EVENT_YEAR}-03-15"))
check("15 March: Creator Partners over the stop line on three consecutive readings (23 Feb, 2 Mar, 9 Mar)", [str(d.date())[5:] for d in cr_over] == ["02-23", "03-02", "03-09"])
check("15 March: Paid Social last reading Rs 178 (9 March), next Rs 210 (16 March), 'today' value Rs 201", (rh(NUM["m15.ps_last"]["value"]), rh(NUM["m15.ps_next"]["value"]), rh(NUM["m15.ps_today"]["value"])) == (178, 210, 201))
check("15 March: of Rs 84,425 spent from that day, Rs 42,100 (49.9%) went to the two channels", (spent_from, spent_from_cold, rh(100 * spent_from_cold / spent_from, 1)) == (84425, 42100, 49.9))
check("governing thought: 'half of all money spent from that day' (share within half a point of 50%)", abs(spent_from_cold / spent_from - 0.5) < 0.005)
check("15 March: those two channels produced 161 of the 942 attendees who registered from that date (17.1%)", (att_from_cold, att_from, rh(100 * att_from_cold / att_from, 1)) == (161, 942, 17.1))

# show-rate footing of the bands next season
N("rule.next_show_effect_lo", 1 - SR1 / (BASE_T / rh(B["regs"])), "ratio", "DERIVED", "1 - tg.show_after / bf.plan_show: how much lower the same spend and registrations read at 82.0%", pct(1 - SR1 / (BASE_T / rh(B["regs"])), 0))
N("rule.next_show_effect_hi", 1 - SR0 / (BASE_T / rh(B["regs"])), "ratio", "DERIVED", "1 - tg.show_before / bf.plan_show", pct(1 - SR0 / (BASE_T / rh(B["regs"])), 0))
check("at next season's 82.0% the same readings are 16% to 22% lower", (rh(100 * NUM["rule.next_show_effect_lo"]["value"]), rh(100 * NUM["rule.next_show_effect_hi"]["value"])) == (16, 22))

# ----------------------------------------------------------------------------
# 9. release test for the second Rs 3 lakh
# ----------------------------------------------------------------------------
LINE_FACTOR = 1.17
STORED = {3: 135, 4: 123, 5: 113, 6: 103}            # fixed rows in the product's assumptions table, Rs per registration
PACE = {4: 0.22, 6: 0.41}
N("rel_test.factor", LINE_FACTOR, "ratio", "ASSUMPTION", "plan line = 2025 pooled cost per registration x this factor (= bf.cost_ratio, the base plan's own cost ratio)", f"{LINE_FACTOR:.2f}")
N("rel_test.factor_pct", LINE_FACTOR - 1, "ratio", "DERIVED", "rel_test.factor - 1", pct(LINE_FACTOR - 1, 0))
N("rel_test.checkpoint_a", 4, "season week", "ASSUMPTION", "first half released at the Sunday close of this week")
N("rel_test.checkpoint_b", 6, "season week", "ASSUMPTION", "second half released at the Sunday close of this week")
N("rel_test.half", BUDGET // 2, "Rs", "DERIVED", "plan.budget / 2", rs(BUDGET // 2))
check("release-test factor 1.17 = the base plan's own cost ratio", rh(COST_RATIO, 2) == LINE_FACTOR)
pool = {}
for wk, d in enumerate(SUNDAYS, start=1):
    sp, n = window(REL, d)
    cum = int((reg.d <= d).sum())
    pool[wk] = dict(d=d, spend=sp, regs=n, cpr=sp / n, exp=sp / (n * show_rate_on(d)), cum=cum)
    N(f"rel_test.wk{wk}.reading_att", pool[wk]["exp"], "Rs per expected attendee", "DERIVED",
      f"2025 pooled relationship channels, week {wk} (Sunday {d.date()}): Rs {sp:.0f} / ({n} registrations x {show_rate_on(d):.4f})", rs(pool[wk]["exp"]))
for wk in (3, 4, 5, 6):
    p = pool[wk]
    N(f"rel_test.wk{wk}.cpr25", p["cpr"], "Rs per registration", "DATA", f"2025 pooled relationship-channel spend / registrations in the 28 days to {p['d'].date()} ({p['spend']:.0f} / {p['regs']})", "Rs " + f1(p["cpr"]))
    N(f"rel_test.wk{wk}.line", STORED[wk], "Rs per registration", "ASSUMPTION", f"stored plan line for season week {wk} = rel_test.wk{wk}.cpr25 x 1.17 ({p['cpr'] * LINE_FACTOR:.2f}), fixed and not recomputed", rs(STORED[wk]))
    N(f"rel_test.wk{wk}.line_att25", STORED[wk] / SR0, "Rs per expected attendee", "DERIVED", f"stored line / the 2025 plan show rate of 64.3%", rs(STORED[wk] / SR0))
    N(f"rel_test.wk{wk}.line_att_next", STORED[wk] / (BASE_T / rh(B["regs"])), "Rs per expected attendee", "DERIVED", "stored line / next season's plan show rate of 82.0%", rs(STORED[wk] / (BASE_T / rh(B["regs"]))))
for wk in (4, 6):
    N(f"rel_test.pace{wk}", PACE[wk], "ratio", "ASSUMPTION", f"cumulative registrations needed at week {wk} as a share of the registration goal in force", pct(PACE[wk], 0))
    N(f"rel_test.pace{wk}.cum25", pool[wk]["cum"], "registrations", "DATA", f"2025 cumulative external registrations at the close of week {wk}")
    N(f"rel_test.pace{wk}.share25", pool[wk]["cum"] / t0.registration_goal, "ratio", "DERIVED", f"rel_test.pace{wk}.cum25 / tg.reg_goal_before (the goal in force that Sunday)", pct(pool[wk]["cum"] / t0.registration_goal))
flat_weeks = [wk for wk in pool if pool[wk]["exp"] <= SCALE_LINE]
flat_two = min(wk for wk in flat_weeks if wk - 1 in flat_weeks)
N("rel_test.flat_first", min(flat_weeks), "season week", "DERIVED", "first week in which the 2025 pooled reading was at or under a flat Rs 130 per expected attendee")
N("rel_test.flat_two", flat_two, "season week", "DERIVED", "first week in which a flat Rs 130 was met on two Sundays running")
rel_week = dm[dm.campaign_name.isin(REL)].assign(wk=lambda x: (x.d - FIRST_SPEND).dt.days // 7).groupby("wk").marketing_spend_inr.sum()
N("rel_test.peak_week", int(rel_week.max()), "Rs", "DATA", "2025 peak Monday-to-Sunday week of relationship-channel net spend", rs(rel_week.max()))
N("rel_test.weeks_left", 12 - 6, "weeks", "DERIVED", "season.weeks - rel_test.checkpoint_b")
check("release test: 2025 pooled cost per registration Rs 115.4, 105.0, 96.6, 88.2 (weeks 3 to 6)", [rh(pool[w]["cpr"], 1) for w in (3, 4, 5, 6)] == [115.4, 105.0, 96.6, 88.2])
check("release test: stored lines Rs 135, 123, 113, 103 = 2025 x 1.17, rounded", [rh(pool[w]["cpr"] * LINE_FACTOR) for w in (3, 4, 5, 6)] == [STORED[w] for w in (3, 4, 5, 6)])
check("release test: lines per expected attendee Rs 210, 191, 176, 160 at 64.3% and Rs 165, 150, 138, 126 at 82.0%",
      [rh(STORED[w] / SR0) for w in (3, 4, 5, 6)] == [210, 191, 176, 160] and [rh(STORED[w] / (BASE_T / rh(B["regs"]))) for w in (3, 4, 5, 6)] == [165, 150, 138, 126])
check("release test: 2025 pooled readings Rs 179, 163, 150, 137, 156, 133, 104, 86 (weeks 3 to 10)", [rh(pool[w]["exp"]) for w in range(3, 11)] == [179, 163, 150, 137, 156, 133, 104, 86])
check("release test: 2025 pace 625 and 1,174 of 2,800 = 22.3% and 41.9%", (pool[4]["cum"], pool[6]["cum"], rh(100 * pool[4]["cum"] / t0.registration_goal, 1), rh(100 * pool[6]["cum"] / t0.registration_goal, 1)) == (625, 1174, 22.3, 41.9))
check("release test: 2025 passes both checkpoints (cost on two Sundays running, and pace)",
      all(pool[w]["cpr"] <= STORED[w] and pool[w]["regs"] >= MIN_REGS for w in (3, 4, 5, 6)) and pool[4]["cum"] >= PACE[4] * t0.registration_goal and pool[6]["cum"] >= PACE[6] * t0.registration_goal)
check("release test: a flat Rs 130 line was first met in week 9 and on two Sundays running only in week 10", (min(flat_weeks), flat_two) == (9, 10))
check("release test: 2025 peak relationship week = Rs 13,875", int(rel_week.max()) == 13875)

# ----------------------------------------------------------------------------
# 10. leak ledger
# ----------------------------------------------------------------------------
noshow_conf = reg[(reg.final == "confirmed") & ~reg.att]
n_gate = int(noshow_conf.person_id.isin(lost).sum()); n_never = len(noshow_conf) - n_gate
n_canc = int((reg.final == "cancelled").sum())
N("leak.total", int((~reg.att).sum()), "registrations", "DATA", "registrants who did not attend")
N("leak.confirmed_noshow", len(noshow_conf), "registrations", "DATA", "confirmed and did not attend")
N("leak.never_arrived", n_never, "registrations", "DATA", "confirmed, no check-in record at all")
N("leak.never_arrived_cold", int(noshow_conf[~noshow_conf.person_id.isin(lost) & noshow_conf.campaign_name.isin(COLD)].shape[0]), "registrations", "DATA", "of leak.never_arrived: Paid Social + Creator Partners")
N("leak.at_gate", n_gate, "registrations", "DATA", "confirmed, reached the gate, denied or left unverified")
N("leak.cancelled", n_canc, "registrations", "DATA", "latest status cancelled")
N("leak.waitlisted", n_wait, "registrations", "DATA", "latest status waitlisted")
N("leak.interested", n_int, "registrations", "DATA", "latest status interested")
check("leak ledger: 875 = 515 + 60 + 183 + 88 + 29", (int((~reg.att).sum()), n_never, n_gate, n_canc, n_wait, n_int) == (875, 515, 60, 183, 88, 29) and n_never + n_gate + n_canc + n_wait + n_int == 875)
check("leak ledger: 575 confirmed no-shows; none of the 117 stuck registrations attended", len(noshow_conf) == 575 and NUM["stuck.attended"]["value"] == 0 and n_wait + n_int == 117)
check("leak ledger: registrations less the ledger = registered attendees", int(T.regs) - 875 == int(T.att))

# ----------------------------------------------------------------------------
# 11. sample sizes (two-proportion test, two-sided alpha 0.05, power 0.80)
# ----------------------------------------------------------------------------
ALPHA, POWER = 0.05, 0.80
za, zb = NormalDist().inv_cdf(1 - ALPHA / 2), NormalDist().inv_cdf(POWER)


def n_per_arm(p1, p2):
    pb = (p1 + p2) / 2
    return (za * math.sqrt(2 * pb * (1 - pb)) + zb * math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 / (p1 - p2) ** 2


N("pw.alpha", ALPHA, "probability", "ASSUMPTION", "two-sided significance level", "0.05")
N("pw.power", POWER, "probability", "ASSUMPTION", "power", "0.80")
for k, p1, p2 in (("big", 0.60, 0.75), ("small", 0.70, 0.75)):
    n = n_per_arm(p1, p2)
    N(f"pw.{k}.p1", p1, "ratio", "ASSUMPTION", "show rate in the lower arm of the worked example", pct(p1, 0))
    N(f"pw.{k}.p2", p2, "ratio", "ASSUMPTION", "show rate in the higher arm of the worked example", pct(p2, 0))
    N(f"pw.{k}.n_exact", math.ceil(n), "people per arm", "DERIVED", f"two-proportion z-test, pooled variance under the null, alpha {ALPHA} two-sided, power {POWER}: {n:.1f}")
    N(f"pw.{k}.n", rh(n, -1), "people per arm", "DERIVED", f"pw.{k}.n_exact to the nearest ten, stated as 'about'")
N("pw.small.both_arms", 2 * math.ceil(n_per_arm(0.70, 0.75)), "people", "DERIVED", "2 x pw.small.n_exact")
N("pw.small.share_of_confirmed", 2 * math.ceil(n_per_arm(0.70, 0.75)) / sum(B["ch_conf"].values()), "ratio", "DERIVED", "pw.small.both_arms / bf.confirmed: the share of all planned confirmed registrants a 5-point test would need",
  pct(2 * math.ceil(n_per_arm(0.70, 0.75)) / sum(B["ch_conf"].values()), 0))
check("sample size: about 150 per arm for 60% vs 75%, about 1,250 per arm for 70% vs 75%",
      (math.ceil(n_per_arm(0.60, 0.75)), math.ceil(n_per_arm(0.70, 0.75)), NUM["pw.big.n"]["value"], NUM["pw.small.n"]["value"]) == (152, 1251, 150, 1250),
      f"exact {n_per_arm(0.60, 0.75):.1f} and {n_per_arm(0.70, 0.75):.1f}")

# ----------------------------------------------------------------------------
# 12. thresholds per idea (slide 3) and benchmarks
# ----------------------------------------------------------------------------
for k, v, unit, d, disp in [
    ("thr.step", 10000, "Rs", "ESTIMATE. About the size of the reserve (Rs 10,200), so one scale step can be funded without cutting another line", rs(10000)),
    ("thr.stuck_days_interested", 5, "days", "an 'interested' registration older than this is stuck", "5"),
    ("thr.stuck_days_waitlisted", 4, "days", "a 'waitlisted' registration older than this is stuck", "4"),
    ("thr.stuck_escalate", 20, "registrations", "ESTIMATE. A sixth of the 117 registrations left unconfirmed over the whole 2025 season, piling up on one day", "20"),
    ("thr.stuck_target", 0, "registrations", "target: every registration resolved before the event (2025 left 117 unresolved)", "0"),
    ("thr.gate_hour", 0.02, "ratio", "ESTIMATE. Two thirds of 2025's 3.0% unresolved at the gate (60 of 1,985 arrivals)", "2%"),
    ("thr.gate_target", 0.005, "ratio", "ESTIMATE. A sixth of 2025's 3.0%", "0.5%"),
    ("thr.ref_scale", 0.045, "ratio", "weekly referral registrations per earlier registrant: scale at or above this (the best 2025 week)", "0.045"),
    ("thr.ref_stop", 0.025, "ratio", "weekly referral registrations per earlier registrant: stop the perk under this by week 6 (2025 ran at this level with no perk)", "0.025"),
    ("thr.ref_stop_week", 6, "season week", "week by which the referral rate must clear thr.ref_stop", "6"),
    ("thr.reply_scale", 0.60, "ratio", "ESTIMATE. No reply-rate history exists; 2025 nurture emails were opened 70.9% of the time and clicked 29.2%. A reply asks more than an open and less than a sign-up; 60% sits near the open rate", "60%"),
    ("thr.reply_stop", 0.40, "ratio", "ESTIMATE. 40% sits between the 2025 email open rate (70.9%) and click rate (29.2%); below it the prompt reaches too few to matter", "40%"),
    ("thr.optout", 0.05, "ratio", "ESTIMATE. 2025 nurture emails drew 229 opt-outs on 1,400 sends (16.4%) from people who had not registered; a message to registrants should draw far fewer, so stop at under a third of that, 5%", "5%"),
    ("thr.prompt_days", 3, "days", "ESTIMATE. Late enough to be remembered, early enough for a freed place to go to an unconfirmed registrant", "3"),
    ("thr.pilot_colleges", 10, "colleges", "pilot for idea 1: captains at this many colleges (named in candidate.json; chosen on national ranking and transport access; enrolment figures were not available)", "10"),
    ("thr.first_reading_week", 3, "season week", "earliest week a channel's 28-day window usually holds 50 registrations", "3"),
]:
    N(k, v, unit, "ASSUMPTION", d, disp)
check("referral thresholds sit inside the 2025 weekly range (0.017 to 0.045)", rh(min(ks), 3) == 0.017 and rh(max(ks), 3) == 0.045 and min(ks) < 0.025 < max(ks))
check("2025 gate unresolved rate = 3.0% (60 of 1,985 arrivals)", rh(100 * len(lost) / T.gate, 1) == 3.0 and int(T.gate) == 1985)

AISHE = "https://cdnbbsr.s3waas.gov.in/s392049debbe566ca5782a3045cf300a3c/uploads/2026/07/202607131602421770.pdf"
N("bm.ger_tn", 52.3, "gross enrolment ratio", "BENCHMARK", "Tamil Nadu higher-education gross enrolment ratio (18-23), AISHE 2023-24, as given in the benchmarks report; to be confirmed against the AISHE report: " + AISHE, "52.3")
N("bm.ger_india", 30.0, "gross enrolment ratio", "BENCHMARK", "All-India higher-education gross enrolment ratio (18-23), AISHE 2023-24, as given in the benchmarks report; to be confirmed against the AISHE report: " + AISHE, "30.0")
N("bm.aishe_edition", "AISHE 2023-24", "text", "BENCHMARK", "All India Survey on Higher Education 2023-24: " + AISHE, "AISHE 2023-24")
# top-down market size for Chennai: state enrolment (AISHE) scaled by Chennai's share of the state's population (Census 2011)
_tn_enrol = 3580000; _tn_pop = 72147030; _chn_district = 4646732; _chn_ua = 8653521
N("bm.tn_enrol", _tn_enrol, "students", "BENCHMARK", "Tamil Nadu higher-education enrolment, AISHE 2023-24: " + AISHE, "35.8 lakh")
N("bm.census_year", "Census 2011", "text", "BENCHMARK", "Census of India 2011: Tamil Nadu 72,147,030; Chennai district 4,646,732; Chennai urban agglomeration 8,653,521", "Census 2011")
N("bm.chn_share_lo", _chn_district / _tn_pop, "ratio", "BENCHMARK", "Chennai district population / Tamil Nadu population, Census 2011 = 4,646,732 / 72,147,030", "%.1f%%" % (100 * _chn_district / _tn_pop))
N("bm.chn_share_hi", _chn_ua / _tn_pop, "ratio", "BENCHMARK", "Chennai urban agglomeration population / Tamil Nadu population, Census 2011 = 8,653,521 / 72,147,030", "%.1f%%" % (100 * _chn_ua / _tn_pop))
_mk_lo = _tn_enrol * _chn_district / _tn_pop; _mk_hi = _tn_enrol * _chn_ua / _tn_pop
N("mk.students_lo", _mk_lo, "students", "ASSUMPTION", "bm.tn_enrol x bm.chn_share_lo; assumes Chennai holds students in proportion to population, which understates a city where colleges cluster", "%.1f lakh" % (_mk_lo / 1e5))
N("mk.students_hi", _mk_hi, "students", "ASSUMPTION", "bm.tn_enrol x bm.chn_share_hi; same assumption on the wider metropolitan area", "%.1f lakh" % (_mk_hi / 1e5))
N("mk.share_2025", 2050 / _mk_lo, "ratio", "DERIVED", "2025 verified attendees (2,050) / mk.students_lo", "%.1f%%" % (100 * 2050 / _mk_lo))
N("mk.share_t2", 4400 / _mk_lo, "ratio", "DERIVED", "second-tranche target (about 4,400) / mk.students_lo", "%.1f%%" % (100 * 4400 / _mk_lo))
N("bm.venue_crowd", 17000, "people", "BENCHMARK", "organiser-reported crowd at the KYN Live concert, YMCA Grounds, Nandanam, 29 March 2025: https://chennaivision.com/chennai-grooves-at-the-kyn-live-fusion-music-concert/", "17,000")
N("bm.sms_without", 0.678, "ratio", "BENCHMARK", "attendance without a text reminder, Cochrane review CD007458 (health appointments, 8 trials, 6,615 people): https://www.cochrane.org/evidence/CD007458_mobile-phone-messaging-reminders-attendance-healthcare-appointments", "67.8%")
N("bm.sms_with", 0.786, "ratio", "BENCHMARK", "attendance with a text reminder, same Cochrane review", "78.6%")
N("bm.plan_prompt", 0.04, "ratio", "BENCHMARK", "writing down a date and time raised follow-through by 4.0 points, Milkman et al., PNAS 2011, n = 3,272: https://pmc.ncbi.nlm.nih.gov/articles/PMC3127912", "4 points")
N("bm.pay_lo", 0.02, "ratio", "BENCHMARK", "paying registrants show up 2 to 4 points more than non-paying ones at the same event, PheedLoop Event Data Lab Report #06 (195 events): https://pheedloop.com/blog/event-data-lab-report-06", "2")
N("bm.pay_hi", 0.04, "ratio", "BENCHMARK", "upper end of the same range, PheedLoop Report #06", "4 points")
N("bm.insta_male", 0.69, "ratio", "BENCHMARK", "share of India's Instagram audience that is male, about 69%, Meta ad tools via NapoleonCat as given in the benchmarks report: https://napoleoncat.com/stats/instagram-users-in-india/", "about 69%")
N("bm.free_show", 0.72, "ratio", "BENCHMARK", "median show rate at free events (28% no-show), PheedLoop Event Data Lab Report #05, 1,070 events: https://pheedloop.com/blog/event-data-lab-report-5", "72%")

# ----------------------------------------------------------------------------
# output
# ----------------------------------------------------------------------------
print("=" * 100); print("MODEL OF RECORD - every figure used on the slides"); print("=" * 100)
for k, e in NUM.items():
    if k.startswith("stop.") and (k.endswith(".regs") or k.endswith(".valid")): continue
    v = e["value"]; vs = f"{v:.4f}" if isinstance(v, float) else str(v)
    print(f"{k:34s} {e['display']:>16s}  [{e['label']:10s}] {vs:>14s} {e['unit']:24s} | {e['derivation']}")

print("\nWEEKLY STOP-RULE READINGS, 2025 (Rs per expected attendee; * = window under 50 registrations, does not count)")
print("Sunday      " + "".join(f"{c[:20]:>22s}" for c in CH))
for i, d in enumerate(SUNDAYS):
    print(f"{d.date()}  " + "".join(f"{('-' if readings[c][i][4] is None else str(rh(readings[c][i][4]))) + ('' if readings[c][i][5] else '*'):>22s}" for c in CH))

lines = []
print("\n" + "=" * 100); print("CHECKS"); print("=" * 100)
for name, ok, detail in CHECKS:
    line = f"[{'PASS' if ok else 'FAIL'}] {name}" + (f"  ({detail})" if detail else "")
    lines.append(line); print(line)
n_fail = sum(1 for _, ok, _ in CHECKS if not ok)
summary = f"{len(CHECKS) - n_fail} of {len(CHECKS)} checks passed"
print("\n" + summary)
if n_fail:
    print("FAILED: deck_numbers.json was NOT written."); sys.exit(1)

N("idea.2.score_at_07", NUM["idea.2.base"]["value"] * 0.7, "score", "DERIVED", "idea 2's base attendees x 0.7, the weight it would get if its recovery rates were treated as extrapolated", "%d" % round(NUM["idea.2.base"]["value"] * 0.7))
_per_col = NUM["idea.1.base"]["value"] / NUM["thr.pilot_colleges"]["value"]
N("t2.colleges_equiv", NUM["t2.added"]["value"] / _per_col, "colleges", "DERIVED", "second-tranche added attendees / idea 1's base yield per pilot college (348 / 10): the colleges needed if all of it came through contingents", "about %d" % (5 * round(NUM["t2.added"]["value"] / _per_col / 5)))
N("idea.1.per_college", _per_col, "attendees", "DERIVED", "idea 1 base attendees / pilot colleges", "about %d" % round(_per_col))
# Every value that is not data gets a kind and a basis: ESTIMATE (reasoned from 2025 data or a benchmark) or CHOICE (a plan decision).
RELABEL = {
    "thr.stuck_target": ("CHOICE", "Every registration resolved before the event (2025 left 117 unresolved)"),
    "plan.budget": ("CHOICE", "Same total as 2025's revised budget (Rs 3,00,000), so the plan is judged on the same money"),
    "plan.cr.spend": ("CHOICE", "Creators keep about a quarter of their 2025 spend (Rs 59,000), under the weekly stop rule"),
    "bud.ps": ("CHOICE", "Paid Social capped at what it spent before 3 March 2025 (Rs 52,800), the week its results fell from Rs 222 to Rs 394 per attendee"),
    "bud.os": ("CHOICE", "Organic Search line; a small pool, topped up rather than scaled"),
    "bf.walkins": ("ESTIMATE", "Held at the 2025 count (125); nothing in the plan targets walk-ins"),
    "t2.cost": ("ESTIMATE", NUM["t2.cost"]["derivation"]),
    "t2.sens.stop.cost": ("ESTIMATE", "The stop line: above it the rule withdraws money, so no added attendee costs more"),
    "idea.1.evidence": ("CHOICE", "Ranking framework: 1.0 counted in the data, 0.7 extrapolated from an observed channel, 0.4 outside benchmark only"),
    "idea.2.evidence": ("CHOICE", "Ranking framework: 1.0 counted in the data, 0.7 extrapolated from an observed channel, 0.4 outside benchmark only"),
    "idea.4.evidence": ("CHOICE", "Ranking framework: 1.0 counted in the data, 0.7 extrapolated from an observed channel, 0.4 outside benchmark only"),
    "rel_test.factor": ("ESTIMATE", NUM["rel_test.factor"]["derivation"]),
    "rel_test.checkpoint_a": ("CHOICE", "A third of the 12-week season: early enough to place the money, late enough for 50-registration readings"),
    "rel_test.checkpoint_b": ("CHOICE", "Halfway through the season; the last point at which a half can still be spent"),
    "rel_test.pace4": ("ESTIMATE", "2025's own pace at week 4 (22.3% of the registration goal), rounded down"),
    "rel_test.pace6": ("ESTIMATE", "2025's own pace at week 6 (41.9% of the registration goal), rounded down"),
    "pw.big.p1": ("CHOICE", "Worked example for the sample-size note"), "pw.big.p2": ("CHOICE", "Worked example for the sample-size note"),
    "pw.small.p1": ("CHOICE", "Worked example for the sample-size note"), "pw.small.p2": ("CHOICE", "Worked example for the sample-size note"),
    "thr.ref_scale": ("ESTIMATE", NUM["thr.ref_scale"]["derivation"]), "thr.ref_stop": ("ESTIMATE", NUM["thr.ref_stop"]["derivation"]),
    "thr.ref_stop_week": ("ESTIMATE", "Week 6, the second release-test checkpoint"),
    "thr.pilot_colleges": ("CHOICE", NUM["thr.pilot_colleges"]["derivation"]),
    "thr.first_reading_week": ("ESTIMATE", NUM["thr.first_reading_week"]["derivation"] + " (2025 data)"),
    "as.pp_cold_base": ("BENCHMARK", "Writing down a date and time raised follow-through by 4.0 points (Milkman et al., PNAS 2011)"),
    "mk.students_lo": ("ESTIMATE", NUM["mk.students_lo"]["derivation"]), "mk.students_hi": ("ESTIMATE", NUM["mk.students_hi"]["derivation"]),
}
for _k, (_lab, _der) in RELABEL.items():
    if _k in NUM and NUM[_k]["label"] in ("ASSUMPTION", "ESTIMATE", "CHOICE", "BENCHMARK"):
        NUM[_k]["label"], NUM[_k]["derivation"] = _lab, _der
for _c in ("cp", "sr", "cg", "ca", "os", "ps", "cr"):
    _k = f"ch.{_c}.priority"
    if _k in NUM and NUM[_k]["label"] == "ASSUMPTION":
        NUM[_k]["label"], NUM[_k]["derivation"] = "CHOICE", "Ranked by 2025 cost per verified attendee and show rate, then by room to grow (reported reach left untapped)"
for _k in ("rel_test.wk3.line", "rel_test.wk4.line", "rel_test.wk5.line", "rel_test.wk6.line", "as.mult_stretch"):
    if NUM[_k]["label"] == "ASSUMPTION": NUM[_k]["label"] = "ESTIMATE"

doc = dict(meta=dict(source_workbook=os.path.basename(SRC), script="model_of_record.py", checks=summary,
                     note="Every slide figure is read from this file. Labels: DATA, BENCHMARK, ESTIMATE (reasoned, basis given), CHOICE (a plan decision), DERIVED, ASSUMPTION (not on the slides)."),
           numbers=NUM, checks=[dict(name=n, passed=ok, detail=d) for n, ok, d in CHECKS])
with open(os.path.join(OUT, "deck_numbers.json"), "w") as f:
    json.dump(doc, f, indent=1, ensure_ascii=False)
with open(os.path.join(OUT, "model_checks.txt"), "w") as f:
    f.write("\n".join(lines) + "\n\n" + summary + "\n")
print(f"wrote {os.path.join(OUT, 'deck_numbers.json')} ({len(NUM)} figures) and model_checks.txt")
