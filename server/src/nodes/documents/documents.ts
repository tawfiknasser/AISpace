import { Router, type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'crypto';
import path from 'path';
import fs from 'fs';
import { getDb } from '../../db/db';
import { createSession, getSession, updateSession, type SessionWithAgents } from '../sessions/sessions';
import {
  managedMarkdownPath, readManagedMarkdown, writeManagedMarkdown, openManagedMarkdown, MarkdownFileError,
} from './markdown-files';
import {
  linkDocumentSource, unlinkDocumentSource, syncDocumentSource, pickMarkdownFile, type DocumentSourceMode,
} from './document-sources';

interface StoredDocument {
  session_id: string;
  content: string;
  version: number;
  file_hash: string | null;
  file_version: number | null;
  file_error: string | null;
  source_path: string | null;
  source_mode: DocumentSourceMode | null;
  source_repo: string | null;
  source_branch: string | null;
  source_commit: string | null;
  source_synced_at: string | null;
  source_error: string | null;
  created_at: string;
  updated_at: string;
}
export interface MarkdownDocumentSource {
  path: string;
  mode: DocumentSourceMode;
  repo: string | null;
  branch: string | null;
  commit: string | null;
  synced_at: string | null;
  error: string | null;
}
export interface MarkdownDocument {
  session_id: string;
  name: string;
  content: string;
  version: number;
  local_file: { path: string; error: string | null } | null;
  /** Set while the document follows a file in a repository; edits then happen in that file. */
  source: MarkdownDocumentSource | null;
  created_at: string;
  updated_at: string;
}

function storedDocument(id: string): StoredDocument {
  if (getSession(id)?.kind !== 'document') throw new MarkdownFileError(404, 'Markdown document not found');
  const document = getDb().prepare('SELECT * FROM markdown_documents WHERE session_id = ?').get(id) as StoredDocument | undefined;
  if (!document) throw new MarkdownFileError(404, 'Markdown document content is missing');
  return document;
}

export function getDocument(id: string): MarkdownDocument {
  const row = storedDocument(id);
  return {
    session_id: id, name: getSession(id)!.name, content: row.content, version: row.version,
    local_file: row.file_hash ? { path: managedMarkdownPath(id), error: row.file_error } : null,
    source: row.source_path ? {
      path: row.source_path, mode: row.source_mode ?? 'working', repo: row.source_repo, branch: row.source_branch,
      commit: row.source_commit, synced_at: row.source_synced_at, error: row.source_error,
    } : null,
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

function validateContent(value: unknown): string {
  if (typeof value !== 'string' || value.includes('\0') || Buffer.byteLength(value, 'utf8') > 64 * 1024) {
    throw new MarkdownFileError(400, 'Use Markdown text up to 64 KB without binary data.');
  }
  return value;
}

function validateName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw new MarkdownFileError(400, 'A document name needs 1-200 characters.');
  }
  return value.trim();
}

export function createDocument(value: unknown): MarkdownDocument {
  if (!value || typeof value !== 'object') throw new MarkdownFileError(400, 'A Markdown document is required');
  const input = value as Record<string, unknown>;
  const name = validateName(input.name);
  const content = validateContent(input.content);
  if (input.tabId !== undefined && (typeof input.tabId !== 'string'
    || !getDb().prepare('SELECT 1 FROM tabs WHERE id = ?').get(input.tabId))) {
    throw new MarkdownFileError(400, 'Choose an existing project');
  }
  for (const key of ['posX', 'posY']) {
    if (input[key] !== undefined && (typeof input[key] !== 'number' || !Number.isFinite(input[key]))) {
      throw new MarkdownFileError(400, 'Document position must be finite');
    }
  }
  return getDb().transaction(() => {
    const session = createSession({
      name, tabId: input.tabId as string | undefined, posX: input.posX as number | undefined, posY: input.posY as number | undefined,
      cli: 'copilot',
    });
    getDb().prepare("UPDATE sessions SET kind = 'document' WHERE id = ?").run(session.id);
    const now = new Date().toISOString();
    getDb().prepare('INSERT INTO markdown_documents (session_id, content, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(session.id, content, now, now);
    return getDocument(session.id);
  })();
}

export function saveDocument(id: string, value: unknown): MarkdownDocument {
  if (!value || typeof value !== 'object') throw new MarkdownFileError(400, 'A document draft is required');
  const input = value as Record<string, unknown>;
  const content = validateContent(input.content);
  const name = input.name === undefined ? undefined : validateName(input.name);
  getDb().transaction(() => {
    const row = storedDocument(id);
    if (content !== row.content) assertNotFollowing(row);
    if (!Number.isSafeInteger(input.version) || input.version !== row.version) {
      throw new MarkdownFileError(409, 'This document changed elsewhere. Reload before saving your edits.');
    }
    if (content !== row.content || !row.source_path) {
      getDb().prepare('UPDATE markdown_documents SET content = ?, version = version + 1, updated_at = ? WHERE session_id = ?')
        .run(content, new Date().toISOString(), id);
    }
    if (name !== undefined) updateSession(id, { name });
  })();
  if (!storedDocument(id).source_path) syncDocumentFile(id);
  return getDocument(id);
}

function assertNotFollowing(row: StoredDocument): void {
  if (row.source_path) {
    throw new MarkdownFileError(409, `This document follows ${row.source_path}. Edit that file in its repository, or stop following it to edit here.`);
  }
}

export function prepareDocumentFile(id: string, replace = false): MarkdownDocument {
  const row = storedDocument(id);
  assertNotFollowing(row);
  const file = managedMarkdownPath(id);
  let expected = row.file_hash;
  if (replace) {
    expected = null;
    if (fs.existsSync(file)) {
      const local = readManagedMarkdown(file);
      const backup = path.join(path.dirname(file), `document-backup-${randomUUID()}.md`);
      writeManagedMarkdown(backup, local.content, null);
      expected = local.hash;
    }
  }
  const hash = writeManagedMarkdown(file, row.content, expected);
  getDb().prepare('UPDATE markdown_documents SET file_hash = ?, file_version = version, file_error = NULL WHERE session_id = ?').run(hash, id);
  return getDocument(id);
}

function syncDocumentFile(id: string): void {
  if (!storedDocument(id).file_hash) return;
  try { prepareDocumentFile(id); }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[documents] Local file was not updated:', message);
    getDb().prepare('UPDATE markdown_documents SET file_error = ? WHERE session_id = ?').run(message, id);
  }
}

export function reloadDocumentFile(id: string): MarkdownDocument {
  return getDb().transaction(() => {
    const row = storedDocument(id);
    assertNotFollowing(row);
    if (!row.file_hash) throw new MarkdownFileError(409, 'Link a local document file first');
    if (row.file_version !== row.version) {
      throw new MarkdownFileError(409, 'Both the document and local file changed. Keep your edits separately or replace the local file with the saved document; a backup will be kept.');
    }
    const local = readManagedMarkdown(managedMarkdownPath(id));
    const content = validateContent(local.content);
    if (local.hash !== row.file_hash) {
      getDb().prepare(`UPDATE markdown_documents SET content = ?, file_hash = ?, version = version + 1,
        file_version = version + 1, file_error = NULL, updated_at = ? WHERE session_id = ?`)
        .run(content, local.hash, new Date().toISOString(), id);
    }
    return getDocument(id);
  })();
}

export function documentsRouter(onChange: (session: SessionWithAgents, created: boolean) => void = () => {}): Router {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  const result = (document: MarkdownDocument, created = false) => {
    const session = getSession(document.session_id)!;
    onChange(session, created);
    return { document, session };
  };
  router.post('/', (req, res, next) => {
    try { res.status(201).json(result(createDocument(req.body), true)); } catch (error) { next(error); }
  });
  router.post('/pick-source', async (_req, res, next) => {
    try { res.json({ path: await pickMarkdownFile() }); } catch (error) { next(error); }
  });
  router.get('/:id', (req, res, next) => {
    try { res.json({ document: getDocument(req.params.id), session: getSession(req.params.id) }); } catch (error) { next(error); }
  });
  router.put('/:id', (req, res, next) => {
    try { res.json(result(saveDocument(req.params.id, req.body))); } catch (error) { next(error); }
  });
  router.post('/:id/file', async (req, res, next) => {
    try {
      const body = req.body ?? {};
      if (!body || typeof body !== 'object' || Array.isArray(body)
        || body.replace !== undefined && typeof body.replace !== 'boolean'
        || body.open !== undefined && typeof body.open !== 'boolean') throw new MarkdownFileError(400, 'open and replace must be booleans');
      const current = getDocument(req.params.id);
      if (current.source) {
        if (body.open !== true || body.replace === true) throw new MarkdownFileError(409, 'This document follows a repository file; edit that file directly.');
        await openManagedMarkdown(current.source.path);
        return res.json(result(current));
      }
      const document = current.local_file && !body.replace ? current : prepareDocumentFile(req.params.id, body.replace === true);
      if (body.open === true) await openManagedMarkdown(managedMarkdownPath(req.params.id));
      res.json(result(document));
    } catch (error) { next(error); }
  });
  router.post('/:id/file/reload', (req, res, next) => {
    try { res.json(result(reloadDocumentFile(req.params.id))); } catch (error) { next(error); }
  });
  router.post('/:id/source', async (req, res, next) => {
    try {
      storedDocument(req.params.id);
      await linkDocumentSource(req.params.id, req.body);
      res.json(result(getDocument(req.params.id)));
    } catch (error) { next(error); }
  });
  router.post('/:id/source/sync', async (req, res, next) => {
    try {
      if (!storedDocument(req.params.id).source_path) throw new MarkdownFileError(409, 'This document does not follow a file.');
      await syncDocumentSource(req.params.id);
      res.json(result(getDocument(req.params.id)));
    } catch (error) { next(error); }
  });
  router.delete('/:id/source', (req, res, next) => {
    try {
      storedDocument(req.params.id);
      unlinkDocumentSource(req.params.id);
      res.json(result(getDocument(req.params.id)));
    } catch (error) { next(error); }
  });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof MarkdownFileError) res.status(error.status).json({ error: error.message });
    else next(error);
  });
  return router;
}
