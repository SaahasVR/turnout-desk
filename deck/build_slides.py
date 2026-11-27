#!/usr/bin/env python3
"""build_slides.py - builds the three-slide PDF (16:9) from deck_numbers.json.

Usage:  python3 build_slides.py            (run model_of_record.py first)

No figure is typed in this file. Every number on a slide is a {key} placeholder
filled from deck_numbers.json; lint() stops the build if a digit is typed into
slide text. The candidate's name comes from candidate.json; while it holds the
placeholder, the output is DRAFT_Turnout_Desk_3_slides.pdf and no final PDF is written.

Also writes slide_keys.json (which figure appears on which slide), CHECKS.md and SLIDE_NOTES.md (from SLIDE_NOTES.template.md).
"""
import io, json, os, re, sys
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates
from matplotlib import font_manager
from datetime import datetime
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, Table, TableStyle
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_RIGHT, TA_CENTER, TA_LEFT

HERE = os.path.dirname(os.path.abspath(__file__))
DOC = json.load(open(os.path.join(HERE, "deck_numbers.json")))
NUM = DOC["numbers"]
CJ = json.load(open(os.path.join(HERE, "candidate.json")))
CAND = CJ["name"].strip()
PILOT = [str(x).strip() for x in CJ.get("pilot_colleges", [])]
assert len(PILOT) == NUM["thr.pilot_colleges"]["value"], "candidate.json pilot_colleges must list as many colleges as thr.pilot_colleges in the model"
# free text from candidate.json, used as {@name} in slide text (names, never figures)
VENUE = (CJ.get("venue") or CJ.get("host_campus") or "").strip()
VNOTE = (CJ.get("venue_note") or "").strip()
CTEXT = {"venue": (VENUE + (" (" + VNOTE + ")" if VNOTE else "")) if VENUE else "a Chennai venue still to be chosen",
         "venue_short": VENUE or "a Chennai venue still to be chosen", "pilot_colleges": "; ".join(PILOT)}
PLACEHOLDER = "NAME TO BE CONFIRMED"
IS_DRAFT = (CAND == PLACEHOLDER or not CAND)
FINAL = os.path.join(HERE, "Turnout_Desk_3_slides.pdf")
DRAFT = os.path.join(HERE, "DRAFT_Turnout_Desk_3_slides.pdf")

# ---------------------------------------------------------------- page, type, colour
W, H = 960.0, 540.0            # 13.33 x 7.5 in, 16:9
M = 30.0
CW = W - 2 * M
FD = "/usr/share/fonts/truetype/liberation/"
for name, f in (("LS", "LiberationSans-Regular"), ("LS-B", "LiberationSans-Bold"), ("LS-I", "LiberationSans-Italic"), ("LS-BI", "LiberationSans-BoldItalic")):
    pdfmetrics.registerFont(TTFont(name, FD + f + ".ttf"))
    font_manager.fontManager.addfont(FD + f + ".ttf")
pdfmetrics.registerFontFamily("LS", normal="LS", bold="LS-B", italic="LS-I", boldItalic="LS-BI")
plt.rcParams["font.family"] = "Liberation Sans"
plt.rcParams["pdf.fonttype"] = 42

INK, GREY, LIGHT, RULE = HexColor("#000000"), HexColor("#5c5c5c"), HexColor("#9a9a9a"), HexColor("#c9c9c9")
NAVY = HexColor("#072972")
BLUE = HexColor("#0f5bff")   # RISA brand blue
C_PS, C_CR, C_REL = "#000000", "#0f5bff", "#bfcfee"


def st(size, lead=None, font="LS", color=INK, align=TA_LEFT, **kw):
    return ParagraphStyle("s", fontName=font, fontSize=size, leading=lead or size * 1.2, textColor=color, alignment=align, **kw)


S_TITLE = st(19.5, 22.5, "LS-B", INK)
S_KICK = st(9, 11, color=GREY)
S_NAME = st(10, 12, "LS-B", align=TA_RIGHT)
S_BODY = st(10.4, 12.8)
S_SMALL = st(9, 10.9)
S_SMALLG = st(9, 10.9, color=HexColor("#3d3d3d"))
S_CELL = st(9.2, 11)
S_CELLR = st(9.2, 11, align=TA_RIGHT)
S_CELLC = st(9.2, 11, align=TA_CENTER)
S_HEAD = st(9, 10.6, "LS-B", GREY)
S_HEADR = st(9, 10.6, "LS-B", GREY, align=TA_RIGHT)
S_HEADC = st(9, 10.6, "LS-B", GREY, align=TA_CENTER)
S_BIG = st(25, 27, "LS-B", BLUE)
S_BIG3 = st(25, 23, "LS-B", BLUE)
S_MID = st(12, 14, "LS-B", INK)
S_BIGS = st(18, 21, "LS-B", BLUE)
S_SEC = st(9.5, 11.5, "LS-B", NAVY)

# ---------------------------------------------------------------- templating: numbers only from the JSON
SLIDE = 1
USED = {1: [], 2: [], 3: []}


def lint(s):
    bare = re.sub(r"\{[^}]+\}", "", re.sub(r"<[^>]+>", "", s))
    if re.search(r"\d", bare):
        raise SystemExit("A figure is typed into slide text (use a {key} from deck_numbers.json): " + s)


def fill(s):
    lint(s)

    def sub(m):
        k = m.group(1)
        if k.startswith("@"): return CTEXT[k[1:]].replace("&", "&amp;")
        if k not in NUM: raise SystemExit("unknown key in slide text: " + k)
        if k not in USED[SLIDE]: USED[SLIDE].append(k)
        return str(NUM[k]["display"]).replace("Rs ", "Rs ").replace(" lakh", " lakh").replace(" points", " points")
    return re.sub(r"\{([^}]+)\}", sub, s)


def val(k):
    if k not in USED[SLIDE]: USED[SLIDE].append(k)
    return NUM[k]["value"]


def P(s, style=S_CELL): return Paragraph(fill(s), style)


def para(c, s, x, ytop, w, style=S_BODY):
    p = P(s, style); _, h = p.wrap(w, 1000); p.drawOn(c, x, ytop - h); return h


def table(c, rows, widths, x, ytop, head=1, extra=(), pad=(3, 3), valign="TOP", lines=True):
    t = Table(rows, colWidths=widths)
    cmds = [("VALIGN", (0, 0), (-1, -1), valign), ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ("TOPPADDING", (0, 0), (-1, -1), pad[0]), ("BOTTOMPADDING", (0, 0), (-1, -1), pad[1]),
            ("LEFTPADDING", (0, 0), (0, -1), 0)]
    if head: cmds += [("LINEBELOW", (0, head - 1), (-1, head - 1), 0.9, INK), ("VALIGN", (0, 0), (-1, head - 1), "BOTTOM")]
    if lines: cmds += [("LINEBELOW", (0, head), (-1, -2), 0.4, RULE)]
    cmds += [("LINEBELOW", (0, -1), (-1, -1), 0.9, INK)]
    t.setStyle(TableStyle(cmds + list(extra)))
    _, h = t.wrap(sum(widths), 1000); t.drawOn(c, x, ytop - h); return h


def header(c, title, kicker, name=None):
    para(c, kicker, M, H - 13, CW * 0.7, S_KICK)
    if name is not None:
        p = Paragraph(name, S_NAME); _, h = p.wrap(CW * 0.3, 100); p.drawOn(c, W - M - CW * 0.3, H - 12.5 - h + 1)
    h = para(c, title, M, H - 27, CW, S_TITLE)
    assert h <= 2 * S_TITLE.leading + 1, "title runs past two lines"
    y = H - 27 - h - 5
    c.setStrokeColor(BLUE); c.setLineWidth(1.2); c.line(M, y, W - M, y)
    return y - 7


def footer(c, s, y_top_min):
    p = P(s, S_SMALLG); _, h = p.wrap(CW, 1000)
    y = 20 + h
    c.setStrokeColor(RULE); c.setLineWidth(0.5); c.line(M, y + 3, W - M, y + 3)
    p.drawOn(c, M, 20)
    if y + 3 > y_top_min + 0.5:
        print(f"  WARNING slide {SLIDE}: content reaches {y_top_min:.0f} pt, footer starts at {y + 3:.0f} pt (overlap of {y + 3 - y_top_min:.0f} pt)")
    else:
        print(f"  slide {SLIDE}: {y_top_min - y - 3:.0f} pt free above the footer")


CH = [("cp", "clubs"), ("sr", "friends"), ("cg", "members"), ("ca", "peers"), ("os", "searchers"), ("ps", "cold audience"), ("cr", "followers")]


# ================================================================ SLIDE 1
def slide1(c):
    global SLIDE; SLIDE = 1
    y = header(c,
               "On the same {plan.budget} we commit to {base.att} verified attendees (+{base.uplift}) and stretch to about {stretch.att} (+{stretch.uplift}); "
               "a second {plan.budget_lakh}, released only by rule, could reach about {t2.att}.",
               "How high can we aim? Attendee growth for the next edition of the two-day festival in the data, held in Chennai",
               name=CAND)
    # governing thought
    h = para(c, "Last year's budget rose by {tg.raise} to {tg.budget_after} on {tg.raise_date} ({f25.spend} was spent). Half of the money spent from that day went to the two "
                "channels where only one in two registrants turned up, against at least three in four everywhere else. This year each channel's money is released weekly, "
                "only while its cost per expected attendee stays under a published line.",
             M + 8, y, CW - 8, S_BODY)
    c.setStrokeColor(BLUE); c.setLineWidth(2); c.line(M + 1, y - 1, M + 1, y - h + 1)
    y -= h + 5

    # ladder: the main exhibit
    hd = [P("Target", S_HEAD), P("Verified attendees", S_HEAD), P("Money", S_HEADR), P("Cost each", S_HEADR), P("How the number is built", S_HEAD),
          P("What must be true (ESTIMATE, with basis)", S_HEAD), P("People on day one", S_HEADR)]
    r1 = [P("<b>Base</b>, committed"),
          [P("{base.att}", S_BIG), P("{f25.att} in {y.event_year} (DATA)", st(9, 12, color=GREY))],
          P("{plan.budget}", S_CELLR), P("{base.cpa}", S_CELLR),
          P("<b>{br.start} − {br.print.cuts} + {br.print.rel} + {br.print.leak} = {base.att}</b><br/>"
            "−{br.print.cuts} from capping Paid Social and ending Creator flat fees; +{br.print.rel} from the five channels outside cold reach after overlap; "
            "+{br.print.leak} from the gate desk, unconfirmed registrations, the prompt and follow-up calls."),
          P("Added spend in those channels costs {as.mult_base} its {y.event_year} rate, about {rule.scale_line} (the dearest channel was {ch.ca.cpa}); {as.overlap_base} overlap as a guard; "
            "{as.gate_base} of gate losses recovered (all {gate.lost_pending} unverified, a third of {gate.lost_denied} denied); {as.stuck_base} of unconfirmed registrations "
            "(four in five of the {stuck.waitlisted} waitlisted)."),
          P("about {d1.base}", S_CELLR)]
    r2 = [P("<b>Stretch</b>, same money"),
          P("about {stretch.att}", S_BIGS),
          P("{plan.budget}", S_CELLR), P("{stretch.cpa}", S_CELLR),
          P("<b>{base.att} + {st.gap_plain} = about {stretch.att}</b><br/>"
            "Those five channels {st.part.rel}, crew test {st.part.bounty}, prompt {st.part.rsvp}, unconfirmed {st.part.stuck}, follow-up {st.part.warm}, gate {st.part.gate}."),
          P("Added spend holds its {y.event_year} rate, {as.overlap_stretch} overlap, {as.gate_stretch} of losses recovered; the prompt adds about three quarters "
            "of the reminder gain in clinic trials (BENCHMARK); the crew test budget is fully used."),
          P("about {d1.stretch}", S_CELLR)]
    r3 = [P("<b>Second {plan.budget_lakh}</b>, only if earned; not committed"),
          P("up to about {t2.att}", S_MID),
          P("{plan.budget_double}", S_CELLR), P("{t2.cost} per added attendee", S_CELLR),
          P("<b>{base.att} + {plan.budget} / {t2.cost} = {t2.line}</b><br/>"
            "{t2.sens.lo.cost} to {t2.sens.stop.cost} per added attendee gives {t2.sens.lo.att} to {t2.sens.stop.att}."),
          P("Release test passes at weeks {rel_test.checkpoint_a} and {rel_test.checkpoint_b} (slide three); the five channels absorb {t2.spend_multiple} their "
            "{y.event_year} spend. If it fails, nothing above {plan.budget} is spent."),
          P("about {d1.t2}", S_CELLR)]
    wl = [88, 116, 58, 56, 268, 256, 58]
    h = table(c, [hd, r1, r2, r3], wl, M, y, pad=(3.3, 3.3))
    y -= h + 5
    h = para(c, "Capacity. Proposed venue (CHOICE): {@venue}, where an organiser reported over {bm.venue_crowd} at a concert in March {y.event_year} (BENCHMARK). This plan needs room for about {d1.base} to {d1.stretch} people on day one "
                "and {pk.base} to {pk.stretch} arrivals in the busiest hour, so the ground is not the constraint. Hire is outside the marketing budget.", M, y, CW, S_SMALLG)
    y -= h + 7

    # funnel rows (left) and audience table (right)
    lw = 448; gap = 16; rw = CW - lw - gap
    para(c, "Funnel: reach to registrations to attendees ({y.event_year} is DATA)", M, y, lw, S_SEC)
    para(c, "Audiences, sized by {y.event_year} reported reach and people identified (DATA)", M + lw + gap, y, rw, S_SEC)
    y2 = y - 12
    fh = [P("", S_HEAD), P("Reach", S_HEADR), P("Sessions", S_HEADR), P("Form starts", S_HEADR), P("Registered", S_HEADR),
          P("Confirmed", S_HEADR), P("Attended", S_HEADR), P("Walk-<br/>ins", S_HEADR), P("Verified", S_HEADR)]
    f1 = [P("<b>{y.event_year}</b>"), P("{f25.reach_lakh}", S_CELLR), P("{f25.sessions}", S_CELLR), P("{f25.starts}", S_CELLR), P("{f25.regs}", S_CELLR),
          P("{f25.confirmed}", S_CELLR), P("{f25.att_reg} ({f25.show_per_reg})", S_CELLR), P("{f25.walkins}", S_CELLR), P("<b>{f25.att}</b>", S_CELLR)]
    f2 = [P("<b>Base plan</b>"), P("{bf.reach_lakh}*", S_CELLR), P("{bf.sessions}*", S_CELLR), P("{bf.starts}*", S_CELLR), P("{bf.regs}", S_CELLR),
          P("n/a", S_CELLR), P("{bf.reg_att} ({bf.show})", S_CELLR), P("{bf.walkins}", S_CELLR), P("<b>{base.att}</b>", S_CELLR)]
    hf = table(c, [fh, f1, f2], [50, 50, 48, 38, 58, 54, 68, 40, 42], M, y2, pad=(2.6, 2.6))
    hn = para(c, "{y.event_year}: {f25.sess_per_reach} of reach became a session, {f25.reg_per_sess} of sessions a registration, {f25.show_per_reg} of registrations an attendee. "
                 "* Extrapolated at {y.event_year} ratios. The plan moves registrations to where people turn up: {bf.rel_reg_share} from the five channels outside cold reach, against {f25.rel_reg_share}.",
              M, y2 - hf - 3, lw, S_SMALLG)
    y_left = y2 - hf - 3 - hn

    ah = [P("Channel (audience)", S_HEAD), P("Reach", S_HEADR), P("People identified", S_HEADR), P("Registered", S_HEADR), P("Show rate", S_HEADR), P("Cost each", S_HEADR), P("Priority", S_HEAD)]
    rows = [ah]
    for s, desc in CH:
        rows.append([P("<b>{ch.%s.name}</b> (%s)" % (s, desc)), P("{ch.%s.reach_k}" % s, S_CELLR), P("{ch.%s.identified}" % s, S_CELLR), P("{ch.%s.regs}" % s, S_CELLR),
                     P("{ch.%s.show}" % s, S_CELLR), P("{ch.%s.cpa}" % s, S_CELLR), P("{ch.%s.priority}" % s)])
    ha = table(c, rows, [138, 46, 50, 58, 40, 44, rw - 376], M + lw + gap, y2, pad=(1.5, 1.5))
    hn = para(c, "Reach is summed over days, not unique people; the release test measures how far each audience extends.", M + lw + gap, y2 - ha - 3, rw, S_SMALLG)
    y_right = y2 - ha - 3 - hn
    hc = para(c, "<b>Why Chennai, and the size of the market.</b> Tamil Nadu enrols {bm.tn_enrol} higher-education students, a gross enrolment ratio of {bm.ger_tn} against {bm.ger_india} "
                 "for India ({bm.aishe_edition}). Chennai holds {bm.chn_share_lo} to {bm.chn_share_hi} of the state's people ({bm.census_year}), so about {mk.students_lo} to {mk.students_hi} students "
                 "(ESTIMATE by population share). {y.event_year} drew {mk.share_2025} of the lower figure and the highest target here needs {mk.share_t2}: the limit is budget and show-up, "
                 "not the number of students. I am based here and can check colleges and venue first-hand.", M, y_left - 5, lw, S_SMALL)
    y_left -= 5 + hc
    footer(c, "{cost.per_verified} per verified attendee = {f25.spend} / {f25.att} (all attendees, including {f25.walkins} walk-ins); {cost.per_campaign} per campaign-attributed attendee = {f25.spend} / {f25.att_reg}. "
              "DATA: the {y.event_year} workbook. ESTIMATE: a reasoned figure, its basis given in the table; the full working is in the README.", min(y_left, y_right))


# ================================================================ SLIDE 2
def slide2(c):
    global SLIDE; SLIDE = 2
    y = header(c,
               "We back college contingents ({idea.1.base} attendees) and leaving nobody in limbo ({idea.2.base}) first, test two ideas small, "
               "and fund all five with {plan.freed} moved out of cold reach.",
               "Where will we place our bets? Five ideas, ranked, on one {plan.budget} budget")
    hd = [P("", S_HEAD), P("Idea", S_HEAD), P("Why it works", S_HEAD), P("Attendees added<br/>base / stretch", S_HEADR), P("Budget", S_HEADR),
          P("When and who", S_HEAD), P("Test", S_HEAD), P("Number to watch", S_HEAD)]
    ideas = [
        ("<b>College contingents</b>, captains paid per verified check-in",
         "College Partnerships: {ch.cp.show} show up, at {ch.cp.cpa} each (DATA)",
         "{bud.idea.1}<br/><font color='#5f5f5f'>three channel lines</font>",
         "Pilot with captains at {thr.pilot_colleges} colleges; partnerships lead",
         "Colleges offered captains in two random waves",
         "Cost per expected attendee, {rule.scale_line} or under"),
        ("<b>Nobody left in limbo</b>: chase unconfirmed registrations, staff a gate desk, call interested non-registrants",
         "{stuck.total} never confirmed; {gate.lost} lost at the gate (DATA)",
         "{bud.idea.2}<br/><font color='#5f5f5f'>incl. {plan.reserve} reserve</font>",
         "From week one; desk on event days; registration lead",
         "Before and after against {y.event_year}; calls to a random half",
         "Unconfirmed registrations, {thr.stuck_target} a week before; unresolved at gate under {thr.gate_target}"),
        ("<b>Bring-two-friends link</b> at confirmation, both rewards paid on the friend's check-in",
         "Referrals are the cheapest channel: {ch.sr.cpa} each, {ch.sr.show} show up (DATA)",
         "{bud.idea.3}",
         "From week two; referrals lead",
         "The ask shown to a random half at confirmation",
         "Referrals per earlier registrant each week, {thr.ref_scale} or more"),
        ("<b>Commit-to-come prompt</b> {thr.prompt_days} days before: which day, what time, with whom",
         "Text reminders lifted attendance from {bm.sms_without} to {bm.sms_with} in clinic trials (BENCHMARK)",
         "{bud.idea.4}",
         "Sent {thr.prompt_days} days before; registration lead",
         "Against a random group that is not prompted",
         "Reply rate, {thr.reply_scale} or more; show-up gap on event day"),
        ("<b>Compete as a crew</b>: open-stage slots for dance, music, quiz and gaming crews; the lead earns {as.bounty_price} per verified arrival",
         "A new reason to attend: performing, with supporters in tow (ESTIMATE: crews of {as.crew_size}, the usual college-fest group size)",
         "{bud.idea.5}<br/><font color='#5f5f5f'>capped test</font>",
         "Slots fixed with programming before launch; crews from non-pilot colleges",
         "Offered to a random half of clubs; check-ins compared with the other half",
         "Crews registered by week {thr.crew_week}; people confirmed per crew"),
    ]
    rows = [hd]
    for i, (a, b, bud, when, test, watch) in enumerate(ideas, start=1):
        rows.append([Paragraph(f"<b>{i}</b>", S_CELL), P(a), P(b), P("<font color='#0f5bff' size='11'><b>{idea.%d.base}</b></font> / {idea.%d.stretch}" % (i, i), S_CELLR), P(bud, S_CELLR), P(when), P(test), P(watch)])
    g = "<font color='#5f5f5f'>%s</font>"
    rows.append([P(""), P(g % "Also funded: Organic Search top-up"), P(g % "{ch.os.cpa} each; small pool (DATA)"),
                 P(g % "{idea.organic.base} / {idea.organic.stretch}", S_CELLR), P(g % "{bud.os}", S_CELLR), P(""), P(""), P("")])
    rows.append([P(""), P(g % "Reduced: Paid Social capped, creators cut"), P(g % "{ps.late_cpa} and {ch.cr.cpa} per attendee (DATA)"),
                 P(g % "−{idea.cuts.base} / −{idea.cuts.base}", S_CELLR), P(g % "{bud.reduced}<br/>{bud.ps} + {plan.cr.spend}", S_CELLR), P(""), P(""), P("")])
    rows.append([P(""), P("<b>Total</b>"), P("{f25.att} in {y.event_year}"), P("<b>{base.att}</b> / about {stretch.att}", S_CELLR), P("<b>{plan.budget}</b>", S_CELLR),
                 P("<font color='#5f5f5f'>Check: {f25.att} − {idea.cuts.base} + {idea.1.base_plain} + {idea.2.base_plain} + {idea.3.base_plain} + {idea.4.base_plain} + {idea.5.base_plain} + {idea.organic.base_plain} = {idea.check_rounded} "
                   "from rounded lines; {base.att} before rounding.</font>"), P(""), P("")])
    wl = [14, 166, 146, 92, 96, 114, 128, 144]
    n = len(rows)
    h = table(c, rows, wl, M, y, pad=(3, 3),
              extra=[("SPAN", (5, n - 1), (7, n - 1)), ("LINEABOVE", (0, n - 1), (-1, n - 1), 0.9, INK), ("LINEBELOW", (0, 5), (-1, 5), 0.9, INK),
                     ("BACKGROUND", (0, 1), (-1, 2), HexColor("#edf3ff"))])
    y -= h + 8
    lw = (CW - 18) / 2
    h1 = para(c, "<b>How the ideas are ranked.</b> Attendees added after overlap, times strength of evidence ({idea.2.evidence} counted in the data, {idea.1.evidence} extrapolated "
                 "from an observed channel, {idea.4.evidence} outside benchmark only). Base scores: {idea.1.score}, {idea.2.score}, {idea.3.score}, {idea.4.score}, {idea.5.score}. "
                 "Idea five has no {y.event_year} data, so it counts as zero in the base and its loss is capped; its {idea.5.stretch} is stretch only.", M, y, lw, S_SMALL)
    h1 += 5 + para(c, "<b>Overlap, dependencies, risk.</b> {as.overlap_base} of what ideas one and three add is removed, because the same students are reached twice; idea three grows with idea one. "
                      "The data has no college field, so the contingent effect is inferred from the channel gap and the pilot tests it. "
                      "If referral and college registrations rise by less than {attr.half_gain} in the two weeks after the cap (half of {y.event_year}'s rise, {attr.pre} to {attr.post}), the cap is revisited. "
                      "Idea five needs stage slots, a programming decision; {plan.test_line} buys {as.crews} crews at most, and each check-in pays out once.", M, y - h1 - 5, lw, S_SMALL)
    h2 = para(c, "<b>Double down:</b> ideas one and two (shaded). <b>Test small:</b> ideas four and five. <b>Rejected:</b> "
                 "more cold Paid Social and flat-fee creators ({ps.late_cpa} and {ch.cr.cpa} per attendee); "
                 "scoring people on engagement (brochure downloaders show up only {eng.bro_within_gap} more within a channel); "
                 "more email before registration ({eng.nurture_yes} show-up against {eng.nurture_no} without); "
                 "a deposit for everyone (payers show up only {bm.pay_lo} to {bm.pay_hi} more; BENCHMARK).", M + lw + 18, y, lw, S_SMALL)
    h2 += 5 + para(c, "<b>Pilot colleges for idea one</b>: {@pilot_colleges}.", M + lw + 18, y - h2 - 5, lw, S_SMALL)
    y -= max(h1, h2)
    footer(c, "DATA: the {y.event_year} workbook. CHOICE: budget split and evidence weights. ESTIMATE: stretch figures, basis on slide one and in the README. "
              "BENCHMARK: Cochrane review of text reminders; PheedLoop event reports.", y)


# ================================================================ SLIDE 3
CHART = dict(x=M, w=470, h=174)        # box in points; top set at draw time


def slide3(c):
    global SLIDE; SLIDE = 3
    y = header(c,
               "Replayed on {y.event_year}, one weekly rule would have frozen {stop.frozen_net} in the two weakest channels, "
               "and every idea now carries its own scale, change and stop line.",
               "How will we know what is working? One weekly rule, replayed on last year, and one line per idea")
    CHART["top"] = y
    para(c, "Cost per expected attendee over the last {rule.window_weeks} weeks, read every Sunday, {y.event_year} (Rs)", CHART["x"], y, CHART["w"], S_SEC)
    ycap = y - CHART["h"] + 25
    para(c, "Rule would have frozen {stop.frozen_net} (net of {stop.frozen_credits} later credits). "
            "Dotted: after the stop. Cost per expected attendee = spend / (registrations × planned show-up rate); a reading needs {rule.min_regs} registrations.",
         CHART["x"], ycap, CHART["w"], S_SMALLG)
    rx = M + CHART["w"] + 16; rw = W - M - rx
    yy = y
    yy -= para(c, "What the replay shows", rx, yy, rw, S_SEC) + 1
    yy -= para(c, "Creator Partners stops on {stop.cr.fired} with {stop.cr.unspent} unspent, Paid Social on {stop.ps.fired} with {stop.ps.unspent}; none of the other five channels stops. "
                  "From {tg.raise_date}, {m15.spent_from_cold} of the {m15.spent_from} spent ({m15.spent_share}) went to these two channels, for {m15.att_from_cold} of the "
                  "{m15.att_from} attendees who registered from then ({m15.att_share}; known only after the event). "
                  "<b>Limit:</b> the replay proves the stop side only. Paid Social read {m15.ps_last} on {m15.ps_last_date}, under the stop line, and "
                  "{stop.frozen_after_raise} of the frozen money falls after {tg.raise_date}.", rx, yy, rw, S_SMALL) + 5
    yy -= para(c, "Release test for the second {plan.budget_lakh}", rx, yy, rw, S_SEC) + 1
    yy -= para(c, "Two halves of {rel_test.half}, at the Sunday close of weeks {rel_test.checkpoint_a} and {rel_test.checkpoint_b} of a {season.weeks}-week season; "
                  "a half not released then is never released. <b>Cost:</b> the other five channels pooled, cost per registration over the last {rule.window_weeks} weeks at or under "
                  "its season line two Sundays running: {rel_test.wk3.line}, {rel_test.wk4.line}; then {rel_test.wk5.line}, {rel_test.wk6.line} "
                  "({y.event_year}: {rel_test.wk3.cpr25}, {rel_test.wk4.cpr25}, {rel_test.wk5.cpr25}, {rel_test.wk6.cpr25}). "
                  "<b>Pace:</b> {rel_test.pace4} of the registration goal by week {rel_test.checkpoint_a}, {rel_test.pace6} by week {rel_test.checkpoint_b}. "
                  "<font color='#5f5f5f'>The line is {y.event_year} × {rel_test.factor}: the test is whether the new season stays within {rel_test.factor_pct} of {y.event_year}'s cost at the same week, and on pace.</font>", rx, yy, rw, S_SMALL)
    y = min(y - CHART["h"] - 6, yy - 4)

    T = st(9, 10.3)
    hd = [P("Idea", S_HEAD), P("Critical variable; biggest risk", S_HEAD), P("Early signal", S_HEAD), P("Scale if / change if / stop if", S_HEAD), P("Action (scale / change / stop)", S_HEAD), P("Readable when", S_HEAD)]
    R = "{rule.scale_line}"; X = "{rule.stop_line}"
    rows = [hd,
        [P("<b>College contingents</b>", T),
         P("Cost of the added spend (plan: {idea.1.cost_lo} to {idea.1.cost_hi} per attendee). Risk: captains recruit sign-ups who do not attend.", T),
         P("Weekly cost per expected attendee; confirmed members per captain (show-up proxy)", T),
         P("<font color='#1b6b3a'><b>Scale</b></font> at or under " + R + " twice running. <font color='#8a5a00'><b>Change</b></font> between " + R + " and " + X + ". <font color='#b3261e'><b>Stop</b></font> over " + X + " two Sundays running.", T),
         P("Release the next {thr.step} / move money to the strongest channel / freeze added spend.", T),
         P("Cost: from about week {thr.first_reading_week}. Show-up: event day.", T)],
        [P("<b>Nobody left in limbo</b>", T),
         P("Unconfirmed registrations; unresolved gate scans. Risk: the fix is dropped under event-day pressure.", T),
         P("Unconfirmed count daily; unresolved scans hourly", T),
         P("Never stopped. <font color='#8a5a00'><b>Change</b></font> if over {thr.stuck_escalate} are unconfirmed on any day, or over {thr.gate_hour} of arrivals are unresolved in an hour ({y.event_year}: {gate.unresolved_rate}).", T),
         P("Escalate the same day; open a second desk within the hour.", T),
         P("Count: daily from week one. Gate: event days.", T)],
        [P("<b>Bring-two-friends link</b>", T),
         P("Weekly referral registrations per earlier registrant ({y.event_year}: {ref.k_min} to {ref.k_max}). Risk: friends who do not come.", T),
         P("That weekly rate; share of registrants who share", T),
         P("<font color='#1b6b3a'><b>Scale</b></font> at {thr.ref_scale} or more for two weeks. <font color='#8a5a00'><b>Change</b></font> between {thr.ref_stop} and {thr.ref_scale}. <font color='#b3261e'><b>Stop</b></font> the reward under {thr.ref_stop} by week {thr.ref_stop_week}.", T),
         P("Ask at every confirmation / new reward or wording / keep the link, move the reward money.", T),
         P("Rate: weekly from about week {thr.first_reading_week}. Show-up: event day.", T)],
        [P("<b>Commit-to-come prompt</b>", T),
         P("Show-up gap, prompted against not prompted. Risk: the message annoys committed registrants.", T),
         P("Reply rate {thr.prompt_days} days before, by channel", T),
         P("<font color='#1b6b3a'><b>Scale</b></font> at {thr.reply_scale} replies or more. <font color='#8a5a00'><b>Change</b></font> between {thr.reply_stop} and {thr.reply_scale}. <font color='#b3261e'><b>Stop</b></font> under {thr.reply_stop}, or opt-outs over {thr.optout}.", T),
         P("Keep for everyone / one simpler reminder / use replies as information only.", T),
         P("Replies: {thr.prompt_days} days before. Gap: event day.", T)],
        [P("<b>Compete as a crew</b>", T),
         P("Whether crews bring people who would not have come: check-ins from offered against hold-out clubs. Risk: performers come anyway.", T),
         P("Crews registered by week {thr.crew_week}; people confirmed per crew", T),
         P("<font color='#1b6b3a'><b>Scale</b></font> at {thr.crew_scale} or more crews by week {thr.crew_week} (two thirds of the ceiling), {thr.crew_conf} or more confirmed each. <font color='#8a5a00'><b>Change</b></font> between {thr.crew_stop} and {thr.crew_scale} crews. <font color='#b3261e'><b>Stop</b></font> under {thr.crew_stop}.", T),
         P("Open slots to more clubs, keeping the hold-out half / change formats or slot times / money returns to the reserve.", T),
         P("Crews: weekly from week two. Whether additional: event day.", T)],
    ]
    h = table(c, rows, [96, 200, 128, 212, 160, 104], M, y, pad=(2.2, 2.2))
    y -= h + 8
    h = para(c, "<b>In the product.</b> Diagnose shows every weekly reading and the release test; Execute holds each decision's task; the AI analyst answers from live data and proposes the task.",
             M, y, CW, S_SMALL)
    y -= h + 3
    footer(c, "Sample sizes: about {pw.big.n} people per arm detects {pw.big.p1} against {pw.big.p2} show-up; {pw.small.p1} against {pw.small.p2} needs about {pw.small.n} per arm, more than the plan has, "
              "so those ideas are judged on the early signal. ESTIMATES, set from {y.event_year}: {rule.scale_line} is {as.mult_base} the other five channels' cost; {rule.stop_line} sits under Paid Social's {ch.ps.cpa}; "
              "reply lines bracket the email open ({eng.email_open}) and click ({eng.email_click}) rates; the opt-out line is under a third of the {eng.optout_rate} email opt-out rate. "
              "The rule reads each channel's blended cost; its flat lines are not validated and may be strict on early-season spend.", y)


def chart_page():
    """the slide-3 chart as a transparent full-page PDF, merged onto page 3 (stays vector)."""
    global SLIDE; SLIDE = 3
    fig = plt.figure(figsize=(W / 72, H / 72))
    fig.patch.set_alpha(0)
    top = CHART["top"] - 14; bottom = CHART["top"] - CHART["h"] + 25 + 18
    ax = fig.add_axes([(CHART["x"] + 30) / W, bottom / H, (CHART["w"] - 34) / W, (top - bottom) / H])
    ax.patch.set_alpha(0)
    yr = val("y.event_year")
    sundays = sorted({k.split(".")[2] for k in NUM if re.match(r"stop\.[a-z]+\.\d{4}-\d\d-\d\d$", k)})

    def series(slug):
        xs, ys = [], []
        for d in sundays:
            if val(f"stop.{slug}.{d}.valid"):
                xs.append(datetime.strptime(d, "%Y-%m-%d")); ys.append(val(f"stop.{slug}.{d}"))
        return xs, ys

    for slug in ("ca", "cp", "cg", "sr", "os"):
        xs, ys = series(slug); ax.plot(xs, ys, color=C_REL, lw=1.1, zorder=2)
    stop_line, scale_line = val("rule.stop_line"), val("rule.scale_line")
    x0 = datetime.strptime(sundays[0], "%Y-%m-%d"); x1 = datetime.strptime(sundays[-1], "%Y-%m-%d")
    for v, lab in ((stop_line, fill("{rule.stop_line}: stop")), (scale_line, fill("{rule.scale_line}: scale")), ):
        ax.plot([x0, x1], [v, v], color="#1b1b1b", lw=0.8, ls=(0, (4, 3)), zorder=1)
        ax.text(mdates.date2num(x1) + 1.5, v, lab, fontsize=9, color="#1b1b1b", va="center", ha="left")
    for slug, col, name in (("ps", C_PS, fill("{ch.ps.name}")), ("cr", C_CR, fill("{ch.cr.name}"))):
        xs, ys = series(slug)
        fired = datetime.strptime(val(f"stop.{slug}.fired"), "%Y-%m-%d")
        k = xs.index(fired)
        ax.plot(xs[:k + 1], ys[:k + 1], color=col, lw=2.2, marker="o", ms=3.6, zorder=4)
        ax.plot(xs[k:], ys[k:], color=col, lw=1.4, ls=(0, (2, 2)), zorder=3)
        ax.plot([fired], [ys[k]], marker="o", ms=7.5, mfc="white", mec=col, mew=2, zorder=5)
        ax.text(mdates.date2num(xs[0]) - 1.2, ys[0] + (9 if slug == "cr" else 6), name, color=col, fontsize=9.5, fontweight="bold", ha="right" if slug == "cr" else "left", va="bottom")
        CHART[slug] = (fired, ys[k])
    ax.text(mdates.date2num(x1) + 1.5, 62, "other five\nchannels", color="#6f6f6f", fontsize=9, ha="left", va="center", linespacing=1.05)
    # the three labels
    f, yv = CHART["cr"]
    ax.annotate(fill("{stop.cr.fired_short}: Creators stopped"), xy=(f, yv), xytext=(mdates.date2num(f) - 4, 412), fontsize=9.5, fontweight="bold", color=C_CR, ha="center", va="bottom",
                arrowprops=dict(arrowstyle="-", color=C_CR, lw=0.8, shrinkB=5))
    f, yv = CHART["ps"]
    ax.annotate(fill("{stop.ps.fired_short}: Paid Social stopped"), xy=(f, yv), xytext=(mdates.date2num(f) + 3, 384), fontsize=9.5, fontweight="bold", color=C_PS, ha="center", va="bottom",
                arrowprops=dict(arrowstyle="-", color=C_PS, lw=0.8, shrinkB=5))
    rd = datetime.strptime(val("tg.raise_date"), "%Y-%m-%d")
    ax.axvline(rd, color="#1b1b1b", lw=0.9, zorder=1)
    ax.text(mdates.date2num(rd) + 0.8, 436, fill("{tg.raise_date_short}: budget raised"), fontsize=9.5, fontweight="bold", color="#1b1b1b", ha="left", va="bottom")
    ax.set_ylim(0, 478); ax.set_xlim(mdates.date2num(x0) + 5, mdates.date2num(x1) + 17)
    ax.set_xticks([datetime.strptime(d, "%Y-%m-%d") for d in sundays[1::2]])
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%-d %b"))
    ax.tick_params(labelsize=9, length=3, color="#5f5f5f", labelcolor="#3a3a3a")
    for s in ("top", "right"): ax.spines[s].set_visible(False)
    for s in ("left", "bottom"): ax.spines[s].set_color("#5f5f5f"); ax.spines[s].set_linewidth(0.7)
    buf = io.BytesIO(); fig.savefig(buf, format="pdf", transparent=True); plt.close(fig); buf.seek(0)
    return buf


# ================================================================ build
def build():
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(W, H), initialFontName="LS")
    c.setTitle("Turnout Desk: growth strategy, three slides"); c.setAuthor(CAND)
    for fn in (slide1, slide2, slide3):
        fn(c)
        c.setFont("LS", 8); c.setFillColor(HexColor("#3d3d3d")); c.drawRightString(W - M, 6, str(SLIDE)); c.drawString(M, 6, "RISA Labs Growth APM Assignment | Challenge A: attendee growth | Live product: "); c.setFillColor(BLUE); c.drawString(M + c.stringWidth("RISA Labs Growth APM Assignment | Challenge A: attendee growth | Live product: ", "LS", 8), 6, CJ["product_url"]); _lab = "RISA Labs Growth APM Assignment | Challenge A: attendee growth | Live product: "; _x0 = M + c.stringWidth(_lab, "LS", 8); c.linkURL("https://" + CJ["product_url"], (_x0, 4, _x0 + c.stringWidth(CJ["product_url"], "LS", 8), 14), relative=0)
        if IS_DRAFT:
            c.setFont("LS-B", 9); c.setFillColor(HexColor("#b00020")); c.drawString(M, 5, "DRAFT: candidate name not confirmed")
        c.showPage()
    c.save(); buf.seek(0)
    base = PdfReader(buf); over = PdfReader(chart_page())
    out = PdfWriter()
    for i, page in enumerate(base.pages):
        if i == 2: page.merge_page(over.pages[0])
        out.add_page(page)
    assert len(out.pages) == 3, "the deck must be exactly three slides"
    target = DRAFT if IS_DRAFT else FINAL
    out.add_metadata({"/Title": "Turnout Desk: attendee growth plan, three slides", "/Author": CAND})
    with open(target, "wb") as f: out.write(f)
    if IS_DRAFT:
        print("\n*** WARNING: candidate.json still holds the placeholder name. No final PDF was produced.")
        print("*** Wrote " + target + ". Put the real name in candidate.json and run this script again.")
        if os.path.exists(FINAL): print("*** NOTE: an older " + FINAL + " exists and was NOT refreshed.")
    else:
        if os.path.exists(DRAFT): os.remove(DRAFT)
        print("wrote " + target)
    json.dump({str(k): v for k, v in USED.items()}, open(os.path.join(HERE, "slide_keys.json"), "w"), indent=1)
    write_checks(target)
    write_notes()


def write_checks(target):
    L = ["# CHECKS", "", "Generated by build_slides.py; do not edit by hand. Regenerate with:", "",
         "    python3 -I model_of_record.py <Attendee_Dataset.xlsx>", "    python3 build_slides.py", "",
         "## 1. Output of the model's assertions", "",
         "model_of_record.py exits non-zero and writes nothing if any of these fails.", "", "```",
         open(os.path.join(HERE, "model_checks.txt")).read().rstrip(), "```", "",
         "## 2. Every figure on the slides, with its value in deck_numbers.json", "",
         "The slide code holds no typed figure: build_slides.py stops if a digit appears in slide text outside a `{key}` placeholder. "
         "The chart on slide 3 is drawn from the `stop.<channel>.<Sunday>` readings listed at the end.", "",
         "PDF built: `" + os.path.basename(target) + "`" + (" (DRAFT: candidate name is still the placeholder)" if IS_DRAFT else ""), ""]
    for sl in (1, 2, 3):
        L += [f"### Slide {sl}", "", "| On the slide | Key | Value in deck_numbers.json | Unit | Label | Derivation |", "|---|---|---|---|---|---|"]
        for k in USED[sl]:
            if re.match(r"stop\.[a-z]+\.\d{4}-\d\d-\d\d", k): continue
            e = NUM[k]; v = e["value"]
            vs = f"{v:.4f}" if isinstance(v, float) else str(v)
            L.append(f"| {e['display']} | `{k}` | {vs} | {e['unit']} | {e['label']} | {e['derivation'].replace('|', '/')} |")
        L.append("")
    L += ["### Slide 3 chart: weekly readings plotted (Rs per expected attendee; only readings with 50 or more registrations in the window are drawn)", "",
          "| Sunday | " + " | ".join(NUM[f"ch.{s}.name"]["value"] for s, _ in CH) + " |", "|---|" + "---|" * len(CH)]
    sundays = sorted({k.split(".")[2] for k in NUM if re.match(r"stop\.[a-z]+\.\d{4}-\d\d-\d\d$", k)})
    for d in sundays:
        cells = []
        for s, _ in CH:
            v = NUM[f"stop.{s}.{d}"]["value"]; ok = NUM[f"stop.{s}.{d}.valid"]["value"]
            cells.append("-" if v is None else (f"{v:.1f}" if ok else f"({v:.1f}, not counted)"))
        L.append(f"| {d} | " + " | ".join(cells) + " |")
    L.append("")
    open(os.path.join(HERE, "CHECKS.md"), "w").write("\n".join(L))
    print("wrote slide_keys.json and CHECKS.md")


def write_notes():
    """SLIDE_NOTES.md from the template: the same {key} placeholders as the slides, plus one table of assumptions per slide."""
    tpl = open(os.path.join(HERE, "SLIDE_NOTES.template.md")).read()

    def sub(m):
        k = m.group(1)
        if k.startswith("@"): return CTEXT[k[1:]]
        if k not in NUM: raise SystemExit("unknown key in SLIDE_NOTES.template.md: " + k)
        return str(NUM[k]["display"])
    out = re.sub(r"\{([^}\s]+)\}", sub, tpl)
    for sl in (1, 2, 3):
        rows = ["| Shown as | Label | What it is | Key |", "|---|---|---|---|"]
        for k in USED[sl]:
            e = NUM[k]
            extrap = e["derivation"].startswith("EXTRAPOLATED")
            if e["label"] in ("ASSUMPTION", "BENCHMARK", "ESTIMATE", "CHOICE") or extrap:
                if e["unit"] == "text" and e["label"] in ("ASSUMPTION", "CHOICE"): continue
                rows.append(f"| {e['display']} | {e['label'] + (' (extrapolated)' if extrap else '')} | {e['derivation'].replace('|', '/')} | `{k}` |")
        out = out.replace(f"<<ASSUMPTIONS {sl}>>", "\n".join(rows))
    open(os.path.join(HERE, "SLIDE_NOTES.md"), "w").write(out)
    print("wrote SLIDE_NOTES.md")


if __name__ == "__main__":
    build()
