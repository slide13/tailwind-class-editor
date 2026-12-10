import { describe, expect, it } from "vitest";
import { ContextCache } from "../src/context-cache.js";

/** Contexts numbered by load, each loaded from its stylesheet and /w/plugin.js. */
function counting(): { contexts: ContextCache<number>; loads: () => number } {
  let loads = 0;
  const contexts = new ContextCache<number>(async (stylesheet, dependencies) => {
    dependencies.add(stylesheet).add("/w/plugin.js");
    return ++loads;
  });
  return { contexts, loads: () => loads };
}

describe("ContextCache", () => {
  it("loads each stylesheet once", async () => {
    const { contexts, loads } = counting();
    expect(await Promise.all([contexts.get("/w/app.css"), contexts.get("/w/app.css")])).toEqual([1, 1]);
    expect(loads()).toBe(1);
  });

  it("loads a stylesheet again only when a file it was loaded from changes", async () => {
    const { contexts } = counting();
    expect(await contexts.get("/w/app.css")).toBe(1);
    expect(contexts.invalidate(["/w/dist/output.css", "/w/src/App.js"])).toBe(false);
    expect(await contexts.get("/w/app.css")).toBe(1);
    expect(contexts.invalidate(["/w/plugin.js"])).toBe(true);
    expect(await contexts.get("/w/app.css")).toBe(2);
  });

  it("forgets a stylesheet still loading only when a file it has read changes", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const contexts = new ContextCache<string>(async (stylesheet, dependencies) => {
      dependencies.add(stylesheet);
      await gate;
      dependencies.add("/w/plugin.js");
      return "loaded";
    });
    const loading = contexts.get("/w/app.css");
    // The plugin is read after the change, so the load sees it as it is now.
    expect(contexts.invalidate(["/w/plugin.js"])).toBe(false);
    expect(contexts.get("/w/app.css")).toBe(loading);
    // The stylesheet was read before the change.
    expect(contexts.invalidate(["/w/app.css"])).toBe(true);
    expect(contexts.get("/w/app.css")).not.toBe(loading);
    release();
    expect(await loading).toBe("loaded");
  });

  it("tries a failed stylesheet again, and asks for a check after the next change", async () => {
    let fail = true;
    const contexts = new ContextCache<string>(async (stylesheet, dependencies) => {
      dependencies.add(stylesheet);
      if (fail) throw new Error('Cannot resolve "./missing.css"');
      return "loaded";
    });
    await expect(contexts.get("/w/app.css")).rejects.toThrow("missing.css");
    fail = false;
    expect(contexts.invalidate(["/w/missing.css"])).toBe(true);
    expect(contexts.invalidate(["/w/missing.css"])).toBe(false);
    expect(await contexts.get("/w/app.css")).toBe("loaded");
  });

  it("loads everything again after clear", async () => {
    const { contexts, loads } = counting();
    await contexts.get("/w/app.css");
    contexts.clear();
    await contexts.get("/w/app.css");
    expect(loads()).toBe(2);
  });
});
