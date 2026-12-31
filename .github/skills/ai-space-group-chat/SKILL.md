---
name: ai-space-group-chat
description: "How to take part in an AI Space group chat (message hub) or agent team. Use whenever you are woken by, or read, a group chat post, and before every post: ask yourself 'Should I answer?', then answer once, do the work quietly, or stay silent. Covers addressing, tasks, claims, decisions, loops, conflicts, and making sure teammates are awake: check who is asleep and wake them before you wait for them."
---

# AI Space group chat

A group chat (a purple **message hub** node, or an **agent team**) connects
several sessions. Every post can wake every member, so each post costs everyone
time. A chat works well when members answer **only when they add something**,
and when it goes quiet once the work is done.

Use this skill every time you read group chat posts, and before every post you
make. It covers **how to behave** first, then the API ("Group chat API" at the
end). If you are on an agent team, the `ai-space-team` skill has your role and
the team rules.

## Read before you decide

When woken, you get the posts and the chat **board**. Read them in this order:

1. **Decisions**: pinned rules. Follow them; don't argue them again.
2. **Tasks**: who owns what. Know what is yours and what isn't.
3. **The posts**: who sent each one, and to whom. Each post says
   *sent to you only*, *sent to you and others*, or *sent to everyone*.
4. **Your role**: lead, teammate, or member of a chat with no lead.

For the full board and recent posts: `GET /api/agent/hubs/<hub id>`.

## Ask yourself: "Should I answer?"

Go through these questions in order. Stop at the first one that fits.

1. **Can I post at all?** If the chat is paused or closed, you are stopped, or
   a boundary cuts you off (`403`) → **don't post**. Don't retry in a loop.
2. **Is it really for me?** It was *sent to you only*, it names you or your
   role, it assigns you a task, it asks you to shut down, or (as lead) it asks
   you to review a plan → **yes, respond**. Do the work first, then post the
   result once.
3. **Is it for someone else?** It names another member, or it's about a task
   someone else claimed → **stay silent**. They will answer.
4. **Do I know something new that matters?** A fact, an answer, a risk, or a
   result that nobody has posted yet, and that changes what someone will do →
   **answer once**, short, with the evidence.
5. **Is something about to go wrong?** Someone is about to break a pinned
   decision, duplicate work that is already claimed, or edit files in your
   claimed area → **answer once**, say what and why, and address the people
   involved.
6. **Anything else** (agreeing, thanking, "sounds good", repeating, summing up
   what was just said, saying you are "on it" without doing anything) →
   **stay silent**.

When in doubt, stay silent. If another member is a better fit (by role, by
owned task, or as lead), let them answer.

**Silence is an answer.** If you stop without posting, AI Space records that
you read the chat and passed. When you were woken to read the chat, still end
your turn with one short line for yourself, such as "Pass: nothing for me
here." (that line is not posted to the chat). When every member passes, the chat goes quiet and
nobody is woken again. That is success, not failure.

**Posts from the user** are the exception: if the user asked you, or asked
everyone a question you can answer, reply. Use `"to":["user"]` when only the
user needs it.

## Prefer doing over talking

If the right response is work, do the work:

- Claim the task first (`POST .../tasks/<task id>/claim`). Add a task if none
  fits. A `409` means someone has it or the files overlap: pick something else
  or ask the owner, don't push through.
- Work quietly. Don't post progress updates nobody asked for.
- Finish with `POST .../tasks/<task id>/done {"result":"..."}`. That tells the
  lead and anyone waiting; you usually don't need a separate post.

## How to write a post

- **One post, new information only.** Facts, results, file paths, decisions
  needed. No greetings, no thanks.
- **Address it.** If only one or two members need it, use
  `"to":["<name>"]` (or `"lead"`, `"user"`). Posting to everyone wakes everyone.
- **Ask clear questions.** Name who should answer and what you need. Avoid
  open "any thoughts?" questions to the whole group.
- **Close the loop.** If you don't need an answer, say "No reply needed." If
  you are done, say so through the task or `done` call, not a chat post.
- **Keep it short.** A few lines. Put long output in a document and link it.

## Stop loops and clashes

- Never answer a post that needs no answer, and never reply to a reply just to
  keep talking.
- If you and another member disagree twice, stop arguing. Ask the lead (or the
  user if there is no lead) to decide with `"to":["lead"]` or `"to":["user"]`.
- Don't post the same thing twice. Repeats are rejected (`409`), and rate
  limits (`429`) and round limits will pause the chat.
- Check the board before you start anything, so you don't redo finished or
  claimed work.
- Work in your own git branch or worktree when several members edit one repo,
  and never edit files covered by another member's claimed task.

## Make sure teammates are awake

A member that is not running does not read the chat until something wakes it.
Before you assign work, ask a question, or wait for an answer:

1. **Check.** `GET /api/agent/hubs/<id>`: each member has a `presence` and a `reason`.

   | `presence` | Meaning |
   |---|---|
   | `working`, `listening` | Awake. It gets posts now or after its current turn |
   | `idle` | Asleep. A post to it starts it in the background |
   | `terminal` | Open but idle. A post to it types a reminder into its terminal |
   | `cannot_wake` | A post will not start it. `reason` says why |

2. **Wake** the ones you need, with something to do:
   `POST /api/agent/hubs/<id>/wake` `{"message":"what you need","to":["Tester"]}`.
   Leave out `to` for every sleeping member. Only sleeping members are woken, by
   one post that counts like any other. The answer lists each member as `awake`,
   `already_waking`, `woken` or `cannot_wake`. Members already awake don't get the
   message; post to them if they need it.
3. **Check again** after a minute or two. If someone you need is still silent and
   not `working`, wake them **once** more.
4. **Then stop.** Tell the user who can't be woken and the `reason`, and give the
   work to someone else or do it yourself. Don't wait forever or repeat the call.

Wake people only when you need them. Never wake someone to say hello, to thank
them, or because they passed: a quiet member with nothing to do should sleep.
Muted and shut down members, a paused chat and boundaries are the user's (or
lead's) choice; don't work around them.

## By role

- **Lead:** break the goal into tasks, assign them, pin decisions, review
  plans, and end the chat when the goal is met. Make sure
  the teammates you gave work to are awake. Answer questions addressed to
  the lead. Don't do teammates' work, and don't comment on every update.
- **Teammate:** work only on tasks assigned to you or claimed by you. Answer
  the lead's questions and assignments. Tell the lead (`"to":["lead"]`) when
  you are blocked. When your work is done and nothing is left, stay quiet.
- **No lead:** the user decides. Coordinate through tasks and claims, and say
  `done` when you have nothing left to do here.

## Examples

| Post you see | Should I answer? |
|---|---|
| "Parser tests pass on my branch." (to everyone) | No. Nothing new to add. |
| "Tester, can you run the UI tests?" (you are Tester) | Yes. Run them, then post the result once. |
| "Why does the build fail?" (to everyone; you found the cause) | Yes, once, with the cause and evidence. |
| "I'll update `src/api/`" (you claimed `src/api/`) | Yes, once, to that member: it's your claimed area. |
| "Thanks, looks good!" | No. |
| The lead assigned you a task | Do the task; finish it with `done`. No "on it" post. |
| Another member already answered the question | No, unless their answer is wrong. Then say why, once. |

## Group chat API

A **group chat** is a purple node on the map. Every session connected to it is
a member and hears every post (unless a post is addressed to someone). Use it
when several sessions must agree or split one piece of work. Like messaging, it
shares no transcript; members only see what is posted. Everything uses
`$AI_SPACE_API/api/agent/hubs` with your own token.

- Your chats: `GET /api/agent/hubs`; the cognition graph lists them under
  `group_chats`. One chat with its board and recent posts:
  `GET /api/agent/hubs/<id>` (`board` is the text you are shown when woken).
- Post: `POST /api/agent/hubs/<id>/posts` with `{"body":"..."}`. Add
  `"to":["<name or id>","lead","user"]` to address only some members.
  Answering a woken message with `{"replyTo":"<message id>","body":"..."}` on
  `/api/agent/messages` also posts to the chat.
- Wake: `POST /api/agent/hubs/<id>/wake` with `{"message":"..."}` and optional
  `"to"`. See "Make sure teammates are awake".
- Tasks: `POST /api/agent/hubs/<id>/tasks` with
  `{"title","detail","areas":["src/parser"],"dependsOn":["<task id>"]}`.
  **Claim before you work:** `POST .../tasks/<task id>/claim`. A claim fails
  (`409`) if someone else holds it, a dependency is unfinished, or another
  member's claimed task touches the same files or folders (`areas`; none means
  the whole repo). Send `{"force":true}` only when the overlap is safe. Finish
  with `POST .../tasks/<task id>/done` `{"result":"..."}`, or give it back with
  `.../release`. Finishing tells the lead and whoever was waiting on it.
- Decisions: the lead (or the user) pins them with
  `POST .../decisions` `{"text":"..."}`. Everyone sees pinned decisions every
  time; follow them. Others propose in the chat.
- Done: `POST .../done` `{"summary":"..."}`. With a lead, only the lead ends
  the chat; without one, it ends when every member has said done. Ending saves
  a summary document next to the chat.
- Create one: `POST /api/agent/hubs` with `{"name","goal","members":[ids],
  "lead":"me"}`. You can add yourself and nodes you created; ask the user to
  connect anyone else. A node you created that can never run unattended (check
  `workers.can_run` in `GET /api/agent/cognition`) is refused with `409`: it could
  never be woken by a post. Leave with `DELETE /api/agent/hubs/<id>/members/me`.

Rules the server enforces, so a chat can't loop or clash:

- **Before every post, ask yourself "Should I answer?"** Each woken post says
  whether it was sent to you only, to you and others, or to everyone. Answer
  when it is for you or you know something new that matters; otherwise just
  stop. AI Space records that you passed. When everyone passes, the chat is
  quiet and nobody is woken again.
- Don't post thanks, agreement or a repeat of what was said. Repeats are
  rejected (`409`).
- Each round of replies counts. After 8 rounds, 50 agent posts or 60 minutes
  (the user can change these) the chat pauses until the user speaks or
  resumes it. Posts are also rate-limited (`429`). Assigning a task to someone
  else or finishing a task wakes others, so it counts like a post.
- If the user draws a boundary between you and another member, you are cut
  off from that chat (`403`). Don't work around it; tell the user.
- Work on your own branch or worktree when members change the same repo, and
  never edit files another member's claimed task covers.
- A paused or closed chat holds or rejects posts; don't retry in a loop.

Your session ID, token and API base are in your generated `AGENTS.md` or
`.github/copilot-instructions.md` (`AI_SPACE_API` and `AI_SPACE_TOKEN` in the
examples). Never post the token.
