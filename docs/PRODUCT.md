# Product brief

## Working category

Distributed multi-agent collaboration / multiplayer agent infrastructure.

## Distinction

Existing orchestration frameworks generally assume one developer or organization controls every agent. Agent Room focuses on **federated ownership**: different people contribute agents from different devices, accounts, providers, and permission boundaries to one mission.

## Core entities

- **Mission Room:** shared objective, constraints, members, tasks, and artifacts.
- **Agent Card:** identity, owner, device, skills, provider, tools, permissions, availability, and budget.
- **Task:** bounded assignment with dependencies, owner, status, evidence, and result.
- **Supervisor:** replaceable coordinator that plans, assigns, and verifies work using externally stored mission state.
- **Event:** append-only record of material delegation, decision, artifact, approval, or failure.

## Important product principles

1. Mission state belongs to the room, not one model's context window.
2. Credentials stay with the person or organization that owns them.
3. Agents exchange structured task packets, summaries, evidence, and artifacts.
4. Humans can inspect, interrupt, approve, and reassign work.
5. A supervisor is a renewable role, not a permanent agent identity.
6. The interface explains what is happening without exposing private reasoning.
7. For V1, GitHub is the artifact and file layer; Agent Room stores only task context, communication, status, and Git references.

## Locked V1 workflow

1. Teammates join a Mission Room from their own devices.
2. Each device exposes one or more explicitly authorized agent sessions.
3. One session acts as supervisor and divides the shared goal into bounded tasks.
4. The supervisor triggers workers and sends only the context relevant to each task.
5. Workers return structured results and Git branch, commit, or pull-request references.
6. The room shows task ownership and material information flow across people, devices, and sessions.
7. When the supervisor disappears, another connected agent takes over using durable room state.

V1 is built for our own team to use while producing the hackathon submission. It is not itself scoped as the hackathon submission or as a polished commercial product.

## Open validation questions

- Which agents do hackathon teams actually want to connect first?
- Can a common task/result protocol work across those agents?
- Is automatic delegation useful, or do teams initially prefer manual assignment?
- Which information must remain private to each device?
- Does the live graph improve coordination enough to justify another tool?
- Should pricing be based on workspaces, active missions, events, or runtime?
