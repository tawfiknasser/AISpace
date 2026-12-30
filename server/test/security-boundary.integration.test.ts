import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { request as httpRequest } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import WebSocket from 'ws';
import {
  LOCAL_BOOTSTRAP_HEADER,
  LOCAL_CAPABILITY_HEADER,
  REALTIME_CAPABILITY_PREFIX,
  REALTIME_PROTOCOL,
  loadLocalSecurityConfig,
} from '../src/system/local-security';

const TOKEN = 'integration-capability-token-0000000000000001';
const TRUSTED_REMOTE_ORIGIN = 'http://trusted.ai-space.invalid';
const serverRoot = path.resolve(process.cwd());
const artifactRoot = path.join(
  serverRoot,
  '.test-artifacts',
  `security-boundary-${process.pid}-${Date.now()}`
);

interface RunningServer {
  child: ChildProcess;
  port: number;
  loopbackUrl: string;
  dbPath: string;
  root: string;
  openLog: string;
}

function externalIpv4(): string | null {
  for (const records of Object.values(os.networkInterfaces())) {
    for (const record of records ?? []) {
      if (record.family === 'IPv4' && !record.internal) return record.address;
    }
  }
  return null;
}

async function startServer(
  name: string,
  host?: string,
  allowedOrigins?: string
): Promise<RunningServer> {
  const root = path.join(artifactRoot, name);
  const home = path.join(root, 'home');
  const sessionState = path.join(home, '.copilot', 'session-state');
  fs.mkdirSync(sessionState, { recursive: true });
  const bin = path.join(root, 'bin');
  const openLog = path.join(root, 'opened-paths.log');
  fs.mkdirSync(bin, { recursive: true });
  for (const command of ['open', 'xdg-open', 'explorer.exe']) {
    const executable = path.join(bin, command);
    fs.writeFileSync(
      executable,
      '#!/bin/sh\nprintf "%s\\n" "$@" >> "$CLI_MANAGER_TEST_OPEN_LOG"\n'
    );
    fs.chmodSync(executable, 0o755);
  }
  const dbPath = path.join(root, 'cli-manager.db');
  const child = spawn(
    path.join(serverRoot, 'node_modules', '.bin', 'tsx'),
    ['src/index.ts'],
    {
      cwd: serverRoot,
      env: {
        ...process.env,
        HOME: home,
        PORT: '0',
        CLI_MANAGER_CAPABILITY_TOKEN: TOKEN,
        ...(host ? { CLI_MANAGER_HOST: host } : {}),
        ...(allowedOrigins ? { CLI_MANAGER_ALLOWED_ORIGINS: allowedOrigins } : {}),
        CLI_MANAGER_DB_PATH: dbPath,
        CLI_MANAGER_FLOW_DIR: path.join(root, 'flows'),
        CLI_MANAGER_SESSION_STATE_DIR: sessionState,
        COPILOT_APP_DB_PATH: path.join(home, '.copilot', 'data.db'),
        COPILOT_SESSION_STORE_PATH: path.join(home, '.copilot', 'session-store.db'),
        CLI_MANAGER_TEST_OPEN_LOG: openLog,
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let output = '';
  const port = await new Promise<number>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Timed out starting test server:\n${output}`));
    }, 15_000);
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/AI Space server running on http:\/\/.+:(\d+)/);
      if (!match) return;
      clearTimeout(timeout);
      resolve(Number(match[1]));
    };
    child.stdout!.on('data', read);
    child.stderr!.on('data', read);
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Test server exited with ${code}:\n${output}`));
    });
  });

  return {
    child,
    port,
    loopbackUrl: `http://127.0.0.1:${port}`,
    dbPath,
    root,
    openLog,
  };
}

async function stopServer(server: RunningServer): Promise<void> {
  if (server.child.exitCode === null && server.child.signalCode === null) {
    server.child.kill('SIGTERM');
    const stopped = await new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => resolve(false), 3000);
      server.child.once('exit', () => {
        clearTimeout(timeout);
        resolve(true);
      });
    });
    if (!stopped && server.child.exitCode === null && server.child.signalCode === null) {
      server.child.kill('SIGKILL');
      await new Promise<void>((resolve) => server.child.once('exit', () => resolve()));
    }
  }
}

function capabilityHeaders(origin?: string): Record<string, string> {
  return {
    [LOCAL_CAPABILITY_HEADER]: TOKEN,
    ...(origin ? { Origin: origin } : {}),
  };
}

async function jsonRequest(
  baseUrl: string,
  route: string,
  init: RequestInit = {}
): Promise<{ response: Response; body: any }> {
  const response = await fetch(`${baseUrl}${route}`, init);
  const body = await response.json().catch(() => null);
  return { response, body };
}

async function rawJsonRequest(
  baseUrl: string,
  route: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {}
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(route, baseUrl),
      {
        method: init.method ?? 'GET',
        headers: init.headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.once('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: any = null;
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
          resolve({ status: response.statusCode ?? 0, body });
        });
      }
    );
    request.setTimeout(5000, () => {
      request.destroy(new Error('Timed out waiting for HTTP response'));
    });
    request.once('error', reject);
    request.end(init.body);
  });
}

async function readSseSnapshot(
  baseUrl: string,
  headers: Record<string, string>
): Promise<any> {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/events`, {
    headers,
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!buffer.includes('"type":"state:snapshot"')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('SSE stream closed before its snapshot');
      buffer += decoder.decode(value, { stream: true });
    }
    const events = buffer
      .split('\n\n')
      .map((block) => block.split('\n').find((line) => line.startsWith('data: ')))
      .filter((line): line is string => !!line)
      .map((line) => JSON.parse(line.slice('data: '.length)));
    return events.find((event) => event.type === 'state:snapshot');
  } finally {
    controller.abort();
  }
}

async function websocketAttempt(
  url: string,
  {
    headers = {},
    protocols,
    requireSnapshot = false,
  }: {
    headers?: Record<string, string>;
    protocols?: string[];
    requireSnapshot?: boolean;
  } = {}
): Promise<{ status: number; snapshot?: any; protocol?: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = protocols
      ? new WebSocket(url, protocols, { headers })
      : new WebSocket(url, { headers });
    const timeout = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for WebSocket result'));
    }, 5000);
    const finish = (result: { status: number; snapshot?: any; protocol?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };
    ws.once('unexpected-response', (_request, response) => {
      response.resume();
      finish({ status: response.statusCode ?? 0 });
    });
    ws.once('error', (error) => {
      if (!settled) reject(error);
    });
    ws.once('open', () => {
      if (!requireSnapshot) {
        const protocol = ws.protocol;
        ws.close();
        finish({ status: 101, protocol });
      }
    });
    ws.on('message', (raw) => {
      if (!requireSnapshot) return;
      const message = JSON.parse(raw.toString());
      if (message.type !== 'state:snapshot') return;
      const protocol = ws.protocol;
      ws.close();
      finish({ status: 101, protocol, snapshot: message });
    });
  });
}

async function main() {
  assert.throws(
    () => loadLocalSecurityConfig({ CLI_MANAGER_HOST: '0.0.0.0' }),
    /CLI_MANAGER_CAPABILITY_TOKEN/
  );
  assert.throws(
    () => loadLocalSecurityConfig({
      CLI_MANAGER_HOST: '0.0.0.0',
      CLI_MANAGER_CAPABILITY_TOKEN: TOKEN,
    }),
    /CLI_MANAGER_ALLOWED_ORIGINS/
  );

  fs.mkdirSync(artifactRoot, { recursive: true });
  const local = await startServer('loopback');
  try {
    const publicShell = await fetch(`${local.loopbackUrl}/`);
    assert.equal(publicShell.headers.get('x-frame-options'), 'DENY');
    assert.equal(
      publicShell.headers.get('content-security-policy'),
      "frame-ancestors 'none'"
    );
    assert.equal(publicShell.headers.get('x-powered-by'), null);

    const unauthenticated = await jsonRequest(local.loopbackUrl, '/api/realtime-snapshot');
    assert.equal(unauthenticated.response.status, 401);
    const caseVariantUnauthenticated = await jsonRequest(
      local.loopbackUrl,
      '/API/REALTIME-SNAPSHOT'
    );
    assert.equal(caseVariantUnauthenticated.response.status, 401);

    const missingBootstrapHeader = await jsonRequest(
      local.loopbackUrl,
      '/api/local-capability'
    );
    assert.equal(missingBootstrapHeader.response.status, 400);

    const spoofedBootstrap = await jsonRequest(
      local.loopbackUrl,
      '/api/local-capability',
      {
        headers: {
          [LOCAL_BOOTSTRAP_HEADER]: '1',
          Origin: 'https://outside.invalid',
        },
      }
    );
    assert.equal(spoofedBootstrap.response.status, 403);

    const bootstrap = await jsonRequest(local.loopbackUrl, '/api/local-capability', {
      headers: { [LOCAL_BOOTSTRAP_HEADER]: '1' },
    });
    assert.equal(bootstrap.response.status, 200);
    assert.equal(bootstrap.body.capability, TOKEN);
    assert.match(
      bootstrap.response.headers.get('set-cookie') ?? '',
      /^cli_manager_local_capability=.*HttpOnly; SameSite=Strict/
    );
    const devProxyBootstrap = await rawJsonRequest(
      local.loopbackUrl,
      '/api/local-capability',
      {
        headers: {
          Host: 'localhost:5173',
          Origin: 'http://localhost:5173',
          [LOCAL_BOOTSTRAP_HEADER]: '1',
        },
      }
    );
    assert.equal(devProxyBootstrap.status, 200);
    const devProxyRequest = await rawJsonRequest(
      local.loopbackUrl,
      '/api/realtime-snapshot',
      {
        headers: {
          Host: 'localhost:5173',
          ...capabilityHeaders('http://localhost:5173'),
        },
      }
    );
    assert.equal(devProxyRequest.status, 200);

    const localMissingOrigin = await jsonRequest(
      local.loopbackUrl,
      '/api/realtime-snapshot',
      { headers: capabilityHeaders() }
    );
    assert.equal(localMissingOrigin.response.status, 200);
    assert.notEqual(
      localMissingOrigin.response.headers.get('access-control-allow-origin'),
      '*'
    );
    const wrongCapability = await jsonRequest(
      local.loopbackUrl,
      '/api/realtime-snapshot',
      {
        headers: {
          [LOCAL_CAPABILITY_HEADER]:
            'wrong-capability-token-000000000000000000',
        },
      }
    );
    assert.equal(wrongCapability.response.status, 401);
    const capabilityCookie = (bootstrap.response.headers.get('set-cookie') ?? '')
      .split(';', 1)[0];
    const cookieAuthenticated = await jsonRequest(
      local.loopbackUrl,
      '/api/realtime-snapshot',
      { headers: { Cookie: capabilityCookie } }
    );
    assert.equal(cookieAuthenticated.response.status, 200);

    const spoofedOrigin = await jsonRequest(
      local.loopbackUrl,
      '/api/realtime-snapshot',
      { headers: capabilityHeaders('https://outside.invalid') }
    );
    assert.equal(spoofedOrigin.response.status, 403);

    const crossSite = await jsonRequest(
      local.loopbackUrl,
      '/api/realtime-snapshot',
      {
        headers: {
          ...capabilityHeaders(local.loopbackUrl),
          'Sec-Fetch-Site': 'cross-site',
        },
      }
    );
    assert.equal(crossSite.response.status, 403);

    const created = await jsonRequest(local.loopbackUrl, '/api/sessions', {
      method: 'POST',
      headers: {
        ...capabilityHeaders(local.loopbackUrl),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Security fixture', cli: 'copilot' }),
    });
    assert.equal(created.response.status, 201);
    const sessionId = created.body.id;
    const tabId = created.body.tab_id;
    const tokenDb = new Database(local.dbPath, { readonly: true });
    const agentToken = (
      tokenDb.prepare('SELECT token FROM sessions WHERE id = ?').get(sessionId) as {
        token: string;
      }
    ).token;
    tokenDb.close();
    const agentMissingToken = await jsonRequest(
      local.loopbackUrl,
      '/api/agent/whoami'
    );
    assert.equal(agentMissingToken.response.status, 401);
    const agentAllowed = await jsonRequest(
      local.loopbackUrl,
      '/api/agent/whoami',
      { headers: { 'X-CLI-Manager-Token': agentToken } }
    );
    assert.equal(agentAllowed.response.status, 200);
    assert.equal(agentAllowed.body.session_id, sessionId);

    // Session AIs create and edit document nodes with their own token, never the browser capability.
    const agentJson = (token: string, method: string, body?: unknown) => ({
      method, headers: { 'X-CLI-Manager-Token': token, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const browserDocumentRoute = await jsonRequest(local.loopbackUrl, '/api/documents', agentJson(agentToken, 'POST', { name: 'Nope', content: '# x' }));
    assert.equal(browserDocumentRoute.response.status, 401);
    const agentDocument = await jsonRequest(local.loopbackUrl, '/api/agent/documents', agentJson(agentToken, 'POST', { name: 'Agent spec', content: '# Spec\n' }));
    assert.equal(agentDocument.response.status, 201);
    assert.equal(agentDocument.body.access, 'write');
    assert.equal(agentDocument.body.linked, true);
    const documentId = agentDocument.body.id;
    const placed = await jsonRequest(local.loopbackUrl, `/api/documents/${documentId}`, { headers: capabilityHeaders(local.loopbackUrl) });
    assert.equal(placed.body.session.tab_id, tabId);
    assert.equal(placed.body.session.position_x, created.body.position_x + 340);
    const agentRead = await jsonRequest(local.loopbackUrl, `/api/agent/documents/${documentId}`, agentJson(agentToken, 'GET'));
    assert.equal(agentRead.body.content, '# Spec\n');
    const agentUpdate = await jsonRequest(local.loopbackUrl, `/api/agent/documents/${documentId}`,
      agentJson(agentToken, 'PUT', { content: '# Spec v2\n', version: agentDocument.body.version }));
    assert.equal(agentUpdate.response.status, 200);
    assert.equal(agentUpdate.body.version, agentDocument.body.version + 1);
    const staleUpdate = await jsonRequest(local.loopbackUrl, `/api/agent/documents/${documentId}`,
      agentJson(agentToken, 'PUT', { content: '# Lost\n', version: agentDocument.body.version }));
    assert.equal(staleUpdate.response.status, 409);
    const stranger = await jsonRequest(local.loopbackUrl, '/api/sessions', {
      method: 'POST', headers: { ...capabilityHeaders(local.loopbackUrl), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Unlinked fixture' }),
    });
    const strangerDb = new Database(local.dbPath, { readonly: true });
    const strangerToken = (strangerDb.prepare('SELECT token FROM sessions WHERE id = ?').get(stranger.body.id) as { token: string }).token;
    strangerDb.close();
    assert.equal((await jsonRequest(local.loopbackUrl, `/api/agent/documents/${documentId}`, agentJson(strangerToken, 'GET'))).response.status, 403);
    assert.equal((await jsonRequest(local.loopbackUrl, `/api/agent/documents/${documentId}`,
      agentJson(strangerToken, 'PUT', { content: '# Hijack\n', version: agentUpdate.body.version }))).response.status, 403);
    assert.deepEqual((await jsonRequest(local.loopbackUrl, '/api/agent/documents', agentJson(strangerToken, 'GET'))).body, []);
    assert.deepEqual((await jsonRequest(local.loopbackUrl, '/api/agent/documents', agentJson(agentToken, 'GET'))).body.map((item: { id: string }) => item.id), [documentId]);

    const activityDenied = await jsonRequest(
      local.loopbackUrl,
      `/api/sessions/${sessionId}/activity`
    );
    assert.equal(activityDenied.response.status, 401);
    const activityAllowed = await jsonRequest(
      local.loopbackUrl,
      `/api/sessions/${sessionId}/activity`,
      { headers: capabilityHeaders(local.loopbackUrl) }
    );
    assert.equal(activityAllowed.response.status, 200);
    assert.equal(activityAllowed.body.scope, 'selected_session');

    const sourcesDenied = await jsonRequest(
      local.loopbackUrl,
      `/api/sessions/${sessionId}/instruction-sources`
    );
    assert.equal(sourcesDenied.response.status, 401);
    const sourcesAllowed = await jsonRequest(
      local.loopbackUrl,
      `/api/sessions/${sessionId}/instruction-sources`,
      { headers: capabilityHeaders(local.loopbackUrl) }
    );
    assert.equal(sourcesAllowed.response.status, 200);
    assert.ok(sourcesAllowed.body.length >= 2);
    assert.ok(
      sourcesAllowed.body.every((source: any) =>
        !Object.prototype.hasOwnProperty.call(source, 'path')
      )
    );
    assert.doesNotMatch(JSON.stringify(sourcesAllowed.body), /security-boundary-/);

    const openDenied = await jsonRequest(
      local.loopbackUrl,
      `/api/sessions/${sessionId}/instruction-sources/open`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId: 'workspace:copilot', action: 'file' }),
      }
    );
    assert.equal(openDenied.response.status, 401);
    assert.equal(fs.existsSync(local.openLog), false);
    const openAllowed = await jsonRequest(
      local.loopbackUrl,
      `/api/sessions/${sessionId}/instruction-sources/open`,
      {
        method: 'POST',
        headers: {
          ...capabilityHeaders(local.loopbackUrl),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sourceId: 'workspace:copilot', action: 'file' }),
      }
    );
    assert.equal(openAllowed.response.status, 200);
    assert.deepEqual(openAllowed.body, { ok: true, action: 'file' });
    assert.equal(Object.prototype.hasOwnProperty.call(openAllowed.body, 'target'), false);
    assert.match(fs.readFileSync(local.openLog, 'utf8'), /copilot-instructions\.md/);

    const flow = await jsonRequest(local.loopbackUrl, '/api/agent-flows', {
      method: 'POST',
      headers: {
        ...capabilityHeaders(local.loopbackUrl),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ tabId, name: 'Security flow', goal: 'Verify redaction' }),
    });
    assert.equal(flow.response.status, 201);
    const node = await jsonRequest(
      local.loopbackUrl,
      `/api/agent-flows/${flow.body.id}/nodes`,
      {
        method: 'POST',
        headers: {
          ...capabilityHeaders(local.loopbackUrl),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId,
          name: 'Fixture node',
          role: 'worker',
          instructions: 'No-op',
        }),
      }
    );
    assert.equal(node.response.status, 201);

    const repoRoot = path.join(local.root, 'private-repository');
    fs.mkdirSync(repoRoot, { recursive: true });
    fs.writeFileSync(path.join(repoRoot, 'README.md'), 'Security fixture');
    const inputPath = path.join(local.root, 'private-input.json');
    const outputPath = path.join(local.root, 'private-output.md');
    const db = new Database(local.dbPath);
    try {
      db.prepare(
        `INSERT INTO repos (id, name, repo_path, source)
         VALUES ('private-repo', 'Private repo', ?, 'local')`
      ).run(repoRoot);
      db.prepare('INSERT INTO tab_repos (tab_id, repo_id) VALUES (?, ?)').run(
        tabId,
        'private-repo'
      );
      db.prepare('UPDATE tabs SET copilot_project_path = ? WHERE id = ?').run(
        path.join(local.root, 'private-project'),
        tabId
      );
      db.prepare(
        `INSERT INTO agent_flow_runs
           (id, flow_id, goal, status, started_at, completed_at)
         VALUES ('security-run', ?, 'Verify redaction', 'completed', ?, ?)`
      ).run(flow.body.id, new Date().toISOString(), new Date().toISOString());
      db.prepare(
        `INSERT INTO agent_flow_node_runs
           (run_id, node_id, status, attempt, input_path, output_path, completed_at)
         VALUES ('security-run', ?, 'completed', 1, ?, ?, ?)`
      ).run(node.body.id, inputPath, outputPath, new Date().toISOString());
      db.prepare(
        "UPDATE agent_flows SET status = 'completed' WHERE id = ?"
      ).run(flow.body.id);
    } finally {
      db.close();
    }

    const flowDto = await jsonRequest(
      local.loopbackUrl,
      `/api/agent-flows/${flow.body.id}`,
      { headers: capabilityHeaders(local.loopbackUrl) }
    );
    assert.equal(flowDto.response.status, 200);
    assert.equal(flowDto.body.current_run.node_runs.length, 1);
    assert.equal(
      Object.prototype.hasOwnProperty.call(flowDto.body.current_run.node_runs[0], 'input_path'),
      false
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(flowDto.body.current_run.node_runs[0], 'output_path'),
      false
    );
    assert.doesNotMatch(JSON.stringify(flowDto.body), /private-(?:input|output)/);

    const runsDenied = await jsonRequest(
      local.loopbackUrl,
      `/api/agent-flows/${flow.body.id}/runs`
    );
    assert.equal(runsDenied.response.status, 401);
    const runsDeniedToAgentToken = await jsonRequest(
      local.loopbackUrl,
      `/api/agent-flows/${flow.body.id}/runs`,
      { headers: { 'X-CLI-Manager-Token': agentToken } }
    );
    assert.equal(runsDeniedToAgentToken.response.status, 401);
    const runsAllowed = await jsonRequest(
      local.loopbackUrl,
      `/api/agent-flows/${flow.body.id}/runs`,
      { headers: capabilityHeaders(local.loopbackUrl) }
    );
    assert.equal(runsAllowed.response.status, 200);
    const runDetailDenied = await jsonRequest(
      local.loopbackUrl,
      `/api/agent-flows/${flow.body.id}/runs/security-run`
    );
    assert.equal(runDetailDenied.response.status, 401);
    const runDetailAllowed = await jsonRequest(
      local.loopbackUrl,
      `/api/agent-flows/${flow.body.id}/runs/security-run`,
      { headers: capabilityHeaders(local.loopbackUrl) }
    );
    assert.equal(runDetailAllowed.response.status, 200);
    assert.doesNotMatch(
      JSON.stringify(runDetailAllowed.body),
      /private-(?:input|output)|input_path|output_path/
    );

    const snapshot = await jsonRequest(local.loopbackUrl, '/api/realtime-snapshot', {
      headers: capabilityHeaders(local.loopbackUrl),
    });
    assert.equal(snapshot.response.status, 200);
    assert.equal(snapshot.body.state.repos[0].repo_path, 'private-repository');
    assert.equal(
      snapshot.body.state.tabs.find((tab: any) => tab.id === tabId).copilot_project_path,
      null
    );
    assert.doesNotMatch(JSON.stringify(snapshot.body), /security-boundary-/);
    assert.doesNotMatch(JSON.stringify(snapshot.body), /input_path|output_path/);

    const sseDenied = await jsonRequest(local.loopbackUrl, '/api/events');
    assert.equal(sseDenied.response.status, 401);
    const sseSpoofed = await jsonRequest(local.loopbackUrl, '/api/events', {
      headers: capabilityHeaders('https://outside.invalid'),
    });
    assert.equal(sseSpoofed.response.status, 403);
    const sseSnapshot = await readSseSnapshot(
      local.loopbackUrl,
      capabilityHeaders()
    );
    assert.ok(sseSnapshot);
    assert.doesNotMatch(JSON.stringify(sseSnapshot), /security-boundary-/);
    assert.doesNotMatch(JSON.stringify(sseSnapshot), /input_path|output_path/);

    const wsUrl = local.loopbackUrl.replace(/^http/, 'ws') + '/ws';
    assert.equal((await websocketAttempt(wsUrl)).status, 401);
    assert.equal(
      (await websocketAttempt(wsUrl, {
        headers: capabilityHeaders('https://outside.invalid'),
      })).status,
      403
    );
    assert.equal(
      (await websocketAttempt(wsUrl, {
        headers: capabilityHeaders(),
      })).status,
      101
    );
    const browserSocket = await websocketAttempt(wsUrl, {
      headers: { Origin: local.loopbackUrl },
      protocols: [
        REALTIME_PROTOCOL,
        `${REALTIME_CAPABILITY_PREFIX}${TOKEN}`,
      ],
      requireSnapshot: true,
    });
    assert.equal(browserSocket.status, 101);
    assert.equal(browserSocket.protocol, REALTIME_PROTOCOL);
    assert.doesNotMatch(JSON.stringify(browserSocket.snapshot), /security-boundary-/);
    assert.doesNotMatch(JSON.stringify(browserSocket.snapshot), /input_path|output_path/);

    const external = externalIpv4();
    if (external) {
      await assert.rejects(
        fetch(`http://${external}:${local.port}/api/realtime-snapshot`, {
          headers: capabilityHeaders(TRUSTED_REMOTE_ORIGIN),
          signal: AbortSignal.timeout(1000),
        })
      );

      const remote = await startServer(
        'remote-opt-in',
        '0.0.0.0',
        TRUSTED_REMOTE_ORIGIN
      );
      try {
        const remoteUrl = `http://${external}:${remote.port}`;
        const missingOrigin = await jsonRequest(
          remoteUrl,
          '/api/realtime-snapshot',
          { headers: capabilityHeaders() }
        );
        assert.equal(missingOrigin.response.status, 403);
        const unlistedSameOrigin = await jsonRequest(
          remoteUrl,
          '/api/realtime-snapshot',
          { headers: capabilityHeaders(remoteUrl) }
        );
        assert.equal(unlistedSameOrigin.response.status, 403);
        const spoofedLoopbackContext = await rawJsonRequest(
          remoteUrl,
          '/api/realtime-snapshot',
          {
            headers: {
              Host: `127.0.0.1:${remote.port}`,
              ...capabilityHeaders(`http://127.0.0.1:${remote.port}`),
            },
          }
        );
        assert.equal(spoofedLoopbackContext.status, 403);
        const remoteBootstrap = await rawJsonRequest(
          remoteUrl,
          '/api/local-capability',
          {
            headers: {
              Host: `127.0.0.1:${remote.port}`,
              [LOCAL_BOOTSTRAP_HEADER]: '1',
            },
          }
        );
        assert.equal(remoteBootstrap.status, 403);
        const trustedOrigin = await jsonRequest(
          remoteUrl,
          '/api/realtime-snapshot',
          { headers: capabilityHeaders(TRUSTED_REMOTE_ORIGIN) }
        );
        assert.equal(trustedOrigin.response.status, 200);
        const remoteSseMissingOrigin = await jsonRequest(
          remoteUrl,
          '/api/events',
          { headers: capabilityHeaders() }
        );
        assert.equal(remoteSseMissingOrigin.response.status, 403);
        const remoteSse = await readSseSnapshot(
          remoteUrl,
          capabilityHeaders(TRUSTED_REMOTE_ORIGIN)
        );
        assert.ok(remoteSse);

        const remoteWs = remoteUrl.replace(/^http/, 'ws') + '/ws';
        assert.equal(
          (await websocketAttempt(remoteWs, {
            headers: capabilityHeaders(),
          })).status,
          403
        );
        assert.equal(
          (await websocketAttempt(remoteWs, {
            headers: capabilityHeaders(TRUSTED_REMOTE_ORIGIN),
          })).status,
          101
        );
      } finally {
        await stopServer(remote);
      }
    } else {
      console.log('  SKIP  non-loopback peer simulation (no external IPv4 interface)');
    }
  } finally {
    await stopServer(local);
    fs.rmSync(artifactRoot, { recursive: true, force: true });
  }

  console.log('\nPASS  local security boundary integration checks');
}

main().catch((error) => {
  console.error(error);
  fs.rmSync(artifactRoot, { recursive: true, force: true });
  process.exit(1);
});
