# Using BoringOS to build Agent Room

BoringOS is a local work orchestrator, not the Agent Room product. In this repository it is used as a temporary builder team: one agent plans, one agent writes code, and one agent reviews the result.

## Local setup

The evaluation copy lives at `/Users/medhanshnarang/BoringOS-AgentRoom`. Its launcher:

- selects the `chatgpt` runtime;
- invokes the locally authenticated Codex CLI;
- points the coding runtime at `/Users/medhanshnarang/Documents/Codex/agent-room`.

Start it with:

```bash
cd ~
~/BoringOS-AgentRoom/start-boringos.command
```

Keep the Terminal window open and visit <http://localhost:5174>.

## First team

Create only these agents initially:

1. **Agent Room Architect** — CTO persona. Turns the milestone into a small technical task and reviews boundaries.
2. **Transport Engineer** — Engineer persona, reporting to the architect. This is the only agent allowed to edit the repository.
3. **Federation Tester** — QA persona, reporting to the architect. Reviews and tests but does not implement features.

Run only one repository-writing agent at a time. The current bridge points Codex directly at the repository; task-scoped Git worktrees are not wired yet.

## First build task

Assign this task to **Transport Engineer** and select **Wake the agent now**:

> Build and verify the smallest two-device Agent Room transport demo in this repository. Start by reading README.md, docs/ARCHITECTURE.md, and the existing server, node, protocol, and tests. Preserve the locked MVP scope. Add an automated integration test that creates a room, registers two simulated devices, connects both connectors, assigns one task to a chosen session, observes its acknowledgement, disconnects and reconnects that device, and confirms the server snapshot preserves the acknowledgement and current device state. Make only the minimum implementation changes needed. Do not add a dashboard, database, automatic supervisor, artifact storage, billing, or deployment. Run typecheck and tests. At the end report changed files, commands run, test results, remaining blockers, and the recommended next task. Do not push or merge.

After the engineer finishes, assign the result to **Federation Tester**:

> Review the current Agent Room changes against docs/ARCHITECTURE.md. Run the tests yourself. Focus on authentication, duplicate delivery, reconnect behavior, durable acknowledgement state, and accidental scope expansion. Do not change code. Report concrete failures and the smallest repairs required.

## Safety boundary

- BoringOS may edit only the Agent Room repository named above.
- GitHub remains the artifact and history layer.
- Do not give agents deployment credentials, payment credentials, or unrelated filesystem access.
- Review `git diff` before committing or pushing any agent-produced change.

