import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-workspace-')));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'workspace.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'ws');
delete process.env.PORT;

const { prepareSessionWorkspace, BUILT_IN_SKILLS } = require('../src/nodes/sessions/session-workspace');

const TOKEN = 'test-token';
const agents = [
  { name: 'Coder + Reviewer', description: 'Writes code', role: 'primary', persona: 'You write "clean" code.', focus: 'Quality', style: 'Short' },
  { name: 'Tester', description: 'Tests things', role: 'sub', focus: 'Edge cases' },
];
const context = {
  containerName: 'Shared notes',
  containerKind: 'context',
  containerDefinition: 'Work in pairs.',
  customRelationships: [{ name: 'Feeds', definition: 'Use the plan.', sourceName: 'Planner' }],
  allowedSubagents: ['explore'],
  tabName: 'Shop',
  tabContext: 'Build the shop.',
  skills: [{ name: 'Triage', description: 'Sort "bugs"', content: 'Sort them.' }],
  repos: [{ name: 'shop', path: '/repos/shop', remoteUrl: 'https://example.com/shop.git', baseContext: 'Use tabs.' }],
  sources: [{ name: 'Docs', kind: 'web', provider: null, url: 'https://example.com/docs', notes: 'Start here.' }],
  worktree: {
    sessionId: 'a', linked: true, groupSessionIds: ['a', 'b'], sessions: [{ id: 'a', name: 'Me' }, { id: 'b', name: 'Peer' }],
    status: 'resolved', worktreePath: '/repos/shop', repo: { name: 'shop', repo_path: '/repos/shop', remote_url: null }, localRepos: [], detail: '',
  },
  teams: [{ id: 'team-1', name: 'Crew', goal: 'Ship', isLead: false, leadName: 'Boss', role: 'Tester', instructions: 'Test it.', requirePlan: true, checkCommand: 'npm test' }],
  injectors: [{ name: 'Tone', body: 'Be brief.', from: 'space' }],
};

function files(dir: string): string[] {
  return (fs.readdirSync(dir, { recursive: true }) as string[])
    .filter((name) => fs.statSync(path.join(dir, name)).isFile() && !name.startsWith('.git' + path.sep))
    .map((name) => name.split(path.sep).join('/'))
    .sort();
}

/** Every file with its text; built-in skills are copies of .github/skills, so only their names matter. */
function snapshot(dir: string): string {
  return files(dir).map((name) => {
    const copied = BUILT_IN_SKILLS.some((skill: { name: string }) => name.includes(`skills/${skill.name}/`));
    const text = copied ? '(copied)' : fs.readFileSync(path.join(dir, name), 'utf8').split(root).join('<root>');
    return `===== ${name}\n${text}`;
  }).join('\n');
}

const read = (dir: string, name: string) => fs.readFileSync(path.join(dir, name), 'utf8');
const exists = (dir: string, name: string) => fs.existsSync(path.join(dir, name));

function main() {
  // Copilot sessions keep exactly the files they had before Claude got its own
  // layout. After a wanted change, refresh with UPDATE_FIXTURES=1.
  const copilot = prepareSessionWorkspace('copilot-session', 'Shop work', agents, TOKEN, context);
  const fixture = path.join(__dirname, 'fixtures', 'copilot-workspace.txt');
  if (process.env.UPDATE_FIXTURES) fs.writeFileSync(fixture, snapshot(copilot));
  assert.equal(snapshot(copilot), fs.readFileSync(fixture, 'utf8').replace(/\r\n/g, '\n'));

  // Claude gets its own layout: every instruction once, and nothing about Copilot.
  const claudeContext = { ...context, cli: 'claude' };
  const claude = prepareSessionWorkspace('claude-session', 'Shop work', agents, TOKEN, claudeContext);
  const skills = ['ai-space-cognition', 'ai-space-extras', 'ai-space-group-chat', 'ai-space-messages', 'ai-space-team', 'triage'];
  const claudeFiles = [
    '.claude/agents/coder-reviewer.md',
    '.claude/agents/tester.md',
    '.claude/ai-space-files.json',
    ...skills.map((name) => `.claude/skills/${name}/SKILL.md`),
    '.github/ai-space/listen.ps1',
    '.github/ai-space/listen.sh',
    'AGENTS.md',
    'CLAUDE.md',
  ];
  assert.deepEqual(files(claude), claudeFiles);
  for (const name of claudeFiles) {
    assert.doesNotMatch(read(claude, name).split(root).join(''), /copilot|\.github\/(skills|agents)/i, `${name} speaks to Claude`);
  }
  assert.equal(read(claude, 'CLAUDE.md'), '# AI Space session\n\n@AGENTS.md\n');
  const instructions = read(claude, 'AGENTS.md');
  const headings = instructions.split('\n').filter((line) => /^#{1,3} /.test(line));
  assert.deepEqual(headings.filter((line, i) => headings.indexOf(line) !== i), [], 'no section is there twice');
  // Everything Copilot is told in its two files, Claude is told in this one.
  for (const heading of [...read(copilot, 'AGENTS.md').split('\n'), ...read(copilot, '.github/copilot-instructions.md').split('\n')].filter((line) => /^#{1,3} /.test(line))) {
    if (['# AI Space Session Instructions', '## Your Identity', '### Context sharing', '### Important'].includes(heading)) continue;
    assert.ok(headings.includes(heading), `Claude misses "${heading}"`);
  }
  assert.match(instructions, /They are in `\.claude\/skills\/<name>\/SKILL\.md`/);
  assert.match(instructions, /\(`claude -p`, a prompt that/);
  assert.match(instructions, /`run_in_background`/);
  assert.match(read(copilot, 'AGENTS.md'), /\(`copilot -p`, a prompt that/);

  // A refresh drops what AI Space no longer writes and keeps what others added.
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(claude, name)), { recursive: true });
    fs.writeFileSync(path.join(claude, name), text);
  };
  put('.claude/skills/mine/SKILL.md', 'my skill');
  put('.claude/agents/helper.md', 'my agent');
  put('.claude/settings.json', '{}');
  put('.github/skills/notes/SKILL.md', 'my notes');
  fs.appendFileSync(path.join(claude, 'CLAUDE.md'), '\n## My notes\n\nUse tabs.\n');
  const refreshed = { ...claudeContext, skills: [{ name: 'Helper skill', description: null, content: 'Help.' }] };
  prepareSessionWorkspace('claude-session', 'Shop work', [agents[1]], TOKEN, refreshed);
  prepareSessionWorkspace('claude-session', 'Shop work', [agents[1]], TOKEN, refreshed);
  assert.equal(exists(claude, '.claude/skills/triage'), false);
  assert.equal(exists(claude, '.claude/agents/coder-reviewer.md'), false);
  assert.ok(exists(claude, '.claude/skills/helper-skill/SKILL.md'));
  assert.equal(read(claude, 'CLAUDE.md'), '# AI Space session\n\n@AGENTS.md\n\n## My notes\n\nUse tabs.\n');

  // A skill or agent of the user's own wins over a project one with the same name.
  prepareSessionWorkspace('claude-session', 'Shop work', [{ name: 'Helper', description: null, role: 'primary' }], TOKEN,
    { ...claudeContext, skills: [{ name: 'Mine', description: null, content: 'Not yours.' }] });
  assert.equal(read(claude, '.claude/skills/mine/SKILL.md'), 'my skill');
  assert.equal(read(claude, '.claude/agents/helper.md'), 'my agent');

  // A name in the list never leads out of the folder, and a broken list removes nothing.
  put('.claude/ai-space-files.json', JSON.stringify({ skills: ['../../outside', 'mine/..', 7], agents: ['../settings'] }));
  put('outside/keep.txt', 'keep');
  prepareSessionWorkspace('claude-session', 'Shop work', agents, TOKEN, claudeContext);
  assert.ok(exists(claude, 'outside/keep.txt') && exists(claude, '.claude/skills/mine/SKILL.md'));
  put('.claude/ai-space-files.json', '{broken');
  prepareSessionWorkspace('claude-session', 'Shop work', agents, TOKEN, claudeContext);
  assert.ok(exists(claude, '.claude/skills/mine/SKILL.md'));
  fs.rmSync(path.join(claude, 'outside'), { recursive: true });

  // Switching to Copilot leaves Copilot's files and the user's own.
  const own = ['.claude/agents/helper.md', '.claude/settings.json', '.claude/skills/mine/SKILL.md', 'CLAUDE.md'];
  const fresh = prepareSessionWorkspace('switched', 'Shop work', agents, TOKEN, claudeContext);
  prepareSessionWorkspace('switched', 'Shop work', agents, TOKEN, context);
  assert.deepEqual(files(fresh), files(copilot));
  assert.equal(exists(fresh, '.claude'), false);
  for (const name of own) {
    fs.mkdirSync(path.dirname(path.join(fresh, name)), { recursive: true });
    fs.writeFileSync(path.join(fresh, name), 'own');
  }
  prepareSessionWorkspace('switched', 'Shop work', agents, TOKEN, context);
  assert.deepEqual(files(fresh), [...files(copilot), ...own].sort());

  // And back: Copilot's files go, the user's CLAUDE.md gets the import in front.
  prepareSessionWorkspace('switched', 'Shop work', agents, TOKEN, claudeContext);
  assert.deepEqual(files(fresh), [...claudeFiles, ...own.slice(0, 3)].sort());
  assert.equal(read(fresh, 'CLAUDE.md'), '# AI Space session\n\n@AGENTS.md\n\nown');
  prepareSessionWorkspace('switched', 'Shop work', agents, TOKEN, context);
  assert.equal(read(fresh, 'CLAUDE.md'), 'own');

  // A workspace from before this layout moves to it, whichever CLI runs next.
  for (const cli of ['claude', 'copilot']) {
    const old = prepareSessionWorkspace(`old-${cli}`, 'Shop work', agents, TOKEN, context);
    fs.cpSync(path.join(old, '.github', 'skills'), path.join(old, '.claude', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(old, '.claude', 'agents'));
    fs.writeFileSync(path.join(old, '.claude', 'agents', 'tester.md'), 'old');
    fs.writeFileSync(path.join(old, 'CLAUDE.md'), [
      '# AI Space session', '', 'Your instructions are in these files. Follow them as if they were written here.', '',
      '@.github/copilot-instructions.md', '@AGENTS.md', '',
      'Your AI Space skills are in `.claude/skills/` (the same skills as `.github/skills/`).', '',
    ].join('\n'));
    prepareSessionWorkspace(`old-${cli}`, 'Shop work', agents, TOKEN, { ...context, cli });
    assert.deepEqual(files(old), cli === 'claude' ? claudeFiles : files(copilot));
    if (cli === 'claude') assert.equal(read(old, 'CLAUDE.md'), read(claude, 'CLAUDE.md').split('\n## My')[0]);
  }

  console.log('session workspace tests passed');
}

try {
  main();
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
