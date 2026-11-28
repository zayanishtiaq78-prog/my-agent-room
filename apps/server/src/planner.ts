import type { Roadmap } from "@agent-room/protocol";

export function templateRoadmap(prompt: string): Roadmap {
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
