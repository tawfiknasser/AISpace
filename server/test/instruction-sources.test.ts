import fs from 'fs';
import path from 'path';

const scratch = path.join(
  process.cwd(),
  '.test-artifacts',
  `instruction-sources-${process.pid}-${Date.now()}`
);
const home = path.join(scratch, 'home');
const repoPath = path.join(scratch, 'repo');
fs.mkdirSync(path.join(repoPath, '.github'), { recursive: true });
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.CLI_MANAGER_DB_PATH = path.join(scratch, 'test.db');

const { getDb } = require('../src/db/db');
const { createSession } = require('../src/nodes/sessions/sessions');
const { prepareSessionWorkspace } = require('../src/nodes/sessions/session-workspace');
const {
  getInstructionSources,
  openInstructionSource,
} = require('../src/instructions/instruction-sources');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

async function main() {
  const session = createSession({ name: 'Instruction source test', cli: 'copilot' });
  prepareSessionWorkspace(session.id, session.name);

  const instructions = 'x'.repeat(4500);
  fs.writeFileSync(path.join(repoPath, '.github', 'copilot-instructions.md'), instructions);
  fs.writeFileSync(path.join(repoPath, 'README.md'), 'short readme');

  const db = getDb();
  const tab = db.prepare('SELECT tab_id FROM sessions WHERE id = ?').get(session.id) as {
    tab_id: string;
  };
  db.prepare(
    `INSERT INTO repos (id, name, repo_path, source, remote_url, base_context)
     VALUES ('local-repo', 'Local repo', ?, 'local', NULL, ?)`
  ).run(repoPath, `${instructions.slice(0, 4000)}\n\n…(truncated)`);
  db.prepare('INSERT INTO tab_repos (tab_id, repo_id) VALUES (?, ?)').run(
    tab.tab_id,
    'local-repo'
  );

  const sources = getInstructionSources(session.id);
  const generated = sources.find((source: any) => source.id === 'workspace:copilot');
  const repoInstructions = sources.find(
    (source: any) => source.id === 'repo:local-repo:instructions'
  );
  const readme = sources.find((source: any) => source.id === 'repo:local-repo:readme');

  check('generated Copilot instructions are discoverable', generated?.can_open === true);
  check('generated sources have no repository owner', generated?.repository_id === null);
  check(
    'instruction-source DTOs do not expose filesystem paths',
    sources.every((source: any) => !Object.prototype.hasOwnProperty.call(source, 'path'))
      && !JSON.stringify(sources).includes(repoPath)
  );
  check('generated files are marked complete', generated?.truncated === false);
  check('repository instruction preview reports truncation', repoInstructions?.truncated === true);
  check(
    'repository-backed sources identify their owning repository',
    repoInstructions?.repository_id === 'local-repo'
      && readme?.repository_id === 'local-repo'
  );
  check(
    'truncation reason includes displayed and source sizes',
    repoInstructions?.truncation_reason.includes('4,000 of 4,500')
  );
  check('short README is marked complete', readme?.truncated === false);

  const claude = createSession({ name: 'Claude source test', cli: 'claude' });
  prepareSessionWorkspace(claude.id, claude.name, [], null, { cli: 'claude' });
  check(
    'a Claude session lists the files Claude reads',
    getInstructionSources(claude.id).slice(0, 2).map((source: any) => source.label).join() === 'CLAUDE.md,AGENTS.md'
  );

  const calls: { command: string; args: string[] }[] = [];
  const opener = ((command: string, args: string[], callback: (error: Error | null) => void) => {
    calls.push({ command, args });
    callback(null);
  }) as any;

  await openInstructionSource(
    session.id,
    'repo:local-repo:instructions',
    'file',
    opener
  );
  check(
    'open resolves the source id to the approved file only on the server',
    calls[0].args[0].endsWith('copilot-instructions.md')
  );
  check('opener receives the path as an argument, not a shell command', calls[0].args.length === 1);

  await openInstructionSource(
    session.id,
    'repo:local-repo:instructions',
    'folder',
    opener
  );
  check('folder action targets the containing directory', calls[1].args[0].endsWith('.github'));

  let rejectedUnknown = false;
  try {
    await openInstructionSource(session.id, '../../etc/passwd', 'file', opener);
  } catch {
    rejectedUnknown = true;
  }
  check('arbitrary paths are rejected because callers use source ids', rejectedUnknown);

  const outside = path.join(scratch, 'outside.md');
  fs.writeFileSync(outside, 'outside');
  fs.rmSync(path.join(repoPath, '.github', 'copilot-instructions.md'));
  fs.symlinkSync(outside, path.join(repoPath, '.github', 'copilot-instructions.md'));
  const afterSymlink = getInstructionSources(session.id);
  check(
    'symlinks escaping the approved repository root are not exposed',
    !afterSymlink.some((source: any) => source.id === 'repo:local-repo:instructions')
  );

  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} instruction source checks passed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
});
