import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Input, Select } from "../src/lib/platform-ui";
import { getEventBus, httpFetch } from "../src/lib/platform-core";

describe("released package compatibility adapters", () => {
  it("preserves value callbacks on the released React controls", () => {
    const inputChanged = vi.fn();
    const selectChanged = vi.fn();
    render(
      <>
        <Input aria-label="Name" onValueChange={inputChanged} />
        <Select
          aria-label="Mode"
          options={[
            { value: "safe", label: "Safe" },
            { value: "live", label: "Live" },
          ]}
          onValueChange={selectChanged}
        />
      </>,
    );

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Workflow" },
    });
    fireEvent.change(screen.getByLabelText("Mode"), {
      target: { value: "live" },
    });

    expect(inputChanged).toHaveBeenCalledWith("Workflow");
    expect(selectChanged).toHaveBeenCalledWith("live");
  });

  it("keeps the product event vocabulary on one local bus", () => {
    const listener = vi.fn();
    const unsubscribe = getEventBus().on("hub:project_changed", listener);
    getEventBus().emit("hub:project_changed", { projectTagId: "project-1" });
    unsubscribe();

    expect(listener).toHaveBeenCalledWith({ projectTagId: "project-1" });
  });

  it("leaves retry policy with the application", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(
        httpFetch("https://provider.invalid/workflow", {}, { timeoutMs: 100 }),
      ).rejects.toMatchObject({ code: "HTTP_STATUS", status: 503 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
