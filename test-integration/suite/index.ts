import * as assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";

async function waitForDiagnostics(uri: vscode.Uri, timeoutMs = 20000): Promise<vscode.Diagnostic[]> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const diagnostics = vscode.languages
      .getDiagnostics(uri)
      .filter((d) => d.source === "tailwind-class-editor");
    if (diagnostics.length > 0) return diagnostics;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return [];
}

async function check(relativePath: string, expected: string[]): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "fixture workspace is not open");
  const uri = vscode.Uri.joinPath(folder.uri, relativePath);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);

  const diagnostics = await waitForDiagnostics(uri);
  const reported = diagnostics.map((d) => document.getText(d.range)).sort();
  assert.deepEqual(reported, [...expected].sort(), `${relativePath}: unexpected diagnostics`);
  for (const d of diagnostics) {
    assert.equal(d.code, "unknown-tailwind-class");
    assert.equal(d.severity, vscode.DiagnosticSeverity.Warning);
  }
  console.log(`  ✓ ${relativePath}: ${reported.join(", ")}`);
}

async function checkLiveEdit(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const uri = vscode.Uri.joinPath(folder.uri, "src/index.html");
  const editor = await vscode.window.showTextDocument(uri);
  const document = editor.document;
  const range = new vscode.Range(0, 0, document.lineCount, 0);
  await editor.edit((edit) => edit.replace(range, '<div class="flex another-typo"></div>\n'));

  const started = Date.now();
  let reported: string[] = [];
  while (Date.now() - started < 10000) {
    reported = vscode.languages.getDiagnostics(uri).map((d) => document.getText(d.range));
    if (reported.length === 1 && reported[0] === "another-typo") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(reported, ["another-typo"], "diagnostics were not refreshed after an edit");
  await vscode.commands.executeCommand("workbench.action.files.revert");
  console.log("  ✓ live edit refreshes diagnostics");
}

async function checkClassListHover(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const uri = vscode.Uri.joinPath(folder.uri, "src/App.tsx");
  const document = await vscode.workspace.openTextDocument(uri);
  const offset = document.getText().indexOf("className") + 2;
  const position = document.positionAt(offset);

  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    uri,
    position
  );
  const text = hovers
    .flatMap((hover) => hover.contents)
    .map((content) => (typeof content === "string" ? content : content.value))
    .join("\n");

  assert.match(text, /\.p-4 \{\s+padding: calc\(var\(--spacing\) \* 4\) \/\* 1rem = 16px \*\/;/);
  assert.match(text, /\.bg-brand \{\s+background-color: var\(--color-brand\) \/\* #6d28d9 \*\/;/);
  assert.match(text, /\/\* not-a-class: unknown Tailwind CSS class \*\//);
  assert.match(text, /command:tailwindClassEditor\.editClasses\?/, "edit links are missing");
  console.log("  ✓ hover over className lists the CSS of all classes");
}

async function waitFor(condition: () => boolean, message: string, timeoutMs = 10000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) assert.fail(message);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function editSheet(sheet: vscode.TextDocument, from: string, to: string): Promise<void> {
  const offset = sheet.getText().indexOf(from);
  assert.ok(offset >= 0, `"${from}" not found in:\n${sheet.getText()}`);
  const edit = new vscode.WorkspaceEdit();
  edit.replace(sheet.uri, new vscode.Range(sheet.positionAt(offset), sheet.positionAt(offset + from.length)), to);
  assert.ok(await vscode.workspace.applyEdit(edit));
}

async function checkClassSheet(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const uri = vscode.Uri.joinPath(folder.uri, "src/index.html");
  const editor = await vscode.window.showTextDocument(uri);
  const document = editor.document;
  const source = (): string => document.getText();

  await vscode.commands.executeCommand("tailwindClassEditor.editClasses", {
    uri: uri.toString(),
    nameStart: source().indexOf("class"),
    focus: "bg-brand"
  });
  const sheet = vscode.workspace.textDocuments.find((d) => d.uri.scheme === "tailwind-classes");
  assert.ok(sheet, "class sheet was not opened");
  assert.equal(sheet.languageId, "css");
  assert.match(sheet.getText(), /\.flex \{\n {2}display: flex;\n\}/);
  assert.match(sheet.getText(), /\.hover\\:underline \{/);

  await editSheet(sheet, "display: flex;", "display: grid;\n  gap: 1.5rem;");
  await waitFor(() => source().includes('class="grid gap-6 bg-brand'), `values edit not applied: ${source()}`);
  await waitFor(() => sheet.getText().includes(".grid.gap-6 {"), "selector not renamed");

  await editSheet(sheet, ".bg-brand {", ".bg-red-500 {");
  await waitFor(() => source().includes("gap-6 bg-red-500 typo-class"), `selector edit not applied: ${source()}`);
  await waitFor(() => sheet.getText().includes("background-color: oklch("), "values not refreshed");

  const typo = sheet.getText().indexOf(".typo-class {");
  await editSheet(sheet, sheet.getText().slice(typo, sheet.getText().indexOf("}", typo) + 2), "");
  await waitFor(() => source().includes('class="grid gap-6 bg-red-500 hover:underline"'), `rule removal not applied: ${source()}`);

  const end = sheet.getText().length;
  const append = async (text: string): Promise<void> => {
    const edit = new vscode.WorkspaceEdit();
    edit.insert(sheet.uri, sheet.positionAt(sheet.getText().length), text);
    assert.ok(await vscode.workspace.applyEdit(edit));
  };

  await append("\n.md:fl");
  const completions = await vscode.commands.executeCommand<vscode.CompletionList>(
    "vscode.executeCompletionItemProvider",
    sheet.uri,
    sheet.positionAt(sheet.getText().length)
  );
  const flex = completions.items.find((item) => item.label === "md:flex");
  assert.ok(flex, "md:flex is not offered");
  assert.equal(flex.insertText, "md\\:flex {}");
  const typed = sheet.getText().slice(end);
  await editSheet(sheet, typed, "\n.md\\:flex {}\n");
  await waitFor(() => source().includes("hover:underline md:flex"), `new class not added: ${source()}`);
  await waitFor(() => /\.md\\:flex \{\n {2}display: flex;\n\}/.test(sheet.getText()), "new rule not filled");

  await append("\n{ padding-left: 12px; }\n");
  await waitFor(() => source().includes("md:flex pl-3"), `declarations-only rule not added: ${source()}`);
  await waitFor(() => sheet.getText().includes(".pl-3 { padding-left: 12px; }"), "new rule not named");

  await vscode.commands.executeCommand("closeReferenceSearch");
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.files.revert");
  console.log("  ✓ editing the class sheet rewrites and adds classes in the source");
}

async function checkEmptyAttribute(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const uri = vscode.Uri.joinPath(folder.uri, "src/Empty.tsx");
  const editor = await vscode.window.showTextDocument(uri);
  const document = editor.document;

  await vscode.commands.executeCommand("tailwindClassEditor.editClasses", {
    uri: uri.toString(),
    nameStart: document.getText().indexOf("className")
  });
  const sheet = vscode.workspace.textDocuments.find(
    (d) => d.uri.scheme === "tailwind-classes" && d.uri.path.startsWith("/Empty.tsx/")
  );
  assert.ok(sheet, "class sheet was not opened");
  const edit = new vscode.WorkspaceEdit();
  edit.insert(sheet.uri, sheet.positionAt(sheet.getText().length), "\n.flex {}\n.p-4 {}\n");
  assert.ok(await vscode.workspace.applyEdit(edit));
  await waitFor(() => document.getText().includes('className="flex p-4"'), `classes not added: ${document.getText()}`);

  await vscode.commands.executeCommand("closeReferenceSearch");
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.files.revert");
  console.log("  ✓ classes can be added to an empty attribute");
}

async function openSheet(uri: vscode.Uri, nameStart: number): Promise<vscode.TextDocument> {
  await vscode.commands.executeCommand("tailwindClassEditor.editClasses", { uri: uri.toString(), nameStart });
  const line = (await vscode.workspace.openTextDocument(uri)).positionAt(nameStart).line + 1;
  const name = uri.path.split("/").pop();
  const sheet = vscode.workspace.textDocuments.find(
    (d) => d.uri.scheme === "tailwind-classes" && d.uri.path.startsWith(`/${name}/`) && d.uri.path.endsWith(`-L${line}.css`)
  );
  assert.ok(sheet, "class sheet was not opened");
  return sheet;
}

async function appendToSheet(sheet: vscode.TextDocument, text: string): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.insert(sheet.uri, sheet.positionAt(sheet.getText().length), text);
  assert.ok(await vscode.workspace.applyEdit(edit));
}

async function checkQuotesAndConditions(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const uri = vscode.Uri.joinPath(folder.uri, "src/Quotes.tsx");
  const editor = await vscode.window.showTextDocument(uri);
  const document = editor.document;
  const original = document.getText();

  // A class with single quotes goes into a single-quoted JSX attribute with its quotes swapped.
  const quoted = await openSheet(uri, original.indexOf("className='flex'"));
  await appendToSheet(quoted, "\n.before\\:content-\\[\\'OK\\'\\] {}\n");
  await waitFor(
    () => document.getText().includes(`className='flex before:content-["OK"]'`),
    `quoted class not written: ${document.getText()}`
  );
  await waitFor(() => quoted.getText().includes('.before\\:content-\\[\\"OK\\"\\] {'), `sheet not respelled:\n${quoted.getText()}`);
  await vscode.commands.executeCommand("closeReferenceSearch");

  // No string of a ternary always applies: the source is left alone.
  await vscode.window.showTextDocument(document);
  const ternary = await openSheet(uri, document.getText().indexOf("className={status"));
  await appendToSheet(ternary, "\n.p-4 {}\n");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.ok(document.getText().includes('className={status === "ready" ? "grid" : "hidden"}'), document.getText());

  await vscode.commands.executeCommand("closeReferenceSearch");
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.files.revert");
  console.log("  ✓ quoted classes are respelled and ternaries are left alone");
}

async function closeSheetAndRevert(document: vscode.TextDocument): Promise<void> {
  await vscode.commands.executeCommand("closeReferenceSearch");
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("workbench.action.files.revert");
}

async function checkEditDuringSave(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const uri = vscode.Uri.joinPath(folder.uri, "src/Sync.tsx");
  const document = (await vscode.window.showTextDocument(uri)).document;
  const sheet = await openSheet(uri, document.getText().indexOf("className"));

  // Hold the sheet's save, as slow format on save would, and type on meanwhile.
  let armed = true;
  let held: Promise<unknown> | undefined;
  const listener = vscode.workspace.onWillSaveTextDocument((event) => {
    if (!armed || event.document.uri.toString() !== sheet.uri.toString()) return;
    armed = false;
    setTimeout(() => void editSheet(sheet, "padding: 1rem;", "padding: 2rem;"), 100);
    held = new Promise((resolve) => setTimeout(resolve, 700));
    event.waitUntil(held);
  });
  try {
    await editSheet(sheet, "display: flex;", "display: grid;");
    await waitFor(() => document.getText().includes('className="grid p-8"'), `edit made during a save was lost: ${document.getText()}`);
    // Let the held save finish, so that it does not end during the next check.
    await held;
  } finally {
    listener.dispose();
  }

  await closeSheetAndRevert(document);
  console.log("  ✓ edits made while the sheet is saved are applied");
}

async function checkSaveAfterPause(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const uri = vscode.Uri.joinPath(folder.uri, "src/Sync.tsx");
  const document = (await vscode.window.showTextDocument(uri)).document;
  const sheet = await openSheet(uri, document.getText().indexOf("className"));
  let saves = 0;
  const listener = vscode.workspace.onDidSaveTextDocument((saved) => {
    if (saved.uri.toString() === sheet.uri.toString()) saves += 1;
  });
  try {
    await editSheet(sheet, "padding: 1rem;", "padding: 2rem;");
    await waitFor(() => document.getText().includes('className="flex p-8"'), `edit not applied: ${document.getText()}`);
    // Saving runs format on save: not right after a sync, while the user may still be typing.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(saves, 0, "the sheet was saved right after the sync");
    await waitFor(() => saves > 0 && !sheet.isDirty, "the sheet was not saved after typing paused", 5000);
  } finally {
    listener.dispose();
  }

  await closeSheetAndRevert(document);
  console.log("  ✓ the sheet is saved once typing pauses");
}

async function checkTwoSheetsOfOneFile(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const uri = vscode.Uri.joinPath(folder.uri, "src/Sync.tsx");
  const document = (await vscode.window.showTextDocument(uri)).document;
  const text = document.getText();
  const upper = await openSheet(uri, text.indexOf("className"));
  await vscode.window.showTextDocument(document);
  const lower = await openSheet(uri, text.lastIndexOf("className"));

  // The upper attribute grows; the lower sheet must still find its attribute.
  await editSheet(upper, "display: flex;", "display: grid;\n  gap: 1rem;");
  await waitFor(() => document.getText().includes('className="grid gap-4 p-4"'), `upper edit not applied: ${document.getText()}`);
  await editSheet(lower, "margin: 0.5rem;", "margin: 1rem;");
  await waitFor(() => document.getText().includes('className="m-4"'), `lower sheet lost its attribute: ${document.getText()}`);

  await closeSheetAndRevert(document);
  console.log("  ✓ two sheets of one file stay in sync");
}

async function checkPluginReload(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const plugin = vscode.Uri.joinPath(folder.uri, "plugin.mjs");
  const page = vscode.Uri.joinPath(folder.uri, "src/Plugin.html");
  await check("src/Plugin.html", ["from-plugin-2"]);

  const original = await vscode.workspace.fs.readFile(plugin);
  const changed = new TextDecoder()
    .decode(original)
    .replace('".from-plugin": { color: "teal" }', '$&, ".from-plugin-2": { color: "teal" }');
  try {
    await vscode.workspace.fs.writeFile(plugin, new TextEncoder().encode(changed));
    await waitFor(
      () => vscode.languages.getDiagnostics(page).every((d) => d.source !== "tailwind-class-editor"),
      "from-plugin-2 is still reported after the plugin changed",
      20000
    );
  } finally {
    await vscode.workspace.fs.writeFile(plugin, original);
  }
  console.log("  ✓ a changed ES module plugin is loaded again");
}

async function checkUntitled(): Promise<void> {
  const document = await vscode.workspace.openTextDocument({
    language: "html",
    content: '<div class="flex untitled-typo"></div>\n'
  });
  await vscode.window.showTextDocument(document);
  try {
    const diagnostics = await waitForDiagnostics(document.uri, 10000);
    const reported = diagnostics.map((d) => document.getText(d.range));
    assert.deepEqual(reported, ["untitled-typo"], "an untitled document is not checked with the first folder's stylesheet");
  } finally {
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  }
  console.log("  ✓ an untitled document is checked with the first folder's stylesheet");
}

async function checkOutsideFolder(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const directory = await mkdtemp(join(tmpdir(), "tailwind-class-editor-"));
  const file = vscode.Uri.file(join(directory, "Outside.html"));
  await vscode.workspace.fs.writeFile(file, new TextEncoder().encode('<div class="flex outside-typo"></div>\n'));
  const settings = vscode.workspace.getConfiguration("tailwindClassEditor");
  try {
    const document = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(document);
    await settings.update("stylesheet", vscode.Uri.joinPath(folder.uri, "app.css").fsPath, vscode.ConfigurationTarget.Global);
    const reported = (await waitForDiagnostics(file, 10000)).map((d) => document.getText(d.range));
    assert.deepEqual(reported, ["outside-typo"], "a file outside the folders is not checked with an absolute stylesheet");
  } finally {
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await settings.update("stylesheet", undefined, vscode.ConfigurationTarget.Global);
    await rm(directory, { recursive: true, force: true });
  }
  console.log("  ✓ a file outside the folders is checked with an absolute stylesheet path");
}

async function checkClosedWhileLoading(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const plugin = vscode.Uri.joinPath(folder.uri, "src/Plugin.html");
  await vscode.window.showTextDocument(plugin);
  const closing = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder.uri, "src/Closing.html"));
  const reported = (uri: vscode.Uri): string[] =>
    vscode.languages
      .getDiagnostics(uri)
      .filter((d) => d.source === "tailwind-class-editor")
      .map((d) => d.message);
  await waitFor(() => reported(closing.uri).length > 0, "src/Closing.html was not checked");

  const settings = vscode.workspace.getConfiguration("tailwindClassEditor");
  try {
    // slow/app.css takes three seconds to load, and has no from-plugin.
    await settings.update("stylesheet", "slow/app.css", vscode.ConfigurationTarget.Global);
    await waitFor(() => reported(closing.uri).length === 0, "warnings were kept after the settings changed");
    await new Promise((resolve) => setTimeout(resolve, 500));
    // Closes the document and opens it again as plain text.
    await vscode.languages.setTextDocumentLanguage(closing, "plaintext");
    await waitFor(
      () => reported(plugin).some((message) => message.includes('"from-plugin"')),
      "slow/app.css was not loaded",
      20000
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(reported(closing.uri), [], "a check that started before the document was closed reported warnings");
  } finally {
    await settings.update("stylesheet", undefined, vscode.ConfigurationTarget.Global);
  }
  console.log("  ✓ a document closed while the stylesheet loads gets no warnings");
}

export async function run(): Promise<void> {
  console.log("Tailwind CSS Class Editor integration tests");
  await check("src/index.html", ["typo-class"]);
  await check("src/App.tsx", ["not-a-class"]);
  await checkLiveEdit();
  await checkClassListHover();
  await checkClassSheet();
  await checkEmptyAttribute();
  await checkQuotesAndConditions();
  await checkEditDuringSave();
  await checkSaveAfterPause();
  await checkTwoSheetsOfOneFile();
  await checkPluginReload();
  await checkUntitled();
  await checkOutsideFolder();
  await checkClosedWhileLoading();
}
