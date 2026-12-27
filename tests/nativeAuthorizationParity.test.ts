import { describe, expect, it } from "vitest";
import type { Button, Workflow } from "../src/lib/core";
import { deriveCapabilitiesForButton } from "../src/lib/engine/capabilities";
import { canonicalJson } from "../src/lib/security/canonical-json";
import {
  createExecutableProjection,
  deriveExecutableRevision,
} from "../src/lib/security/workflow-revision";
import fixtures from "./fixtures/native-authorization-v1/parity.json";

describe("native authorization v1 parity fixtures", () => {
  for (const fixture of fixtures.cases) {
    it(fixture.name, async () => {
      const button = fixture.button as unknown as Button;
      const workflow = fixture.workflow as unknown as Workflow | null;
      expect(
        canonicalJson(createExecutableProjection(button, workflow ?? undefined)),
      ).toBe(fixture.expectedCanonical);
      await expect(
        deriveExecutableRevision(button, workflow ?? undefined),
      ).resolves.toMatchObject({
        revisionHash: fixture.expectedRevisionHash,
      });
      expect(
        deriveCapabilitiesForButton(button, workflow ?? undefined),
      ).toEqual(fixture.expectedCapabilities);
    });
  }
});
