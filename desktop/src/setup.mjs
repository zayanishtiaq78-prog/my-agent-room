import { githubRepository } from "../../packages/protocol/src/index.ts";
import { requestRoomJson } from "../../packages/protocol/src/http.mjs";

export function parseLaunchLink(link) {
  const url = new URL(link);
  if (url.protocol !== "agentroom:" || url.hostname !== "connect" || url.pathname
      || url.username || url.password || url.port || url.hash
      || [...url.searchParams.keys()].sort().join(",") !== "server,ticket") {
    throw new Error("Open a fresh launch link from your Agent Room lobby.");
  }
  const server = url.searchParams.get("server");
  const ticket = url.searchParams.get("ticket");
  const origin = new URL(server);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  if (origin.origin !== server || (origin.protocol !== "https:" && !(local && origin.protocol === "http:"))
      || !/^[A-Za-z0-9_-]{43}$/.test(ticket ?? "")) {
    throw new Error("The room link is invalid. Open a fresh link from your lobby.");
  }
  return { server, ticket };
}

export { githubRepository };

export function setupRequest({ server, ticket }, action, fetcher = fetch) {
  return requestRoomJson(new URL(`/api/setup/${action}`, server), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket }),
  }, fetcher);
}

export async function connectApprovedRoom(setup, { repository, preflight, redeem, connect }) {
  await preflight();
  const account = await redeem(setup);
  const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (!id.test(account.roomId) || (account.deviceId !== undefined && !id.test(account.deviceId))
      || typeof account.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(account.token)) {
    throw new Error("The room returned invalid connection details.");
  }
  if (githubRepository(account.repository) !== repository) throw new Error("The room repository changed. Approve a fresh launch link.");
  await connect({ repository, server: setup.server, roomId: account.roomId, deviceId: account.deviceId, token: account.token });
}
