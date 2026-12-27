import { describe, expect, it } from "vitest";
import type { ButtonContext } from "../src/lib/core";
import { matchesButtonContext } from "../src/lib/engine/context-match";
import type { RuntimeAppContext } from "../src/lib/engine/interfaces";
import fixtures from "./fixtures/native-authorization-v1/context-parity.json";

describe("native authorization context parity fixtures", () => {
  for (const fixture of fixtures.cases) {
    it(fixture.name, () => {
      const runtime = (fixture.runtime ?? fixtures.runtime) as RuntimeAppContext;
      expect(
        matchesButtonContext(fixture.context as ButtonContext, runtime),
      ).toBe(fixture.expected);
    });
  }
});
