# Contributing

## Setup

```bash
corepack enable        # or: npm i -g pnpm@10.28.2
pnpm install
pnpm typecheck && pnpm test
```

Node 24 is what CI uses.

## Workflow

- Work on a branch, never directly on `main`. Name it `feat/...`, `fix/...`, `docs/...` or `chore/...`.
- Keep a pull request to one change. Say what changed and why, and how you checked it.
- `pnpm typecheck`, `pnpm test` and `pnpm build` must pass. CI runs all three on every pull request.
- Agents follow the same rules as people: one task branch per task, and the PR carries the evidence (commit, changed files, test status).

## Never commit

- Owner tokens, device tokens, connector commands, GitHub or SSH credentials, `.env` files.
- The `data/` directory the room server writes at runtime.

## Where things live

See the layout in the [README](README.md#repository-layout) and the design notes in [docs/](docs/).
