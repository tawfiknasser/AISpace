import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileUp, Upload, X } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { exportSpaceFile, fetchExportChoices, importSpaceFile, previewSpaceImport } from '../../lib/api/api';
import { requestTabsRefresh } from '../../hooks/useWebSocket';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';
import { flattenFolders } from '../panels/SpaceExplorer';
import {
  buildExportRequest, chosenDataBytes, defaultDataIds, formatBytes, groupExportNodes, parseSpaceFileText, summaryLines,
  type ExportChoices, type SpaceFileSummary,
} from '../../lib/projects/spaceTransfer';

/** Shows the export or import dialog that the store asks for. */
export default function SpaceTransferDialog() {
  const transfer = useStore((state) => state.spaceTransfer);
  const setSpaceTransfer = useStore((state) => state.setSpaceTransfer);
  if (!transfer) return null;
  const close = () => setSpaceTransfer(null);
  return transfer.mode === 'export'
    ? <ExportDialog key={transfer.tabId} tabId={transfer.tabId} onClose={close} />
    : <ImportDialog folderId={transfer.folderId} onClose={close} />;
}

function Frame({ title, subtitle, icon, busy, onClose, children, footer }: {
  title: string; subtitle: string; icon: React.ReactNode; busy: boolean; onClose: () => void;
  children: React.ReactNode; footer: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  return (
    <div
      className={`fixed inset-0 z-[95] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm ${PHONE_SHEET_BACKDROP}`}
      onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-canvas-border bg-canvas-surface shadow-2xl ${PHONE_SHEET_PANEL}`}
      >
        <div className="flex items-center gap-3 border-b border-canvas-border px-5 py-4">
          {icon}
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-canvas-text">{title}</h2>
            <p className="mt-0.5 text-[11px] text-canvas-muted">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="ml-auto rounded-md p-1.5 text-canvas-muted hover:bg-canvas-border hover:text-canvas-text disabled:opacity-40"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-xs text-canvas-text">{children}</div>
        <div className="flex items-center justify-end gap-2 border-t border-canvas-border px-5 py-3">{footer}</div>
      </div>
    </div>
  );
}

const buttonClass = 'rounded-lg border border-canvas-border px-3 py-1.5 text-xs text-canvas-text hover:border-canvas-accent disabled:opacity-40';
const primaryClass = 'flex items-center gap-1.5 rounded-lg bg-canvas-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40';

function ExportDialog({ tabId, onClose }: { tabId: string; onClose: () => void }) {
  const [choices, setChoices] = useState<ExportChoices | null>(null);
  const [included, setIncluded] = useState<Set<string>>(new Set());
  const [withData, setWithData] = useState<Set<string>>(new Set());
  const [brief, setBrief] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchExportChoices(tabId, controller.signal).then((loaded) => {
      setChoices(loaded);
      setIncluded(new Set(loaded.nodes.map((node) => node.id)));
      setWithData(defaultDataIds(loaded.nodes));
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not read the space');
    });
    return () => controller.abort();
  }, [tabId]);

  const groups = useMemo(() => groupExportNodes(choices?.nodes ?? []), [choices]);
  const toggle = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id); else next.delete(id);
    return next;
  };
  const dataBytes = choices ? chosenDataBytes(choices.nodes, included, withData) : 0;

  const download = async () => {
    if (!choices) return;
    setBusy(true);
    setError(null);
    try {
      const { blob, filename } = await exportSpaceFile(tabId, buildExportRequest(choices.nodes, included, withData, brief));
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export the space');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame
      title={choices ? `Export "${choices.space.name}"` : 'Export space'}
      subtitle="Save this space as a file that anyone can import."
      icon={<Download size={18} className="text-canvas-accent" />}
      busy={busy}
      onClose={onClose}
      footer={(
        <>
          {choices && dataBytes > 0 && <span className="mr-auto text-[11px] text-canvas-muted">Data: about {formatBytes(dataBytes)}</span>}
          <button type="button" onClick={onClose} disabled={busy} className={buttonClass}>Cancel</button>
          <button type="button" onClick={() => void download()} disabled={!choices || busy} className={primaryClass}>
            <Download size={12} /> {busy ? 'Exporting…' : 'Download file'}
          </button>
        </>
      )}
    >
      <p className="mb-3 rounded-lg border border-canvas-border bg-canvas-bg px-3 py-2 text-[11px] text-canvas-muted">
        Never in the file: chat history, AI session ids, tokens, session folders and repos, group chat posts and run history. Trigger paths, commands and repos go in only if you tick them.
      </p>
      {!choices && !error && <p className="text-canvas-muted">Loading…</p>}
      {choices && choices.nodes.length === 0 && <p className="text-canvas-muted">This space is empty. The file will hold only its settings.</p>}
      {groups.map((group) => {
        const all = group.nodes.every((node) => included.has(node.id));
        const some = group.nodes.some((node) => included.has(node.id));
        return (
          <section key={group.kind} className="mb-3" data-export-group={group.kind}>
            <label className="mb-1 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-canvas-muted">
              <input
                type="checkbox"
                aria-label={`Include all ${group.label.toLowerCase()}`}
                ref={(el) => { if (el) el.indeterminate = some && !all; }}
                checked={all}
                onChange={(event) => setIncluded((current) => group.nodes.reduce((set, node) => toggle(set, node.id, event.target.checked), current))}
              />
              {group.label} ({group.nodes.length})
            </label>
            <ul className="space-y-1 pl-5">
              {group.nodes.map((node) => (
                <li key={node.id} className="flex items-center gap-2" data-export-node={node.name}>
                  <label className="flex min-w-0 flex-1 items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Include ${node.name}`}
                      checked={included.has(node.id)}
                      onChange={(event) => setIncluded((current) => toggle(current, node.id, event.target.checked))}
                    />
                    <span className="truncate">{node.name}</span>
                  </label>
                  {node.data && (
                    <label
                      className={`flex shrink-0 items-center gap-1 text-[11px] ${included.has(node.id) && !node.data.tooBig ? 'text-canvas-text' : 'text-canvas-muted opacity-60'}`}
                      title={node.data.tooBig ? 'Too big to put in a file' : undefined}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Include ${node.data.label} of ${node.name}`}
                        disabled={!included.has(node.id) || node.data.tooBig}
                        checked={withData.has(node.id) && !node.data.tooBig}
                        onChange={(event) => setWithData((current) => toggle(current, node.id, event.target.checked))}
                      />
                      {node.data.label} · {node.data.tooBig ? 'too big' : formatBytes(node.data.bytes)}
                    </label>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {choices && choices.space.brief_bytes > 0 && (
        <label className="mt-2 flex items-center gap-2 border-t border-canvas-border pt-3">
          <input type="checkbox" checked={brief} onChange={(event) => setBrief(event.target.checked)} />
          Include the space brief ({formatBytes(choices.space.brief_bytes)})
        </label>
      )}
      {error && <p className="mt-2 text-[11px] text-red-400" role="alert">{error}</p>}
    </Frame>
  );
}

function ImportDialog({ folderId, onClose }: { folderId: string | null; onClose: () => void }) {
  const tabFolders = useStore((state) => state.tabFolders);
  const setActiveTab = useStore((state) => state.setActiveTab);
  const [file, setFile] = useState<unknown>(null);
  const [fileName, setFileName] = useState('');
  const [summary, setSummary] = useState<SpaceFileSummary | null>(null);
  const [name, setName] = useState('');
  const [galaxy, setGalaxy] = useState<string>(folderId ?? '');
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneNotes, setDoneNotes] = useState<string[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const pick = async (picked: File | undefined) => {
    if (!picked) return;
    setError(null);
    setSummary(null);
    setFile(null);
    setFileName(picked.name);
    setBusy(true);
    try {
      const parsed = parseSpaceFileText(await picked.text());
      const preview = await previewSpaceImport(parsed);
      setFile(parsed);
      setSummary(preview);
      setName(preview.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read the file');
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const result = await importSpaceFile(file, { name, folderId: galaxy || null });
      requestTabsRefresh();
      setActiveTab(result.id);
      if (result.notes.length > 0) setDoneNotes(result.notes);
      else onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import the space');
    } finally {
      setBusy(false);
    }
  };

  if (doneNotes) {
    return (
      <Frame
        title="Space imported"
        subtitle="It is open now. A few things need a look."
        icon={<Upload size={18} className="text-canvas-accent" />}
        busy={false}
        onClose={onClose}
        footer={<button type="button" onClick={onClose} className={primaryClass}>Done</button>}
      >
        <ul className="list-disc space-y-1 pl-4" data-import-notes="">
          {doneNotes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      </Frame>
    );
  }

  const lines = summary ? summaryLines(summary) : [];
  const dataLines = summary ? [
    summary.data.documents > 0 && `${summary.data.documents} with Markdown`,
    summary.data.functions > 0 && `${summary.data.functions} with code`,
    summary.data.databases > 0 && `${summary.data.databases} with rows`,
    summary.data.queue_items > 0 && `${summary.data.queue_items} queue items`,
    summary.data.brief && 'the space brief',
  ].filter(Boolean) as string[] : [];

  return (
    <Frame
      title="Import space"
      subtitle="Make a new space from a space file."
      icon={<Upload size={18} className="text-canvas-accent" />}
      busy={busy}
      onClose={onClose}
      footer={(
        <>
          <button type="button" onClick={onClose} disabled={busy} className={buttonClass}>Cancel</button>
          <button type="button" onClick={() => void runImport()} disabled={!summary || busy || !name.trim()} className={primaryClass}>
            <Upload size={12} /> {busy && summary ? 'Importing…' : 'Import'}
          </button>
        </>
      )}
    >
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        data-testid="space-import-file"
        onChange={(event) => { void pick(event.target.files?.[0]); event.target.value = ''; }}
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => { event.preventDefault(); setDragOver(false); void pick(event.dataTransfer.files[0]); }}
        disabled={busy}
        className={`flex w-full flex-col items-center gap-1 rounded-lg border border-dashed px-3 py-5 text-center ${dragOver ? 'border-canvas-accent bg-canvas-accent/10' : 'border-canvas-border hover:border-canvas-accent'}`}
      >
        <FileUp size={18} className="text-canvas-accent" />
        <span>{fileName || 'Choose a .aispace.json file'}</span>
        <span className="text-[11px] text-canvas-muted">or drop it here</span>
      </button>
      {busy && !summary && <p className="mt-2 text-canvas-muted">Reading…</p>}
      {summary && (
        <div className="mt-3 space-y-3" data-import-preview="">
          <div>
            <p className="font-medium">It holds</p>
            <p className="text-canvas-muted">{lines.length ? lines.join(', ') : 'No nodes, only settings'}</p>
            {dataLines.length > 0 && <p className="text-canvas-muted">Data: {dataLines.join(', ')}</p>}
            {summary.exported_at && <p className="text-[11px] text-canvas-muted">Exported {new Date(summary.exported_at).toLocaleString()}</p>}
          </div>
          {summary.notes.length > 0 && (
            <ul className="list-disc space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 py-2 pl-7 pr-3 text-[11px]">
              {summary.notes.map((note) => <li key={note}>{note}</li>)}
            </ul>
          )}
          <label className="block">
            <span className="mb-1 block text-[11px] text-canvas-muted">Space name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              className="w-full rounded-lg border border-canvas-border bg-canvas-bg px-2 py-1.5 text-xs text-canvas-text outline-none focus:border-canvas-accent"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-canvas-muted">Galaxy</span>
            <select
              value={galaxy}
              onChange={(event) => setGalaxy(event.target.value)}
              className="w-full rounded-lg border border-canvas-border bg-canvas-bg px-2 py-1.5 text-xs text-canvas-text"
            >
              <option value="">Top level</option>
              {flattenFolders(tabFolders).map(({ folder, depth }) => (
                <option key={folder.id} value={folder.id}>{`${'\u00a0\u00a0'.repeat(depth)}${folder.name}`}</option>
              ))}
            </select>
          </label>
        </div>
      )}
      {error && <p className="mt-2 text-[11px] text-red-400" role="alert">{error}</p>}
    </Frame>
  );
}
