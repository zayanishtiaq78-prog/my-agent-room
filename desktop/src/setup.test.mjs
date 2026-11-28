import assert from "node:assert/strict";
import { test } from "node:test";
import { accountEnvironment, deviceCode, gitEnvironment } from "./accounts.mjs";
import { connectApprovedRoom, githubRepository, parseLaunchLink, setupRequest } from "./setup.mjs";

const server = "https://rooms.example.test";
const repository = "https://github.com/team/project.git";
const ticket = "a".repeat(43);
const makeLink = (origin = server) => `agentroom://connect?${new URLSearchParams({ server: origin, ticket })}`;
const setup = parseLaunchLink(makeLink());

test("accepts only credential-free room origins and single-use deep links", () => {
  assert.deepEqual(setup, { server, ticket });
  assert.equal(parseLaunchLink(makeLink("http://127.0.0.1:8787")).server, "http://127.0.0.1:8787");
  for (const link of [
    makeLink("http://rooms.example.test"), makeLink("https://rooms.example.test/path"),
    makeLink("https://user:secret@rooms.example.test"), `${makeLink()}&ticket=${ticket}`,
    `${makeLink()}#extra`, makeLink().replace("agentroom:", "https:"),
  ]) assert.throws(() => parseLaunchLink(link));
});

test("only accepts exact HTTPS GitHub repository links", () => {
  assert.equal(githubRepository(repository), repository);
  for (const url of ["https://github.com.example.test/team/repo", "https://github.com/team/repo/issues",
    "https://token@github.com/team/repo", "file:///tmp/agent-room", "https://github.com/team/repo?token=secret"]) {
    assert.throws(() => githubRepository(url));
  }
});

test("inspects with a private POST body and rejects redirects", async () => {
  const response = await setupRequest(setup, "inspect", async (url, options) => {
    assert.equal(url.href, `${server}/api/setup/inspect`);
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), { ticket });
    return Response.json({ repository, contributor: true });
  });
  assert.deepEqual(response, { repository, contributor: true });
});

test("failed preflight preserves the ticket and approval binds the selected repository", async () => {
  const events = [];
  const account = {
    roomId: "de067249-ee6f-4d13-8b0e-ad5f4073cea4",
    deviceId: "e09f2d5a-5b25-4e8a-8243-819adaeab8bb",
    token: "b".repeat(43),
    repository,
  };
  const options = {
    repository,
    async preflight() { events.push("preflight"); },
    async redeem() { events.push("redeem"); return account; },
    async connect(config) { events.push("connect"); assert.deepEqual(config, { server, ...account }); },
  };
  await assert.rejects(connectApprovedRoom(setup, { ...options, preflight: async () => { throw new Error("offline"); } }));
  assert.deepEqual(events, []);
  await assert.rejects(connectApprovedRoom(setup, {
    ...options, redeem: async () => ({ ...account, repository: "https://github.com/team/other.git" }),
  }), /repository changed/);
  assert.deepEqual(events, ["preflight"]);
  events.length = 0;
  await connectApprovedRoom(setup, options);
  assert.deepEqual(events, ["preflight", "redeem", "connect"]);
});

test("Git uses the local GitHub account without copying tokens or modifying global settings", () => {
  const env = accountEnvironment({ Path: "System", GH_TOKEN: "token", Github_Token: "token", AGENT_ROOM_WORKER: "override" },
    ["bundled-gh", "bundled-git"], "win32");
  assert.deepEqual(env, { Path: "bundled-gh;bundled-git;System" });
  const git = gitEnvironment({ ...env, GIT_CONFIG_KEY_2: "user.signingKey", GIT_WORK_TREE: "/some-other-repo" }, { login: "contributor", id: 123 });
  assert.equal(git.GIT_CONFIG_KEY_2, undefined);
  assert.equal(git.GIT_WORK_TREE, undefined);
  assert.equal(git.GIT_CONFIG_VALUE_1, "!gh auth git-credential");
  assert.equal(git.GIT_AUTHOR_EMAIL, "123+contributor@users.noreply.github.com");
  assert.equal(git.GIT_TERMINAL_PROMPT, "0");
  assert.equal(deviceCode("Copy code ABC1-DEF2 to continue"), "ABC1-DEF2");
});
