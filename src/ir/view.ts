import { spawn } from "node:child_process";
import * as path from "node:path";
import * as vscode from "vscode";
import { BINARY_NOT_FOUND, resolveCliPath } from "../binary.js";

export type ViewKind = "machine" | "clif";

let extensionContext: vscode.ExtensionContext | undefined;

export function bindViewContext(context: vscode.ExtensionContext): void {
    extensionContext = context;
}

const ANSI = /\u001b\[[0-9;]*m/g;

/**
 * Machine code and Cranelift IR come from the `vn view` tool, not from the language server:
 * they need the JIT backend, which the server deliberately does not link. The open buffer is
 * sent on stdin so the view reflects unsaved edits while imports still resolve from the file.
 */
export async function fetchViewText(kind: ViewKind, sourceUri: string, withWrapper: boolean): Promise<string> {
    const context = extensionContext;
    if (!context) throw new Error("the extension is not ready");
    const cli = resolveCliPath(context);
    if (!cli) throw new Error(BINARY_NOT_FOUND);

    const uri = vscode.Uri.parse(sourceUri);
    const document = await vscode.workspace.openTextDocument(uri);
    const args = ["view", kind, uri.fsPath, "--stdin"];
    if (withWrapper) args.push("--wrapper");
    const cwd = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath ?? path.dirname(uri.fsPath);

    return new Promise<string>((resolve, reject) => {
        const child = spawn(cli, args, { cwd, env: { ...process.env, NO_COLOR: "1" } });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
        child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
        child.on("error", reject);
        child.on("close", (code) => {
            if (code === 0) {
                resolve(Buffer.concat(stdout).toString("utf8"));
                return;
            }
            const message = Buffer.concat(stderr).toString("utf8").replace(ANSI, "").trim();
            reject(new Error(message || `vn view exited with code ${code}`));
        });
        child.stdin.on("error", () => undefined);
        child.stdin.end(document.getText());
    });
}
