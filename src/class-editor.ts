import { basename } from "node:path";
import * as vscode from "vscode";
import {
  createSlots,
  escapeClassName,
  parseSheet,
  planSync,
  renderSheet,
  type Slot,
  type SourceOperation
} from "./class-sheet.js";
import { extractClassAttributes, findClassAttributeAt, type ClassAttribute } from "./extractor.js";
import { selectorCompletionAt } from "./sheet-completion.js";
import type { TailwindContext } from "./tailwind-context.js";

export const editClassesCommand = "tailwindClassEditor.editClasses";
export const editClassesAtCursorCommand = "tailwindClassEditor.editClassesAtCursor";

const scheme = "tailwind-classes";
const syncDelay = 300;

export interface EditClassesArguments {
  uri: string;
  /** Offset of the attribute name in the source document. */
  nameStart: number;
  /** Class whose rule should be revealed first. */
  focus?: string;
}

export function editClassesLink(args: EditClassesArguments): string {
  return `command:${editClassesCommand}?${encodeURIComponent(JSON.stringify([args]))}`;
}

type ContextLoader = (document: vscode.TextDocument) => Promise<TailwindContext | undefined>;

interface Session {
  sheetUri: vscode.Uri;
  source: vscode.TextDocument;
  attributeName: string;
  nameStart: number;
  slots: Slot[];
  context: TailwindContext;
  timer?: NodeJS.Timeout;
}

/**
 * Edits the classes of one attribute as CSS in a peek view below it: a real
 * CSS editor (completion, validation, highlighting) whose rules are kept in
 * sync with the attribute while typing.
 */
export class ClassEditor implements vscode.Disposable {
  private readonly files = new SheetFileSystem();
  private readonly sessions = new Map<string, Session>();
  private readonly disposables: vscode.Disposable[] = [];
  /** Set while this class edits documents itself, to ignore its own changes. */
  private applying = 0;

  constructor(private readonly loadContext: ContextLoader) {
    this.disposables.push(
      vscode.workspace.registerFileSystemProvider(scheme, this.files, { isCaseSensitive: true }),
      vscode.commands.registerCommand(editClassesCommand, (args: EditClassesArguments) => this.open(args)),
      vscode.commands.registerCommand(editClassesAtCursorCommand, () => this.openAtCursor()),
      vscode.languages.registerCompletionItemProvider({ scheme }, this.completions(), ".", ":"),
      vscode.workspace.onDidChangeTextDocument((event) => this.onDidChange(event)),
      vscode.workspace.onDidCloseTextDocument((document) => {
        const session = this.sessions.get(document.uri.toString());
        if (!session) return;
        clearTimeout(session.timer);
        this.sessions.delete(document.uri.toString());
        this.files.delete(document.uri);
      })
    );
  }

  dispose(): void {
    for (const session of this.sessions.values()) clearTimeout(session.timer);
    this.disposables.forEach((disposable) => disposable.dispose());
  }

  private async openAtCursor(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const document = editor.document;
    const offset = document.offsetAt(editor.selection.active);
    const text = document.getText();
    // Anywhere inside the attribute: the nearest attribute that starts before the cursor.
    const attribute =
      findClassAttributeAt(text, offset) ??
      extractClassAttributes(text)
        .filter((candidate) => candidate.nameStart <= offset)
        .filter((candidate) => {
          const last = candidate.candidates[candidate.candidates.length - 1];
          return !last || offset <= last.end + 1;
        })
        .pop();
    if (!attribute) {
      void vscode.window.showInformationMessage("Place the cursor on a class or className attribute.");
      return;
    }
    const focus = attribute.candidates.find((candidate) => offset >= candidate.start && offset <= candidate.end);
    await this.open({ uri: document.uri.toString(), nameStart: attribute.nameStart, focus: focus?.value });
  }

  async open(args: EditClassesArguments): Promise<void> {
    const source = await vscode.workspace.openTextDocument(vscode.Uri.parse(args.uri));
    const attribute = attributeAt(source, args.nameStart);
    if (!attribute) {
      void vscode.window.showWarningMessage("The class attribute has changed. Hover it again.");
      return;
    }

    const context = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: "Indexing Tailwind classes" },
      async () => {
        const loaded = await this.loadContext(source);
        loaded?.warmUp();
        return loaded;
      }
    );
    if (!context) {
      void vscode.window.showWarningMessage("Tailwind stylesheet could not be loaded.");
      return;
    }

    const line = source.positionAt(args.nameStart).line + 1;
    const sheetUri = vscode.Uri.from({
      scheme,
      path: `/${basename(source.uri.path)}/${attribute.name.replace(/^:/, "")}-L${line}.css`,
      query: source.uri.toString()
    });
    const session: Session = {
      sheetUri,
      source,
      attributeName: attribute.name,
      nameStart: args.nameStart,
      slots: createSlots(attribute.candidates.map((candidate) => candidate.value), context),
      context
    };
    const previous = this.sessions.get(sheetUri.toString());
    if (previous) clearTimeout(previous.timer);
    this.sessions.set(sheetUri.toString(), session);

    const rendered = this.render(session);
    const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === sheetUri.toString());
    if (open) {
      await this.replaceSheet(open, rendered.text);
    } else {
      this.files.set(sheetUri, rendered.text);
    }
    const sheet = await vscode.workspace.openTextDocument(sheetUri);

    const focusIndex = Math.max(0, session.slots.findIndex((slot) => slot.classes.includes(args.focus ?? "")));
    const target = sheet.positionAt(rendered.offsets[focusIndex] ?? 0);
    const location = new vscode.Location(sheetUri, new vscode.Range(target, target));
    const editor = vscode.window.visibleTextEditors.find(
      (candidate) => candidate.document.uri.toString() === source.uri.toString()
    );
    if (editor) {
      await vscode.commands.executeCommand(
        "editor.action.peekLocations",
        source.uri,
        source.positionAt(args.nameStart),
        [location],
        "peek"
      );
    } else {
      await vscode.window.showTextDocument(sheet, { viewColumn: vscode.ViewColumn.Beside, selection: location.range });
    }
  }

  /** Completes Tailwind class names (with variants) in sheet selectors. */
  private completions(): vscode.CompletionItemProvider<ClassCompletionItem> {
    return {
      provideCompletionItems: (document, position) => {
        const session = this.sessions.get(document.uri.toString());
        if (!session) return undefined;
        const site = selectorCompletionAt(document.getText(), document.offsetAt(position));
        if (!site) return undefined;

        const range = new vscode.Range(document.positionAt(site.start), document.positionAt(site.end));
        const filter = (name: string): string => (site.escaped ? escapeClassName(name) : name);
        const dot = site.needsDot ? "." : "";
        const items: ClassCompletionItem[] = [];

        session.context.classNames().forEach((name, index) => {
          const candidate = `${site.prefix}${name}`;
          const item = new ClassCompletionItem(candidate, vscode.CompletionItemKind.Constant, {
            candidate,
            context: session.context
          });
          item.range = range;
          item.filterText = filter(candidate);
          item.insertText = `${dot}${escapeClassName(candidate)}${site.needsBody ? " {}" : ""}`;
          item.sortText = `0${String(index).padStart(6, "0")}`;
          items.push(item);
        });

        for (const variant of session.context.variantNames()) {
          const label = `${site.prefix}${variant}:`;
          const item = new ClassCompletionItem(label, vscode.CompletionItemKind.Keyword);
          item.range = range;
          item.filterText = filter(label);
          item.insertText = `${dot}${escapeClassName(label)}`;
          item.sortText = `1${variant}`;
          item.detail = "variant";
          item.command = { command: "editor.action.triggerSuggest", title: "Suggest classes" };
          items.push(item);
        }
        return items;
      },
      resolveCompletionItem: (item) => {
        if (!item.source) return item;
        const css = item.source.context.toCss([item.source.candidate])[0];
        if (css) item.documentation = new vscode.MarkdownString().appendCodeblock(css, "css");
        return item;
      }
    };
  }

  private render(session: Session): ReturnType<typeof renderSheet> {
    const header =
      `${session.attributeName} in ${basename(session.source.uri.path)}. ` +
      "Edit values or class names; changes apply as you type. " +
      "Add a class: start a rule with \".\" and pick a class, or write { declarations }.";
    return renderSheet(header, session.slots, session.context);
  }

  private onDidChange(event: vscode.TextDocumentChangeEvent): void {
    if (this.applying > 0 || event.contentChanges.length === 0) return;
    const key = event.document.uri.toString();

    const session = this.sessions.get(key);
    if (session) {
      clearTimeout(session.timer);
      session.timer = setTimeout(() => void this.sync(session), syncDelay);
      return;
    }

    for (const tracked of this.sessions.values()) {
      if (tracked.source.uri.toString() === key) void this.onSourceChanged(tracked, event);
    }
  }

  /** Applies edits of the sheet to the source attribute. */
  private async sync(session: Session): Promise<void> {
    const sheet = this.sheetDocument(session);
    if (!sheet || !this.sessions.has(session.sheetUri.toString())) return;
    const rules = parseSheet(sheet.getText());
    if (!rules) return;
    const plan = planSync(rules, session.slots, session.context);
    if (plan.pending) return;
    if (plan.source.length === 0 && plan.sheet.length === 0) return;

    const attribute = attributeAt(session.source, session.nameStart);
    if (!attribute) return;
    const previousSlots = session.slots;
    session.slots = plan.slots;

    this.applying += 1;
    try {
      if (plan.source.length) {
        let changes: ReturnType<typeof sourceEdits>;
        try {
          changes = sourceEdits(session.source, attribute, plan.source);
        } catch (error) {
          session.slots = previousSlots;
          void vscode.window.showWarningMessage(String((error as Error).message));
          return;
        }
        const edit = new vscode.WorkspaceEdit();
        for (const change of changes) edit.replace(session.source.uri, change.range, change.text);
        if (!(await vscode.workspace.applyEdit(edit))) {
          session.slots = previousSlots;
          return;
        }
      }
      if (plan.sheet.length) {
        const edit = new vscode.WorkspaceEdit();
        for (const change of plan.sheet) {
          edit.replace(sheet.uri, new vscode.Range(sheet.positionAt(change.start), sheet.positionAt(change.end)), change.text);
        }
        await vscode.workspace.applyEdit(edit);
      }
      await sheet.save();
    } finally {
      this.applying -= 1;
    }
  }

  /** Keeps the session pointing at its attribute and refreshes the sheet after outside edits. */
  private async onSourceChanged(session: Session, event: vscode.TextDocumentChangeEvent): Promise<void> {
    for (const change of event.contentChanges) {
      if (change.rangeOffset + change.rangeLength <= session.nameStart) {
        session.nameStart += change.text.length - change.rangeLength;
      }
    }
    const attribute = attributeAt(session.source, session.nameStart);
    const sheet = this.sheetDocument(session);
    if (!attribute || !sheet) return;

    const current = [...new Set(attribute.candidates.map((candidate) => candidate.value))].join(" ");
    const shown = [...new Set(session.slots.flatMap((slot) => slot.classes))].join(" ");
    if (current === shown) return;
    session.slots = createSlots(attribute.candidates.map((candidate) => candidate.value), session.context);
    await this.replaceSheet(sheet, this.render(session).text);
  }

  private sheetDocument(session: Session): vscode.TextDocument | undefined {
    const key = session.sheetUri.toString();
    return vscode.workspace.textDocuments.find((document) => document.uri.toString() === key);
  }

  private async replaceSheet(sheet: vscode.TextDocument, text: string): Promise<void> {
    if (sheet.getText() === text) return;
    this.applying += 1;
    try {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(sheet.uri, new vscode.Range(0, 0, sheet.lineCount, 0), text);
      await vscode.workspace.applyEdit(edit);
      await sheet.save();
    } finally {
      this.applying -= 1;
    }
  }
}

class ClassCompletionItem extends vscode.CompletionItem {
  constructor(
    label: string,
    kind: vscode.CompletionItemKind,
    readonly source?: { candidate: string; context: TailwindContext }
  ) {
    super(label, kind);
  }
}

function attributeAt(document: vscode.TextDocument, nameStart: number): ClassAttribute | undefined {
  return extractClassAttributes(document.getText()).find((attribute) => attribute.nameStart === nameStart);
}

/** Turns class operations into non-overlapping text edits of the attribute. */
export function sourceEdits(
  document: vscode.TextDocument,
  attribute: ClassAttribute,
  operations: SourceOperation[]
): { range: vscode.Range; text: string }[] {
  const text = document.getText();
  const tokens = attribute.candidates;
  const replacements: { start: number; end: number; text: string }[] = [];
  const deletions: [number, number][] = [];

  const remove = (start: number, end: number): void => {
    let from = start;
    let to = end;
    while (/[ \t]/.test(text[to] ?? "")) to += 1;
    if (to === end) while (from > 0 && /[ \t]/.test(text[from - 1] ?? "")) from -= 1;
    deletions.push([from, to]);
  };

  const removed = new Set<string>();
  for (const operation of operations) {
    if (operation.kind === "append") continue;
    const [first, ...rest] = operation.from;
    for (const token of tokens) {
      if (operation.kind === "replace" && token.value === first) {
        replacements.push({ start: token.start, end: token.end, text: operation.to.join(" ") });
      } else if (token.value === first || rest.includes(token.value)) {
        removed.add(token.value);
        remove(token.start, token.end);
      }
    }
  }

  // New classes go into the attribute's first string (not into a branch of a
  // later ternary): after its last kept class, or into the empty string itself.
  const added = operations.flatMap((operation) => (operation.kind === "append" ? operation.to : []));
  if (added.length) {
    const anchor = tokens.filter((token) => (token.group ?? 0) === 0 && !removed.has(token.value)).pop();
    const replaced = anchor && replacements.find((change) => change.start === anchor.start);
    if (replaced) {
      replaced.text = [replaced.text, ...added].filter(Boolean).join(" ");
    } else if (anchor) {
      replacements.push({ start: anchor.end, end: anchor.end, text: ` ${added.join(" ")}` });
    } else if (attribute.insertAt !== undefined) {
      const before = text[attribute.insertAt - 1] ?? "";
      const glue = /[\s"'`]/.test(before) ? "" : " ";
      replacements.push({ start: attribute.insertAt, end: attribute.insertAt, text: `${glue}${added.join(" ")}` });
    } else {
      throw new Error("This attribute has no string to add classes to");
    }
  }

  // Merge deletions whose surrounding whitespace overlaps.
  deletions.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const deletion of deletions) {
    const last = merged[merged.length - 1];
    if (last && deletion[0] <= last[1]) last[1] = Math.max(last[1], deletion[1]);
    else merged.push([...deletion]);
  }

  return [
    ...replacements,
    ...merged.map(([start, end]) => ({ start, end, text: "" }))
  ].map((change) => ({
    range: new vscode.Range(document.positionAt(change.start), document.positionAt(change.end)),
    text: change.text
  }));
}

/** In-memory files backing the sheets, so they open as writable CSS documents. */
class SheetFileSystem implements vscode.FileSystemProvider {
  private readonly contents = new Map<string, { data: Uint8Array; mtime: number }>();
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;

  set(uri: vscode.Uri, text: string): void {
    this.writeFile(uri, new TextEncoder().encode(text));
  }

  delete(uri: vscode.Uri): void {
    this.contents.delete(uri.toString());
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  stat(uri: vscode.Uri): vscode.FileStat {
    const entry = this.contents.get(uri.toString());
    if (!entry) throw vscode.FileSystemError.FileNotFound(uri);
    return { type: vscode.FileType.File, ctime: entry.mtime, mtime: entry.mtime, size: entry.data.byteLength };
  }

  readFile(uri: vscode.Uri): Uint8Array {
    const entry = this.contents.get(uri.toString());
    if (!entry) throw vscode.FileSystemError.FileNotFound(uri);
    return entry.data;
  }

  writeFile(uri: vscode.Uri, content: Uint8Array): void {
    const existed = this.contents.has(uri.toString());
    this.contents.set(uri.toString(), { data: content, mtime: Date.now() });
    this.emitter.fire([{ type: existed ? vscode.FileChangeType.Changed : vscode.FileChangeType.Created, uri }]);
  }

  readDirectory(): [string, vscode.FileType][] {
    return [];
  }

  createDirectory(): void {}

  rename(): void {
    throw vscode.FileSystemError.NoPermissions("Class sheets cannot be renamed");
  }
}
