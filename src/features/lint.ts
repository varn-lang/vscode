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
    const actions = await requestFixAll(document);
    const fixAll = actions?.find((action) => action.kind?.value === FIX_ALL_KIND && action.edit);
    if (!fixAll?.edit) {
        void vscode.window.showInformationMessage("There is nothing to fix automatically.");
        return;
    }
    await vscode.workspace.applyEdit(fixAll.edit);
}

const MAX_ATTEMPTS = 5;

async function requestFixAll(document: vscode.TextDocument): Promise<vscode.CodeAction[] | undefined> {
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await vscode.commands.executeCommand<vscode.CodeAction[]>(
                "vscode.executeCodeActionProvider",
                document.uri,
                new vscode.Range(0, 0, document.lineCount, 0),
                FIX_ALL_KIND,
            );
        } catch (error) {
            const contentModified = error instanceof Error && error.name === "Canceled";
            if (!contentModified || attempt === MAX_ATTEMPTS) {
                throw error;
            }
        }
    }
}
