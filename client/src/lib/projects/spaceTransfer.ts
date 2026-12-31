export type ExportNodeKind = 'session' | 'document' | 'container' | 'hub' | 'queue' | 'trigger' | 'database' | 'function' | 'agent';

export interface ExportNode {
  id: string;
  kind: ExportNodeKind;
  name: string;
  data: { label: string; bytes: number; default: boolean; tooBig?: boolean } | null;
}

export interface ExportChoices {
  space: { id: string; name: string; brief_bytes: number };
  nodes: ExportNode[];
}

export interface SpaceFileSummary {
  name: string;
  exported_at: string | null;
  counts: Record<'sessions' | 'documents' | 'containers' | 'links' | 'flows' | 'hubs' | 'queues' | 'triggers' | 'databases' | 'functions' | 'scheduled_agents' | 'injectors', number> & { sources?: number; todo_lists?: number };
  data: { documents: number; functions: number; databases: number; queue_items: number; brief: boolean };
  notes: string[];
}

export const KIND_LABELS: Record<ExportNodeKind, string> = {
  session: 'Sessions',
  document: 'Documents',
  container: 'Containers',
  hub: 'Group chats',
  queue: 'Queues',
  trigger: 'Triggers',
  database: 'Databases',
  function: 'Functions',
  agent: 'Scheduled agents',
};

const KIND_ORDER = Object.keys(KIND_LABELS) as ExportNodeKind[];

export function groupExportNodes(nodes: ExportNode[]): { kind: ExportNodeKind; label: string; nodes: ExportNode[] }[] {
  return KIND_ORDER
    .map((kind) => ({ kind, label: KIND_LABELS[kind], nodes: nodes.filter((node) => node.kind === kind) }))
    .filter((group) => group.nodes.length > 0);
}

export function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

/** Which nodes start with their data ticked. */
export function defaultDataIds(nodes: ExportNode[]): Set<string> {
  return new Set(nodes.filter((node) => node.data?.default && !node.data.tooBig).map((node) => node.id));
}

/** Turn the dialog's ticks into the export request body. */
export function buildExportRequest(nodes: ExportNode[], included: Set<string>, withData: Set<string>, brief: boolean) {
  return {
    exclude: nodes.filter((node) => !included.has(node.id)).map((node) => node.id),
    withData: nodes.filter((node) => included.has(node.id) && node.data && !node.data.tooBig && withData.has(node.id)).map((node) => node.id),
    brief,
  };
}

/** Estimated size of the chosen data, to show before downloading. */
export function chosenDataBytes(nodes: ExportNode[], included: Set<string>, withData: Set<string>): number {
  return nodes.reduce((sum, node) => (
    node.data && included.has(node.id) && withData.has(node.id) ? sum + node.data.bytes : sum
  ), 0);
}

/** Parse a picked file, with a plain message when it is not a space file. */
export function parseSpaceFileText(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('This file is not a space file (it is not valid JSON).');
  }
  if (!value || typeof value !== 'object' || (value as { format?: unknown }).format !== 'ai-space/space') {
    throw new Error('This file is not an AI Space space file.');
  }
  return value;
}

export function summaryLines(summary: SpaceFileSummary): string[] {
  const c = summary.counts;
  const parts: [number, string, string][] = [
    [c.sessions, 'session', 'sessions'],
    [c.documents, 'document', 'documents'],
    [c.containers, 'container', 'containers'],
    [c.links, 'link', 'links'],
    [c.flows, 'agent flow', 'agent flows'],
    [c.hubs, 'group chat', 'group chats'],
    [c.queues, 'queue', 'queues'],
    [c.triggers, 'trigger', 'triggers'],
    [c.databases, 'database', 'databases'],
    [c.functions, 'function', 'functions'],
    [c.sources ?? 0, 'source', 'sources'],
    [c.todo_lists ?? 0, 'TODO list', 'TODO lists'],
    [c.scheduled_agents, 'scheduled agent', 'scheduled agents'],
    [c.injectors ?? 0, 'injector', 'injectors'],
  ];
  return parts.filter(([count]) => count > 0).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
}

export function filenameFromDisposition(header: string | null, fallback: string): string {
  const match = header?.match(/filename="([^"]+)"/);
  return match?.[1] ?? fallback;
}
