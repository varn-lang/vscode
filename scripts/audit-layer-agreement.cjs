const fs = require("node:fs");
const path = require("node:path");
const vt = require("vscode-textmate");
const onig = require("vscode-oniguruma");
const { Rpc } = require("./lib/lsp-client.cjs");

const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : fallback);
const corpus = path.resolve(args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a)) ?? ".");
const limit = flag("--limit", 80);
const examples = flag("--examples", 3);
const vn = process.env.VN_CLI_PATH;
const grammarPath = path.join(__dirname, "..", "syntaxes", "vn.tmLanguage.json");

const FAMILIES = [
    [/^entity\.name\.function/, ["function", "method", "decorator"]],
    [/^variable\.parameter/, ["parameter"]],
    [/^variable\.other\.(object\.)?property/, ["property", "method", "function", "enumMember"]],
    [/^variable\.other\.enummember/, ["enumMember"]],
    [/^entity\.name\.type\.interface/, ["interface"]],
    [/^entity\.name\.type\.class|^support\.class/, ["class", "enum", "type", "interface", "namespace"]],
    [/^entity\.name\.namespace/, ["namespace"]],
    [/^entity\.name\.type\.parameter/, ["typeParameter"]],
    [/^(keyword|storage)/, ["keyword", "number"]],
    [/^constant\.numeric/, ["number"]],
];

async function loadGrammar() {
    const wasm = fs.readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")).buffer;
    await onig.loadWASM(wasm);
    const registry = new vt.Registry({
        onigLib: Promise.resolve({ createOnigScanner: (s) => new onig.OnigScanner(s), createOnigString: (t) => new onig.OnigString(t) }),
        loadGrammar: async (name) => (name === "source.vn" ? vt.parseRawGrammar(fs.readFileSync(grammarPath, "utf8"), grammarPath) : null),
    });
    return registry.loadGrammar("source.vn");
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
    const grammar = await loadGrammar();
    const rpc = new Rpc(vn);
    const init = await rpc.request("initialize", { processId: process.pid, rootUri: null, capabilities: {} });
    const legend = init.result.capabilities.semanticTokensProvider.legend;
    rpc.notify("initialized", {});
    const pairs = new Map();
    let compared = 0;
    for (const file of listFiles(corpus).slice(0, limit)) {
        const text = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
        const uri = "file:///" + file.split(path.sep).join("/");
        rpc.notify("textDocument/didOpen", { textDocument: { uri, languageId: "vn", version: 1, text } });
        let data = [];
        for (let i = 0; i < 20 && !data.length; i++) {
            data = (await rpc.request("textDocument/semanticTokens/full", { textDocument: { uri } })).result?.data ?? [];
            if (!data.length) await new Promise((r) => setTimeout(r, 150));
        }
        const semantic = new Map();
        let line = 0;
        let start = 0;
        for (let i = 0; i < data.length; i += 5) {
            line += data[i];
            start = data[i] === 0 ? start + data[i + 1] : data[i + 1];
            semantic.set(`${line}:${start}`, legend.tokenTypes[data[i + 3]]);
        }
        let stack = vt.INITIAL;
        text.split("\n").forEach((content, lineNumber) => {
            const result = grammar.tokenizeLine(content, stack);
            stack = result.ruleStack;
            for (const token of result.tokens) {
                const scope = token.scopes[token.scopes.length - 1];
                const type = semantic.get(`${lineNumber}:${token.startIndex}`);
                if (!type) continue;
                const family = FAMILIES.find(([pattern]) => pattern.test(scope));
                if (!family) continue;
                compared++;
                if (family[1].includes(type)) continue;
                const key = `${scope}  =>  semantic ${type}`;
                const entry = pairs.get(key) ?? { count: 0, examples: [] };
                entry.count++;
                if (entry.examples.length < examples) entry.examples.push(`${content.slice(token.startIndex, token.endIndex)} @ ${path.basename(file)}:${lineNumber + 1}`);
                pairs.set(key, entry);
            }
        });
        rpc.notify("textDocument/didClose", { textDocument: { uri } });
    }
    rpc.proc.kill();
    const total = [...pairs.values()].reduce((n, e) => n + e.count, 0);
    console.log(`compared ${compared} tokens, ${total} where the grammar and the server disagree on the kind of color`);
    for (const [key, entry] of [...pairs].sort((a, b) => b[1].count - a[1].count).slice(0, 25)) {
        console.log(`${String(entry.count).padStart(6)}  ${key}`);
        console.log(`          ${entry.examples.join("   ")}`);
    }
    process.exit(0);
})();
