import React, { useState } from 'react';
import { Plus, Users, X } from 'lucide-react';
import { createTeam, type TeamInput } from '../../lib/api/api';
import { useStore } from '../../lib/state/store';
import { useCliModels, useDefaultCli } from '../../hooks/useCli';
import { SESSION_CLI_INFO } from '../../lib/sessions/sessionCli';
import ModelSelect from '../common/ModelSelect';
import { MAX_INSTRUCTIONS, ROLE_PRESETS, SaveTemplateButton, TemplateSelect, type MemberDraft } from './TeamMemberForm';
import { PHONE_SHEET_BACKDROP, PHONE_SHEET_PANEL } from '../../lib/state/responsive';
import { PromptTemplatesButton } from './PromptTemplates';

const PERMISSIONS: { value: string; label: string }[] = [
  { value: 'workspace_tools_network', label: 'Workspace tools and internet (recommended)' },
  { value: 'workspace_tools', label: 'Workspace tools, no internet' },
  { value: 'assisted', label: 'Assisted' },
  { value: 'full_access', label: 'Full access (everything, no prompts)' },
];

const box = 'rounded-md border border-canvas-border bg-canvas-bg px-2.5 py-1.5 text-sm text-canvas-text focus:outline-none focus:border-purple-400';
const field = `w-full ${box}`;
const label = 'block text-xs text-canvas-muted space-y-1';

interface Props {
  /** The tab the user is on; the team goes there unless they ask for a new tab. */
  tabId: string | null;
  onCancel: () => void;
  onCreated: (result: Awaited<ReturnType<typeof createTeam>>) => void;
}

/** Make an agent team on this tab (or a new one): a lead, teammates and a shared task board. */
export default function TeamDialog({ tabId, onCancel, onCreated }: Props) {
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [projectDir, setProjectDir] = useState('');
  const machines = useStore((state) => state.machines);
  const [machineId, setMachineId] = useState('');
  const runsOn = machines.find((machine) => machine.id === machineId) ?? null;
  const defaultCli = useDefaultCli();
  // Other machines run Copilot only.
  const cli = runsOn ? 'copilot' : defaultCli;
  const models = useCliModels(cli);
  const noCheck = !!runsOn && !runsOn.codespace;
  const [leadRole, setLeadRole] = useState('Team lead: splits the goal into tasks, assigns them, reviews and wraps up.');
  const [teammates, setTeammates] = useState<(MemberDraft & { model?: string })[]>(ROLE_PRESETS.slice(0, 3));
  const [leadInstructions, setLeadInstructions] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [leadModel, setLeadModel] = useState('');
  const [requirePlan, setRequirePlan] = useState(false);
  const [checkCommand, setCheckCommand] = useState('');
  const [permissionMode, setPermissionMode] = useState('workspace_tools_network');
  const [start, setStart] = useState(true);
  const [newTab, setNewTab] = useState(!tabId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chooseMachine = (id: string) => {
    setMachineId(id);
    if (defaultCli === 'copilot' || !!id === !!machineId) return;
    // The team changes its CLI, so models and effort picked for the other one no longer apply.
    setModel('');
    setEffort('');
    setLeadModel('');
    setTeammates((list) => list.map((mate) => ({ ...mate, model: '' })));
  };

  const setMate = (index: number, patch: Partial<MemberDraft & { model: string }>) =>
    setTeammates((list) => list.map((mate, i) => (i === index ? { ...mate, ...patch } : mate)));
  const addMate = () => setTeammates((list) => {
    const used = new Set(list.map((mate) => mate.name.toLowerCase()));
    const preset = ROLE_PRESETS.find((p) => !used.has(p.name.toLowerCase()));
    return [...list, preset ?? { name: `Teammate ${list.length + 1}`, role: '', instructions: '' }];
  });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const input: TeamInput = {
      name: name.trim(), goal: goal.trim(), projectDir: projectDir.trim() || undefined,
      lead: { name: 'Lead', role: leadRole.trim(), instructions: leadInstructions.trim() || undefined, model: leadModel || undefined },
      teammates: teammates.map((m) => ({ name: m.name.trim(), role: m.role.trim(), instructions: m.instructions.trim() || undefined, model: m.model || undefined })),
      model: model || undefined, reasoningEffort: effort || undefined,
      requirePlanApproval: requirePlan, checkCommand: noCheck ? undefined : checkCommand.trim() || undefined, permissionMode, start,
      tabId: newTab || !tabId ? undefined : tabId,
      machineId: machineId || undefined,
    };
    try {
      onCreated(await createTeam(input));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  return (
    <div
      className={`fixed inset-0 z-[80] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 ${PHONE_SHEET_BACKDROP}`}
      onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onCancel(); }}
    >
      <form
        role="dialog" aria-modal="true" aria-labelledby="team-dialog-title" aria-busy={saving} onSubmit={submit}
        onKeyDown={(event) => { if (event.key === 'Escape' && !saving) onCancel(); }}
        className={`flex max-h-[90vh] w-full max-w-xl flex-col rounded-xl border border-canvas-border bg-canvas-surface text-canvas-text shadow-2xl ${PHONE_SHEET_PANEL}`}
      >
        <div className="flex items-center gap-3 border-b border-canvas-border px-5 py-4">
          <Users size={17} className="shrink-0 text-purple-300" />
          <h2 id="team-dialog-title" className="flex-1 font-semibold">New agent team</h2>
          <button type="button" aria-label="Cancel" disabled={saving} onClick={onCancel} className="text-canvas-muted hover:text-white disabled:opacity-40"><X size={18} /></button>
        </div>
        <div className="space-y-3 overflow-y-auto px-5 py-4 text-sm">
          <p className="text-xs text-canvas-muted">
            A lead session splits the goal into tasks and assigns them to teammates. They share a task board and a team chat
            on this tab, so you can connect them to your other sessions. You can watch, talk to anyone, and step in at any time.
          </p>
          <label className={label}>Team name
            <input autoFocus aria-label="Team name" required value={name} onChange={(e) => setName(e.target.value)} className={field} placeholder="Checkout redesign" />
          </label>
          <label className={label}>Goal
            <textarea aria-label="Team goal" required rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} className={`${field} resize-y`}
              placeholder="What should the team deliver? Be specific about done." />
            <PromptTemplatesButton value={goal} onChange={setGoal} className="mt-1" />
          </label>
          <label className={label}>Runs on
            <select aria-label="Team runs on" value={machineId} onChange={(e) => chooseMachine(e.target.value)} className={field}>
              <option value="">This computer</option>
              {machines.map((machine) => (
                <option key={machine.id} value={machine.id}>
                  {machine.codespace ? `☁ ${machine.name} (codespace${machine.codespace.repository ? `, ${machine.codespace.repository}` : ''})` : `${machine.name} · ${machine.online ? 'online' : 'offline'}`}
                </option>
              ))}
            </select>
            {runsOn?.codespace ? (
              <span className="block text-[11px] text-canvas-muted">
                Every member works in the codespace, in {runsOn.codespace.repoPath}. AI Space starts it when the team gets work. The quality check runs there too.
              </span>
            ) : runsOn ? (
              <span className="block text-[11px] text-canvas-muted">Every member runs on {runsOn.name}. Keep its AI Space runner running.</span>
            ) : machines.length === 0 ? (
              <span className="block text-[11px] text-canvas-muted">Add a GitHub codespace or another computer in Machines to run the team there.</span>
            ) : null}
          </label>
          <label className={label}>{runsOn ? `Project folder on ${runsOn.codespace ? 'the codespace' : 'that machine'} (optional)` : 'Project folder (optional)'}
            <input aria-label="Project folder" value={projectDir} onChange={(e) => setProjectDir(e.target.value)} className={field}
              placeholder={runsOn?.codespace ? runsOn.codespace.repoPath : '~/code/my-app'} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className={label}>Model
              <ModelSelect aria-label="Team model" cli={cli} value={model} models={models} empty={cli ? `${SESSION_CLI_INFO[cli].name} default` : 'Default'} onChange={setModel} className={field} />
            </label>
            <label className={label}>Reasoning effort
              <select aria-label="Team reasoning effort" value={effort} onChange={(e) => setEffort(e.target.value)} className={field}>
                <option value="">Model default</option>
                {cli && SESSION_CLI_INFO[cli].reasoningEfforts.map((level) => <option key={level} value={level}>{level}</option>)}
              </select>
            </label>
            <span className="col-span-2 -mt-1 block text-[11px] text-canvas-muted">For every member. Pick a different model for one member next to its role. If a model doesn't offer the effort, it uses its own default.</span>
          </div>
          <label className={label}>Lead role
            <div className="flex gap-1.5">
              <input aria-label="Lead role" value={leadRole} onChange={(e) => setLeadRole(e.target.value)} className={`${box} min-w-0 flex-1`} />
              <ModelSelect aria-label="Lead model" title="Lead model" cli={cli} value={leadModel} models={models} empty="Same as team" onChange={setLeadModel} className={`${box} w-40 shrink-0`} />
            </div>
          </label>
          <details className="-mt-1 text-xs text-canvas-muted">
            <summary className="cursor-pointer">Lead instructions{leadInstructions.trim() ? ' ✓' : ' (optional)'}</summary>
            <textarea aria-label="Lead instructions" rows={3} maxLength={MAX_INSTRUCTIONS} value={leadInstructions} onChange={(e) => setLeadInstructions(e.target.value)}
              className={`${field} mt-1 resize-y text-xs`} placeholder="Only the lead reads these, every time it is woken" />
            <PromptTemplatesButton value={leadInstructions} onChange={(text) => setLeadInstructions(text.slice(0, MAX_INSTRUCTIONS))} />
          </details>
          <fieldset className="space-y-1.5">
            <legend className="text-xs text-canvas-muted">Teammates ({teammates.length} of 8)</legend>
            {teammates.map((mate, index) => (
              <div key={index} className="space-y-1">
              <div className="flex gap-1.5">
                <input aria-label={`Teammate ${index + 1} name`} required value={mate.name} onChange={(e) => setMate(index, { name: e.target.value })} className={`${box} w-32 shrink-0`} />
                <input aria-label={`Teammate ${index + 1} role`} required value={mate.role} onChange={(e) => setMate(index, { role: e.target.value })} className={`${box} min-w-0 flex-1`} placeholder="What this teammate does" />
                <ModelSelect aria-label={`Teammate ${index + 1} model`} title={`${mate.name || 'Teammate'} model`} cli={cli} value={mate.model ?? ''} models={models}
                  empty="Same as team" onChange={(value) => setMate(index, { model: value })} className={`${box} w-40 shrink-0`} />
                <button type="button" aria-label={`Remove teammate ${index + 1}`} disabled={teammates.length <= 1}
                  onClick={() => setTeammates((list) => list.filter((_, i) => i !== index))}
                  className="px-1 text-canvas-muted hover:text-red-300 disabled:opacity-30"><X size={14} /></button>
              </div>
              <details className="pl-1 text-xs text-canvas-muted">
                <summary className="cursor-pointer">Instructions{mate.instructions.trim() ? ' ✓' : ' (optional)'} · template</summary>
                <div className="mt-1 space-y-1">
                  <TemplateSelect label={`Teammate ${index + 1} template`} className={`${field} text-xs`}
                    onPick={(draft) => setMate(index, { name: draft.name, role: draft.role, instructions: draft.instructions })} />
                  <textarea aria-label={`Teammate ${index + 1} instructions`} rows={3} maxLength={MAX_INSTRUCTIONS} value={mate.instructions}
                    onChange={(e) => setMate(index, { instructions: e.target.value })} className={`${field} resize-y text-xs`}
                    placeholder="Only this teammate reads these, every time it is woken" />
                  <PromptTemplatesButton value={mate.instructions} onChange={(text) => setMate(index, { instructions: text.slice(0, MAX_INSTRUCTIONS) })} className="mr-2" />
                  <SaveTemplateButton draft={mate} className="rounded border border-canvas-border px-2 py-0.5 text-[11px] hover:text-canvas-text disabled:opacity-40" />
                </div>
              </details>
              </div>
            ))}
            {teammates.length < 8 && (
              <button type="button" onClick={addMate} className="flex items-center gap-1 text-xs text-purple-300 hover:text-purple-200"><Plus size={12} /> Add teammate</button>
            )}
          </fieldset>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" aria-label="Require plan approval" checked={requirePlan} onChange={(e) => setRequirePlan(e.target.checked)} className="mt-0.5" />
            <span>Require plan approval — teammates send a plan to the lead and change nothing until it is approved.</span>
          </label>
          <label className={label}>Quality check (optional)
            <input aria-label="Quality check command" value={noCheck ? '' : checkCommand} disabled={noCheck} onChange={(e) => setCheckCommand(e.target.value)} className={`${field} font-mono text-xs disabled:opacity-50`} placeholder={noCheck ? 'Not available on that machine' : 'npm test'} />
            <span className="block text-[11px]">{noCheck
              ? 'The check runs on this computer or in a codespace, so it is off for a team on another machine.'
              : 'Runs in the project folder when a teammate marks a task done. If it fails, the task stays open.'}</span>
          </label>
          <label className={label}>Permissions for the team sessions
            <select aria-label="Team permissions" value={permissionMode} onChange={(e) => setPermissionMode(e.target.value)} className={field}>
              {PERMISSIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
            <span className="block text-[11px] text-amber-300/90">Team sessions work without asking you, so AI Space can wake them. Choose what they may do on this computer.</span>
          </label>
          {tabId && (
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" aria-label="Put the team in a new tab" checked={newTab} onChange={(e) => setNewTab(e.target.checked)} />
              Put the team in a new tab instead of this one
            </label>
          )}
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" aria-label="Start now" checked={start} onChange={(e) => setStart(e.target.checked)} />
            Start now (wake the lead with the goal)
          </label>
          {error && <p role="alert" className="rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-canvas-border px-5 py-3">
          <button type="button" disabled={saving} onClick={onCancel} className="rounded-md px-3 py-1.5 text-sm text-canvas-muted hover:text-canvas-text">Cancel</button>
          <button type="submit" disabled={saving || !name.trim() || !goal.trim()}
            className="rounded-md bg-purple-500/80 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40">
            {saving ? 'Creating…' : 'Create team'}
          </button>
        </div>
      </form>
    </div>
  );
}
