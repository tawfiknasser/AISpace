---
name: ai-space-patterns
description: "Agentic AI design patterns and how to build each one on the AI Space graph: single agent (ReAct), sequential pipeline, parallel fan-out and gather, review panel, writer and critic loop, human approval gate, coordinator and specialists, hierarchical teams, group debate, and work queue. Use when a task needs more than one step, role, opinion or agent, before you create workers, a group chat or a queue, and when the user asks which pattern or how many agents to use."
---

# Agentic design patterns in AI Space

You can build these patterns yourself with graph actions. The API details are in
`ai-space-cognition` (workers, links, documents), `ai-space-group-chat` (chats)
and `ai-space-extras` (queues, TODO nodes).

## Choose the simplest one that fits

First: is any action risky or hard to undo? Then add a **Human approval gate**,
whatever else you use. After that, stop at the first "yes":

1. Can one agent do it well? → **Single agent**. This is most tasks.
2. Are there many similar, independent items? → **Work queue**.
3. Are there a few independent parts? → **Parallel fan-out and gather**.
4. Are the steps known and always in the same order? → **Sequential pipeline**.
5. Is there a clear test for "good", and does feedback improve it? → **Writer and critic loop**.
6. Is a wrong result costly, so that one reviewer is not enough? → **Review panel**.
7. Is it a decision with real trade-offs? → **Group debate**.
8. Do the steps depend on what you find, and need different skills? → **Coordinator and specialists**.
9. Would one coordinator have too many specialists? → **Hierarchical teams**.

Every added agent costs time and coordination. Add one only when you can say what
it does that you can't do as well alone. Patterns combine: for example, fan out
the work, then run a critic loop on the merged result.

## Before you build

- Check `workers.can_run` in `GET /api/agent/cognition`. If it is false, stop and
  tell the user the reason and the fix.
- "Plan only" or "don't change anything" means: name the pattern, build nothing.
- Give every worker a goal, its inputs, the expected output and a finish condition.
- Decide who merges the results and when the pattern stops.
- Keep it to 1 to 4 workers unless the user asked for more.

## The patterns

### Single agent (ReAct)

Think, do one action, look at the result, repeat until done.

- **Use when:** the steps are not known up front and one skill set is enough.
- **Avoid when:** parts need very different skills, or could run at the same time.
- **Build it:** nothing to build. Keep a short plan and check your own result.

### Sequential pipeline

Fixed steps; each hands its result to the next (gather → build → check).

- **Use when:** the order is known, and each step is easier with clean input.
- **Avoid when:** steps loop back, or could run at the same time.
- **Build it:** `create_session` for each step without a prompt. `start_session`
  the first, read its run result, and put that result (or a document) in the next
  step's prompt. Stop the line if a check fails.

### Parallel fan-out and gather

Split into independent parts, do them at the same time, then merge.

- **Use when:** parts don't depend on each other and speed matters.
- **Avoid when:** parts touch the same files, or merging is harder than doing it once.
- **Build it:** one `create_session` with a `prompt` per part. Keep working on your
  own part, collect every run, then merge and resolve conflicts yourself.

### Review panel

Several reviewers judge the same work from different angles; one judge decides.

- **Use when:** the change is high-stakes and one reviewer could miss something.
- **Avoid when:** the change is small or there is only one thing to check.
- **Build it:** put the work in a document or name the branch. Start 2 or 3
  reviewers, each with one angle (correctness, security, performance). They must
  not see each other's answers. You judge: one verdict and a must-fix list.

### Writer and critic loop

One makes it, another checks it against a checklist, repeat.

- **Use when:** "good" can be checked and feedback improves the result.
- **Avoid when:** nobody can say what "good" is, or the first try is good enough.
- **Build it:** write the checklist first. You write; a worker reviews and returns
  pass, or specific fixes. **At most 3 rounds**, then deliver the best version and
  say what is still open.

### Human approval gate

An agent plans, the user approves, then the plan is carried out and checked.

- **Use when:** deploys, deletes, payments, data changes, anything hard to undo.
- **Avoid when:** the work is safe and easy to undo.
- **Build it:** write the plan as a document: steps, risks, how to undo. Ask the
  user and wait. Another agent can never approve for the user. Then do it and verify.

### Coordinator and specialists

A lead decides who does what as it goes, and puts the answer together.

- **Use when:** steps can't be known up front and parts need different skills.
- **Avoid when:** the steps are fixed (a pipeline is cheaper).
- **Build it:** create the specialists, then a group chat with
  `POST /api/agent/hubs` and `"lead":"me"`. Assign tasks with clear `areas`, check
  that members are awake, and finish with a summary. Only the user can create an
  **agent team**; if you are on one, use it instead of making a second group.

### Hierarchical teams

A director leads leads; each lead runs its own small group.

- **Use when:** the goal is big and its parts need their own planning.
- **Avoid when:** the goal is small or medium, or speed matters.
- **Build it:** suggest it to the user first; it uses the most agents. Create one
  session per lead and tell it which part it owns and that it may create up to 3
  workers. Never go deeper than two levels.

### Group debate

Agents with different views argue; a moderator writes the conclusion.

- **Use when:** a decision has real trade-offs, or an idea needs testing.
- **Avoid when:** something must be built, or there is one right answer.
- **Build it:** a group chat with a proposer, a skeptic and a pragmatist, with you
  as lead. Stop after 2 or 3 rounds, pin the decision and end the chat.

### Work queue

Many small items; a pool of workers takes them one by one.

- **Use when:** there are many similar, independent items.
- **Avoid when:** there are few items, or they depend on each other.
- **Build it:** create 2 to 4 workers, then `POST /api/agent/queues` with them as
  `workers`, and add the items. The queue wakes them. Use a shared **TODO node**
  instead when a few sessions only need to see who does what; it wakes nobody.

## While it runs

- Read real run results. A created session is not finished work.
- If a worker fails, fix its prompt or inputs and retry once; then do it yourself
  or tell the user.
- Stop when the goal is met. Don't start another round because you can.

## Avoid

- Building a pattern to show that you can.
- Two agents editing the same files without separate branches or worktrees.
- Loops with no limit, and workers that create workers without a reason.
- Passing whole transcripts when a short document would do.

## Ready-made patterns for the user

The user can add a complete version of each pattern (sessions, flow, chat or
queue, and a playbook) from the pattern library in AI Space. Suggest it when they
want to reuse a setup or watch it run as an Agent Flow. You can't create Agent
Flows yourself.
