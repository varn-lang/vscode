import * as vscode from "vscode";
import type { IrDocumentStore } from "./documents.js";
import { sourceOf } from "./model.js";

export interface IrSyncEvent {
    direction: "source-to-ir" | "ir-to-source";
    /** Zero based lines highlighted in the target editor. */
    lines: number[];
}

const DEBOUNCE_MS = 100;

/** Keeps the line of a source editor and the instructions made from it highlighted in the IR editors beside it. */
export class IrSync implements vscode.Disposable {
    private readonly sourceHighlight = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
        overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.findMatchForeground"),
        overviewRulerLane: vscode.OverviewRulerLane.Center,
    });
    private readonly irHighlight = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: new vscode.ThemeColor("editor.selectionHighlightBackground"),
        overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.selectionHighlightForeground"),
        overviewRulerLane: vscode.OverviewRulerLane.Center,
    });
    private readonly synced = new vscode.EventEmitter<IrSyncEvent>();
    private readonly subscriptions: vscode.Disposable[] = [];
    private timer: ReturnType<typeof setTimeout> | undefined;

    readonly onDidSync = this.synced.event;

    constructor(private readonly store: IrDocumentStore) {
        this.subscriptions.push(
            this.sourceHighlight,
            this.irHighlight,
            this.synced,
            vscode.window.onDidChangeTextEditorSelection((event) => this.schedule(event.textEditor)),
            vscode.window.onDidChangeVisibleTextEditors(() => {
                const active = vscode.window.activeTextEditor;
                if (active) this.schedule(active);
            }),
            store.onDidUpdate(() => {
                const active = vscode.window.activeTextEditor;
                if (active) this.schedule(active);
            }),
        );
    }

    private enabled(): boolean {
        return vscode.workspace.getConfiguration("vn").get<boolean>("ir.syncSelection", true);
    }

    private schedule(editor: vscode.TextEditor): void {
        if (!this.enabled()) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.sync(editor), DEBOUNCE_MS);
    }

    private sync(editor: vscode.TextEditor): void {
        const link = sourceOf(editor.document.uri);
        if (link) this.irToSource(editor, link.sourceUri);
        else if (editor.document.fileName.endsWith(".vn")) this.sourceToIr(editor);
    }

    private sourceToIr(source: vscode.TextEditor): void {
        const sourceLine = source.selection.active.line + 1;
        const key = source.document.uri.toString();
        let first = true;
        for (const editor of vscode.window.visibleTextEditors) {
            if (sourceOf(editor.document.uri)?.sourceUri !== key) continue;
            const lines = this.store.get(editor.document.uri)?.fromSource.get(sourceLine) ?? [];
            const ranges = lines.map((line) => new vscode.Range(line, 0, line, 0));
            editor.setDecorations(this.irHighlight, ranges);
            if (ranges.length > 0) editor.revealRange(ranges[0], vscode.TextEditorRevealType.InCenterIfOutsideViewport);
            if (first) this.synced.fire({ direction: "source-to-ir", lines });
            first = false;
        }
    }

    private irToSource(editor: vscode.TextEditor, sourceUri: string): void {
        const irLine = editor.selection.active.line;
        const sourceLine = this.store.get(editor.document.uri)?.toSource.get(irLine);
        for (const target of vscode.window.visibleTextEditors) {
            if (target.document.uri.toString() !== sourceUri) continue;
            if (sourceLine === undefined) {
                target.setDecorations(this.sourceHighlight, []);
                continue;
            }
            const range = new vscode.Range(sourceLine - 1, 0, sourceLine - 1, 0);
            target.setDecorations(this.sourceHighlight, [range]);
            target.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
            this.synced.fire({ direction: "ir-to-source", lines: [sourceLine - 1] });
        }
    }

    dispose(): void {
        if (this.timer) clearTimeout(this.timer);
        vscode.Disposable.from(...this.subscriptions).dispose();
    }
}
