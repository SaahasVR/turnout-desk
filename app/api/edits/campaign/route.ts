// POST /api/edits/campaign  { campaignId, changes: { status?, owner?, plannedBudgetInr?, decisionTag?, notes? } }
import { updateCampaignMeta } from '@/lib/edits';
import { editRoute, onlyKeys, requireChanges, requireString } from '../../_lib/http';

export const dynamic = 'force-dynamic';

export const POST = editRoute(async (body) => {
  onlyKeys(body, ['campaignId', 'changes']);
  const campaignId = requireString(body, 'campaignId', 80);
  const changes = requireChanges(body, { status: 'text', owner: 'nullableText', plannedBudgetInr: 'nullableInt', decisionTag: 'text', notes: 'nullableText' });
  return updateCampaignMeta({ campaignId, changes });
});
