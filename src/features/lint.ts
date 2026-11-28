import * as vscode from "vscode";

export const FIX_ALL_KIND = "source.fixAll.vn";

/**
 * The language server publishes the `vn-lint` findings next to the compiler diagnostics and offers each
 * fix as a quick fix; this applies every auto-fixable one in the active file with the server's own
 * `source.fixAll.vn` action, the same loop `vn lint --fix` runs.
 */
export async function fixLintProblems(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== "vn") {
        void vscode.window.showInformationMessage("Open a Varn file to fix its lint problems.");
        return;
    }
    await vscode.commands.executeCommand("editor.action.sourceAction", {
        kind: FIX_ALL_KIND,
        apply: "first",
    });
}
