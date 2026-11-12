const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { build } = require("esbuild");
const { Rpc } = require("./lib/lsp-client.cjs");

const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : fallback);
const corpus = path.resolve(args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a)) ?? ".");
const limit = flag("--limit", 100);
const minimum = flag("--min", 0);
const examples = flag("--examples", 8);
const vn = process.env.VN_CLI_PATH;
if (!vn || !fs.existsSync(vn)) {
    console.error("Set VN_CLI_PATH to a vn binary.");
    process.exit(2);
}

function listFiles(dir) {
    const out = [];
    (function walk(current) {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            if (["node_modules", "target", ".git", "errors"].includes(entry.name)) continue;
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith(".vn")) out.push(full);
        }
    })(dir);
    return out;
}

(async () => {
    const outfile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ir-audit-")), "ir.cjs");
    await build({
        stdin: { contents: 'export * from "./src/ir/model.ts"; export * from "./src/ir/linemap.ts";', resolveDir: path.resolve(__dirname, ".."), loader: "ts" },
        outfile,
        bundle: true,
        platform: "node",
        format: "cjs",
        logLevel: "error",
    });
    const { parseIr, mapToSource } = require(outfile);

    const rpc = new Rpc(vn);
    await rpc.request("initialize", { processId: process.pid, rootUri: null, capabilities: {} });
    rpc.notify("initialized", {});

    const problems = [];
    let files = 0;
    let functions = 0;
    let blocks = 0;
    let aligned = 0;
    let bytecodeLines = 0;
    let bytecodeMapped = 0;
    const nativeInstructions = { machine: 0, clif: 0 };
    const nativeMapped = { machine: 0, clif: 0 };
    for (const file of listFiles(corpus).slice(0, limit)) {
        const uri = "file:///" + file.split(path.sep).join("/");
        rpc.notify("textDocument/didOpen", { textDocument: { uri, languageId: "vn", version: 1, text: fs.readFileSync(file, "utf8") } });
        let ssa = "";
        for (let attempt = 0; attempt < 15 && !ssa; attempt++) {
            const result = (await rpc.request("workspace/executeCommand", { command: "vn.showSSA", arguments: [uri] })).result;
            ssa = typeof result === "string" && result.includes("SSA function") ? result : "";
            if (!ssa) await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (!ssa) {
            rpc.notify("textDocument/didClose", { textDocument: { uri } });
            continue;
        }
        const bytecode = (await rpc.request("workspace/executeCommand", { command: "vn.showBytecode", arguments: [uri] })).result;
        const cfg = (await rpc.request("workspace/executeCommand", { command: "vn.getCFG", arguments: [uri] })).result;
        files++;
        const name = path.relative(corpus, file);

        const lines = ssa.split(/\r?\n/);
        const parsed = parseIr("ssa", lines);
        const declared = /; (\d+) SSA function/.exec(ssa);
        functions += parsed.length;
        if (declared && Number(declared[1]) !== parsed.length) problems.push(`${name}: the SSA header says ${declared[1]} functions, the parser found ${parsed.length}`);
        const map = mapToSource("ssa", lines, parsed, cfg);
        for (const fn of parsed) {
            for (const block of fn.blocks) {
                blocks++;
                let mapped = 0;
                let body = 0;
                for (let line = block.line + 1; line <= block.endLine; line++) {
                    if (lines[line].trim() === "") continue;
                    body++;
                    if (map.has(line)) mapped++;
                }
                if (body === mapped) aligned++;
                else problems.push(`${name}: block ${block.id} of ${fn.name} has ${body} lines and ${mapped} of them are mapped to the source`);
            }
        }

        const bcLines = String(bytecode).split(/\r?\n/);
        const bcParsed = parseIr("bytecode", bcLines);
        const headers = bcLines.filter((line) => line.startsWith("fn ")).length;
        if (headers !== bcParsed.length) problems.push(`${name}: the bytecode has ${headers} functions, the parser found ${bcParsed.length}`);
        const bcMap = mapToSource("bytecode", bcLines, bcParsed);
        const instructions = bcLines.filter((line) => /^\s+\d{4}\s+\d+\s+[A-Z]/.test(line)).length;
        bytecodeLines += instructions;
        bytecodeMapped += bcMap.size;

        for (const [kind, command] of [["machine", "vn.showMachineCode"], ["clif", "vn.showClif"]]) {
            const text = (await rpc.request("workspace/executeCommand", { command, arguments: [uri] })).result;
            if (typeof text !== "string") {
                problems.push(`${name}: ${command} returned nothing`);
                continue;
            }
            const nativeLines = text.split(/\r?\n/);
            const nativeFunctions = parseIr(kind, nativeLines);
            const nativeHeaders = nativeLines.filter((line) => line.startsWith("fn ")).length;
            if (nativeHeaders !== nativeFunctions.length) problems.push(`${name}: the ${kind} document has ${nativeHeaders} functions, the parser found ${nativeFunctions.length}`);
            const nativeMap = mapToSource(kind, nativeLines, nativeFunctions);
            const pattern = kind === "machine" ? /^\s+[0-9a-f]{4,}\s+(\d+|-)\s{2}/ : /^\s*@[0-9a-fA-F]{4}\s/;
            nativeInstructions[kind] += nativeLines.filter((line) => pattern.test(line)).length;
            nativeMapped[kind] += nativeMap.size;
        }
        rpc.notify("textDocument/didClose", { textDocument: { uri } });
    }
    rpc.proc.kill();
    const percent = blocks === 0 ? 0 : (aligned / blocks) * 100;
    console.log(`files=${files} functions=${functions} blocks=${blocks}: ${aligned} aligned with the source (${percent.toFixed(1)}%); bytecode instructions mapped ${bytecodeMapped}/${bytecodeLines}`);
    for (const kind of ["machine", "clif"]) {
        const share = nativeInstructions[kind] === 0 ? 0 : (nativeMapped[kind] / nativeInstructions[kind]) * 100;
        console.log(`${kind}: ${nativeMapped[kind]} of ${nativeInstructions[kind]} instructions carry a source line (${share.toFixed(1)}%)`);
    }
    for (const problem of problems.slice(0, examples)) console.log("  " + problem);
    if (problems.length > examples) console.log(`  ... ${problems.length - examples} more`);
    if (percent < minimum || bytecodeMapped !== bytecodeLines) process.exit(1);
    process.exit(0);
})();
