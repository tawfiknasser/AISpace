import React, { useState } from 'react';
import { BookmarkPlus } from 'lucide-react';
import { createAgent } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import type { Agent, SessionCli } from '../../types';
import { useCliModels } from '../../hooks/useCli';
import ModelSelect from '../common/ModelSelect';
import { PromptTemplatesButton } from './PromptTemplates';

/** Same limits as the server: the role is one line everyone sees; instructions are read only by that member. */
export const MAX_ROLE = 400;
export const MAX_INSTRUCTIONS = 4000;

export interface MemberDraft { name: string; role: string; instructions: string }

export const ROLE_PRESETS: MemberDraft[] = [
  { name: 'Researcher', role: 'Researcher: reads code and docs, finds facts and options, reports findings. Does not edit files.', instructions: '' },
  { name: 'Implementer', role: 'Implementer: makes the code changes for assigned tasks, in its own files or branch.', instructions: '' },
  { name: 'Reviewer', role: 'Reviewer: reviews changes for bugs, security and missing tests, and reports what to fix.', instructions: '' },
  { name: 'Tester', role: 'Tester: writes and runs tests, reproduces bugs and confirms fixes.', instructions: '' },
];

/** An Agents library agent as a team member: its description is the role, its persona, focus and style the instructions. */
export function draftFromAgent(agent: Agent): MemberDraft {
  const instructions = [agent.persona, agent.focus && `Focus:\n${agent.focus}`, agent.style && `Working style:\n${agent.style}`]
    .filter(Boolean).join('\n\n');
  return { name: agent.name, role: (agent.description || agent.name).slice(0, MAX_ROLE), instructions: instructions.slice(0, MAX_INSTRUCTIONS) };
}

/** Pick a quick role or an Agents library agent to fill a member's name, role and instructions. */
export function TemplateSelect({ onPick, label, className }: { onPick: (draft: MemberDraft) => void; label: string; className?: string }) {
  const agents = useStore((state) => state.agents);
  return (
    <select aria-label={label} value="" className={className}
      onChange={(event) => {
        const [kind, key] = event.target.value.split(':');
        const agent = kind === 'agent' ? agents.find((candidate) => candidate.id === key) : undefined;
        const draft = kind === 'preset' ? ROLE_PRESETS[Number(key)] : agent ? draftFromAgent(agent) : undefined;
        if (draft) onPick(draft);
      }}>
      <option value="">Start from a template…</option>
      <optgroup label="Quick roles">
        {ROLE_PRESETS.map((preset, index) => <option key={preset.name} value={`preset:${index}`}>{preset.name}</option>)}
      </optgroup>
      {agents.length > 0 && (
        <optgroup label="Agents library">
          {agents.map((agent) => <option key={agent.id} value={`agent:${agent.id}`}>{agent.name}</option>)}
        </optgroup>
      )}
    </select>
  );
}

/** Keep a member's name, role and instructions in the Agents library, to reuse as a template. */
export function SaveTemplateButton({ draft, className }: { draft: MemberDraft; className?: string }) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const ready = !!draft.name.trim() && (!!draft.role.trim() || !!draft.instructions.trim());
  return (
    <button type="button" disabled={!ready || state === 'saving'} className={className}
      title={state === 'error' ? message : 'Save the name, role and instructions as an agent in the Agents library, to reuse as a template'}
      onClick={async () => {
        setState('saving');
        try {
          await createAgent({
            name: draft.name.trim(),
            description: draft.role.trim() || undefined,
            persona: draft.instructions.trim() || undefined,
          });
          setState('saved');
        } catch (err) {
          setMessage(err instanceof Error ? err.message : String(err));
          setState('error');
        }
      }}>
      <BookmarkPlus size={11} className="inline -mt-0.5 mr-0.5" />
      {state === 'saved' ? 'Saved as template' : state === 'error' ? 'Could not save' : state === 'saving' ? 'Saving…' : 'Save as template'}
    </button>
  );
}

const input = 'w-full rounded border border-canvas-border bg-canvas-bg px-2 py-1 text-xs text-canvas-text focus:border-purple-400 focus:outline-none';
const button = 'rounded border border-canvas-border px-2 py-0.5 text-[11px] text-canvas-muted hover:text-canvas-text disabled:opacity-40';

interface FormProps {
  /** Adding a new teammate asks for a name and a model; editing changes only role and instructions. */
  mode: 'add' | 'edit';
  initial?: MemberDraft;
  /** The CLI a new teammate runs, for its model list. */
  cli?: SessionCli;
  busy: boolean;
  onSubmit: (draft: MemberDraft & { model: string }) => void;
  onCancel: () => void;
}

/** The team panel form to add a teammate or change what a member does. */
export function TeamMemberForm({ mode, initial, cli = 'copilot', busy, onSubmit, onCancel }: FormProps) {
  const [draft, setDraft] = useState<MemberDraft>(initial ?? { name: '', role: '', instructions: '' });
  const [model, setModel] = useState('');
  const set = (patch: Partial<MemberDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const adding = mode === 'add';
  const models = useCliModels(adding ? cli : null);
  return (
    <form aria-label={adding ? 'Add teammate' : 'Edit member'} className="basis-full mt-1 space-y-1.5 rounded border border-purple-400/30 bg-canvas-bg/60 p-2"
      onSubmit={(event) => { event.preventDefault(); onSubmit({ ...draft, model }); }}>
      <TemplateSelect label="Template" className={input}
        onPick={(picked) => setDraft((current) => ({ name: adding ? picked.name : current.name, role: picked.role, instructions: picked.instructions }))} />
      {adding && (
        <input aria-label="Teammate name" required value={draft.name} onChange={(event) => set({ name: event.target.value })} className={input} placeholder="Name" />
      )}
      <input aria-label="Role" required={adding} maxLength={MAX_ROLE} value={draft.role} onChange={(event) => set({ role: event.target.value })} className={input}
        placeholder="Role: one line the whole team sees" />
      <textarea aria-label="Instructions" rows={5} maxLength={MAX_INSTRUCTIONS} value={draft.instructions} onChange={(event) => set({ instructions: event.target.value })}
        className={`${input} resize-y`} placeholder="Instructions only this member reads, every time it is woken (optional)" />
      <PromptTemplatesButton value={draft.instructions} onChange={(text) => set({ instructions: text.slice(0, MAX_INSTRUCTIONS) })} />
      <p className="text-[10px] text-canvas-muted">{draft.instructions.length}/{MAX_INSTRUCTIONS} · Changes apply from its next turn.</p>
      {adding && (
        <ModelSelect aria-label="Teammate model" cli={cli} value={model} models={models} empty="Same as the lead" onChange={setModel} className={input} />
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <SaveTemplateButton draft={draft} className={button} />
        <span className="flex-1" />
        <button type="button" className={button} disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" className={`${button} border-purple-400/60 text-purple-200`} disabled={busy || (adding && (!draft.name.trim() || !draft.role.trim()))}>
          {adding ? 'Add teammate' : 'Save'}
        </button>
      </div>
    </form>
  );
}
