// POST /api/edits/daily-row  { activityId, changes: { marketingSpendInr?, impressions?, clicks?, reportedReach?, landingPageSessions?, registrationStarts? } }
import { updateDailyRow } from '@/lib/edits';
import { editRoute, onlyKeys, requireChanges, requireString } from '../../_lib/http';

export const dynamic = 'force-dynamic';

export const POST = editRoute(async (body) => {
  onlyKeys(body, ['activityId', 'changes']);
  const activityId = requireString(body, 'activityId', 60);
  const changes = requireChanges(body, { marketingSpendInr: 'int', impressions: 'int', clicks: 'int', reportedReach: 'int', landingPageSessions: 'int', registrationStarts: 'int' });
  return updateDailyRow({ activityId, changes });
});
