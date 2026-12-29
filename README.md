# Workflow Buttons

Inspect a desktop workflow before it runs. The editor shows the planned operations and the capabilities they require, so you can check a draft without giving it control of your desktop.

**Nobody Production** · Travis William Jones · Developer tool under review

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [License](LICENSE)

![Workflow editor simulating an assignment and a log entry with no required capabilities](docs/portfolio/preview.png)

*The browser preview simulates the starter workflow. It leaves files, native sessions and execution history untouched.*

## Inspect a workflow without running it

1. After setup, run `pnpm dev` and open **Workflows** in the local preview. Give the starter draft a name.
2. Select **Validate**, then **Simulate**. Check that the plan lists `assign` followed by `log`.
3. Read **Required capabilities**. The starter draft needs none. Leave **Run live** off.

Compare the [workflow schema](src/lib/core/workflow-schema.ts) with the [execution engine](src/lib/engine/engine.ts). The simulation describes intended operations. It cannot confirm that a desktop window or file exists.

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
