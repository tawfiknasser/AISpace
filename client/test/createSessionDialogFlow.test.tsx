import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CreateSessionDialog from '../src/components/dialogs/CreateSessionDialog';
import { createSession, type CreateSessionRequest } from '../src/lib/api/api';
import { resetLocalCapability } from '../src/lib/api/localSecurity';
import { PERMISSION_OPTIONS } from '../src/lib/sessions/sessionPermissions';
import { loadDefaultCli } from '../src/hooks/useCli';
import type { PermissionMode, SessionCli } from '../src/types';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const render = () => renderToStaticMarkup(React.createElement(CreateSessionDialog, {
  defaultName: 'Session 1',
  tabId: 'project-1',
  onClose: () => undefined,
}));
// Every answer also carries the local capability, which the first request asks for.
const LOCAL_CAPABILITY = {
  capability: 'test-capability', header: 'X-CLI-Manager-Capability',
  realtimeProtocol: 'cli-manager.realtime.v1', realtimeCapabilityPrefix: 'cli-manager.capability.',
};
const useDefault = async (cli: SessionCli) => {
  (globalThis as any).fetch = async () => new Response(JSON.stringify({ ...LOCAL_CAPABILITY, cli, claudeModel: null }), {
    headers: { 'Content-Type': 'application/json' },
  });
  await loadDefaultCli();
};
const radio = (html: string, value: string) => html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))?.[0] ?? '';
const createButton = (html: string) => html.match(/<button type="submit"[^>]*>/)?.[0] ?? '';

const unknown = render();
check('no CLI is chosen or named, and nothing can be created, before the default is known',
  !radio(unknown, 'copilot').includes('checked') && !radio(unknown, 'claude').includes('checked') &&
  unknown.includes('The AI may pause to ask for clarification') &&
  createButton(unknown).includes('disabled=""'));

await useDefault('claude');
const claudeMarkup = render();
check('with Claude Code as the default the dialog opens on it, in its words',
  radio(claudeMarkup, 'claude').includes('checked') && radio(claudeMarkup, 'assisted').includes('checked') &&
  claudeMarkup.includes('Claude may pause to ask for clarification') &&
  claudeMarkup.includes('Claude makes reasonable assumptions and continues') &&
  claudeMarkup.includes('Claude asks before sensitive commands') &&
  claudeMarkup.includes('Equivalent to --dangerously-skip-permissions') &&
  !createButton(claudeMarkup).includes('disabled=""'));

await useDefault('copilot');
const markup = render();
check('with Copilot as the default the dialog opens on it, in its words',
  radio(markup, 'copilot').includes('checked') && radio(markup, 'ask').includes('checked') &&
  markup.includes('Copilot asks before sensitive commands') &&
  markup.includes('Equivalent to --yolo') &&
  !createButton(markup).includes('disabled=""'));

check('dialog exposes exactly two working styles',
  (markup.match(/Interactive/g) ?? []).length >= 1 &&
  (markup.match(/Independent/g) ?? []).length >= 1 &&
  markup.includes('Copilot may pause to ask for clarification') &&
  markup.includes('Copilot makes reasonable assumptions and continues'));
check('dialog exposes all permission presets independently of working style',
  PERMISSION_OPTIONS.length === 5 &&
  PERMISSION_OPTIONS.every((option) => markup.includes(option.label)));
check('dialog exposes no agent, repository, worktree, template, or container selector',
  !markup.includes('Project template') &&
  !markup.includes('Worktree') &&
  !markup.includes('Repository') &&
  !markup.includes('Container') &&
  !markup.includes('Agent pool'));

const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  calls.push({ input, init });
  const url = String(input);
  if (url === '/api/local-capability') {
    return new Response(JSON.stringify({
      capability: 'test-capability',
      header: 'X-CLI-Manager-Capability',
      realtimeProtocol: 'cli-manager.realtime.v1',
      realtimeCapabilityPrefix: 'cli-manager.capability.',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url === '/api/sessions') {
    return new Response(JSON.stringify({ id: 'created-session', name: 'created' }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({ error: `Unexpected URL ${url}` }), { status: 500 });
};

const modes = PERMISSION_OPTIONS.map((option) => option.value as PermissionMode);
const styles = [false, true];
for (const mode of modes) {
  for (const noAskUser of styles) {
    resetLocalCapability();
    calls.length = 0;
    const request: CreateSessionRequest = {
      name: `${mode}-${noAskUser ? 'independent' : 'interactive'}`,
      tabId: 'project-1',
      permissionMode: mode,
      noAskUser,
    };
    await createSession(request);
    const createCall = calls.find((call) => String(call.input) === '/api/sessions');
    const payload = JSON.parse(String(createCall?.init?.body ?? '{}'));
    const headers = new Headers(createCall?.init?.headers);
    check(`API payload preserves ${mode} ${noAskUser ? 'Independent' : 'Interactive'}`,
      createCall?.init?.method === 'POST' &&
      headers.get('Content-Type') === 'application/json' &&
      headers.get('X-CLI-Manager-Capability') === 'test-capability' &&
      payload.name === request.name &&
      payload.tabId === 'project-1' &&
      payload.permission_mode === mode &&
      payload.no_ask_user === (noAskUser ? 1 : 0));
  }
}

console.log(`\n${total - failed}/${total} create-session dialog checks passed`);
process.exit(failed === 0 ? 0 : 1);
