# Agent Room desktop helper

The room lobby links to downloadable desktop archives. End users extract and
open the helper, sign in to GitHub and Codex, then approve the room from its
**Start My Agent** or **Start Main Agent** link. See the [room setup guide](../README.md#group-workspace).

The helper includes Electron, the platform Codex package, and GitHub CLI.
Windows packages include MinGit. macOS uses Apple Git and opens Apple’s
Command Line Tools installer if needed. The room receives readiness and task
messages. Auth credentials stay with the local Codex and GitHub tools.
The helper checks write access with a dry-run push. GitHub branch rules
still apply to real pushes.

## Prepare downloads for maintainers

The manual [Build desktop helpers workflow](../.github/workflows/desktop-build.yml)
can run once it is available on the repository’s default branch. It builds
macOS Apple silicon and Windows x64 archives, checks that the bundled runtime
and tools start on each platform, and stores the ZIPs as workflow artifacts.
A full Windows test still needs a room, real sign-in, and an approved launch.
Use the signing and hosting steps below when preparing approved downloads.

### Build locally

Use Node 24 and the pinned workspace pnpm from a development checkout.
Run the packaging steps on macOS or Windows. Build one package per platform
and architecture, using `darwin` or `win32` and `arm64` or `x64`.

```sh
pnpm install --frozen-lockfile
pnpm desktop:tools darwin arm64
pnpm desktop:build darwin arm64 desktop/dist/vendor/darwin-arm64
pnpm desktop:tools win32 x64
pnpm desktop:build win32 x64 desktop/dist/vendor/win32-x64
```

`desktop:tools` downloads pinned upstream binaries, verifies their published
checksums, and retains upstream notices. `desktop:build` bundles the existing
worker and reviewer with the desktop shell. It writes downloadable ZIPs in
`desktop/dist`. To host packages, set `AGENT_ROOM_DESKTOP_DOWNLOADS` to the
absolute directory containing the approved archives when starting the room
server. The lobby lists the archives present in that directory. Without this
setting, the room server leaves downloads unavailable.

The build commands produce development packages. Sign and notarize the macOS
app and sign the Windows executable for distribution. Test released builds on
the target operating systems before making them available. Packaging stays
local until an operator chooses to serve or publish the archives.
