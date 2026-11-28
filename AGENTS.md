# Repository Guidelines

## Project Structure

Agent Room is a TypeScript pnpm workspace. The Fastify server in `apps/server/src/` handles HTTP routes, WebSocket connections, and persisted room state. The device connector in `apps/node/src/` connects over WebSocket and records task receipts in a local inbox. Shared message schemas and types live in `packages/protocol/src/`. Tests sit alongside the source. See `docs/ARCHITECTURE.md` for component boundaries and `docs/PHASE1_DEMO.md` for the two-device workflow.

## Build, Test, and Development

Run these commands from the repository root with pnpm 10.28.2, as pinned in `package.json`.

- `pnpm install --frozen-lockfile` installs workspace dependencies.
- `pnpm dev:server` starts the server in watch mode.
- `pnpm dev:node` runs a device connector. Register a device and set its connection variables using the Phase 1 demo steps.
- `pnpm build` compiles all workspace packages.
- `pnpm typecheck` checks TypeScript across the workspace without emitting files.
- `pnpm test` runs all workspace test suites.

## Coding Style

Follow the surrounding TypeScript style. Use two-space indentation, double quotes, camelCase for functions and variables, PascalCase for types and classes, and kebab-case for multiword filenames such as `receipt-store.ts`. Use `.js` extensions for relative ESM imports and put shared message validation in the protocol package using Zod. Follow the strict compiler settings in `tsconfig.base.json`.

## Testing

Use Vitest and place unit tests in neighboring `*.test.ts` files. Follow `server.integration.test.ts` for tests that exercise HTTP and WebSocket behavior together. Run a single package with a command such as `pnpm --filter @agent-room/server test`. The workspace scripts specify no coverage threshold.

## Commits and Pull Requests

Use short, imperative subjects. Recent commits use prefixes such as `feat:` and `docs:`. Summarize the change and its validation in the pull request, and link the issue when one exists. For federation changes, record the outcome of the two-device demo. Keep credentials, room tokens, and local state out of commits.
