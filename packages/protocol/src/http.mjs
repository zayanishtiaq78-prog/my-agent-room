export class RoomRequestError extends Error {
  constructor(kind, message, { status, code, cause } = {}) {
    super(message, { cause });
    this.name = "RoomRequestError";
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

export function isTemporaryRoomError(error) {
  return error instanceof RoomRequestError && (error.kind === "network" || error.kind === "timeout"
    || (error.kind === "http" && (error.status >= 500 || error.status === 429)));
}

export async function requestRoomJson(url, options, fetcher = fetch) {
  let response;
  let data;
  try {
    response = await fetcher(url, options);
    const body = await response.text();
    try { data = JSON.parse(body); } catch {}
  } catch (cause) {
    if (response && !response.ok) throw responseError(response.status);
    const timedOut = cause?.name === "TimeoutError" || options?.signal?.reason?.name === "TimeoutError";
    throw new RoomRequestError(timedOut ? "timeout" : "network", timedOut
      ? "The room server took too long to respond."
      : "Could not reach the room server. Check your connection and the room address.", { cause });
  }
  if (!response.ok) throw responseError(response.status, data);
  if (!data || typeof data !== "object") {
    throw new RoomRequestError("protocol", "The room server returned an invalid response.", { status: response.status });
  }
  return data;
}

function responseError(status, data) {
  const detail = typeof data?.message === "string" && data.message.trim() ? data.message : undefined;
  const label = status === 404 ? "Resource not found"
    : status === 401 ? "Authorization failed" : status >= 500 ? "Room server error" : "Request failed";
  return new RoomRequestError("http", `${label} (HTTP ${status})${detail ? `: ${detail}` : "."}`, {
    status, code: typeof data?.error === "string" ? data.error : undefined,
  });
}
