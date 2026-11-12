import * as vscode from "vscode";
import * as path from "node:path";
import { resolveTargetFile, runInOutputChannel, resolveCliPath, formatTerminalCommand } from "./base.js";
import { reportMissingBinary } from "../binary.js";
import { updateBuildModeStatusBar } from "../status.js";

type TargetUri = vscode.Uri | string | undefined;

const DEBUG_PHASES = [
    "tokens",
    "ast",
    "bytecode",
    "symbols",
    "binds",
    "modules",
    "types",
    "expr",
    "errors",
    "trace",
    "calls",
    "consts",
    "scope",
    "graph",
];

function toUri(target: TargetUri): vscode.Uri | undefined {
    return typeof target === "string" ? vscode.Uri.parse(target) : target;
}

interface Invocation {
    file: string;
    cliPath: string;
    cwd: string;
    name: string;
}

function prepare(context: vscode.ExtensionContext, target: TargetUri): Invocation | undefined {
    const file = resolveTargetFile(toUri(target));
    if (!file) return undefined;

    const cliPath = resolveCliPath(context);
    if (!cliPath) {
        void reportMissingBinary();
        return undefined;
    }
    return { file, cliPath, cwd: path.dirname(file), name: path.basename(file) };
}

/** Run a Varn file (vn run). */
function runVnFile(
    context: vscode.ExtensionContext,
    uri: TargetUri,
    opts: { terminal: boolean; verbose?: boolean },
): void {
    const run = prepare(context, uri);
    if (!run) return;

    const verbose = opts.verbose ?? vscode.workspace.getConfiguration("vn").get<boolean>("run.verbose") ?? false;
    const args = ["run", run.file];
    if (verbose) args.push("--verbose");

    if (opts.terminal) {
        const terminal = vscode.window.createTerminal({ name: `Varn Run: ${run.name}`, cwd: run.cwd });
        terminal.show(true);
        terminal.sendText(formatTerminalCommand(run.cliPath, args));
    } else {
        runInOutputChannel(run.cliPath, args, run.cwd, `Run: ${run.name}`);
    }
}

/** Check types in a Varn file (vn check). */
function runCheck(context: vscode.ExtensionContext, uri: TargetUri): void {
    const run = prepare(context, uri);
    if (run) runInOutputChannel(run.cliPath, ["check", run.file], run.cwd, `Check: ${run.name}`);
}

/** Compile a Varn file (vn build). */
function runBuild(context: vscode.ExtensionContext, uri: TargetUri): void {
    const run = prepare(context, uri);
    if (run) runInOutputChannel(run.cliPath, ["build", run.file], run.cwd, `Build: ${run.name}`);
}

/** Inspect specific debug phases (vn debug -p <phases>). */
function runWithDebugPhase(context: vscode.ExtensionContext, uri: TargetUri, phases: string[], label: string): void {
    const run = prepare(context, uri);
    if (!run) return;
    runInOutputChannel(run.cliPath, ["debug", run.file, "-p", phases.join(",")], run.cwd, `${label}: ${run.name}`);
}

/** Benchmark a Varn file (vn bench). */
function runBench(context: vscode.ExtensionContext, uri: TargetUri): void {
    const run = prepare(context, uri);
    if (run) runInOutputChannel(run.cliPath, ["bench", run.file], run.cwd, `Bench: ${run.name}`);
}

/** Prompt for debug phases and run the debug tool. */
async function runWithPhases(context: vscode.ExtensionContext, uri: TargetUri): Promise<void> {
    if (!resolveTargetFile(toUri(uri))) return;

    const selected = await vscode.window.showQuickPick(DEBUG_PHASES, {
        canPickMany: true,
        placeHolder: "Select debug phases to enable",
    });
    if (selected && selected.length > 0) runWithDebugPhase(context, uri, selected, "Debug");
}

/**
 * Run the tests of a file (vn test). The CLI selects test files, not test
 * functions, so a test name only labels the output.
 */
function runTest(context: vscode.ExtensionContext, uri: TargetUri, testName?: string): void {
    const run = prepare(context, uri);
    if (!run) return;
    const label = testName ? `${testName} (whole file)` : run.name;
    runInOutputChannel(run.cliPath, ["test", run.file], run.cwd, `Test ${label}`);
}

/**
 * Benchmark a file (vn bench). The CLI benchmarks whole files, so a benchmark
 * name only labels the output.
 */
function runBenchmark(context: vscode.ExtensionContext, uri: TargetUri, benchName?: string): void {
    const run = prepare(context, uri);
    if (!run) return;
    const label = benchName ? `${benchName} (whole file)` : run.name;
    runInOutputChannel(run.cliPath, ["bench", run.file], run.cwd, `Benchmark ${label}`);
}

/** Toggle the build mode between debug and release. */
async function toggleBuildMode(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("vn");
    const next = cfg.get<string>("buildMode", "release") === "release" ? "debug" : "release";
    await cfg.update("buildMode", next, vscode.ConfigurationTarget.Global);
    updateBuildModeStatusBar();
    void vscode.window.showInformationMessage(`Varn build mode switched to: ${next.toUpperCase()}`);
}

export {
    runVnFile,
    runCheck,
    runBuild,
    runWithDebugPhase,
    runBench,
    runWithPhases,
    toggleBuildMode,
    runTest,
    runBenchmark,
};
