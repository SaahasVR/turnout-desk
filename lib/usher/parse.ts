// Reads a question: campaign mentions (with everyday aliases), dates and ranges, numbers the user typed, clauses,
// and which measures from the catalogue are meant. Pure functions; no database access.
import { addDays, findDates, findMonths, findNumbers } from './format.ts';

export interface CampaignLite { campaignId: string; campaignName: string; channel: string; owner: string | null }

/** Everyday words for each channel, keyed by the channel field in the campaigns table. */
const CHANNEL_ALIASES: Record<string, string[]> = {
  ambassadors: ['campus ambassadors?', 'ambassadors?', 'campus reps?', 'student reps?', 'peer representatives?'],
  paid_social: ['paid social', 'paid ads?', 'social ads?', 'paid media', 'paid channel', 'facebook', 'instagram', 'meta ads?'],
  creators: ['creator partners?', 'creators?', 'influencers?', 'influencer channel', 'creator channel'],
  college_partners: ['college partnerships?', 'college partners?', 'college tie-?ups?', 'college clubs', 'partnerships channel'],
  referrals: ['student referrals?', 'referrals?', 'refer-a-friend', 'invite-a-friend(?: scheme)?', 'invite a friend(?: scheme)?', 'bring-a-friend', 'bring a friend', 'friend scheme', 'word of mouth'],
  organic: ['organic search', 'organic', 'seo', 'google search', 'search channel'],
  community: ['community groups?', 'communities', 'community channel', 'interest groups?', 'whatsapp groups?'],
};

export interface Entities { text: string; ids: string[] }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces every campaign mention with a token like @@C03@@ and returns the ids in order of appearance. */
export function tagCampaigns(text: string, campaigns: CampaignLite[]): Entities {
  const patterns: { re: string; id: string; len: number }[] = [];
  for (const c of campaigns) {
    patterns.push({ re: esc(c.campaignName), id: c.campaignId, len: c.campaignName.length + 100 });
    patterns.push({ re: `\\b${esc(c.campaignId)}\\b`, id: c.campaignId, len: 50 });
    for (const a of CHANNEL_ALIASES[c.channel] ?? []) patterns.push({ re: `\\b${a}\\b`, id: c.campaignId, len: a.length });
  }
  patterns.sort((a, b) => b.len - a.len);
  let out = text;
  for (const p of patterns) out = out.replace(new RegExp(`(?<![@\\w])${p.re}(?![@\\w])`, 'gi'), `@@${p.id}@@`);
  out = out.replace(/@@(C\d+)@@(?:'s)?\s*(?:,|and|&|\+|plus|as well as)\s*(?:the\s+)?(?=@@C\d+@@)/gi, '@@$1@@+');
  out = out.replace(/@@(C\d+)@@(?:\s+(?:channel|campaign|scheme|programme|program))?/gi, '@@$1@@');
  const ids: string[] = [];
  for (const m of out.matchAll(/@@(C\d+)@@/g)) if (!ids.includes(m[1])) ids.push(m[1]);
  return { text: out, ids };
}

export const idsIn = (s: string): string[] => {
  const ids: string[] = [];
  for (const m of s.matchAll(/@@(C\d+)@@/g)) if (!ids.includes(m[1])) ids.push(m[1]);
  return ids;
};
export const stripCampaignTokens = (s: string): string => s.replace(/@@C\d+@@\+?/g, ' ');

export interface DateParse {
  text: string;
  asOf: string | null;
  from: string | null;
  to: string | null;
  due: string | null;
  /** "before the budget was raised" and the like, resolved by the caller from the targets versions. */
  budgetChangeRef: 'before' | 'on' | 'since' | null;
  /** Relative shift for follow-ups: days to move the previous window. */
  shiftDays: number | null;
  dates: string[];
}

const mondayOf = (iso: string): string => {
  const d = new Date(iso + 'T00:00:00Z');
  const dow = (d.getUTCDay() + 6) % 7;
  return addDays(iso, -dow);
};

const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
export const wordOrNumber = (s: string): number | null => (/^\d+$/.test(s) ? Number(s) : WORD_NUM[s.toLowerCase()] ?? null);

/** Dates and ranges in a question. viewDate = the date being viewed (for "last week" and the default year). */
export function parseDates(input: string, viewDate: string): DateParse {
  const year = Number(viewDate.slice(0, 4));
  const r: DateParse = { text: input, asOf: null, from: null, to: null, due: null, budgetChangeRef: null, shiftDays: null, dates: [] };
  const hits = findDates(input, year);
  let text = input;
  // replace from the end so offsets stay valid
  const tokens: { token: string; iso: string }[] = [];
  [...hits].reverse().forEach((h, k) => {
    const i = hits.length - 1 - k;
    text = text.slice(0, h.start) + `##D${i}##` + text.slice(h.end);
    tokens[i] = { token: `##D${i}##`, iso: h.iso };
  });
  r.dates = tokens.map((t) => t.iso);
  const D = (i: number | string) => tokens[Number(i)].iso;
  let m: RegExpExecArray | null;
  const used = new Set<number>();
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    while ((m = re.exec(text))) fn(m);
  };
  take(/\b(?:due|deadline)(?:\s+(?:on|by|date))?(?:\s+of)?\s*:?\s*##D(\d+)##/gi, (x) => { r.due = D(x[1]); used.add(Number(x[1])); });
  take(/\b(?:between|from)\s+##D(\d+)##\s*(?:and|to|until|till|through|-|–)\s*##D(\d+)##/gi, (x) => { r.from = D(x[1]); r.to = D(x[2]); used.add(Number(x[1])); used.add(Number(x[2])); });
  take(/##D(\d+)##\s*(?:to|until|till|through|-|–)\s*##D(\d+)##/gi, (x) => { if (!used.has(Number(x[1]))) { r.from = D(x[1]); r.to = D(x[2]); used.add(Number(x[1])); used.add(Number(x[2])); } });
  take(/\b(?:from|since|starting|beginning|after)(?:\s+(?:the|on))?\s+##D(\d+)##/gi, (x) => { if (!used.has(Number(x[1]))) { r.from = /after/i.test(x[0]) ? addDays(D(x[1]), 1) : D(x[1]); used.add(Number(x[1])); } });
  take(/##D(\d+)##\s+(?:onwards?|on\b|and (?:after|later)|forward)/gi, (x) => { if (!used.has(Number(x[1]))) { r.from = D(x[1]); used.add(Number(x[1])); } });
  take(/\bbefore\s+##D(\d+)##/gi, (x) => { if (!used.has(Number(x[1]))) { r.asOf = addDays(D(x[1]), -1); used.add(Number(x[1])); } });
  tokens.forEach((t, i) => { if (!used.has(i) && r.asOf == null) { r.asOf = t.iso; used.add(i); } });

  if (!r.from && !r.to) {
    const months = findMonths(text.replace(/##D\d+##/g, ' '), year);
    if (months.length === 1 && /\b(in|during|for|of|month of)\s+$/i.test(text.replace(/##D\d+##/g, ' ').slice(0, months[0].start))) { r.from = months[0].from; r.to = months[0].to; }
    else if (months.length === 2) { r.from = months[0].from; r.to = months[1].to; }
  }
  const base = r.asOf ?? viewDate;
  if (!r.from && !r.to) {
    if ((m = /\b(?:last|past|previous|trailing)\s+(\d+|one|two|three|four|five|six|seven|eight)\s+(day|week|month)s?\b/i.exec(text))) {
      const n = wordOrNumber(m[1]) ?? 1;
      const days = m[2].toLowerCase() === 'day' ? n : m[2].toLowerCase() === 'week' ? 7 * n : 30 * n;
      r.from = addDays(base, -days + 1); r.to = base;
    } else if (/\b(last|previous) week\b/i.test(text)) { const mon = mondayOf(base); r.from = addDays(mon, -7); r.to = addDays(mon, -1); }
    else if (/\bthis week\b/i.test(text)) { r.from = mondayOf(base); r.to = base; }
    else if (/\b(last|previous) month\b/i.test(text)) {
      const d = new Date(base + 'T00:00:00Z');
      const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
      const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0));
      r.from = first.toISOString().slice(0, 10); r.to = last.toISOString().slice(0, 10);
    }
  }
  if (/\bbefore (the )?(budget|goals?|targets?|plan) (was|were|went|got)? ?(raised|increased|revised|changed|bumped|up|lifted)|\bbefore the (budget )?(raise|increase|revision|bump)|\bunder the (launch|old|original|first) plan\b/i.test(text)) r.budgetChangeRef = 'before';
  else if (/\b(since|after|from) (the )?(budget|goals?|targets?|plan) (was|were|went|got)? ?(raised|increased|revised|changed|bumped|up)|\b(since|after) the (budget )?(raise|increase|revision)/i.test(text)) r.budgetChangeRef = 'since';
  else if (/\b(when|the day|on the day) (the )?(budget|goals?|targets?|plan) (was|were|went|got)? ?(raised|increased|revised|changed|bumped|up)/i.test(text)) r.budgetChangeRef = 'on';

  if ((m = /\b(?:the\s+)?(week|day|month|fortnight)\s+(before|earlier|prior|previous|after|later)\b|\b(?:a|one|the)\s+(week|day|month|fortnight)\s+(before|earlier|prior|ago|after|later)\b|\b(previous|prior|following|next)\s+(week|day|month)\b/i.exec(text))) {
    const unit = (m[1] ?? m[3] ?? m[6]).toLowerCase();
    const dir = (m[2] ?? m[4] ?? m[5]).toLowerCase();
    const n = unit === 'day' ? 1 : unit === 'week' ? 7 : unit === 'fortnight' ? 14 : 30;
    r.shiftDays = /after|later|following|next/.test(dir) ? n : -n;
  }
  r.text = text;
  return r;
}

/** Numbers the user typed (dates removed first). "Rs 60,000", "3 lakh", "20k" are scaled. */
export function userNumbers(textWithDateTokens: string): number[] {
  const clean = textWithDateTokens.replace(/##D\d+##/g, ' ').replace(/@@C\d+@@/g, ' ');
  const out: number[] = [];
  for (const h of findNumbers(clean)) {
    out.push(h.value);
    if (h.scale !== 1) out.push(h.value * h.scale);
    if (h.percent) out.push(h.value / 100);
  }
  return out;
}

/** The first amount of money in the text (after "Rs", "₹", "INR", or with lakh / k), else the largest number of 1,000 or more. */
export function findAmount(textWithDateTokens: string): number | null {
  const clean = textWithDateTokens.replace(/##D\d+##/g, ' ').replace(/@@C\d+@@/g, ' ');
  const hits = findNumbers(clean);
  for (const h of hits) {
    const before = clean.slice(Math.max(0, h.start - 6), h.start).toLowerCase();
    if (/(rs\.?|₹|inr)\s*$/.test(before) || h.scale !== 1) return h.value * h.scale;
  }
  const big = hits.map((h) => h.value).filter((v) => v >= 1000);
  return big.length ? Math.max(...big) : null;
}

/** Splits into clauses at commas, semicolons, question marks and "and" (campaign lists and date ranges stay whole). */
export function splitClauses(text: string): string[] {
  const parts = text
    .replace(/\s+/g, ' ')
    .split(/\s*(?:,(?!\d)|[;?!]|\.(?=\s|$)|\band\b(?!\s+(?:then\s+|also\s+)?(?:actually|really|eventually)\s+(?:came|come|attended|showed up|turned up|made it)\b)|\bplus\b|\bthen\b)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const INTRO = /^(out of|of the|of all|of everyone|for|among|amongst|with|in total|overall|as of|as at|if|given|since|from|during|in|on|at|by|before|after|today|right now|so far|now|altogether|there)\b/i;
  const out: string[] = [];
  let carry = '';
  parts.forEach((p, i) => {
    const intro = INTRO.test(p);
    if (intro && i < parts.length - 1 && i === 0) { carry = p + ' '; return; }
    if (intro && out.length) { out[out.length - 1] += ' ' + p; return; }
    out.push(carry + p);
    carry = '';
  });
  if (carry) out.push(carry.trim());
  return out;
}

// ---------- measures ----------
const REG = "registrations?|registrants?|sign-?ups?|signed up|signing up|registered|rsvps?";
const ATT = "attend(?:ed|ees?|ance|ing)?|show(?:ed|n|ing)? up|turn(?:ed|ing)? up|turnout|walk(?:ed|ing)? (?:in )?through the (?:gate|door)|through the (?:door|gate)s?|got in|bodies|at the venue|headcount|footfall|made it|came to the (?:event|festival|fest)|in the door|verified (?:people|visitors)";
const RATE = "fraction|share|percent(?:age)?|proportion|ratio|rate|out of|%|turning|convert(?:ing|ed|s)?(?: into)?|into";

interface MeasurePattern { key: string; re: RegExp }
/** Ordered: the first pattern to match a span claims it. Keys are measure keys in the catalogue, or 'attended' (resolved by scope). */
const MEASURE_PATTERNS: MeasurePattern[] = [
  // "registered through X and actually came" asks for registrants who attended, not registrations (fresh-question miss, 27 Nov)
  { key: 'attended', re: /\bregistered\b[^,;?]{0,60}\band (?:then |also )?(?:actually |really |eventually )?(?:came|come|attended|showed up|turned up|made it)\b/i },
  // "what share of attendees came from X": attendees, with the share asked for (second fresh batch, 27 Nov)
  { key: 'attended', re: /\b(?:share|percent(?:age)?|proportion|fraction) of (?:the |all )?(?:attendees|visitors|people who (?:came|attended))\b/i },
  // step-to-step drops named in words ("from registration to confirmation") (blind review, 27 Nov)
  { key: 'confirm_rate', re: /\bregist\w*\s+(?:to|into|and)\s+confirm\w*/i },
  { key: 'show_rate_confirmed', re: /\bconfirm\w*\s+(?:to|into|and)\s+(?:attend\w*|show\w*|turn\w* up|came)/i },
  { key: 'show_rate', re: /\bregist\w*\s+(?:to|into)\s+(?:attend\w*|show\w*|turn\w* up)/i },
  { key: 'cost_per_expected_attendee', re: /(?:cost|spend|rs|rupees) per expected (?:attendee|visitor)|per expected attendee/i },
  { key: 'cost_per_registration', re: new RegExp(`(?:cost|spend|spent|pay(?:ing)?|paid|price|rupees|rs|cheaper|cheapest|dearer|dearest|costlier|costliest|pricier|priciest|(?:more |less |most |least )?expensive)\\b[^,;?]{0,25}\\b(?:per|for each|for every|an?|each) (?:${REG})|\\bcpr\\b|each (?:${REG}) cost|cost of (?:an?|each|one) (?:${REG})`, 'i') },
  { key: 'cost_per_attendee', re: new RegExp(`(?:cost|spend|spent|pay(?:ing)?|paid|price|rupees|rs|cheaper|cheapest|dearer|dearest|costlier|costliest|pricier|priciest|(?:more |less |most |least )?expensive)\\b[^,;?]{0,25}\\b(?:per|for each|for every|an?|each) (?:verified |actual |real )?(?:attendee|head|person|visitor|arrival|body|show-?up)|\\bper head\\b|\\bcac\\b|\\bcpa\\b|each (?:verified |actual )?(?:attendee|visitor|person|head) cost|cost of (?:an?|each|one) (?:verified )?(?:attendee|visitor)|acquisition cost|cost per (?:${ATT})`, 'i') },
  { key: 'show_rate_confirmed', re: /show-?(?: |-)?up rate (?:of|for|among) (?:the )?confirmed|confirmed (?:registrants?|registrations?|people|sign-?ups?|ones)?[^,;?]{0,30}(?:show(?:ed)? up|attend(?:ed)?|turn(?:ed)? up|came|come|made it)/i },
  { key: 'show_rate', re: new RegExp(`show(?:-| )?up rates?|\\bshow-up\\b|show rates?|turn-?out rates?|attendance rates?|no-?show rates?|(?:${RATE})\\b[^,;?]{0,60}(?:${REG})[^,;?]{0,60}(?:${ATT})|(?:${REG})[^,;?]{0,60}(?:${RATE})[^,;?]{0,60}(?:${ATT})|(?:${RATE})\\b[^,;?]{0,60}(?:${ATT})`, 'i') },
  { key: 'confirm_rate', re: /confirm(?:ation)? rates?|(?:share|fraction|percent(?:age)?|proportion)[^,;?]{0,40}confirmed/i },
  { key: 'cancel_rate', re: /cancel(?:lation)? rates?|(?:share|fraction|percent(?:age)?|proportion)[^,;?]{0,40}cancel/i },
  { key: 'ctr', re: /\bctr\b|click-?(?: |-)?through(?: rates?)?/i },
  { key: 'session_to_start', re: /sessions?[- ]to[- ](?:registration[- ])?starts?|sessions that start/i },
  { key: 'start_to_registration', re: /starts?[- ]to[- ]registrations?|form completion|completion rate|starts that (?:become|turn into)/i },
  { key: 'expected_attendees', re: /expected (?:attendees?|visitors?|turnout)/i },
  { key: 'reported_reach', re: /\breach(?:ed)?\b/i },
  { key: 'impressions', re: /impressions?/i },
  { key: 'clicks', re: /\bclicks?\b/i },
  { key: 'sessions', re: /\bsessions?\b|landing[- ]page (?:visits?|traffic|views?)|site (?:visits?|traffic)|web traffic/i },
  { key: 'registration_starts', re: /registration starts?|started (?:a |the )?registration|form starts?/i },
  { key: 'walk_in_attendees', re: /walk-?ins?\b/i },
  { key: 'both_days', re: /(?:on |for )?both days|came twice/i },
  { key: 'attendee_days', re: /attendee[- ]days|person[- ]days/i },
  { key: 'interactions:brochure_download', re: /brochures?(?: downloads?)?/i },
  { key: 'interactions:nurture_email_opened', re: /(?:nurture )?emails? (?:were )?opened|opened (?:the |a )?(?:nurture )?emails?|email opens?/i },
  { key: 'interactions:nurture_email_clicked', re: /(?:nurture )?emails? (?:were )?clicked|email clicks?/i },
  { key: 'interactions:nurture_email_sent', re: /nurture(?: emails?)?|emails? (?:were |did we )?sen[dt]|emails?/i },
  { key: 'interactions:opted_out', re: /opt(?:ed)?[- ]outs?|unsubscrib\w*/i },
  { key: 'interactions:event_question_submitted', re: /questions? (?:asked|submitted)|asked (?:a )?questions?/i },
  { key: 'interactions:page_visit', re: /page (?:visits?|views?)/i },
  { key: 'interactions', re: /interactions?|engagement/i },
  { key: 'spend', re: /\bspen[dt]\b|\bspending\b|\bburn(?:ed|t|ing)?\b|\bcost(?:s|ed)?\b|\boutlay\b|expenditure|money (?:went|gone|go|spent)|how much (?:money )?(?:went|goes|did we put)|\bpaid out\b|\bbill\b/i },
  { key: 'identified_people', re: /identif\w+|\bleads?\b|people (?:did )?we (?:know|find|found|capture)|contacts?\b|in the database/i },
  { key: 'confirmed', re: /\bconfirm(?:ed|ations?)\b(?: (?:registrations?|registrants?|sign-?ups?))?/i },
  { key: 'cancelled', re: /\bcancel(?:led|lations?|ed)?\b(?: (?:registrations?|registrants?|sign-?ups?))?/i },
  { key: 'waitlisted', re: /\bwait-?list(?:ed)?\b(?: (?:registrations?|registrants?|sign-?ups?))?/i },
  { key: 'interested', re: /\b(?:only |still |just )?interested\b/i },
  { key: 'gate_records', re: /check-?in (?:records|rows|scans)|gate (?:records|scans)|\bscans\b/i },
  { key: 'attended', re: new RegExp(`\\b(?:${ATT})\\b|\\bvisitors?\\b`, 'i') },
  { key: 'registrations', re: new RegExp(`\\b(?:${REG})\\b`, 'i') },
];

/** Measures meant by a clause, in order of appearance. Each matched span is blanked so it is not read twice. */
export function findMeasures(clause: string): string[] {
  let work = clause;
  const found: { key: string; at: number }[] = [];
  for (const p of MEASURE_PATTERNS) {
    for (let guard = 0; guard < 4; guard += 1) {
      const m = p.re.exec(work);
      if (!m) break;
      if (!found.some((f) => f.key === p.key)) found.push({ key: p.key, at: m.index });
      work = work.slice(0, m.index) + ' '.repeat(m[0].length) + work.slice(m.index + m[0].length);
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.key);
}

export type Dim = 'campaign' | 'week' | 'month' | 'day' | 'status' | 'event_type' | 'platform' | 'result' | 'first_touch_source';
export function findDimension(clause: string): Dim | null {
  if (/\b(every|each|all(?: the)?|per|by|across|for (?:all|every|each))\s+(?:of the\s+)?(channels?|campaigns?)\b|channel[- ]wise|by channel|break(?: it)? ?down by (?:channel|campaign)|which (?:channels?|campaigns?)/i.test(clause)) return 'campaign';
  if (/\bby status\b|status split|split by status|each status|per status|by registration status/i.test(clause)) return 'status';
  if (/\b(by|per|each|every) week\b|\bweekly\b|week[- ]by[- ]week|week on week|over time|\btrend/i.test(clause)) return 'week';
  if (/\b(by|per|each|every) month\b|\bmonthly\b|month[- ]by[- ]month/i.test(clause)) return 'month';
  if (/\b(by|per|each|every|which|what) day\b|\bdaily\b|day[- ]by[- ]day|day[- ]wise|day (one|two|1|2)\b/i.test(clause)) return 'day';
  if (/\bby (?:type|event type|interaction type)\b/i.test(clause)) return 'event_type';
  if (/\bby platform\b/i.test(clause)) return 'platform';
  if (/\bby (?:result|outcome)\b/i.test(clause)) return 'result';
  if (/\bby (?:first[- ]touch|source)\b/i.test(clause)) return 'first_touch_source';
  return null;
}

export const OVERALL_WORDS = /\b(overall|in total|total|altogether|whole|all channels combined|across the board|entire|everything)\b/i;
export const STRONG_OVERALL = /\b(overall|in total|altogether|across all|all channels|across the board|whole (?:season|campaign|festival))\b/i;
export const POOL_WORDS = /\b(together|combined|pooled|jointly|between them|in total|share|went to|as a group|the pair|both)\b/i;
export const REST_WORDS = /\b(the other|the others|other (?:five|four|three|six|channels|campaigns)|the rest|everything else|everyone else|remaining channels|all the others)\b/i;
export const PRONOUN = /\b(it|its|that|those|them|they|their|these|this|there|the same|ones)\b/i;
export const ELLIPTICAL = /^(and|what about|how about|same for|now for|also|but|ok(?:ay)?,? (?:and|so)|then)\b/i;
