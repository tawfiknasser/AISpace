import Database from 'better-sqlite3';
import path from 'path';
import { randomUUID } from 'crypto';
import { BUILTIN_AGENTS, DEFAULT_AGENT_POOL_IDS } from '../agents/agent-presets';
import { pickTeamColor } from '../teamwork/teamColors';
import { SERVER_DIR } from '../paths';

const DB_PATH =
  process.env.CLI_MANAGER_DB_PATH || path.join(SERVER_DIR, 'cli-manager.db');

let db: Database.Database;

export function getDbPath(): string {
  return DB_PATH;
}

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema();
  }
  return db;
}

/** Release SQLite file handles, primarily for orderly shutdown and tests. */
export function closeDb(): void {
  if (!db?.open) return;
  db.close();
}

function initSchema() {
  db.exec(`
    -- Browser-style folders used to group tabs in the tab strip.
    CREATE TABLE IF NOT EXISTS tab_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      is_collapsed INTEGER NOT NULL DEFAULT 0,
      -- Folders nest like a file system; NULL is the top level.
      parent_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tabs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      is_general INTEGER NOT NULL DEFAULT 0,
      context TEXT,
      note TEXT,
      folder_id TEXT REFERENCES tab_folders(id) ON DELETE SET NULL,
      -- 1 when the space shows in the tab bar; closed spaces stay in the explorer.
      is_open INTEGER NOT NULL DEFAULT 1,
      copilot_project_id TEXT,
      copilot_project_path TEXT,
      agent_pool_mode TEXT NOT NULL DEFAULT 'selected'
        CHECK(agent_pool_mode IN ('all', 'selected')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- The agents explicitly available on a tab when agent_pool_mode = selected.
    CREATE TABLE IF NOT EXISTS tab_agents (
      tab_id TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      PRIMARY KEY (tab_id, agent_id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'session' CHECK(kind IN ('session', 'document')),
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle', 'running', 'waiting')),
      shell TEXT NOT NULL DEFAULT '/bin/zsh',
      cli TEXT NOT NULL DEFAULT 'copilot' CHECK(cli IN ('copilot', 'claude')),
      copilot_session_id TEXT,
      copilot_workspace_id TEXT,
      copilot_app_managed INTEGER NOT NULL DEFAULT 0,
      terminal_window_id INTEGER,
      terminal_runtime_state TEXT NOT NULL DEFAULT 'inactive'
        CHECK(terminal_runtime_state IN ('inactive', 'starting', 'running', 'waiting')),
      terminal_launch_generation INTEGER NOT NULL DEFAULT 0,
      terminal_launch_started_at TEXT,
      terminal_runtime_id TEXT,
      terminal_process_id INTEGER,
      terminal_process_started_at TEXT,
      token TEXT,
      permission_mode TEXT NOT NULL DEFAULT 'ask'
        CHECK(permission_mode IN ('ask', 'assisted', 'workspace_tools', 'workspace_tools_network', 'full_access')),
      no_ask_user INTEGER NOT NULL DEFAULT 0
        CHECK(no_ask_user IN (0, 1)),
      active_permission_mode TEXT
        CHECK(active_permission_mode IS NULL OR active_permission_mode IN ('ask', 'assisted', 'workspace_tools', 'workspace_tools_network', 'full_access')),
      active_no_ask_user INTEGER
        CHECK(active_no_ask_user IS NULL OR active_no_ask_user IN (0, 1)),
      active_plugin_keys TEXT,
      position_x REAL NOT NULL DEFAULT 100,
      position_y REAL NOT NULL DEFAULT 100,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS session_reviews (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      copilot_session_id TEXT,
      question TEXT NOT NULL,
      source_kind TEXT NOT NULL DEFAULT 'answer' CHECK(source_kind IN ('answer', 'document')),
      document_version INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_review_rounds (
      id TEXT PRIMARY KEY,
      review_id TEXT NOT NULL REFERENCES session_reviews(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      content TEXT NOT NULL,
      comments TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'draft'
        CHECK(state IN ('draft', 'running', 'submitted', 'failed')),
      active_action TEXT CHECK(active_action IS NULL OR active_action IN ('revision', 'comments')),
      error TEXT,
      version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(review_id, position)
    );

    CREATE TABLE IF NOT EXISTS session_review_runs (
      id TEXT PRIMARY KEY,
      review_id TEXT NOT NULL REFERENCES session_reviews(id) ON DELETE CASCADE,
      round_id TEXT NOT NULL REFERENCES session_review_rounds(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK(action IN ('revision', 'comments')),
      model TEXT,
      copilot_session_id TEXT,
      state TEXT NOT NULL DEFAULT 'running' CHECK(state IN ('running', 'succeeded', 'failed')),
      log TEXT NOT NULL DEFAULT '',
      reasoning TEXT NOT NULL DEFAULT '',
      output TEXT NOT NULL DEFAULT '',
      error TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_review_runs_review ON session_review_runs(review_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_review_runs_round ON session_review_runs(round_id);

    CREATE TABLE IF NOT EXISTS markdown_documents (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 0,
      file_hash TEXT,
      file_version INTEGER,
      file_error TEXT,
      source_path TEXT,
      source_mode TEXT CHECK(source_mode IS NULL OR source_mode IN ('working', 'remote')),
      source_repo TEXT,
      source_branch TEXT,
      source_commit TEXT,
      source_hash TEXT,
      source_synced_at TEXT,
      source_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS review_round_files (
      round_id TEXT PRIMARY KEY REFERENCES session_review_rounds(id) ON DELETE CASCADE,
      nonce TEXT NOT NULL,
      template TEXT NOT NULL,
      file_hash TEXT NOT NULL,
      base_version INTEGER NOT NULL,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      color TEXT NOT NULL DEFAULT '#6366f1',
      persona TEXT,
      focus TEXT,
      style TEXT,
      is_merged INTEGER NOT NULL DEFAULT 0,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      source_agent_ids TEXT
    );

    CREATE TABLE IF NOT EXISTS session_agents (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'primary' CHECK(role IN ('primary', 'sub')),
      status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle', 'running', 'waiting')),
      assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (session_id, agent_id)
    );

    CREATE TABLE IF NOT EXISTS context_links (
      id TEXT PRIMARY KEY,
      source_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      target_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      link_type TEXT NOT NULL DEFAULT 'full_history' CHECK(link_type IN ('full_history', 'summary', 'boundary', 'worktree', 'custom')),
      custom_name TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
      custom_definition TEXT NOT NULL DEFAULT '',
      source_copilot_session_id TEXT,
      max_turn_index INTEGER,
      is_fork_origin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK((link_type = 'custom' AND length(trim(custom_name)) > 0 AND length(trim(custom_definition)) > 0)
        OR (link_type != 'custom' AND custom_name = '' AND custom_definition = '')),
      UNIQUE(source_session_id, target_session_id, link_type, custom_name)
    );

    CREATE TABLE IF NOT EXISTS session_activity_events (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('status', 'context_link', 'process')),
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_session_activity_events_session_time
      ON session_activity_events(session_id, occurred_at, id);

    CREATE TABLE IF NOT EXISTS custom_definitions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('relationship', 'container')),
      name TEXT NOT NULL COLLATE NOCASE,
      definition TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(kind, name)
    );

    -- Repositories linked to projects, kept globally so they can be reused
    CREATE TABLE IF NOT EXISTS repos (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      repo_path TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL DEFAULT 'local',
      remote_url TEXT,
      base_context TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tab_repos (
      tab_id TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
      repo_id TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
      PRIMARY KEY (tab_id, repo_id)
    );

    -- Reusable skills written into session workspaces as .github/skills/<slug>/SKILL.md
    CREATE TABLE IF NOT EXISTS skills (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      content TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- The skills a tab offers. No rows means none are attached.
    -- Patrol ship settings for one project tab (JSON, see patrol.ts).
    CREATE TABLE IF NOT EXISTS tab_patrol_settings (
      tab_id TEXT PRIMARY KEY REFERENCES tabs(id) ON DELETE CASCADE,
      settings TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tab_skills (
      tab_id TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
      skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
      PRIMARY KEY (tab_id, skill_id)
    );

    -- Skills the user turned off for one session (built-in or project skill names).
    CREATE TABLE IF NOT EXISTS session_disabled_skills (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      skill_name TEXT NOT NULL,
      PRIMARY KEY (session_id, skill_name)
    );

    -- Graph changes made by agents, for the timeline and notifications.
    CREATE TABLE IF NOT EXISTS agent_graph_events (
      id TEXT PRIMARY KEY,
      tab_id TEXT,
      actor_session_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      target_id TEXT,
      target_name TEXT,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_graph_events_tab_time ON agent_graph_events(tab_id, created_at);

    -- The space log: things the user and AI Space did in a space that no
    -- other table remembers (creates, deletes, renames, moves, launch errors).
    CREATE TABLE IF NOT EXISTS space_log_events (
      id TEXT PRIMARY KEY,
      tab_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      category TEXT NOT NULL,
      level TEXT NOT NULL,
      actor_type TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      target_name TEXT,
      summary TEXT NOT NULL,
      detail TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_space_log_events_tab_time ON space_log_events(tab_id, created_at);

    -- Copilot CLI plugin sources: a local folder or a git clone that holds
    -- one plugin or a marketplace of plugins.
    CREATE TABLE IF NOT EXISTS plugin_sources (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('local', 'git')),
      name TEXT NOT NULL,
      location TEXT NOT NULL,
      ref TEXT,
      checkout_path TEXT NOT NULL,
      last_synced_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Plugins attached to a session, loaded with --plugin-dir on launch.
    CREATE TABLE IF NOT EXISTS session_plugins (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL REFERENCES plugin_sources(id) ON DELETE CASCADE,
      plugin_name TEXT NOT NULL,
      attached_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (session_id, source_id, plugin_name)
    );

    -- Agents that run unattended on a schedule (or on demand) and report back.
    CREATE TABLE IF NOT EXISTS scheduled_agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL,
      schedule_kind TEXT NOT NULL CHECK(schedule_kind IN ('manual', 'interval', 'daily', 'weekly')),
      interval_minutes INTEGER,
      time_of_day TEXT,
      days TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
      enabled INTEGER NOT NULL DEFAULT 1,
      permission_mode TEXT NOT NULL DEFAULT 'workspace_tools_network',
      model TEXT,
      cwd TEXT,
      plugin_keys TEXT NOT NULL DEFAULT '[]',
      notify_mode TEXT NOT NULL DEFAULT 'when_needed' CHECK(notify_mode IN ('when_needed', 'always', 'never')),
      channels TEXT NOT NULL DEFAULT '[]',
      avatar TEXT,
      tags TEXT NOT NULL DEFAULT '[]',
      next_run_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduled_agent_runs (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES scheduled_agents(id) ON DELETE CASCADE,
      trigger TEXT NOT NULL CHECK(trigger IN ('schedule', 'manual')),
      status TEXT NOT NULL CHECK(status IN ('running', 'succeeded', 'failed', 'cancelled')),
      started_at TEXT NOT NULL,
      finished_at TEXT,
      output TEXT,
      error TEXT,
      activity TEXT NOT NULL DEFAULT '[]',
      notify INTEGER NOT NULL DEFAULT 0,
      notify_message TEXT,
      read_at TEXT,
      delivery TEXT NOT NULL DEFAULT '{}',
      copilot_session_id TEXT,
      cwd TEXT,
      prompt TEXT,
      parent_run_id TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_scheduled_agent_runs_agent
      ON scheduled_agent_runs(agent_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_scheduled_agent_runs_inbox
      ON scheduled_agent_runs(notify, read_at);

    CREATE TABLE IF NOT EXISTS scheduled_agent_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- The user's to-do list. A to-do can just remind, or at its time start a
    -- new session with a prompt, or follow up in an existing session.
    CREATE TABLE IF NOT EXISTS todo_items (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL DEFAULT 'remind' CHECK(action IN ('remind', 'prompt', 'follow_up')),
      prompt TEXT,
      due_at TEXT,
      tab_id TEXT,
      session_id TEXT,
      machine_id TEXT,
      permission_mode TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'in_progress', 'done')),
      fired_at TEXT,
      outcome TEXT,
      outcome_detail TEXT,
      result_session_id TEXT,
      created_by_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      done_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_todo_items_due ON todo_items(status, fired_at, due_at);

    -- Saved prompts the user can drop into any prompt box.
    CREATE TABLE IF NOT EXISTS prompt_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      body TEXT NOT NULL,
      use_count INTEGER NOT NULL DEFAULT 0,
      last_used_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_prompt_templates_name ON prompt_templates(name COLLATE NOCASE);

    -- Injectors: named instructions the user injects into sessions or whole spaces.
    CREATE TABLE IF NOT EXISTS injectors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_injectors_name ON injectors(name COLLATE NOCASE);

    CREATE TABLE IF NOT EXISTS session_injectors (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      injector_id TEXT NOT NULL REFERENCES injectors(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (session_id, injector_id)
    );

    CREATE TABLE IF NOT EXISTS tab_injectors (
      tab_id TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
      injector_id TEXT NOT NULL REFERENCES injectors(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (tab_id, injector_id)
    );

    -- Document folders: a tidy place on the map for many Markdown documents.
    -- Only the map uses them; access and context sharing do not change.
    CREATE TABLE IF NOT EXISTS doc_folders (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      owner_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
      auto_file INTEGER NOT NULL DEFAULT 0,
      position_x REAL NOT NULL DEFAULT 0,
      position_y REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS doc_folder_items (
      document_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      folder_id TEXT NOT NULL REFERENCES doc_folders(id) ON DELETE CASCADE,
      added_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_doc_folder_items_folder ON doc_folder_items(folder_id);

    -- Feature switch releases. A scheduled agent can follow each one and
    -- update its status; agent_id is cleared in code when the agent is deleted.
    CREATE TABLE IF NOT EXISTS feature_releases (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      flight_url TEXT,
      tracker_url TEXT,
      rings TEXT NOT NULL DEFAULT '[]',
      health TEXT NOT NULL DEFAULT 'unknown'
        CHECK(health IN ('unknown', 'on_track', 'at_risk', 'action_needed', 'blocked', 'paused', 'done')),
      current_ring TEXT,
      next_ring TEXT,
      next_date TEXT,
      next_action TEXT,
      summary TEXT,
      agent_id TEXT UNIQUE,
      last_checked_at TEXT,
      last_run_id TEXT,
      check_problem TEXT,
      updated_by TEXT,
      status_updated_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Immutable project blueprints. Runtime identities and process state are
    -- deliberately excluded from the JSON snapshot.
    CREATE TABLE IF NOT EXISTS project_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      source_tab_name TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS containers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'context' CHECK(kind IN ('context', 'boundary', 'skills', 'agent_pool', 'history', 'custom')),
      custom_definition TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#6366f1',
      position_x REAL NOT NULL DEFAULT 40,
      position_y REAL NOT NULL DEFAULT 40,
      width REAL NOT NULL DEFAULT 520,
      height REAL NOT NULL DEFAULT 360,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK(kind != 'custom' OR length(trim(custom_definition)) > 0)
    );

    -- The skills a skills container offers to the sessions inside it. This is
    -- what makes a skills container different from a context container: it
    -- carries skills rather than shared memory.
    CREATE TABLE IF NOT EXISTS container_skills (
      container_id TEXT NOT NULL REFERENCES containers(id) ON DELETE CASCADE,
      skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
      PRIMARY KEY (container_id, skill_id)
    );

    -- A container-scoped read/write scratchpad shared by its member sessions
    CREATE TABLE IF NOT EXISTS shared_memory (
      id TEXT PRIMARY KEY,
      container_id TEXT NOT NULL REFERENCES containers(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      author_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(container_id, key)
    );

    -- Allowlist of sub-agent types a session may spawn. Empty means "any".
    CREATE TABLE IF NOT EXISTS allowed_subagents (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      agent_type TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (session_id, agent_type)
    );

    CREATE TABLE IF NOT EXISTS agent_flows (
      id TEXT PRIMARY KEY,
      tab_id TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      goal TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK(status IN ('draft', 'running', 'paused', 'completed', 'failed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS agent_flow_nodes (
      id TEXT PRIMARY KEY,
      flow_id TEXT NOT NULL REFERENCES agent_flows(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'worker'
        CHECK(role IN ('intake', 'orchestrator', 'worker', 'reviewer', 'qa', 'custom')),
      instructions TEXT NOT NULL DEFAULT '',
      approval_required INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 0 CHECK(max_retries >= 0),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(flow_id, session_id)
    );

    CREATE TABLE IF NOT EXISTS agent_flow_edges (
      id TEXT PRIMARY KEY,
      flow_id TEXT NOT NULL REFERENCES agent_flows(id) ON DELETE CASCADE,
      source_node_id TEXT NOT NULL REFERENCES agent_flow_nodes(id) ON DELETE CASCADE,
      target_node_id TEXT NOT NULL REFERENCES agent_flow_nodes(id) ON DELETE CASCADE,
      trigger TEXT NOT NULL DEFAULT 'success'
        CHECK(trigger IN ('success', 'reject', 'failure')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK(source_node_id != target_node_id),
      UNIQUE(flow_id, source_node_id, target_node_id, trigger)
    );

    CREATE TABLE IF NOT EXISTS agent_flow_runs (
      id TEXT PRIMARY KEY,
      flow_id TEXT NOT NULL,
      flow_name TEXT NOT NULL DEFAULT '',
      tab_id TEXT NOT NULL DEFAULT '',
      tab_name TEXT NOT NULL DEFAULT '',
      goal TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running'
        CHECK(status IN ('running', 'paused', 'completed', 'failed')),
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      logs_truncated INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS agent_flow_node_runs (
      run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      node_name TEXT NOT NULL DEFAULT '',
      node_role TEXT NOT NULL DEFAULT 'custom'
        CHECK(node_role IN ('intake', 'orchestrator', 'worker', 'reviewer', 'qa', 'custom')),
      node_position INTEGER NOT NULL DEFAULT 0,
      session_id TEXT NOT NULL DEFAULT '',
      session_name TEXT NOT NULL DEFAULT '',
      session_status_snapshot TEXT NOT NULL DEFAULT 'idle'
        CHECK(session_status_snapshot IN ('idle', 'running', 'waiting')),
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'ready', 'waiting_approval', 'running', 'completed', 'rejected', 'failed')),
      attempt INTEGER NOT NULL DEFAULT 0,
      input_path TEXT,
      output_path TEXT,
      error TEXT,
      started_at TEXT,
      completed_at TEXT,
      PRIMARY KEY(run_id, node_id)
    );

    CREATE TABLE IF NOT EXISTS agent_flow_approvals (
      run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      decision TEXT NOT NULL CHECK(decision IN ('approved', 'rejected')),
      decided_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY(run_id, node_id, attempt)
    );

    CREATE TABLE IF NOT EXISTS agent_flow_artifacts (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('input', 'output', 'error')),
      path TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS agent_flow_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
      node_id TEXT,
      attempt INTEGER NOT NULL DEFAULT 0,
      stream TEXT NOT NULL CHECK(stream IN ('system', 'stdout', 'stderr')),
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_flow_runs_flow_started
      ON agent_flow_runs(flow_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_flow_logs_run_id
      ON agent_flow_logs(run_id, id);

    -- Messaging channels let sessions exchange queued messages. They are
    -- deliberately separate from context_links: a channel shares nothing.
    CREATE TABLE IF NOT EXISTS message_channels (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      source_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      target_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      direction TEXT NOT NULL DEFAULT 'two_way' CHECK(direction IN ('one_way', 'two_way')),
      paused INTEGER NOT NULL DEFAULT 0,
      created_by_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK(source_session_id != target_session_id),
      UNIQUE(source_session_id, target_session_id)
    );

    CREATE TABLE IF NOT EXISTS message_deliveries (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'failed', 'cancelled')),
      hop INTEGER NOT NULL DEFAULT 0,
      output TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT
    );

    -- A NULL sender or recipient is the user.
    CREATE TABLE IF NOT EXISTS session_messages (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      channel_id TEXT REFERENCES message_channels(id) ON DELETE SET NULL,
      from_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
      to_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      reply_to_id TEXT REFERENCES session_messages(id) ON DELETE SET NULL,
      hop INTEGER NOT NULL DEFAULT 0,
      released INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK(status IN ('queued', 'held', 'delivered', 'read', 'answered', 'failed')),
      delivery_id TEXT REFERENCES message_deliveries(id) ON DELETE SET NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK(from_session_id IS NOT NULL OR to_session_id IS NOT NULL)
    );

    CREATE INDEX IF NOT EXISTS idx_session_messages_recipient
      ON session_messages(to_session_id, status);
    CREATE INDEX IF NOT EXISTS idx_session_messages_sender_time
      ON session_messages(from_session_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_message_deliveries_session
      ON message_deliveries(session_id, status);

    CREATE TABLE IF NOT EXISTS messaging_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Message hubs are group chats between sessions. Posts reach members as
    -- session_messages rows (hub_id set), so the normal delivery wakes them.
    CREATE TABLE IF NOT EXISTS message_hubs (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      goal TEXT NOT NULL DEFAULT '',
      position_x REAL NOT NULL DEFAULT 0,
      position_y REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'paused', 'closed')),
      pause_reason TEXT,
      lead_session_id TEXT,
      max_rounds INTEGER NOT NULL DEFAULT 8,
      max_messages INTEGER NOT NULL DEFAULT 50,
      max_minutes INTEGER NOT NULL DEFAULT 60,
      budget_started_at TEXT NOT NULL,
      summary_document_id TEXT,
      created_by_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hub_members (
      hub_id TEXT NOT NULL REFERENCES message_hubs(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      muted INTEGER NOT NULL DEFAULT 0,
      done_vote INTEGER NOT NULL DEFAULT 0,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (hub_id, session_id)
    );

    -- A NULL author is the user. author_name keeps the name after a session is deleted.
    CREATE TABLE IF NOT EXISTS hub_posts (
      id TEXT PRIMARY KEY,
      hub_id TEXT NOT NULL REFERENCES message_hubs(id) ON DELETE CASCADE,
      author_session_id TEXT,
      author_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('message', 'system', 'pass', 'decision', 'done')),
      body TEXT NOT NULL,
      to_json TEXT,
      round INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hub_posts_hub_time ON hub_posts(hub_id, created_at);

    CREATE TABLE IF NOT EXISTS hub_tasks (
      id TEXT PRIMARY KEY,
      hub_id TEXT NOT NULL REFERENCES message_hubs(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'claimed', 'done')),
      owner_session_id TEXT,
      depends_on_json TEXT NOT NULL DEFAULT '[]',
      areas_json TEXT NOT NULL DEFAULT '[]',
      result TEXT,
      created_by_session_id TEXT,
      lease_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hub_decisions (
      id TEXT PRIMARY KEY,
      hub_id TEXT NOT NULL REFERENCES message_hubs(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      by_session_id TEXT,
      by_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Work queues: sessions linked as producers add items, workers take
    -- them one at a time. Waiting items wake idle workers.
    CREATE TABLE IF NOT EXISTS work_queues (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      position_x REAL NOT NULL DEFAULT 0,
      position_y REAL NOT NULL DEFAULT 0,
      paused INTEGER NOT NULL DEFAULT 0,
      auto_wake INTEGER NOT NULL DEFAULT 1,
      lease_minutes INTEGER NOT NULL DEFAULT 60,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      card_size TEXT,
      card_color TEXT,
      created_by_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS queue_links (
      queue_id TEXT NOT NULL REFERENCES work_queues(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('producer', 'worker')),
      last_wake_at TEXT,
      last_take_at TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (queue_id, session_id, role)
    );

    CREATE TABLE IF NOT EXISTS queue_items (
      id TEXT PRIMARY KEY,
      queue_id TEXT NOT NULL REFERENCES work_queues(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting', 'taken', 'done', 'failed')),
      owner_session_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      result TEXT,
      error TEXT,
      added_by TEXT NOT NULL,
      added_by_session_id TEXT,
      lease_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_queue_items_queue_status ON queue_items(queue_id, status, created_at);

    -- Triggers watch something outside (a webhook, files, GitHub PRs, a
    -- command's output) and wake their target sessions or fill a queue.
    CREATE TABLE IF NOT EXISTS triggers (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('webhook', 'file', 'github_pr', 'command')),
      config TEXT NOT NULL DEFAULT '{}',
      instructions TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      secret TEXT NOT NULL,
      max_per_hour INTEGER NOT NULL DEFAULT 12,
      state TEXT,
      last_checked_at TEXT,
      last_fired_at TEXT,
      last_error TEXT,
      fire_count INTEGER NOT NULL DEFAULT 0,
      position_x REAL NOT NULL DEFAULT 0,
      position_y REAL NOT NULL DEFAULT 0,
      card_size TEXT,
      card_color TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trigger_targets (
      trigger_id TEXT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
      target_id TEXT NOT NULL,
      target_kind TEXT NOT NULL CHECK(target_kind IN ('session', 'queue')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (trigger_id, target_id)
    );

    CREATE TABLE IF NOT EXISTS trigger_events (
      id TEXT PRIMARY KEY,
      trigger_id TEXT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
      summary TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('sent', 'skipped')),
      note TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_trigger_events_trigger_time ON trigger_events(trigger_id, created_at);

    -- Database nodes: each is its own SQLite file in the data folder.
    -- session → database links can write, database → session links only read.
    CREATE TABLE IF NOT EXISTS database_nodes (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      position_x REAL NOT NULL DEFAULT 0,
      position_y REAL NOT NULL DEFAULT 0,
      card_size TEXT,
      card_color TEXT,
      table_count INTEGER NOT NULL DEFAULT 0,
      row_count INTEGER NOT NULL DEFAULT 0,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      tables_json TEXT NOT NULL DEFAULT '[]',
      last_query_at TEXT,
      last_query_by TEXT,
      created_by_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS database_links (
      database_id TEXT NOT NULL REFERENCES database_nodes(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      access TEXT NOT NULL CHECK(access IN ('read', 'write')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (database_id, session_id)
    );

    CREATE TABLE IF NOT EXISTS database_queries (
      id TEXT PRIMARY KEY,
      database_id TEXT NOT NULL REFERENCES database_nodes(id) ON DELETE CASCADE,
      by_name TEXT NOT NULL,
      by_session_id TEXT,
      sql TEXT NOT NULL,
      ok INTEGER NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_database_queries_db_time ON database_queries(database_id, created_at);

    -- Remote databases: connections defined once (in the Machines panel) and used by
    -- remote database nodes. Passwords are never stored here, only in the secret store.
    CREATE TABLE IF NOT EXISTS remote_databases (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      engine TEXT NOT NULL CHECK(engine IN ('postgres', 'mysql', 'sqlserver')),
      host TEXT NOT NULL,
      port INTEGER,
      database_name TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      auth TEXT NOT NULL CHECK(auth IN ('password', 'env', 'entra', 'none')),
      env_var TEXT,
      tls TEXT NOT NULL DEFAULT 'verify' CHECK(tls IN ('off', 'require', 'verify')),
      read_only INTEGER NOT NULL DEFAULT 1,
      has_secret INTEGER NOT NULL DEFAULT 0,
      last_check_at TEXT,
      last_check_ok INTEGER,
      last_check_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Function nodes: user-written deterministic JavaScript that linked sessions call.
    CREATE TABLE IF NOT EXISTS function_nodes (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      code TEXT NOT NULL,
      input_schema TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      position_x REAL NOT NULL DEFAULT 0,
      position_y REAL NOT NULL DEFAULT 0,
      card_size TEXT,
      card_color TEXT,
      call_count INTEGER NOT NULL DEFAULT 0,
      last_call_at TEXT,
      last_call_by TEXT,
      created_by_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Source nodes: an external link (web page, repository, API, other) that linked sessions are told about.
    CREATE TABLE IF NOT EXISTS source_nodes (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'web',
      url TEXT NOT NULL DEFAULT '',
      provider TEXT,
      notes TEXT NOT NULL DEFAULT '',
      position_x REAL NOT NULL DEFAULT 0,
      position_y REAL NOT NULL DEFAULT 0,
      card_size TEXT,
      card_color TEXT,
      created_by_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS source_links (
      source_id TEXT NOT NULL REFERENCES source_nodes(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (source_id, session_id)
    );

    -- TODO nodes: a shared checklist for linked sessions. Separate from the user's own todo_items.
    CREATE TABLE IF NOT EXISTS todo_nodes (
      id TEXT PRIMARY KEY,
      tab_id TEXT REFERENCES tabs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      position_x REAL NOT NULL DEFAULT 0,
      position_y REAL NOT NULL DEFAULT 0,
      card_size TEXT,
      card_color TEXT,
      created_by_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS todo_node_links (
      list_id TEXT NOT NULL REFERENCES todo_nodes(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (list_id, session_id)
    );

    CREATE TABLE IF NOT EXISTS todo_node_items (
      id TEXT PRIMARY KEY,
      list_id TEXT NOT NULL REFERENCES todo_nodes(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'in_progress', 'done')),
      owner_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
      added_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      done_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_todo_node_items_list ON todo_node_items(list_id);

    -- One captain per project tab: a session that reads the whole space to answer questions about it.
    CREATE TABLE IF NOT EXISTS tab_captains (
      tab_id TEXT PRIMARY KEY REFERENCES tabs(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS captain_turns (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
      answer TEXT,
      error TEXT,
      steps_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_captain_turns_session ON captain_turns(session_id, created_at);

    CREATE TABLE IF NOT EXISTS function_links (
      function_id TEXT NOT NULL REFERENCES function_nodes(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (function_id, session_id)
    );

    CREATE TABLE IF NOT EXISTS function_calls (
      id TEXT PRIMARY KEY,
      function_id TEXT NOT NULL REFERENCES function_nodes(id) ON DELETE CASCADE,
      by_name TEXT NOT NULL,
      by_session_id TEXT,
      input TEXT NOT NULL,
      output TEXT,
      error TEXT,
      ok INTEGER NOT NULL,
      ms INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_function_calls_fn_time ON function_calls(function_id, created_at);

    -- Remote machines run sessions through the AI Space runner. Only a hash
    -- of each machine's secret is stored.
    CREATE TABLE IF NOT EXISTS machines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      info TEXT NOT NULL DEFAULT '{}',
      last_seen_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS machine_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Machines that are GitHub codespaces; AI Space connects them itself over gh.
    CREATE TABLE IF NOT EXISTS machine_codespaces (
      machine_id TEXT PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
      codespace_name TEXT NOT NULL UNIQUE,
      display_name TEXT,
      repository TEXT,
      repo_path TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  migrate();
  seedBuiltInAgents();
  seedGeneralTab();
}

function seedBuiltInAgents() {
  const count = db.prepare('SELECT COUNT(*) as c FROM agents').get() as { c: number };
  if (count.c === 0) {
    const insert = db.prepare(
      `INSERT INTO agents (id, name, description, color, persona, focus, style, is_builtin)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    );
    const insertMany = db.transaction(() => {
      for (const a of BUILTIN_AGENTS) {
        insert.run(a.id, a.name, a.description, a.color, a.persona, a.focus, a.style);
      }
    });
    insertMany();
  }
}

/** Older databases only allow 'open' and 'done'; rebuild the table to allow 'in_progress'. */
function migrateTodoStatus() {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'todo_items'").get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'in_progress'")) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE todo_items_migrated (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL DEFAULT 'remind' CHECK(action IN ('remind', 'prompt', 'follow_up')),
        prompt TEXT,
        due_at TEXT,
        tab_id TEXT,
        session_id TEXT,
        machine_id TEXT,
        permission_mode TEXT,
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'in_progress', 'done')),
        fired_at TEXT,
        outcome TEXT,
        outcome_detail TEXT,
        result_session_id TEXT,
        created_by_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        done_at TEXT
      );
      INSERT INTO todo_items_migrated (id, title, notes, action, prompt, due_at, tab_id, session_id, machine_id,
        permission_mode, status, fired_at, outcome, outcome_detail, result_session_id, created_by_session_id,
        created_at, updated_at, done_at)
        SELECT id, title, notes, action, prompt, due_at, tab_id, session_id, machine_id,
          permission_mode, status, fired_at, outcome, outcome_detail, result_session_id, created_by_session_id,
          created_at, updated_at, done_at
        FROM todo_items;
      DROP TABLE todo_items;
      ALTER TABLE todo_items_migrated RENAME TO todo_items;
      CREATE INDEX IF NOT EXISTS idx_todo_items_due ON todo_items(status, fired_at, due_at);
    `);
  })();
  console.log('[db] Allowed the in-progress status on to-dos');
}

/**
 * Additive migrations for databases created by earlier versions.
 * Adds missing columns, migrates only verifiable native runtime identity,
 * backfills agent tokens, and drops the never-written session_history table.
 */
function migrate() {
  const sourceColumns = db.prepare('PRAGMA table_info(session_reviews)').all() as { name: string; notnull: number }[];
  if (!sourceColumns.some((column) => column.name === 'source_kind')) {
    db.exec("ALTER TABLE session_reviews ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'answer' CHECK(source_kind IN ('answer', 'document'))");
  }
  if (!sourceColumns.some((column) => column.name === 'document_version')) {
    db.exec('ALTER TABLE session_reviews ADD COLUMN document_version INTEGER');
  }
  if (sourceColumns.some((column) => column.name === 'copilot_session_id' && column.notnull === 1)) {
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE session_reviews_nullable (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            copilot_session_id TEXT,
            question TEXT NOT NULL,
            source_kind TEXT NOT NULL DEFAULT 'answer' CHECK(source_kind IN ('answer', 'document')),
            document_version INTEGER,
            created_at TEXT NOT NULL
          );
          INSERT INTO session_reviews_nullable
            SELECT id, session_id, copilot_session_id, question, source_kind, document_version, created_at
            FROM session_reviews;
          DROP TABLE session_reviews;
          ALTER TABLE session_reviews_nullable RENAME TO session_reviews;
        `);
        if (db.prepare('PRAGMA foreign_key_check(session_review_rounds)').all().length) {
          throw new Error('Review migration would break saved revision history');
        }
      })();
    } finally { db.pragma('foreign_keys = ON'); }
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_reviews_session ON session_reviews(session_id)');
  migrateTodoStatus();
  const reviewColumns = db.prepare('PRAGMA table_info(session_review_rounds)').all() as { name: string }[];
  if (!reviewColumns.some((column) => column.name === 'active_action')) {
    db.exec("ALTER TABLE session_review_rounds ADD COLUMN active_action TEXT CHECK(active_action IS NULL OR active_action IN ('revision', 'comments'))");
  }
  const documentColumns = new Set((db.prepare('PRAGMA table_info(markdown_documents)').all() as { name: string }[])
    .map((column) => column.name));
  const documentSourceColumns: Record<string, string> = {
    source_path: 'TEXT',
    source_mode: "TEXT CHECK(source_mode IS NULL OR source_mode IN ('working', 'remote'))",
    source_repo: 'TEXT',
    source_branch: 'TEXT',
    source_commit: 'TEXT',
    source_hash: 'TEXT',
    source_synced_at: 'TEXT',
    source_error: 'TEXT',
  };
  for (const [column, type] of Object.entries(documentSourceColumns)) {
    if (!documentColumns.has(column)) db.exec(`ALTER TABLE markdown_documents ADD COLUMN ${column} ${type}`);
  }
  const agentColumns = new Set((db.prepare('PRAGMA table_info(scheduled_agents)').all() as { name: string }[]).map((c) => c.name));
  if (!agentColumns.has('avatar')) db.exec('ALTER TABLE scheduled_agents ADD COLUMN avatar TEXT');
  if (!agentColumns.has('tags')) db.exec("ALTER TABLE scheduled_agents ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
  // Dynamic schedule: the agent may pick when its next run should be.
  if (!agentColumns.has('dynamic_schedule')) db.exec('ALTER TABLE scheduled_agents ADD COLUMN dynamic_schedule INTEGER NOT NULL DEFAULT 0');
  // A space agent belongs to one project tab and shows on its map; no tab means a general agent.
  if (!agentColumns.has('tab_id')) db.exec('ALTER TABLE scheduled_agents ADD COLUMN tab_id TEXT REFERENCES tabs(id) ON DELETE SET NULL');
  if (!agentColumns.has('position_x')) db.exec('ALTER TABLE scheduled_agents ADD COLUMN position_x REAL');
  if (!agentColumns.has('position_y')) db.exec('ALTER TABLE scheduled_agents ADD COLUMN position_y REAL');
  // A 'chat' delivery is a prompt the user typed in the session panel, not queued messages.
  const deliveryColumns = new Set((db.prepare('PRAGMA table_info(message_deliveries)').all() as { name: string }[]).map((c) => c.name));
  if (!deliveryColumns.has('kind')) db.exec("ALTER TABLE message_deliveries ADD COLUMN kind TEXT NOT NULL DEFAULT 'messages'");
  if (!deliveryColumns.has('prompt')) db.exec('ALTER TABLE message_deliveries ADD COLUMN prompt TEXT');
  const runColumns = new Set((db.prepare('PRAGMA table_info(scheduled_agent_runs)').all() as { name: string }[]).map((c) => c.name));
  // A follow-up run continues an earlier run's conversation with the user's request.
  if (!runColumns.has('prompt')) db.exec('ALTER TABLE scheduled_agent_runs ADD COLUMN prompt TEXT');
  if (!runColumns.has('parent_run_id')) db.exec('ALTER TABLE scheduled_agent_runs ADD COLUMN parent_run_id TEXT');
  // The next run time the agent picked (when applied) and a sentence about that choice.
  if (!runColumns.has('next_run_pick')) db.exec('ALTER TABLE scheduled_agent_runs ADD COLUMN next_run_pick TEXT');
  if (!runColumns.has('next_run_note')) db.exec('ALTER TABLE scheduled_agent_runs ADD COLUMN next_run_note TEXT');
  if (!runColumns.has('woken_by')) db.exec('ALTER TABLE scheduled_agent_runs ADD COLUMN woken_by TEXT');
  // Group-chat (message hub) copies of a post, one per recipient.
  const messageColumns = new Set((db.prepare('PRAGMA table_info(session_messages)').all() as { name: string }[]).map((c) => c.name));
  if (!messageColumns.has('hub_id')) db.exec('ALTER TABLE session_messages ADD COLUMN hub_id TEXT');
  if (!messageColumns.has('hub_post_id')) db.exec('ALTER TABLE session_messages ADD COLUMN hub_post_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_messages_hub ON session_messages(hub_id, status)');
  // Messages AI Space sends for a queue or trigger node, not from a session or the user.
  if (!messageColumns.has('source_kind')) db.exec('ALTER TABLE session_messages ADD COLUMN source_kind TEXT');
  if (!messageColumns.has('source_id')) db.exec('ALTER TABLE session_messages ADD COLUMN source_id TEXT');
  // Messaging connections are always two-way now.
  db.exec("UPDATE message_channels SET direction = 'two_way' WHERE direction != 'two_way'");
  // Agent teams are group chats with roles, plan approval, a quality check and shutdown.
  const addMissing = (table: string, columns: Record<string, string>) => {
    const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    for (const [name, type] of Object.entries(columns)) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  };
  addMissing('message_hubs', {
    is_team: 'INTEGER NOT NULL DEFAULT 0',
    require_plan: 'INTEGER NOT NULL DEFAULT 0',
    check_command: 'TEXT',
    project_dir: 'TEXT',
    idle_notice_at: 'TEXT',
    color: 'TEXT',
    card_size: 'TEXT',
    card_color: 'TEXT',
  });
  // Every team gets its own flag color; older teams get one here, oldest first.
  const teamColors = db.prepare('SELECT color, status FROM message_hubs WHERE is_team = 1 AND color IS NOT NULL').all() as { color: string | null; status: string }[];
  for (const team of db.prepare('SELECT id, status FROM message_hubs WHERE is_team = 1 AND color IS NULL ORDER BY created_at, rowid').all() as { id: string; status: string }[]) {
    const color = pickTeamColor(teamColors);
    db.prepare('UPDATE message_hubs SET color = ? WHERE id = ?').run(color, team.id);
    teamColors.push({ color, status: team.status });
  }
  addMissing('hub_members', { role: "TEXT NOT NULL DEFAULT ''", state: "TEXT NOT NULL DEFAULT 'active'", instructions: "TEXT NOT NULL DEFAULT ''" });
  addMissing('hub_tasks', { plan: 'TEXT', plan_status: 'TEXT', plan_feedback: 'TEXT' });
  const cols = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));
  const addingTerminalRuntimeState = !names.has('terminal_runtime_state');

  const additive: Record<string, string> = {
    kind: "TEXT NOT NULL DEFAULT 'session' CHECK(kind IN ('session', 'document'))",
    copilot_session_id: 'TEXT',
    terminal_window_id: 'INTEGER',
    terminal_runtime_state:
      "TEXT NOT NULL DEFAULT 'inactive' " +
      "CHECK(terminal_runtime_state IN ('inactive', 'starting', 'running', 'waiting'))",
    terminal_launch_generation: 'INTEGER NOT NULL DEFAULT 0',
    terminal_launch_started_at: 'TEXT',
    terminal_runtime_id: 'TEXT',
    terminal_process_id: 'INTEGER',
    terminal_process_started_at: 'TEXT',
    token: 'TEXT',
    container_id: 'TEXT REFERENCES containers(id) ON DELETE SET NULL',
    tab_id: 'TEXT REFERENCES tabs(id)',
    permission_mode:
      "TEXT NOT NULL DEFAULT 'ask' " +
      "CHECK(permission_mode IN ('ask', 'assisted', 'workspace_tools', 'workspace_tools_network', 'full_access'))",
    no_ask_user: 'INTEGER NOT NULL DEFAULT 0 CHECK(no_ask_user IN (0, 1))',
    active_permission_mode:
      "TEXT CHECK(active_permission_mode IS NULL OR active_permission_mode IN " +
      "('ask', 'assisted', 'workspace_tools', 'workspace_tools_network', 'full_access'))",
    active_no_ask_user:
      'INTEGER CHECK(active_no_ask_user IS NULL OR active_no_ask_user IN (0, 1))',
    copilot_workspace_id: 'TEXT',
    copilot_app_managed: 'INTEGER NOT NULL DEFAULT 0',
    active_plugin_keys: 'TEXT',
    machine_id: 'TEXT REFERENCES machines(id) ON DELETE SET NULL',
    allowed_dirs: 'TEXT',
    model: 'TEXT',
    reasoning_effort: 'TEXT',
    notifications_muted: 'INTEGER NOT NULL DEFAULT 0 CHECK(notifications_muted IN (0, 1))',
    card_size: 'TEXT',
    card_color: 'TEXT',
    cli: "TEXT NOT NULL DEFAULT 'copilot' CHECK(cli IN ('copilot', 'claude'))",
    // Set on the hidden session that gives a space's scheduled agent its links and token.
    scheduled_agent_id: 'TEXT',
  };

  for (const [col, type] of Object.entries(additive)) {
    if (!names.has(col)) {
      db.exec(`ALTER TABLE sessions ADD COLUMN ${col} ${type}`);
      console.log(`[db] Added missing column sessions.${col}`);
    }
  }

  if (addingTerminalRuntimeState) {
    db.prepare(`
      UPDATE sessions
      SET terminal_runtime_state =
            CASE
              WHEN copilot_app_managed = 0 AND terminal_window_id IS NOT NULL
              THEN 'starting'
              ELSE 'inactive'
            END,
          terminal_launch_generation =
            CASE
              WHEN copilot_app_managed = 0 AND terminal_window_id IS NOT NULL
              THEN MAX(terminal_launch_generation, 1)
              ELSE terminal_launch_generation
            END,
          terminal_launch_started_at =
            CASE
              WHEN copilot_app_managed = 0 AND terminal_window_id IS NOT NULL
              THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              ELSE NULL
            END
    `).run();
  }

  db.prepare(`
    UPDATE sessions
    SET active_permission_mode = NULL,
        active_no_ask_user = NULL,
        active_plugin_keys = NULL,
        terminal_window_id = NULL,
        terminal_runtime_state = 'inactive',
        terminal_launch_started_at = NULL,
        terminal_runtime_id = NULL,
        terminal_process_id = NULL,
        terminal_process_started_at = NULL
    WHERE copilot_app_managed = 1
       OR terminal_runtime_state = 'inactive'
  `).run();
  db.prepare(`
    UPDATE sessions
    SET active_permission_mode = COALESCE(active_permission_mode, permission_mode),
        active_no_ask_user = COALESCE(active_no_ask_user, no_ask_user)
    WHERE copilot_app_managed = 0
      AND terminal_runtime_state != 'inactive'
  `).run();

  const containerCols = db.prepare('PRAGMA table_info(containers)').all() as { name: string }[];
  if (!containerCols.some((c) => c.name === 'tab_id')) {
    db.exec('ALTER TABLE containers ADD COLUMN tab_id TEXT REFERENCES tabs(id)');
    console.log('[db] Added missing column containers.tab_id');
  }
  if (!containerCols.some((c) => c.name === 'custom_definition')) {
    db.exec("ALTER TABLE containers ADD COLUMN custom_definition TEXT NOT NULL DEFAULT ''");
    console.log('[db] Added missing column containers.custom_definition');
  }

  const tabCols = db.prepare('PRAGMA table_info(tabs)').all() as { name: string }[];
  if (tabCols.length > 0 && !tabCols.some((c) => c.name === 'context')) {
    db.exec('ALTER TABLE tabs ADD COLUMN context TEXT');
    console.log('[db] Added missing column tabs.context');
  }
  if (tabCols.length > 0 && !tabCols.some((c) => c.name === 'note')) {
    db.exec('ALTER TABLE tabs ADD COLUMN note TEXT');
    console.log('[db] Added missing column tabs.note');
  }
  if (tabCols.length > 0 && !tabCols.some((c) => c.name === 'folder_id')) {
    // Added without the inline REFERENCES clause: SQLite cannot add a column
    // with a foreign key to an existing table. tab_folders is created above in
    // initSchema, and folder deletion clears the column explicitly.
    db.exec('ALTER TABLE tabs ADD COLUMN folder_id TEXT');
    console.log('[db] Added missing column tabs.folder_id');
  }
  if (tabCols.length > 0 && !tabCols.some((c) => c.name === 'is_open')) {
    db.exec('ALTER TABLE tabs ADD COLUMN is_open INTEGER NOT NULL DEFAULT 1');
    console.log('[db] Added missing column tabs.is_open');
  }
  const folderCols = db.prepare('PRAGMA table_info(tab_folders)').all() as { name: string }[];
  if (folderCols.length > 0 && !folderCols.some((c) => c.name === 'parent_id')) {
    db.exec('ALTER TABLE tab_folders ADD COLUMN parent_id TEXT');
    console.log('[db] Added missing column tab_folders.parent_id');
  }
  if (tabCols.length > 0 && !tabCols.some((c) => c.name === 'copilot_project_id')) {
    db.exec('ALTER TABLE tabs ADD COLUMN copilot_project_id TEXT');
    console.log('[db] Added missing column tabs.copilot_project_id');
  }
  if (tabCols.length > 0 && !tabCols.some((c) => c.name === 'copilot_project_path')) {
    db.exec('ALTER TABLE tabs ADD COLUMN copilot_project_path TEXT');
    console.log('[db] Added missing column tabs.copilot_project_path');
  }
  if (tabCols.length > 0 && !tabCols.some((c) => c.name === 'agent_pool_mode')) {
    const addAgentPoolMode = db.transaction(() => {
      // Empty tab_agents used to mean "the whole roster". Keep that behavior
      // for existing projects while marking any stored subset as explicit.
      db.exec(
        "ALTER TABLE tabs ADD COLUMN agent_pool_mode TEXT NOT NULL DEFAULT 'all' " +
        "CHECK(agent_pool_mode IN ('all', 'selected'))"
      );
      db.exec(`
        UPDATE tabs
        SET agent_pool_mode = 'selected'
        WHERE EXISTS (SELECT 1 FROM tab_agents WHERE tab_agents.tab_id = tabs.id)
      `);
    });
    addAgentPoolMode();
    console.log('[db] Preserved existing project agent pools');
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tabs_copilot_project
    ON tabs(copilot_project_id)
    WHERE copilot_project_id IS NOT NULL
  `);

  const linkCols = db.prepare('PRAGMA table_info(context_links)').all() as { name: string }[];
  const linkAdditive: Record<string, string> = {
    source_copilot_session_id: 'TEXT',
    max_turn_index: 'INTEGER',
    is_fork_origin: 'INTEGER NOT NULL DEFAULT 0',
    custom_name: "TEXT NOT NULL DEFAULT '' COLLATE NOCASE",
    custom_definition: "TEXT NOT NULL DEFAULT ''",
  };
  for (const [col, type] of Object.entries(linkAdditive)) {
    if (!linkCols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE context_links ADD COLUMN ${col} ${type}`);
      console.log(`[db] Added missing column context_links.${col}`);
    }
  }
  migrateContextLinksSchema();

  const repoCols = db.prepare('PRAGMA table_info(repos)').all() as { name: string }[];
  if (repoCols.length > 0 && !repoCols.some((c) => c.name === 'source')) {
    db.exec("ALTER TABLE repos ADD COLUMN source TEXT NOT NULL DEFAULT 'local'");
    console.log('[db] Added missing column repos.source');
  }

  const databaseNodeCols = db.prepare('PRAGMA table_info(database_nodes)').all() as { name: string }[];
  if (databaseNodeCols.length > 0 && !databaseNodeCols.some((c) => c.name === 'kind')) {
    db.exec("ALTER TABLE database_nodes ADD COLUMN kind TEXT NOT NULL DEFAULT 'local'");
    console.log('[db] Added missing column database_nodes.kind');
  }
  if (databaseNodeCols.length > 0 && !databaseNodeCols.some((c) => c.name === 'remote_id')) {
    db.exec('ALTER TABLE database_nodes ADD COLUMN remote_id TEXT');
    console.log('[db] Added missing column database_nodes.remote_id');
  }

  const flowRunCols = db.prepare('PRAGMA table_info(agent_flow_runs)').all() as { name: string }[];
  if (flowRunCols.length > 0 && !flowRunCols.some((c) => c.name === 'logs_truncated')) {
    db.exec('ALTER TABLE agent_flow_runs ADD COLUMN logs_truncated INTEGER NOT NULL DEFAULT 0');
    console.log('[db] Added missing column agent_flow_runs.logs_truncated');
  }
  migrateAgentFlowHistory();

  migrateContainerKinds();
  migrateHistoryContainerKind();

  // Backfill tokens for sessions created before token auth existed
  const untokened = db
    .prepare("SELECT id FROM sessions WHERE token IS NULL OR token = ''")
    .all() as { id: string }[];
  if (untokened.length > 0) {
    const setToken = db.prepare('UPDATE sessions SET token = ? WHERE id = ?');
    const run = db.transaction(() => {
      for (const row of untokened) setToken.run(randomUUID(), row.id);
    });
    run();
    console.log(`[db] Backfilled tokens for ${untokened.length} session(s)`);
  }

  // session_history was never written to; drop it if it exists and is empty
  const historyTable = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='session_history'")
    .get() as { name: string } | undefined;
  if (historyTable) {
    const { c } = db.prepare('SELECT COUNT(*) as c FROM session_history').get() as { c: number };
    if (c === 0) {
      db.exec('DROP TABLE session_history');
      console.log('[db] Dropped unused session_history table');
    }
  }

  migrateAgents();
}

/**
 * Detach immutable run history from the editable flow topology.
 *
 * Older schemas cascaded run steps, approvals, artifacts, and logs whenever a
 * node, session, flow, or project was deleted. Snapshot the labels required to
 * render history, then keep only the run-owned foreign keys so topology can be
 * removed without erasing completed execution records.
 */
function migrateAgentFlowHistory() {
  const tableSql = (name: string) =>
    (
      db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(name) as { sql: string } | undefined
    )?.sql ?? '';
  const columns = (name: string) =>
    new Set(
      (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[])
        .map((column) => column.name)
    );

  const runColumns = columns('agent_flow_runs');
  const nodeRunColumns = columns('agent_flow_node_runs');
  const artifactColumns = columns('agent_flow_artifacts');
  const needsMigration =
    !runColumns.has('flow_name') ||
    !runColumns.has('tab_id') ||
    !runColumns.has('tab_name') ||
    !nodeRunColumns.has('node_name') ||
    !nodeRunColumns.has('node_role') ||
    !nodeRunColumns.has('node_position') ||
    !nodeRunColumns.has('session_id') ||
    !nodeRunColumns.has('session_name') ||
    !nodeRunColumns.has('session_status_snapshot') ||
    !artifactColumns.has('deleted_at') ||
    /REFERENCES\s+agent_flows/i.test(tableSql('agent_flow_runs')) ||
    /REFERENCES\s+agent_flow_nodes/i.test(tableSql('agent_flow_node_runs')) ||
    /REFERENCES\s+agent_flow_nodes/i.test(tableSql('agent_flow_approvals')) ||
    /REFERENCES\s+agent_flow_nodes/i.test(tableSql('agent_flow_artifacts')) ||
    /REFERENCES\s+agent_flow_nodes/i.test(tableSql('agent_flow_logs'));

  if (!needsMigration) return;

  const runFlowName = runColumns.has('flow_name')
    ? "COALESCE(NULLIF(r.flow_name, ''), f.name, 'Deleted flow')"
    : "COALESCE(f.name, 'Deleted flow')";
  const runTabId = runColumns.has('tab_id')
    ? "COALESCE(NULLIF(r.tab_id, ''), f.tab_id, '')"
    : "COALESCE(f.tab_id, '')";
  const runTabName = runColumns.has('tab_name')
    ? "COALESCE(NULLIF(r.tab_name, ''), t.name, 'Deleted project')"
    : "COALESCE(t.name, 'Deleted project')";
  const nodeName = nodeRunColumns.has('node_name')
    ? "COALESCE(NULLIF(nr.node_name, ''), n.name, 'Deleted node')"
    : "COALESCE(n.name, 'Deleted node')";
  const nodeRole = nodeRunColumns.has('node_role')
    ? "COALESCE(nr.node_role, n.role, 'custom')"
    : "COALESCE(n.role, 'custom')";
  const nodePosition = nodeRunColumns.has('node_position')
    ? 'nr.node_position'
    : `COALESCE((
        SELECT COUNT(*)
        FROM agent_flow_nodes preceding
        WHERE preceding.flow_id = n.flow_id
          AND (
            preceding.created_at < n.created_at
            OR (preceding.created_at = n.created_at AND preceding.id < n.id)
          )
      ), 0)`;
  const sessionId = nodeRunColumns.has('session_id')
    ? "COALESCE(NULLIF(nr.session_id, ''), n.session_id, '')"
    : "COALESCE(n.session_id, '')";
  const sessionName = nodeRunColumns.has('session_name')
    ? "COALESCE(NULLIF(nr.session_name, ''), s.name, 'Deleted session')"
    : "COALESCE(s.name, 'Deleted session')";
  const sessionStatus = nodeRunColumns.has('session_status_snapshot')
    ? "COALESCE(nr.session_status_snapshot, s.status, 'idle')"
    : "COALESCE(s.status, 'idle')";
  const artifactDeletedAt = artifactColumns.has('deleted_at') ? 'deleted_at' : 'NULL';

  db.pragma('foreign_keys = OFF');
  try {
    const rebuild = db.transaction(() => {
      db.exec(`
        DROP TABLE IF EXISTS agent_flow_logs_migrated;
        DROP TABLE IF EXISTS agent_flow_artifacts_migrated;
        DROP TABLE IF EXISTS agent_flow_approvals_migrated;
        DROP TABLE IF EXISTS agent_flow_node_runs_migrated;
        DROP TABLE IF EXISTS agent_flow_runs_migrated;

        CREATE TABLE agent_flow_runs_migrated (
          id TEXT PRIMARY KEY,
          flow_id TEXT NOT NULL,
          flow_name TEXT NOT NULL DEFAULT '',
          tab_id TEXT NOT NULL DEFAULT '',
          tab_name TEXT NOT NULL DEFAULT '',
          goal TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'running'
            CHECK(status IN ('running', 'paused', 'completed', 'failed')),
          started_at TEXT NOT NULL DEFAULT (datetime('now')),
          completed_at TEXT,
          logs_truncated INTEGER NOT NULL DEFAULT 0
        );

        INSERT INTO agent_flow_runs_migrated
          (id, flow_id, flow_name, tab_id, tab_name, goal, status,
           started_at, completed_at, logs_truncated)
        SELECT r.id, r.flow_id, ${runFlowName}, ${runTabId}, ${runTabName},
               r.goal, r.status, r.started_at, r.completed_at, r.logs_truncated
        FROM agent_flow_runs r
        LEFT JOIN agent_flows f ON f.id = r.flow_id
        LEFT JOIN tabs t ON t.id = f.tab_id;

        CREATE TABLE agent_flow_node_runs_migrated (
          run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          node_name TEXT NOT NULL DEFAULT '',
          node_role TEXT NOT NULL DEFAULT 'custom'
            CHECK(node_role IN ('intake', 'orchestrator', 'worker', 'reviewer', 'qa', 'custom')),
          node_position INTEGER NOT NULL DEFAULT 0,
          session_id TEXT NOT NULL DEFAULT '',
          session_name TEXT NOT NULL DEFAULT '',
          session_status_snapshot TEXT NOT NULL DEFAULT 'idle'
            CHECK(session_status_snapshot IN ('idle', 'running', 'waiting')),
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending', 'ready', 'waiting_approval', 'running', 'completed', 'rejected', 'failed')),
          attempt INTEGER NOT NULL DEFAULT 0,
          input_path TEXT,
          output_path TEXT,
          error TEXT,
          started_at TEXT,
          completed_at TEXT,
          PRIMARY KEY(run_id, node_id)
        );

        INSERT INTO agent_flow_node_runs_migrated
          (run_id, node_id, node_name, node_role, node_position,
           session_id, session_name, session_status_snapshot, status, attempt,
           input_path, output_path, error, started_at, completed_at)
        SELECT nr.run_id, nr.node_id, ${nodeName}, ${nodeRole}, ${nodePosition},
               ${sessionId}, ${sessionName}, ${sessionStatus}, nr.status, nr.attempt,
               nr.input_path, nr.output_path, nr.error, nr.started_at, nr.completed_at
        FROM agent_flow_node_runs nr
        LEFT JOIN agent_flow_nodes n ON n.id = nr.node_id
        LEFT JOIN sessions s ON s.id = n.session_id;

        CREATE TABLE agent_flow_approvals_migrated (
          run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          decision TEXT NOT NULL CHECK(decision IN ('approved', 'rejected')),
          decided_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY(run_id, node_id, attempt)
        );
        INSERT INTO agent_flow_approvals_migrated
          (run_id, node_id, attempt, decision, decided_at)
        SELECT run_id, node_id, attempt, decision, decided_at
        FROM agent_flow_approvals;

        CREATE TABLE agent_flow_artifacts_migrated (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('input', 'output', 'error')),
          path TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );
        INSERT INTO agent_flow_artifacts_migrated
          (id, run_id, node_id, attempt, kind, path, created_at, deleted_at)
        SELECT id, run_id, node_id, attempt, kind, path, created_at, ${artifactDeletedAt}
        FROM agent_flow_artifacts;

        CREATE TABLE agent_flow_logs_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES agent_flow_runs(id) ON DELETE CASCADE,
          node_id TEXT,
          attempt INTEGER NOT NULL DEFAULT 0,
          stream TEXT NOT NULL CHECK(stream IN ('system', 'stdout', 'stderr')),
          message TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO agent_flow_logs_migrated
          (id, run_id, node_id, attempt, stream, message, created_at)
        SELECT id, run_id, node_id, attempt, stream, message, created_at
        FROM agent_flow_logs;

        DROP TABLE agent_flow_logs;
        DROP TABLE agent_flow_artifacts;
        DROP TABLE agent_flow_approvals;
        DROP TABLE agent_flow_node_runs;
        DROP TABLE agent_flow_runs;

        ALTER TABLE agent_flow_runs_migrated RENAME TO agent_flow_runs;
        ALTER TABLE agent_flow_node_runs_migrated RENAME TO agent_flow_node_runs;
        ALTER TABLE agent_flow_approvals_migrated RENAME TO agent_flow_approvals;
        ALTER TABLE agent_flow_artifacts_migrated RENAME TO agent_flow_artifacts;
        ALTER TABLE agent_flow_logs_migrated RENAME TO agent_flow_logs;

        CREATE INDEX idx_agent_flow_runs_flow_started
          ON agent_flow_runs(flow_id, started_at DESC);
        CREATE INDEX idx_agent_flow_logs_run_id
          ON agent_flow_logs(run_id, id);
      `);

      if ((db.pragma('foreign_key_check') as unknown[]).length > 0) {
        throw new Error('Agent flow history migration would leave dangling references.');
      }
    });
    rebuild();
    console.log('[db] Preserved agent flow history independently from live topology');
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Guarantee the General tab.
 *
 * Everything must live on some tab, so General is created first and anything
 * predating tabs is adopted into it. It is deliberately not renamable or
 * deletable, which keeps a guaranteed home for sessions when another tab goes
 * away.
 */
function seedGeneralTab() {
  let general = db.prepare('SELECT id FROM tabs WHERE is_general = 1').get() as
    | { id: string }
    | undefined;
  let created = false;

  if (!general) {
    const id = randomUUID();
    db.prepare(
      `INSERT INTO tabs (id, name, position, is_general, agent_pool_mode)
       VALUES (?, 'General', 0, 1, 'selected')`
    ).run(id);
    general = { id };
    created = true;
    console.log('[db] Created the General tab');
  }

  if (created) {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO tab_agents (tab_id, agent_id)
       SELECT ?, id FROM agents WHERE id = ?`
    );
    const addDefaults = db.transaction(() => {
      for (const agentId of DEFAULT_AGENT_POOL_IDS) insert.run(general!.id, agentId);
    });
    addDefaults();
  }

  for (const table of ['sessions', 'containers'] as const) {
    const orphaned = db
      .prepare(`UPDATE ${table} SET tab_id = ? WHERE tab_id IS NULL`)
      .run(general.id).changes;
    if (orphaned > 0) console.log(`[db] Moved ${orphaned} ${table} row(s) onto the General tab`);
  }
}

/**
 * Keep the containers.kind CHECK constraint current.
 *
 * SQLite cannot alter a CHECK constraint, so the table is rebuilt following the
 * procedure from the SQLite docs: disable foreign keys, copy into a new table
 * inside a transaction, swap the names, then verify referential integrity
 * before turning enforcement back on.
 */
function migrateContainerKinds() {
  const existing = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='containers'")
    .get() as { sql: string } | undefined;

  if (!existing || existing.sql.includes("'custom'")) return;

  db.pragma('foreign_keys = OFF');
  try {
    const rebuild = db.transaction(() => {
      db.exec(`
        CREATE TABLE containers_migrated (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'context' CHECK(kind IN ('context', 'boundary', 'skills', 'agent_pool', 'custom')),
          custom_definition TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT '#6366f1',
          position_x REAL NOT NULL DEFAULT 40,
          position_y REAL NOT NULL DEFAULT 40,
          width REAL NOT NULL DEFAULT 520,
          height REAL NOT NULL DEFAULT 360,
          tab_id TEXT REFERENCES tabs(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          CHECK(kind != 'custom' OR length(trim(custom_definition)) > 0)
        );

        INSERT INTO containers_migrated
          (id, name, kind, color, position_x, position_y, width, height, tab_id, created_at, updated_at, custom_definition)
        SELECT id, name, kind, color, position_x, position_y, width, height, tab_id, created_at, updated_at, custom_definition
        FROM containers;

        DROP TABLE containers;
        ALTER TABLE containers_migrated RENAME TO containers;
      `);
      if ((db.pragma('foreign_key_check') as unknown[]).length > 0) {
        throw new Error('Container migration would leave dangling references.');
      }
    });
    rebuild();
    console.log('[db] Rebuilt containers to allow new container kinds');
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Allow the 'history' container kind, which shares full conversation history
 * between every member session.
 *
 * SQLite cannot alter a CHECK constraint in place, so this follows the same
 * rebuild flow used by migrateContainerKinds.
 */
function migrateHistoryContainerKind() {
  const existing = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='containers'")
    .get() as { sql: string } | undefined;

  if (!existing || existing.sql.includes("'history'")) return;

  db.pragma('foreign_keys = OFF');
  try {
    const rebuild = db.transaction(() => {
      db.exec(`
        CREATE TABLE containers_history_migrated (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'context' CHECK(kind IN ('context', 'boundary', 'skills', 'agent_pool', 'history', 'custom')),
          custom_definition TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT '#6366f1',
          position_x REAL NOT NULL DEFAULT 40,
          position_y REAL NOT NULL DEFAULT 40,
          width REAL NOT NULL DEFAULT 520,
          height REAL NOT NULL DEFAULT 360,
          tab_id TEXT REFERENCES tabs(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          CHECK(kind != 'custom' OR length(trim(custom_definition)) > 0)
        );

        INSERT INTO containers_history_migrated
          (id, name, kind, color, position_x, position_y, width, height, tab_id, created_at, updated_at, custom_definition)
        SELECT id, name, kind, color, position_x, position_y, width, height, tab_id, created_at, updated_at, custom_definition
        FROM containers;

        DROP TABLE containers;
        ALTER TABLE containers_history_migrated RENAME TO containers;
      `);
      if ((db.pragma('foreign_key_check') as unknown[]).length > 0) {
        throw new Error('History container migration would leave dangling references.');
      }
    });
    rebuild();
    console.log('[db] Rebuilt containers to allow the history container kind');
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Keep context link types current and allow several distinct relationship
 * types in the same direction between a pair of sessions.
 *
 * SQLite cannot alter a CHECK constraint in place, so this follows the same
 * documented rebuild flow used for container kinds.
 */
function migrateContextLinksSchema() {
  const existing = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='context_links'")
    .get() as { sql: string } | undefined;

  if (
    !existing ||
    (
      existing.sql.includes("'custom'") &&
      /UNIQUE\s*\(\s*source_session_id\s*,\s*target_session_id\s*,\s*link_type\s*,\s*custom_name\s*\)/i.test(existing.sql)
    )
  ) return;

  db.pragma('foreign_keys = OFF');
  try {
    const rebuild = db.transaction(() => {
      db.exec(`
        CREATE TABLE context_links_migrated (
          id TEXT PRIMARY KEY,
          source_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          target_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          link_type TEXT NOT NULL DEFAULT 'full_history' CHECK(link_type IN ('full_history', 'summary', 'boundary', 'worktree', 'custom')),
          custom_name TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
          custom_definition TEXT NOT NULL DEFAULT '',
          source_copilot_session_id TEXT,
          max_turn_index INTEGER,
          is_fork_origin INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          CHECK((link_type = 'custom' AND length(trim(custom_name)) > 0 AND length(trim(custom_definition)) > 0)
            OR (link_type != 'custom' AND custom_name = '' AND custom_definition = '')),
          UNIQUE(source_session_id, target_session_id, link_type, custom_name)
        );

        INSERT INTO context_links_migrated
          (id, source_session_id, target_session_id, link_type,
           source_copilot_session_id, max_turn_index, is_fork_origin, created_at, custom_name, custom_definition)
        SELECT id, source_session_id, target_session_id, link_type,
               source_copilot_session_id, max_turn_index, is_fork_origin, created_at, custom_name, custom_definition
        FROM context_links;

        DROP TABLE context_links;
        ALTER TABLE context_links_migrated RENAME TO context_links;
      `);
      if ((db.pragma('foreign_key_check') as unknown[]).length > 0) {
        throw new Error('Context link migration would leave dangling references.');
      }
    });
    rebuild();

    console.log('[db] Rebuilt context_links for multiple relationship types');
  } finally {
    db.pragma('foreign_keys = ON');
  }
}
function migrateAgents() {
  const cols = db.prepare('PRAGMA table_info(agents)').all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));

  const additive: Record<string, string> = {
    persona: 'TEXT',
    focus: 'TEXT',
    style: 'TEXT',
    is_merged: 'INTEGER NOT NULL DEFAULT 0',
    is_builtin: 'INTEGER NOT NULL DEFAULT 0',
    source_agent_ids: 'TEXT',
  };

  for (const [col, type] of Object.entries(additive)) {
    if (!names.has(col)) {
      db.exec(`ALTER TABLE agents ADD COLUMN ${col} ${type}`);
      console.log(`[db] Added missing column agents.${col}`);
    }
  }

  // Mark the shipped roster so it can be protected from deletion
  const markBuiltin = db.prepare('UPDATE agents SET is_builtin = 1 WHERE id = ? AND is_builtin = 0');
  let marked = 0;
  const markAll = db.transaction(() => {
    for (const a of BUILTIN_AGENTS) marked += markBuiltin.run(a.id).changes;
  });
  markAll();
  if (marked > 0) console.log(`[db] Marked ${marked} built-in agent(s)`);

  // Backfill built-in personas for databases seeded before they were stored
  const backfill = db.prepare(
    `UPDATE agents SET persona = ?, focus = ?, style = ?
     WHERE id = ? AND (persona IS NULL OR persona = '')`
  );
  let filled = 0;
  const run = db.transaction(() => {
    for (const a of BUILTIN_AGENTS) {
      filled += backfill.run(a.persona, a.focus, a.style, a.id).changes;
    }
  });
  run();
  if (filled > 0) console.log(`[db] Backfilled personas for ${filled} built-in agent(s)`);
}
