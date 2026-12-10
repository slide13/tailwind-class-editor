import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

interface Manifest {
  activationEvents: string[];
  contributes: { configuration: { properties: Record<string, { scope?: string }> } };
}

const manifest = async (): Promise<Manifest> => JSON.parse(await readFile("package.json", "utf8")) as Manifest;

describe("settings", () => {
  it("can be set per workspace folder when they are read per document", async () => {
    const { contributes } = await manifest();
    const scopes = Object.entries(contributes.configuration.properties).map(([name, { scope }]) => [name, scope]);
    expect(Object.fromEntries(scopes)).toEqual({
      "tailwindClassEditor.enable": "resource",
      "tailwindClassEditor.hover": "resource",
      "tailwindClassEditor.stylesheet": "resource",
      "tailwindClassEditor.languages": "resource",
      "tailwindClassEditor.debounce": undefined
    });
  });
});

describe("activation", () => {
  it("starts in a workspace with CSS files, also for languages added in the settings", async () => {
    expect((await manifest()).activationEvents).toContain("workspaceContains:**/*.css");
  });
});
