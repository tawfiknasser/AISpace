import { Router, type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'crypto';
import { Worker } from 'worker_threads';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { getDb } from '../db/db';
import { getSession, getSessionByToken, getSessionToken } from './sessions/sessions';
import { cardStyleValue } from './node-style';
import { messagingChanged, setFunctionProvider } from '../teamwork/messaging';
import { setSessionPluginDirProvider } from '../instructions/plugins';
import { getWorkspaceDir } from './sessions/session-workspace';
import { sessionCli } from '../cli/session-cli';
import { CAPTAIN_TOOLS, CaptainError, callCaptainTool, captainTabId } from '../agents/captain';

/**
 * Function nodes: a small, deterministic JavaScript function on the map.
 * The user writes `function main(input) { return output }`; sessions with a
 * line to the function can call it over HTTP or as an MCP tool.
 * Each call runs in a fresh sandbox on a worker thread: no clock, no random
 * numbers, no timers, no require, no network or files, and a time limit.
 */

export class FunctionError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

interface FunctionRow {
  id: string;
  tab_id: string | null;
  name: string;
  tool_name: string;
  description: string;
  code: string;
  input_schema: string;
  version: number;
  position_x: number;
  position_y: number;
  card_size: string | null;
  card_color: string | null;
  call_count: number;
  last_call_at: string | null;
  last_call_by: string | null;
  created_by_session_id: string | null;
  created_at: string;
  updated_at: string;
}

interface LinkRow { function_id: string; session_id: string; created_at: string }
interface CallRow {
  id: string; function_id: string; by_name: string; by_session_id: string | null;
  input: string; output: string | null; error: string | null; ok: number; ms: number; version: number; created_at: string;
}

export interface FunctionView extends FunctionRow {
  links: (LinkRow & { session_name: string })[];
  calls: Omit<CallRow, 'function_id'>[];
}

export type RunResult =
  | { ok: true; output: unknown; ms: number; version: number }
  | { ok: false; error: string; ms: number; version: number };

const MAX_CODE = 100_000;
const MAX_SCHEMA = 20_000;
const MAX_INPUT = 100_000;
const MAX_OUTPUT = 256 * 1024;
const RUN_TIMEOUT_MS = 2_000;
const WATCHDOG_MS = 5_000;
const KEEP_CALLS = 100;
const VIEW_CALLS = 20;
const LOG_TEXT = 4_000;
const MAX_FUNCTIONS_PER_TAB = 100;

export const DEFAULT_CODE = `// Deterministic: same input, same output. No network, time or randomness.
function main(input) {
  return { sum: (input.a ?? 0) + (input.b ?? 0) };
}
`;

const db = () => getDb();
const now = () => new Date().toISOString();
function changed(): void { messagingChanged(); }

// ---------------------------------------------------------------------------
// The sandbox worker
// ---------------------------------------------------------------------------

/**
 * Plain JavaScript, so it runs the same under tsx and compiled builds.
 * Only strings cross into the sandbox and back, so sandboxed code never
 * touches an object from this side.
 */
const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('worker_threads');
const vm = require('vm');

const PRELUDE = '(' + function () {
  const g = globalThis;
  const blocked = (name) => function () { throw new Error(name + ' is not allowed: a function must give the same output for the same input.'); };
  Object.defineProperty(Math, 'random', { value: blocked('Math.random'), writable: false, configurable: false });
  const NoDate = blocked('Date');
  NoDate.now = blocked('Date.now');
  NoDate.parse = blocked('Date.parse');
  NoDate.UTC = blocked('Date.UTC');
  Object.defineProperty(g, 'Date', { value: NoDate, writable: false, configurable: false });
  for (const name of ['WebAssembly', 'SharedArrayBuffer', 'Atomics', 'WeakRef', 'FinalizationRegistry', 'Temporal']) delete g[name];
  // Intl.DateTimeFormat#format() with no date reads the clock.
  if (g.Intl) Object.defineProperty(g.Intl, 'DateTimeFormat', { value: blocked('Intl.DateTimeFormat'), writable: false, configurable: false });
} + ')();';

const scripts = new Map();
function compile(code) {
  let script = scripts.get(code);
  if (script) { scripts.delete(code); scripts.set(code, script); return script; }
  script = new vm.Script(code + '\n;(function () {\n' +
    '  if (typeof main !== "function") throw new Error("Define function main(input) { return output }.");\n' +
    '  const result = main(JSON.parse(__aiSpaceInput));\n' +
    '  if (result && typeof result.then === "function") throw new Error("main must return a value, not a Promise. Functions cannot wait for anything.");\n' +
    '  const text = JSON.stringify(result);\n' +
    '  return text === undefined ? "null" : text;\n' +
    '})()', { filename: 'function.js' });
  scripts.set(code, script);
  while (scripts.size > 50) scripts.delete(scripts.keys().next().value);
  return script;
}

function run(msg) {
  const context = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  });
  vm.runInContext(PRELUDE, context);
  context.__aiSpaceInput = msg.input;
  const started = Date.now();
  const text = compile(msg.code).runInContext(context, { timeout: workerData.timeoutMs, breakOnSigint: false });
  const ms = Date.now() - started;
  if (typeof text !== 'string') throw new Error('The function returned something that is not JSON.');
  if (text.length > workerData.maxOutput) throw new Error('The output is too big (over ' + Math.round(workerData.maxOutput / 1024) + ' KB).');
  return { output: text, ms };
}

function message(error) {
  if (error && typeof error === 'object' && typeof error.message === 'string') {
    if (error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return 'The function ran longer than ' + workerData.timeoutMs / 1000 + ' seconds and was stopped.';
    if (/Code generation from strings disallowed/.test(error.message)) return 'eval and new Function are not allowed.';
    const where = typeof error.stack === 'string' ? (/function\.js:(\d+)/.exec(error.stack) || [])[1] : undefined;
    return (error.name && error.name !== 'Error' ? error.name + ': ' : '') + error.message + (where ? ' (line ' + where + ')' : '');
  }
  return 'The function threw ' + String(error);
}

parentPort.on('message', (msg) => {
  try {
    parentPort.postMessage({ id: msg.id, result: run(msg) });
  } catch (error) {
    parentPort.postMessage({ id: msg.id, error: message(error) });
  }
});
`;

interface Pending { resolve(value: { output: string; ms: number }): void; reject(error: Error): void; timer: NodeJS.Timeout }
let worker: Worker | null = null;
const pending = new Map<string, Pending>();

function startWorker(): Worker {
  if (worker) return worker;
  const started = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { timeoutMs: RUN_TIMEOUT_MS, maxOutput: MAX_OUTPUT },
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
  started.unref();
  started.on('message', (msg: { id: string; result?: { output: string; ms: number }; error?: string }) => {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error !== undefined) entry.reject(new FunctionError(msg.error, 422));
    else entry.resolve(msg.result!);
  });
  const fail = (error: Error & { code?: string }) => {
    if (worker !== started) return;
    worker = null;
    const text = error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'The function used too much memory and was stopped.' : `The function runner stopped: ${error.message}`;
    for (const [id, entry] of pending) { clearTimeout(entry.timer); entry.reject(new FunctionError(text, 422)); pending.delete(id); }
  };
  started.on('error', fail);
  started.on('exit', (code) => fail(new Error(`exit code ${code}`)));
  worker = started;
  return started;
}

function callWorker(code: string, input: string): Promise<{ output: string; ms: number }> {
  const target = startWorker();
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    // The sandbox has its own time limit; this only catches a stuck worker.
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new FunctionError('The function did not finish and was stopped.', 422));
      if (worker === target) {
        worker = null;
        for (const [otherId, entry] of pending) { clearTimeout(entry.timer); entry.reject(new FunctionError('Another function call was stuck; please try again.', 503)); pending.delete(otherId); }
        void target.terminate();
      }
    }, WATCHDOG_MS);
    pending.set(id, { resolve, reject, timer });
    target.postMessage({ id, code, input });
  });
}

// ---------------------------------------------------------------------------
// Input schemas (a small, plain subset of JSON Schema)
// ---------------------------------------------------------------------------

type Schema = Record<string, unknown>;

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function matchesType(value: unknown, type: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  const actual = typeOf(value);
  return types.some((entry) => entry === actual || (entry === 'number' && actual === 'integer'));
}

/** Returns the first problem with value, or null when it fits the schema. */
export function checkAgainstSchema(schema: Schema, value: unknown, where = 'input'): string | null {
  if (schema.type !== undefined && !matchesType(value, schema.type)) {
    return `${where} must be ${Array.isArray(schema.type) ? schema.type.join(' or ') : schema.type}, not ${typeOf(value)}.`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => JSON.stringify(option) === JSON.stringify(value))) {
    return `${where} must be one of ${schema.enum.map((option) => JSON.stringify(option)).join(', ')}.`;
  }
  if (typeOf(value) === 'object') {
    const object = value as Record<string, unknown>;
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) if (typeof key === 'string' && !(key in object)) return `${where}.${key} is required.`;
    }
    const properties = (schema.properties && typeof schema.properties === 'object' ? schema.properties : {}) as Record<string, Schema>;
    for (const [key, child] of Object.entries(properties)) {
      if (key in object && child && typeof child === 'object') {
        const problem = checkAgainstSchema(child, object[key], `${where}.${key}`);
        if (problem) return problem;
      }
    }
    if (schema.additionalProperties === false) {
      const extra = Object.keys(object).find((key) => !(key in properties));
      if (extra) return `${where}.${extra} is not expected.`;
    }
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
    for (let index = 0; index < value.length; index++) {
      const problem = checkAgainstSchema(schema.items as Schema, value[index], `${where}[${index}]`);
      if (problem) return problem;
    }
  }
  return null;
}

function parseSchema(text: string): Schema | null {
  if (!text.trim()) return null;
  try { return JSON.parse(text) as Schema; } catch { return null; }
}

function checkSchemaText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new FunctionError('input_schema must be JSON text.');
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > MAX_SCHEMA) throw new FunctionError(`input_schema can be at most ${MAX_SCHEMA} characters.`, 413);
  let schema: unknown;
  try { schema = JSON.parse(trimmed); } catch (error) {
    throw new FunctionError(`input_schema is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || (schema as Schema).type !== 'object') {
    throw new FunctionError('input_schema must be a JSON Schema with "type": "object" (the input is always an object).');
  }
  return JSON.stringify(schema, null, 2);
}

/** The schema shown to agents and MCP clients. */
function toolSchema(row: FunctionRow): Schema {
  return parseSchema(row.input_schema) ?? { type: 'object', additionalProperties: true };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function functionRow(id: string): FunctionRow | null {
  return (db().prepare('SELECT * FROM function_nodes WHERE id = ?').get(id) as FunctionRow | undefined) ?? null;
}

function requireFunction(id: string): FunctionRow {
  const row = functionRow(id);
  if (!row) throw new FunctionError('Function not found.', 404);
  return row;
}

function linksOf(id: string): LinkRow[] {
  return db().prepare('SELECT * FROM function_links WHERE function_id = ? ORDER BY created_at').all(id) as LinkRow[];
}

function isLinked(id: string, sessionId: string): boolean {
  return !!db().prepare('SELECT 1 FROM function_links WHERE function_id = ? AND session_id = ?').get(id, sessionId);
}

const nameOf = (id: string) => getSession(id)?.name ?? 'Deleted session';

export function functionView(row: FunctionRow): FunctionView {
  return {
    ...row,
    links: linksOf(row.id).map((link) => ({ ...link, session_name: nameOf(link.session_id) })),
    calls: db().prepare(`
      SELECT id, by_name, by_session_id, input, output, error, ok, ms, version, created_at
      FROM function_calls WHERE function_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
    `).all(row.id, VIEW_CALLS) as FunctionView['calls'],
  };
}

export function listFunctions(): FunctionView[] {
  return (db().prepare('SELECT * FROM function_nodes ORDER BY created_at').all() as FunctionRow[]).map(functionView);
}

export function getFunction(id: string): FunctionView {
  return functionView(requireFunction(id));
}

function linkedFunctions(sessionId: string): FunctionRow[] {
  return db().prepare(
    'SELECT f.* FROM function_nodes f JOIN function_links l ON l.function_id = f.id WHERE l.session_id = ? ORDER BY f.created_at'
  ).all(sessionId) as FunctionRow[];
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

function text(value: unknown, label: string, max: number, required = true): string {
  if (value === undefined || value === null) {
    if (required) throw new FunctionError(`${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new FunctionError(`${label} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new FunctionError(`${label} is required.`);
  if (trimmed.length > max) throw new FunctionError(`${label} can be at most ${max} characters.`, 413);
  return trimmed;
}

function checkCode(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new FunctionError('code is required.');
  if (value.length > MAX_CODE) throw new FunctionError(`code can be at most ${MAX_CODE} characters.`, 413);
  try {
    // Compile only; nothing runs here.
    new vm.Script(value, { filename: 'function.js' });
  } catch (error) {
    throw new FunctionError(`The code does not compile: ${error instanceof Error ? error.message : String(error)}`);
  }
  return value;
}

/** A tool name agents can type, unique within the project: fn_<name>. */
function toolNameFor(name: string, tabId: string | null, exceptId: string | null): string {
  const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50) || 'function';
  const taken = new Set((db().prepare('SELECT tool_name FROM function_nodes WHERE tab_id IS ? AND id IS NOT ?').all(tabId, exceptId) as { tool_name: string }[])
    .map((row) => row.tool_name));
  const base = `fn_${slug}`;
  if (!taken.has(base)) return base;
  for (let index = 2; ; index++) if (!taken.has(`${base}_${index}`)) return `${base}_${index}`;
}

export function createFunction(input: {
  name: unknown; description?: unknown; code?: unknown; input_schema?: unknown; tabId?: unknown; posX?: unknown; posY?: unknown;
}): FunctionRow {
  const name = text(input.name, 'Name', 120);
  const description = text(input.description, 'Description', 4000, false);
  const code = checkCode(input.code ?? DEFAULT_CODE);
  const schema = checkSchemaText(input.input_schema);
  let tabId: string | null = null;
  if (input.tabId !== undefined && input.tabId !== null) {
    if (typeof input.tabId !== 'string' || !db().prepare('SELECT 1 FROM tabs WHERE id = ?').get(input.tabId)) {
      throw new FunctionError('Choose an existing project.');
    }
    tabId = input.tabId;
  }
  const count = (db().prepare('SELECT COUNT(*) AS n FROM function_nodes WHERE tab_id IS ?').get(tabId) as { n: number }).n;
  if (count >= MAX_FUNCTIONS_PER_TAB) throw new FunctionError(`A project can have at most ${MAX_FUNCTIONS_PER_TAB} functions.`, 409);
  const position = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const id = randomUUID();
  const timestamp = now();
  db().prepare(`
    INSERT INTO function_nodes (id, tab_id, name, tool_name, description, code, input_schema, version, position_x, position_y, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `).run(id, tabId, name, toolNameFor(name, tabId, null), description, code, schema, position(input.posX), position(input.posY), timestamp, timestamp);
  changed();
  return functionRow(id)!;
}

export function updateFunction(id: string, patch: Record<string, unknown>): FunctionRow {
  const row = requireFunction(id);
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => { sets.push(`${column} = ?`); values.push(value); };
  if (patch.name !== undefined) {
    const name = text(patch.name, 'Name', 120);
    if (name !== row.name) { set('name', name); set('tool_name', toolNameFor(name, row.tab_id, id)); }
  }
  if (patch.description !== undefined) set('description', text(patch.description, 'Description', 4000, false));
  let bump = false;
  if (patch.code !== undefined) {
    const code = checkCode(patch.code);
    if (code !== row.code) { set('code', code); bump = true; }
  }
  if (patch.input_schema !== undefined) {
    const schema = checkSchemaText(patch.input_schema);
    if (schema !== row.input_schema) { set('input_schema', schema); bump = true; }
  }
  if (bump) set('version', row.version + 1);
  for (const [key, column] of [['posX', 'position_x'], ['posY', 'position_y']] as const) {
    if (patch[key] !== undefined) {
      if (typeof patch[key] !== 'number' || !Number.isFinite(patch[key])) throw new FunctionError('Position must be a number.');
      set(column, patch[key]);
    }
  }
  for (const field of ['card_size', 'card_color'] as const) {
    if (patch[field] === undefined) continue;
    const result = cardStyleValue(field, patch[field]);
    if ('error' in result) throw new FunctionError(result.error);
    set(field, result.value);
  }
  if (sets.length > 0) {
    if (sets.some((entry) => !/^(card_|position_)/.test(entry))) set('updated_at', now());
    db().prepare(`UPDATE function_nodes SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    changed();
  }
  return functionRow(id)!;
}

export function deleteFunction(id: string): void {
  requireFunction(id);
  db().prepare('DELETE FROM function_nodes WHERE id = ?').run(id);
  changed();
}

export function setFunctionLink(id: string, sessionId: unknown): LinkRow {
  const row = requireFunction(id);
  if (typeof sessionId !== 'string') throw new FunctionError('sessionId is required.');
  const session = getSession(sessionId);
  if (!session) throw new FunctionError('Session not found.', 404);
  if (session.kind === 'document') throw new FunctionError('Documents cannot call a function.', 409);
  if (row.tab_id && session.tab_id !== row.tab_id) throw new FunctionError('The session must be in the same project as the function.');
  if (!isLinked(id, sessionId)) {
    db().prepare('INSERT INTO function_links (function_id, session_id, created_at) VALUES (?, ?, ?)').run(id, sessionId, now());
    changed();
  }
  return db().prepare('SELECT * FROM function_links WHERE function_id = ? AND session_id = ?').get(id, sessionId) as LinkRow;
}

export function removeFunctionLink(id: string, sessionId: string): void {
  requireFunction(id);
  const result = db().prepare('DELETE FROM function_links WHERE function_id = ? AND session_id = ?').run(id, sessionId);
  if (result.changes === 0) throw new FunctionError('Link not found.', 404);
  changed();
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

const clip = (value: string) => (value.length > LOG_TEXT ? `${value.slice(0, LOG_TEXT - 1)}…` : value);

function logCall(row: FunctionRow, by: { name: string; sessionId: string | null }, input: string, result: RunResult): void {
  if (!functionRow(row.id)) return;
  const timestamp = now();
  db().transaction(() => {
    db().prepare(`
      INSERT INTO function_calls (id, function_id, by_name, by_session_id, input, output, error, ok, ms, version, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(), row.id, by.name, by.sessionId, clip(input),
      result.ok ? clip(JSON.stringify(result.output)) : null, result.ok ? null : clip(result.error),
      result.ok ? 1 : 0, result.ms, result.version, timestamp,
    );
    db().prepare(`
      DELETE FROM function_calls WHERE function_id = ? AND id NOT IN (
        SELECT id FROM function_calls WHERE function_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)
    `).run(row.id, row.id, KEEP_CALLS);
    db().prepare('UPDATE function_nodes SET call_count = call_count + 1, last_call_at = ?, last_call_by = ? WHERE id = ?').run(timestamp, by.name, row.id);
  })();
  changed();
}

/** Run the saved code with one input. Problems in the input or the code come back as ok: false. */
export async function callFunction(id: string, input: unknown, by: { name: string; sessionId: string | null }): Promise<RunResult> {
  const row = requireFunction(id);
  const value = input === undefined ? {} : input;
  let inputText: string;
  try { inputText = JSON.stringify(value); } catch { throw new FunctionError('input must be JSON.'); }
  if (inputText.length > MAX_INPUT) throw new FunctionError(`The input can be at most ${MAX_INPUT} characters of JSON.`, 413);
  const schema = parseSchema(row.input_schema);
  const problem = typeOf(value) !== 'object' ? 'input must be a JSON object.' : schema ? checkAgainstSchema(schema, value) : null;
  let result: RunResult;
  if (problem) {
    result = { ok: false, error: problem, ms: 0, version: row.version };
  } else {
    const started = Date.now();
    try {
      const { output, ms } = await callWorker(row.code, inputText);
      result = { ok: true, output: JSON.parse(output), ms, version: row.version };
    } catch (error) {
      if (!(error instanceof FunctionError)) throw error;
      result = { ok: false, error: error.message, ms: Date.now() - started, version: row.version };
    }
  }
  logCall(row, by, inputText, result);
  return result;
}

// ---------------------------------------------------------------------------
// MCP: each session's linked functions as tools
// ---------------------------------------------------------------------------

const MCP_SERVER = 'ai-space';
const PLUGIN_NAME = 'ai-space-functions';

function apiBase(): string {
  return `http://localhost:${Number(process.env.PORT) || 3001}`;
}

export function functionsPluginDir(sessionId: string): string {
  return path.join(getWorkspaceDir(sessionId), '.github', 'ai-space', 'mcp-plugin');
}

/**
 * Write (or remove) a small plugin in the session's workspace whose only job is
 * to point its CLI at this server's MCP endpoint. It is added to
 * every launch while the session has at least one function, and always for
 * a project's captain (its space tools live on the same server).
 */
export function syncFunctionsPlugin(sessionId: string): string | null {
  const dir = functionsPluginDir(sessionId);
  const token = getSessionToken(sessionId);
  if (!token || (linkedFunctions(sessionId).length === 0 && !captainTabId(sessionId))) {
    fs.rmSync(dir, { recursive: true, force: true });
    return null;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'plugin.json'), `${JSON.stringify({
    name: PLUGIN_NAME,
    description: 'AI Space tools for this session: linked function nodes, and the captain\'s space tools.',
    version: '1.0.0',
  }, null, 2)}\n`);
  const config = {
    mcpServers: {
      [MCP_SERVER]: {
        type: 'http',
        url: `${apiBase()}/api/agent/mcp`,
        headers: { 'X-CLI-Manager-Token': token },
        // Copilot wants its allowed tools listed; Claude skips a server with a key it does not know.
        ...(sessionCli(getSession(sessionId)) === 'copilot' ? { tools: ['*'] } : {}),
      },
    },
  };
  // The file holds the session token, so only the user can read it.
  const file = path.join(dir, '.mcp.json');
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return dir;
}

const GENERIC_TOOLS = [
  {
    name: 'list_functions',
    description: 'List the AI Space function nodes you can call, with their tool names, descriptions and input schemas. Use it to find functions linked after this session started.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'call_function',
    description: 'Call an AI Space function node by its tool name, name or id. Same input gives the same output.',
    inputSchema: {
      type: 'object',
      properties: {
        function: { type: 'string', description: 'The tool name (fn_...), name or id of the function.' },
        input: { type: 'object', description: 'The input object for the function.', additionalProperties: true },
      },
      required: ['function'],
      additionalProperties: false,
    },
  },
];

function agentFunctionView(row: FunctionRow) {
  return { id: row.id, name: row.name, tool_name: row.tool_name, description: row.description, input_schema: toolSchema(row), version: row.version };
}

function toolsFor(sessionId: string) {
  return [
    ...linkedFunctions(sessionId).map((row) => ({
      name: row.tool_name,
      description: row.description ? `${row.description} (AI Space function "${row.name}")` : `AI Space function "${row.name}".`,
      inputSchema: toolSchema(row),
    })),
    ...GENERIC_TOOLS,
    ...(captainTabId(sessionId) ? CAPTAIN_TOOLS : []),
  ];
}

function findLinked(sessionId: string, ref: unknown): FunctionRow | null {
  if (typeof ref !== 'string' || !ref.trim()) return null;
  const wanted = ref.trim();
  const rows = linkedFunctions(sessionId);
  return rows.find((row) => row.id === wanted || row.tool_name === wanted)
    ?? rows.find((row) => row.name.toLowerCase() === wanted.toLowerCase())
    ?? null;
}

function toolText(value: unknown, isError = false) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }], isError };
}

interface RpcRequest { jsonrpc?: string; id?: string | number | null; method?: unknown; params?: Record<string, unknown> }

class RpcError extends Error {
  constructor(public code: number, message: string) { super(message); }
}

async function handleRpc(sessionId: string, request: RpcRequest): Promise<unknown> {
  const params = request.params ?? {};
  switch (request.method) {
    case 'initialize':
      return {
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: MCP_SERVER, title: 'AI Space functions', version: '1.0.0' },
        instructions: [
          'Deterministic functions the user placed on the AI Space map and linked to you. Each fn_* tool runs the user\'s code: same input, same output. Use list_functions and call_function for functions linked after you started.',
          ...(captainTabId(sessionId)
            ? ['You are this project\'s captain: space_overview shows every session and node, find_sessions finds who talked about a topic, read_session reads a conversation or document, space_log shows what happened in the space.']
            : []),
        ].join(' '),
      };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: toolsFor(sessionId) };
    case 'tools/call': {
      const name = params.name;
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const caller = { name: getSession(sessionId)?.name ?? 'Session', sessionId };
      if (name === 'list_functions') return toolText({ functions: linkedFunctions(sessionId).map(agentFunctionView) });
      if (typeof name === 'string' && CAPTAIN_TOOLS.some((tool) => tool.name === name)) {
        try {
          return toolText(callCaptainTool(sessionId, name, args));
        } catch (error) {
          if (error instanceof CaptainError) return toolText(error.message, true);
          throw error;
        }
      }
      let row: FunctionRow | null;
      let input: unknown;
      if (name === 'call_function') {
        row = findLinked(sessionId, args.function);
        if (!row) return toolText(`No linked function called "${String(args.function)}". Use list_functions to see what you can call.`, true);
        input = args.input ?? {};
      } else {
        row = typeof name === 'string' ? linkedFunctions(sessionId).find((candidate) => candidate.tool_name === name) ?? null : null;
        if (!row) throw new RpcError(-32602, `Unknown tool: ${String(name)}. The function may have been renamed or unlinked; use list_functions.`);
        input = args;
      }
      try {
        const result = await callFunction(row.id, input, caller);
        return result.ok ? toolText(result.output) : toolText(result.error, true);
      } catch (error) {
        if (error instanceof FunctionError) return toolText(error.message, true);
        throw error;
      }
    }
    default:
      throw new RpcError(-32601, `Method not found: ${String(request.method)}`);
  }
}

/** A minimal MCP server over streamable HTTP: plain JSON answers, no event stream. */
export function agentMcpRouter() {
  const router = Router();
  router.post('/', async (req, res) => {
    const token = req.get('X-CLI-Manager-Token')?.trim();
    const session = token ? getSessionByToken(token) : null;
    if (!session || session.kind === 'document') {
      return res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'A valid AI Space session token is required.' } });
    }
    const body = req.body;
    const batch = Array.isArray(body);
    const requests = (batch ? body : [body]) as RpcRequest[];
    if (requests.length === 0 || requests.some((entry) => !entry || typeof entry !== 'object')) {
      return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request.' } });
    }
    const answers: unknown[] = [];
    for (const request of requests) {
      // Notifications (no id) get no answer.
      if (request.id === undefined) continue;
      try {
        answers.push({ jsonrpc: '2.0', id: request.id, result: await handleRpc(session.id, request) });
      } catch (error) {
        const rpc = error instanceof RpcError ? error : new RpcError(-32603, error instanceof Error ? error.message : String(error));
        answers.push({ jsonrpc: '2.0', id: request.id, error: { code: rpc.code, message: rpc.message } });
      }
    }
    if (answers.length === 0) return res.status(202).end();
    res.json(batch ? answers : answers[0]);
  });
  router.all('/', (_req, res) => res.status(405).set('Allow', 'POST').json({ error: 'This MCP server answers POST requests only.' }));
  return router;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function handle(fn: (req: Request, res: Response) => unknown) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof FunctionError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };
}

function param(req: Request, name: string): string {
  const raw = (req.params as Record<string, string | string[]>)[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

/** Browser routes: only the user writes code. */
export function functionsRouter() {
  const router = Router();
  router.get('/', handle((_req, res) => res.json(listFunctions())));
  router.post('/', handle((req, res) => {
    const { name, description, code, input_schema: inputSchema, tabId, posX, posY } = req.body ?? {};
    res.status(201).json(functionView(createFunction({ name, description, code, input_schema: inputSchema, tabId, posX, posY })));
  }));
  router.get('/:id', handle((req, res) => res.json(getFunction(param(req, 'id')))));
  router.patch('/:id', handle((req, res) => res.json(functionView(updateFunction(param(req, 'id'), req.body ?? {})))));
  router.delete('/:id', handle((req, res) => { deleteFunction(param(req, 'id')); res.json({ ok: true }); }));
  router.post('/:id/links', handle((req, res) => {
    setFunctionLink(param(req, 'id'), req.body?.sessionId);
    res.status(201).json(getFunction(param(req, 'id')));
  }));
  router.delete('/:id/links/:sessionId', handle((req, res) => {
    removeFunctionLink(param(req, 'id'), param(req, 'sessionId'));
    res.json(getFunction(param(req, 'id')));
  }));
  router.post('/:id/run', handle(async (req, res) => {
    res.json(await callFunction(param(req, 'id'), req.body?.input, { name: 'You', sessionId: null }));
  }));
  return router;
}

/** Agent routes (session token): list and call the functions linked to you. */
export function agentFunctionsRouter() {
  const router = Router();
  router.use((req, res, next) => {
    const token = req.get('X-CLI-Manager-Token')?.trim();
    const session = token ? getSessionByToken(token) : null;
    if (!session || session.kind === 'document') return res.status(401).json({ error: 'A valid AI Space session token is required.' });
    res.locals.functionSessionId = session.id;
    next();
  });
  const me = (res: Response): string => res.locals.functionSessionId;
  const linked = (ref: string, sessionId: string): FunctionRow => {
    const row = findLinked(sessionId, ref);
    if (!row) throw new FunctionError('Function not found, or you are not linked to it.', 404);
    return row;
  };
  router.get('/', handle((_req, res) => res.json({ functions: linkedFunctions(me(res)).map(agentFunctionView) })));
  router.get('/:id', handle((req, res) => res.json(agentFunctionView(linked(param(req, 'id'), me(res))))));
  router.post('/:id/call', handle(async (req, res) => {
    const row = linked(param(req, 'id'), me(res));
    const result = await callFunction(row.id, req.body?.input, { name: getSession(me(res))!.name, sessionId: me(res) });
    res.status(result.ok ? 200 : 422).json(result);
  }));
  return router;
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

export function initFunctions(): void {
  setFunctionProvider(listFunctions);
  setSessionPluginDirProvider((sessionId) => {
    try {
      const dir = syncFunctionsPlugin(sessionId);
      return dir ? [dir] : [];
    } catch (error) {
      console.warn('[functions] Could not write the MCP plugin:', error);
      return [];
    }
  });
}

export async function stopFunctions(): Promise<void> {
  setFunctionProvider(null);
  setSessionPluginDirProvider(null);
  const current = worker;
  worker = null;
  if (current) await current.terminate();
}
