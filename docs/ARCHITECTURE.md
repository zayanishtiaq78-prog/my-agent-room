# Agent Room architecture

## First vertical slice

The first runnable milestone is intentionally smaller than the complete product:

1. A hosted control plane creates a room and owns its durable mission state.
2. Each teammate runs an outbound device connector on their own laptop.
3. A device joins with a short room code and receives a revocable device token.
4. The connector advertises its explicitly authorized agent sessions.
5. The server records heartbeats, connection changes, tasks, and acknowledgements as events.
6. An authenticated room owner assigns a task to one session.
7. The destination connector receives and acknowledges it in real time.
8. A reconnect replays unacknowledged tasks from server-owned state with stable IDs.

`task.acknowledged` means the authenticated destination connector wrote the task to its local durable inbox for the authorized session. It does not mean the session accepted, started, or completed the work. Delivery is at least once, so command IDs are stable and acknowledgement is idempotent.

This proves the network and ownership boundary before agent autonomy, supervisor planning, or a rich graph interface are added.

## Runtime topology

```text
Browser control room
        |
        | HTTPS / WebSocket
        v
Agent Room server ---------------- durable room event store
        |
        +------ outbound WebSocket ------ Device connector A
        |                                      |-- Codex session
        |                                      `-- Claude session
        |
        `------ outbound WebSocket ------ Device connector B
                                               `-- Codex session

GitHub remains the artifact and file layer.
```

The server coordinates tasks and transferable state. It never receives provider credentials and does not directly access local repositories. A connector executes only actions authorized by its device owner.

## Two-level hierarchy

Agent Room coordinates local teams rather than flattening every worker into one global swarm:

```text
Room supervisor
  -> frontend lead on device A -> local frontend workers
  -> backend lead on device B  -> local backend workers
  -> testing lead on device C  -> local testing workers
```

Cross-team events contain bounded task context, decisions, evidence, and Git references. Private raw conversations remain local by default.

## Authority model

Every consequential command has both a task owner and an approval scope:

- **Local:** commands, file changes, credentials, and retries on one device.
- **Team:** declaring a domain result ready for another team.
- **Room:** cross-team contract changes, merge readiness, budget changes, and supervisor promotion.
- **External:** deployment, publication, payment, or another irreversible action.

Decisions should resolve at the lowest safe scope. The room owner sees only escalations that cross ownership boundaries or policy limits.

## State model

The durable state is an append-only event history plus a current snapshot:

- room and mission
- members and devices
- agent sessions and capabilities
- tasks, dependencies, assignments, and status
- messages, decisions, approvals, and evidence
- Git repository, branch, commit, and pull-request references
- current supervisor and lease
- connection and recovery events

Every command has a unique ID so reconnects and retries can be processed idempotently. Session identity is scoped by device; a task destination is therefore a device/session pair rather than a room-global session ID.

## Initial technology choices

- TypeScript monorepo with pnpm
- Fastify HTTP server and WebSockets
- Zod schemas shared by server and connectors
- Serialized JSON persistence with collision-free temporary writes for the first two-device proof; Postgres after the protocol stabilizes
- React control room after transport and recovery work
- Codex CLI as the first runtime adapter
- GitHub as the only V1 artifact mechanism

## Session-scoped GitHub access

The room owner links a repository by installing the Agent Room GitHub App and explicitly granting that installation access to the selected repository. Joining a room never grants repository access by itself.

When a teammate joins:

1. Their device requests access to the room repository.
2. The room owner approves or denies the request.
3. Agent Room issues that approved device a short-lived GitHub App installation token scoped to the selected repository and minimum required permissions.
4. The local connector may clone, create a task branch, push commits, and open a pull request as the Agent Room app.
5. When the room or access grant ends, Agent Room stops issuing tokens and revokes the device grant.

This does not make the teammate's personal GitHub account a repository collaborator. If the owner wants permanent human access, they send a normal GitHub collaborator or organization invitation separately.

Temporary personal collaborator membership may be offered later as an explicit alternative, but it is not the default. Removing GitHub access cannot erase code that was already cloned to a teammate's device, so room owners must treat approval as real disclosure of the repository contents.

## Explicit first-slice exclusions

- automatic task decomposition
- automatic supervisor election
- rich graph visualization
- custom artifact storage
- universal runtime support
- cloud-scale queues or microservices
- billing

## Compatibility direction

Cotal is the closest existing coordination standard and may become an adapter or transport option. The first slice keeps Agent Room's protocol small and product-specific while preserving clean boundaries for future Cotal, BoringOS, and other local orchestrator integrations.
