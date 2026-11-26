// Shared types for Usher: facts, tool results, proposals, the session context and the API response.
import type { Workspace } from '../db.ts';

export type FactKind = 'data' | 'target' | 'assumption' | 'derived' | 'user';
export type FactUnit = 'count' | 'inr' | 'share' | 'inr_per_unit' | 'ratio' | 'date' | 'text';

/** One piece of evidence. Every number Usher states is the value of one of these. */
export interface Fact {
  id: string;
  label: string;
  value: number | string | null;
  unit: FactUnit;
  kind: FactKind;
  /** Tool that produced it. */
  source: string;
  /** Filters in plain words. */
  filters: string[];
  asOf: string;
  workspace: Workspace;
  /** Decimals to show (default by unit). */
  decimals?: number;
  /** For calculated facts: the arithmetic spelled out. */
  formula?: string;
  /** For calculated facts: kinds of the inputs (so an assumption stays visible). */
  basis?: FactKind[];
}

export interface ToolMeta {
  tool: string;
  args: Record<string, unknown>;
  workspace: Workspace;
  asOf: string;
  dataVersion: number;
  rowCounts: Record<string, number>;
  filters: string[];
}

export interface ToolResult<T = unknown> {
  data: T;
  facts: Fact[];
  meta: ToolMeta;
}

export interface TaskProposalPayload {
  title: string;
  owner: string | null;
  dueDate: string | null;
  campaignId: string | null;
  campaignName?: string | null;
}

export type ChangePayload =
  | { kind: 'set_assumption'; key: string; value?: number | null; valueText?: string | null; label?: string }
  | { kind: 'campaign_meta'; campaignId: string; campaignName?: string; changes: Record<string, unknown> }
  | { kind: 'reopen_channel'; campaignId: string; campaignName?: string; asOf: string; reason?: string | null }
  | { kind: 'update_task'; id: number; changes: Record<string, unknown> };

export interface EvidenceSnapshot {
  asOf: string;
  workspace: Workspace;
  dataVersion: number;
  question: string;
  facts: { id: string; label: string; value: number | string | null; unit: FactUnit; kind: FactKind; shown: string }[];
}

export type Proposal =
  | { type: 'task'; summary: string; payload: TaskProposalPayload; evidenceSnapshot: EvidenceSnapshot }
  | { type: 'change'; summary: string; payload: ChangePayload; evidenceSnapshot: EvidenceSnapshot };

/** What the client sends back with the next question so follow-ups resolve on a stateless server. */
export interface UsherContext {
  last?: {
    question: string;
    plans: PlannedIntent[];
    campaignIds: string[];
    measures: string[];
    asOf: string;
    /** Set when the question itself named a date different from the one being viewed. */
    asOfOverride?: string | null;
    from?: string | null;
    to?: string | null;
    /** A title for "make that a task". */
    taskHint?: string | null;
    /** Compact copy of the facts the last answer used (evidence for "make that a task"). */
    facts: EvidenceSnapshot['facts'];
  };
  pendingProposal?: Proposal | null;
}

export interface PlannedIntent {
  intent: string;
  args: Record<string, unknown>;
}

export type Outcome = 'answered' | 'cannot_answer' | 'proposal' | 'confirmed' | 'declined' | 'not_understood' | 'error';

export interface ToolCallRecord {
  tool: string;
  args: Record<string, unknown>;
  filters: string[];
  rowCounts: Record<string, number>;
}

export interface UsherResponse {
  answer: string;
  mode: 'instant' | 'ai';
  /** Why the mode is what it is, in plain words (shown next to the mode). */
  modeNote: string;
  outcome: Outcome;
  /** For cannot-answer outcomes: the thing the data lacks. */
  missingField?: string;
  evidence: {
    tools: ToolCallRecord[];
    filters: string[];
    rowCounts: Record<string, number>;
    asOf: string;
    workspace: Workspace;
    dataVersion: number;
    facts: Fact[];
  };
  assumptions: string[];
  caveats: string[];
  proposal?: Proposal;
  /** Present after a confirmed write. */
  written?: { entity: string; entityId: string; auditId: number; dataVersion: number };
  context: UsherContext;
  suggestions: string[];
}

export interface UsherRequest {
  question: string;
  workspace?: Workspace;
  asOf?: string;
  context?: UsherContext | null;
  /** false = the visitor switched AI wording off. */
  ai?: boolean;
}
