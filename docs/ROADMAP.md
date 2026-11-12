# Validation and MVP roadmap

## Phase 0 — Understand the workflow

- Observe how our hackathon team currently coordinates AI tools.
- Record failure points: duplicated work, lost context, conflicting edits, unavailable teammates, and token limits.
- Inventory the actual devices, agents, providers, and permissions involved.
- Define one end-to-end demo mission.

## Phase 1 — Protocol prototype

- Define Agent Card, Mission, Task, Event, Artifact, and Handoff schemas.
- Test them manually with three teammates before building orchestration.
- Select one agent environment and the narrowest supported connection method used by our team.
- Define the Git handoff fields: repository, branch, commit or pull request, changed files, test status, and blockers.

## Phase 2 — Internal MVP

- Mission creation and join code
- Three connected agent sessions across devices, with multiple sessions allowed on one device
- Shared task graph
- Structured task/result exchange
- Triggering of pre-authorized remote sessions
- Basic live task and information-flow view
- Persistent state
- Supervisor handoff after disconnection
- GitHub references as the only artifact mechanism
- Basic activity and disconnection visibility

Explicitly deferred from the internal MVP: custom artifact storage or previews, automatic merging, universal framework or provider support, sophisticated skill matching, complex budgets, and fully autonomous supervisor election.

## Phase 3 — Use during the hackathon

- Use Agent Room as the internal coordination tool while building the actual hackathon submission.
- Measure setup time, duplicated work, task completion, failures, manual interventions, and whether the team reuses it.
- Interview every teammate after the event.

## Phase 4 — Sellable pilot

- Fix the highest-severity internal failures.
- Add onboarding, permissions, exports, and basic reliability.
- Recruit three external hackathon or developer teams.
- Charge only after repeat usage demonstrates value.

## Provisional timeline

The ambition is a sellable pilot within one to two weeks, but scope is controlled by the internal trial. A polished dashboard without reliable coordination does not count as an MVP.
