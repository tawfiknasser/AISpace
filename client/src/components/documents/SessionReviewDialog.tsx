import React, { useEffect, useRef, useState } from 'react';
import {
  Code2, Copy, Download, FilePlus2, GitBranch, Loader2, Maximize2, MessageSquare, Minimize2, Plus, RefreshCw,
  ScrollText, Send, SquareTerminal, Type, X,
} from 'lucide-react';
import { useStore } from '../../lib/state/store';
import {
  cancelReview, createReview, downloadReview, fetchReview, fetchReviews, saveReviewRound,
  discussReviewComments, updateReviewComment,
  reviewLocalFile, applyReviewDocument, fetchReviewRuns, exportToDocument, documentToSession,
} from '../../lib/api/api';
import { useCliModels, useDefaultCli } from '../../hooks/useCli';
import { SESSION_CLI_INFO, sessionCliName } from '../../lib/sessions/sessionCli';
import { readUiPreference, writeUiPreference } from '../../lib/state/uiPersistence';
import { MarkdownReview, type ComposerAnchor } from './MarkdownReview';
import { MarkdownWidthToggle, useMarkdownWide } from './MarkdownWidth';
import { ReviewThread, timeLabel } from './ReviewThread';
import type { AnswerReview, ReviewComment, ReviewRound, ReviewRun, ReviewSummary, SessionCli } from '../../types';

const button = 'inline-flex items-center justify-center gap-1.5 rounded-md border border-canvas-border px-3 py-1.5 text-xs hover:bg-canvas-border disabled:opacity-40 disabled:cursor-not-allowed';
const SIZE_KEY = 'ai-space.review-dialog.size';
const ASIDE_KEY = 'ai-space.review-dialog.aside';
const MODEL_KEY = 'ai-space.review-dialog.model';
// Each CLI has its own models, so each remembers its own choice.
const modelKey = (cli: SessionCli) => (cli === 'copilot' ? MODEL_KEY : `${MODEL_KEY}.${cli}`);
const savedModel = (cli: SessionCli | null) => (cli ? readUiPreference(modelKey(cli), '', isString) : '');
const VIEW_KEY = 'ai-space.review-dialog.view';
type TextView = 'formatted' | 'source';
const isTextView = (value: unknown): value is TextView => value === 'formatted' || value === 'source';
/** Turns selected text into a Markdown quote that starts a new comment. */
export const quoteSelection = (quote?: string) => quote?.trim()
  ? `${quote.trim().split('\n').map((line) => `> ${line}`.trimEnd()).join('\n')}\n\n` : '';
const MIN_WIDTH = 560;
const MIN_HEIGHT = 380;

type Size = { width: number; height: number };
type Frame = Size & { left: number; top: number };
const isSize = (value: unknown): value is Size => !!value && typeof value === 'object'
  && Number.isFinite((value as Size).width) && Number.isFinite((value as Size).height);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isString = (value: unknown): value is string => typeof value === 'string';

export function ReviewLines({
  round, comments, editable, onComment, onEdit, onDelete, onReply, onResolve, composer = null, composerNode = null,
}: {
  round: ReviewRound;
  comments: ReviewComment[];
  editable: boolean;
  onComment: (line: number) => void;
  onEdit: (comment: ReviewComment) => void;
  onDelete: (id: string) => void;
  onReply?: (comment: ReviewComment) => void;
  onResolve?: (comment: ReviewComment) => void;
  composer?: ComposerAnchor | null;
  composerNode?: React.ReactNode;
}) {
  const byLine = new Map<number, ReviewComment[]>();
  for (const comment of comments) byLine.set(comment.line, [...(byLine.get(comment.line) ?? []), comment]);
  const lines = round.content.split('\n');
  const anchor = composer?.replyTo ?? composer?.id;
  const wanted = composer ? comments.find((comment) => comment.id === anchor)?.line ?? composer.line : null;
  const composerLine = wanted === null ? null : Math.min(Math.max(1, wanted), lines.length);
  const actions = { onEdit, onDelete, onReply, onResolve };
  return <div className="font-mono text-xs leading-6" aria-label="Answer with line comments">
    {lines.map((line, index) => (
      <React.Fragment key={index}>
        <div className="group flex hover:bg-canvas-border/30">
          <button type="button" disabled={!editable} onClick={() => onComment(index + 1)}
            aria-label={`Comment on line ${index + 1}`}
            title={editable ? `Add comment on line ${index + 1}` : `Line ${index + 1}`}
            className="w-14 shrink-0 text-right pr-3 text-canvas-muted hover:text-canvas-accent disabled:cursor-default">
            {index + 1}
          </button>
          <span className="whitespace-pre-wrap break-words min-w-0 flex-1 pr-3">{line || ' '}</span>
          {editable && <button type="button" onClick={() => onComment(index + 1)}
            aria-label={`Add comment on line ${index + 1}`}
            className="w-7 shrink-0 text-canvas-accent opacity-0 group-hover:opacity-100 focus:opacity-100"><Plus size={14} /></button>}
        </div>
        {byLine.get(index + 1)?.map((comment) => (
          <ReviewThread key={comment.id} comment={comment} editable={editable} actions={actions} className="ml-14 mr-4 my-3" />
        ))}
        {composerLine === index + 1 && composerNode && <div className="ml-14 mr-4 my-3 font-sans">{composerNode}</div>}
      </React.Fragment>
    ))}
  </div>;
}

function duration(run: ReviewRun): string {
  const end = run.finished_at ? Date.parse(run.finished_at) : Date.now();
  const seconds = Math.max(0, Math.round((end - Date.parse(run.started_at)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** The progress log of AI runs started from this review: status lines, thinking, and output as it streams. */
export function ReviewRunLog({ runs, selectedId, onSelect, onClose, loading }: {
  runs: ReviewRun[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
  loading: boolean;
}) {
  const run = runs.find((item) => item.id === selectedId) ?? runs[0];
  const name = sessionCliName(run?.cli);
  const { reviewEventLog } = SESSION_CLI_INFO[run?.cli ?? 'copilot'];
  const output = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (run?.state === 'running' && output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [run?.output, run?.state]);
  return <div className="p-4 space-y-3 text-xs font-sans" aria-label="AI run log">
    <div className="flex flex-wrap items-center gap-2">
      <ScrollText size={15} className="text-canvas-accent" />
      <h3 className="font-semibold text-sm">AI run log</h3>
      {runs.length > 1 && <select aria-label="AI run" value={run?.id ?? ''} onChange={(event) => onSelect(event.target.value)}
        className="bg-canvas-bg border border-canvas-border rounded p-1 max-w-72">
        {runs.map((item) => <option key={item.id} value={item.id}>
          {timeLabel(item.started_at)} · {item.action === 'comments' ? 'replies' : 'revision'} · {item.model ?? 'default model'} · {item.state}
        </option>)}
      </select>}
      <button type="button" className={`${button} ml-auto`} onClick={onClose}>Back to review</button>
    </div>
    {!run ? <p className="text-canvas-muted">{loading ? 'Loading runs...' : 'No AI runs yet. Ask AI to reply or revise, then follow its progress here.'}</p> : <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-canvas-muted">Status</dt>
        <dd className={run.state === 'failed' ? 'text-red-300' : run.state === 'running' ? 'text-amber-300' : 'text-emerald-300'}>
          {run.state === 'running' ? <span className="inline-flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Running · {duration(run)}</span>
            : `${run.state === 'failed' ? 'Failed' : 'Finished'} after ${duration(run)}`}
        </dd>
        <dt className="text-canvas-muted">Task</dt><dd>{run.action === 'comments' ? 'Reply to comments' : 'Write a revision'}</dd>
        <dt className="text-canvas-muted">Model</dt><dd>{run.model ?? `Default (your ${name} setting)`}</dd>
        <dt className="text-canvas-muted">{name} session</dt>
        <dd className="break-all">{run.copilot_session_id ? <>
          {run.copilot_session_id}
          <button type="button" className="ml-2 text-canvas-muted hover:text-canvas-text align-middle" aria-label={`Copy ${name} session ID`}
            title="Copy session ID" onClick={() => void navigator.clipboard?.writeText(run.copilot_session_id!)}><Copy size={12} /></button>
          {reviewEventLog && <span className="block text-[10px] text-canvas-muted">Full event log: {reviewEventLog(run.copilot_session_id)}</span>}
        </> : reviewEventLog ? 'Starting...' : 'Not saved. This log is the only record of the run.'}</dd>
      </dl>
      {run.error && <p role="alert" className="text-red-300 whitespace-pre-wrap">{run.error}</p>}
      <section>
        <h4 className="font-semibold mb-1">Progress</h4>
        <pre className="font-mono text-[11px] bg-canvas-bg border border-canvas-border rounded p-2 whitespace-pre-wrap max-h-40 overflow-auto">{run.log || `Waiting for ${name}...`}</pre>
      </section>
      {!!run.reasoning && <details open={run.state === 'running'}>
        <summary className="cursor-pointer font-semibold">Thinking ({run.reasoning.length.toLocaleString()} characters)</summary>
        <pre className="mt-1 font-mono text-[11px] bg-canvas-bg border border-canvas-border rounded p-2 whitespace-pre-wrap max-h-56 overflow-auto text-canvas-muted">{run.reasoning}</pre>
      </details>}
      <section>
        <h4 className="font-semibold mb-1">{run.state === 'running' ? 'Answer so far' : 'Answer'}</h4>
        <pre ref={output} className="font-mono text-[11px] bg-canvas-bg border border-canvas-border rounded p-2 whitespace-pre-wrap max-h-80 overflow-auto">{run.output || (run.state === 'running' ? 'The answer appears here as the AI writes it.' : 'No answer text was recorded.')}</pre>
      </section>
    </>}
  </div>;
}

export default function SessionReviewDialog({ sessionId }: { sessionId: string }) {
  const session = useStore((state) => state.sessions.find((item) => item.id === sessionId));
  const isDocument = session?.kind === 'document';
  const source = session?.document?.source ?? null;
  const closePanel = useStore((state) => state.setReviewSession);
  const setDocumentEditor = useStore((state) => state.setDocumentEditor);
  const focusSession = useStore((state) => state.focusSession);
  const addSession = useStore((state) => state.addSession);
  const [reviews, setReviews] = useState<ReviewSummary[]>([]);
  const [review, setReview] = useState<AnswerReview | null>(null);
  const [roundId, setRoundId] = useState<string | null>(null);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [note, setNote] = useState('');
  const [composer, setComposer] = useState<{ id?: string; replyTo?: string; line: number; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<{ text: string; nodeId?: string; nodeKind?: 'document' | 'session' } | null>(null);
  const [canReloadReview, setCanReloadReview] = useState(false);
  const defaultCli = useDefaultCli();
  // The server reviews an answer with the session's CLI and a document with the default one.
  const cli = isDocument ? defaultCli : session?.cli ?? 'copilot';
  const models = useCliModels(cli);
  const [model, setModel] = useState(() => savedModel(cli));
  const [showLog, setShowLog] = useState(false);
  const [textView, setTextView] = useState<TextView>(() => readUiPreference(VIEW_KEY, 'formatted', isTextView));
  const [wide, setWide] = useMarkdownWide();
  const [runs, setRuns] = useState<ReviewRun[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [maximized, setMaximized] = useState(false);
  const [frame, setFrame] = useState<Frame>(() => {
    const viewport = typeof window === 'undefined' ? { width: 1280, height: 800 } : { width: window.innerWidth, height: window.innerHeight };
    const stored = readUiPreference<Size | null>(SIZE_KEY, null, (value): value is Size | null => value === null || isSize(value));
    const wanted = stored ?? { width: Math.min(1536, viewport.width - 32), height: Math.round(viewport.height * 0.9) };
    const width = Math.max(MIN_WIDTH, Math.min(wanted.width, viewport.width - 16));
    const height = Math.max(MIN_HEIGHT, Math.min(wanted.height, viewport.height - 16));
    return { width, height, left: Math.max(8, Math.round((viewport.width - width) / 2)), top: Math.max(8, Math.round((viewport.height - height) / 2)) };
  });
  const [asideWidth, setAsideWidth] = useState(() => readUiPreference(ASIDE_KEY, 320, isNumber));
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const round = review?.rounds.find((item) => item.id === roundId);
  const latest = review?.rounds[review.rounds.length - 1];
  const running = latest?.state === 'running';
  const editable = !!round && round.id === latest?.id && !running && !busy;
  const dirty = !!round && (JSON.stringify(comments) !== JSON.stringify(round.comments) || note !== round.note);
  const unsaved = dirty || !!composer?.text.trim();
  const pendingCount = comments.filter((comment) => !comment.resolved
    && (!comment.replies?.length || comment.replies[comment.replies.length - 1].role === 'user')).length;
  const openCount = comments.filter((comment) => !comment.resolved).length;
  const activeModel = session?.review_activity?.model ?? (model || null);
  // The feedback panel never squeezes the review text below a readable width.
  const frameWidth = maximized ? (typeof window === 'undefined' ? frame.width : window.innerWidth) : frame.width;
  const panelWidth = Math.max(240, Math.min(asideWidth, frameWidth - 320));

  const showReview = (next: AnswerReview, selected?: string) => {
    const current = next.rounds.find((item) => item.id === selected) ?? next.rounds[next.rounds.length - 1];
    setReview(next);
    setRoundId(current.id);
    setComments(current.comments);
    setNote(current.note);
    setComposer(null);
  };
  const discard = () => !unsaved || window.confirm('Discard unsaved review comments? Saved comments and revisions will remain.');
  const close = () => { if (discard()) closePanel(null); };
  const reportError = (reason: unknown, canReload = true) => {
    setError(reason instanceof Error ? reason.message : String(reason));
    setCanReloadReview(canReload);
  };
  const chooseModel = (value: string) => { setModel(value); if (cli) writeUiPreference(modelKey(cli), value || null); };
  const chooseView = (value: TextView) => { setTextView(value); writeUiPreference(VIEW_KEY, value); };
  const keepDraft = () => !composer?.text.trim() || window.confirm('Discard this unfinished comment?');

  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.focus();
    return () => opener.current?.focus();
  }, []);

  useEffect(() => {
    if (!session) closePanel(null);
  }, [session, closePanel]);

  useEffect(() => { setModel(savedModel(cli)); }, [cli]);
  useEffect(() => {
    if (models.length && model && model !== 'auto' && !models.includes(model)) chooseModel('');
  }, [models]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const list = await fetchReviews(sessionId, controller.signal);
        if (controller.signal.aborted) return;
        setReviews(list);
        if (list.length) {
          const next = await fetchReview(sessionId, list[0].id, controller.signal);
          if (!controller.signal.aborted) showReview(next);
        }
      } catch (reason) { if (!controller.signal.aborted) reportError(reason); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [sessionId]);

  useEffect(() => {
    if (!running || !review) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await fetchReview(sessionId, review.id, controller.signal);
        if (controller.signal.aborted) return;
        setError(null);
        if (next.rounds[next.rounds.length - 1].state !== 'running') {
          showReview(next);
          return;
        }
      } catch (reason) { if (!controller.signal.aborted) reportError(reason); }
      if (!controller.signal.aborted) timer = setTimeout(poll, 1200);
    };
    timer = setTimeout(poll, 800);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [running, review?.id, sessionId]);

  // The log follows the live run while it is open.
  useEffect(() => {
    if (!showLog || !review) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      setRunsLoading(true);
      try {
        const next = await fetchReviewRuns(sessionId, review.id, controller.signal);
        if (controller.signal.aborted) return;
        setRuns(next);
        if (next.some((item) => item.state === 'running')) timer = setTimeout(poll, 1000);
        else if (running) timer = setTimeout(poll, 1500);
      } catch (reason) { if (!controller.signal.aborted) reportError(reason); }
      finally { if (!controller.signal.aborted) setRunsLoading(false); }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [showLog, review?.id, sessionId, running]);

  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => { if (unsaved) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [unsaved]);

  useEffect(() => {
    const fit = () => setFrame((current) => {
      const width = Math.max(MIN_WIDTH, Math.min(current.width, window.innerWidth - 16));
      const height = Math.max(MIN_HEIGHT, Math.min(current.height, window.innerHeight - 16));
      return {
        width, height,
        left: Math.max(8, Math.min(current.left, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(current.top, window.innerHeight - height - 8)),
      };
    });
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  const track = (event: React.PointerEvent, update: (dx: number, dy: number) => void, done: () => void) => {
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY };
    const move = (moveEvent: PointerEvent) => update(moveEvent.clientX - start.x, moveEvent.clientY - start.y);
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      done();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  };
  /** Drag the corner (or an edge) to resize; the top-left corner stays where it is. */
  const startResize = (event: React.PointerEvent, axis: 'both' | 'x' | 'y') => {
    if (maximized) return;
    const start = frame;
    track(event, (dx, dy) => setFrame({
      ...start,
      width: axis === 'y' ? start.width : Math.max(MIN_WIDTH, Math.min(window.innerWidth - start.left - 8, start.width + dx)),
      height: axis === 'x' ? start.height : Math.max(MIN_HEIGHT, Math.min(window.innerHeight - start.top - 8, start.height + dy)),
    }), () => setFrame((current) => {
      writeUiPreference(SIZE_KEY, { width: current.width, height: current.height });
      return current;
    }));
  };
  /** Drag the header to move the window. */
  const startMove = (event: React.PointerEvent) => {
    if (maximized || event.button !== 0 || (event.target as HTMLElement).closest('button, select, input, textarea, a')) return;
    const start = frame;
    track(event, (dx, dy) => setFrame({
      ...start,
      left: Math.max(8 - start.width + 120, Math.min(window.innerWidth - 120, start.left + dx)),
      top: Math.max(0, Math.min(window.innerHeight - 48, start.top + dy)),
    }), () => {});
  };
  const startAsideResize = (event: React.PointerEvent) => {
    event.preventDefault();
    const start = { x: event.clientX, width: panelWidth };
    const limit = (dialog.current?.getBoundingClientRect().width ?? frame.width) - 320;
    const move = (moveEvent: PointerEvent) => {
      setAsideWidth(Math.max(240, Math.min(Math.max(240, limit), start.width - (moveEvent.clientX - start.x))));
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      setAsideWidth((current) => { writeUiPreference(ASIDE_KEY, current); return current; });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  };

  const action = async (run: () => Promise<void>, canReload = true) => {
    setBusy(true);
    setError(null);
    try { await run(); } catch (reason) { reportError(reason, canReload); } finally { setBusy(false); }
  };
  const create = () => {
    if (!discard()) return;
    void action(async () => {
      const next = await createReview(sessionId);
      showReview(next);
      setInfo(next.notice ? { text: next.notice } : null);
      setReviews(await fetchReviews(sessionId));
    }, false);
  };
  const save = (nextComments = comments, iterate = false) => {
    if (!review || !round) return;
    void action(async () => showReview(await saveReviewRound(
      sessionId, review.id, { ...round, comments: nextComments, note }, iterate, model || undefined
    ), iterate ? undefined : round.id));
  };
  const selectRound = (id: string) => {
    if (review && discard()) showReview(review, id);
  };
  const changeThread = (id: string, change: { text: string } | { resolved: boolean }) => {
    if (!review || !round) return;
    void action(async () => showReview(await updateReviewComment(
      sessionId, review.id, { ...round, comments, note }, id, change
    ), round.id));
  };
  const fileAction = (options: { open?: boolean; replace?: boolean } = {}, reload = false) => {
    if (!review || !round) return;
    void action(async () => showReview(await reviewLocalFile(sessionId, review.id, round, options, reload), round.id));
  };
  const askAi = () => {
    if (!review || !round) return;
    const feedback = isDocument && !comments.length ? [{
      id: crypto.randomUUID(), line: 1,
      text: note.trim() || 'Review this Markdown design. Identify unclear requirements, missing decisions, risks, and concrete improvements. Refer to line numbers where useful.',
    }] : comments;
    void action(async () => showReview(await discussReviewComments(
      sessionId, review.id, { ...round, comments: feedback, note }, model || undefined
    )));
  };
  const exportDocument = (fromRound: boolean) => {
    void action(async () => {
      const result = await exportToDocument(sessionId, fromRound && review && round ? { reviewId: review.id, roundId: round.id } : {});
      addSession(result.session);
      setInfo({
        text: `Created the document "${result.session.name}" next to this ${isDocument ? 'document' : 'session'}${result.link ? ', connected from it' : ''}.`,
        nodeId: result.session.id, nodeKind: 'document',
      });
    }, false);
  };
  const newSession = () => {
    void action(async () => {
      const result = await documentToSession(sessionId);
      addSession(result.session);
      setInfo({
        text: `Created the session "${result.session.name}"${result.link ? ' with this document shared in full (History relationship)' : ''}. Start it from the map.`,
        nodeId: result.session.id, nodeKind: 'session',
      });
    }, false);
  };
  const openNode = (id: string, kind: 'document' | 'session') => {
    if (!discard()) return;
    closePanel(null);
    if (kind === 'document') setDocumentEditor(id);
    else focusSession(id);
  };

  if (!session) return null;
  const submitComposer = () => {
    if (!composer?.text.trim() || !editable) return;
    if (composer.replyTo) {
      changeThread(composer.replyTo, { text: composer.text.trim() });
      return;
    }
    const comment = { id: composer.id ?? crypto.randomUUID(), line: composer.line, text: composer.text.trim() };
    save([...comments.filter((item) => item.id !== comment.id), comment]);
  };
  const composerForm = composer && <form className="mb-4 p-3 rounded-lg border border-sky-400/40 bg-canvas-surface text-xs font-sans shadow-lg"
    data-review-composer="" onSubmit={(event) => { event.preventDefault(); submitComposer(); }}>
    <label className="text-xs">{composer.replyTo ? 'Reply on line' : composer.id ? 'Edit comment on line' : 'Comment on line'} {composer.line}
      <textarea autoFocus aria-label={`Comment for line ${composer.line}`} maxLength={8000} value={composer.text} disabled={!editable}
        placeholder="Write a comment. Markdown works. Ctrl+Enter to send, Esc to cancel."
        onFocus={(event) => { const end = event.target.value.length; event.target.setSelectionRange(end, end); }}
        onChange={(event) => setComposer({ ...composer, text: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submitComposer(); }
          if (event.key === 'Escape') { event.stopPropagation(); if (keepDraft()) setComposer(null); }
        }}
        className="w-full mt-2 h-28 bg-canvas-bg rounded border border-canvas-border p-2 text-xs font-sans leading-5 resize-y" />
    </label>
    <div className="flex gap-2 mt-2">
      <button className={button} disabled={!editable || !composer.text.trim()}>{composer.replyTo ? 'Add reply' : composer.id ? 'Save comment' : 'Add comment'}</button>
      <button type="button" className={button} disabled={busy} onClick={() => setComposer(null)}>Cancel</button>
    </div>
  </form>;
  const threadProps = {
    composer, composerNode: composerForm,
    onEdit: (comment: ReviewComment) => { if (keepDraft()) setComposer(comment); },
    onDelete: (id: string) => {
      if (comments.find((comment) => comment.id === id)?.replies?.length
        && !window.confirm('Delete this comment and its entire discussion?')) return;
      if (keepDraft()) save(comments.filter((comment) => comment.id !== id));
    },
    onReply: (comment: ReviewComment) => { if (keepDraft()) setComposer({ replyTo: comment.id, line: comment.line, text: '' }); },
    onResolve: (comment: ReviewComment) => { if (keepDraft()) changeThread(comment.id, { resolved: !comment.resolved }); },
  };
  const nodeActions = <>
    {isDocument && <button type="button" className={button} disabled={busy} onClick={newSession}
      title="Create a new session node that receives this document in full">
      <SquareTerminal size={13} /> New session
    </button>}
    {!isDocument && !review && <button type="button" className={button} disabled={busy || loading} onClick={() => exportDocument(false)}
      title="Copy the latest answer into a new Markdown document node">
      <FilePlus2 size={13} /> Latest answer to document
    </button>}
  </>;
  return (
    <div className="fixed inset-0 z-50 bg-black/60">
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="review-title" tabIndex={-1}
        style={maximized ? { left: 0, top: 0, width: '100vw', height: '100vh' } : frame}
        className={`absolute bg-canvas-surface text-canvas-text border border-canvas-border shadow-2xl flex flex-col overflow-hidden outline-none max-sm:!left-0 max-sm:!top-0 max-sm:!w-full max-sm:!h-[100dvh] max-sm:!rounded-none max-sm:!border-0 ${maximized ? '' : 'rounded-xl'}`}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.stopPropagation(); if (!busy) close(); }
          if (event.key === 'Tab') {
            const items = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]');
            if (!items?.length) return;
            const first = items[0], last = items[items.length - 1];
            const outside = !dialog.current?.contains(document.activeElement);
            if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current || outside)) {
              event.preventDefault(); last.focus();
            } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current || outside)) {
              event.preventDefault(); first.focus();
            }
          }
        }}>
        <header onPointerDown={startMove} title={maximized ? undefined : 'Drag to move'}
          className={`px-5 py-3 border-b border-canvas-border flex flex-wrap items-center gap-3 ${maximized ? '' : 'cursor-move'}`}>
          <MessageSquare size={19} className="text-canvas-accent" />
          <div className="flex-1 min-w-40">
            <h2 id="review-title" className="font-semibold text-sm">{isDocument ? 'Review document' : 'Review answer'}</h2>
            <p className="text-xs text-canvas-muted truncate">{session.name} · Inline discussions with AI</p>
          </div>
          {nodeActions}
          <button type="button" className={button} disabled={busy || loading || running} onClick={create}>
            <Plus size={13} /> {isDocument ? 'Review current document' : 'Review latest answer'}
          </button>
          <button type="button" className={button} onClick={() => setMaximized(!maximized)}
            aria-label={maximized ? 'Restore review size' : 'Maximize review'} title={maximized ? 'Restore size' : 'Maximize'}>
            {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button type="button" className={button} disabled={busy} onClick={close} aria-label="Close review"><X size={15} /></button>
        </header>
        <p className="px-5 py-2 text-[11px] text-canvas-muted border-b border-canvas-border">
          Select text or hover a paragraph and click the comment icon, ask AI to reply, then discuss each point in its thread. Rewrite the answer only when ready.{' '}
          {isDocument
            ? 'AI sees this document\'s permitted graph relationships. Boundary rules still apply. Applying a revision is a separate action.'
            : 'AI sees this session\'s permitted graph relationships. Your original session keeps running; only explicitly linked Markdown feedback files are updated.'}
        </p>
        {source && <p className="px-5 py-2 text-[11px] border-b border-canvas-border flex items-center gap-2 text-canvas-muted">
          <GitBranch size={12} className="text-emerald-300 shrink-0" />
          <span className="truncate" title={source.path}>Follows {source.path}{source.branch ? ` · ${source.branch}` : ''}{source.commit ? ` @ ${source.commit}` : ''}</span>
          {source.error && <span className="text-amber-300 truncate" title={source.error}>· {source.error}</span>}
        </p>}
        {info && <div role="status" className="mx-5 mt-3 p-3 bg-sky-500/10 border border-sky-400/30 rounded text-xs text-sky-200 flex flex-wrap gap-3 items-center">
          <span className="flex-1">{info.text}</span>
          {info.nodeId && <button type="button" className="underline" onClick={() => openNode(info.nodeId!, info.nodeKind ?? 'document')}>
            {info.nodeKind === 'session' ? 'Show on map' : 'Open document'}
          </button>}
          <button type="button" aria-label="Dismiss message" onClick={() => setInfo(null)}><X size={13} /></button>
        </div>}
        {error && <div role="alert" className="mx-5 mt-3 p-3 bg-red-500/10 border border-red-500/30 rounded text-xs text-red-300">
          {error}
          {review && canReloadReview && <button type="button" className="ml-3 underline" disabled={busy} onClick={() => {
            if (review && discard()) void action(async () => showReview(await fetchReview(sessionId, review.id)));
          }}>Reload saved review</button>}
        </div>}
        {loading ? <div className="m-auto flex items-center gap-2 text-sm"><Loader2 size={16} className="animate-spin" /> Loading reviews...</div>
          : !review ? <div className="m-auto p-8 text-center max-w-lg">
            <MessageSquare size={30} className="mx-auto mb-4 text-canvas-accent" />
            <h3 className="text-lg mb-2">Discuss the answer, one point at a time</h3>
            <p className="text-sm text-canvas-muted mb-5">{isDocument
              ? 'Capture the current Markdown document, comment on specific lines, or ask AI for a full design review. Connected context follows your graph relationships.'
              : 'Capture the latest AI answer and add line comments. AI replies under each comment; follow up, resolve points, or request a new revision. The discussion stays here and can be exported as Markdown.'}</p>
            <div className="flex flex-wrap gap-2 justify-center">
              <button type="button" className={button} disabled={busy} onClick={create}>{isDocument ? 'Review current document' : 'Review latest answer'}</button>
              {nodeActions}
            </div>
          </div>
          : <>
            <div className="px-5 py-3 flex flex-wrap items-center gap-3 border-b border-canvas-border text-xs">
              <label>Recent reviews <select aria-label="Review history" title="Latest 50 reviews" className="ml-2 bg-canvas-bg border border-canvas-border rounded p-1 max-w-56"
                value={review.id} disabled={busy} onChange={(event) => {
                  const id = event.target.value;
                  if (discard()) void action(async () => { showReview(await fetchReview(sessionId, id)); setRuns([]); setRunId(null); });
                }}>
                {reviews.map((item) => <option key={item.id} value={item.id}>{new Date(item.created_at).toLocaleString()} - {item.title.slice(0, 40)}</option>)}
              </select></label>
              <label>Revision <select aria-label="Revision" value={roundId ?? ''} disabled={busy}
                className="ml-2 bg-canvas-bg border border-canvas-border rounded p-1" onChange={(event) => selectRound(event.target.value)}>
                {review.rounds.map((item) => <option key={item.id} value={item.id}>{item.position}{item.state === 'submitted' ? ' (reviewed)' : ''}</option>)}
              </select></label>
              <span className="flex-1" />
              <div role="group" aria-label="Text view" className="inline-flex rounded-md border border-canvas-border overflow-hidden">
                {([['formatted', 'Formatted', Type, 'Read the Markdown formatted and comment on any paragraph, list item, row, or code line'],
                  ['source', 'Source', Code2, 'Show the raw Markdown with line numbers']] as const).map(([value, label, Icon, title]) => (
                  <button key={value} type="button" aria-pressed={!showLog && textView === value} title={title}
                    onClick={() => { chooseView(value); setShowLog(false); }}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 ${!showLog && textView === value ? 'bg-canvas-accent/25 text-canvas-text' : 'text-canvas-muted hover:bg-canvas-border'}`}>
                    <Icon size={13} /> {label}
                  </button>
                ))}
              </div>
              {!showLog && textView === 'formatted' && <MarkdownWidthToggle wide={wide} onChange={setWide} />}
              <button type="button" className={`${button} ${showLog ? 'bg-canvas-border' : ''}`} aria-pressed={showLog}
                title="Follow what the AI is doing: progress, thinking, and the answer as it is written"
                onClick={() => setShowLog(!showLog)}><ScrollText size={13} /> AI log</button>
              <button type="button" className={button} disabled={busy || !round}
                title={`Copy revision ${round?.position ?? ''} into a new Markdown document node`}
                onClick={() => exportDocument(true)}><FilePlus2 size={13} /> To new document</button>
              <button type="button" className={button} disabled={busy || unsaved}
                title={unsaved ? 'Save your draft before exporting' : 'Download all revisions and comments'}
                onClick={() => void action(() => downloadReview(sessionId, review.id))}><Download size={13} /> Markdown</button>
              {isDocument && round && round.position > 1 && (source
                ? <button type="button" className={button} disabled={busy}
                  title={`This document follows ${source.path}. Copy the revision and paste it into that file.`}
                  onClick={() => void action(async () => {
                    await navigator.clipboard.writeText(round.content);
                    setInfo({ text: `Revision ${round.position} copied. Paste it into ${source.path}; AI Space picks up the change automatically.` });
                  })}><Copy size={13} /> Copy revision</button>
                : <button type="button" className={button} disabled={!editable || unsaved}
                  onClick={() => {
                    if (window.confirm('Replace the saved Markdown document with this revision? Conflicting document edits will be rejected.')) {
                      void action(async () => showReview(await applyReviewDocument(sessionId, review.id, round, review.document_version), round.id));
                    }
                  }}>Use revision as document</button>)}
            </div>
            {isDocument && session.document?.version !== review.document_version && <p className="px-5 py-2 text-xs text-amber-300 border-b border-canvas-border">
              The document has changed since this review. Choose Review current document to capture the latest version.
            </p>}
            <div className="flex-1 min-h-0 flex flex-col md:flex-row">
              <div className="flex-1 min-w-0 overflow-y-auto bg-canvas-bg">
                {showLog
                  ? <ReviewRunLog runs={runs} selectedId={runId} onSelect={setRunId} onClose={() => setShowLog(false)} loading={runsLoading} />
                  : <div className="py-4">{round && (textView === 'formatted'
                    ? <MarkdownReview round={round} comments={comments} editable={editable} wide={wide} {...threadProps}
                      onComment={(line, quote) => { if (keepDraft()) setComposer({ line, text: quoteSelection(quote) }); }} />
                    : <ReviewLines round={round} comments={comments} editable={editable} {...threadProps}
                      onComment={(line) => { if (keepDraft()) setComposer({ line, text: '' }); }} />)}</div>}
              </div>
              <div role="separator" aria-orientation="vertical" aria-label="Resize feedback panel" title="Drag to resize"
                onPointerDown={startAsideResize}
                className="hidden md:block w-1.5 shrink-0 cursor-col-resize bg-canvas-border/40 hover:bg-canvas-accent/60" />
              <aside style={{ ['--aside-width' as string]: `${panelWidth}px` }}
                className="w-full md:w-[var(--aside-width)] shrink-0 border-t md:border-t-0 border-canvas-border p-4 overflow-y-auto max-h-[45vh] md:max-h-none">
                <h3 className="text-xs font-semibold mb-3">Feedback on revision {round?.position}</h3>
                {showLog && composerForm}
                <label className="block text-xs">General feedback
                  <textarea aria-label="General feedback" value={note} maxLength={8000} disabled={!editable}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder="Questions, open points, or what should change..."
                    className="w-full mt-2 h-32 bg-canvas-bg rounded border border-canvas-border p-2 text-xs disabled:opacity-60" />
                </label>
                <p className="my-2 text-[11px] text-canvas-muted">{comments.length} line comment{comments.length === 1 ? '' : 's'} · {openCount} open · {dirty ? 'Unsaved changes' : 'Saved'}</p>
                {round?.error && <p role="alert" className="my-3 text-xs text-red-300">{round.error}</p>}
                {running ? <div className="space-y-3">
                  <p role="status" className="text-xs flex items-center gap-2"><Loader2 size={14} className="animate-spin" />
                    {latest?.active_action === 'comments' ? 'AI is replying to comments' : `AI is revising the ${isDocument ? 'document' : 'answer'}`}{activeModel ? ` with ${activeModel}` : ''}...</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={button} onClick={() => setShowLog(true)}><ScrollText size={13} /> Watch live log</button>
                    <button type="button" className={button} disabled={busy} onClick={() => void action(() => cancelReview(sessionId, review.id))}>Cancel AI response</button>
                  </div>
                  <p className="text-[11px] text-canvas-muted">You can close this window and return later. The node on the map shows that AI is working.</p>
                </div> : <div className="flex flex-col gap-2 mt-3">
                  <label className="block text-xs">AI model
                    <select aria-label="AI model" value={model} disabled={!editable} onChange={(event) => chooseModel(event.target.value)}
                      className="w-full mt-1 bg-canvas-bg border border-canvas-border rounded p-1">
                      <option value="">{cli ? `Default (your ${sessionCliName(cli)} setting)` : 'Default'}</option>
                      {model && !models.includes(model) && <option value={model}>{model}</option>}
                      {models.map((item) => <option key={item} value={item}>{item}</option>)}
                    </select>
                  </label>
                  <button type="button" className={button} disabled={!editable || !dirty || !!composer}
                    onClick={() => save()}><RefreshCw size={13} /> Save draft</button>
                  <button type="button" className={`${button} bg-violet-500/20 text-violet-200 border-violet-400/40`}
                    disabled={!editable || !!composer || !pendingCount && !(isDocument && !comments.length)}
                    onClick={askAi}><MessageSquare size={13} /> {isDocument && !comments.length ? 'Ask AI to review document' : `Ask AI to reply (${pendingCount})`}</button>
                  <button type="button" className={button}
                    disabled={!editable || !!composer || (!comments.length && !note.trim())}
                    onClick={() => save(comments, true)}><Send size={13} /> Ask for revision</button>
                  <p className="text-[11px] text-canvas-muted">AI replies stay in each discussion. A new answer is optional. Each request {SESSION_CLI_INFO[cli ?? 'copilot'].requestCost}.</p>
                </div>}
                <div className="mt-5 pt-4 border-t border-canvas-border space-y-2">
                  <h3 className="text-xs font-semibold">Local Markdown feedback</h3>
                  <p className="text-[11px] text-canvas-muted">Edit marked comment and follow-up blocks in a linked review.md. Save, then reload here. Saving the file never starts AI.</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={button} disabled={!editable || unsaved || !!composer}
                      onClick={() => fileAction({ open: true })}>Open in editor</button>
                    <button type="button" className={button} disabled={!editable || unsaved || !!composer || !round?.local_file}
                      onClick={() => fileAction({}, true)}>Reload from file</button>
                    <button type="button" className={button} disabled={!editable || unsaved || !!composer || !round?.local_file}
                      onClick={() => fileAction()}>Write replies to file</button>
                  </div>
                  {round?.local_file && <>
                    <p className="text-[10px] break-all text-canvas-muted">{round.local_file.path}</p>
                    {round.local_file.error && <p role="alert" className="text-xs text-amber-300">{round.local_file.error}</p>}
                    <button type="button" className="text-[11px] text-canvas-muted underline" disabled={!editable || unsaved || !!composer} onClick={() => {
                      if (window.confirm('Back up the local file and replace it with saved Review content? The backup stays next to the file.')) fileAction({ replace: true });
                    }}>Back up and replace file</button>
                  </>}
                  {unsaved && <p className="text-[11px] text-canvas-muted">Save your changes before syncing the file.</p>}
                </div>
              </aside>
            </div>
          </>}
        {!maximized && <>
          <div aria-hidden="true" onPointerDown={(event) => startResize(event, 'x')}
            className="absolute top-12 bottom-4 right-0 w-1.5 cursor-ew-resize" />
          <div aria-hidden="true" onPointerDown={(event) => startResize(event, 'y')}
            className="absolute left-4 right-4 bottom-0 h-1.5 cursor-ns-resize" />
          <div role="separator" aria-label="Resize review" title="Drag to resize" onPointerDown={(event) => startResize(event, 'both')}
            className="absolute right-0 bottom-0 w-4 h-4 cursor-nwse-resize text-canvas-muted hover:text-canvas-text">
            <svg viewBox="0 0 16 16" className="w-4 h-4" aria-hidden="true"><path d="M15 6 6 15M15 10l-5 5M15 14l-1 1" stroke="currentColor" strokeWidth="1.5" fill="none" /></svg>
          </div>
        </>}
      </div>
    </div>
  );
}
