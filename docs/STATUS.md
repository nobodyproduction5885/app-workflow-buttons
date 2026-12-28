# Workflow Buttons · Current scope

Build and approve button-driven desktop automation sequences.

Review each action before approval. Step execution is unavailable. Collections and packs are listed as future work.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../src/lib/engine/engine.ts). Compare the observed result with the expected behavior before relying on it.

Verify local packages before installation. Review native build requirements separately before enabling automation.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Roadmap and limits

The status labels below come from source or project notes. A TODO records an idea without a delivery date or commitment.

- **Source TODO** · If desktop-specific providers are needed, wrap them here. [Source](../desktop/src/App.tsx)
- **Unavailable** · The execution engine rejects step mode. [Source](../src/lib/engine/engine.ts)
- **Announced** · Collections and packs appear as coming soon. [Source](../src/pages/CollectionsPage.tsx)

## Test references

- [`tests/ActiveExecutionControl.test.tsx`](../tests/ActiveExecutionControl.test.tsx)
- [`tests/ButtonListApproval.test.tsx`](../tests/ButtonListApproval.test.tsx)
- [`tests/HistoryPage.test.tsx`](../tests/HistoryPage.test.tsx)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.

## Workflow inputs

Run `pnpm exec vitest run tests/workflowSchema.test.ts tests/cliAndSchemas.test.ts` to check workflow rules and CLI schemas. Check a workflow with invalid branching before enabling any native operation. The configuration parser applies execution defaults when no overrides are supplied.
