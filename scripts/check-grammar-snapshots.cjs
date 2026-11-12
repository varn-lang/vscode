const fs = require("node:fs");
const path = require("node:path");
const vt = require("vscode-textmate");
const onig = require("vscode-oniguruma");

const root = path.resolve(__dirname, "..");
const GRAMMARS = {
    ".vn": { scope: "source.vn", file: "vn.tmLanguage.json" },
    ".vn-ssa": { scope: "source.vn-ssa", file: "vn-ssa.tmLanguage.json" },
    ".vn-bc": { scope: "source.vn-bytecode", file: "vn-bytecode.tmLanguage.json" },
    ".vn-asm": { scope: "source.vn-asm", file: "vn-asm.tmLanguage.json" },
    ".vn-clif": { scope: "source.vn-clif", file: "vn-clif.tmLanguage.json" },
};
const fixtures = path.join(root, "test", "grammar");
const update = process.argv.includes("--update");

async function loadGrammars() {
    const wasm = fs.readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")).buffer;
    await onig.loadWASM(wasm);
    const byScope = new Map(Object.values(GRAMMARS).map((g) => [g.scope, path.join(root, "syntaxes", g.file)]));
    const registry = new vt.Registry({
        onigLib: Promise.resolve({
            createOnigScanner: (sources) => new onig.OnigScanner(sources),
            createOnigString: (text) => new onig.OnigString(text),
        }),
        loadGrammar: async (name) => (byScope.has(name) ? vt.parseRawGrammar(fs.readFileSync(byScope.get(name), "utf8"), byScope.get(name)) : null),
    });
    const loaded = {};
    for (const [extension, g] of Object.entries(GRAMMARS)) loaded[extension] = await registry.loadGrammar(g.scope);
    return loaded;
}

function snapshot(grammar, text) {
    const out = [];
    let ruleStack = vt.INITIAL;
    text.split(/\r?\n/).forEach((line, index) => {
        out.push(`${index + 1}: ${line}`);
        const result = grammar.tokenizeLine(line, ruleStack);
        ruleStack = result.ruleStack;
        for (const token of result.tokens) {
            const piece = line.slice(token.startIndex, token.endIndex);
            if (!piece.trim()) continue;
            const scopes = token.scopes.slice(1).join(" ") || "(none)";
            out.push(`    ${JSON.stringify(piece)} ${scopes}`);
        }
    });
    return out.join("\n") + "\n";
}

(async () => {
    const grammars = await loadGrammars();
    const sources = fs
        .readdirSync(fixtures)
        .filter((name) => Object.keys(GRAMMARS).some((extension) => name.endsWith(extension)))
        .sort();
    let failed = 0;
    for (const name of sources) {
        const extension = Object.keys(GRAMMARS).find((candidate) => name.endsWith(candidate));
        const actual = snapshot(grammars[extension], fs.readFileSync(path.join(fixtures, name), "utf8"));
        const expectedPath = path.join(fixtures, `${name}.snap`);
        if (update || !fs.existsSync(expectedPath)) {
            fs.writeFileSync(expectedPath, actual);
            console.log(`  wrote ${name}.snap`);
            continue;
        }
        const expected = fs.readFileSync(expectedPath, "utf8").replace(/\r\n/g, "\n");
        if (expected === actual.replace(/\r\n/g, "\n")) {
            console.log(`  ok    ${name}`);
            continue;
        }
        failed++;
        const want = expected.split("\n");
        const got = actual.split("\n");
        const at = want.findIndex((line, i) => line !== got[i]);
        console.log(`  FAIL  ${name} (first difference at line ${at + 1})`);
        console.log(`        expected: ${want[at]}`);
        console.log(`        actual:   ${got[at]}`);
    }
    if (failed > 0) {
        console.error(`${failed} grammar snapshot(s) differ. Review them, then run pnpm run grammar:snapshot -- --update.`);
        process.exit(1);
    }
})();
