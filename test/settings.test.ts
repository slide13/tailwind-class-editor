import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

interface Manifest {
  contributes: { configuration: { properties: Record<string, { scope?: string }> } };
}

describe("settings", () => {
  it("can be set per workspace folder when they are read per document", async () => {
    const manifest = JSON.parse(await readFile("package.json", "utf8")) as Manifest;
    const scopes = Object.entries(manifest.contributes.configuration.properties).map(([name, { scope }]) => [name, scope]);
    expect(Object.fromEntries(scopes)).toEqual({
      "tailwindClassEditor.enable": "resource",
      "tailwindClassEditor.hover": "resource",
      "tailwindClassEditor.stylesheet": "resource",
      "tailwindClassEditor.languages": "resource",
      "tailwindClassEditor.debounce": undefined
    });
  });
});
