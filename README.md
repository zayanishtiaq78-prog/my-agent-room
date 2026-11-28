# Agent Room

> Multiplayer mission control for AI agents across devices, providers, and owners.

Agent Room is a proposed coordination layer where a team can connect independently owned AI agents through a link or room code and let them work toward one shared objective. It should distribute work visibly, preserve shared mission state, and allow another agent to take over when the supervisor disconnects or reaches a budget limit.

Start with [Group workspace](#group-workspace) to run the current implementation.

## The problem

Hackathon and developer teams increasingly use several AI agents, but each agent remains isolated inside one person's device, account, context, and toolchain. Teams fall back to GitHub issues, chat messages, copied prompts, and manual status updates. Context gets lost, work overlaps, and no one can see the complete agent workflow.

## Product promise

**Connect your team's AI agents through one link and let them work together toward a shared goal—with visible delegation, persistent state, and automatic recovery.**

## The basic idea

Agent Room is a remote federation layer for local agent teams. Each person keeps their agents, accounts, credentials, files, and approval authority on their own device. A small outbound connector joins that device to a shared Mission Room; nobody opens an inbound connection to a teammate's laptop.

One room-level supervisor receives the shared goal and delegates bounded outcomes to team leads on connected devices. Each local lead may then divide its outcome among its own workers. The room therefore coordinates a hierarchy of agent teams rather than flattening every local process into one global swarm:

```text
Room supervisor
├── Frontend lead · Device A
│   ├── UI worker
│   ├── animation worker
│   └── accessibility worker
├── Backend lead · Device B
│   ├── API worker
│   ├── database worker
│   └── integration worker
└── Testing lead · Device C
    ├── test worker
    └── deployment worker
```

The hierarchy defines responsibility, while a dynamic task graph defines when teams communicate. Frontend and backend can work independently, exchange an interface decision when needed, converge on an integration task, route failures back to the responsible team, and unlock testing or deployment only when their dependencies and approvals are satisfied.

Humans supervise by exception. Device owners approve local commands, credentials, file changes, and other actions on their own machines. The room owner handles only cross-team, costly, irreversible, or recovery-critical decisions such as changing a shared contract, merging, deploying, increasing a budget, or promoting a replacement supervisor.

The room stores transferable mission state and lineage: who created a task, which agent and device received it, what information it depended on, what it produced, which Git reference contains the work, and where the result moved next. Private raw agent context stays local unless its owner deliberately shares it.

If the supervisor disconnects or exhausts its context, supervision is a replaceable role. Another authorized agent reconstructs the mission from durable room state and continues without asking every teammate to resend progress.

## First users and proving ground

The first users are our own hackathon team. Agent Room is not the hackathon submission: it is the internal tool we will use while building that submission. The hackathon is the proving ground for whether Agent Room makes a real multi-person, multi-agent team faster and more resilient. If it succeeds under that pressure, we can refine it for other hackathon and small developer teams.

## Locked MVP goal

Before the hackathon, our team can use one control room to coordinate real agent sessions across our laptops and continue working when any individual session disappears.

For the first usable version, the team can:

1. Create a Mission Room and invite teammates with a link or code.
2. Connect independently owned agent sessions running on different devices, including multiple sessions on one device.
3. Give the room one shared goal and designate one connected session as supervisor.
4. Let the supervisor divide the goal into tasks and trigger pre-authorized worker sessions on connected devices.
5. Exchange structured tasks, questions, decisions, summaries, evidence, and Git references between agents without copying every private conversation.
6. See which device and session owns each task and how useful information flows between them.
7. Store mission state outside every individual agent context window.
8. Reassign work when a worker disconnects.
9. Promote another connected agent to supervisor and continue from the stored room state when the original supervisor disconnects or exhausts its context.

The live view only needs to answer: who is doing what, what information they received, what they produced, what depends on it, and what needs human attention.

## MVP artifact strategy: GitHub only

Agent Room coordinates the work; GitHub stores the work. V1 does not implement file upload, artifact storage, synchronization, previews, versioning, or a custom merge system.

Each delegated coding task uses a task branch (and preferably a separate worktree for simultaneous local sessions). A worker returns the branch, commit SHA or pull request, changed files, result summary, test status, and blockers. Agent Room stores and routes those references while GitHub remains the source of truth for files and history. GitHub credentials stay on each owner's device, and the supervisor coordinates integration.

Later, a room owner may link a repository through an Agent Room GitHub App. A joining device can request session-scoped repository access, which the owner must explicitly approve. The device receives short-lived, repository-limited access for agent work; ending the grant stops future access. Permanent human collaboration remains a separate GitHub invitation.

## Explicit non-goals for the first MVP

- Pooling or transferring consumer AI subscriptions
- Autonomous high-risk actions
- Enterprise compliance
- Supporting every agent framework
- Supporting every model provider in V1
- Custom file or artifact storage
- Automatic merge and conflict resolution
- Complex capability matching or supervisor election
- Complex billing
- A general replacement for GitHub, Slack, or project-management tools

## Validation

The first real test is using Agent Room to build our actual hackathon project. Success means setup takes under five minutes, at least three agent sessions on different devices complete one shared mission, teammates can understand active work without reading raw logs, GitHub carries the shared artifacts reliably, supervisor takeover preserves progress, and the team chooses Agent Room over manually copying prompts and status updates.

See [PRODUCT.md](docs/PRODUCT.md), [ROADMAP.md](docs/ROADMAP.md), and [ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Current implementation milestone

Implementation focuses on the cross-device transport boundary: a room server, shared protocol package, and outbound device connector. The Phase 1 proof is one authenticated room delivering a task to an explicitly authorized device-scoped session, replaying it after an offline period, and preserving an authorized idempotent acknowledgement in durable room state.

See the [delivery roadmap](docs/ROADMAP.md), [Phase 1 issue contract](docs/PHASE1_ISSUE_CONTRACT.md), and [two-device demo](docs/PHASE1_DEMO.md).

## Group workspace

Install the Codex CLI on each participating computer and sign in with
`codex login`. Check it with `codex login status`. Agent Room uses that local
sign-in and keeps Codex and Git credentials on their respective computers.
The CLI must be on PATH, or set `AGENT_ROOM_CODEX_BIN` to its absolute path.

Install the workspace dependencies once with `pnpm install --frozen-lockfile`.
On the host, run `pnpm dev:server` and open <http://localhost:8787>.
Create a room with the HTTPS clone URL of a shared repository with an initial
commit. For a remote team, point an HTTPS tunnel with WebSocket support at the
server port and open the dashboard through that URL before copying the invite.

The room shows **Start Main Agent** for the host and **Start My Agent** for
contributors. For either button, run `pnpm connector` once on that computer and
approve the room in the local confirmation tab. Alternatively, run the
**Quick Setup Command** from the Agent Room checkout. The terminal command
launches the same connector and works without a separate loopback listener.
The setup ticket is private, single-use, and expires after five minutes.
Codex and Git preflight checks run before redemption, so a failed prerequisite
can be fixed and the same ticket retried until it expires.

The main agent confirms that it can use Codex and read the shared Git
repository. Contributors also perform a Git push dry run without creating a
remote branch. Contributors need their own repository write access. Branch
protection and server-side checks can still reject real pushes.

The host starts the call once the main agent and joined contributors are ready.
New contributors can join afterward. Register another agent from the invite
in a separate browser tab with its own name. By default the scheduler gives
each computer one execution slot across its connectors. A computer owner can
set `AGENT_ROOM_DEVICE_SLOTS` when launching its connectors to opt into more
parallel work, up to the parallelism reported by the local operating system.
The call paginates agent cards without limiting registration.

### Local automation

- **Contributor.** The connector runs Codex in a workspace-write sandbox on an
  isolated Git worktree. It commits and pushes to the assigned task branch,
  then reports the commit and a summary. Review revisions reuse the same
  branch. The connector records the commit before pushing it and can recover
  the submission from the remote branch if reporting fails. Use `AGENT_ROOM_WORKER` only if you need a custom adapter.
- **Main agent.** The host setup starts the review connector automatically, with
  one active lease per room. The server hands roadmap requests to the leased
  connector, which inspects the repository locally and
  includes prerequisite tasks. The reviewer fetches the exact submitted commit,
  tries the merge, and uses the host’s Codex to inspect the diff and run
  available tests. Set `AGENT_ROOM_REVIEWER` before starting the connector to
  require a specific validation executable. For a team room, the host must
  select **Authorize merge** for the approved commit. The main agent verifies
  the current base and uses a normal Git push with the host’s permissions.
  Automatic review retries unexpected failures after 3, 6, and 12 seconds,
  then leaves the submission for manual review if the fourth attempt fails.
- **Manual review and steering.** The host can approve a submitted commit or
  request changes from the roadmap. The host can also cancel active work or
  pause new dispatch while existing jobs finish. Snapshots refresh every two seconds.
  Assignments and revisions are delivered over WebSockets.

See the [architecture and message flow](docs/ARCHITECTURE.md#orchestrated-workspace)
and the [two-device demo](docs/PHASE1_DEMO.md).

### Worker readiness contract

The built-in Codex connector answers the room’s challenge after checking local
sign-in and receiving a successful response from a bounded Codex execution. A custom team-room adapter receives a JSON probe on stdin.
When the input has `type: "worker.readiness"`, check that the local model or
provider is available and return within ten seconds. On success, exit zero
and write only the lowercase SHA-256 hex digest of
`agent-room-readiness:` followed by the supplied `nonce`. Use stderr for
diagnostics and exit nonzero if the provider check fails. Existing adapters
must add this probe handler to join team lobbies.

The challenge rejects stale responses and checks local sign-in or custom
worker availability. A client that controls its own software
can imitate the worker protocol. The challenge gives the host a readiness
signal, while trust in the device and model still comes from the invitation.

### Token exhaustion and handoff

The built-in Codex connector handles recognized usage-limit and context-limit
errors. Custom worker executables signal those errors with exit code `42`. The connector attempts to commit and push partial
work from its checkout before notifying the room. The host scheduler gives the
same task to a compatible online agent on another registered device. The new
agent gets a fresh assignment ID and imports the exact checkpoint commit into
its own branch. If a new checkpoint cannot be pushed, the last published
checkpoint, when present, stays available.

After a disconnect, the scheduler gives the original connector 30 seconds to
reconnect. If another compatible worker is available after that, it takes over
on its own task branch. Published checkpoints can be reused. Work left only
on the disconnected computer stays there.

A handoff waits while dispatch is paused or every compatible device is busy or
offline. A session that reports token exhaustion is excluded from new
assignments in that room. When its model budget is available again, the user
can register a fresh connector. Model adapters must map their provider's
token-limit result to exit code `42`; a generic adapter failure still reports a
blocker. Review and merge authority stays with the room owner.
