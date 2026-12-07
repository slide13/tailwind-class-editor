import { isAbsolute, join } from "node:path";
import * as vscode from "vscode";
import bundledStylesheets from "virtual:tailwind-stylesheets";
import { validateText } from "./diagnostics.js";
import { findClassAttributeAt } from "./extractor.js";
import { ClassEditor, editClassesCommand, editClassesLink } from "./class-editor.js";
import { renderAttributeCss } from "./hover.js";
import { StylesheetLocator } from "./stylesheet-locator.js";
import { TailwindContext } from "./tailwind-context.js";

const diagnosticSource = "tailwind-class-editor";
const ignoredFolders = "**/{node_modules,dist,build,.git}/**";

/** Per-session caches, cleared whenever a CSS file or the settings change. */
interface Caches {
  /** Auto-detected stylesheet of each workspace folder, by folder URI. */
  stylesheets: StylesheetLocator;
  /** Loaded Tailwind design systems, by stylesheet path. */
  contexts: Map<string, Promise<TailwindContext>>;
}

export function activate(extensionContext: vscode.ExtensionContext): void {
  const diagnostics = vscode.languages.createDiagnosticCollection(diagnosticSource);
  const timers = new Map<string, NodeJS.Timeout>();
  const caches: Caches = { stylesheets: createStylesheetLocator(), contexts: new Map() };

  const clearCaches = (): void => {
    caches.stylesheets.clear();
    caches.contexts.clear();
    for (const document of vscode.workspace.textDocuments) schedule(document, 0);
  };

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.css");
  watcher.onDidChange(clearCaches);
  watcher.onDidCreate(clearCaches);
  watcher.onDidDelete(clearCaches);

  const schedule = (document: vscode.TextDocument, delay?: number): void => {
    const key = document.uri.toString();
    const existing = timers.get(key);
    if (existing) clearTimeout(existing);
    const debounce = delay ?? configuration().get<number>("debounce", 200);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      void validateDocument(document, diagnostics, caches);
    }, debounce));
  };

  const hoverProvider: vscode.HoverProvider = {
    provideHover: (document, position) => provideClassListHover(document, position, caches)
  };

  extensionContext.subscriptions.push(
    diagnostics,
    watcher,
    new ClassEditor((document) => loadContext(document, caches)),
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
      diagnostics.delete(document.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("tailwindClassEditor")) return;
      diagnostics.clear();
      clearCaches();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(clearCaches),
    { dispose: () => timers.forEach(clearTimeout) }
  );

  for (const document of vscode.workspace.textDocuments) schedule(document, 0);
}

async function validateDocument(
  document: vscode.TextDocument,
  collection: vscode.DiagnosticCollection,
  caches: Caches
): Promise<void> {
  const config = configuration(document.uri);
  if (!config.get<boolean>("enable", true) || !isSupported(document, config)) {
    collection.delete(document.uri);
    return;
  }

  const context = await loadContext(document, caches);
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
  caches: Caches
): Promise<vscode.Hover | undefined> {
  const config = configuration(document.uri);
  if (!config.get<boolean>("hover", true) || !isSupported(document, config)) return undefined;

  const text = document.getText();
  const attribute = findClassAttributeAt(text, document.offsetAt(position));
  if (!attribute) return undefined;

  const context = await loadContext(document, caches);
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
  { stylesheets, contexts }: Caches
): Promise<TailwindContext | undefined> {
  const config = configuration(document.uri);
  let stylesheet: string | undefined;
  try {
    stylesheet = await findStylesheet(document.uri, config.get<string>("stylesheet", ""), stylesheets);
  } catch (error) {
    console.error(`${diagnosticSource}: failed to find the Tailwind stylesheet`, error);
    return undefined;
  }
  if (!stylesheet) return undefined;

  let context = contexts.get(stylesheet);
  if (!context) {
    context = TailwindContext.create(stylesheet, bundledStylesheets);
    contexts.set(stylesheet, context);
  }
  try {
    return await context;
  } catch (error) {
    if (contexts.get(stylesheet) === context) contexts.delete(stylesheet);
    console.error(`${diagnosticSource}: failed to load ${stylesheet}`, error);
    return undefined;
  }
}

async function findStylesheet(
  documentUri: vscode.Uri,
  configuredPath: string,
  stylesheets: StylesheetLocator
): Promise<string | undefined> {
  const folder = vscode.workspace.getWorkspaceFolder(documentUri);
  if (!folder) return undefined;
  if (configuredPath) {
    return isAbsolute(configuredPath) ? configuredPath : join(folder.uri.fsPath, configuredPath);
  }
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
