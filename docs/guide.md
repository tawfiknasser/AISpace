# AI Space guide

A visual control plane for GitHub Copilot CLI and Claude Code sessions. Each session
is a box on a canvas; you spawn real terminals, assign agent roles, and wire context
between sessions by drawing arrows. You pick the CLI per session, and one map can mix
both; see [What works with each CLI](#what-works-with-each-cli).

## Why

Running several AI CLI sessions at once has three problems: you cannot tell
which one is waiting on you, they cannot see each other's work, and there is no
way to say what each is allowed to do.

AI Space addresses all three by reading the CLI's own data rather than wrapping or
replacing it:

- **Which session needs me?** Status comes from the terminal tab's process list
  (and, for Claude, its transcript), so `waiting` means the CLI is genuinely
  sitting at its prompt.
- **What does this session know?** History is read from Copilot's session store or
  Claude's transcript, and shared along the arrows and containers you draw.
- **What is it allowed to do?** Access is token-scoped per session, and sub-agent
  use is restricted by policy and audited against what actually ran.

Nothing is scraped from terminal output. Agents receive their role and their
shared context because each CLI automatically reads the instruction files AI Space
generates for its sessions.

## Features

### Canvas & layout

| Feature | What it is |
|---|---|
| AI Space toolbar, status, and creation actions | The toolbar is the command center: it shows the AI Space brand, toolbar status summary, live status counts for running/waiting/idle sessions, a small **clock** (HH:MM:SS, this computer's local time) in the middle (hidden on phones), notifications, the Scheduled, Releases, To-do and Prompts spaces, Add MD, and the New Session entry point. |
| Canvas navigation and connection controls | The top of the map has **Connect as** (relationship type) with the **Container** menu at the right end of that line, and a row with Sub-agents, Messages, Group chat, Agent team, Queue, Database, Function, **Source**, Trigger, Machines and **Agent Flow**. The bottom-left corner has the zoom buttons with the 2D/3D switch (a square icon for 2D, a cube for 3D) standing upright right beside them. The zoom buttons include **Pan map** (the hand): drag the map with the left mouse button. Drag empty map to select several items, then drag any selected item to move the group. |
| Works on every screen size | The layout adapts from phones (360 px) to ultrawide monitors. On narrow screens the toolbar keeps the status dots, System, notifications and **New Session**; Scheduled, Releases, To-do, Prompts and Add MD move into a **More** menu. Agent Flow and the **Container** menu live on the map itself. Map controls scroll sideways and turn into icons, the minimap hides, and touch screens pan the map with one finger. On phones the Sessions list slides over the map, side panels and large dialogs fill the screen, the timeline stays visible because there is no hover, and Scheduled agents and Releases stack instead of sitting side by side. |
| Opens where your nodes are | Opening a space, or switching to another one, fits the map to its nodes, so you never land on empty space. If you start panning right away, the map leaves your view alone. |
| New nodes land in the middle | A new session, container or node appears in the middle of what you are looking at (beside the side panel, not under it), moved down a little if something is already there. |
| Node menu (right-click) | Right-click a session, document, group chat, queue or trigger for a small menu: **Focus** (fades every other card back, draws only this node's lines and zooms to it and the nodes linked to it; **Exit focus** or Esc ends it), **Size** S / M / L, **Color** (blue, green, amber, rose or the default) and when the node was **last active**. Size and color are saved with the node. Changing them does not count as activity. |
| Full AI Space canvas layout | The visual canvas is the main React Flow board where session nodes, containers, context links between sessions, labels, flow edges, and the minimap are arranged. It keeps dense graphs readable while preserving the project tab's visible topology. |

**3D map.** The **2D | 3D** switch in the bottom-left corner of the map shows the same
project in 3D, floating in real-looking outer space (no grid): the Milky Way
faintly crosses a dark sky with its warm core, dust lanes and pink gas clouds,
and thousands of stars in true star colors sit infinitely far away. Nearer
stars fill the space around the map itself: zoom in and you fly toward them,
zoom out and they shrink and fade. Sessions float as cards over their spot, containers
become colored platforms (nested ones are raised), relationships arc between
cards in their usual colors, and group chats and teams sit as rings in their
color. Height shows activity: running sessions float highest and glow green,
waiting ones sit in the middle in amber. Small lights travel along the lines to
show which way context and messages flow, and each message flies as a spark from
sender to receiver (group chat posts go through the hub). Hover a card to light
up its neighbors and dim the rest; click it to open it and fly the camera there.
Drag to move around, right-drag or Shift+drag to turn, and scroll to zoom toward
the pointer. The keyboard works too: arrow keys or WASD move, Q/E turn, +/−
zoom. The pad at the bottom left does the same with the mouse (hold a button to
keep moving). The view can't drift away from the map. **Fly** lets you fly
through the space like a bird: drag to look around, W/S (or ↑/↓) fly where you
look, A/D slide sideways, R/F or +/− go up and down, Q/E turn, and scroll to
glide. The view leans into turns, and you can't fly under the floor or far
away from the map. **Land** (or Esc) glides back to the map view over the spot
you were looking at. **Orbit** turns the
map slowly, **Reset view** brings the camera back, and **Legend** explains the
colors.

The **timeline** at the bottom adds time (4D): press play to watch the project
grow from its first session to now, with past messages flying again, or drag to
any moment. Each change gets an equal share of the slider, so quiet weeks don't
slow the replay. **Live** goes back to now. The 2D map has the same timeline:
cards and lines appear as they were made, messages fly between cards as
sparks, and moving, connecting and deleting pause until you go back to Live.
The timeline stays hidden until you point at the bottom of the map (or tab to
it); it stays shown while it plays or looks back in time.
Changes that agents make to the map (a new worker, a fork, a link, a document,
a group chat) show as small amber dots on the slider. Point at a dot to read
it, click it to jump there; while you replay or look back, the change just
behind the slider is written under it. The same changes also pop up as
notifications ("Lead changed the map"); several changes from one agent within a
minute fold into one notification.

**Patrol ship.** A small spaceship flies from card to card on both the 2D and
3D maps and checks that each session works well: its terminal, whether it waits
too long for you, makes progress, has failing tool calls or recent errors,
stuck messages, settings that need a restart, and document file sync. Each card
gets a badge: ✓ working well, ! needs a look, ✕ problem. The checks read local
data only, so they cost no AI credits. **Patrol** on the map opens the log
(worst first), **Pause** / **Start**, and **⚙ Settings**, saved per project:
turn each check on or off, set its time limits, the ship's speed and stop time,
and which cards to visit. Group chats are not checked. Results reset when you
reload or change project, and stay when you switch 2D/3D.
Moving, connecting and deleting things stays in 2D. The choice is remembered;
2D is the default, and the 3D code loads only when you turn it on.

The **System** light in the top bar checks the server every 5 seconds. Green
means all is well. Amber means the database has a problem, a check was missed
(Retrying), or live updates are reconnecting. Red means the server has not
answered for about 30 seconds. It does not watch your AI CLI or the tunnel.

The light also watches the computer's health (checked every 30 seconds):

| Check | Amber | Red |
|---|---|---|
| Free disk space | under 20 GB | under 5 GB |
| Server memory | over 2 GB, or heap over 70% of its limit | over 4 GB, or heap over 85% |
| Database size | over 5 GB | over 10 GB |
| Sessions | over 300 | over 600 |
| Session folders | over 300 | over 600 |

When a check turns red, the light pulses red and a red notification pops up
once, with an **Open system** button. Set `CLI_MANAGER_RESOURCE_LIMITS` to JSON
(for example `{"diskFreeWarnBytes": 50000000000}`) to change a limit.

**Clean up.** The System dashboard shows each check and a **Clean up…**
button. It lists projects and sessions not used for 7–90 days (30 by default)
and session folders that no session uses, with their size. Running sessions,
the General tab, and projects with a running flow are never listed. Folders
with unsaved code changes or commits that are not pushed are marked, and
**Select all safe** skips them. Nothing is picked by default and nothing is
deleted until you confirm. Before deleting, the database is backed up to
`~/.cli-manager/backups` (the newest 5 are kept). Big folders are removed in
the background so the server stays responsive. The CLIs' own history in
`~/.copilot` and `~/.claude` is never touched.

**2D sky.** Behind the 2D map, small stars in true star colors drift slightly
as you pan (near ones more than far ones), some twinkle, and now and then a
shooting star crosses. With the system's reduced-motion setting on, the stars
stay still.

### Tabs / projects

| Feature | What it is |
|---|---|
| Project tabs and settings entry | Project tabs are canvas pages; switching tabs shows only that tab's sessions, containers, and links, while the General tab is the fixed fallback tab that cannot be renamed or closed. This row also covers create tab, rename tab, reorder tabs, tab-level session counts, and settings entry points. |
| Create project from blank or template | Create tab can start from a blank project or a saved project template. Templates carry sessions, containers, flows, skills, repositories, and agent pools so repeated graph setups are reusable. |
| Project settings global context | The project settings panel edits global context per tab, a brief injected into every session on that page. It also exposes save project template and copy project actions, with compatibility and migration behavior preserving existing project data while user-facing surfaces say AI Space. |
| Space explorer (galaxies) | The tree button at the start of the tab bar opens the **Spaces** explorer, a file-system view of every space. Spaces are grouped in **galaxies** (folders of spaces): a galaxy can hold spaces and other galaxies, nested as deep as you like. Search by name, create spaces or galaxies anywhere, rename with double-click or F2, and drag spaces or galaxies to move them (or use **Move to…** in the right-click menu). A galaxy can't be moved inside itself. Deleting a galaxy keeps everything in it: its spaces and galaxies move up one level. Top-level galaxies show as chips in the tab bar, holding the pinned spaces anywhere inside them. |
| Pin and unpin tabs and galaxies | The tab bar shows only **pinned** spaces. A new space starts pinned. The pin-off button on a tab (or in a galaxy chip's list) unpins it: the tab leaves the bar, but the space, its sessions and terminals stay, and it is still in the explorer. In the explorer, the pin next to each space shows its state (filled = pinned) and pins or unpins it in one click; **Pin to tab bar** / **Unpin from tab bar** are also in its right-click menu. A galaxy is pinned or unpinned as a whole: the pin on its row, **Pin galaxy to tab bar** / **Unpin galaxy from tab bar** in its menu, or **Unpin galaxy** in its chip menu changes every space inside it, nested galaxies included, and its chip leaves or returns. Opening an unpinned space (from the explorer, a search, a link or the Universe list) shows it as a dashed temporary tab with a pin button; it does not pin itself and goes away when you switch to another space. Unpinning the space you are in moves you to the nearest pinned tab. General is always pinned. |
| Export and import a space | Share a space with another computer as a `.aispace.json` file. **Export to file…** is in the explorer's right-click menu for a space and in the space settings panel. Pick which nodes go in, and for each one whether its data goes too: Markdown of documents and function code (on by default), database rows, queue items and a trigger's path, command or repo (off by default), and the space brief (off by default). The file has the sessions (name, role, model, permission, plugins, place on the map), containers, links, agent flows, group chats, queues, triggers, databases, functions and scheduled agents of the space. It never has chat history, Copilot session ids, tokens, session folders or repos, group chat posts or run history. Trigger settings from a file get the same checks as a new trigger. **Import space** (explorer header button, a galaxy's right-click menu, or the space settings panel) shows what the file holds and any warnings first, then makes a new space with new ids. Roles and skills that the other computer lacks are added; plugins are attached only when the same plugin source is there. Triggers and scheduled agents come in turned off, and a queue with items comes in paused, so nothing runs until you check it. |
| Agentic patterns | Ready-made agent setups you add in one click. **Patterns** in the toolbar (also **From an agentic pattern…** in Create project and **New space from a pattern…** on a galaxy) opens a gallery of 10 patterns from the Google Cloud, Anthropic, Microsoft, OpenAI and AWS guides: Single agent (ReAct), Sequential pipeline, Parallel fan-out & gather, Review panel, Writer & critic loop, Human approval gate (agent flows), and Coordinator & specialists, Hierarchical teams, Group debate and Work queue (agent teams, group chats and queues). Each shows a diagram, when to use or avoid it, cost, speed and predictability, the roles and source links. Patterns that run as an agent flow carry an **Agent Flow** badge, and their detail says which flow they add and how to run it. Write an optional goal, choose **Add to this space** (the default from the toolbar; placed to the right of what is there) or a new space (and galaxy), and optionally **Start now**. Every pattern adds a playbook document that is linked to each agent and explains everyone's job. |
| Delete space preserve-or-terminate dialog | Deleting a space is in the explorer's right-click menu (**Delete space…**). A space with sessions or running flows asks whether to move its sessions and flows to General or terminate the project work; an empty space asks for a quick confirmation. Historical run records remain immutable. |

### Sessions

| Feature | What it is |
|---|---|
| Default collapsed sessions rail | The sessions panel starts as a default collapsed sessions rail so the canvas remains primary. Even collapsed, it surfaces total, running, and waiting session status so work needing attention is visible. |
| Sessions panel filtering and grouping | The expanded Sessions Panel is a collapsible outline with search plus filters for name, status, context container, assigned agent, live conversation attachment, and running sub-agent counts. It can group by status, context, agent, or relations between connected nodes, and clicking an entry centers the canvas. The **Universe** button (off by default, remembered) lists the sessions of every space and galaxy instead of only the current space, last used first, 25 per page. Each entry shows its galaxy and space; clicking one in another space opens that space and centers the session. |
| Session card status, metadata, actions, and sub-agents | Session nodes are draggable boxes with session status, branch/repo metadata, worktree / repo awareness, conversation attachment, assigned agents, allowed sub-agents, sub-agent list inside session cards, policy violation warnings, and flow state. Their action icons cover native Terminal open/focus, answer review, session agent management, session rename, session delete, session context timeline, and fork session. The GitHub Copilot App action is temporarily hidden; its integration remains available in code. |
| New session permission dialog | New Session opens a focused dialog for the session name, interactive or independent working style, and one of five permission presets. Full computer access requires an explicit warning acknowledgement before creation. |
| Pick the CLI per session | New Session has a **CLI** choice: **GitHub Copilot CLI** or **Claude Code**. The **CLI** section of Session context changes it until the session's first conversation starts; after that it is locked (fork or create a new session to use another CLI). A Claude session opens `claude` in its terminal with `--session-id` (then `--resume` next time), the same permission level as Claude flags (`auto`, `acceptEdits`, `--allowedTools WebFetch WebSearch`, `--dangerously-skip-permissions`, `--add-dir`), its plugins as `--plugin-dir` and the primary agent as `--agent`. The card shows a **Claude Code** badge and the conversation timeline reads Claude's transcript (`~/.claude/projects/*/<id>.jsonl`, or `CLAUDE_CONFIG_DIR`). Panel chat, message wakes, Agent Flows, scheduled agents and the Captain run Claude in the background (`claude -p`); there, **Workspace access** runs under Claude's automatic review, because nobody can approve a prompt. Each CLI gets its own [workspace files](#workspace-files). See [What works with each CLI](#what-works-with-each-cli) and [Default CLI](#default-cli). |
| Per-session permission controls | Each CLI-managed session stores its next-launch permission mode separately from its working style. The presets cover confirm-sensitive-actions, experimental assisted approval, workspace tools, workspace tools plus internet, and full access (`--yolo`, or `--dangerously-skip-permissions` for Claude). Workspace-restricted presets also disable automatic system-temp access. A tracked native terminal shows its active launch settings and any pending change that applies after restart; flow-only status never masquerades as an active terminal. GitHub Copilot App sessions are labeled externally managed and cannot be edited here. Forks, project copies, and templates preserve configured permissions without copying runtime identities or active launch state. |
| Per-session plugins | The Plugins section of Session context attaches and detaches plugins per session, for both CLIs. Plugins come from a shared library of sources: a local plugin folder, or a git repo (optionally a branch) that is cloned into `~/.cli-manager/plugins` (override with `CLI_MANAGER_PLUGINS_DIR`). A marketplace repo (one with `.github/plugin/marketplace.json`) lists all of its plugins; Azure DevOps repos clone with your `az` sign-in. Attached plugins load on the next terminal launch through `--plugin-dir`. Claude Code reads a plugin's `.claude-plugin/plugin.json`; from a plugin without that file it loads only the standard folders such as `skills/`, named after the plugin folder, and ignores custom paths in a Copilot manifest. A running terminal shows a restart notice when the attached set changes. Session cards list attached plugins. Forks keep them; GitHub Copilot App sessions can't use them. |
| Injectors | Named instructions you inject into sessions. The **Injectors** section of Session context attaches several to a session: put them in order, switch each on or off, or detach them. **New** makes one and attaches it; **Manage injector library** edits or deletes them (an edit or delete changes every place it is used). Space settings has an **Injectors** list that every session on the space gets, before its own. A session can switch a space injector off by attaching it and turning it off. They are written as an "Injected instructions" section into the session's `AGENTS.md` (and `.github/copilot-instructions.md` for Copilot), which the CLI reads when the session starts or wakes; later ones win when two disagree. **Send now** also sends them as a message, for a session that is already running. Session cards list the injectors a session gets. Forks, Copy project, templates and space export/import keep them; an imported injector with a taken name and different text is added as "Name (2)". Limits: 20 per session or space, 8,000 characters each; the panel warns above about 6,000 characters in total. |
| Document folders | Folders for Markdown documents, so a session that writes many of them does not fill the map. Make one with **Folder** in the map toolbar, then drag documents onto it, or right-click a document and pick a folder or **New folder**. Right-click a session and choose **Put its documents in a folder** to gather all the documents it is linked to into a folder beside it; its new documents then land there too (switch this off on the folder card). Click a document in the folder to open it, use the arrow to take it out, or remove the folder to put all of them back on the map. Folders only change the 2D map: relationships, sharing and access stay exactly the same, and their lines are drawn to the folder. The 3D view still shows every document. Copy project, templates and space export/import keep folders. |
| Answer reviews | The speech-bubble icon on a session card opens a separate discussion of its latest recorded AI answer. Click line numbers to add comments, then **Ask AI to reply**: each comment gets its own AI response. Your messages and AI messages have different colors and avatars, and AI replies show the model that wrote them. Reply in the thread to keep discussing, or resolve/reopen individual points. The answer stays unchanged unless you separately choose **Ask for revision**; earlier revisions remain read-only. Drafts, replies, and revision history are saved in the app database, and **Markdown** exports the whole discussion. Choose the **AI model** per request (the list is that of the session's CLI); runs use tools disabled, without resuming or interrupting the original session. **AI log** shows each run's progress, Copilot session ID (Claude review runs are not saved, so they have none), thinking, and the answer as it streams, and the card shows a spinner while AI works. The AI sees the captured request and answer, your feedback, the project brief, the context this node's incoming relationships permit, and the names of nodes it shares with (boundaries apply). Old, closed sessions can be reviewed too; if the last turn was cancelled, the previous complete answer is used and labeled. **To new document** copies the shown revision (or, before any review, **Latest answer to document**) into a new document node connected from the session. The window can be resized from its edges or corner, moved by its header, and maximized; its size is remembered. **Wide** (on by default, remembered) lets the formatted Markdown fill the whole reading pane; turn it off for a narrow reading column. The document editor's **Preview** has the same **Wide** button and widens the window with it. |
| Markdown design documents | **Add MD** beside New Session creates a document box or imports a `.md` / `.markdown` file up to 64 KB. It has a document icon rather than a runtime status, plus edit, review, and delete actions. Import creates a managed copy and never changes the original file. Draw **session -> document** arrows to give its review permitted session context; draw **document -> session** arrows to share the design with a session. History shares the full Markdown, Summary/Custom shares a bounded preview, and boundary rules still apply. Document reviews support line discussions and a general **Ask AI to review document** action; the document card shows "AI is reviewing" while it runs. AI revisions stay separate until **Use revision as document**, which refuses to overwrite a newer human edit. **New session** (on the card, editor, or review) creates a session node beside the document with a History relationship, so it receives the full Markdown. Session AIs can create and update document nodes themselves through the agent API. Project copies and templates preserve documents and their relationships with fresh identities. |
| Documents that follow a repository file | In the document editor, **Follow a file in a repository** links a `.md` file by its full path (**Choose...** opens a file picker on macOS). *Working copy* mode updates the document within seconds whenever the file on disk changes, including after `git pull` or a branch switch. *Remote branch* mode fetches the upstream branch (or a named one such as `origin/main`) every five minutes and reads the file from it with `git show`, so it tracks the latest pushed spec without touching your checkout; Azure DevOps remotes fall back to an `az` token when Git has no stored credential. A followed document is read-only here (rename still works): edit the file itself, or **Stop following** to edit in AI Space. Reviews keep the text they captured and flag when the document has changed. |
| Editable local Markdown | The document editor can open a managed `document.md`; save it in your editor and choose **Reload from file**. Review's **Open in editor** links a structured `review.md` for comments, follow-ups, resolved/open states, and general feedback. Edit only marked blocks: reference text and existing discussion history are protected. **Reload from file** imports changes; saving a file never starts AI. New AI replies are written back if the local file is unchanged. Simultaneous app/file edits raise a conflict instead of overwriting either side; explicit replacement keeps a backup beside the file. The Markdown download remains an independent, export-only snapshot. |

### Containers

| Feature | What it is |
|---|---|
| Container controls and membership | Every visual container can hold sessions and shows its membership count in the header. The shared controls cover double-click rename, resize with persisted sizing, delete, open container memory, and custom-instruction editing where the kind supports it. |
| Context container | A context container is a trusted group: sessions in it can inherit context from other member sessions without drawing one history arrow per pair. Its shared memory is a writable scratchpad for coordination, while explicit boundary links still override the implicit sharing for that pair. |
| Boundary / isolated container | A boundary container is an isolation group. Sessions inside inherit no conversation history from outside the container and share none outward; the server rejects relationships that cross the boundary, while explicit relationships and shared memory remain available among sessions inside the same boundary. |
| Skills container | A skills container is the visual lane for the reusable skills attached to the project tab. It lists those skills, shows how many sessions are grouped in the lane, and keeps the same membership/resize/delete/memory controls as other containers. |
| Agent pool container | An agent-pool container is the visual lane for the project tab's allowed agent roster. It shows built-in, custom, and merged agents available to the tab, plus grouped sessions and the same membership/resize/delete/memory controls. |
| Custom container | A custom container is a white, user-defined lane with reusable instructions for its member sessions. Its definition is editable from the container, and member sessions receive the custom container context without bypassing boundary checks. |

### Relationships / edges

| Feature | What it is |
|---|---|
| Relationship types and routed edges | Relationship edges represent context links between sessions: history link, summary link, boundary link, worktree link, custom relationship, and flow edges when workflow mode is active. Relationship coexistence and routing let multiple link types connect the same sessions while keeping labels and arrows clickable. |
| Custom relationship and container definitions | Saved custom templates let users define custom relationship and custom container instructions once and reuse them later. Editing a custom arrow label or container instance updates that instance, while deleting a template does not rewrite existing graph items and never bypasses boundary checks. |

### Skills / repositories / instructions

| Feature | What it is |
|---|---|
| Repositories, skills, and agent pool libraries | Project settings also manages the repositories library, link repositories to a project, the skills library, attach skills to a project, and the agent pool editor. Repository links import instruction sources plus agents/skills from local, GitHub, or Azure DevOps repos, and instruction regeneration rewrites session workspaces when these settings change. |
| Instruction sources and inherited context | Instruction sources and inherited context include the Instruction sources panel, which shows how generated workspace instructions were assembled from global context, repository instructions, skills, inbound links, containers, summaries, and boundary notices. Linked context / incoming context is resolved server-side, and session tokens / agent-scoped API access keep these reads scoped to what the session is allowed to see. |

### Context / memory / activity / timelines

| Feature | What it is |
|---|---|
| Session context overview | The session context panel is the coordinated right-panel view for a selected session's identity, project, status, branch, worktree/repo metadata, agents, saved and active permission settings, container, linked conversation, and incoming context. Right-panel collapse/expand lets the frame open from nodes and collapse or close without changing graph state. |
| Session token usage | The **Usage** section of the session panel shows how many tokens the session has used: the total, split into new input, cache read, cache write and output, plus model calls, premium requests, AI credits and a per-model list (Claude has no premium requests or AI credits). It reads Copilot's own `usage_record` and `usage_checkpoint` events from `~/.copilot/session-state/<id>/events.jsonl`, or the usage Claude saves with each reply in its transcript (sub-agents included), reads only what was appended since the last look, and refreshes every 30 seconds. Most tokens are cache reads, because each call re-reads the conversation at a lower price. |
| Container shared memory panel | The memory panel is the editable shared scratchpad scoped to a session's own container. Context containers use it alongside implicit context sharing; boundary containers can use it only inside the isolated group and it does not grant outside history access. |
| Nested sub-agent graph | The sub-agent graph shows discovered nested sub-agents, parent/child ancestry, outcomes, lineage warnings, and sub-agent policy violations in the right panel. It complements the sub-agent list inside session cards and only shows relationships present in the CLI's own data rather than inventing missing ancestry. |
| Conversation timeline blocks and live messages | The context timeline has three tabs. **Blocks** groups saved turns into logical blocks (instead of a raw transcript) that you can expand or fork from. **Live** shows messages recorded live, newest at the top, while the saved store catches up; once saved they move to Blocks. **Activity** is the event activity view. |
| Expanded context block and fork from here | Expanded conversation blocks reveal goals, decisions, outcomes, underlying messages, direction of latest context, and fork from timeline block. Forking from a block creates an independent session whose inherited history stops at that point while preserving other relationships where allowed. |
| Activity timeline newest-first events | The activity view is a newest-first live event log for status, link changes, turn progress, process/sub-agent lifecycle, and tool events. Session activity panel from the right panel uses the same data and keeps bounded, sanitized snapshots so refreshes do not erase what you are inspecting. |
| Activity execution details | Execution details expand activity events into commands, arguments, purpose, output/error excerpts, exit information, identifiers, correlations, timestamps, and durations. Redaction, truncation, and unavailable-data notices are explicit rather than silently inventing missing information. |
| Space log | The scroll button above the Captain in the map's corner (2D and 3D) opens the **Space log**: one history of the whole space, newest first, grouped by day. It shows who changed what (sessions, links, containers, nodes, the space itself, by you or by agents), sessions that failed to open, runs of scheduled agents, flows, reviews and the Captain, messages between sessions, group chat decisions, and trigger, queue, function and database activity. **Important** hides routine status changes, **All** shows everything and **Errors** only failures; you can also pick a type and search. Click an entry for its details, **Only &lt;node&gt;** to see just that node, or **Open** for a session. Right-click a node and choose **Log** to open it already filtered. **Markdown** and **JSONL** download the log with the current filters. It never stores conversation text or message bodies, keeps 90 days (at most 5,000 of your own changes per space), and agents and the Captain can read it too (`GET /api/agent/log`, the Captain's `space_log` tool); sessions in boundary containers stay out of their view. |
| Boundary timeline isolation | Boundary timeline isolation means boundary-contained sessions can be inspected but cannot fork from earlier session history. Boundary containers block inherited history from outside the boundary, reject links that cross isolation, return 403 for denied transcript reads, and still allow explicit links among sessions inside the same boundary. |

### Agent management / agent pool

| Feature | What it is |
|---|---|
| Session manager agents and conversation binding | The Session Manager handles conversation binding: a Copilot session's terminal starts Copilot under a conversation id that AI Space links first (`--session-id`, then `--resume` once Copilot saved it), so another conversation in the same folder, such as a flow run's, can't take its place; a session that still has no link is bound by workspace cwd. For a Copilot session you can also choose a validated Copilot conversation by hand; a Claude session always uses the conversation AI Space started for it. It also changes primary/sub roles, assigns project agents, and launches with the selected agent slug. |
| Create, edit, merge, and delete agents | The agent editor supports create custom agent, edit agent, merge agents, and delete custom/merged agent while protecting built-in roles from deletion. Merged agents flatten source personas into one assignable role, and session-specific assigned agents update generated instructions. |

### Notifications / realtime / sync

| Feature | What it is |
|---|---|
| Realtime notification toasts | Realtime notification toasts surface bounded status changes, deletions, and attention-needed events without covering the canvas permanently. They are dismissible and link back to the affected session. To silence one noisy session, use **Mute** on its status toast or the bell button on its card; the card then shows a yellow crossed-out bell, and the same button unmutes it. Muting only stops that session's status-change notifications (running, waiting, idle); errors, scheduled runs and to-dos still notify, and the choice is saved with the session. |
| Notification center | The notification center stores recent updates with unread badges, clear controls, and direct navigation. It is backed by realtime updates over WebSocket/SSE snapshots guarded by the local security capability, and it supports Copilot App sync by reflecting app-side project/chat changes into AI Space state. Use **Show** at the top of the notification center to pick a level. The levels go Info → Success → Warning → Error, and a level shows itself and everything above it: *Everything*, *Success and up*, *Warnings and errors*, or *Errors only*. Notifications below the level are not shown or kept. The choice is saved in this browser. Mac notifications for to-dos are not affected. |

### Agent flow

| Feature | What it is |
|---|---|
| Agent Flow mode on the canvas | Agent Flow mode turns existing canvas sessions into an executable workflow and overlays run badges plus flow trigger edges on the canvas. It is scoped to the active project tab and coexists with normal context relationships. |
| Agent Flow editor nodes and trigger edges | The flow editor creates session-backed nodes with intake/orchestrator/worker/reviewer/QA/custom roles, node instructions, retry limits, and optional approval gates. Flow trigger edges route success, rejection, and failure, including fan-in, parallel branches, and review loops. |
| Flow run inspection, output, logs, and artifacts | Flow run inspection shows recent runs, per-node status, bounded output previews, live stdout/stderr/system logs, and artifact-backed output. Flow artifacts/history persistence keeps immutable snapshots and output records even if the graph topology later changes. |
| Human approval gates | Approval gates pause a run before sensitive nodes and expose Approve/Reject controls. Rejection can route feedback to another node, while approval schedules downstream work under the flow's saved node instructions. |
| Pause and resume flow controls | Pause / resume flow controls stop new nodes from being scheduled without killing work already running. A paused run preserves logs, node progress, and run flow state until the user resumes it. |

### Feature implementation notes

- **Native terminal and live status:** Terminal buttons open or focus macOS Terminal.app for the session workspace. AI Space classifies status from the terminal tab's process list every 3 seconds; Terminal's own busy flag is ignored because the CLI stays foregrounded even when it is waiting. For Claude, its transcript tells whether a turn is running.
- **Terminals after a macOS log out or WindowServer restart:** a server that keeps running across that is cut off from the new login session and can no longer reach Terminal. AI Space therefore installs a small per-user LaunchAgent, `com.aispace.gui-helper` (`~/Library/LaunchAgents`, files in `~/Library/Application Support/AI Space`). macOS starts it in every login session, and the server runs AppleScript through it, over a socket only your account can use, whenever a direct run fails that way. Set `CLI_MANAGER_GUI_HELPER=0` to skip installing it.
- **Context timeline limits and privacy:** Blocks, Live messages and Activity events are read from Copilot's saved store and live logs, including already-open log/WAL files, or from Claude's transcript. The live preview is bounded to the latest 2 MiB/100 messages, activity snapshots to the latest 400 events, fields to 8,000 characters, message excerpts to 2,000, and serialized execution details to 256 KiB; raw event JSON, binary payloads, and reasoning are not exposed.
- **Sub-agent provenance:** Sub-agents come from Copilot's event logs, where task starts are matched to completions and liveness is checked from the event-log lock process. For Claude they come from the conversation's transcript and its sub-agent files; one that stops without a result counts as failed after 10 minutes without writes, or as soon as its turn ends if it ran in the foreground. Missing or unproven ancestry is shown as a warning or dashed relationship instead of inferred as fact.
- **Generated instructions:** Workspaces are regenerated whenever agents, links, session names, project global context, skills, repositories, containers, or allowed sub-agent policy changes, so the CLI reads current AI Space instructions without terminal scraping.
- **Security-related capabilities without dedicated screenshots:** Local security capability, session tokens / agent-scoped API, Copilot canvas plugin access, worktree / repo awareness, Copilot session binding, binding override, and project/flow/template compatibility and migration are represented in the rows whose UI exposes or depends on them; the detailed contracts remain in the Compatibility, GitHub Copilot App canvas, How context sharing works, and Security model sections.

### Real-time consistency

The server is the authority for shared application state. Each server lifetime
has a stream ID and each emitted mutation has a monotonic revision. A browser
receives a complete `state:snapshot` when it connects; duplicate or
out-of-order events are ignored, and a revision gap requests a fresh snapshot
instead of replaying a potentially incomplete event history. The HTTP
`/api/realtime-snapshot` endpoint is a bounded fallback if the socket cannot
deliver that snapshot. Reconnect snapshots replace collections atomically,
clean up selections for records removed while offline, and reset status
baselines so old transitions do not become notifications.

Payload events update sessions, containers, links, flows, runs, and sub-agents
directly. Collection-only invalidations are coalesced, cancel stale requests,
and apply only the newest response. Detail views such as memory, linked context,
instruction sources, activity, conversation blocks, Copilot-session choices,
and flow logs refresh when their resource changes or after reconnect. The
server-sent event stream at `/api/events` carries the same snapshot and ordered
events for the optional Copilot canvas; its browser no longer polls while that
bridge is connected.

Polling remains only for sources that do not expose a dependable push API:

- Terminal.app process state is checked every 3 seconds, with one in-flight
  probe per session and stale-window results discarded.
- Branch metadata is checked every 5 seconds only for Copilot-linked sessions
  or projects with linked local repositories.
- Copilot database and event-log changes are filesystem-watched and debounced.
  A 30-second signature reconciliation is retained as recovery for dropped or
  unavailable OS watcher events. The Copilot canvas uses the same 30-second
  fallback only while its upstream event stream is disconnected.

Edits made directly inside a linked repository are not continuously rescanned
for newly added agent, skill, or instruction files; re-add the repository to
rescan it. Browser-only preferences are local to that browser and are not
broadcast as shared application state.

## Agent Flow mode

Open **Agent Flow** on the map (next to Machines) to turn existing canvas sessions into an
executable workflow. A flow is scoped to one project tab and has:

- **Session-backed nodes** with an intake, orchestrator, worker, reviewer, QA,
  or custom role; node-specific instructions; retry limits; and optional human
  approval before execution.
- **Trigger edges** for success, rejection, and failure. Several success edges
  into one node form a fan-in gate, while several outgoing edges run in
  parallel. A rejection edge can route review feedback back to a worker, whose
  new result triggers review again.
- **Persistent runs and artifacts** under `~/.cli-manager/flows/<run-id>/`.
  Every attempt receives a JSON task envelope and workspace-local copies of
  upstream output artifacts under `.clicp-flow/`, so the target agent can read
  them without escaping its session workspace. The result is written to
  `output.md` and becomes input to the next stage. Run metadata and logs use
  immutable flow/node/session snapshots, so they survive later topology or
  session deletion. Deleting a whole flow or destructively closing its project
  explicitly removes the managed artifact files while retaining that history;
  moving a project to General preserves both the flows and their artifacts.
- **Live state** on the panel and session cards: pending, awaiting approval,
  running, completed, rejected, or failed. Runs survive UI reloads; a server
  restart marks interrupted node executions failed so configured retries or
  failure routes can handle them explicitly.
- **Run inspection** with a recent-run selector, per-session step status,
  bounded output previews, and timestamped live stdout/stderr activity. The
  viewer follows new log entries until you scroll away, redacts common secret
  formats, and never exposes task envelopes or arbitrary artifact paths.

A typical delivery graph is:

```text
Intake -> Orchestrator -> Coder 1 --\
                       -> Coder 2 ----> Reviewer -> QA
                       -> Coder 3 --/       |
                             ^-------------/
                                reject
```

The user explicitly starts a run. AI Space then invokes the session's CLI non-interactively
inside each node's existing workspace, using its assigned primary agent and
generated project instructions. Every node uses that session's configured
permission policy: workspace-scoped modes keep system-temp and outside-workspace
access restricted, URL and independent-working settings are preserved, assisted
approval keeps its safety judge (Claude: its automatic review), and interactive approval is rejected with an
actionable error because it cannot run faithfully under unattended `-p`.
Externally managed Copilot App sessions are also rejected because AI Space
cannot enforce their settings. Pausing stops new nodes from being scheduled but
does not terminate a node that is already running.

## Install the `aispace` command

Build a package once, install it, and start AI Space from any terminal:

```bash
npm install && (cd server && npm install) && (cd client && npm install)
npm run package                                   # creates release/aispace-cli-<version>.tgz
npm install -g release/aispace-cli-<version>.tgz
aispace                                           # starts AI Space and opens your browser
```

- `aispace --port 3005` uses another port; `aispace --no-open` skips the browser;
  `aispace --help` lists all options. Press Ctrl+C to stop it.
- Running `aispace` again while it runs just opens the browser.
- The installed command keeps all its data in `~/.aispace` (set `CLI_MANAGER_DATA_DIR`
  to use another folder). It never touches `~/.cli-manager`, which a source checkout uses.
- Needs Node.js 20 or newer, and the `copilot` or `claude` CLI on your `PATH` to run sessions.
- `npm run test:package` installs the package into a temporary folder and checks it end to end.

## Quick Start (from source)

```bash
npm install
cd server && npm install
cd ../client && npm install
cd .. && npm run dev
```

- **Frontend**: http://localhost:5173
- **Backend API**: http://localhost:3001

Requires the `copilot` or `claude` CLI on your `PATH`, installed and signed in
(for Claude Code: `npm i -g @anthropic-ai/claude-code`, then run `claude` once).
Native terminal launch supports Terminal.app on macOS and Windows Terminal on
Windows.

## What works with each CLI

Everything not listed here works the same with both.

| | GitHub Copilot CLI | Claude Code |
|---|---|---|
| Terminal, panel chat, context links, forks | Yes | Yes |
| Background runs (messages, group chats, teams, flows, scheduled agents, Captain) | Yes | Yes |
| Permission presets | Yes | Yes; in the background **Workspace access** runs under Claude's automatic review |
| Plugins | Yes | Yes; a plugin without `.claude-plugin/plugin.json` loads only its standard folders |
| Function nodes as MCP tools | Yes | Yes |
| Answer and document reviews | Yes | Yes; an answer review uses the session's CLI, a document review the default CLI |
| Conversation timeline and activity | Yes | Yes |
| Token usage | Yes, with premium requests and AI credits | Yes, tokens and model calls only |
| Typing into an open macOS terminal (panel chat, message reminder) | Yes | No; type in the terminal, or close it to chat from the panel |
| Remote machines and codespaces | Yes | No; Claude sessions run on this computer |
| GitHub Copilot app and canvas | Yes | No |

### Default CLI

New sessions use GitHub Copilot CLI. If `copilot` is not on the server's `PATH`
and `claude` is, they use Claude Code. The new session dialog lets you pick the
other one each time.

Workers and teammates run the CLI of the session that creates them, and
scheduled agents run the default CLI (a follow-up keeps the CLI of its first
run). Anything placed on another machine or in a codespace runs Copilot CLI.

`defaults.json` in the data folder (`~/.aispace` for the installed command) is
optional and sets the defaults for new sessions:

```json
{
  "cli": "claude",
  "claudeModel": "claude-opus-5-6",
  "projectDirs": ["/path/to/project"]
}
```

- `cli`: `copilot` or `claude`. It wins over what is installed.
- `claudeModel`: the model for Claude sessions that did not pick a Claude model
  themselves. Leave it out to use Claude Code's own default.
- `projectDirs`: folders, as absolute paths, that every new Claude session may
  work in besides its own workspace.

## Compatibility

AI Space keeps its established storage and integration names so current sessions,
workspaces, scripts, and plugin installations continue to work:

- **Local data stays put:** `~/.cli-manager/workspaces/`,
  `~/.cli-manager/flows/`, workspace-local `.clicp-flow/` artifacts, and
  `server/cli-manager.db` (including SQLite sidecar files) are unchanged. Do not
  rename or move them for this rebrand. The existing browser storage key
  `ai-graph.activeTabId` is retained so your selected project survives the rename.
- **Configuration stays compatible:** keep `CLI_MANAGER_DB_PATH`,
  `CLI_MANAGER_FLOW_DIR`, and `CLI_MANAGER_SESSION_STATE_DIR`.
  Existing `PORT` and Copilot settings
  are unchanged too. `CLI_MANAGER_HOST`, `CLI_MANAGER_CAPABILITY_TOKEN`, and
  `CLI_MANAGER_ALLOWED_ORIGINS` are the explicit controls for non-loopback
  deployments.
- **Protocols stay compatible:** agent requests still use
  `X-CLI-Manager-Token`. API routes, DB tables, and cookie names are unchanged. The bundled UI and plugin bootstrap `X-CLI-Manager-Capability`
  automatically for the local control-plane API.
- **Installation:** the Copilot plugin is `ai-space@ai-space-marketplace`
  (see below). Keep using the same `npm run dev`, `npm start`, `copilot` and
  `claude` commands.
- **Product identity is renamed:** user-facing surfaces say **AI Space**, and
  private package slugs are `ai-space`, `ai-space-client`, and
  `ai-space-server`.

Generated session instructions continue to use AI Space when their workspace
is refreshed. Existing conversations, user-authored names and instructions, and
historical logs are not rewritten.

## GitHub Copilot canvas

AI Space ships an optional GitHub Copilot plugin with an **AI Space** canvas.
It shows the AI Space map in the Copilot side pane, focused on the session for
the current Copilot conversation, and lets the agent read the map, read or send
chat messages, fork a session, and open a terminal. AI Space must be running.

```bash
copilot plugin marketplace add tawfiknasser/cli-manager
copilot plugin install ai-space@ai-space-marketplace
npm run test:plugin   # plugin checks, from this repo
```

See [`copilot-plugin/README.md`](../copilot-plugin/README.md) for the actions and
settings.

## How context sharing works

Context is **not** scraped from the terminal. AI Space reads the CLI's own
history, read-only: Copilot's session store at `~/.copilot/session-store.db`, or
Claude's transcripts in `~/.claude/projects/`.

1. Link a canvas session to a real conversation. Opening a terminal does this
   automatically. For Copilot, AI Space can also match the recorded cwd against
   the session's own workspace directory, and the Session Manager panel can
   override it. Unknown ids are rejected, so a typo can never masquerade as an
   empty session.
2. Draw an arrow from A to B and pick a link type.
3. Opening B's terminal generates `~/.cli-manager/workspaces/<id>/` with the
   [workspace files](#workspace-files) for its CLI. The CLI reads these
   automatically, which is how the agent role, the tab's global context, and the
   context-sharing instructions reach the session.
4. B's agent fetches its context with its own token:

```bash
curl -s -H "X-CLI-Manager-Token: <token>" http://localhost:3001/api/agent/context
```

Workspace files are regenerated whenever agents, links, or the session name change —
including before the terminal has ever been opened.

### Workspace files

Each CLI gets the files it reads on its own, and only those:

| | GitHub Copilot CLI | Claude Code |
|---|---|---|
| Instructions | `AGENTS.md` and `.github/copilot-instructions.md` | `AGENTS.md`, imported by `CLAUDE.md` |
| Agents | `.github/agents/<slug>.agent.md` | `.claude/agents/<slug>.md` |
| Skills | `.github/skills/<slug>/SKILL.md` | `.claude/skills/<slug>/SKILL.md` |
| Message listener and function plugin | `.github/ai-space/` | `.github/ai-space/` |

Changing a session's CLI removes the other layout. Files AI Space did not write
stay, and so does your own text in a Claude session's `CLAUDE.md`.

### AI Space cognition

Every generated session workspace gets the built-in AI Space skills, regardless
of its tab's selected skills. They are split by topic so each stays short:

| Skill | Who gets it | What it teaches |
|-------|-------------|-----------------|
| [`ai-space-cognition`](../.github/skills/ai-space-cognition/SKILL.md) | every session | Who you are, the graph, **when to use it** (a trigger list: split work, fork for a side path, write a document, hand off…), graph actions, workers |
| [`ai-space-messages`](../.github/skills/ai-space-messages/SKILL.md) | every session | Direct messages between connected sessions and the listener |
| [`ai-space-group-chat`](../.github/skills/ai-space-group-chat/SKILL.md) | every session | "Should I answer?" rules and the group chat API |
| [`ai-space-extras`](../.github/skills/ai-space-extras/SKILL.md) | every session | The user's to-do list, the releases table, other machines |
| [`ai-space-team`](../.github/skills/ai-space-team/SKILL.md) | **team members only** | How teams work, the rules, and a "You on team X" part filled in with the member's team, role, lead, teammates and own instructions |

Project skills with these names are ignored. The team skill appears when a
session joins an open team and goes away when the team ends or the member is
stopped. Existing workspaces get the skills when the server starts or their
instructions are refreshed.

Workers and forks inherit their creator's permission level, and "Confirm
sensitive actions" can't run unattended. So `GET /api/agent/cognition` reports
`workers` (`can_run`, `permission_mode`, `reason`, `fix`), and the skills tell
agents to check it before building a team. The API also fails fast: creating a
worker or fork, adding a created node to a group chat, or connecting to it is
refused with `409` when it can't run unattended, instead of leaving idle nodes
behind. A user who prefers to enable workers one by one can let the agent create
them with `"allowBlocked": true` and then raise each worker's own level.

**Turn skills on or off per session.** The session panel has a **Skills**
section listing every skill the session gets (AI Space, project, container and
plugin skills). Each AI Space, project and container skill has a switch; a
skill you turn off is removed from that session's workspace and instructions.
Plugin skills come and go with their plugin. Changes apply the next time the
session starts. Forks keep the parent's switches.

The skill explains the session's identity, project tab, available context,
containers, directional relationships, forks, documents, and handoffs. Its
token-scoped graph API lets a session create session nodes, fork itself, run its
workers, create and organize its own containers, and connect or reposition nodes.
Documents created through the agent document API are also manageable graph nodes.
Ordinary relationships created by that session can be removed; existing user
relationships, boundary links, and pinned fork-origin links cannot.

Graph ownership is scoped to the creating session and current tab. Ownership
alone does not grant transcript access, access across boundaries, or control over
other people's nodes. New sessions and forks inherit the parent's configured
tool permissions. Supplying a task `prompt` to `create_session` or `fork_self`
starts the worker immediately; `start_session` can launch a created worker later.
New forks, workers, agent documents and added teammates go on the nearest free
spot beside their creator, so they never cover another card. A fork stays inside
its creator's container (the container grows when it is full); other new nodes
stay inside the creator's boundary, or outside every container.
There is no separate spending approval. The existing headless flow
engine provides execution, live state, bounded output/logs, and restart recovery.
Run IDs and results are token-scoped to the creating session and remain subject
to current project and isolation boundaries. `start_session` supports an optional
`requestId` to make repeated start requests idempotent.

Boundary membership, project-wide settings, agent-pool configuration, skill
attachment, and arbitrary flow editing remain outside these graph actions.
Workers cannot override tool permissions or interrupt an existing runtime.
A visible node or a context arrow alone is not a running worker.

### Chat in the session panel

Click a session to open its panel. It opens on **Chat**, which shows the
session's own conversation (from the CLI's own log, newest 80 messages)
and lets you talk to it without opening a terminal. You can send it
prompts:

- **Idle and closed:** your prompt runs as one background turn in the
  session's own conversation, with its model, plugins, agent and permission
  mode. The card shows it as running, and **Stop** ends the turn. Messages
  from other sessions wait until the turn finishes.
- **Open in a macOS Terminal window (Copilot):** the prompt is typed into Copilot's input
  there and sent, and the reply appears in the panel. Line breaks become
  spaces. If Copilot is busy or has a draft or question open, AI Space does not
  type and tells you why.
- **Can't send:** Claude sessions open in a terminal, Copilot app-managed
  sessions, sessions open in another window or on another machine, and sessions that use "Confirm
  sensitive actions" (nobody can approve actions in the background). The panel
  says why; Send stays off.

Prompts AI Space itself sent (message deliveries and reminders) show as small
notices you can expand.

The rest of the panel is split into three more tabs:

- **Overview:** a one-line status, assignment (status, branch, agents),
  linked conversation, usage and sub-agent activity.
- **Context:** the project brief and instruction files, the container, and
  context inherited from other nodes.
- **Setup:** permissions, CLI, machine, plugins, injectors and skills.

Every session opens on **Chat**; the tab you pick stays while that session's
panel is open. Document nodes have no Chat tab, so they open on **Overview**.
The panel can be widened by dragging its left edge.

### Session messaging

Pick **Messaging** in the canvas "Connect as" bar and drag from one session to
another to let them send each other messages. A messaging connection (violet,
dashed) shares no transcript or context; it only carries the messages sessions
write. Every connection is two-way: one arrow lets both sessions message each
other (the line shows ⇄). Connections can be paused or removed.

Each session has an inbox. Delivery follows the receiver's state:

- **Idle and closed:** AI Space wakes it in the background, resuming its own
  conversation with every waiting message. It works, replies if needed,
  and returns to idle. The card shows it as running meanwhile.
- **Busy:** messages wait until it finishes.
- **Open in a terminal, Copilot app-managed, or "Confirm sensitive actions":**
  it is never interrupted in the background; messages wait until it reads its
  inbox.
- **Open in a terminal with a listener:** when AI Space opens the terminal of a
  session that can receive messages, it asks the CLI to start a small
  background listener (`.github/ai-space/listen.sh`, or `listen.ps1` on
  Windows, in the session folder). The listener waits on
  `/api/agent/messages/wait`. When a message arrives it exits, the CLI wakes
  up in the same terminal, reads its inbox, answers, and starts the listener
  again. It costs nothing while waiting. Claude Code stops a background command
  after a time limit, so there the session starts its listener again. Background runs never start it (they
  would never end): AI Space sets `AI_SPACE_BACKGROUND=1` for them and the
  server refuses too. An ear on the envelope badge shows a listening session,
  and its listener does not count as "running". A session
  that confirms sensitive actions has nobody to approve them in the
  background, so the Messages panel offers **Allow background replies**, which
  switches it to Automatic safety review. AI Space never changes this for you.
- **Terminal reminder (macOS):** a listener does not always wake Copilot. For
  example, after autopilot stops, Copilot holds the finished listener's result
  until you type something, and a cancelled turn (Ctrl+C) ends the listener.
  If messages stay unread for 20 seconds while no listener is connected,
  AI Space reads the Terminal tab. If Copilot is at an empty prompt, it types
  a one-line reminder ("[AI Space] You have a new message …"). It never types
  over a draft, a running turn, or a menu or dialog. Each set of messages gets
  one reminder, with at most one reminder per session per minute. This works
  only for local Copilot sessions in macOS Terminal; other setups wait until
  you tell the session to read its inbox.
- **Automatic safety review in a terminal (Copilot):** Copilot CLI 1.0.122+ refuses
  `--assisted-approval` in an interactive terminal, so AI Space opens such a
  session with `/permissions assisted` instead. Copilot saves that mode in the
  conversation; when the conversation is already in it, the terminal opens
  with its usual first prompt (such as the listener start). On the launch
  that switches, the first prompt waits for the next launch.

The envelope badge on a card and the count on a connection show waiting
messages. The **Messages** panel lists every message with its status
(waiting, held, delivering, read, answered, failed) and lets you send a message
as yourself, edit or delete waiting messages, retry failed ones, release held
ones, stop a delivery, and pause all messaging. Safety limits: conversations
that bounce more than 12 times are held for you, each sender may send 30
messages per 10 minutes, and deliveries in flight during a restart are marked
failed instead of left hanging. Agents use `/api/agent/messages` (see the
cognition skill) and may connect themselves only to workers they created.

### Group chats (message hubs)

Click **Group chat** on the canvas to add a purple group chat node, then drag a
connection from any session to it to make that session a member. Members hear
every post (or only the ones addressed to them) and are woken the same way as
with messaging. Like messaging, nothing from their conversations is shared.

The group chat panel shows the chat, the members, a **task board** and
**pinned decisions**. You can write to everyone or one member, pick a **lead**,
mute or remove members, pause, resume, close or delete the chat. Drag the
panel's left edge to make it wider or narrower (this also works for agent
teams); the width is remembered, and double-clicking the edge resets it.

Long chats come in pages: the panel shows the newest 40 posts, and
**Show older messages** loads 40 more each time until it reaches the start.

How it avoids endless talk, clashes and repeated work:

- **"Should I answer?"** Every session gets the built-in
  [`ai-space-group-chat`](../.github/skills/ai-space-group-chat/SKILL.md) skill.
  Before each post, a member checks: is this sent to me or about my work, do I
  know something new, or must I stop a clash? If not, it stays silent. Each
  woken post says whether it was sent to the member only, to some members, or
  to everyone, so the member can tell.
- **Stop when nobody has anything new.** A member that is woken and posts
  nothing is recorded as "had nothing new". When every member has passed, the
  chat is quiet and nobody is woken again until someone posts.
- **Limits.** Each reply to a reply is a new round. After 8 rounds, 50 agent
  posts or 60 minutes (change them in Settings) the chat pauses and waiting
  posts are held. Writing to the chat yourself, or Resume, starts a new budget.
  Repeated posts are rejected and each member may post 20 times per 10 minutes.
  An agent assigning or finishing a task wakes others, so it counts the same way.
- **Boundaries still apply.** A session can't join a chat with a session it has
  a boundary with. A boundary drawn later cuts it off from that chat.
- **Claim before working.** Tasks can depend on other tasks and list the files
  or folders they touch. A member must claim a task first; AI Space refuses a
  claim that someone else holds, that is still blocked, or that touches the
  same files as another member's claimed task. Claims expire after an hour of
  inactivity. Finishing a task tells the lead and whoever was waiting on it.
- **One decider.** Only the lead (or you) pins decisions and ends the chat.
  Without a lead, the chat ends when every member says it is done. Closing
  drops waiting posts and saves a summary document beside the chat.

Agents use `/api/agent/hubs` (see the cognition skill). They can start a chat
with themselves and workers they created; you connect anyone else.

### Agent teams

Click **Agent team** on the canvas to give a goal to a small team of sessions.
It works like Claude Code agent teams: AI Space adds a **lead**, up to 8
**teammates** with roles (Researcher, Implementer, Reviewer, Tester or your own)
and a team chat with a shared task board to the tab you are on, beside what is
already there (or to a new tab, if you tick that box). Only the lead is woken
with the goal; it splits the work into tasks and assigns them.

**Team tabs.** Each team gets its own color. Every member's session card has
a small tab on its top edge in that color, with the team name (and a crown for
the lead). A session in two teams has two tabs; with more than
three, a "+N" tab lists the rest. The team box is framed in the same color and
its lines use it too. Hover a tab to see the team and role; click it to open the
team. Tabs of ended teams, or of stopped members, are faded.

**Member roles and instructions.** Each member has a short **role** (one line
the whole team sees) and optional **instructions** (up to 4,000 characters)
that only that member reads, every time it is woken. Set them:

- In the team form: open **Instructions · template** under a teammate (or
  **Lead instructions**).
- In the team panel: **Add teammate** starts a new teammate session with a
  name, role, instructions and model. The pencil next to a member edits its
  role and instructions; the change applies from its next turn.

**Templates.** The template list offers the quick roles and every agent in
your **Agents** library: picking one fills the name, role (its description) and
instructions (its persona, focus and working style). **Save as template** keeps
a member's name, role and instructions as a new library agent, so you can reuse
it in any team.

Because the team shares your tab, you can connect your other sessions to it:
drag a session to the team chat and it joins as a **Teammate** (up to 8
working teammates). The lead sees it on the board and can give it tasks.

- **Plan approval (optional).** Teammates send a plan and change nothing until
  the lead (or you) approves it. Approve or reject plans in the Tasks tab.
- **Quality check (optional).** A command like `npm test` runs in the project
  folder when a teammate finishes a task. If it fails, the task stays open.
  It runs on this computer or in the team's codespace, so it is off for a team
  on another paired machine.
- **Idle notice.** When every teammate is idle, the lead is told once.
- **Shut down.** The lead (or you, with the power button) asks a teammate to
  stop; it agrees or says why not. **Stop** stops it at once and puts its
  tasks back on the board. **Clean up team** stops everyone and saves a summary.
- **Model.** Pick a model and reasoning effort for the team, or a different
  model for one member. Leave them empty to use the CLI's default (your
  settings, or your organization's). Change any member's model or effort later
  in the team panel; `auto` lets Copilot pick. Copilot remembers a session's
  last model, so clearing the model there doesn't switch it back — pick `auto`
  or another model instead. Teammates the lead adds get the lead's model. If a model
  doesn't offer the chosen effort, AI Space drops the effort for that session
  and tries again, so the model's own default is used.
- The group chat limits still apply, with larger defaults for teams
  (30 rounds, 200 agent posts, 4 hours).
- **Runs on.** Pick a connected machine or a GitHub codespace and every member
  runs there (see [GitHub Codespaces](#github-codespaces)).

Team sessions work without asking you so they can be woken in the background.
Pick their permissions in the form (default: workspace tools and internet).
Agents can't create teams, so teams never nest.

### Queues

Click **Queue** on the canvas to add a teal queue node: a list of work items
that sessions take one at a time.

- **Session → queue** makes the session a *producer*: it can add items.
- **Queue → session** makes the session a *worker*: AI Space wakes it when
  items wait, and it takes, finishes or fails them one by one.
- In the queue panel you add items (one per line), see who holds what, retry
  or delete items, clear finished ones, pause the queue, turn worker wake-ups
  on or off, and set the lease (how long a worker may hold an item before it
  goes back in line) and the number of tries before an item fails.
- A worker holds one item at a time, and the queue wakes a worker at most once
  per waiting item. Agents can create queues too (see the `ai-space-extras`
  skill).

### Triggers

Click **Trigger** on the canvas and pick a kind to add an orange trigger node.
Connect it to sessions (they get a message) or to a queue (it adds an item).

| Kind | Fires when |
|------|-----------|
| Webhook | Something POSTs to `/api/hooks/<id>` with the header `X-AI-Space-Hook-Secret` (or `?secret=`). The body goes to the targets. |
| File change | Files in a folder are added, changed or removed (optional file types). |
| New GitHub PR | A new pull request opens in `owner/repo` (uses `gh`). |
| Command output | The output of a shell command changes. |

- Polled kinds take a quiet first look and fire only on later changes.
- **Fire now** and **Check** test it; the panel shows the history and the last error.
- **Max per hour** caps how often it fires; extra fires are recorded as skipped.
- Only you create and change triggers (a command trigger runs on this computer
  with your rights). Agents can only read the triggers aimed at them.

### Databases

Click **Database** on the canvas to add a pink database cylinder: one real
SQLite file that sessions share. Unlike the container scratchpad, it has
tables, indexes and real SQL queries.

- **Session → database** lets the session read and write.
- **Database → session** lets the session only read.
- In the panel you see the tables, columns and indexes, run SQL
  (Ctrl/Cmd+Enter), preview rows, see recent queries, link sessions and
  download the `.sqlite` file.
- Agents use `/api/agent/databases` (see the `ai-space-extras` skill). They can
  send one statement with `params`, a batch (`many`) or a script of several
  statements.
- Limits: agent queries stop after 10 seconds (yours after 30), a database can
  grow to 1 GB, and ATTACH, `load_extension` and unsafe PRAGMAs are blocked.
  Deleting the node (or closing its page) deletes the file.

#### Remote databases

Use a PostgreSQL, MySQL (or MariaDB) or SQL Server database that already exists. Define it
once, then put it on any map.

- **Define it** in **Machines → Remote databases → Add**: name, engine, host,
  port, database, and sign-in (password, an environment variable, or Microsoft
  Entra for PostgreSQL and SQL Server). **Test** checks the connection.
- Passwords stay in the macOS Keychain (on other systems, in
  `~/.cli-manager/secrets.json`, readable only by you). The browser, agents and space exports never see them.
- **Read only** is on by default: everyone, writers too, can then only read.
  For extra safety, also use a database login that can only read.
- **Use it**: click **Add to map** in Machines, or **Database** on the canvas
  and pick the connection. The node is a blue cylinder with the engine name.
  Link sessions to it like any database; they query it in its own SQL.
- Removing a node from the map does not touch the server. Removing a
  connection keeps its nodes as "Not connected"; choose another connection in
  the node's panel.
- An exported space keeps only the connection name. On import, a node is
  matched to a connection with the same name and engine, or left "Not
  connected".
- Limits: agent queries stop after 20 seconds (yours after 30), at most 4
  queries run at once per connection, and agents send one statement at a time.

### Functions

Click **Function** on the canvas to add a hexagon with your own JavaScript:
`function main(input) { return output }`. Sessions with a line to it can call
it, like a tool.

- It is deterministic: the same input gives the same output. `Math.random`,
  `Date`, `eval`, timers, `require`, network and files are not available, and
  nothing carries over between calls.
- In the panel you edit the code and an optional input JSON Schema (it must
  be `"type": "object"`), test it with an input, and see recent calls. Each
  save of the code or schema raises the version.
- **Session → function** lets the session call it. Only you edit the code.
- Agents call it as an MCP tool `fn_<name>`: while a session has a function,
  its launches load a small generated plugin
  (`.github/ai-space/mcp-plugin` in its workspace) that points the CLI at
  `/api/agent/mcp`. Functions linked later are reachable through the
  `list_functions` and `call_function` tools, or `/api/agent/functions`.
- Limits: 2 seconds per call, 128 MB memory, 256 KB output, 100 KB input.

### Sources

A source is a link to something outside AI Space that a session should use.
Click **Source** on the map, pick a type, paste the link and click **Add source**:

| Type | For example |
|---|---|
| **Web page** | An article, a doc page, a spec |
| **Repository** | A GitHub or Azure DevOps repo (the provider is detected from the link) |
| **API** | An API's base URL or its docs |
| **Other** | Anything else; the link is optional |

- Draw a line from the source to a session, or pick a session under
  **Connected sessions** in the source's panel and click **Connect**. One
  source can feed many sessions. Deleting the line or the source disconnects it.
- Connected sessions see their sources in their instructions (a `## Sources`
  section with name, type, link and notes) and can read them with
  `GET /api/agent/sources`.
- Links must be `http(s)` (`https://` is added if missing). Links with a user
  name or password are refused. Sources keep only a link and notes: don't put
  passwords or tokens in them.
- Sources show in the 3D map, the right-click node menu, and space export/import.

### Captain

The ship-wheel button in the bottom-left corner of the map (2D and 3D) opens
the **Captain**: one session per project that answers questions about the
whole space, such as "Which session knows about Postgres?".

- It comes aboard with your first question, runs with **Workspace access**, and
  is not drawn on the map. It answers right in the panel, a small
  terminal-style chat: you see each step (`find_sessions: release`, …) and
  then the answer. No terminal window opens. One question at a time; **Stop**
  ends an answer and the eraser clears the chat (the captain still remembers).
- It reads every session's summary and history, documents and the other
  nodes of its own project, with the MCP tools `space_overview`,
  `find_sessions` and `read_session` (or `/api/agent/captain/space`,
  `/search?q=`, `/sessions/<id or name>`).
- It can read the **Space log** with the `space_log` tool (or
  `/api/agent/captain/log?level=important&q=`) to answer "what changed?" or
  "what failed yesterday?".
- Sessions inside a **boundary** container stay private: the captain sees
  only their name.

### Remote machines (Dev Tunnels)

A session can run on another computer you own, for example a Windows box for
work that needs Windows, or an always-on machine for long jobs. Open
**Machines** on the canvas toolbar:

1. **Sign in** to Microsoft Dev Tunnels (Microsoft or GitHub account) and turn
   on **Let my other machines connect**. AI Space then hosts a *private* tunnel
   that only your account can use. Install the CLI first if needed
   (`brew install --cask devtunnel`).
2. **Add machine**, then run the shown PowerShell or shell command on that
   machine and keep it running. That machine needs Node.js 18+ and the GitHub
   Copilot CLI, signed in.
3. Click **New Session**, pick that machine under **Runs on**, and click
   **Create and open terminal**. A Copilot window opens on that machine, ready
   to type in; an optional **First prompt** is what it starts with. You can
   also move an idle session later from its settings. The card shows a blue
   **Remote** flag with the machine name, whether it is online, and
   **terminal open** while that window is open. The card's terminal button
   closes that window from here, and opens it again later with the same
   conversation. On a machine with no desktop (or a runner started with
   `AI_SPACE_RUNNER_TERMINAL=none`) no window can open, so the first prompt
   is sent as a message instead.

Only Copilot CLI sessions can run on another machine or in a codespace. A Claude
Code session stays on this computer: the dialog does not offer it a machine, and
the server refuses to move it.

From then on, flows, worker runs started by other sessions, and message
wake-ups start that session's Copilot on the remote machine, in
`~/.ai-space-runner/work/<session>`. Live status, output and cancel work as
for local runs. The terminal window, messages and flows all continue the same
Copilot conversation, which lives on the remote machine. While the window is
open, messages wait and flows refuse to start, so two Copilots never share
the chat; on Windows AI Space notices when you close it (on macOS and Linux
it cannot, so close it before sending more work). Remote
sessions run unattended, so they cannot use **Confirm sensitive actions**; the
dialog switches to **Workspace access** instead. A run fails
with a clear message if the machine is offline, or does not pick the run up
within two minutes. Removing a machine stops its runner and moves its sessions
back to this computer. Sessions can place workers with `machineId` and look up
machines with `GET /api/agent/machines` (see the cognition skill).

Relationships work across machines. Copilot saves a conversation on the
machine that runs it, so the runner sends each remote session's conversation
back to AI Space: when a run finishes, and every 20 seconds while a window is
open. AI Space keeps that copy in `remote-history.db` next to its database
(`CLI_MANAGER_REMOTE_HISTORY_PATH` to move it). History and summary links,
forks and the session's conversation panel read it the same way as local
history. Only the main conversation is sent (no sub-agent or tool output), with
each message capped at 20,000 characters. Runs started without a fixed
conversation (flows, worker runs) are linked to the conversation they started
on the machine. A link from a remote session that has not synced yet says so
instead of returning nothing.

How it is protected:

- The tunnel forwards only a separate gateway port (`127.0.0.1:3002` in
  production; `CLI_MANAGER_GATEWAY_PORT`, `0` for random, `off` to disable),
  never the main app. The gateway serves only the runner protocol and the
  token-scoped agent API.
- The tunnel is private: callers need a 24-hour connect token, which AI Space
  renews and passes to connected runners. A runner that was offline longer
  renews its own token with `devtunnel` on that machine if it is signed in;
  otherwise use **Connect again**.
- Each machine has its own key (only a hash is stored); **Connect again**
  replaces it. Each session token works through the gateway only for sessions
  placed on that machine. A machine can only send conversations of sessions
  placed on it.
- With remote access off, pairing commands point at the local gateway and only
  work on this computer. Stopping AI Space stops the tunnel host.
- The runner updates itself when AI Space ships a newer one (when it has no
  run or window open). Runners from before terminal support need one
  **Connect again**. Conversations sync from runner version 3.

### GitHub Codespaces

A codespace can be a machine too, so a session or a whole agent team works in
the cloud, next to the repo, instead of on your Mac. It needs no tunnel and
nothing to run by hand: AI Space connects through the GitHub CLI.

1. Install and sign in to `gh` with the codespace permission:
   `gh auth login -s codespace` (or `gh auth refresh -h github.com -s codespace`).
2. Open **Machines** → **GitHub Codespaces** → **Add a codespace**, and click
   **Use** next to one of your codespaces. It is added as a machine named
   "Codespace …" and connects.
3. In the **Agent team** form pick it under **Runs on** (or pick it for one
   session under **Runs on** in New Session). The project folder defaults to
   the repo in the codespace (`/workspaces/<repo>`).

How it works: AI Space runs `gh codespace ssh` with a reverse port forward to
its gateway (`127.0.0.1:3002`) and starts the same runner inside the
codespace, so runs, live output, messages, history sync and cancel work as for
any remote machine. The link uses a fresh machine key each time. `gh` runs with
its own home folder (`~/.cli-manager/codespaces-home`) and your gh sign-in, so
its SSH key never clashes with yours.

- **Starts on demand.** When work arrives for a codespace that is not
  connected (or is stopped), AI Space connects it and the run waits up to
  6 minutes for it to start. The card shows a blue **Codespace** flag with the
  repo and *online*, *starting*, *asleep* or *error*.
- **Stops costing when idle.** After 20 quiet minutes
  (`AI_SPACE_CODESPACE_IDLE_MINUTES`) AI Space lets go of the link, so GitHub's
  own idle timeout can stop the codespace. **Stop** (on the machine, or in the
  team panel) stops it right away. **Open** opens it in the browser.
- **Copilot inside** uses the codespace's own sign-in. The codespace needs
  Node.js and the Copilot CLI (`npm i -g @github/copilot`); AI Space says so if
  they are missing.
- **Teams share one checkout.** Members are told to work on separate files and
  to push the result to a new branch (never main). The team's quality check
  runs inside the codespace, in the repo. Copilot terminal windows are not
  available for codespaces; use messages, or open the codespace in the
  browser.
- Removing the machine only forgets the link; the codespace itself is kept.

### Scheduled agents in a space

A scheduled agent is either **general** (no space) or belongs to one space
(project tab). A space agent shows on that space's map as a yellow clock card
in 2D and an orbiting clock in 3D.

- **Bring one in**: press **Agent** in the map toolbar. Pick an agent under
  *Bring into this space*, or choose *New scheduled agent for this space…*.
  You can also pick the space in the agent's editor (**Space**).
- **On the map**: click the card to see the next and last run, the last report,
  and **Run now**, **Pause/Resume**, **Open in Scheduled** and **Move to
  general**. Drag the card to move it. Deleting the card only makes the agent
  general again; the agent itself is kept.
- **In Scheduled**: a yellow badge shows each agent's space, and the
  **Filter by space** list shows all, general, or one space's agents.
- Each run of a space agent is told the space's name and its sessions. The
  space's Captain sees its agents and their last reports.
- Deleting a space makes its agents general again.

#### Connect a space agent to nodes

Draw a line from (or to) the yellow clock card just like a session. Its runs
then get the same access a session would:

| Line | What the agent's runs can do |
| --- | --- |
| agent → database | read and write it (database → agent: read only) |
| agent ↔ function | call it |
| agent → queue / queue → agent | add work / take work |
| agent ↔ group chat | read and post as a member |
| agent ↔ document or session (History, Summary, Messaging…) | read its context, or message it |
| trigger → agent | each fire wakes the agent |

Behind the card is a hidden "identity" with its own token. Each run gets
`$AI_SPACE_API` and `$AI_SPACE_TOKEN`, plus a short "AI Space access" list in
its prompt naming what is connected. The agent calls the same
`/api/agent/...` endpoints a session uses (for example
`curl -H "X-CLI-Manager-Token: $AI_SPACE_TOKEN" $AI_SPACE_API/api/agent/databases`).
Messages, trigger fires, queue items and group-chat posts sent to the card
start a run right away; History marks it *woken by N messages*. Moving the
agent to general or deleting the space removes its connections.

### Scheduled agents: let the agent pick its next run

Turn on **Let the agent pick when to run next** in an agent's schedule. After
each run the agent may ask to come back sooner or later, based on what it found,
by ending its report with a line like `NEXT RUN: in 2 hours - ring 2 opens at noon`
(or `in 3 days`, or a local time like `2026-12-05 14:00`). AI Space keeps the
time between 15 minutes and 30 days and uses it as the next run; after that run
the normal schedule continues. If the agent writes `NEXT RUN: default`, writes
nothing, or the run fails, the normal schedule is kept. Pausing or changing the
schedule while it runs wins over the agent's pick. A ✨ mark in **Upcoming** and
"(agent picked)" in the list show a picked time, and each run shows the agent's
reason. Follow-up runs and **Manual only** agents never move the schedule.
The Flight release check template and new release agents turn this on.

### Scheduled agents: keep going

Every finished run of a scheduled agent has a **Keep going** box:

- **Ask to continue**: write what the agent should do next and press **Send**
  (⌘/Ctrl + Enter). The agent picks up the same conversation, in the same
  folder, in the background. The answer shows up as a new run in History, marked
  *follow-up*, with your request above the report. Notifications follow the
  agent's own settings.
- **Open as session**: the run becomes a session on the canvas (in the project
  you are looking at), linked to the run's conversation, and a terminal opens to
  continue the chat interactively. The session can still use the agent's folder.
  Opening the same run again goes back to that session.

Only one thing works in a conversation at a time: while a run or follow-up is
working you cannot open its session's terminal, and messages for that session
wait until the run finishes. While the session's terminal is open (or another
window uses the conversation), **Send** asks you to continue there instead.

### To-do list

The to-do list opens beside the map when AI Space loads (on phones it stays
closed so the map is visible), and the **To-do** button in the toolbar shows or
hides it. The number on the button counts the to-dos that are not done yet; it
turns amber above 5 and red above 10. Each to-do has a time
(or *Anytime*) and says what happens when that time comes:

- **Just remind me**: you get a notification (in AI Space and on the Mac).
- **Start a session with a prompt**: a new session is created in the project you
  chose (and on the computer you chose), and its terminal opens with the AI
  already working on your prompt. Good for "tomorrow morning, review yesterday's PRs".
- **Follow up in a session**: the session's terminal opens with your prompt. If
  that session is busy or its terminal is already open, the prompt is sent to it
  as a message from you instead, so nothing is interrupted.

Quick times: in 1 hour, this evening, tomorrow 9:00, next Monday 9:00, or any
time you pick. AI Space checks every 30 seconds; a to-do whose time passed while
AI Space was off runs when it starts again. Each to-do runs once — move its time
to run it again. When it has run it moves to **Needs you** until you tick it off.
**Do it now** runs it right away; **+1 hour** and **Tomorrow** push it later.

Each to-do is **not started**, **in progress** or **done**. **Start** marks it in
progress and moves it to the **In progress** group at the top; click it again to
go back to not started. The checkbox marks it done. An in-progress to-do still
runs at its time.

Sessions can add to-dos too (`POST /api/agent/todos`), for example "follow up
on this tomorrow at 9". A session can only add reminders and follow-ups in
itself; only you can make a to-do that starts a new session. The list shows
which session added each one.

### Prompt templates

Save prompts you use often and drop them into any prompt box. Every prompt box
(new session first prompt, to-do prompt, flight agent instructions, team goal and
instructions, messages, group chat, agent flows) has a small **Templates**
button under it. It opens one window where you can:

- **Use** a template. If it has blanks like `{{repo}}`, you fill them in first and
  see a preview. `{{date}}` fills in today. If the box already has text, choose
  **Add to the end** or **Replace the text**.
- **Save this text as a template** from what you already typed, or add a **New
  template**.
- **Search**, **edit** and **delete** templates. The ones you use most come first.

To see all your templates without a prompt box, click **Prompts** in the top
toolbar (on a phone it is in the ☰ menu). There you can search, add, edit and
delete them, and **Copy** a filled-in template to paste anywhere.

Templates are shared across all projects and stored in the local database.

### Releases (feature switch rollouts)

The **Releases** button in the toolbar opens one table with every feature
switch you are rolling out. Each row shows:

- the feature switch, with links to its feature flag and its tracking issue;
- the rings (Dev, Staging, 1%, 10%, 50%, 100% by default; pick another preset
  when you add one, such as Environments, or rename, add and
  remove rings yourself). Green is on, amber is rolling out, blue is
  planned, red is blocked; hover a ring for its date and note;
- where it is now, the next ring and its date ("in 3 days", or red when late);
- its health (on track, at risk, action needed, blocked, paused, done) and the
  next step;
- the agent that follows it: its schedule, when it last checked, **Check now**
  and **Report** (opens the run in Scheduled agents).

Each release can have a scheduled agent. Pick **New agent made for this
release** (it checks every 12 hours, daily at 9:00, weekdays at 9:00, or only
when you click Check now, and runs once right after you save; it may move its own
next check sooner or later when the release needs it), or link an agent
you already have. The agent opens the links with whatever tools it has (for
example GitHub, Azure DevOps, Jira or your feature flag service). Each agent
follows one release. At the end of every run the
agent writes a small `release-status` block; AI Space reads it, updates the row,
and removes the block from the stored report. If a run fails or forgets the
block, the row keeps its last status and shows why with a warning icon.

The toolbar badge counts releases that need you (action needed or blocked).
Filter by Active, Needs you, Done or All, and search by name. **Edit** lets you
change the links, notes and rings, swap the agent, or set the status by hand.
Removing a release can also delete its agent. Sessions can read and update the
table too (`/api/agent/releases`). When a session's task adds a new feature
switch, its cognition instructions tell it to add the switch here
(`POST /api/agent/releases`); AI Space then creates a release flight agent
dedicated to that switch and runs its first check.

### Settings

The gear at the top right opens **Settings** (on a phone it is in the More
menu). Escape closes it. Sections:

- **Appearance**: theme (Space, Deep, Nebula, Aurora, Solar, Graphite; all
  dark), text size, and fewer animations. Applied at once and remembered in
  this browser. The 3D view keeps its own space background.
- **Map**: start in 2D or 3D, and Patrol on or off.
- **Notifications**: how much to notify, plus scheduled agent delivery settings.
- **Messaging**: pause or resume message delivery between sessions.
- **Machines**: open remote machines and the system dashboard.
- **Data**: back up the database now (kept in the backups folder; the newest 10
  manual backups are kept), list backups, open the data, backups or workspaces
  folder (macOS), clean up old data, and reset panel sizes and layout.
- **System**: version, uptime, memory, database size and how the backend was
  started; reload the page; **Restart backend**. If scheduled agent runs,
  message deliveries, flows, Captain turns, reviews or reminders are running
  (or an agent is due in the next 5 minutes), it lists them first and asks
  you to confirm, because a restart stops them. A backend started with
  `tsx watch` restarts through the watcher; one started directly restarts
  itself with the same command and settings. Restart is not available on
  Windows. The page waits and says when AI Space is back.

## Security model

The HTTP server binds to `127.0.0.1` by default. The browser client and canvas
plugin bootstrap a random process-local capability through loopback, then send
it as `X-CLI-Manager-Capability`; the browser also uses a capability-bearing
WebSocket subprotocol. Every control-plane `/api/*` route, the SSE stream, and
the WebSocket endpoint require that capability. The only REST exceptions are
the existing session-token API and its explicitly scoped flow-definition and
transcript reads, which continue to require `X-CLI-Manager-Token`. Requests
must additionally be same-origin/loopback, and a missing `Origin` is accepted
only when the socket peer and Host are both loopback. The server also denies
framing of the UI to prevent another origin from driving
capability-authenticated actions by clickjacking.

Remote listening is deliberately fail-closed. To opt in, set all three:

```bash
CLI_MANAGER_HOST=0.0.0.0 \
CLI_MANAGER_CAPABILITY_TOKEN='<at-least-32-url-safe-characters>' \
CLI_MANAGER_ALLOWED_ORIGINS='https://trusted-ui.example' \
npm start
```

Remote callers must present the configured capability and an exact allowed
`Origin`; requests without `Origin` remain rejected. Wildcard CORS is not
enabled. The unauthenticated bootstrap endpoint never issues capabilities to a
non-loopback peer.

Realtime snapshots omit absolute local repository/project/branch paths, and
flow DTOs omit persisted input/output artifact paths. Instruction-source DTOs
contain stable source IDs rather than filesystem paths; only the authenticated
open action resolves an ID on the server, and its response does not disclose the
resolved target.

Separately, each session is issued a token, written into its generated
instructions. The agent-facing API (`/api/agent/*`) is token-scoped, and a
session may read another session's transcript only when:

- it owns that transcript, or
- a non-boundary link grants it, or
- both sessions sit in the same context container.

Anything else returns `403`. Two limits are deliberate and worth stating plainly:

- **Boundaries are a workflow boundary, not a hardened perimeter.** The server
  capability protects against network and browser-origin callers, but a hostile
  process running as the same OS user can bootstrap through loopback.
- **Sub-agent allowlists are policy plus audit, not prevention.** AI Space cannot
  intercept a CLI's tool calls, so it states the policy in the session's
  instructions and reports anything outside it that actually ran. Anything
  claiming to *block* a sub-agent would be theatre.

## API

### UI endpoints
All UI endpoints require the local capability described above. The bundled
client and canvas plugin bootstrap and attach it automatically; direct tools can
bootstrap over loopback with `X-CLI-Manager-Bootstrap: 1`, or use the explicitly
configured `CLI_MANAGER_CAPABILITY_TOKEN`.

| Endpoint | Description |
|----------|-------------|
| `GET /api/local-capability` | Loopback-only capability bootstrap; requires `X-CLI-Manager-Bootstrap: 1` |
| `GET /api/realtime-snapshot` | Complete authoritative UI state with stream ID and revision |
| `GET /api/events` | Server-sent snapshot and ordered mutation events for loopback integrations |
| `GET /api/sessions` | List sessions with assigned agents |
| `GET/POST/PATCH/DELETE /api/tabs` | Manage spaces (canvas tabs). `POST` accepts an optional `folderId`. `DELETE` deletes the space; a non-empty one requires `sessionAction: "move"` or `"terminate"` |
| `PUT /api/tabs/:id/open` | `{open}`: pin the space to the tab bar or unpin it (the space is kept). General is always pinned |
| `PUT /api/tab-folders/:id/pinned` | `{pinned}`: pin or unpin every space inside a galaxy, nested galaxies included. Returns `{tabs}` with the spaces that changed |
| `PUT /api/tabs/:id/folder` | `{folderId}`: put a space in a galaxy, or `null` for the top level |
| `GET/POST /api/tab-folders`, `PATCH/DELETE /api/tab-folders/:id` | Galaxies (the explorer's folders; the API keeps the `tab-folders` name). `POST` takes `{name, parentId}`; `PATCH` takes `name`, `is_collapsed` or `parent_id` (moving a galaxy inside itself is refused). `DELETE` moves the galaxy's contents up one level |
| `GET /api/tabs/:id/log` | The space log, newest first: `level=important\|all\|errors`, `type=changes\|sessions\|runs\|messages\|nodes`, `q`, `node`, `before` (cursor from `next`), `limit` (max 1000). Returns `{entries, next}` |
| `GET /api/tabs/:id/log/export` | Download the space log with the same filters: `format=md` (default) or `jsonl`, up to 5,000 entries |
| `GET /api/tabs/:id/export` | What can be exported from a space: `{space, nodes:[{id, kind, name, data}]}` |
| `POST /api/tabs/:id/export` | Download the space file. Body `{exclude?, withData?, brief?}` (node ids) |
| `POST /api/tabs/import/preview` | Body is a space file. Returns its counts and warnings without importing |
| `POST /api/tabs/import?name=&folderId=` | Body is a space file (up to 64 MB). Makes a new space; returns `{id, tab, notes}` |
| `GET /api/patterns` | The agentic pattern catalog: names, how they work, when to use them, roles, sources and a diagram |
| `POST /api/patterns/:id/apply` | Body `{target: 'new'\|'tab', tabId, name, folderId, goal, start}`. Adds the pattern as a new space or into an existing one; `start` (needs a goal) starts its flow or messages its lead. Returns `{id, tab, pattern, started, notes, sessionIds, flowIds, hubIds, queueIds}` |
| `PUT /api/tabs/:id/context` | Set the tab's global context |
| `PUT /api/tabs/:id/agents` | Set the tab's agent pool |
| `PUT /api/tabs/:id/skills` | Set the skills attached to the tab |
| `GET/PUT /api/tabs/:id/patrol-settings` | Read or save the project's patrol ship settings |
| `GET /api/sessions/:id/patrol` | The patrol ship's quality check of one session or document |
| `GET/POST/PATCH/DELETE /api/skills` | Manage the skill library |
| `GET /api/plugins`, `POST /api/plugins/sources`, `POST /api/plugins/sources/:id/refresh`, `DELETE /api/plugins/sources/:id` | Manage the plugin library (sources and the plugins found in them) |
| `GET /api/injectors`, `POST /api/injectors`, `PATCH /api/injectors/:id`, `DELETE /api/injectors/:id` | Manage the injector library |
| `PUT /api/sessions/:id/injectors`, `PUT /api/tabs/:id/injectors` | Replace a session's or space's ordered injector list `{ injectors: [{ id, enabled }] }` |
| `POST /api/sessions/:id/injectors/send` | Send a session its switched-on injectors now, as a message |
| `GET /api/doc-folders`, `POST /api/doc-folders`, `PATCH /api/doc-folders/:id`, `DELETE /api/doc-folders/:id` | Manage document folders (`{ name, tabId, posX, posY, ownerSessionId, autoFile, documentIds }`); removing one puts its documents back on the map |
| `POST /api/doc-folders/:id/documents`, `DELETE /api/doc-folders/documents/:documentId` | Put documents in a folder `{ documentIds }`, or take one out |
| `POST /api/sessions/:id/doc-folder` | Gather a session's documents into its folder and file its new ones there |
| `POST/DELETE /api/sessions/:id/plugins` | Attach or detach a plugin (`{ sourceId, name }`) for the session's next launch |
| `GET /api/sessions/:id/skills` | Skills the session gets, with their source and on/off state |
| `PUT /api/sessions/:id/skills/:name` | Turn a built-in, project or container skill on or off (`{ enabled }`) |
| `GET /api/graph-events?tabId=` | Recent graph changes made by agents (newest first) |
| `GET/POST/DELETE /api/repos` | Manage the repository library |
| `PUT /api/tabs/:id/repos` | Link repositories to the tab |
| `PATCH /api/sessions/:id/tab` | Move a session to another tab |
| `PATCH /api/containers/:id/tab` | Move a container and its members |
| `POST /api/sessions` | Create a session; `cli` is `copilot` or `claude`, and the [default CLI](#default-cli) when left out |
| `PATCH /api/sessions/:id` | Rename / move / set status, next-launch permissions, `machine_id` (where it runs), or `cli` (only before the first conversation) |
| `DELETE /api/sessions/:id` | Delete a session and its workspace |
| `POST /api/sessions/:id/open-terminal` | Open or focus the native terminal |
| `PATCH /api/sessions/:id/copilot-link` | Bind a Copilot CLI session to a Copilot conversation (validated) |
| `GET /api/sessions/:id/context-blocks` | Grouped conversation turns and block-boundary fork indices |
| `GET /api/sessions/:id/usage` | Tokens, model calls, premium requests and AI credits the session has used (sub-agents included) |
| `GET /api/sessions/:id/activity` | Bounded recorded activity for the selected session; local UI only, never agent-token access |
| `GET /api/sessions/:id/linked-context` | Resolved incoming context |
| `GET /api/sessions/:id/subagents` | Sub-agent summary with scoped identities, parent relationships, and discovery warnings |
| `GET/POST/DELETE /api/context-links` | Manage arrows |
| `PATCH /api/context-links/:id` | Edit a custom arrow's name and definition |
| `GET/POST /api/custom-definitions` | List / save reusable relationship and container templates |
| `DELETE /api/custom-definitions/:id` | Remove a saved template without changing existing instances |
| `GET/POST/PATCH/DELETE /api/containers` | Manage containers |
| `POST /api/agents` | Create a custom agent |
| `PATCH /api/agents/:id` | Edit an agent's identity or instructions |
| `POST /api/agents/merge` | Merge agents into a composite |
| `DELETE /api/agents/:id` | Delete a custom or merged agent |
| `PATCH /api/sessions/:id/container` | Move a session in or out of a container |
| `GET/PUT/DELETE /api/containers/:id/memory[/:key]` | Container shared memory |
| `PUT /api/sessions/:id/allowed-subagents` | Set the sub-agent allowlist |
| `GET /api/copilot-sessions` | List sessions from the Copilot store |
| `GET /api/messaging` | Messaging connections, recent messages, deliveries, waiting reasons, and the pause switch |
| `POST /api/messaging/channels` | Connect two sessions for messaging (`{sourceSessionId, targetSessionId, direction}`) |
| `PATCH/DELETE /api/messaging/channels/:id` | Pause, change direction, or remove a connection |
| `POST /api/messaging/messages` | Send a message to a session as you (`{to, body}`) |
| `GET/PATCH/DELETE /api/messaging/messages/:id` | Read, edit (waiting/held/failed only), or delete a message |
| `POST /api/messaging/messages/:id/retry` | Requeue a failed message or release a held one |
| `POST /api/messaging/deliveries/:id/cancel` | Stop a running delivery |
| `GET/POST /api/hubs` | Group chats with members, tasks, decisions and recent posts; create one (`{name, goal, tabId, posX, posY, members?}`) |
| `GET /api/hubs/:id/posts?before=<postId>&limit=<1-100>` | Older group chat posts, oldest first, with `has_more` (default 40 per page) |
| `GET/PATCH/DELETE /api/hubs/:id` | Read, change (`name, goal, posX, posY, leadSessionId, maxRounds, maxMessages, maxMinutes, status`), or delete a group chat |
| `POST /api/hubs/:id/members`, `PATCH/DELETE /api/hubs/:id/members/:sessionId` | Add a member (`{sessionId}`), mute (`{muted}`), change a member's `role` and `instructions`, or remove one |
| `POST /api/hubs/:id/teammates` | Agent teams: start a new teammate (`{name, role, instructions?, model?}`); the lead is told |
| `POST /api/hubs/:id/posts` | Post as you (`{body, to?}`); resumes a chat paused by a limit |
| `POST /api/hubs/:id/tasks`, `POST .../tasks/:taskId/release\|done`, `DELETE .../tasks/:taskId` | Task board |
| `POST /api/hubs/:id/decisions`, `DELETE .../decisions/:decisionId` | Pin or unpin a decision |
| `GET/POST /api/queues` | Queues with links and items; create one (`{name, description?, tabId, posX, posY}`) |
| `GET/PATCH/DELETE /api/queues/:id` | Read, change (`name, description, paused, autoWake, leaseMinutes, maxAttempts, posX, posY, card_size, card_color`) or delete a queue |
| `POST /api/queues/:id/links`, `DELETE .../links/:sessionId/:role` | Link a session as `producer` or `worker` (`{sessionId, role}`), or unlink it |
| `POST /api/queues/:id/items` | Add items (`{lines}` one per line, `{items: [{title, body?}]}` or `{title, body?}`) |
| `POST /api/queues/:id/items/:itemId/retry`, `DELETE .../items/:itemId`, `POST .../clear` | Put an item back in line, delete it, or clear `{status: "finished"\|"waiting"}` |
| `GET/POST /api/triggers` | Triggers with targets and recent events; create one (`{name, kind, tabId, posX, posY, config?, instructions?}`) |
| `GET/PATCH/DELETE /api/triggers/:id` | Read, change (`name, instructions, enabled, maxPerHour, config, posX, posY, card_size, card_color`) or delete a trigger |
| `POST /api/triggers/:id/targets`, `DELETE .../targets/:targetId` | Add a target (`{targetId, targetKind: "session"\|"queue"}`) or remove one |
| `POST /api/triggers/:id/fire`, `POST .../check`, `POST .../secret` | Fire it now (`{note?}`), look for changes now, or make a new webhook secret |
| `GET/POST /api/databases` | Database nodes with links, stats and recent queries; create one (`{name?, description?, tabId, posX, posY, remoteId?}`; `remoteId` makes a remote node) |
| `GET/PATCH/DELETE /api/databases/:id` | Read, change (`name, description, posX, posY, card_size, card_color`, `remoteId` for remote nodes) or delete a database and its file (a remote node only leaves the map) |
| `GET/POST /api/remote-databases`, `PATCH/DELETE .../:id`, `POST .../:id/check` | Remote database connections (no secrets returned); add (`{name, engine, host, port?, database?, auth, username?, password?, envVar?, tls?, readOnly?}`), change, remove, or test one |
| `POST /api/databases/:id/links`, `DELETE .../links/:sessionId` | Link a session (`{sessionId, access: "write"\|"read"}`) or unlink it |
| `GET /api/databases/:id/schema`, `POST .../query`, `GET .../download` | Tables, columns and indexes; run SQL (`{sql, params?, many?, maxRows?}`); download a `.sqlite` copy |
| `GET/POST /api/functions` | Function nodes with links and recent calls; create one (`{name, description?, code?, input_schema?, tabId, posX, posY}`) |
| `GET/PATCH/DELETE /api/functions/:id` | Read, change (`name, description, code, input_schema, posX, posY, card_size, card_color`) or delete a function |
| `POST /api/functions/:id/links`, `DELETE .../links/:sessionId`, `POST .../run` | Link (`{sessionId}`) or unlink a session; test-run the saved code (`{input}`) |
| `GET/POST /api/sources` | Source nodes with their connected sessions; create one (`{kind: "web"\|"repo"\|"api"\|"other", url?, name?, notes?, tabId, posX, posY}`) |
| `GET/PATCH/DELETE /api/sources/:id` | Read, change (`name, kind, url, notes, posX, posY, card_size, card_color`) or delete a source |
| `POST /api/sources/:id/links`, `DELETE .../links/:sessionId` | Connect (`{sessionId}`) or disconnect a session |
| `POST /api/hooks/:id` | Webhook entry point; needs the trigger's secret instead of the local capability. `202` sent, `404` unknown or wrong secret, `409` off, `429` over the hourly limit |
| `POST /api/messaging/pause` | Pause or resume all automatic delivery (`{paused}`) |
| `POST /api/scheduled-agents/runs/:runId/continue` | Ask a scheduled agent to continue a finished run in the same conversation (`{prompt}`); starts a follow-up run |
| `POST /api/scheduled-agents/runs/:runId/open-session` | Create (or find) the canvas session linked to a run's conversation (`{tabId?}`) |
| `GET/POST /api/todos` | List to-dos; add one (`{title?, notes?, action: "remind"\|"prompt"\|"follow_up", prompt?, dueAt?, tabId?, sessionId?, machineId?, permissionMode?}`) |
| `PATCH/DELETE /api/todos/:id` | Edit (`status: "open"\|"in_progress"\|"done"` sets its status; `done: true/false` still ticks it off or back; a new time or prompt makes it run again), or delete |
| `POST /api/todos/:id/run` | Do it now |
| `POST /api/todos/clear-done` | Delete every done to-do (`{removed}`) |
| `GET/POST /api/prompt-templates` | List prompt templates (most used first); add one (`{name, body}`; names are unique) |
| `PATCH/DELETE /api/prompt-templates/:id` | Edit (`{name?, body?}`) or delete a template |
| `POST /api/prompt-templates/:id/use` | Count a use (sorts the list) |
| `GET/POST /api/releases` | List releases (`{releases, defaultRings, ringPresets}`); add one (`{name, notes?, flightUrl?, trackerUrl?, rings?, agent?: {mode: "new"\|"existing"\|"none", agentId?, schedule?, model?}, checkNow?}`) |
| `PATCH/DELETE /api/releases/:id` | Edit (fields, rings, `agent`, or status `health`, `currentRing`, `nextRing`, `nextDate`, `nextAction`, `summary`); delete (`?deleteAgent=1` also deletes its agent) |
| `POST /api/releases/:id/check` | Run its agent now |
| `GET /api/machines` | Machines and remote-access status (`?refresh=1` re-checks Dev Tunnels) |
| `POST /api/machines` | Add a machine (`{name}`); returns its pairing commands |
| `POST /api/machines/:id/pair` | New pairing commands; the old key stops working |
| `PATCH/DELETE /api/machines/:id` | Rename, or remove (its sessions move back to this computer) |
| `GET /api/codespaces` | Your GitHub codespaces from `gh` (`available: false` with a fix to run when gh can't list them) |
| `POST /api/codespaces` | Add a codespace as a machine (`{name, connect?}`); connects it unless `connect` is `false` |
| `POST /api/codespaces/:machineId/connect\|disconnect\|stop` | Connect, let go of, or stop a codespace machine |
| `POST/DELETE /api/remote-access/sign-in` | Start or cancel Dev Tunnels sign-in (`{provider: "microsoft" \| "github"}`) |
| `PUT /api/remote-access` | Turn the private tunnel on or off (`{enabled}`) |
| `GET /api/system/info` | Version, uptime, memory, database size, data folders and how the backend was started |
| `GET /api/system/busy` | Work a restart would stop |
| `POST /api/system/restart` | Restart the backend (`{force}`); `409` with the busy list unless forced, `501` when not supported |
| `GET /api/system/backups` | List database backups |
| `POST /api/system/backup` | Back up the database now (keeps the newest 10 manual backups) |
| `POST /api/system/open-folder` | Open `backups`, `data` or `workspaces` in Finder (macOS) |

### Agent endpoints (require `X-CLI-Manager-Token`)
| Endpoint | Description |
|----------|-------------|
| `GET /api/agent/whoami` | This session's identity, status and `machine` (where it runs) |
| `GET /api/agent/machines` | Machines this session can place workers on, with OS and online state |
| `GET /api/agent/log` | The space log of this session's own space (same filters as `/api/tabs/:id/log`); sessions in boundary containers are left out |
| `GET /api/agent/captain/log` | Captain only: short space log entries for answering "what changed / what failed" (default `level=important`) |
| `GET /api/agent/cognition` | Current identity, tab, visible graph neighborhood, skills, supported actions, limits, and `workers` (whether workers you create can run unattended, and why not) |
| `POST /api/agent/cognition/actions` | Create, organize, and run owned graph resources: `create_session`, `fork_self`, `start_session`, `create_container`, `update_node`, `update_container`, `set_container`, `create_relationship`, `remove_relationship`; a creation/fork `prompt` starts work immediately; without one, creation is refused (`409`) when the worker can't run unattended unless `allowBlocked: true` |
| `GET /api/agent/cognition/runs` | Up to 25 recent accessible worker runs created by this session |
| `GET /api/agent/cognition/runs/:runId` | Owned worker execution state, output, errors, and logs |
| `GET /api/agent/context` | History/summaries and applicable custom definitions shared with this session |
| `GET /api/agent/links` | Incoming and outgoing links |
| `GET /api/agent/memory` | This session's container scratchpad |
| `PUT /api/agent/memory/:key` | Write to the container scratchpad |
| `DELETE /api/agent/memory/:key` | Remove a scratchpad key |
| `GET /api/agent/documents` | Document nodes this session can read (shared with it) or edit (it feeds them) |
| `POST /api/agent/documents` | Create a document node beside this session, connected from it (`{name, content}`) |
| `GET /api/agent/documents/:id` | Read a document's content and version |
| `PUT /api/agent/documents/:id` | Replace a document this session feeds (`{content, version}`; stale versions return 409) |
| `GET /api/agent/messages` | Inbox (marks messages read; `?wait=` up to 300 s) and this session's messaging connections |
| `GET /api/agent/messages/wait?listener=<id>` | Listener long-poll: holds up to 50 s; 200 with plain-text instructions when new messages arrive (does not mark them read), 204 when none, 409 in background runs or when another listener runs |
| `POST /api/agent/messages` | Send `{to, body}` over a messaging connection, or reply `{replyTo, body}`; `to: "user"` messages you |
| `GET /api/agent/messages/sent`, `GET /api/agent/messages/:id` | Recent sends; one full message |
| `POST/DELETE /api/agent/messages/channels[/:id]` | Connect to / disconnect from a worker this session created |
| `GET/POST /api/agent/hubs` | Group chats this session belongs to; create one with itself and workers it created (`{name, goal, members?, lead?}`) |
| `GET /api/agent/hubs/:id` | One group chat with its board and recent posts |
| `POST /api/agent/hubs/:id/posts` | Post `{body, to?}`; returns 409 for repeats or a closed chat, 429 when too fast |
| `POST /api/agent/hubs/:id/tasks`, `POST .../tasks/:taskId/claim\|release\|done` | Add a task (`{title, detail, areas, dependsOn}`), claim it (`{force?}`), give it back, or finish it (`{result}`) |
| `POST /api/agent/hubs/:id/decisions` | Lead only: pin a decision |
| `POST /api/agent/hubs/:id/done` | Say the chat is done (`{summary}`); the lead ends it, or everyone without a lead |
| `DELETE /api/agent/hubs/:id/members/me` | Leave a group chat |
| `GET/POST /api/agent/queues` | Queues this session is linked to; create one (`{name, description?, producers?, workers?}`) |
| `GET /api/agent/queues/:id`, `POST .../items` | One queue with its open items; add items (any linked session) |
| `POST /api/agent/queues/:id/take` | Workers: take the next waiting item (one at a time) |
| `POST /api/agent/queues/items/:itemId/done\|fail\|release` | Finish (`{result}`), fail (`{error, retry?}`) or give back the item you hold |
| `GET/POST /api/agent/databases` | Databases linked to this session; create one (`{name, description?, writers?, readers?}`; you become a writer) |
| `GET /api/agent/databases/:id`, `POST .../query` | One database with its tables, columns and indexes; run SQL (`{sql, params?, many?, maxRows?}`; readers can only read) |
| `GET /api/agent/functions`, `GET .../:id`, `POST .../:id/call` | Function nodes linked to this session; call one (`{input}`; id or `tool_name`) |
| `GET /api/agent/sources`, `GET .../:id` | External sources connected to this session (name, kind, provider, link, notes) |
| `POST /api/agent/mcp` | MCP (streamable HTTP, JSON answers): `tools/list` and `tools/call` for linked functions |
| `GET /api/agent/triggers` | Triggers aimed at this session or its queues (read-only) |
| `GET/POST /api/agent/todos` | This session's to-dos; add one (`{title?, prompt?, dueAt?, notes?}`; a prompt makes it a follow-up in this session, otherwise a reminder) |
| `DELETE /api/agent/todos/:id` | Remove a to-do this session added |
| `GET /api/agent/releases` | The feature switch releases table |
| `POST /api/agent/releases` | Add a new feature switch (`{name, flightUrl?, trackerUrl?, notes?, rings?, schedule?, model?, checkNow?}`); always creates its own release flight agent; `409` if the name is already there |
| `PATCH /api/agent/releases/:id` | Update a release's status (`{health?, currentRing?, nextRing?, nextDate?, nextAction?, summary?, rings?: {"<ring>": state \| {state, date?, note?}}}`) |

## Architecture

```
AI Space/
├── client/                        # React + TypeScript (Vite)
│   └── src/
│       ├── App.tsx, main.tsx      # App shell and entry point
│       ├── components/
│       │   ├── graph/             # The graph canvas, 2D/3D views, toolbar, tabs, menus
│       │   ├── nodes/             # One card per node kind (session, document, queue, ...)
│       │   ├── edges/             # Context, flow and message arrows
│       │   ├── panels/            # Right-side panels (session context, agents, hubs, ...)
│       │   ├── sessions/          # Session chat, activity, timeline and setup sections
│       │   ├── documents/         # Markdown view, document review and threads
│       │   ├── dialogs/           # Create session, teams, templates, editors
│       │   ├── spaces/            # Full pages: Settings, Releases, Scheduled, System
│       │   └── common/            # Small shared pieces (icons, avatars, model picker)
│       ├── lib/
│       │   ├── api/               # REST client, realtime stream, local security
│       │   ├── state/             # Zustand store, settings, UI persistence
│       │   ├── graph/             # Layout, edge lanes, node look, sub-agent graph
│       │   ├── sessions/          # Session view, permissions, plugins, usage, timeline
│       │   └── projects/          # Space log, transfer, agent pool, todos, releases
│       ├── hooks/                 # WebSocket and liveness hooks
│       └── types/                 # Shared types
└── server/                        # Node.js + Express
    └── src/
        ├── index.ts               # HTTP + WebSocket routes and startup
        ├── paths.ts               # Server and repository folders
        ├── db/                    # SQLite schema, migrations, data folder, shutdown
        ├── nodes/                 # Node kinds: queues, triggers, functions, sources
        │   ├── sessions/          # Sessions, workspaces (AGENTS.md), activity, terminal status
        │   ├── documents/         # Markdown documents, folders, followed files
        │   └── databases/         # Database nodes and remote databases
        ├── relationships/         # Context links, boundaries, containers, worktrees
        ├── agents/                # Agent roster, cognition API, captain, patrol
        ├── instructions/          # Skills, plugins, injectors, prompt templates
        ├── teamwork/              # Messaging, group chats (hubs), agent teams
        ├── automation/            # Agent flows, patterns, scheduled agents, to-dos, releases
        ├── projects/              # Tabs, templates, space transfer, space log, repos
        ├── cli/                   # Copilot CLI and Claude Code: events, stores, history
        ├── reviews/               # AI review of documents and sessions
        ├── machines/              # Remote machines, Codespaces, remote access
        └── system/                # Local security, secrets, stats, maintenance, admin
```

## Where sub-agent data comes from

The main canvas shows sub-agents as read-only activity nodes connected to their
session and recorded spawning parents, including nested descendants. Their
running, completed, or failed state updates live; clicking a node shows its
recorded parent, timestamps, and result preview. The **Sub-agents** canvas
toggle hides or restores this overlay without changing the saved graph.
These activity nodes follow their session when it moves, but cannot be edited,
deleted, connected, or assigned to containers as independent sessions. Dashed
amber links and placeholder nodes mark unverified ancestry rather than inventing
context-sharing relationships. The detailed graph remains in the context panel.

For Copilot sessions: Copilot writes an append-only `events.jsonl` per session under
`~/.copilot/session-state/<id>/`. A sub-agent appears there as a `task` tool
call: `tool.execution_start` carries its name, `agent_type` and mode, and the
matching `tool.execution_complete` carries the outcome. A start with no matching
complete is still running.

Two details matter when reading that log:

- Completion events carry only a `toolCallId`, **not** the tool name, so they
  must be matched back to their start rather than filtered by name.
- Liveness comes from the `inuse.<pid>.lock` file beside the log, and the pid is
  probed with signal `0` because the lock outlives a crashed process.

For Claude sessions, a sub-agent starts with an `Agent` tool call in the
transcript and ends with that call's result or, for one in the background, with
a later notification. Its own steps are in
`~/.claude/projects/<folder>/<conversation id>/subagents/agent-<agent id>.jsonl`,
beside the transcript. The `.meta.json` next to it names the call that started
it, which links nested sub-agents.

## Tests

```bash
npm test                 # server and client suites
cd server && npm test    # status classification, sub-agent parsing, container access rules, agent merging
cd client && npm test    # session filtering, grouping and relation clustering
npm run test:plugin      # plugin manifest, upstream event bridge, and loopback canvas server
npm run test:review-ui   # isolated browser check: AI threads, follow-ups, revisions, export, and persistence
npm run test:machines-ui # isolated browser check: Machines panel, pairing a real runner, Runs on, card badge
npm run test:scheduled-ui # isolated browser check: scheduled run follow-up and Open as session
npm run test:todos-ui    # isolated browser check: add a to-do, start its session, badge, tick off
npm run test:releases-ui # isolated browser check: add a release, its agent fills the row, check now, done, remove
npm run test:hub-ui      # isolated browser check: add a group chat, connect members, they reply then go quiet, tasks, decisions, close
npm run test:hub-pages-ui # isolated browser check: a long group chat shows 40 posts, loads older pages, keeps them when new posts arrive
```

The review browser check uses Edge or Chrome on macOS. Set `CHROME_PATH` to use
another Chrome/Chromium executable, including `chrome-headless-shell` on headless
machines. It creates its own database, browser profile, session fixtures, and fake
Copilot executable; it never uses production sessions or port 3001.

Agent personas live in the `agents` table, not in code. They are seeded from
`server/src/agents/agent-presets.ts` and backfilled on upgrade. Keeping them in the database is
what lets a merged agent carry a real persona — an agent that exists only at
runtime can have no code-side entry.

## Usage

1. Click **"+ New Session"** to create a session box
2. Click the **agents icon** to assign an agent and check the linked conversation
3. Tick two or more agents and press **Merge** to build a composite role
4. Click the **terminal icon** to open the native terminal with the session's CLI
5. Pick a link type in **Connect as**, then **drag between box handles**.
   Re-connecting the same pair replaces the existing link rather than stacking a
   second one on top of it.
6. Add a **Context Container** and drag sessions into it to share memory.
   Select it to resize, double-click its title to rename.
7. Click the container's brain icon to read or write its shared scratchpad
8. Closing a terminal window removes its box from the canvas

## Screenshot harness

Use the repeatable demo screenshot harness to seed isolated data and capture real UI PNGs headlessly:

```bash
npm run screenshots:harness
```

This builds the app, seeds `.screenshot-harness/ai-space-demo.db`, starts the server on a free high port (never `3001`), drives installed Google Chrome through the DevTools Protocol, and writes validated captures to `.screenshot-harness/screenshots/` (not committed). See `scripts/screenshots/README.md` for safety details and optional port/output overrides.
