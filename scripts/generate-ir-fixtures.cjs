const fs = require("node:fs");
const path = require("node:path");
const { Rpc } = require("./lib/lsp-client.cjs");

const root = path.resolve(__dirname, "..");
const source = path.join(root, "test", "grammar", "ir-source.vn");
const vn = process.env.VN_CLI_PATH;
if (!vn || !fs.existsSync(vn)) {
    console.error("Set VN_CLI_PATH to a vn binary.");
    process.exit(2);
}

(async () => {
    const rpc = new Rpc(vn);
    await rpc.request("initialize", { processId: process.pid, rootUri: null, capabilities: {} });
    rpc.notify("initialized", {});
    const uri = "file:///" + source.split(path.sep).join("/");
    rpc.notify("textDocument/didOpen", { textDocument: { uri, languageId: "vn", version: 1, text: fs.readFileSync(source, "utf8") } });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    for (const [command, name] of [["vn.showSSA", "ir.vn-ssa"], ["vn.showBytecode", "ir.vn-bc"], ["vn.showMachineCode", "ir.vn-asm"], ["vn.showClif", "ir.vn-clif"]]) {
        const text = (await rpc.request("workspace/executeCommand", { command, arguments: [uri] })).result;
        const limit = name.endsWith("vn-asm") || name.endsWith("vn-clif") ? 130 : Infinity;
        const stable = String(text).split(source.split(path.sep).join("/")).join("sample.vn").split("\r\n").join("\n").split("\n").slice(0, limit).join("\n") + "\n";
        fs.writeFileSync(path.join(root, "test", "grammar", name), stable);
        console.log(`wrote ${name} (${stable.split("\n").length} lines)`);
    }
    rpc.proc.kill();
    process.exit(0);
})();
