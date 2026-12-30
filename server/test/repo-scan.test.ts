import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-repo-scan-'));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'repos.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'ws');

const { scanRepo } = require('../src/projects/repos') as typeof import('../src/projects/repos');

/** A local repository with these files. */
function repo(name: string, files: Record<string, string>): string {
  const dir = path.join(root, name);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

async function scan(dir: string) {
  const result = await scanRepo(dir);
  if (typeof result === 'string') throw new Error(`Scan failed: ${result}`);
  return result;
}

const described = (description: string) => `---\ndescription: ${description}\n---\nBody\n`;

async function main() {
  // A repository set up for Claude Code only.
  const claude = await scan(repo('claude', {
    'CLAUDE.md': 'Use tabs.',
    '.claude/agents/reviewer.md': described('Reviews changes'),
    '.claude/skills/release/SKILL.md': described('Cuts a release'),
  }));
  assert.match(claude.baseContext, /Use tabs\./);
  assert.deepEqual(claude.agents.map((agent) => [agent.name, agent.description]), [['reviewer', 'Reviews changes']]);
  assert.deepEqual(claude.skills.map((skill) => [skill.name, skill.description]), [['release', 'Cuts a release']]);

  // With both, Copilot's files win and only what they lack is added.
  const both = await scan(repo('both', {
    '.github/copilot-instructions.md': 'Use spaces.',
    'CLAUDE.md': 'Use tabs.',
    '.github/agents/reviewer.agent.md': described('Copilot reviewer'),
    '.claude/agents/reviewer.md': described('Claude reviewer'),
    '.claude/agents/tester.md': described('Runs tests'),
    '.github/skills/release/SKILL.md': described('Copilot release'),
    '.claude/skills/release/SKILL.md': described('Claude release'),
  }));
  assert.match(both.baseContext, /Use spaces\./);
  assert.doesNotMatch(both.baseContext, /Use tabs\./);
  assert.deepEqual(both.agents.map((agent) => agent.description), ['Copilot reviewer', 'Runs tests']);
  assert.deepEqual(both.skills.map((skill) => skill.description), ['Copilot release']);

  console.log('repo scan tests passed');
}

main()
  .finally(() => fs.rmSync(root, { recursive: true, force: true }))
  .catch((error) => { console.error(error); process.exitCode = 1; });
