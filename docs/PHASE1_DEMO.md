# Phase 1 two-device demo

This is a developer transport smoke test. For regular onboarding, use the
[desktop installation guide](../README.md#group-workspace).

This demo uses two connector processes as separate devices. Device A also holds the room owner token and submits work over HTTP. Each connector writes assignments to its device-specific local inbox before acknowledging durable receipt; it does not invoke a coding agent or claim work completion.

## One-time setup

From the repository root:

```sh
export npm_config_cache=/private/tmp/agent-room-npm-cache
npm exec --yes --package=pnpm@10.28.2 -- pnpm install --frozen-lockfile
```

The commands below assume `jq` is available and use `http://127.0.0.1:8787`.

## 1. Start the server

```sh
export npm_config_cache=/private/tmp/agent-room-npm-cache
export AGENT_ROOM_DATA=/private/tmp/agent-room-demo/state.json
npm exec --yes --package=pnpm@10.28.2 -- pnpm dev:server
```

## 2. Create the room and register two devices

In another terminal:

```sh
SERVER=http://127.0.0.1:8787
ROOM=$(curl -fsS -X POST "$SERVER/api/rooms" -H 'content-type: application/json' \
  -d '{"goal":"Prove two-device federation","ownerName":"Device A owner"}')
ROOM_ID=$(echo "$ROOM" | jq -r .roomId)
JOIN_CODE=$(echo "$ROOM" | jq -r .joinCode)
ADMIN_TOKEN=$(echo "$ROOM" | jq -r .adminToken)

DEVICE_A=$(curl -fsS -X POST "$SERVER/api/rooms/$ROOM_ID/devices" -H 'content-type: application/json' \
  -d "{\"joinCode\":\"$JOIN_CODE\",\"name\":\"Device A\",\"ownerName\":\"Owner A\",\"sessions\":[{\"id\":\"lead\",\"name\":\"Lead\",\"role\":\"lead\",\"runtime\":\"codex\"}]}")
DEVICE_B=$(curl -fsS -X POST "$SERVER/api/rooms/$ROOM_ID/devices" -H 'content-type: application/json' \
  -d "{\"joinCode\":\"$JOIN_CODE\",\"name\":\"Device B\",\"ownerName\":\"Owner B\",\"sessions\":[{\"id\":\"lead\",\"name\":\"Lead\",\"role\":\"lead\",\"runtime\":\"codex\"}]}")

DEVICE_A_ID=$(echo "$DEVICE_A" | jq -r .deviceId)
DEVICE_A_TOKEN=$(echo "$DEVICE_A" | jq -r .deviceToken)
DEVICE_B_ID=$(echo "$DEVICE_B" | jq -r .deviceId)
DEVICE_B_TOKEN=$(echo "$DEVICE_B" | jq -r .deviceToken)
```

## 3. Start both connectors

Run Device A in a third terminal:

```sh
AGENT_ROOM_SERVER="$SERVER" AGENT_ROOM_ID="$ROOM_ID" \
AGENT_ROOM_DEVICE_ID="$DEVICE_A_ID" AGENT_ROOM_DEVICE_TOKEN="$DEVICE_A_TOKEN" \
AGENT_ROOM_INBOX=/private/tmp/agent-room-demo/device-a-inbox.json \
npm exec --yes --package=pnpm@10.28.2 -- pnpm dev:node
```

Run Device B in a fourth terminal with the same command but the Device B ID and token, and use `AGENT_ROOM_INBOX=/private/tmp/agent-room-demo/device-b-inbox.json`. Both print a welcome. Export the variables again in each terminal if they are not shared by the shell.

## 4. Submit targeted work from Device A's owner

```sh
curl -fsS -X POST "$SERVER/api/rooms/$ROOM_ID/tasks" \
  -H 'content-type: application/json' -H "authorization: Bearer $ADMIN_TOKEN" \
  -d "{\"title\":\"Federated task\",\"description\":\"Receipt proof only\",\"targetDeviceId\":\"$DEVICE_B_ID\",\"targetSessionId\":\"lead\"}" | jq
```

Only Device B prints the assignment. Its connector immediately sends `task.acknowledged`. Confirm the durable state:

```sh
curl -fsS "$SERVER/api/rooms/$ROOM_ID" -H "authorization: Bearer $ADMIN_TOKEN" \
  | jq '{devices, tasks, acknowledgementEvents: [.events[] | select(.type == "task.acknowledged")]}'
```

## 5. Optional offline/restart proof

Stop Device B, submit another task, and restart Device B. The same task and command IDs replay, then acknowledge once. Restart the server with the same `AGENT_ROOM_DATA`: devices initially appear offline, acknowledged work remains acknowledged, and it is not replayed on reconnect.

Expected elapsed time after setup: under five minutes.

## Orchestrated workspace verification

A local smoke run used two connector processes with different capabilities and
a temporary bare Git repository. The host approved a three-task roadmap. The
connectors pushed to two distinct feature branches. The reviewer rejected one
submission, the connector received the revision on the same branch, and the
reviewer merged all three tasks after validation. The run used fixture
executables for the workers and reviewer.

A second smoke run simulated token exhaustion with two local connector
processes. The first adapter wrote a partial file and exited with code 42.
The second imported the first device's checkpoint on its own branch, passed
a review revision, and continued through the remaining backlog. The host
reviewer merged the checkpoint file and final changes into the temporary
repository's default branch.

A browser smoke run covered the team lobby with two local connector processes
using separate installation IDs. The host created a room with a Git URL,
and two contributor tabs joined through the invite. Chrome showed the call
only after both connectors checked the fixture repository and the host
started the call. The live grid showed one host orchestrator and two
contributor agents. The run used a loopback model fixture.

A follow-up Chrome smoke run used two local connectors to complete the worker
challenge and Git push dry run against a temporary repository. The dry run
created zero remote branches. After one connector stopped, its browser stayed
in the call with chat disabled. Restarting the connector restored chat after
it answered a fresh challenge.

A follow-up Chrome run used the host's quick setup command and approved two
contributor connectors through the loopback confirmation page. Simulated
Codex executions completed independent tasks on distinct worktrees and
branches. One submission failed a fixture test, was revised, and passed.
The default branch changed only after the host authorized that exact commit.
The run used a temporary Git remote. The integration suite also covers
host loopback setup, contributor terminal setup, and disconnect reassignment.

The connector regression run used two simulated contributors and a room
server without a Codex executable. The host connector drafted the roadmap
and the contributors submitted separate branches. After both connectors
stopped, the call stayed visible in read-only mode. Restarting one connector
restored chat without rejoining the lobby. A separate run confirmed the
bounded readiness probe with the signed-in Codex CLI.

The packaged Apple silicon helper was opened with a room link and local
fixture accounts. The helper displayed the selected repository before
approval. Approving started the bundled worker, completed Git preflight
against a temporary repository, and changed the room’s WebSocket status to
Ready. The Windows x64 ZIP was built and passed archive integrity checks.
