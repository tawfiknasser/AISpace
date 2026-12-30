import React, { useState } from 'react';
import { Plus, Pencil, Trash2, X, Check, Sparkles } from 'lucide-react';
import { useStore } from '../../lib/state/store';
import { createSkill, updateSkill, deleteSkill } from '../../lib/api/api';
import type { Skill } from '../../types';
import IconButton from '../common/IconButton';

/**
 * The skill library, and which of them this project attaches.
 *
 * A skill is written into every session on the tab as `<slug>/SKILL.md` in the
 * folder its CLI looks in: `.github/skills` or `.claude/skills`.
 */
export default function SkillsSection({
  selected,
  onToggle,
}: {
  selected: string[];
  onToggle: (id: string) => void;
}) {
  const { skills } = useStore();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const editingSkill = editing && editing !== 'new'
    ? skills.find((s) => s.id === editing)
    : undefined;

  const remove = async (id: string) => {
    try {
      setError(null);
      await deleteSkill(id);
      if (editing === id) setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="px-4 py-3 border-b border-canvas-border">
      <div className="flex items-center gap-1.5 mb-1.5">
        <Sparkles size={12} className="text-canvas-accent" />
        <h3 className="text-xs font-semibold text-canvas-muted uppercase tracking-wider">
          Skills
        </h3>
        <span className="ml-auto text-[10px] text-canvas-muted">
          {selected.length === 0 ? 'none attached' : `${selected.length} attached`}
        </span>
        <IconButton
          onClick={() => setEditing(editing === 'new' ? null : 'new')}
          className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-canvas-muted hover:text-canvas-accent hover:bg-canvas-accent/10"
          tooltip="Create a reusable skill"
        >
          <Plus size={11} />
          New
        </IconButton>
      </div>

      <p className="text-[11px] text-canvas-muted leading-snug mb-2">
        Tick a skill to write it into every session on this page. The AI picks it
        up automatically from the session's workspace.
      </p>

      {skills.length === 0 ? (
        <p className="text-[11px] text-canvas-muted italic">
          No skills yet — create one to attach it to this project.
        </p>
      ) : (
        <div className="space-y-1">
          {skills.map((skill) => {
            const on = selected.includes(skill.id);
            return (
              <div
                key={skill.id}
                className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border transition-colors
                  ${on ? 'border-canvas-accent bg-canvas-accent/10' : 'border-canvas-border hover:border-gray-500'}`}
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => onToggle(skill.id)}
                  className="accent-indigo-500 cursor-pointer"
                />
                <div className="flex-1 min-w-0">
                  <span className="text-xs text-canvas-text truncate">{skill.name}</span>
                  {skill.description && (
                    <p className="text-[10px] text-canvas-muted truncate">{skill.description}</p>
                  )}
                </div>
                <IconButton
                  onClick={() => setEditing(editing === skill.id ? null : skill.id)}
                  className="p-1 rounded hover:bg-canvas-border text-canvas-muted hover:text-canvas-text"
                  tooltip={`Edit ${skill.name}`}
                >
                  <Pencil size={11} />
                </IconButton>
                <IconButton
                  onClick={() => remove(skill.id)}
                  className="p-1 rounded hover:bg-red-900/30 text-canvas-muted hover:text-red-400"
                  tooltip={`Delete ${skill.name}`}
                >
                  <Trash2 size={11} />
                </IconButton>
              </div>
            );
          })}
        </div>
      )}

      {error && <p className="mt-1.5 text-[10px] text-red-400">{error}</p>}

      {editing && (
        <SkillEditor
          skill={editingSkill}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function SkillEditor({ skill, onClose }: { skill?: Skill; onClose: () => void }) {
  const isEdit = !!skill;
  const [name, setName] = useState(skill?.name ?? '');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [content, setContent] = useState(skill?.content ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const field = 'w-full px-2 py-1.5 text-[11px] rounded-md bg-canvas-bg border border-canvas-border text-canvas-text placeholder:text-canvas-muted focus:outline-none focus:border-canvas-accent';

  const save = async () => {
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const fields = { name: name.trim(), description, content };
      if (isEdit) await updateSkill(skill!.id, fields);
      else await createSkill(fields);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save skill');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-2 p-2 rounded-lg border border-canvas-accent/40 bg-canvas-bg/60 space-y-2">
      <div className="flex items-center">
        <span className="text-[11px] font-semibold text-canvas-text">
          {isEdit ? `Edit ${skill!.name}` : 'New skill'}
        </span>
        <div className="flex-1" />
        <IconButton
          onClick={onClose}
          className="p-0.5 text-canvas-muted hover:text-canvas-text"
          tooltip="Close skill editor"
        >
          <X size={12} />
        </IconButton>
      </div>

      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Skill name" className={field} />
      <input
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="When should the AI use this skill?"
        className={field}
      />
      <textarea
        value={content}
        onChange={(e) => setContent(e.target.value)}
        rows={8}
        placeholder={'Instructions for the skill, in markdown.\n\nThis becomes the body of SKILL.md.'}
        className={`${field} resize-y font-mono leading-relaxed`}
      />

      <IconButton
        onClick={save}
        disabled={!name.trim() || saving}
        className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-canvas-accent text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:opacity-90"
        tooltip={isEdit ? 'Save changes to this skill' : 'Create this skill'}
      >
        <Check size={12} />
        {saving ? 'Saving…' : isEdit ? 'Save skill' : 'Create skill'}
      </IconButton>

      {error && <p className="text-[10px] text-red-400">{error}</p>}
      {isEdit && (
        <p className="text-[10px] text-canvas-muted">
          Saving rewrites this skill into every session whose page attaches it.
        </p>
      )}
    </div>
  );
}
