const $ = (selector) => document.querySelector(selector);
for (const button of document.querySelectorAll("[data-action]")) {
  button.addEventListener("click", () => window.agentRoom.action(button.dataset.action));
}
window.agentRoom.listen((state) => {
  const signingIn = new Set(state.signingIn);
  $("#codex-status").textContent = signingIn.has("codex") ? "Signing in…" : state.codexReady ? "Signed in" : "Sign-in required";
  $("#github-status").textContent = signingIn.has("github") ? "Signing in…" : state.github ?? "Sign-in required";
  $("#git-status").textContent = state.gitReady ? "Available" : state.canInstallGit ? "Installation required" : "Unavailable. Reinstall the helper.";
  $("#install-git").hidden = state.gitReady || !state.canInstallGit;
  $("#status").textContent = state.status;
  $("#room-state").textContent = state.roomState;
  $("#room").hidden = !state.room;
  $("#origin").textContent = state.room?.origin ?? "";
  $("#repository").textContent = state.room?.repository ?? "";
  $("#role").textContent = state.room?.contributor ? "Contributor" : "Main agent";
  $("#device-code").hidden = !state.githubCode;
  $("#code").textContent = state.githubCode ?? "";
  $('[data-action="codex"]').disabled = signingIn.has("codex") || state.busy;
  $('[data-action="github"]').disabled = signingIn.has("github") || state.busy;
  $('[data-action="connect"]').disabled = !state.room || !state.codexReady || !state.github || !state.gitReady || state.busy || signingIn.size > 0;
});
