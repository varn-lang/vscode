import * as vscode from "vscode";
import { fetchCfg } from "./data.js";
import { type CfgBlock, type CfgData, type CfgFunction } from "./linemap.js";

export interface IrReveal {
    sourceUri: string;
    functionIndex: number;
    blockId?: string;
    instruction?: number;
}

type Node =
    | { type: "function"; sourceUri: string; index: number; data: CfgFunction }
    | { type: "block"; sourceUri: string; index: number; data: CfgFunction; block: CfgBlock }
    | { type: "instruction"; sourceUri: string; index: number; data: CfgFunction; block: CfgBlock; position: number }
    | { type: "edge"; sourceUri: string; index: number; data: CfgFunction; block: CfgBlock; target: string; label: string };

const REVEAL_COMMAND = "vn.ir.reveal";

export class IrTreeProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<Node | undefined>();
    private readonly subscriptions: vscode.Disposable[] = [];
    private cfg: CfgData | undefined;
    private sourceUri: string | undefined;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private view: vscode.TreeView<Node> | undefined;

    readonly onDidChangeTreeData = this.changed.event;

    constructor() {
        const consider = (document: vscode.TextDocument | undefined): void => {
            if (document?.fileName.endsWith(".vn") && (document.uri.scheme === "file" || document.uri.scheme === "untitled")) {
                this.schedule(document.uri.toString());
            }
        };
        this.subscriptions.push(
            this.changed,
            vscode.window.onDidChangeActiveTextEditor((editor) => consider(editor?.document)),
            vscode.workspace.onDidSaveTextDocument((document) => consider(document)),
            vscode.workspace.onDidChangeTextDocument((event) => {
                if (event.document.uri.toString() === this.sourceUri) consider(event.document);
            }),
        );
        consider(vscode.window.activeTextEditor?.document);
    }

    attach(view: vscode.TreeView<Node>): void {
        this.view = view;
        this.subscriptions.push(view);
    }

    private schedule(sourceUri: string): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.load(sourceUri), 400);
    }

    async load(sourceUri: string): Promise<void> {
        this.sourceUri = sourceUri;
        try {
            this.cfg = await fetchCfg(sourceUri);
        } catch {
            this.cfg = undefined;
        }
        if (this.view) {
            const name = sourceUri.split("/").pop() ?? "";
            this.view.message = this.cfg ? undefined : "The compiler produced nothing for this file. Fix the errors and save.";
            this.view.description = decodeURIComponent(name);
        }
        this.changed.fire(undefined);
    }

    /** Labels of the functions of the file in the view (used by the tests). */
    functionLabels(): string[] {
        return this.cfg?.functions.map((fn) => fn.name) ?? [];
    }

    getChildren(node?: Node): Node[] {
        const sourceUri = this.sourceUri;
        if (!sourceUri || !this.cfg) return [];
        if (!node) return this.cfg.functions.map((data, index) => ({ type: "function", sourceUri, index, data }));
        if (node.type === "function") {
            return node.data.blocks.map((block) => ({ type: "block", sourceUri, index: node.index, data: node.data, block }));
        }
        if (node.type === "block") {
            const instructions: Node[] = node.block.insts.map((_, position) => ({
                type: "instruction",
                sourceUri,
                index: node.index,
                data: node.data,
                block: node.block,
                position,
            }));
            const edges: Node[] = node.block.successors.map((successor) => ({
                type: "edge",
                sourceUri,
                index: node.index,
                data: node.data,
                block: node.block,
                target: successor.target,
                label: successor.kind,
            }));
            return [...instructions, ...edges];
        }
        return [];
    }

    getParent(node: Node): Node | undefined {
        if (node.type === "function") return undefined;
        if (node.type === "block") return { type: "function", sourceUri: node.sourceUri, index: node.index, data: node.data };
        return { type: "block", sourceUri: node.sourceUri, index: node.index, data: node.data, block: node.block };
    }

    getTreeItem(node: Node): vscode.TreeItem {
        if (node.type === "function") {
            const instructions = node.data.blocks.reduce((total, block) => total + block.insts.length + 1, 0);
            const item = new vscode.TreeItem(node.data.name, vscode.TreeItemCollapsibleState.Collapsed);
            const flags = [node.data.is_async ? "async" : "", node.data.is_generator ? "generator" : ""].filter(Boolean).join(", ");
            item.description = `${node.data.blocks.length} blocks, ${instructions} instructions${flags ? `, ${flags}` : ""}`;
            item.iconPath = new vscode.ThemeIcon(node.data.name === "<module>" ? "symbol-module" : "symbol-function");
            item.id = `fn:${node.sourceUri}:${node.index}`;
            item.command = this.reveal({ sourceUri: node.sourceUri, functionIndex: node.index });
            return item;
        }
        if (node.type === "block") {
            const params = node.block.params.length ? `(${node.block.params.join(", ")})` : "";
            const item = new vscode.TreeItem(`${node.block.id}${params}`, vscode.TreeItemCollapsibleState.Collapsed);
            item.description = node.block.terminator;
            item.tooltip = `${node.block.insts.length} instructions\nreached from ${node.block.preds.join(", ") || "nowhere (entry block)"}`;
            item.iconPath = new vscode.ThemeIcon(node.block.id === node.data.entry ? "debug-start" : "symbol-namespace");
            item.id = `block:${node.sourceUri}:${node.index}:${node.block.id}`;
            item.command = this.reveal({ sourceUri: node.sourceUri, functionIndex: node.index, blockId: node.block.id });
            return item;
        }
        if (node.type === "instruction") {
            const instruction = node.block.insts[node.position];
            const item = new vscode.TreeItem(instruction.dest ? `${instruction.dest} = ${instruction.repr}` : instruction.repr);
            item.description = `line ${instruction.line}`;
            item.tooltip = new vscode.MarkdownString().appendCodeblock(`${instruction.dest ? `${instruction.dest} = ` : ""}${instruction.repr}`, "vn-ssa");
            item.iconPath = new vscode.ThemeIcon("symbol-event");
            item.id = `inst:${node.sourceUri}:${node.index}:${node.block.id}:${node.position}`;
            item.command = this.reveal({ sourceUri: node.sourceUri, functionIndex: node.index, blockId: node.block.id, instruction: node.position });
            return item;
        }
        const item = new vscode.TreeItem(`${node.label} ${node.target}`);
        item.description = "successor";
        item.iconPath = new vscode.ThemeIcon("arrow-right");
        item.id = `edge:${node.sourceUri}:${node.index}:${node.block.id}:${node.label}:${node.target}`;
        item.command = this.reveal({ sourceUri: node.sourceUri, functionIndex: node.index, blockId: node.target });
        return item;
    }

    private reveal(target: IrReveal): vscode.Command {
        return { command: REVEAL_COMMAND, title: "Reveal in SSA", arguments: [target] };
    }

    dispose(): void {
        if (this.timer) clearTimeout(this.timer);
        vscode.Disposable.from(...this.subscriptions).dispose();
    }
}
