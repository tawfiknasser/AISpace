import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ModelSelect from '../src/components/common/ModelSelect';
import ScheduledAgentEditor from '../src/components/dialogs/ScheduledAgentEditor';
import TeamDialog from '../src/components/dialogs/TeamDialog';
import { MemberModel } from '../src/components/panels/HubPanel';
import { loadDefaultCli } from '../src/hooks/useCli';
import { emptyDraft } from '../src/lib/projects/scheduledAgents';
import type { Session, SessionCli } from '../src/types';

let checks = 0;
async function check(name: string, run: () => void | Promise<void>) {
  await run();
  checks++;
  console.log(`  PASS  ${name}`);
}

// Every answer also carries the local capability, which the first request asks for.
const LOCAL_CAPABILITY = {
  capability: 'test-capability', header: 'X-CLI-Manager-Capability',
  realtimeProtocol: 'cli-manager.realtime.v1', realtimeCapabilityPrefix: 'cli-manager.capability.',
};
const answer = (body: object, status = 200) => {
  (globalThis as any).fetch = async () => new Response(JSON.stringify({ ...LOCAL_CAPABILITY, ...body }), { status, headers: { 'Content-Type': 'application/json' } });
};
const useDefault = async (cli: SessionCli) => { answer({ cli, claudeModel: null }); await loadDefaultCli(); };
const options = (html: string, label: string) => {
  const select = html.match(new RegExp(`<select[^>]*aria-label="${label}"[^>]*>(.*?)</select>`))?.[1] ?? '';
  return [...select.matchAll(/<option[^>]*>(.*?)<\/option>/g)].map((match) => match[1]);
};

await check('without an answer the default CLI is Copilot, and later the last known one', async () => {
  answer({ error: 'down' }, 500);
  assert.equal(await loadDefaultCli(), 'copilot');
  await useDefault('claude');
  answer({ error: 'down' }, 500);
  assert.equal(await loadDefaultCli(), 'claude');
});

await check('only a CLI that can pick its own model offers "auto"', () => {
  const list = (cli: SessionCli, value = '') => options(renderToStaticMarkup(
    <ModelSelect aria-label="Model" cli={cli} value={value} models={['one']} empty="Default" onChange={() => {}} />), 'Model');
  assert.deepEqual(list('copilot'), ['Default', 'auto (Copilot picks)', 'one']);
  assert.deepEqual(list('copilot', 'auto'), ['Default', 'auto (Copilot picks)', 'one']);
  assert.deepEqual(list('claude'), ['Default', 'one']);
  assert.deepEqual(list('claude', 'auto'), ['Default', 'auto', 'one'], 'a saved value stays visible');
});

const team = () => renderToStaticMarkup(<TeamDialog tabId="tab" onCancel={() => {}} onCreated={() => {}} />);
const editor = () => renderToStaticMarkup(<ScheduledAgentEditor initial={emptyDraft()} isNew settings={null} saving={false} error={null}
  onSave={() => {}} onCancel={() => {}} onOpenSettings={() => {}} />);

await check('a new team and a scheduled agent offer Copilot choices when Copilot is the default', async () => {
  await useDefault('copilot');
  assert.deepEqual(options(team(), 'Team model'), ['Copilot default', 'auto (Copilot picks)']);
  assert.deepEqual(options(team(), 'Team reasoning effort'), ['Model default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.match(editor(), />Copilot default</);
});

await check('a new team and a scheduled agent offer Claude choices when Claude Code is the default', async () => {
  await useDefault('claude');
  assert.deepEqual(options(team(), 'Team model'), ['Claude default']);
  assert.deepEqual(options(team(), 'Team reasoning effort'), ['Model default', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.match(editor(), />Claude default</);
  assert.doesNotMatch(team() + editor(), /Copilot/);
});

await check('a team member gets the choices of the CLI it runs', () => {
  const member = (session: Partial<Session>) => renderToStaticMarkup(
    <MemberModel name="Tester" session={session as Session} busy={false} onSave={() => {}} />);
  assert.match(member({}), /title="Copilot keeps a session&#x27;s last model, so clearing this does not switch back\. Pick auto or a model to change it\."/);
  assert.ok(options(member({}), 'Tester reasoning effort').includes('minimal'));
  const claude = member({ cli: 'claude', reasoning_effort: 'none' });
  assert.match(claude, /Claude keeps a session&#x27;s last model.*Pick a model to change it/);
  assert.deepEqual(options(claude, 'Tester reasoning effort'), ['Effort: not set', 'none', 'low', 'medium', 'high', 'xhigh', 'max']);
});

console.log(`\n${checks}/${checks} CLI choice checks passed`);
