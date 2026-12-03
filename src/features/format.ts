import { spawn } from "node:child_process";
import * as path from "node:path";
import * as vscode from "vscode";
import { BINARY_NOT_FOUND, resolveCliPath } from "../binary.js";
import { log } from "../log.js";
import { CLI } from "../cli.js";

const ANSI = /\u001b\[[0-9;]*m/g;
const LCS_CELL_LIMIT = 4_000_000;

interface Hunk {
    start: number;
    end: number;
    lines: string[];
}

/**
 * Formatting is the job of `vn fmt`, the same formatter the command line and CI run, so the editor never
 * disagrees with `vn fmt --check`. The buffer travels on stdin and its path names the project whose
 * `vn.toml` applies.
 */
export async function formatText(context: vscode.ExtensionContext, document: vscode.TextDocument): Promise<string> {
    const cli = resolveCliPath(context);
    if (!cli) throw new Error(BINARY_NOT_FOUND);
    const cwd = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath ?? path.dirname(document.uri.fsPath);
    const args = CLI.formatStdin(document.uri.fsPath);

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
            reject(new Error(message || `vn fmt exited with code ${code}`));
        });
        child.stdin.on("error", () => undefined);
        child.stdin.end(document.getText());
    });
}

export function lineHunks(before: string[], after: string[]): Hunk[] {
    let head = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) head++;
    let tail = 0;
    while (
        tail < before.length - head &&
        tail < after.length - head &&
        before[before.length - 1 - tail] === after[after.length - 1 - tail]
    ) {
        tail++;
    }
    const a = before.slice(head, before.length - tail);
    const b = after.slice(head, after.length - tail);
    if (a.length === 0 && b.length === 0) return [];
    if (a.length * b.length > LCS_CELL_LIMIT) return [{ start: head, end: head + a.length, lines: b }];

    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            table[i * width + j] =
                a[i] === b[j]
                    ? table[(i + 1) * width + j + 1] + 1
                    : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
        }
    }
    const hunks: Hunk[] = [];
    let open: Hunk | undefined;
    let i = 0;
    let j = 0;
    const close = (): void => {
        if (open) hunks.push(open);
        open = undefined;
    };
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
            close();
            i++;
            j++;
        } else if (j < b.length && (i === a.length || table[i * width + j + 1] >= table[(i + 1) * width + j])) {
            open ??= { start: head + i, end: head + i, lines: [] };
            open.lines.push(b[j]);
            j++;
        } else {
            open ??= { start: head + i, end: head + i, lines: [] };
            i++;
            open.end = head + i;
        }
    }
    close();
    return hunks;
}

function editOf(document: vscode.TextDocument, hunk: Hunk): vscode.TextEdit {
    const lineCount = document.lineCount;
    const body = hunk.lines.join("\n");
    if (hunk.end < lineCount) {
        const range = new vscode.Range(new vscode.Position(hunk.start, 0), new vscode.Position(hunk.end, 0));
        return vscode.TextEdit.replace(range, hunk.lines.length ? `${body}\n` : "");
    }
    const last = document.lineAt(lineCount - 1).range.end;
    const from = hunk.start > 0 && hunk.lines.length === 0 ? document.lineAt(hunk.start - 1).range.end : new vscode.Position(hunk.start, 0);
    return vscode.TextEdit.replace(new vscode.Range(from, last), body);
}

export async function formatEdits(
    context: vscode.ExtensionContext,
    document: vscode.TextDocument,
    range?: vscode.Range,
): Promise<vscode.TextEdit[]> {
    let formatted: string;
    try {
        formatted = await formatText(context, document);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log().warn(`vn fmt: ${message}`);
        return [];
    }
    const original = document.getText().replace(/\r\n/g, "\n");
    const normalized = formatted.replace(/\r\n/g, "\n");
    if (normalized === original) return [];
    const hunks = lineHunks(original.split("\n"), normalized.split("\n")).filter((hunk) => {
        if (!range) return true;
        const last = Math.max(hunk.end - 1, hunk.start);
        return hunk.start <= range.end.line && last >= range.start.line;
    });
    return hunks.map((hunk) => editOf(document, hunk));
}

export function registerFormatting(context: vscode.ExtensionContext): vscode.Disposable {
    const selector: vscode.DocumentSelector = [
        { scheme: "file", language: "vn" },
        { scheme: "untitled", language: "vn" },
    ];
    return vscode.Disposable.from(
        vscode.languages.registerDocumentFormattingEditProvider(selector, {
            provideDocumentFormattingEdits: (document) => formatEdits(context, document),
        }),
        vscode.languages.registerDocumentRangeFormattingEditProvider(selector, {
            provideDocumentRangeFormattingEdits: (document, range) => formatEdits(context, document, range),
        }),
    );
}
