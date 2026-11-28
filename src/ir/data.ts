import * as vscode from "vscode";
import { getClient } from "../client.js";
import { type CfgData } from "./linemap.js";
import { type IrKind } from "./model.js";
import { fetchViewText } from "./view.js";

export async function executeServerCommand(command: string, sourceUri: string, ...extra: unknown[]): Promise<unknown> {
    const client = getClient();
    if (!client) throw new Error("the Varn language server is not running");
    return client.sendRequest("workspace/executeCommand", { command, arguments: [sourceUri, ...extra] });
}

export async function fetchIrText(kind: IrKind, sourceUri: string): Promise<string> {
    if (kind === "machine" || kind === "clif") {
        const withWrapper = vscode.workspace.getConfiguration("vn").get<boolean>("ir.machineCodeWrapper", false);
        return fetchViewText(kind, sourceUri, withWrapper);
    }
    const commands = { ssa: "vn.showSSA", bytecode: "vn.showBytecode" } as const;
    const result = await executeServerCommand(commands[kind], sourceUri);
    if (typeof result !== "string") throw new Error("the language server returned nothing: open the file and fix its errors first");
    return result;
}

export async function fetchCfg(sourceUri: string): Promise<CfgData | undefined> {
    const result = await executeServerCommand("vn.getCFG", sourceUri);
    if (!result || typeof result !== "object" || !("functions" in result)) return undefined;
    return result as CfgData;
}
