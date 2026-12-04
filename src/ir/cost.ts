import * as vscode from "vscode";
import type { IrDocument, IrDocumentStore } from "./documents.js";
import { sourceOf } from "./model.js";

export interface LineCost {
    instructions: number;
    calls: number;
}

export interface FunctionCost {
    name: string;
    tier: string;
    size: string | undefined;
}

const INSTRUCTION = /^\s+[0-9a-f]{4,}\s+(\d+)\s{2}(\S+)/;
const SIZE = /^\s+;\s+size:\s+(.+)$/;
const WRAPPER = /^\s+;\s+entry wrapper\b/;

export function lineCosts(lines: readonly string[]): Map<number, LineCost> {
    const costs = new Map<number, LineCost>();
    let wrapper = false;
    for (const text of lines) {
        if (text.startsWith("fn ")) wrapper = false;
        if (WRAPPER.test(text)) wrapper = true;
        const found = wrapper ? null : INSTRUCTION.exec(text);
        if (!found) continue;
        const line = Number(found[1]);
        const cost = costs.get(line) ?? { instructions: 0, calls: 0 };
        cost.instructions += 1;
        if (found[2] === "call") cost.calls += 1;
        costs.set(line, cost);
    }
    return costs;
}

export function functionCosts(document: IrDocument): FunctionCost[] {
    return document.functions.map((fn) => {
        let size: string | undefined;
        for (let line = fn.line; line <= fn.endLine && size === undefined; line++) {
            size = SIZE.exec(document.lines[line])?.[1];
        }
        return { name: fn.name, tier: fn.flags, size };
    });
}

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function describe(cost: LineCost): string {
    const instructions = plural(cost.instructions, "instruction");
    return cost.calls > 0 ? `${instructions}, ${plural(cost.calls, "call")}` : instructions;
}

/** While a machine code view of a file is open, shows what each source line and function cost. */
export class MachineCost implements vscode.CodeLensProvider, vscode.Disposable {
    private readonly decoration = vscode.window.createTextEditorDecorationType({
        after: { margin: "0 0 0 3em", color: new vscode.ThemeColor("editorCodeLens.foreground") },
    });
    private readonly lensesChanged = new vscode.EventEmitter<void>();
    private readonly subscriptions: vscode.Disposable[] = [];

    readonly onDidChangeCodeLenses = this.lensesChanged.event;

    constructor(private readonly store: IrDocumentStore) {
        this.subscriptions.push(
            this.decoration,
            this.lensesChanged,
            vscode.languages.registerCodeLensProvider({ language: "vn" }, this),
            store.onDidUpdate(() => this.refresh()),
            vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()),
            vscode.workspace.onDidCloseTextDocument((document) => {
                if (sourceOf(document.uri)?.kind === "machine") this.refresh();
            }),
        );
    }

    private machineDocument(source: vscode.Uri): IrDocument | undefined {
        const key = source.toString();
        for (const editor of vscode.window.visibleTextEditors) {
            const link = sourceOf(editor.document.uri);
            if (link?.kind === "machine" && link.sourceUri === key) return this.store.get(editor.document.uri);
        }
        return undefined;
    }

    private refresh(): void {
        for (const editor of vscode.window.visibleTextEditors) {
            if (editor.document.languageId !== "vn") continue;
            const document = this.machineDocument(editor.document.uri);
            const options: vscode.DecorationOptions[] = [];
            if (document) {
                for (const [line, cost] of lineCosts(document.lines)) {
                    if (line < 1 || line > editor.document.lineCount) continue;
                    const end = editor.document.lineAt(line - 1).range.end;
                    options.push({ range: new vscode.Range(end, end), renderOptions: { after: { contentText: describe(cost) } } });
                }
            }
            editor.setDecorations(this.decoration, options);
        }
        this.lensesChanged.fire();
    }

    async provideCodeLenses(source: vscode.TextDocument): Promise<vscode.CodeLens[]> {
        const document = this.machineDocument(source.uri);
        if (!document) return [];
        const symbols =
            (await vscode.commands.executeCommand<vscode.DocumentSymbol[]>("vscode.executeDocumentSymbolProvider", source.uri)) ?? [];
        const ranges = new Map<string, vscode.Range[]>();
        const visit = (list: readonly vscode.DocumentSymbol[]): void => {
            for (const symbol of list) {
                if (symbol.kind === vscode.SymbolKind.Function || symbol.kind === vscode.SymbolKind.Method) {
                    ranges.set(symbol.name, [...(ranges.get(symbol.name) ?? []), symbol.selectionRange]);
                }
                visit(symbol.children);
            }
        };
        visit(symbols);
        return functionCosts(document).flatMap((cost) => {
            const range = ranges.get(cost.name)?.shift();
            if (!range) return [];
            const title = cost.size ? `${cost.tier} · ${cost.size}` : cost.tier;
            return [new vscode.CodeLens(range, { title, command: "vn.showMachineCode", arguments: [source.uri] })];
        });
    }

    dispose(): void {
        vscode.Disposable.from(...this.subscriptions).dispose();
    }
}
