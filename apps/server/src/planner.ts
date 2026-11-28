import { StoreError } from "./store.js";
import { roadmapSchema, type Roadmap } from "@agent-room/protocol";

export async function checkHostModel() {
  const endpoint = process.env.AGENT_ROOM_OLLAMA_URL;
  const model = process.env.AGENT_ROOM_OLLAMA_MODEL ?? "qwen2.5-coder";
  const url = endpoint && URL.canParse(endpoint) ? new URL(endpoint) : undefined;
  if (!url || !["http:", "https:"].includes(url.protocol)
    || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new StoreError("host_model_required", "Set AGENT_ROOM_OLLAMA_URL to the host’s local Ollama server");
  }
  let ready = false;
  try {
    const response = await fetch(new URL("/api/show", url), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }), signal: AbortSignal.timeout(5000), redirect: "error",
    });
    ready = response.ok;
  } catch {
    // An unreachable local model keeps the room in the lobby.
  }
  if (!ready) throw new StoreError("host_model_unavailable", `Start Ollama on the host and install the ${model} model`);
}

export async function planProject(prompt: string): Promise<Roadmap> {
  const endpoint = process.env.AGENT_ROOM_OLLAMA_URL;
  if (!endpoint) {
    return {
      specification: prompt,
      architecture: "Keep the core behavior, user interface, and verification fixtures in separate modules. Review integration boundaries before merging.",
      tasks: [
        { title: "Implement core behavior", capability: "backend", description: `Define interfaces and implement the core behavior for: ${prompt}` },
        { title: "Implement the user workflow", capability: "frontend", description: `Build the interaction surfaces for: ${prompt}. Use fixtures at the integration boundary.` },
        { title: "Write acceptance tests", capability: "testing", description: `Derive observable acceptance criteria from: ${prompt}. Add fixtures and tests for the expected behavior and failure cases.` },
      ],
    };
  }

  const response = await fetch(new URL("/api/chat", endpoint), {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({
      model: process.env.AGENT_ROOM_OLLAMA_MODEL ?? "qwen2.5-coder",
      stream: false,
      format: "json",
      messages: [
        { role: "system", content: "Return JSON with specification and architecture strings and a tasks array of 1–20 {title, description, capability} objects. Give concrete acceptance criteria and independently editable files or modules. Assign one capability per task, such as frontend, backend, or testing. Do not execute tasks." },
        { role: "user", content: prompt },
      ],
    }),
  });
  if (!response.ok) throw new Error(`Planner returned HTTP ${response.status}`);
  const result = await response.json() as { message: { content: string } };
  return roadmapSchema.parse(JSON.parse(result.message.content));
}
