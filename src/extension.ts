import { isAbsolute, join } from "node:path";
import * as vscode from "vscode";
import bundledStylesheets from "virtual:tailwind-stylesheets";
import { validateText } from "./diagnostics.js";
import { findClassAttributeAt } from "./extractor.js";
import { ClassEditor, editClassesCommand, editClassesLink, type ContextLoader } from "./class-editor.js";
import { ContextCache } from "./context-cache.js";
import { renderAttributeCss } from "./hover.js";
import { StylesheetLocator } from "./stylesheet-locator.js";
import { TailwindContext } from "./tailwind-context.js";
import { purgeResolverCache } from "./tailwind-loader.js";

const diagnosticSource = "tailwind-class-editor";
/** Folders of dependencies and build output: the stylesheet is never looked for there. */
const ignoredFolderNames = [
  "node_modules", "dist", "build", "out", "coverage", ".git",
  ".next", ".nuxt", ".output", ".svelte-kit", ".turbo", ".vercel"
];
const ignoredFolders = `**/{${ignoredFolderNames.join(",")}}/**`;

interface Caches {
  /** Auto-detected stylesheet of each workspace folder, by folder URI. */
  stylesheets: StylesheetLocator;
  /** Loaded Tailwind design systems, by stylesheet path. */
  contexts: ContextCache<TailwindContext>;
}

export function activate(extensionContext: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Tailwind CSS Class Editor", { log: true });
  const diagnostics = vscode.languages.createDiagnosticCollection(diagnosticSource);
  const timers = new Map<string, NodeJS.Timeout>();
  const caches: Caches = {
    stylesheets: createStylesheetLocator(),
    contexts: new ContextCache(async (stylesheet, dependencies) => {
      try {
        const context = await TailwindContext.create(stylesheet, bundledStylesheets, dependencies);
        log.info(`Loaded ${stylesheet}`);
        return context;
      } catch (error) {
        log.error(`Failed to load ${stylesheet}:`, error);
        throw error;
      }
    })
  };
  const load: ContextLoader = (document) => loadContext(document, caches, log);

  const checkAll = (): void => {
    for (const document of vscode.workspace.textDocuments) schedule(document, 0);
  };

  /** After the settings or the workspace folders change. */
  const clearCaches = (): void => {
    caches.stylesheets.clear();
    caches.contexts.clear();
    purgeResolverCache();
    checkAll();
  };

  /** Loads again what was loaded from the changed files, and looks for the stylesheet again. */
  const onFilesChanged = async (files: vscode.Uri[]): Promise<void> => {
    purgeResolverCache();
    let changed = caches.contexts.invalidate(files.map((file) => file.fsPath));
    const folders = new Set<string>();
    for (const file of files) {
      const folder = vscode.workspace.getWorkspaceFolder(file);
      if (folder && file.path.endsWith(".css") && !isIgnored(file, folder)) folders.add(folder.uri.toString());
    }
    for (const folder of folders) {
      if (await caches.stylesheets.refresh(folder)) changed = true;
    }
    if (changed) checkAll();
  };

  // Files change in bursts (a build, a branch switch): handle them together, one batch at a time.
  const changedFiles = new Map<string, vscode.Uri>();
  let batchTimer: NodeJS.Timeout | undefined;
  let handled = Promise.resolve();
  const onFileEvent = (file: vscode.Uri): void => {
    changedFiles.set(file.toString(), file);
    clearTimeout(batchTimer);
    batchTimer = setTimeout(() => {
      const batch = [...changedFiles.values()];
      changedFiles.clear();
      handled = handled
        .then(() => onFilesChanged(batch))
        .catch((error) => log.error("Failed to handle changed files:", error));
    }, 100);
  };

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{css,js,cjs,mjs,json}");
  watcher.onDidChange(onFileEvent);
  watcher.onDidCreate(onFileEvent);
  watcher.onDidDelete(onFileEvent);

  // The latest check of each open document, from when it is scheduled. A
  // check still waiting for the stylesheet when the document is checked again
  // (it changed, or the settings did) or closed drops its result.
  const checks = new Map<string, number>();
  let checkCount = 0;

  const schedule = (document: vscode.TextDocument, delay?: number): void => {
    const key = document.uri.toString();
    const existing = timers.get(key);
    if (existing) clearTimeout(existing);
    const check = ++checkCount;
    checks.set(key, check);
    const debounce = delay ?? configuration().get<number>("debounce", 200);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      void validateDocument(document, diagnostics, load, () => checks.get(key) === check);
    }, debounce));
  };

  const hoverProvider: vscode.HoverProvider = {
    provideHover: (document, position) => provideClassListHover(document, position, load)
  };

  extensionContext.subscriptions.push(
    log,
    diagnostics,
    watcher,
    new ClassEditor(load, log),
    vscode.languages.registerHoverProvider(
      [{ scheme: "file" }, { scheme: "untitled" }],
      hoverProvider
    ),
    vscode.workspace.onDidOpenTextDocument((document) => schedule(document)),
    vscode.workspace.onDidChangeTextDocument((event) => schedule(event.document)),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const key = document.uri.toString();
      const timer = timers.get(key);
      if (timer) clearTimeout(timer);
      timers.delete(key);
      checks.delete(key);
      diagnostics.delete(document.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("tailwindClassEditor")) return;
      diagnostics.clear();
      clearCaches();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(clearCaches),
    {
      dispose: () => {
        timers.forEach(clearTimeout);
        clearTimeout(batchTimer);
      }
    }
  );

  for (const document of vscode.workspace.textDocuments) schedule(document, 0);
}

/** `isLatest`: false once the document is closed or checked again. */
async function validateDocument(
  document: vscode.TextDocument,
  collection: vscode.DiagnosticCollection,
  load: ContextLoader,
  isLatest: () => boolean
): Promise<void> {
  const config = configuration(document.uri);
  if (!config.get<boolean>("enable", true) || !isSupported(document, config)) {
    collection.delete(document.uri);
    return;
  }

  const context = await load(document);
  if (!isLatest()) return;
  if (!context) {
    collection.delete(document.uri);
    return;
  }

  const diagnostics = validateText(document.getText(), context).map((issue) => {
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(document.positionAt(issue.start), document.positionAt(issue.end)),
      issue.message,
      vscode.DiagnosticSeverity.Warning
    );
    diagnostic.code = issue.code;
    diagnostic.source = diagnosticSource;
    return diagnostic;
  });
  collection.set(document.uri, diagnostics);
}

async function provideClassListHover(
  document: vscode.TextDocument,
  position: vscode.Position,
  load: ContextLoader
): Promise<vscode.Hover | undefined> {
  const config = configuration(document.uri);
  if (!config.get<boolean>("hover", true) || !isSupported(document, config)) return undefined;

  const text = document.getText();
  const attribute = findClassAttributeAt(text, document.offsetAt(position));
  if (!attribute) return undefined;

  const context = await load(document);
  if (!context) return undefined;

  const css = renderAttributeCss(attribute, context);
  if (!css) return undefined;

  const link = editClassesLink({ uri: document.uri.toString(), nameStart: attribute.nameStart });
  const markdown = new vscode.MarkdownString();
  markdown.supportThemeIcons = true;
  markdown.isTrusted = { enabledCommands: [editClassesCommand] };
  markdown.appendMarkdown(`[$(edit) Edit in CSS](${link} "Edit these classes as CSS below the attribute")\n`);
  markdown.appendCodeblock(css, "css");

  return new vscode.Hover(
    markdown,
    new vscode.Range(document.positionAt(attribute.nameStart), document.positionAt(attribute.nameEnd))
  );
}

function isSupported(document: vscode.TextDocument, config: vscode.WorkspaceConfiguration): boolean {
  return config.get<string[]>("languages", []).includes(document.languageId);
}

async function loadContext(
  document: vscode.TextDocument,
  { stylesheets, contexts }: Caches,
  log: vscode.LogOutputChannel
): Promise<TailwindContext | undefined> {
  let stylesheet: string | undefined;
  try {
    stylesheet = await findStylesheet(document.uri, stylesheets);
  } catch (error) {
    log.error("Failed to look for the Tailwind CSS stylesheet:", error);
    return undefined;
  }
  if (!stylesheet) return undefined;

  try {
    return await contexts.get(stylesheet);
  } catch {
    // Logged once per load, not for each document waiting for it.
    return undefined;
  }
}

/** Whether a file of the folder is in a folder of dependencies or build output. */
function isIgnored(file: vscode.Uri, folder: vscode.WorkspaceFolder): boolean {
  const folders = file.path.slice(folder.uri.path.length).split("/").slice(0, -1);
  return folders.some((name) => ignoredFolderNames.includes(name));
}

/**
 * The configured or auto-detected stylesheet of the document's workspace
 * folder: for an untitled document, the first folder. A file outside the
 * folders has one only when the setting is an absolute path.
 */
async function findStylesheet(documentUri: vscode.Uri, stylesheets: StylesheetLocator): Promise<string | undefined> {
  const folder =
    vscode.workspace.getWorkspaceFolder(documentUri) ??
    (documentUri.scheme === "untitled" ? vscode.workspace.workspaceFolders?.[0] : undefined);
  const configuredPath = configuration(folder?.uri ?? documentUri).get<string>("stylesheet", "");
  if (configuredPath && isAbsolute(configuredPath)) return configuredPath;
  if (!folder) return undefined;
  if (configuredPath) return join(folder.uri.fsPath, configuredPath);
  return stylesheets.locate(folder.uri.toString());
}

/** Auto-detection over workspace folders, keyed by folder URI. */
function createStylesheetLocator(): StylesheetLocator {
  const decoder = new TextDecoder();
  return new StylesheetLocator({
    list: async (folderUri) => {
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.parse(folderUri));
      if (!folder) return [];
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, "**/*.css"), ignoredFolders);
      return files.map((file) => file.fsPath);
    },
    read: async (file) => decoder.decode(await vscode.workspace.fs.readFile(vscode.Uri.file(file)))
  });
}

function configuration(scope?: vscode.Uri): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("tailwindClassEditor", scope);
}

export function deactivate(): void {}
