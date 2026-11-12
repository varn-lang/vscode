import * as path from "node:path";
import * as vscode from "vscode";
import { errorMessage } from "../utils.js";
import { fetchCfg, fetchIrText } from "./data.js";
import { invert, mapToSource } from "./linemap.js";
import { EXTENSIONS, KIND_TITLES, SCHEMES, parseIr, sourceOf, type IrFunction, type IrKind } from "./model.js";

export interface IrDocument {
    kind: IrKind;
    sourceUri: string;
    lines: string[];
    functions: IrFunction[];
    toSource: Map<number, number>;
    fromSource: Map<number, number[]>;
}

export function irUri(kind: IrKind, source: vscode.Uri): vscode.Uri {
    const name = path.basename(source.path);
    return vscode.Uri.from({ scheme: SCHEMES[kind], path: `/${name}.${EXTENSIONS[kind]}`, query: encodeURIComponent(source.toString()) });
}

export class IrDocumentStore implements vscode.TextDocumentContentProvider, vscode.Disposable {
    private readonly documents = new Map<string, IrDocument>();
    private readonly changed = new vscode.EventEmitter<vscode.Uri>();
    private readonly storeChanged = new vscode.EventEmitter<IrDocument>();
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly subscriptions: vscode.Disposable[] = [];

    readonly onDidChange = this.changed.event;
    /** Fires when the text of an IR document was produced again. */
    readonly onDidUpdate = this.storeChanged.event;

    constructor() {
        const schedule = (document: vscode.TextDocument, saved: boolean): void => {
            if (document.uri.scheme !== "file" && document.uri.scheme !== "untitled") return;
            if (!document.fileName.endsWith(".vn")) return;
            const key = document.uri.toString();
            const existing = this.timers.get(key);
            if (existing) clearTimeout(existing);
            this.timers.set(
                key,
                setTimeout(() => {
                    this.timers.delete(key);
                    this.refreshFor(key, saved);
                }, 500),
            );
        };
        this.subscriptions.push(
            this.changed,
            this.storeChanged,
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (!event.affectsConfiguration("vn.ir.machineCodeWrapper")) return;
                for (const document of vscode.workspace.textDocuments) {
                    if (sourceOf(document.uri)?.kind === "machine") this.changed.fire(document.uri);
                }
            }),
            vscode.workspace.onDidSaveTextDocument((document) => schedule(document, true)),
            vscode.workspace.onDidChangeTextDocument((event) => schedule(event.document, false)),
        );
    }

    get(uri: vscode.Uri | string): IrDocument | undefined {
        return this.documents.get(typeof uri === "string" ? uri : uri.toString());
    }

    /** Machine code and Cranelift IR cost a native compilation, so they only follow saves. */
    refreshFor(sourceUri: string, saved: boolean): void {
        for (const document of vscode.workspace.textDocuments) {
            const link = sourceOf(document.uri);
            if (link?.sourceUri !== sourceUri) continue;
            if (!saved && (link.kind === "machine" || link.kind === "clif")) continue;
            this.changed.fire(document.uri);
        }
    }

    async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
        const link = sourceOf(uri);
        if (!link) return "; No source file specified.";
        try {
            const [text, cfg] = await Promise.all([
                fetchIrText(link.kind, link.sourceUri),
                link.kind === "ssa" ? fetchCfg(link.sourceUri).catch(() => undefined) : Promise.resolve(undefined),
            ]);
            const lines = text.split(/\r?\n/);
            const functions = parseIr(link.kind, lines);
            const toSource = mapToSource(link.kind, lines, functions, cfg);
            const document: IrDocument = { kind: link.kind, sourceUri: link.sourceUri, lines, functions, toSource, fromSource: invert(toSource) };
            this.documents.set(uri.toString(), document);
            this.storeChanged.fire(document);
            return text;
        } catch (error) {
            return `; Could not generate the ${KIND_TITLES[link.kind]}:\n; ${errorMessage(error)}`;
        }
    }

    dispose(): void {
        for (const timer of this.timers.values()) clearTimeout(timer);
        vscode.Disposable.from(...this.subscriptions).dispose();
    }
}

export async function openIr(kind: IrKind, source: vscode.Uri, options: { beside?: boolean; preserveFocus?: boolean } = {}): Promise<vscode.TextEditor> {
    const document = await vscode.workspace.openTextDocument(irUri(kind, source));
    return vscode.window.showTextDocument(document, {
        viewColumn: options.beside === false ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside,
        preserveFocus: options.preserveFocus ?? true,
        preview: true,
    });
}
