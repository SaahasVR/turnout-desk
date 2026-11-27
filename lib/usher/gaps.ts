// Known-gaps register: what the attendee data does not hold, why that blocks an answer, and what it can say instead.
// Refusals are built from this register, never from a model's judgement.

export interface Gap {
  key: string;
  /** The missing thing, named plainly. */
  missing: string;
  /** Matches a question that needs it (tested after campaign names are removed from the text). */
  pattern: RegExp;
  why: string;
  /** What the data can say instead. */
  instead: string;
  /** The closest question Usher can answer. */
  closest: string;
  /** What to collect next time. */
  collect: string;
}

export const KNOWN_GAPS: Gap[] = [
  {
    key: 'post_registration_messages',
    missing: 'any message sent after registration (reminders)',
    pattern: /\bremind|\bnudg|\b(sms|whatsapp|text)\s+(message|reminder|follow)|follow-?up messages?|messages? (sent )?after (they |people )?regist|post-?registration (message|email|reminder|contact)/i,
    why: 'Every nurture email in the data was sent before the recipient registered, so there is no post-registration message to compare show-up against. The data cannot say whether reminders after registration work.',
    instead: 'What it can say: how many pre-registration nurture emails were sent, and show-up by channel.',
    closest: 'How many nurture emails were sent?',
    collect: 'Log every message sent after registration with its send time, and hold back a random group that gets none.',
  },
  {
    key: 'engagement_effect',
    missing: 'a hold-out group, or any measure that links one person\'s emails, brochure downloads or questions to whether that person attended',
    pattern: /\b(nurture|e-?mails?|brochures?|engag\w+|questions?)\b.{0,60}\b(improv\w*|increas\w*|lift\w*|boost\w*|affect\w*|impact\w*|predict\w*|driv\w*|effect|help\w*|work(ed|s)?|matter\w*|more likely)\b|\b(improv\w*|increas\w*|lift\w*|boost\w*|affect\w*|impact\w*|predict\w*|effect of|more likely)\b.{0,60}\b(nurture|e-?mails?|brochures?|engag\w+)\b/i,
    why: 'Nobody was randomly held out of the emails, and every recorded email, brochure download and question happened before registration. Engagement also differs by channel, so a pooled comparison mostly reflects which channel people came from, not the engagement itself.',
    instead: 'What it can say: how many of each interaction were recorded, and show-up by channel.',
    closest: 'How many brochure downloads did we get?',
    collect: 'Hold back a random group from the next email or prompt and compare show-up within each channel.',
  },
  {
    key: 'future',
    missing: 'anything after the last recorded day (Usher does not forecast behaviour)',
    pattern: /\bwill\b.{0,40}\b(attendance|attend|turnout|registrations?|show-?up|come)\b|\b(attendance|turnout|registrations?)\b.{0,30}\bwill be\b|\bpredict(ion)?\b|\bnext year'?s? (attendance|turnout|numbers)/i,
    why: 'The data covers one finished season. Usher does not predict what people will do; it can only show the plan for the next season, which is a set of targets and assumptions.',
    instead: 'What it can say: the target ladder for a plan budget, each rung labelled as a target or an assumption.',
    closest: 'What does the target ladder look like?',
    collect: 'A second season of data would allow the plan to be checked against outcomes.',
  },
  {
    key: 'college',
    missing: 'the college or institution of each person',
    pattern: /\bcolleges?\b|\binstitut(e|ion)s?\b|\buniversit(y|ies)\b|\bwhich school|\bwhich course|\bdepartments?\b|\byear of study\b/i,
    why: 'The people and registration tables have no field for college, institution, course or year, so registrants cannot be split that way.',
    instead: 'What it can say: registrations and show-up by channel, including the College Partnerships channel as a whole.',
    closest: 'How did College Partnerships perform?',
    collect: 'Add a college field to the registration form.',
  },
  {
    key: 'demographics',
    missing: 'gender and age (or date of birth) of each person',
    pattern: /\bgenders?\b|\bage\b|\bages\b|\baged\b|\byears? old\b|\bteen(?:ager)?s?\b|\b(?:under|over|above|below|older than|younger than)[- ]\d{2}s?\b(?! (?:rs|registrations?|attendees|people|channels?|days?|weeks?|percent|%))|\b\d{2}\s*(?:-|–|to)\s*\d{2}\s*(?:years?|yrs?|year[- ]olds?)\b|\bage[- ]?(group|split|band|range)|\bdemograph|\bmale\b|\bfemale\b|\bwomen\b|\bmen\b|\bboys\b|\bgirls\b|\bdate of birth|\bhow old\b/i,
    why: 'No gender, age or date-of-birth field is recorded for anyone, so no split by gender or age exists.',
    instead: 'What it can say: attendance by channel and by registration status.',
    closest: 'Show me the show-up rate for every channel.',
    collect: 'Ask for age band and gender (optional) at registration.',
  },
  {
    key: 'location',
    missing: 'the home city, location or travel distance of each person',
    pattern: /\bcit(y|ies)\b|\blocations?\b|\bdistances?\b|\bhow far\b.*\b(come|travel|live)|\btravel(led|ing|s)?\b|\bcommut|\baddress(es)?\b|\bpin ?codes?\b|\bwhere (do|did|are) (they|people|attendees|registrants|visitors) (come|live|travel|from)|\bneighbou?rhoods?\b|\bout[- ]of[- ]town|\bhostel/i,
    why: 'No city, address, location or distance field is recorded for anyone, so where people come from and how far they travel is not in the data.',
    instead: 'What it can say: which channel each registrant came through and whether they attended.',
    closest: 'Where did we lose the registrants who never attended?',
    collect: 'Add a city or pin-code field to the registration form.',
  },
  {
    key: 'sponsorship',
    missing: 'sponsorship deals or receipts (there is no sponsor or payment table in the attendee data)',
    pattern: /\bsponsor|\bcash (received|collected)|\breceipts?\b|\binvoices?\b|\bdeals?\b/i,
    why: 'This product holds the attendee data only. It has no sponsorship table, no deals and no cash receipts, so no sponsorship amount can be stated.',
    instead: 'What it can say: marketing spend against the approved budget.',
    closest: 'How much of the budget have we used?',
    collect: 'Load the sponsorship dataset as its own tables if sponsorship is in scope.',
  },
  {
    key: 'revenue',
    missing: 'ticket price, revenue or income per attendee',
    pattern: /\brevenue|\bticket (price|sales|income)|\bincome\b|\bprofit|\broi\b|\breturn on (investment|spend)|\bearn(ed|ings)?\b|\blifetime value|\bltv\b/i,
    why: 'There is no price, payment or revenue field, so money coming in cannot be computed; only marketing spend is recorded.',
    instead: 'What it can say: cost per registration and cost per attendee.',
    closest: 'What did each attendee cost us?',
    collect: 'Record ticket or pass revenue per registration.',
  },
  {
    key: 'cancel_reason',
    missing: 'the reason for a cancellation or a no-show',
    pattern: /\b(reasons?|why)\b.*\b(cancel|no-?show|did(n't| not) (come|attend|show|turn))|\b(cancel\w*|no-?shows?)\b.*\breasons?\b/i,
    why: 'Status changes are recorded without a reason, and nobody was asked why they did not come.',
    instead: 'What it can say: how many cancelled, by channel, and where the people who did not attend were lost.',
    closest: 'Where did we lose the registrants who never attended?',
    collect: 'Ask for a reason when someone cancels, and survey a sample of no-shows.',
  },
  {
    key: 'creative',
    missing: 'creative-level, ad-set or post-level data',
    pattern: /\bcreatives?\b(?! partner)|\bad ?sets?\b|\bwhich (ad|post|video|reel|creator|influencer|ambassador|poster)\b|\bheadlines?\b|\bad copy\b|\bindividual (creators?|ambassadors?|influencers?)\b|\bper (creator|ambassador|influencer)\b/i,
    why: 'Marketing activity is recorded per channel per day. There is no row per ad, post, creator or ambassador.',
    instead: 'What it can say: daily and weekly spend, clicks, sessions and registrations per channel.',
    closest: 'Show weekly registrations for Paid Social.',
    collect: 'Give each ad, creator and ambassador its own tracked link.',
  },
  {
    key: 'unique_reach',
    missing: 'unique people reached (reported reach is summed over days and platforms, with unknown overlap)',
    pattern: /\bunique (reach|people reached|audience|viewers)|\bhow many (unique |different |distinct )?(people|students) (did|have) (we|our ads|the ads|the campaign) reach/i,
    why: 'Reported reach is a daily figure per platform. Adding the days counts the same person many times, so a number of unique people reached cannot be derived.',
    instead: 'What it can say: summed reported reach (not unique people), impressions, and the number of identified people.',
    closest: 'How many people did we identify overall?',
    collect: 'Take de-duplicated reach from each platform for the whole flight.',
  },
  {
    key: 'causal',
    missing: 'a randomised hold-out group (so no incremental or causal effect)',
    pattern: /\bincremental|\bcausal|\bwould have (come|attended|registered) anyway|\buplift\b|\blift from\b|\bhold-?out|\ba\/b test|\bcontrol group/i,
    why: 'Nobody was randomly held out of any campaign or message, so the data shows association only. It cannot say what a campaign or message caused.',
    instead: 'What it can say: observed registrations, show-up and cost per channel.',
    closest: 'Compare cost per attendee across channels.',
    collect: 'Hold back a random group from the next campaign or message and compare.',
  },
  {
    key: 'capacity',
    missing: 'venue capacity',
    pattern: /\bcapacity\b|\bhow many (people )?(can|does) the venue (hold|fit|take)|\bvenue (size|limit)|\bsold out\b|\bovercrowd/i,
    why: 'Venue capacity is not in the data.',
    instead: 'What it can say: verified attendees and attendee days.',
    closest: 'How many people actually attended the festival?',
    collect: 'Confirm the venue capacity per day with the organisers.',
  },
  {
    key: 'satisfaction',
    missing: 'feedback, satisfaction or what people did inside the event',
    pattern: /\bsatisf|\bfeedback\b|\bnps\b|\bratings?\b|\benjoy|\bwhich (sessions?|stages?|events?|acts?|performances?) (did|were)|\bhow long (did|do) (they|people|attendees) stay|\bcome back next|\breturn(ed|ing)? next year/i,
    why: 'The data ends at the gate: check-ins are recorded, but nothing about what people did inside, whether they liked it or whether they will return.',
    instead: 'What it can say: who was admitted on each day and attendee days.',
    closest: 'How many attendee days were there?',
    collect: 'Run an exit survey and scan passes at stages.',
  },
  {
    key: 'weather_competition',
    missing: 'weather, exams or competing events',
    pattern: /\bweather\b|\brain(ed|ing)?\b|\bexams?\b|\bcompeting events?\b|\bcompetitors?\b|\bother (fests?|festivals?)\b|\bholidays?\b/i,
    why: 'Nothing outside the campaign (weather, exams, other events) is recorded.',
    instead: 'What it can say: registrations and attendance by day and by channel.',
    closest: 'Show registrations by week.',
    collect: 'Keep a simple calendar of outside events next season.',
  },
  {
    key: 'personal',
    missing: 'names and contact details (Usher works on totals only)',
    pattern: /\b(names?|emails?|phone numbers?|contact details|mobile numbers?) of\b|\bwho (exactly )?(are|were) (the|these) (people|attendees|registrants)|\blist (the |all )?(people|attendees|registrants)\b/i,
    why: 'Usher answers from totals. It does not list individual people or their contact details.',
    instead: 'What it can say: counts by channel, status and date.',
    closest: 'How many registrations did each channel bring?',
    collect: 'Use the registration system itself for individual records.',
  },
  {
    key: 'device',
    missing: 'device, browser or operating system',
    pattern: /\bdevices?\b|\bmobile (vs|versus|or) desktop|\bbrowsers?\b|\bandroid\b|\biphone\b|\bios\b/i,
    why: 'Sessions are daily totals per channel; no device or browser is recorded.',
    instead: 'What it can say: sessions and registration starts per channel.',
    closest: 'Walk me through the conversion rates.',
    collect: 'Turn on device reporting in the landing-page analytics.',
  },
];

/** What exists, for describe_data. */
export const DATA_DICTIONARY: { table: string; holds: string; fields: string }[] = [
  { table: 'People', holds: 'One row per identified person', fields: 'person type (external, internal, staff, test), first-touch source, first seen date, campaign' },
  { table: 'Registrations', holds: 'One row per registration', fields: 'campaign, registered at, latest status (interested, confirmed, waitlisted, cancelled) with full status history' },
  { table: 'Check-ins', holds: 'One row per gate scan on the two event days', fields: 'person, event day, result (admitted, denied, pending), verified or not' },
  { table: 'Interactions', holds: 'One row per recorded interaction', fields: 'type (page visit, registration start, brochure download, nurture email sent / opened / clicked, opted out, question submitted), date, campaign' },
  { table: 'Daily marketing', holds: 'One row per campaign per day per platform', fields: 'spend (debits and credits), impressions, clicks, reported reach, landing-page sessions, registration starts' },
  { table: 'Campaigns', holds: 'Seven channels', fields: 'name, channel, target audience, owner, planned dates; in the Working copy also status, planned budget, decision tag, notes' },
  { table: 'Targets', holds: 'Two versions (launch plan, revised plan)', fields: 'effective date, identified-people goal, registration goal, visitor goal, budget' },
  { table: 'Tasks', holds: 'Action items created in this product', fields: 'title, owner, due date, campaign, status, source, evidence' },
  { table: 'Assumptions', holds: 'Editable thresholds and plan figures', fields: 'stop line, scale line, release lines, pace shares, plan budget and ladder inputs' },
];

export function findGap(textWithoutCampaignNames: string): Gap | null {
  for (const g of KNOWN_GAPS) if (g.pattern.test(textWithoutCampaignNames)) return g;
  return null;
}
