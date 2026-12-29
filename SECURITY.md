# Security policy for Workflow Buttons

## Reporting a problem

Use [GitHub private reporting](https://github.com/nobodyproduction5885/app-workflow-buttons/security/advisories/new) if the repository offers it. If the form is unavailable, open an issue asking only for a private contact. Keep technical details private until a channel is agreed.

Include the affected commit, operating system, dependency versions, impact and a minimal example using fictional data. Remove credentials, identifying details, logs containing personal paths and private project files. Never post sensitive material in a public issue.

## Review scope

Reports about the current default branch are useful for this source edition. No release support window or response time is guaranteed. See the [project limits](docs/STATUS.md).

Review each action before approval. Step execution is unavailable. Collections and packs are listed as future work.

Use an isolated copy for evaluation. Inspect installation scripts and dependencies before enabling them. Keep local listeners on loopback unless you have reviewed authentication and network access. Protect backups independently from the checkout.

## Native desktop checks

On Linux, verify the [native dependency tree](src-tauri/Cargo.lock) for the intended display server before packaging. Keep screen capture off during frontend tests. For native checks, use a disposable window with synthetic content and verify the selected target before granting access.
