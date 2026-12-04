export type ViewKind = "machine" | "clif";

export const INSPECT_PHASES = [
    "tokens",
    "ast",
    "modules",
    "symbols",
    "check:types",
    "tir",
    "bytecode",
    "scope",
    "caps",
    "graph",
    "summary",
    "typeloss",
    "layout",
    "tiers",
    "bails",
    "clif",
    "gc",
];

export const CLI = {
    run: (file: string, verbose: boolean) => (verbose ? ["run", file, "--verbose"] : ["run", file]),
    check: (file: string) => ["check", file],
    build: (file: string) => ["build", file],
    test: (file: string) => ["test", file],
    bench: (file: string) => ["bench", file],
    inspectPhases: (file: string, phases: string[]) => ["inspect", "phases", file, "-p", phases.join(",")],
    inspectView: (kind: ViewKind, file: string, wrapper: boolean) => {
        const args = ["inspect", kind, file, "--stdin"];
        return wrapper ? [...args, "--wrapper"] : args;
    },
    formatStdin: (file: string) => ["fmt", "--stdin", "--stdin-filename", file],
    repl: () => ["repl"],
    doctor: () => ["doctor"],
    cacheClean: () => ["cache", "clean"],
    init: (directory: string, name: string) => {
        const args = ["init"];
        if (directory) args.push(directory);
        if (name) args.push("--name", name);
        return args;
    },
    pkgInstall: () => ["pkg", "install"],
    pkgUpdate: () => ["pkg", "update"],
    pkgAdd: (alias: string, origin: string) => ["pkg", "add", alias, origin],
    pkgRemove: (alias: string) => ["pkg", "remove", alias],
    task: (name: "build" | "check" | "test") => (name === "build" ? [name, "${file}"] : [name]),
    languageServer: () => ["lsp"],
    debugAdapter: (address: string) => ["dap", "--connect", address],
};
