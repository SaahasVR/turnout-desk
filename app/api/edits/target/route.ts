// POST /api/edits/target  { targetVersion, changes: { identifiedExternalPeopleGoal?, registrationGoal?, uniqueExternalVisitorsGoal?, marketingBudgetInr? } }
import { updateTarget } from '@/lib/edits';
import { editRoute, onlyKeys, requireChanges, requireString } from '../../_lib/http';

export const dynamic = 'force-dynamic';

export const POST = editRoute(async (body) => {
  onlyKeys(body, ['targetVersion', 'changes']);
  const targetVersion = requireString(body, 'targetVersion', 80);
  const changes = requireChanges(body, { identifiedExternalPeopleGoal: 'int', registrationGoal: 'int', uniqueExternalVisitorsGoal: 'int', marketingBudgetInr: 'int' });
  return updateTarget({ targetVersion, changes });
});
