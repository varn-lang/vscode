import { getClient } from "../client.js";
import { type CfgData } from "./linemap.js";
import { type IrKind } from "./model.js";

export async function executeServerCommand(command: string, sourceUri: string): Promise<unknown> {
    const client = getClient();
    if (!client) throw new Error("the Varn language server is not running");
    return client.sendRequest("workspace/executeCommand", { command, arguments: [sourceUri] });
}

export async function fetchIrText(kind: IrKind, sourceUri: string): Promise<string> {
    const result = await executeServerCommand(kind === "ssa" ? "vn.showSSA" : "vn.showBytecode", sourceUri);
    return typeof result === "string" ? result : JSON.stringify(result, null, 2);
}

export async function fetchCfg(sourceUri: string): Promise<CfgData | undefined> {
    const result = await executeServerCommand("vn.getCFG", sourceUri);
    if (!result || typeof result !== "object" || !("functions" in result)) return undefined;
    return result as CfgData;
}
