// POST /api/edits/reset  { confirm: true }   Resets the Working copy to the Original. Tasks and the edit log are kept.
import { ValidationError, resetLive } from '@/lib/edits';
import { editRoute, onlyKeys } from '../../_lib/http';

export const dynamic = 'force-dynamic';

export const POST = editRoute(async (body) => {
  onlyKeys(body, ['confirm']);
  if (body.confirm !== true) throw new ValidationError('Resetting discards every edit to the Working copy. Send {"confirm": true} to go ahead.', 'confirm');
  return resetLive();
});
