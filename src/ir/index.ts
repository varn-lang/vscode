import * as vscode from "vscode";
import { resolveTargetFile } from "../commands/base.js";
import { MachineCost } from "./cost.js";
import { IrDocumentStore, irUri, openIr } from "./documents.js";
import { SCHEMES, type IrKind } from "./model.js";
import { registerIrLanguageFeatures } from "./providers.js";
import { IrSync, type IrSyncEvent } from "./sync.js";
import { IrTreeProvider, type IrReveal } from "./tree.js";
import { bindViewContext } from "./view.js";

type Target = vscode.Uri | string | undefined;

/** What the tests and other code may observe of the compiler IR integration. */
export interface VnIrApi {
    onDidSync: vscode.Event<IrSyncEvent>;
    functionLabels(): string[];
    /** Loads the tree of a file and resolves once it is ready. */
    loadTree(sourceUri: string): Promise<void>;
}

function sourceUriOf(target: Target): vscode.Uri | undefined {
    const uri = typeof target === "string" ? vscode.Uri.parse(target) : target;
    const file = resolveTargetFile(uri);
    return file ? (uri ?? vscode.Uri.file(file)) : undefined;
}

export async function showIr(kind: IrKind, target: Target): Promise<void> {
    const source = sourceUriOf(target);
    if (source) await openIr(kind, source);
}

export async function diffBytecode(target: Target): Promise<void> {
    const source = sourceUriOf(target);
    if (!source) return;
    const name = source.path.split("/").pop() ?? "";
    await vscode.commands.executeCommand("vscode.diff", source, irUri("bytecode", source), `${name} (source) <-> bytecode`);
}

export function registerIr(context: vscode.ExtensionContext): { disposable: vscode.Disposable; api: VnIrApi } {
    bindViewContext(context);
    const store = new IrDocumentStore();
    const sync = new IrSync(store);
    const tree = new IrTreeProvider();
    const view = vscode.window.createTreeView("vn-ir", { treeDataProvider: tree, showCollapseAll: true });
    tree.attach(view);

    const reveal = async (target: IrReveal): Promise<void> => {
        const editor = await openIr("ssa", vscode.Uri.parse(target.sourceUri), { preserveFocus: true });
        const document = store.get(editor.document.uri);
        const fn = document?.functions[target.functionIndex];
        if (!fn) return;
        const block = target.blockId ? fn.blocks.find((candidate) => candidate.id === target.blockId) : undefined;
        const line = block ? (target.instruction === undefined ? block.line : block.line + 1 + target.instruction) : fn.line;
        const position = new vscode.Position(line, 0);
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    };

    const disposable = vscode.Disposable.from(
        store,
        sync,
        tree,
        new MachineCost(store),
        ...Object.values(SCHEMES).map((scheme) => vscode.workspace.registerTextDocumentContentProvider(scheme, store)),
        registerIrLanguageFeatures(),
        vscode.commands.registerCommand("vn.ir.reveal", reveal),
        vscode.commands.registerCommand("vn.showCompilerIR", () => vscode.commands.executeCommand("vn-ir.focus")),
    );

    return {
        disposable,
        api: {
            onDidSync: sync.onDidSync,
            functionLabels: () => tree.functionLabels(),
            loadTree: (sourceUri) => tree.load(sourceUri),
        },
    };
}
