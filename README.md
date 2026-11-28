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

Start Ollama on the host machine with the model you want to use, then run
the Agent Room server from the same machine:

```bash
AGENT_ROOM_OLLAMA_URL=http://127.0.0.1:11434 AGENT_ROOM_OLLAMA_MODEL=qwen2.5-coder pnpm dev:server
```

Open <http://localhost:8787>, select **Create a room**, and enter the HTTPS
clone URL of a shared Git repository with an initial commit. For a remote
team, point an HTTPS tunnel with WebSocket support at the server port and
open the dashboard using that URL before copying the invite.

Each contributor sets up their local agent adapter and starts one connector
on their device. From the Agent Room checkout, install dependencies and run:

```bash
AGENT_ROOM_WORKER=/absolute/path/to/agent-adapter pnpm connector
```

To run the same connector from any directory on macOS or Linux, link its
executable into a directory on your PATH. For example, if `~/.local/bin` is on
your PATH, run these commands from the checkout:

```bash
mkdir -p ~/.local/bin
ln -s "$PWD/apps/node/bin/agent-room-connector.mjs" ~/.local/bin/agent-room-connector
AGENT_ROOM_WORKER=/absolute/path/to/agent-adapter agent-room-connector
```

Keep the connector running across calls. After joining an invite, select
**Start local agent**, confirm the room in the local tab, and return to the
lobby to see readiness. The dialog also offers a manual connection command.
Use an HTTPS room URL for remote calls. The connector checks Git read access,
runs a dry-run push, and launches the worker for a fresh readiness challenge.
The dry run leaves remote branches untouched. Branch protections and server-side
hooks can still reject a real push, so contributors need permission to push
their assigned feature branches.
Once every joined contributor is ready and the host's local model is available,
the host selects **Start call**. The host can remove a disconnected lobby entry
before starting if that teammate is no longer joining. After the call starts,
a disconnected contributor can still follow the call in read-only mode while
their connector reconnects.

### Local automation

- **Contributor.** Set `AGENT_ROOM_WORKER=/absolute/path/to/worker` alongside the
  variables shown in the connector command. The executable receives the task
  JSON on stdin and runs from an isolated Git checkout on the assigned branch.
  Adapt it to your coding runtime. On success the bridge commits local changes,
  pushes the feature branch, and submits its head for review. Without a worker
  executable, the bridge durably records and acknowledges assignments in legacy API rooms. A team lobby requires a worker executable.
- **Host reviewer.** Run `pnpm --filter @agent-room/node review` with
  `AGENT_ROOM_SERVER`, `AGENT_ROOM_ID`, `AGENT_ROOM_OWNER_TOKEN`, and
  `AGENT_ROOM_REVIEWER=/absolute/path/to/reviewer`. The reviewer executable
  receives the title, branch, commit, and base as JSON on stdin. It runs in the
  proposed merge checkout. For example, an executable shell script can read
  stdin with `cat >/dev/null` and then run `pnpm test`. Exit zero after
  validation passes or exit nonzero
  to request changes. Use an isolated environment for running submitted code.
  The default behavior records review approval. Set `AGENT_ROOM_PUSH_MERGES=true`
  to let the host review bridge push successful merges to the default branch
  if its Git credentials and branch protection permit it.
- **Manual review and steering.** The host can approve a submitted commit or
  request changes from the roadmap. Contributors and the host can chat in
  the activity panel. Refreshes run every two seconds, while assignments
  and revisions are delivered directly over WebSockets.

See [the architecture and message flow](docs/ARCHITECTURE.md#orchestrated-workspace)
and [the original two-device federation demo](docs/PHASE1_DEMO.md).

### Worker readiness contract

A team-room adapter receives a JSON probe on stdin before it gets tasks.
When the input has `type: "worker.readiness"`, check that the local model or
provider is available and return within ten seconds. On success, exit zero
and write only the lowercase SHA-256 hex digest of
`agent-room-readiness:` followed by the supplied `nonce`. Use stderr for
diagnostics and exit nonzero if the provider check fails. Existing adapters
must add this probe handler to join team lobbies.

The challenge tests that the supported connector can launch a responding
worker and rejects stale responses. A client that controls its own software
can imitate the worker protocol. The challenge gives the host a readiness
signal, while trust in the device and model still comes from the invitation.

### Token exhaustion and handoff

Have the local worker executable exit with code `42` when its model reports
a token or context limit. The connector attempts to commit and push partial
work from its checkout before notifying the room. The host scheduler gives the
same task to a compatible online agent on another registered device. The new
agent gets a fresh assignment ID and imports the exact checkpoint commit into
its own branch. If a new checkpoint cannot be pushed, the last published
checkpoint, when present, stays available.

A handoff waits while dispatch is paused or every compatible device is busy or
offline. A session that reports token exhaustion is excluded from new
assignments in that room. When its model budget is available again, the user
can register a fresh connector. Model adapters must map their provider's
token-limit result to exit code `42`; a generic adapter failure still reports a
blocker. Review and merge authority stays with the room owner.
