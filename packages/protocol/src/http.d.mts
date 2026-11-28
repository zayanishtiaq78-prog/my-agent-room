export class RoomRequestError extends Error {
  constructor(kind: "network" | "timeout" | "http" | "protocol", message: string, details?: {
    status?: number; code?: string; cause?: unknown;
  });
  readonly kind: "network" | "timeout" | "http" | "protocol";
  readonly status: number | undefined;
  readonly code: string | undefined;
}

export function isTemporaryRoomError(error: unknown): boolean;
export function requestRoomJson(url: string | URL, options?: RequestInit, fetcher?: typeof fetch): Promise<unknown>;
