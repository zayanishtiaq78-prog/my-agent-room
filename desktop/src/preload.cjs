const { contextBridge, ipcRenderer } = require("electron");

const actions = new Set(["refresh", "codex", "github", "github-browser", "git", "connect", "quit"]);
contextBridge.exposeInMainWorld("agentRoom", {
  action(name) { if (actions.has(name)) return ipcRenderer.invoke(`helper:${name}`); },
  listen(callback) { ipcRenderer.on("helper:state", (_event, state) => callback(state)); },
});
