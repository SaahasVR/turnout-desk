// Writes a proposal the user confirmed. Everything is validated again here; the client's copy of the proposal is
// not trusted. Data changes go to the Working copy only; tasks can be created from either view.
import * as E from '../edits.ts';
import { ValidationError } from '../db.ts';
import type { Workspace } from '../db.ts';
import type { EvidenceSnapshot, Proposal } from './types.ts';
import { validateChangePayload, validateTaskPayload } from './tools.ts';

export const USHER_ACTOR = 'usher';

export interface Written { entity: string; entityId: string; auditId: number; dataVersion: number; summary: string }

function cleanSnapshot(s: unknown): EvidenceSnapshot | null {
  if (!s || typeof s !== 'object') return null;
  const x = s as Record<string, unknown>;
  const facts = Array.isArray(x.facts) ? x.facts.slice(0, 40).map((f) => {
    const y = (f ?? {}) as Record<string, unknown>;
    return { id: String(y.id ?? '').slice(0, 120), label: String(y.label ?? '').slice(0, 200), value: typeof y.value === 'number' || typeof y.value === 'string' ? (typeof y.value === 'string' ? y.value.slice(0, 200) : y.value) : null, unit: String(y.unit ?? 'text') as EvidenceSnapshot['facts'][number]['unit'], kind: String(y.kind ?? 'data') as EvidenceSnapshot['facts'][number]['kind'], shown: String(y.shown ?? '').slice(0, 80) };
  }) : [];
  return { asOf: String(x.asOf ?? '').slice(0, 10), workspace: x.workspace === 'live' ? 'live' : 'original', dataVersion: Number(x.dataVersion) || 0, question: String(x.question ?? '').slice(0, 300), facts };
}

export async function confirmProposal(proposal: unknown, viewing: Workspace): Promise<Written> {
  if (!proposal || typeof proposal !== 'object') throw new ValidationError('There is no proposal to confirm.');
  const p = proposal as Proposal;
  const snapshot = cleanSnapshot(p.evidenceSnapshot);
  if (p.type === 'task') {
    const t = validateTaskPayload(p.payload);
    const r = await E.createTask({ title: t.title, owner: t.owner, dueDate: t.dueDate, campaignId: t.campaignId, source: 'usher', evidence: snapshot, actor: USHER_ACTOR });
    return { entity: r.entity, entityId: r.entityId, auditId: r.auditId, dataVersion: r.dataVersion, summary: `Task ${r.entityId} created: "${r.after.title}"` };
  }
  if (p.type === 'change') {
    const c = validateChangePayload(p.payload);
    if (c.kind !== 'update_task' && viewing !== 'live') throw new ValidationError('The Original data is locked. Switch to the Working copy to change data.', 'workspace');
    if (c.kind === 'set_assumption') {
      const r = await E.updateAssumption({ key: c.key, value: c.value ?? null, actor: USHER_ACTOR });
      return { entity: r.entity, entityId: r.entityId, auditId: r.auditId, dataVersion: r.dataVersion, summary: `Saved: ${c.key} is now ${c.value}` };
    }
    if (c.kind === 'campaign_meta') {
      const r = await E.updateCampaignMeta({ campaignId: c.campaignId, changes: c.changes as Partial<E.CampaignMetaValues>, actor: USHER_ACTOR });
      return { entity: r.entity, entityId: r.entityId, auditId: r.auditId, dataVersion: r.dataVersion, summary: `Saved: ${c.campaignName ?? c.campaignId} updated` };
    }
    if (c.kind === 'reopen_channel') {
      const r = await E.reopenChannel({ campaignId: c.campaignId, asOf: c.asOf, reason: c.reason ?? null, actor: USHER_ACTOR });
      return { entity: r.entity, entityId: r.entityId, auditId: r.auditId, dataVersion: r.dataVersion, summary: `Saved: ${c.campaignName ?? c.campaignId} reopened` };
    }
    const r = await E.updateTask({ id: c.id, changes: c.changes as E.TaskChanges, actor: USHER_ACTOR });
    return { entity: r.entity, entityId: r.entityId, auditId: r.auditId, dataVersion: r.dataVersion, summary: `Saved: task ${c.id} updated` };
  }
  throw new ValidationError('Unknown kind of proposal.');
}
