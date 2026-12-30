import { controlPlaneFetch as fetch } from '../api/localSecurity';
import type { SessionCli } from '../../types';

export type TimelineView = 'blocks' | 'live' | 'activity';
export const DEFAULT_TIMELINE_VIEW: TimelineView = 'activity';

export type ActivityKind = 'status' | 'tool' | 'process' | 'context_link' | 'turn';
export type ActivityState =
  | 'idle' | 'waiting' | 'running'
  | 'started' | 'updated' | 'completed' | 'failed' | 'stopped'
  | 'created' | 'removed' | 'active' | 'unknown';

export interface ActivityDetailField {
  name: string;
  label: string;
  format: 'text' | 'json';
  value: string;
  state: 'available' | 'empty' | 'unavailable' | 'redacted' | 'omitted';
  redacted: boolean;
  truncated: boolean;
}

export type ActivityExecutionDetails =
  | { status: 'omitted'; reason: string }
  | {
      status: 'available';
      eventType: string;
      recordedAt: string | null;
      identifiers: Record<string, string>;
      correlation: 'matched' | 'unmatched' | 'ambiguous' | 'out_of_order' | 'not_applicable';
      relatedEventId: string | null;
      startedAt: string | null;
      completedAt: string | null;
      durationMs: number | null;
      fields: ActivityDetailField[];
      notes: string[];
      redacted: boolean;
      truncated: boolean;
    };

export interface ActivityEvent {
  id: string;
  sequence: number;
  source: 'manager' | SessionCli;
  kind: ActivityKind;
  timestamp: string;
  title: string;
  detail: string;
  state: ActivityState;
  toolName: string | null;
  execution?: ActivityExecutionDetails;
}

export interface SessionActivity {
  linked: boolean;
  copilotSessionId: string | null;
  status: 'available' | 'empty' | 'unavailable';
  unavailableReason: string | null;
  scope: 'selected_session';
  privacyNotice: string;
  limits: {
    maxReadBytes: number;
    maxEvents: number;
    maxLineBytes: number;
    maxFieldChars?: number;
    messageExcerptChars?: number;
    maxDetailBytes?: number;
    maxFieldsPerEvent?: number;
    maxCollectionEntries?: number;
    maxDetailDepth?: number;
    maxNodesPerField?: number;
  };
  detailStats?: {
    returnedBytes: number;
    redactedEvents: number;
    truncatedEvents: number;
    omittedEvents: number;
  };
  window: {
    fileBytes: number | null;
    readBytes: number;
    startByte: number;
    endByte: number;
    eventCount: number;
    omittedEvents: number;
    malformedLines: number;
    oversizedLines: number;
    incompleteTail: boolean;
  };
  truncated: boolean;
  partial: boolean;
  warnings: Array<{ code: string; message: string }>;
  events: ActivityEvent[];
}

export async function fetchSessionActivity(sessionId: string, signal?: AbortSignal): Promise<SessionActivity> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/activity`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof body?.error === 'string'
      ? body.error
      : `Session activity is unavailable (HTTP ${response.status}).`);
  }
  if (!body || body.scope !== 'selected_session'
    || !['available', 'empty', 'unavailable'].includes(body.status)
    || !Array.isArray(body.events) || !Array.isArray(body.warnings)
    || !body.limits || !body.window || typeof body.privacyNotice !== 'string') {
    throw new Error('This server did not return a supported activity snapshot.');
  }
  return body as SessionActivity;
}

export function formatActivityTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' });
}

export function activityStateLabel(state: ActivityState): string {
  return state.replace(/_/g, ' ').replace(/^\w/, (letter) => letter.toUpperCase());
}
