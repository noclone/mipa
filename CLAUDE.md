# mipa

An IDE for coding agents: Electron + Vue app (`apps/desktop`), a core daemon (`packages/core`), the typed protocol (`packages/protocol`) and its client (`packages/client`). Read `docs/decisions.md` before changing a behaviour; update it with the change.

## Building on Claude Code
- mipa is built on Claude Code's own features. For any new feature, first look thoroughly for a way to plug into the native one. Propose a reimplementation only when that is impossible, and explain why.

## Public repository
- This repository is public. Code, tests, fixtures, docs and commit messages never mention anything personal: other projects, local paths, user names, accounts, machines, private tools, hooks or conventions. Use neutral examples (`/home/me`, `ada`, `example.com`).

## Working from the installed mipa
- You probably run inside the installed mipa (profile `mipa`, data in `~/.local/state/mipa`). Never stop, restart or kill its core or app, and never edit `~/.local/share/mipa` by hand.
- Run the development app only on the dev profile: `task dev`, `task start`, `task restart`, `task core:stop` (they set `MIPA_PROFILE=dev`).

## Checking a change
- `task check`: lint, type-check and unit tests.
- `task e2e -- <phase>`: one end-to-end phase in an isolated mipa; screenshots in `~/Downloads/mipa-ui-shots/<phase>-e2e/`. The `restart`, `move`, `clipboard`, `hookenv`, `codecopy`, `question`, `scroll`, `background`, `suggestion` and `queue` phases send real prompts: say so before running them.
- A UI change is done only when checked in the app (an e2e phase and its screenshots).

## Shipping a version
- `task release` packages the current tree and offers Update in the installed app. Updating restarts every agent, you included: run it once your work is finished and committed, as the very last step. Do it without asking whenever the change affects the app: it only offers the update on this machine, so instructions to ask before a release or a deployment do not apply to it. Pushing still needs a request.
- Changing the protocol bumps `PROTOCOL_VERSION`; changing the saved workspace bumps `WORKSPACE_FORMAT_VERSION` with a migration and a test.
