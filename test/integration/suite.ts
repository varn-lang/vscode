import * as assert from "node:assert/strict";
import * as path from "node:path";
import * as vscode from "vscode";
import type { VnExtensionApi } from "../../extension.js";

const EXTENSION_ID = "Varn.vn-language";
const SERVER_TIMEOUT_MS = 90_000;

interface Case {
    name: string;
    run: () => Promise<void>;
}

const cases: Case[] = [];
function test(name: string, run: () => Promise<void>): void {
    cases.push({ name, run });
}

function workspaceFile(name: string): vscode.Uri {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "the test workspace folder is open");
    return vscode.Uri.file(path.join(folder.uri.fsPath, name));
}

async function until<T>(description: string, probe: () => Promise<T | undefined> | T | undefined, timeoutMs = SERVER_TIMEOUT_MS): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await probe();
        if (value !== undefined) return value;
        if (Date.now() > deadline) assert.fail(`timed out after ${timeoutMs} ms waiting for ${description}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
}

async function activate(): Promise<vscode.Extension<unknown>> {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, `${EXTENSION_ID} is installed in the host`);
    const document = await vscode.workspace.openTextDocument(workspaceFile("hello.vn"));
    await vscode.window.showTextDocument(document);
    await extension.activate();
    return extension;
}

test("the extension activates when a .vn file is open", async () => {
    const extension = await activate();
    assert.equal(extension.isActive, true);
});

test(".vn files use the vn language id", async () => {
    const document = await vscode.workspace.openTextDocument(workspaceFile("hello.vn"));
    assert.equal(document.languageId, "vn");
});

test("every command in the manifest is registered once activated", async () => {
    const extension = await activate();
    const declared = (extension.packageJSON.contributes.commands as { command: string }[]).map((c) => c.command);
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = declared.filter((id) => !registered.has(id));
    assert.deepEqual(missing, [], `declared but not registered: ${missing.join(", ")}`);
});

test("settings have the vn section with the manifest defaults", async () => {
    await activate();
    const config = vscode.workspace.getConfiguration("vn");
    assert.equal(config.get("buildMode"), "release");
    assert.equal(config.get("codeLens.enabled"), true);
});

test("the language server answers a hover with a vn code block", async () => {
    await activate();
    const uri = workspaceFile("hello.vn");
    const hovers = await until("a hover from the language server", async () => {
        const result = await vscode.commands.executeCommand<vscode.Hover[]>(
            "vscode.executeHoverProvider",
            uri,
            new vscode.Position(0, 10),
        );
        return result && result.length > 0 ? result : undefined;
    });
    const text = hovers
        .flatMap((hover) => hover.contents)
        .map((content) => (typeof content === "string" ? content : content.value))
        .join("\n");
    assert.match(text, /```vn\n/, `hover should tag its code block as vn, got: ${text}`);
    assert.match(text, /greet/);
});

test("diagnostics from the server carry the vn source", async () => {
    await activate();
    const uri = workspaceFile("broken.vn");
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document);
    const diagnostics = await until("diagnostics for broken.vn", () => {
        const found = vscode.languages.getDiagnostics(uri);
        return found.length > 0 ? found : undefined;
    });
    assert.ok(
        diagnostics.some((d) => d.severity === vscode.DiagnosticSeverity.Error),
        "the type error is reported as an error",
    );
    assert.ok(
        diagnostics.every((d) => d.source === "vn" || d.source === "vn-lint"),
        `every diagnostic has source vn or vn-lint, got ${diagnostics.map((d) => d.source).join(", ")}`,
    );
    assert.ok(
        diagnostics.filter((d) => d.severity === vscode.DiagnosticSeverity.Error).every((d) => d.source === "vn"),
        "the errors come from the compiler",
    );
});

async function applyEdits(document: vscode.TextDocument, edits: vscode.TextEdit[]): Promise<string> {
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.set(document.uri, edits);
    assert.equal(await vscode.workspace.applyEdit(workspaceEdit), true, "the edits apply");
    return document.getText();
}

async function openFixture(name: string): Promise<vscode.TextDocument> {
    await activate();
    const document = await vscode.workspace.openTextDocument(workspaceFile(name));
    await vscode.window.showTextDocument(document);
    return document;
}

async function revert(): Promise<void> {
    await vscode.commands.executeCommand("workbench.action.files.revert");
}

test("document formatting comes from vn fmt and is stable", async () => {
    const document = await openFixture("unformatted.vn");
    const options = { tabSize: 4, insertSpaces: true };
    const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>("vscode.executeFormatDocumentProvider", document.uri, options);
    assert.ok(edits && edits.length > 0, "the unformatted file produces edits");
    const text = await applyEdits(document, edits);
    assert.match(text, /function add\(a: int, b: int\): int \{\n    return a \+ b\n\}/);
    assert.match(text, /function mul\(a: int, b: int\): int \{/);
    const again = await vscode.commands.executeCommand<vscode.TextEdit[]>("vscode.executeFormatDocumentProvider", document.uri, options);
    assert.deepEqual(again ?? [], [], "formatting an already formatted file changes nothing");
    await revert();
});

test("range formatting only touches the selected lines", async () => {
    const document = await openFixture("unformatted.vn");
    const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
        "vscode.executeFormatRangeProvider",
        document.uri,
        new vscode.Range(0, 0, 2, 1),
        { tabSize: 4, insertSpaces: true },
    );
    assert.ok(edits && edits.length > 0, "the selected function produces edits");
    const text = await applyEdits(document, edits);
    assert.match(text, /function add\(a: int, b: int\): int \{/, "the selected function is formatted");
    assert.match(text, /function {3}mul\(a:int,b:int\):int\{/, "the function outside the range is untouched");
    await revert();
});

test("the linter findings are published beside the compiler diagnostics", async () => {
    const document = await openFixture("lint.vn");
    const diagnostics = await until("lint diagnostics for lint.vn", () => {
        const found = vscode.languages.getDiagnostics(document.uri).filter((d) => d.source === "vn-lint");
        return found.length >= 2 ? found : undefined;
    });
    const codes = diagnostics.map((d) => String((d.code as { value?: unknown } | string | number | undefined) instanceof Object ? (d.code as { value: unknown }).value : d.code));
    assert.ok(codes.includes("VN6002"), `prefer-const is reported, got ${codes.join(", ")}`);
    assert.ok(codes.includes("VN6001"), `the unused catch binding is reported, got ${codes.join(", ")}`);
});

test("each lint fix is offered as a quick fix", async () => {
    const document = await openFixture("lint.vn");
    const diagnostics = await until("lint diagnostics for lint.vn", () => {
        const found = vscode.languages.getDiagnostics(document.uri).filter((d) => d.source === "vn-lint");
        return found.length >= 2 ? found : undefined;
    });
    const letLine = diagnostics.find((d) => d.range.start.line === 1);
    assert.ok(letLine, "prefer-const sits on the let");
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        document.uri,
        letLine.range,
        vscode.CodeActionKind.QuickFix.value,
    );
    const fix = actions.find((action) => action.title.includes("const"));
    assert.ok(fix?.edit, `a const quick fix with an edit, got ${actions.map((action) => action.title).join(", ")}`);
    assert.equal(await vscode.workspace.applyEdit(fix.edit), true);
    assert.match(document.getText(), /const answer = 42;/);
    await revert();
});

test("Varn: Fix Lint Problems applies every auto-fixable finding", async () => {
    const document = await openFixture("lint.vn");
    await until("lint diagnostics for lint.vn", () => {
        const found = vscode.languages.getDiagnostics(document.uri).filter((d) => d.source === "vn-lint");
        return found.length >= 2 ? found : undefined;
    });
    await vscode.commands.executeCommand("vn.fixLint");
    await until("the fixes in the buffer", () => (document.getText().includes("const answer") ? true : undefined), 20_000);
    const text = document.getText();
    assert.match(text, /const answer = 42;/);
    assert.match(text, /\} catch \{/, "the unused catch binding is gone");
    await revert();
});

test("the stdlib is browsable through the vn-std file system", async () => {
    await activate();
    const fs = vscode.workspace.fs;
    const entries = await until("the std listing", async () => {
        try {
            return await fs.readDirectory(vscode.Uri.parse("vn-std:/std"));
        } catch {
            return undefined;
        }
    });

    const roots = await fs.readDirectory(vscode.Uri.parse("vn-std:/"));
    assert.deepEqual(roots.map(([name]) => name).sort(), ["core", "runtime", "std"]);

    const names = new Map(entries);
    assert.equal(names.get("cli"), vscode.FileType.Directory, "std:cli/* modules appear as the cli directory");
    assert.equal(names.get("cli.vn"), vscode.FileType.File, "std:cli appears as cli.vn");
    assert.ok(![...names.keys()].some((name) => name.includes("/")), "no entry name contains a slash");

    const nested = await fs.readDirectory(vscode.Uri.parse("vn-std:/std/cli"));
    assert.ok(nested.some(([name]) => name === "args.vn"), "std:cli/args is cli/args.vn");

    const stat = await fs.stat(vscode.Uri.parse("vn-std:/std/cli/args.vn"));
    assert.equal(stat.type, vscode.FileType.File);
    const bytes = await fs.readFile(vscode.Uri.parse("vn-std:/std/cli/args.vn"));
    assert.ok(bytes.length > 0, "the nested module is readable");

    await assert.rejects(Promise.resolve(fs.readFile(vscode.Uri.parse("vn-std:/std/does-not-exist.vn"))));
});

test("the task provider offers build, check and test", async () => {
    await activate();
    const tasks = await vscode.tasks.fetchTasks({ type: "vn" });
    assert.deepEqual(tasks.map((task) => task.definition.task).sort(), ["build", "check", "test"]);
});

test("the sidebar views open without error", async () => {
    await activate();
    for (const id of ["vn-status", "vn-actions", "vn-ast"]) {
        await vscode.commands.executeCommand(`${id}.focus`);
    }
});

const IR_SCHEMES: Record<string, string> = {
    "vn.showSSA": "vn-ssa",
    "vn.showBytecode": "vn-bytecode",
    "vn.showMachineCode": "vn-asm",
    "vn.showClif": "vn-clif",
};

async function openIrDocument(command: string, file = "hello.vn"): Promise<vscode.TextDocument> {
    await activate();
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(workspaceFile(file)), { viewColumn: vscode.ViewColumn.One });
    await vscode.commands.executeCommand(command, workspaceFile(file));
    const scheme = IR_SCHEMES[command];
    return until(
        `the ${scheme} document (open: ${vscode.workspace.textDocuments.map((document) => `${document.uri.scheme}:${document.getText().length}`).join(", ")})`,
        () => vscode.workspace.textDocuments.find((document) => document.uri.scheme === scheme && document.getText().length > 20),
        60_000,
    );
}

async function symbolsOf(document: vscode.TextDocument): Promise<vscode.DocumentSymbol[]> {
    return until("document symbols", async () => {
        const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>("vscode.executeDocumentSymbolProvider", document.uri);
        return symbols && symbols.length > 0 ? symbols : undefined;
    });
}

test("the bytecode opens in a native editor with its own language, outline and definitions", async () => {
    const document = await openIrDocument("vn.showBytecode");
    assert.equal(document.languageId, "vn-bytecode");
    assert.match(document.getText(), /^fn <module> /);
    const symbols = await symbolsOf(document);
    assert.ok(
        symbols.some((symbol) => symbol.name === "greet" && symbol.kind === vscode.SymbolKind.Function),
        `functions in the outline: ${symbols.map((symbol) => symbol.name).join(", ")}`,
    );
    const lines = document.getText().split("\n");
    const useLine = lines.findIndex((line) => /LoadStaticFn\s+r\d+ = #0/.test(line));
    assert.ok(useLine >= 0, "the module loads the function constant #0");
    const column = lines[useLine].indexOf("#0") + 1;
    const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        document.uri,
        new vscode.Position(useLine, column),
    );
    assert.equal(definitions.length, 1, "the constant has one definition");
    assert.match(document.lineAt(definitions[0].range.start.line).text, /^\s+#0\s/);
});

test("the SSA opens in a native editor with blocks, folding, references and hovers", async () => {
    const document = await openIrDocument("vn.showSSA");
    assert.equal(document.languageId, "vn-ssa");
    const symbols = await symbolsOf(document);
    const greet = symbols.find((symbol) => symbol.name === "greet");
    assert.ok(greet, "greet is in the outline");
    assert.ok(
        greet.children.some((child) => child.name === "b0"),
        "its blocks are children in the outline",
    );
    const folding = await vscode.commands.executeCommand<vscode.FoldingRange[]>("vscode.executeFoldingRangeProvider", document.uri);
    assert.ok(folding.length >= symbols.length, "every function can be folded");
    const lines = document.getText().split("\n");
    const greetStart = lines.findIndex((line) => line.startsWith("fn greet:"));
    const useLine = lines.findIndex((line, index) => index > greetStart && /strconcat v\d+, v0/.test(line));
    assert.ok(useLine > greetStart, "greet adds its parameter");
    const column = lines[useLine].lastIndexOf("v0") + 1;
    const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        document.uri,
        new vscode.Position(useLine, column),
    );
    assert.equal(definitions[0]?.range.start.line, greetStart + 1, "a parameter is defined by the block that declares it");
    const references = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeReferenceProvider",
        document.uri,
        new vscode.Position(useLine, column),
    );
    assert.ok(references.length >= 2, "the parameter is declared and used");
    const operationColumn = lines[useLine].indexOf("strconcat") + 1;
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        document.uri,
        new vscode.Position(useLine, operationColumn),
    );
    const hoverText = hovers
        .flatMap((hover) => hover.contents)
        .map((content) => (typeof content === "string" ? content : content.value))
        .join("\n");
    assert.match(hoverText, /concatenation/i, `the hover explains the operation, got: ${hoverText}`);
});

test("the machine code opens in a native editor with source lines, jump targets and hovers", async () => {
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(workspaceFile("branches.vn")), {
        viewColumn: vscode.ViewColumn.One,
    });
    const document = await openIrDocument("vn.showMachineCode", "branches.vn");
    assert.equal(document.languageId, "vn-asm");
    const symbols = await symbolsOf(document);
    const pick = symbols.find((symbol) => symbol.name === "pick");
    assert.ok(pick, `pick is in the outline: ${symbols.map((symbol) => symbol.name).join(", ")}`);
    assert.ok(
        pick.children.some((child) => child.name === "function body"),
        "the body and the entry wrapper are sections of the function",
    );
    const lines = document.getText().split("\n");
    const start = lines.findIndex((line) => line.startsWith("fn pick"));
    const end = lines.findIndex((line, index) => index > start && line.startsWith("fn "));
    const functionLines = lines.slice(start, end < 0 ? undefined : end);
    const jumpIndex = functionLines.findIndex((line) => /\bj[a-z]{1,3}\s+L\d+/.test(line));
    assert.ok(jumpIndex >= 0, "pick has a jump to a label of its own body");
    const jumpLine = start + jumpIndex;
    const jump = /\bj[a-z]{1,3}\s+(L\d+)/.exec(lines[jumpLine]) as RegExpExecArray;
    const column = lines[jumpLine].indexOf(jump[1]) + 1;
    const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        document.uri,
        new vscode.Position(jumpLine, column),
    );
    assert.equal(definitions.length, 1, "a jump target has one definition");
    assert.equal(document.lineAt(definitions[0].range.start.line).text.trim(), `${jump[1]}:`);
    assert.ok(functionLines.some((line) => /^\s+; \d+ \| /.test(line)), "the source lines are interleaved");
    assert.ok(functionLines.some((line) => /^\s+; size: \d+ bytes/.test(line)), "the function says its size");
    const lenses = await until("a cost lens on the source function", async () => {
        const found = await vscode.commands.executeCommand<vscode.CodeLens[]>(
            "vscode.executeCodeLensProvider",
            workspaceFile("branches.vn"),
            50,
        );
        const costs = found.filter((lens) => /bytes/.test(lens.command?.title ?? ""));
        return costs.length > 0 ? costs : undefined;
    });
    assert.ok(lenses.every((lens) => /native|interpreted/.test(lens.command?.title ?? "")));
    const mnemonicColumn = lines[jumpLine].search(/\bj[a-z]{1,3}\s/) + 1;
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        document.uri,
        new vscode.Position(jumpLine, mnemonicColumn),
    );
    const text = hovers
        .flatMap((hover) => hover.contents)
        .map((content) => (typeof content === "string" ? content : content.value))
        .join("\n");
    assert.match(text, /jump/i, `the hover explains the instruction, got: ${text}`);
});

test("the Cranelift IR opens in a native editor with blocks and values", async () => {
    const document = await openIrDocument("vn.showClif", "branches.vn");
    assert.equal(document.languageId, "vn-clif");
    const symbols = await symbolsOf(document);
    const pick = symbols.find((symbol) => symbol.name === "pick");
    assert.ok(pick, "pick is in the outline");
    assert.ok(
        pick.children.some((child) => /^block\d+$/.test(child.name)),
        "its blocks are children in the outline",
    );
    const lines = document.getText().split("\n");
    const start = lines.findIndex((line) => line.startsWith("fn pick"));
    const useLine = lines.findIndex((line, index) => index > start && /\bbrif v\d+/.test(line));
    assert.ok(useLine > start, "pick branches on a value");
    const value = /\bbrif (v\d+)/.exec(lines[useLine]) as RegExpExecArray;
    const column = lines[useLine].indexOf(value[1]) + 1;
    const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        document.uri,
        new vscode.Position(useLine, column),
    );
    assert.equal(definitions.length, 1, "a value has one definition");
    assert.ok(definitions[0].range.start.line < useLine, "the definition comes before the use");
    assert.match(document.lineAt(definitions[0].range.start.line).text, new RegExp(`\\b${value[1]}\\b[^=]*=`));
});

test("machine code lines and their source line highlight each other", async () => {
    const extension = await activate();
    const api = extension.exports as VnExtensionApi;
    const document = await openIrDocument("vn.showMachineCode", "branches.vn");
    const source = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(workspaceFile("branches.vn")), {
        viewColumn: vscode.ViewColumn.One,
    });
    const toIr = new Promise<number[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("a source selection never reached the machine code editor")), 30_000);
        const subscription = api.ir.onDidSync((event) => {
            if (event.direction !== "source-to-ir" || event.lines.length === 0) return;
            clearTimeout(timer);
            subscription.dispose();
            resolve(event.lines);
        });
    });
    source.selection = new vscode.Selection(1, 0, 1, 0);
    const lines = await toIr;
    assert.ok(
        lines.every((line) => /^\s+[0-9a-f]{4,}\s+2\s{2}/.test(document.lineAt(line).text)),
        "only the machine code of source line 2 is highlighted",
    );
});

test("the compiler tree lists the functions of the file", async () => {
    const extension = await activate();
    const api = extension.exports as VnExtensionApi;
    await until("the language server", async () => {
        const hovers = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", workspaceFile("hello.vn"), new vscode.Position(0, 10));
        return hovers && hovers.length > 0 ? true : undefined;
    });
    await api.ir.loadTree(workspaceFile("hello.vn").toString());
    assert.ok(api.ir.functionLabels().includes("greet"), `functions in the tree: ${api.ir.functionLabels().join(", ")}`);
});

test("the source and the IR editors highlight each other", async () => {
    const extension = await activate();
    const api = extension.exports as VnExtensionApi;
    const document = await openIrDocument("vn.showBytecode");
    const source = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(workspaceFile("hello.vn")), {
        viewColumn: vscode.ViewColumn.One,
    });

    const toIr = new Promise<number[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("a source selection never reached the bytecode editor")), 30_000);
        const subscription = api.ir.onDidSync((event) => {
            if (event.direction !== "source-to-ir" || event.lines.length === 0) return;
            clearTimeout(timer);
            subscription.dispose();
            resolve(event.lines);
        });
    });
    source.selection = new vscode.Selection(4, 0, 4, 0);
    const irLines = await toIr;
    assert.ok(
        irLines.every((line) => /^\s+\d{4}\s+5\s/.test(document.lineAt(line).text)),
        "only the instructions of source line 5 are highlighted",
    );

    const irEditor = await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false });
    const target = document.getText().split("\n").findIndex((line) => /^\s+\d{4}\s+2\s+StrConcat/.test(line));
    assert.ok(target >= 0, "the bytecode has an instruction of source line 2");
    const toSource = new Promise<number[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("an IR selection never reached the source editor")), 30_000);
        const subscription = api.ir.onDidSync((event) => {
            if (event.direction !== "ir-to-source") return;
            clearTimeout(timer);
            subscription.dispose();
            resolve(event.lines);
        });
    });
    irEditor.selection = new vscode.Selection(target, 0, target, 0);
    assert.deepEqual(await toSource, [1], "a bytecode instruction highlights its source line");
});

test("the Get Started walkthrough opens", async () => {
    await activate();
    await vscode.commands.executeCommand("vn.openWalkthrough");
});

test("every command the server puts in a code lens is registered", async () => {
    await activate();
    const uri = workspaceFile("hello.vn");
    const lenses = await until("code lenses from the server", async () => {
        const result = await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uri);
        return result && result.length > 0 ? result : undefined;
    });
    const used = new Set(lenses.flatMap((lens) => (lens.command ? [lens.command.command] : [])));
    assert.ok(used.size > 0, "the lenses carry commands");
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = [...used].filter((id) => !registered.has(id));
    assert.deepEqual(missing, [], `lens commands the extension does not register: ${missing.join(", ")}`);
});

test("a vn debug session starts and stops", async () => {
    await activate();
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);
    const started = new Promise<vscode.DebugSession>((resolve) => {
        const subscription = vscode.debug.onDidStartDebugSession((session) => {
            subscription.dispose();
            resolve(session);
        });
    });
    const accepted = await vscode.debug.startDebugging(folder, {
        type: "vn",
        request: "launch",
        name: "Debug hello.vn",
        program: workspaceFile("hello.vn").fsPath,
        stopOnEntry: true,
    });
    assert.equal(accepted, true, "VS Code accepted the vn launch configuration");
    const session = await started;
    assert.equal(session.type, "vn");
    await vscode.debug.stopDebugging(session);
});

test("a debugged program reads input from its terminal", async () => {
    await activate();
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);
    const program = workspaceFile("debug-input.vn");
    const breakpoint = new vscode.SourceBreakpoint(new vscode.Location(program, new vscode.Position(2, 0)));
    vscode.debug.addBreakpoints([breakpoint]);
    let stopped: vscode.DebugSession | undefined;
    const tracker = vscode.debug.registerDebugAdapterTrackerFactory("vn", {
        createDebugAdapterTracker: (session) => ({
            onDidSendMessage: (message: { type: string; event?: string }) => {
                if (message.type === "event" && message.event === "stopped") stopped = session;
            },
        }),
    });
    try {
        const accepted = await vscode.debug.startDebugging(folder, {
            type: "vn",
            request: "launch",
            name: "Debug debug-input.vn",
            program: program.fsPath,
        });
        assert.equal(accepted, true, "VS Code accepted the vn launch configuration");
        const terminal = await until("the debug terminal", () => vscode.window.terminals.find((t) => t.name.includes("Debug")));
        await new Promise((resolve) => setTimeout(resolve, 1500));
        terminal.sendText("ada");
        const session = await until("a stop at the breakpoint", () => stopped);
        const { scopes } = await session.customRequest("scopes", { frameId: 0 });
        const found: { name: string; value: string }[] = [];
        for (const scope of scopes) {
            found.push(...(await session.customRequest("variables", { variablesReference: scope.variablesReference })).variables);
        }
        assert.match(found.find((v) => v.name === "greeting")?.value ?? "", /hello ada/);
        await vscode.debug.stopDebugging(session);
    } finally {
        tracker.dispose();
        vscode.debug.removeBreakpoints([breakpoint]);
    }
});

interface DecodedToken {
    line: number;
    text: string;
    type: string;
    modifiers: string[];
}

async function semanticTokensOf(name: string): Promise<DecodedToken[]> {
    const uri = workspaceFile(name);
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document);
    const legend = await until("the semantic token legend", async () =>
        vscode.commands.executeCommand<vscode.SemanticTokensLegend>("vscode.provideDocumentSemanticTokensLegend", uri),
    );
    const tokens = await until("semantic tokens from the language server", async () => {
        const result = await vscode.commands.executeCommand<vscode.SemanticTokens>("vscode.provideDocumentSemanticTokens", uri);
        return result && result.data.length > 0 ? result : undefined;
    });
    const decoded: DecodedToken[] = [];
    let line = 0;
    let start = 0;
    for (let i = 0; i < tokens.data.length; i += 5) {
        line += tokens.data[i];
        start = tokens.data[i] === 0 ? start + tokens.data[i + 1] : tokens.data[i + 1];
        const length = tokens.data[i + 2];
        const modifierBits = tokens.data[i + 4];
        decoded.push({
            line,
            text: document.lineAt(line).text.substring(start, start + length),
            type: legend.tokenTypes[tokens.data[i + 3]],
            modifiers: legend.tokenModifiers.filter((_, bit) => (modifierBits & (1 << bit)) !== 0),
        });
    }
    return decoded;
}

function tokenAt(tokens: DecodedToken[], line: number, text: string): DecodedToken {
    const found = tokens.find((token) => token.line === line && token.text === text);
    assert.ok(found, `no semantic token "${text}" on line ${line + 1}; got ${tokens.filter((t) => t.line === line).map((t) => `${t.text}:${t.type}`).join(" ")}`);
    return found;
}

test("the semantic token legend only uses types and modifiers the manifest maps to scopes", async () => {
    const extension = await activate();
    await semanticTokensOf("semantic.vn");
    const uri = workspaceFile("semantic.vn");
    const legend = await vscode.commands.executeCommand<vscode.SemanticTokensLegend>("vscode.provideDocumentSemanticTokensLegend", uri);
    const scopes = Object.keys(extension.packageJSON.contributes.semanticTokenScopes[0].scopes);
    const standard = new Set(["declaration", "definition", "readonly", "static", "deprecated", "abstract", "async", "modification", "documentation", "defaultLibrary"]);
    const unmapped = legend.tokenTypes.filter((type) => !scopes.includes(type));
    assert.deepEqual(unmapped, [], `token types without a TextMate scope fallback: ${unmapped.join(", ")}`);
    const unknown = legend.tokenModifiers.filter((modifier) => !standard.has(modifier));
    assert.deepEqual(unknown, [], `modifiers outside the standard set: ${unknown.join(", ")}`);
});

test("semantic tokens classify declarations and references", async () => {
    await activate();
    const tokens = await semanticTokensOf("semantic.vn");
    assert.equal(tokenAt(tokens, 0, "Shape").type, "interface");
    assert.equal(tokenAt(tokens, 9, "Circle").type, "class");
    assert.equal(tokenAt(tokens, 9, "class").type, "keyword");
    assert.equal(tokenAt(tokens, 12, "radius").type, "parameter");
    assert.equal(tokenAt(tokens, 25, "first").type, "function");
    assert.equal(tokenAt(tokens, 25, "T").type, "typeParameter");
    assert.equal(tokenAt(tokens, 25, "items").type, "parameter");
    assert.equal(tokenAt(tokens, 29, "limit").type, "variable");
    assert.ok(tokenAt(tokens, 29, "limit").modifiers.includes("readonly"), "a const is read-only");
    assert.equal(tokenAt(tokens, 31, "Green").type, "enumMember");
    assert.equal(tokenAt(tokens, 33, "true").type, "number");
    assert.equal(tokenAt(tokens, 54, "Infinity").type, "number");
    assert.equal(tokenAt(tokens, 55, "NaN").type, "number");
    assert.equal(tokenAt(tokens, 56, "false").type, "number");
    assert.equal(tokenAt(tokens, 57, "null").type, "number");
    assert.equal(tokenAt(tokens, 4, "Color").type, "enum");
    assert.equal(tokenAt(tokens, 16, "area").type, "method");
    assert.equal(tokenAt(tokens, 30, "unit").type, "method");
    assert.equal(tokenAt(tokens, 34, "/ab+c/i").type, "regexp");
    assert.equal(tokenAt(tokens, 35, "sealed").type, "enumMember");
    assert.equal(tokenAt(tokens, 40, "Tools").type, "class");
    assert.equal(tokenAt(tokens, 5, "Red").type, "enumMember");
    assert.equal(tokenAt(tokens, 45, "label").type, "property");
    assert.equal(tokenAt(tokens, 46, "out").type, "variable");
    assert.equal(tokenAt(tokens, 47, "out").type, "variable");
});

test("every parameter is a parameter, including callbacks, and the default theme underlines them", async () => {
    const extension = await activate();
    const tokens = await semanticTokensOf("semantic.vn");
    const onLine = (text: string) => tokens.filter((token) => token.line === 48 && token.text === text);
    for (const name of ["run", "v", "x"]) {
        const found = onLine(name);
        assert.ok(found.length > 0, `no semantic token for ${name}`);
        assert.ok(found.every((token) => token.type === "parameter"), `${name} must always be a parameter, got ${found.map((t) => t.type).join(", ")}`);
    }
    assert.equal(onLine("run").length, 2, "the declaration and the call of a callback parameter");
    const defaults = extension.packageJSON.contributes.configurationDefaults;
    assert.equal(defaults["editor.semanticTokenColorCustomizations"].rules["parameter:vn"].underline, true);
});

test("VS Code applies the parameter underline to vn only, through language selectors", async () => {
    await activate();
    const config = vscode.workspace.getConfiguration("editor");
    const semantic = config.get<{ rules?: Record<string, { underline?: boolean }> }>("semanticTokenColorCustomizations");
    assert.equal(semantic?.rules?.["parameter:vn"]?.underline, true, `effective customizations: ${JSON.stringify(semantic)}`);
    assert.equal(semantic?.rules?.["parameter"], undefined, "no rule may underline parameters of other languages");
    const document = await vscode.workspace.openTextDocument(workspaceFile("semantic.vn"));
    assert.equal(vscode.workspace.getConfiguration("editor", document).get("semanticHighlighting.enabled"), true);
    const textMate = config.get<{ textMateRules?: { scope: string; settings: { fontStyle?: string } }[] }>("tokenColorCustomizations");
    assert.ok(
        textMate?.textMateRules?.some((rule) => rule.scope === "variable.parameter.vn" && rule.settings.fontStyle === "underline"),
        "the TextMate fallback underlines declared parameters",
    );
});

test("semantic token columns count UTF-16 units after accents and emoji", async () => {
    await activate();
    const tokens = await semanticTokensOf("unicode.vn");
    assert.equal(tokenAt(tokens, 0, "total").type, "variable");
    assert.equal(tokenAt(tokens, 0, "total").modifiers.includes("declaration"), true);
    assert.equal(tokenAt(tokens, 1, "f").type, "function");
    assert.equal(tokenAt(tokens, 2, "z").type, "variable");
});

test("semantic tokens classify match patterns, generator methods and reflection members", async () => {
    await activate();
    const tokens = await semanticTokensOf("semantic.vn");
    assert.equal(tokenAt(tokens, 49, "Some").type, "enumMember");
    assert.equal(tokenAt(tokens, 49, "val").type, "variable");
    assert.ok(tokenAt(tokens, 49, "val").modifiers.includes("declaration"), "a pattern binding declares a variable");
    assert.equal(tokenAt(tokens, 49, "Other").type, "enumMember");
    assert.equal(tokenAt(tokens, 50, "items").type, "method");
    assert.equal(tokenAt(tokens, 51, "name").type, "property");
});

test("contextual keywords are identifiers where the grammar says so", async () => {
    await activate();
    const tokens = await semanticTokensOf("semantic.vn");
    assert.equal(tokenAt(tokens, 58, "from").type, "property");
    assert.equal(tokenAt(tokens, 59, "from").type, "property");
    assert.equal(tokenAt(tokens, 59, "as").type, "property");
    assert.equal(tokenAt(tokens, 59, "of").type, "property");
    assert.equal(tokenAt(tokens, 60, "from").type, "keyword", "from stays a keyword in an import");
    const spanLine = tokens.filter((token) => token.line === 61 && token.text === "from");
    assert.ok(spanLine.length > 0 && spanLine.every((token) => token.type === "parameter"), "from is a parameter in a signature and in the body");
});

test("semantic tokens carry declaration, static and readonly modifiers", async () => {
    await activate();
    const tokens = await semanticTokensOf("semantic.vn");
    assert.ok(tokenAt(tokens, 9, "Circle").modifiers.includes("declaration"), "a class name is a declaration");
    assert.ok(tokenAt(tokens, 25, "first").modifiers.includes("declaration"), "a function name is a declaration");
    assert.ok(tokenAt(tokens, 20, "unit").modifiers.includes("static"), "a static method declaration is static");
    assert.ok(tokenAt(tokens, 30, "unit").modifiers.includes("static"), "a static method call is static");
    assert.ok(!tokenAt(tokens, 16, "area").modifiers.includes("static"), "an instance method is not static");
    assert.ok(tokenAt(tokens, 29, "limit").modifiers.includes("declaration"), "a const name is a declaration");
    assert.ok(tokenAt(tokens, 5, "Red").modifiers.includes("declaration"), "an enum member is a declaration");
    assert.ok(!tokenAt(tokens, 32, "print").modifiers.includes("declaration"), "a call is not a declaration");
    assert.ok(tokenAt(tokens, 37, "size").modifiers.includes("readonly"), "a readonly field declaration is readonly");
    assert.ok(tokenAt(tokens, 38, "size").modifiers.includes("readonly"), "a reference to a readonly field is readonly");
    assert.ok(!tokenAt(tokens, 44, "describe").modifiers.includes("defaultLibrary"), "an explicitly imported function is not defaultLibrary");
    assert.ok(tokenAt(tokens, 32, "print").modifiers.includes("defaultLibrary"), "a global std function is defaultLibrary");
    assert.ok(!tokenAt(tokens, 52, "MarkdownNodeKind").modifiers.includes("defaultLibrary"), "an imported type is not defaultLibrary");
    assert.ok(tokenAt(tokens, 53, "Heading").modifiers.includes("defaultLibrary"), "a std enum member is defaultLibrary");
});

export async function run(): Promise<void> {
    let failed = 0;
    for (const { name, run: body } of cases) {
        const started = Date.now();
        try {
            await body();
            console.log(`  ok    ${name} (${Date.now() - started} ms)`);
        } catch (error) {
            failed++;
            console.log(`  FAIL  ${name}`);
            console.log(`        ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    console.log(`\n${cases.length - failed} passed, ${failed} failed`);
    if (failed > 0) throw new Error(`${failed} integration test(s) failed`);
}
