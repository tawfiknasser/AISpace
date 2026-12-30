import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getReposForSession, type Repo } from '../projects/repos';
import { sessionCli } from '../cli/session-cli';
import { getSession } from '../nodes/sessions/sessions';
import { getWorkspaceDir } from '../nodes/sessions/session-workspace';

export type InstructionSourceKind =
  | 'generated-copilot'
  | 'generated-claude'
  | 'generated-agents'
  | 'repository-instructions'
  | 'repository-readme';

export interface InstructionSource {
  id: string;
  kind: InstructionSourceKind;
  label: string;
  origin: string;
  repository_id: string | null;
  exists: boolean;
  can_open: boolean;
  displayed_characters: number | null;
  total_characters: number | null;
  truncated: boolean;
  truncation_reason: string | null;
}

export type InstructionSourceOpenAction = 'file' | 'folder';
type ExecFileLike = typeof execFile;
interface ResolvedInstructionSource extends InstructionSource {
  targetPath: string | null;
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function readLength(filePath: string): number | null {
  try {
    return fs.readFileSync(filePath, 'utf8').trim().length;
  } catch {
    return null;
  }
}

function localSource(
  id: string,
  kind: InstructionSourceKind,
  label: string,
  origin: string,
  root: string,
  relativePath: string,
  displayLimit: number | null,
  repositoryId: string | null
): ResolvedInstructionSource | null {
  const candidate = path.resolve(root, relativePath);
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;

  const realRoot = fs.realpathSync(root);
  const realPath = fs.realpathSync(candidate);
  if (!isWithin(realRoot, realPath)) return null;

  const totalCharacters = readLength(realPath);
  const truncated =
    displayLimit !== null &&
    totalCharacters !== null &&
    totalCharacters > displayLimit;

  return {
    id,
    kind,
    label,
    origin,
    repository_id: repositoryId,
    targetPath: realPath,
    exists: true,
    can_open: true,
    displayed_characters:
      displayLimit === null || totalCharacters === null
        ? totalCharacters
        : Math.min(totalCharacters, displayLimit),
    total_characters: totalCharacters,
    truncated,
    truncation_reason: truncated
      ? `The Session Context preview is limited to the first ${displayLimit.toLocaleString()} of ${totalCharacters.toLocaleString()} characters. The source file is complete.`
      : null,
  };
}

function generatedSources(sessionId: string): ResolvedInstructionSource[] {
  const workspace = getWorkspaceDir(sessionId);
  return [
    sessionCli(getSession(sessionId)) === 'claude'
      ? localSource(
          'workspace:claude',
          'generated-claude',
          'CLAUDE.md',
          'Generated session workspace',
          workspace,
          'CLAUDE.md',
          null,
          null
        )
      : localSource(
          'workspace:copilot',
          'generated-copilot',
          'Copilot instructions',
          'Generated session workspace',
          workspace,
          '.github/copilot-instructions.md',
          null,
          null
        ),
    localSource(
      'workspace:agents',
      'generated-agents',
      'AGENTS.md',
      'Generated session workspace',
      workspace,
      'AGENTS.md',
      null,
      null
    ),
  ].filter((source): source is ResolvedInstructionSource => source !== null);
}

function repoSources(repo: Repo): ResolvedInstructionSource[] {
  if (repo.source !== 'local') {
    const truncated = repo.base_context?.includes('…(truncated)') ?? false;
    return repo.base_context
      ? [{
          id: `repo:${repo.id}:remote`,
          kind: 'repository-instructions',
          label: 'Imported repository context',
          origin: repo.name,
          repository_id: repo.id,
          targetPath: null,
          exists: false,
          can_open: false,
          displayed_characters: null,
          total_characters: null,
          truncated,
          truncation_reason: truncated
            ? 'This remote repository preview was capped while it was imported. No local source file is available to open.'
            : null,
        }]
      : [];
  }

  let instructionPath: string | null = null;
  for (const candidate of ['.github/copilot-instructions.md', 'AGENTS.md']) {
    if (fs.existsSync(path.join(repo.repo_path, candidate))) {
      instructionPath = candidate;
      break;
    }
  }

  return [
    instructionPath
      ? localSource(
          `repo:${repo.id}:instructions`,
          'repository-instructions',
          instructionPath,
          repo.name,
          repo.repo_path,
          instructionPath,
          4000,
          repo.id
        )
      : null,
    localSource(
      `repo:${repo.id}:readme`,
      'repository-readme',
      'README.md',
      repo.name,
      repo.repo_path,
      'README.md',
      2000,
      repo.id
    ),
  ].filter((source): source is ResolvedInstructionSource => source !== null);
}

function getResolvedInstructionSources(sessionId: string): ResolvedInstructionSource[] {
  return [
    ...generatedSources(sessionId),
    ...getReposForSession(sessionId).flatMap(repoSources),
  ];
}

export function getInstructionSources(sessionId: string): InstructionSource[] {
  return getResolvedInstructionSources(sessionId).map((source) => {
    const { targetPath: _targetPath, ...publicSource } = source;
    return publicSource;
  });
}

function resolveOpenTarget(
  sessionId: string,
  sourceId: string,
  action: InstructionSourceOpenAction
): string {
  const source = getResolvedInstructionSources(sessionId).find((item) => item.id === sourceId);
  if (!source) throw new Error('Instruction source was not found for this session');
  if (!source.can_open || !source.targetPath) {
    throw new Error('This instruction source does not have a local file to open');
  }

  const realPath = fs.realpathSync(source.targetPath);
  if (!fs.statSync(realPath).isFile()) throw new Error('Instruction source is not a file');
  return action === 'folder' ? path.dirname(realPath) : realPath;
}

function openCommand(target: string): { command: string; args: string[] } {
  if (process.platform === 'darwin') return { command: 'open', args: [target] };
  if (process.platform === 'win32') return { command: 'explorer.exe', args: [target] };
  return { command: 'xdg-open', args: [target] };
}

export async function openInstructionSource(
  sessionId: string,
  sourceId: string,
  action: InstructionSourceOpenAction,
  opener: ExecFileLike = execFile
): Promise<void> {
  if (action !== 'file' && action !== 'folder') {
    throw new Error('action must be "file" or "folder"');
  }
  const target = resolveOpenTarget(sessionId, sourceId, action);
  const { command, args } = openCommand(target);
  await promisify(opener)(command, args);
}
