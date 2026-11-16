# Phase 1 issue contract: two-device federation transport

## Goal

Prove that two separately authenticated connector processes can join one room, that the room owner can submit a task over HTTP to an authorized device-scoped session, and that receipt is durably, securely, and idempotently acknowledged across disconnects and server restarts.

## Expected behavior

- A destination is the pair `(deviceId, sessionId)`; session IDs are only unique within a device.
- Delivery is at least once with stable `taskId` and `commandId`.
- `task.acknowledged` means the authorized destination connector wrote the task to its local durable inbox, not that work started or completed.
- Pending tasks survive offline periods and replay when the destination reconnects.
- The server accepts acknowledgement only when authenticated device, command, task, and session all match.
- Duplicate acknowledgement creates one state transition and one acknowledgement event.
- Restarted devices begin offline; acknowledged tasks are not replayed.
- JSON mutations are serialized and persisted through collision-free temporary files.

## Baseline evidence

- Fresh `origin/main` at `3344d6bd1bb74b866a667be869dae4af64a3cc2b`.
- Dependency installation succeeds with pnpm `10.28.2` through an npm-managed temporary cache.
- Baseline `pnpm test` fails because `@agent-room/server` has no test files.
- Baseline `pnpm typecheck` and `pnpm build` fail on unsafe narrowing of Fastify's unknown error value.

## Owning boundary and edit boundary

The protocol owns wire identity, the store owns authorization/durability/idempotency, the server owns authenticated routing/replay, and the connector owns receipt acknowledgement. Changes are limited to protocol, server/store, connector-facing configuration or behavior, their tests, package metadata/lockfile, and Phase 0/1 documentation.

Branch: `phase1/two-device-federation`.

## Verification plan

1. Protocol tests for device-scoped destination and acknowledgement shapes.
2. Store tests for authorization, idempotency, restart recovery, and concurrent persistence.
3. Server integration test with two real WebSocket clients and HTTP owner submission covering live targeting, offline replay, cross-device denial, duplicate acknowledgement, and restart behavior.
4. Sequential repository `test`, `typecheck`, and `build` gates.
5. Full diff and secret/log review.

## Stop conditions

Stop instead of widening scope if the slice requires a database, public deployment, real agent execution, generalized orchestration, supervisor failover, dashboard work, or an unapproved protocol direction beyond the locked defaults. Stop after local verification for explicit authorization before commit, push, PR, or merge.
