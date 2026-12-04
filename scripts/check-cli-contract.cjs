const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { transformSync } = require("esbuild");

const root = path.resolve(__dirname, "..");
const binName = process.platform === "win32" ? "vn.exe" : "vn";
const cli = process.env.VN_CLI_PATH ?? path.resolve(root, "..", "varn-lang", "target", "release", binName);
if (!fs.existsSync(cli)) {
    console.error(`vn not found: ${cli}. Set VN_CLI_PATH.`);
    process.exit(1);
}

const source = fs.readFileSync(path.join(root, "src", "cli.ts"), "utf8");
const loaded = { exports: {} };
new Function("module", "exports", transformSync(source, { loader: "ts", format: "cjs" }).code)(loaded, loaded.exports);
const { CLI, INSPECT_PHASES } = loaded.exports;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "vn-cli-contract-"));
const program = "function double(value: int): int {\n    return value * 2\n}\n\nprint(double(2))\n";
const file = path.join(work, "main.vn");
fs.writeFileSync(file, program);
const manifest = ['name = "contract"', 'main = "main.vn"', ""].join("\n");
fs.writeFileSync(path.join(work, "vn.toml"), manifest);
fs.mkdirSync(path.join(work, "tests"));
fs.writeFileSync(path.join(work, "tests", "main.test.vn"), program);

const executed = {
    run: [CLI.run(file, false), CLI.run(file, true)],
    check: [CLI.check(file)],
    build: [CLI.build(file)],
    test: [CLI.test(file)],
    bench: [CLI.bench(file)],
    inspectPhases: INSPECT_PHASES.map((phase) => CLI.inspectPhases(file, [phase])),
    inspectView: [CLI.inspectView("machine", file, true), CLI.inspectView("clif", file, false)],
    formatStdin: [CLI.formatStdin(file)],
    task: [CLI.task("check"), CLI.task("test"), CLI.task("build").map((arg) => arg.replace("${file}", file))],
    doctor: [CLI.doctor()],
    init: [CLI.init("project", "demo")],
};

const parsedOnly = {
    repl: CLI.repl(),
    cacheClean: CLI.cacheClean(),
    pkgInstall: CLI.pkgInstall(),
    pkgUpdate: CLI.pkgUpdate(),
    pkgAdd: CLI.pkgAdd("alias", "origin"),
    pkgRemove: CLI.pkgRemove("alias"),
    languageServer: CLI.languageServer(),
    debugAdapter: CLI.debugAdapter("127.0.0.1:9"),
};

const failures = [];
for (const name of Object.keys(CLI)) {
    if (!(name in executed) && !(name in parsedOnly)) failures.push(`CLI.${name} has no contract check`);
}

function expectSuccess(args, input) {
    const result = spawnSync(cli, args, { cwd: work, input, encoding: "utf8", timeout: 120_000 });
    if (result.status !== 0) {
        const detail = (result.stderr || result.error?.message || result.stdout).trim().slice(0, 400);
        failures.push(`vn ${args.join(" ")} → ${result.status}\n    ${detail}`);
    }
}

let count = 0;
for (const invocations of Object.values(executed)) {
    for (const args of invocations) {
        expectSuccess(args, program);
        count += 1;
    }
}
for (const args of Object.values(parsedOnly)) {
    expectSuccess([...args, "--help"]);
    count += 1;
}

fs.rmSync(work, { recursive: true, force: true });

if (failures.length) {
    console.error(`CLI contract broken (${failures.length}):\n  ${failures.join("\n  ")}`);
    process.exit(1);
}
console.log(`CLI contract: ${count} invocations accepted by ${cli}`);
