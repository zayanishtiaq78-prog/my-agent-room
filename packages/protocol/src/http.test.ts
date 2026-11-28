import { expect, it } from "vitest";
import { isTemporaryRoomError, requestRoomJson } from "./http.mjs";

it("preserves HTTP statuses and safely handles an HTML error page", async () => {
  for (const [status, body, message] of [
    [404, "<html>Missing</html>", "Resource not found (HTTP 404)."],
    [500, '{"message":"Try again","error":"internal_error"}', "Room server error (HTTP 500): Try again"],
  ] as const) {
    const fail = requestRoomJson("/room", undefined, async () => new Response(body, { status }));
    await expect(fail).rejects.toMatchObject({ kind: "http", status, message });
    await fail.catch((error) => expect(isTemporaryRoomError(error)).toBe(status === 500));
  }
});

it("distinguishes network failures, timeouts, invalid responses, and JSON", async () => {
  const failed = (name: string) => requestRoomJson("/room", undefined, async () => { throw new DOMException("", name); });
  await expect(failed("NetworkError")).rejects.toMatchObject({ kind: "network", status: undefined });
  await expect(failed("TimeoutError")).rejects.toMatchObject({ kind: "timeout", status: undefined });
  await expect(requestRoomJson("/room", undefined, async () => new Response("<html>")))
    .rejects.toMatchObject({ kind: "protocol", status: 200 });
  await expect(requestRoomJson("/room", undefined, async () => Response.json({ ok: true })))
    .resolves.toEqual({ ok: true });
});
