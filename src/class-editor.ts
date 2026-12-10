import { basename } from "node:path";
import * as vscode from "vscode";
import { applyEdits, attributeEdits, type AttributeEdits } from "./attribute-edits.js";
import {
  createSlots,
  escapeClassName,
  parseSheet,
  planSync,
  renderSheet,
  type Slot
} from "./class-sheet.js";
import { extractClassAttributes, findClassAttributeAt, type ClassAttribute } from "./extractor.js";
import { selectorCompletionAt } from "./sheet-completion.js";
import type { TailwindContext } from "./tailwind-context.js";

export const editClassesCommand = "tailwindClassEditor.editClasses";
export const editClassesAtCursorCommand = "tailwindClassEditor.editClassesAtCursor";

const scheme = "tailwind-classes";
const syncDelay = 300;
/**
 * Pause in typing after which a sheet is saved, so that it does not stay
 * dirty. Saving runs format on save and other save participants, which must
 * not rewrite the sheet while the user types.
 */
const saveDelay = 1000;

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
  /** A sync is due: set until it starts. */
  timer?: NodeJS.Timeout;
  saveTimer?: NodeJS.Timeout;
  /** A sync is running; another one waits for it (`resync`). */
  syncing?: boolean;
  resync?: boolean;
  /** Edits rejected in a row, e.g. because a document changed meanwhile. */
  rejected?: number;
  /** Last warning shown for an edit that could not be applied. */
  warning?: string;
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
        clearTimeout(session.saveTimer);
        this.sessions.delete(document.uri.toString());
        this.files.delete(document.uri);
      })
    );
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      clearTimeout(session.timer);
      clearTimeout(session.saveTimer);
    }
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
    this.sessions.set(sheetUri.toString(), session);
    if (previous) {
      clearTimeout(previous.timer);
      clearTimeout(previous.saveTimer);
      this.scheduleSave(session);
    }

    const rendered = this.render(session);
    const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === sheetUri.toString());
    if (open) {
      await this.refreshSheet(session, open);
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

  private render(session: Session, slots = session.slots): ReturnType<typeof renderSheet> {
    const header =
      `${session.attributeName} in ${basename(session.source.uri.path)}. ` +
      "Edit values or class names; changes apply as you type. " +
      "Add a class: start a rule with \".\" and pick a class, or write { declarations }.";
    return renderSheet(header, slots, session.context);
  }

  /**
   * Every change counts, including this class's own: a sync after its own
   * sheet edit finds nothing to do, and edits of a source must move the
   * attribute offsets of all its sessions.
   */
  private onDidChange(event: vscode.TextDocumentChangeEvent): void {
    if (event.contentChanges.length === 0) return;
    const key = event.document.uri.toString();

    const session = this.sessions.get(key);
    if (session) {
      this.scheduleSync(session);
      this.scheduleSave(session);
      return;
    }

    for (const tracked of this.sessions.values()) {
      if (tracked.source.uri.toString() === key) this.onSourceChanged(tracked, event);
    }
  }

  private scheduleSync(session: Session): void {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      session.timer = undefined;
      void this.runSync(session);
    }, syncDelay);
  }

  /** Saves the sheet once it has not changed for a while. */
  private scheduleSave(session: Session): void {
    clearTimeout(session.saveTimer);
    session.saveTimer = setTimeout(() => void this.save(session), saveDelay);
  }

  private async save(session: Session): Promise<void> {
    if (this.sessions.get(session.sheetUri.toString()) !== session) return;
    // A sync is due or running: save after it.
    if (session.timer || session.syncing) {
      this.scheduleSave(session);
      return;
    }
    const sheet = this.sheetDocument(session);
    if (!sheet?.isDirty) return;
    try {
      await sheet.save();
    } catch (error) {
      console.error("tailwind-class-editor: saving the sheet failed", error);
    }
  }

  /** Runs one sync of a session at a time; a sync requested meanwhile runs after it. */
  private async runSync(session: Session): Promise<void> {
    if (session.syncing) {
      session.resync = true;
      return;
    }
    session.syncing = true;
    try {
      await this.sync(session);
    } catch (error) {
      console.error("tailwind-class-editor: sync failed", error);
    } finally {
      session.syncing = false;
    }
    if (session.resync) {
      session.resync = false;
      this.scheduleSync(session);
    }
  }

  private warn(session: Session, message: string): void {
    if (session.warning !== message) void vscode.window.showWarningMessage(message);
    session.warning = message;
  }

  /**
   * Applies edits of the sheet to the source attribute. Both documents change
   * in one edit made from the text just read, with no await in between: if
   * either has changed since, VS Code rejects the edit and the sync runs again.
   */
  private async sync(session: Session): Promise<void> {
    const sheet = this.sheetDocument(session);
    if (!sheet || this.sessions.get(session.sheetUri.toString()) !== session) return;
    const rules = parseSheet(sheet.getText());
    if (!rules) return;
    const plan = planSync(rules, session.slots, session.context);
    if (plan.pending) return;
    if (plan.source.length === 0 && plan.sheet.length === 0) return;

    const source = session.source;
    const sourceText = source.getText();
    const attribute = findAttribute(sourceText, session.nameStart);
    if (!attribute) {
      this.warn(session, `${session.attributeName} is no longer where it was. Open Edit in CSS on it again.`);
      return;
    }

    const edit = new vscode.WorkspaceEdit();
    let slots = plan.slots;
    let rendered: string | undefined;
    if (plan.source.length) {
      let changes: AttributeEdits;
      try {
        changes = attributeEdits(sourceText, attribute, plan.source);
      } catch (error) {
        // The source stays as it is; warn once until an edit succeeds.
        this.warn(session, String((error as Error).message));
        return;
      }
      session.warning = undefined;
      for (const change of changes.edits) {
        edit.replace(source.uri, new vscode.Range(source.positionAt(change.start), source.positionAt(change.end)), change.text);
      }
      if (changes.respelled) {
        // A class was written with other quotes: show the classes as written.
        const written = findAttribute(applyEdits(sourceText, changes.edits), session.nameStart);
        if (written) {
          slots = createSlots(written.candidates.map((candidate) => candidate.value), session.context);
          rendered = this.render(session, slots).text;
        }
      }
    }
    if (rendered !== undefined) {
      edit.replace(sheet.uri, new vscode.Range(0, 0, sheet.lineCount, 0), rendered);
    } else {
      for (const change of plan.sheet) {
        edit.replace(sheet.uri, new vscode.Range(sheet.positionAt(change.start), sheet.positionAt(change.end)), change.text);
      }
    }

    // Set before the edit, so that its source change matches what is shown.
    const previous = session.slots;
    session.slots = slots;
    if (!(await vscode.workspace.applyEdit(edit))) {
      if (session.slots === slots) session.slots = previous;
      session.rejected = (session.rejected ?? 0) + 1;
      if (session.rejected < 3) this.scheduleSync(session);
      else this.warn(session, `The change could not be applied to ${basename(source.uri.path)}.`);
      return;
    }
    session.rejected = 0;
  }

  /** Keeps the session pointing at its attribute and refreshes the sheet after outside edits. */
  private onSourceChanged(session: Session, event: vscode.TextDocumentChangeEvent): void {
    for (const change of event.contentChanges) {
      if (change.rangeOffset + change.rangeLength <= session.nameStart) {
        session.nameStart += change.text.length - change.rangeLength;
      }
    }
    const attribute = findAttribute(event.document.getText(), session.nameStart);
    const sheet = this.sheetDocument(session);
    if (!attribute || !sheet) return;

    const current = [...new Set(attribute.candidates.map((candidate) => candidate.value))].join(" ");
    const shown = [...new Set(session.slots.flatMap((slot) => slot.classes))].join(" ");
    if (current === shown) return;
    session.slots = createSlots(attribute.candidates.map((candidate) => candidate.value), session.context);
    this.refreshSheet(session, sheet).catch((error) => console.error("tailwind-class-editor: refresh failed", error));
  }

  private sheetDocument(session: Session): vscode.TextDocument | undefined {
    const key = session.sheetUri.toString();
    return vscode.workspace.textDocuments.find((document) => document.uri.toString() === key);
  }

  /**
   * Renders the session's classes into the sheet. Retried when the sheet
   * changed meanwhile: a sheet left behind its slots would make the next sync
   * undo the source change that the slots already show.
   */
  private async refreshSheet(session: Session, sheet: vscode.TextDocument): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const text = this.render(session).text;
      if (sheet.isClosed || sheet.getText() === text) return;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(sheet.uri, new vscode.Range(0, 0, sheet.lineCount, 0), text);
      if (await vscode.workspace.applyEdit(edit)) return;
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
  return findAttribute(document.getText(), nameStart);
}

function findAttribute(text: string, nameStart: number): ClassAttribute | undefined {
  return extractClassAttributes(text).find((attribute) => attribute.nameStart === nameStart);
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
