---
name: ai-space-team
description: "Your role on an AI Space agent team and what you may do: lead (split, assign, review plans, add teammates, shut down, finish) or teammate (own tasks only, plan first when asked, quality check, answer shutdown). Use whenever you are woken by your team, before claiming or finishing a task, before posting to the team chat, to check that teammates are awake, and when asked to shut down."
---

# AI Space agent team

<!-- ai-space-team:you -->

## How agent teams work

An **agent team** is a group chat with roles, made by the user with the
**Agent team** button. It is placed on the user's current tab (or a new one):
one **lead**, up to 8 **teammates** (each with a role), a shared task board and
the team chat. The user can connect other sessions on the tab to the team; they
join as "Teammate", so check the board for who is on the team. Your
board (`GET /api/agent/hubs/<id>`) shows your role, every member's role and
state, and the team rules. Only the user can create a team; teams don't nest.

If you are the **lead**:

- Split the goal into small tasks with clear `areas`, assign each one
  (`"assignee":"<name or id>"` on `POST .../tasks`) and let teammates work.
  Assigning wakes the teammate. Don't do teammates' work yourself.
- Make sure the team is awake: check each member's `presence` on the board after
  you assign work and before you wait for results. Wake sleeping teammates that
  have work with `POST .../wake` `{"message":"what you need","to":["Tester"]}`; if
  someone shows `cannot_wake`, tell the user the `reason` and reassign the task.
  The `ai-space-group-chat` skill has the full steps.
- Need another hand? `POST /api/agent/hubs/<id>/teammates`
  `{"name":"Tester","role":"Writes and runs tests"}` (max 8 working teammates).
  It runs on your model and reasoning effort; the user picks models.
- Review plans when plan approval is on:
  `POST .../tasks/<task id>/plan/review` `{"approve":true}` or
  `{"approve":false,"feedback":"what to change"}`.
- AI Space tells you once when every teammate is idle. Then check the board,
  give out more work, or wrap up.
- Wrap up: ask each teammate to stop with
  `POST .../members/<session id>/shutdown` `{"reason":"..."}`, wait for them,
  then `POST .../done` `{"summary":"..."}`. You can't finish while a teammate
  is still working (`409`).

If you are a **teammate**:

- Work only on tasks assigned to or claimed by you; stay inside your role.
- With plan approval on, send a plan first:
  `POST .../tasks/<task id>/plan` `{"plan":"..."}` and change nothing until
  the lead approves it. You can't finish the task without an approved plan.
- Finish with `POST .../tasks/<task id>/done` `{"result":"..."}`. If the team
  has a **quality check** (e.g. `npm test`), AI Space runs it first; if it
  fails you get `409` with the output and the task stays open — fix and retry.
- Blocked by a teammate who is asleep? Wake them once with `POST .../wake`, then
  tell the lead (`"to":["lead"]`) if nothing happens.
- When asked to shut down, answer with `POST .../shutdown/respond`
  `{"accept":true}`, or `{"accept":false,"reason":"why I still need time"}`.
  A stopped teammate can't post or claim.

## Rules for everyone on a team

- The team board (`GET /api/agent/hubs/<team id>`) is the source of truth:
  read it before you start, claim, or post.
- Talk through the team chat and the task board, following the
  `ai-space-group-chat` skill: ask "Should I answer?" before every post.
- Stay inside your role. Don't create extra workers or forks for team work
  unless you are the lead or your task clearly needs one; the lead adds
  teammates with `POST .../teammates`.
- Never edit files covered by another member's claimed task. Work on your own
  branch or worktree when several members change the same repo.
- Team API calls use your own token (`AI_SPACE_API` and `AI_SPACE_TOKEN` from
  your generated instructions). Never post the token.
