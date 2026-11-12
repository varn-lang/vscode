import type { ExtensionContext } from "vscode";
import type { VnIrApi } from "./src/ir/index.js";
import { ExtensionManager } from "./src/manager.js";

/** What other code, including the integration tests, may observe of the extension. */
export interface VnExtensionApi {
    ir: VnIrApi;
}

let manager: ExtensionManager | undefined;

export async function activate(context: ExtensionContext): Promise<VnExtensionApi> {
    manager = new ExtensionManager(context);
    await manager.start();
    if (!manager.ir) throw new Error("the compiler IR integration did not start");
    return { ir: manager.ir };
}

export async function deactivate(): Promise<void> {
    if (manager) {
        await manager.stop();
        manager = undefined;
    }
}
