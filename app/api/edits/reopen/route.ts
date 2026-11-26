// POST /api/edits/reopen  { campaignId, asOf: 'YYYY-MM-DD' (the date being viewed), reason? }
import { ValidationError, reopenChannel } from '@/lib/edits';
import { FIRST_DAY, LAST_DAY } from '@/lib/scope';
import { editRoute, onlyKeys, optionalString, requireDay, requireString } from '../../_lib/http';

export const dynamic = 'force-dynamic';

export const POST = editRoute(async (body) => {
  onlyKeys(body, ['campaignId', 'asOf', 'reason']);
  const campaignId = requireString(body, 'campaignId', 80);
  const asOf = requireDay(body, 'asOf');
  if (asOf < FIRST_DAY || asOf > LAST_DAY) throw new ValidationError(`asOf must be a day from ${FIRST_DAY} to ${LAST_DAY}.`, 'asOf');
  const reason = optionalString(body, 'reason', 500);
  return reopenChannel({ campaignId, asOf, reason: reason ?? null });
});
