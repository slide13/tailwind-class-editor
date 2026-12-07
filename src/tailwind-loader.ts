import fs from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import enhancedResolve from "enhanced-resolve";

/**
 * Tailwind's own stylesheets (`index.css`, `theme.css`, ...) by file name,
 * used when the workspace has no `tailwindcss` package installed.
 */
export type BundledStylesheets = Record<string, string>;

export interface LoadedStylesheet {
  path: string;
  base: string;
  content: string;
}

export interface LoadedModule {
  path: string;
  base: string;
  module: any;
}

const bundledBase = "\0bundled-tailwindcss";
const fileSystem = new enhancedResolve.CachedInputFileSystem(fs, 4000);

// Same resolution rules Tailwind's CLI and Vite plugin use.
const cssResolver = enhancedResolve.ResolverFactory.createResolver({
  fileSystem,
  useSyncFileSystemCalls: true,
  extensions: [".css"],
  mainFields: ["style"],
  conditionNames: ["style"]
});

const moduleResolver = enhancedResolve.ResolverFactory.createResolver({
  fileSystem,
  useSyncFileSystemCalls: true,
  extensions: [".js", ".cjs", ".mjs", ".json"],
  conditionNames: ["node", "require", "import", "default"]
});

function resolveWith(resolver: enhancedResolve.Resolver, id: string, base: string): Promise<string> {
  return new Promise((resolve, reject) => {
    resolver.resolve({}, base, id, {}, (error, result) => {
      if (error || !result) reject(error ?? new Error(`Cannot resolve "${id}" from ${base}`));
      else resolve(result);
    });
  });
}

export function createStylesheetLoader(bundled?: BundledStylesheets) {
  return async (id: string, base: string): Promise<LoadedStylesheet> => {
    if (base === bundledBase) return loadBundled(posix.normalize(id).replace(/^\.\//, ""), bundled);
    try {
      const path = await resolveWith(cssResolver, id, base);
      return { path, base: dirname(path), content: await readFile(path, "utf8") };
    } catch (error) {
      const match = /^tailwindcss(?:\/(.+))?$/.exec(id);
      if (match && bundled) return loadBundled(match[1] ?? "index.css", bundled);
      throw error;
    }
  };
}

function loadBundled(name: string, bundled: BundledStylesheets | undefined): LoadedStylesheet {
  const content = bundled?.[name];
  if (content === undefined) throw new Error(`Cannot resolve "tailwindcss/${name}"`);
  return { path: join(bundledBase, name), base: bundledBase, content };
}

/** Loads `@plugin` and `@config` modules from the workspace. */
export async function loadModule(id: string, base: string): Promise<LoadedModule> {
  const path = await resolveWith(moduleResolver, id, base);
  let exported: any;
  try {
    const load = createRequire(path);
    delete load.cache[path];
    exported = load(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_REQUIRE_ESM" && !/\.mjs$/.test(path)) throw error;
    exported = await import(`${pathToFileURL(path).href}?t=${Date.now()}`);
  }
  return { path, base: dirname(path), module: exported?.default ?? exported };
}
