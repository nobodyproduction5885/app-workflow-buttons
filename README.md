# Workflow Buttons

**Developer tool** · Source under review

Build and approve button-driven desktop automation sequences.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`src/lib/engine/engine.ts`](src/lib/engine/engine.ts).

Start with a workflow that changes no user files. Review each action and cancel once before approving. The execution engine rejects step mode. Collections and packs remain planned.

## Scope and data

Review each action before approval. Step execution is unavailable. Collections and packs are listed as future work.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and `pnpm@11.22.0`. See [package scripts](package.json) for the full command list. Start in a clean checkout at the repository root.

```sh
node scripts/verify-vendor.mjs
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
```

Verify local packages before installation. Review native build requirements separately before enabling automation.

Check workflow rules with `pnpm exec vitest run tests/workflowSchema.test.ts tests/cliAndSchemas.test.ts` after installation. Use a synthetic workflow and leave desktop automation off. The [native dependency notes](SECURITY.md) describe additional checks for Linux.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
