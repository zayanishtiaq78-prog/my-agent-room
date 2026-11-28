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

export function githubRepository(value) {
  const url = new URL(value);
  if (url.origin !== "https://github.com" || url.username || url.password || url.search || url.hash
      || !/^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname)) {
    throw new Error("Ask the host to use an HTTPS GitHub repository URL.");
  }
  return url.href;
}

export async function setupRequest({ server, ticket }, action, fetcher = fetch) {
  const reply = await fetcher(new URL(`/api/setup/${action}`, server), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket }),
  });
  const body = await reply.json();
  if (!reply.ok) throw new Error(body.message ?? "Open a fresh launch link from your room.");
  return body;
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
