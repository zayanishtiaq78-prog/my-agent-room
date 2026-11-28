# Agent Room delivery roadmap

Agent Room proves remote federation before adding a dashboard, agent execution, supervisor failover, payments, Postgres, or custom artifact storage. GitHub is the MVP artifact store. Each subphase has a separately observable deliverable and must pass its approval gate before delivery authority advances beyond local edits and verification.

## Phase 0 — trustworthy baseline

### 0.1 Provenance

- **Deliverable:** a fresh clone of `origin/main` with the remote URL and commit recorded.
- **Acceptance:** local `main` equals `origin/main` and `git status` is clean before branching.
- **Historical evidence:** baseline commit `3344d6bd1bb74b866a667be869dae4af64a3cc2b` from the original upstream checkout.
- **Current source:** [my-agent-room](https://github.com/zayanishtiaq78-prog/my-agent-room).
- **Excludes:** reuse, modification, or cleanup of any other checkout.
- **Gate:** provenance is reviewed before dependencies or source files change.

### 0.2 Toolchain isolation

- **Deliverable:** the repository-declared pnpm version runs without a global pnpm installation.
- **Acceptance:** pnpm `10.28.2` is invoked through npm with its cache under `/private/tmp`.
- **Evidence:** dependency installation reports pnpm `10.28.2` and workspace scope.
- **Excludes:** global installs and restricted macOS cache/home paths.
- **Gate:** isolated install succeeds before baseline gates run.

### 0.3 Baseline gates

- **Deliverable:** classified results for install, test, typecheck, and build on the unmodified source.
- **Acceptance:** every failure is attributed to product code, repository configuration, or environment.
- **Evidence:** install succeeds; test fails because the server has no tests; typecheck/build fail at `apps/server/src/index.ts:23` because an unknown error is not narrowed.
- **Excludes:** treating an unrun or failed command as passing.
- **Gate:** results are recorded before implementation.

### 0.4 Delivery contract

- **Deliverable:** [`PHASE1_ISSUE_CONTRACT.md`](PHASE1_ISSUE_CONTRACT.md).
- **Acceptance:** expected behavior, edit boundary, branch, verification, and stop conditions are explicit.
- **Evidence:** contract reviewed against the architecture and locked MVP defaults.
- **Excludes:** dashboard, real agent invocation, supervisor failover, Postgres, and non-GitHub artifact storage.
- **Gate:** contract is written before Phase 1 source changes.

## Phase 1 — two-device federation transport proof

### 1.1 Device-scoped identity

- **Deliverable:** task destinations contain both device and session identity.
- **Acceptance:** duplicate session IDs on different devices remain unambiguous; unknown device/session pairs are rejected.
- **Evidence:** protocol and store tests cover valid and denied pairs.
- **Excludes:** users, roles, and general capability matching.
- **Gate:** focused tests pass before live delivery work.

### 1.2 Live targeted delivery

- **Deliverable:** two authenticated WebSocket connectors receive welcomes and only Device B receives its task.
- **Acceptance:** owner-authenticated HTTP submission routes one command to the intended connected device.
- **Evidence:** automated two-device integration test.
- **Excludes:** invoking Codex, Claude, or any local worker.
- **Gate:** live delivery test passes before offline replay work.

### 1.3 Offline durability and reconnect replay

- **Deliverable:** an offline Device B task persists and replays after authentication.
- **Acceptance:** replay preserves task and command IDs and targets only Device B.
- **Evidence:** reconnect integration assertion plus persisted snapshot assertion.
- **Excludes:** generalized queues, ordering policies beyond stable pending-task replay, and Postgres.
- **Gate:** offline/reconnect test passes before acknowledgement authorization.

### 1.4 Acknowledgement authorization

- **Deliverable:** acknowledgement is validated against authenticated device, command, task, and session.
- **Acceptance:** mismatched and cross-device acknowledgements are rejected without state change.
- **Evidence:** store and WebSocket integration denial tests.
- **Excludes:** task acceptance or work completion semantics; acknowledgement means durable connector receipt only.
- **Gate:** authorization tests pass before idempotency work.

### 1.5 Idempotency

- **Deliverable:** retries share stable IDs and acknowledgement is idempotent.
- **Acceptance:** duplicate delivery/acknowledgement yields one durable transition and one acknowledgement event.
- **Evidence:** duplicate acknowledgement test and event-count assertion.
- **Excludes:** exactly-once network delivery.
- **Gate:** idempotency tests pass before restart recovery.

### 1.6 Restart recovery

- **Deliverable:** acknowledged state reloads without replay and stored devices initialize offline.
- **Acceptance:** restarting the server preserves acknowledgement and does not mistake prior presence for a live connection.
- **Evidence:** restart integration test.
- **Excludes:** supervisor/session takeover.
- **Gate:** restart test passes before persistence hardening.

### 1.7 Safe JSON persistence

- **Deliverable:** serialized mutations and collision-free temporary writes.
- **Acceptance:** overlapping connector mutations do not lose state or contend for one fixed temporary path.
- **Evidence:** concurrent mutation test and successful JSON reload.
- **Excludes:** database migration, distributed locks, and multi-server writes.
- **Gate:** concurrency test passes before final evidence.

### 1.8 Evidence/demo

- **Deliverable:** automated two-device integration coverage and an under-five-minute manual demo.
- **Acceptance:** focused and broad gates pass sequentially; demo uses two connector processes and Device A's owner token over HTTP.
- **Evidence:** test output, build/typecheck output, full diff review, and [`PHASE1_DEMO.md`](PHASE1_DEMO.md).
- **Excludes:** polished UI and production deployment.
- **Gate:** stop for Medhansh's explicit authorization before commit, push, PR, or merge.

## Phase 2 — task lifecycle and lineage (documented only)

1. Define assigned, accepted, running, blocked, completed, failed, and cancelled states.
2. Add dependencies and readiness rules.
3. Add structured results, evidence, artifact references, and provenance.
4. Add agent-to-agent handoffs and upstream/downstream notifications.
5. Define retry, timeout, cancellation, and duplicate-command behavior.
6. Expose queryable lineage from mission goal to every task, event, result, and owner.

## Phase 3 — multi-owner approvals (documented only)

1. Define users, devices, sessions, roles, and authority scopes.
2. Add local-owner policies for work on each device.
3. Add cross-team integration, testing, and deployment gates.
4. Escalate blocked, risky, irreversible, or secret-requiring actions to humans.
5. Preserve an auditable decision trail without exposing credentials.

## Phase 4 — supervisor resilience (documented only)

1. Persist mission intent, task graph, decisions, and coordination state independently of the supervisor.
2. Add supervisor leases and heartbeats.
3. Detect supervisor, session, and device loss.
4. Elect or explicitly promote a replacement.
5. Rehydrate the replacement with durable context and pending decisions.
6. Prevent split-brain supervision and stale commands.
7. Pass the hero demo: kill the supervisor and continue without state loss.

## Phase 5 — minimal control room and GitHub workflow (documented only)

1. Add room creation/join, device list, and session presence.
2. Show a live task/dependency graph.
3. Visualize information flow and lineage.
4. Add an approval and escalation inbox.
5. Store GitHub artifact, branch, commit, and PR references while GitHub remains the file store.
6. Later, add consented session-scoped GitHub App tokens instead of temporary human membership.
7. Add demo polish, onboarding, observability, and a security review.
