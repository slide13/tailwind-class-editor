import { isAbsolute, join } from "node:path";
import * as vscode from "vscode";
import bundledStylesheets from "virtual:tailwind-stylesheets";
import { validateText } from "./diagnostics.js";
import { findClassAttributeAt } from "./extractor.js";
import { ClassEditor, editClassesCommand, editClassesLink } from "./class-editor.js";
import { renderAttributeCss } from "./hover.js";
import { TailwindContext } from "./tailwind-context.js";

const diagnosticSource = "tailwind-class-editor";

export function activate(extensionContext: vscode.ExtensionContext): void {
  const diagnostics = vscode.languages.createDiagnosticCollection(diagnosticSource);
  const timers = new Map<string, NodeJS.Timeout>();
  const contexts = new Map<string, Promise<TailwindContext>>();

  const clearContexts = (): void => {
    contexts.clear();
    for (const document of vscode.workspace.textDocuments) schedule(document, 0);
  };

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.css");
  watcher.onDidChange(clearContexts);
  watcher.onDidCreate(clearContexts);
  watcher.onDidDelete(clearContexts);

  const schedule = (document: vscode.TextDocument, delay?: number): void => {
    const key = document.uri.toString();
    const existing = timers.get(key);
    if (existing) clearTimeout(existing);
    const debounce = delay ?? configuration().get<number>("debounce", 200);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      void validateDocument(document, diagnostics, contexts);
    }, debounce));
  };

  const hoverProvider: vscode.HoverProvider = {
    provideHover: (document, position) => provideClassListHover(document, position, contexts)
  };

  extensionContext.subscriptions.push(
    diagnostics,
    watcher,
    new ClassEditor((document) => loadContext(document, contexts)),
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
      clearContexts();
    }),
    { dispose: () => timers.forEach(clearTimeout) }
  );

  for (const document of vscode.workspace.textDocuments) schedule(document, 0);
}

async function validateDocument(
  document: vscode.TextDocument,
  collection: vscode.DiagnosticCollection,
  contexts: Map<string, Promise<TailwindContext>>
): Promise<void> {
  const config = configuration(document.uri);
  if (!config.get<boolean>("enable", true) || !isSupported(document, config)) {
    collection.delete(document.uri);
    return;
  }

  const context = await loadContext(document, contexts);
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
  contexts: Map<string, Promise<TailwindContext>>
): Promise<vscode.Hover | undefined> {
  const config = configuration(document.uri);
  if (!config.get<boolean>("hover", true) || !isSupported(document, config)) return undefined;

  const text = document.getText();
  const attribute = findClassAttributeAt(text, document.offsetAt(position));
  if (!attribute) return undefined;

  const context = await loadContext(document, contexts);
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
  contexts: Map<string, Promise<TailwindContext>>
): Promise<TailwindContext | undefined> {
  const config = configuration(document.uri);
  const stylesheet = await findStylesheet(document.uri, config.get<string>("stylesheet", ""));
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
  configuredPath: string
): Promise<string | undefined> {
  const folder = vscode.workspace.getWorkspaceFolder(documentUri);
  if (!folder) return undefined;
  if (configuredPath) {
    return isAbsolute(configuredPath) ? configuredPath : join(folder.uri.fsPath, configuredPath);
  }

  const files = await vscode.workspace.findFiles(
    new vscode.RelativePattern(folder, "**/*.css"),
    "**/{node_modules,dist,build,.git}/**",
    100
  );
  for (const file of files) {
    const bytes = await vscode.workspace.fs.readFile(file);
    const contents = new TextDecoder().decode(bytes);
    if (
      /@import\s+["']tailwindcss(?:\/[^"']*)?["']/.test(contents) ||
      /@(theme|utility)\b/.test(contents)
    ) {
      return file.fsPath;
    }
  }
  return undefined;
}

function configuration(scope?: vscode.Uri): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("tailwindClassEditor", scope);
}

export function deactivate(): void {}
