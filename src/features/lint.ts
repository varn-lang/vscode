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
    const document = editor.document;
    const whole = new vscode.Range(0, 0, document.lineCount, 0);
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        document.uri,
        whole,
        FIX_ALL_KIND,
    );
    const fixAll = actions?.find((action) => action.kind?.value === FIX_ALL_KIND && action.edit);
    if (!fixAll?.edit) {
        void vscode.window.showInformationMessage("There is nothing to fix automatically.");
        return;
    }
    await vscode.workspace.applyEdit(fixAll.edit);
}
