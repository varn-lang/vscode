export type IrKind = "ssa" | "bytecode" | "machine" | "clif";

export interface IrBlock {
    id: string;
    line: number;
    endLine: number;
}

export interface IrFunction {
    name: string;
    index: number;
    flags: string;
    line: number;
    endLine: number;
    blocks: IrBlock[];
}

export const SCHEMES: Record<IrKind, string> = { ssa: "vn-ssa", bytecode: "vn-bytecode", machine: "vn-asm", clif: "vn-clif" };
export const EXTENSIONS: Record<IrKind, string> = { ssa: "vn-ssa", bytecode: "vn-bc", machine: "vn-asm", clif: "vn-clif" };
export const LANGUAGES: Record<IrKind, string> = { ssa: "vn-ssa", bytecode: "vn-bytecode", machine: "vn-asm", clif: "vn-clif" };
export const KIND_TITLES: Record<IrKind, string> = { ssa: "SSA", bytecode: "bytecode", machine: "machine code", clif: "Cranelift IR" };

export function kindOfLanguage(languageId: string): IrKind | undefined {
    return (Object.keys(LANGUAGES) as IrKind[]).find((kind) => LANGUAGES[kind] === languageId);
}

const SSA_FUNCTION = /^fn\s+(<[^>]+>|.+?):(?:\s+\[([^\]]*)\])?\s*$/;
const BYTECODE_FUNCTION = /^fn\s+(<[^>]+>|.+?)\s+\(arity \d+, registers \d+, upvalues \d+\)(?:\s+\[([^\]]*)\])?/;
const NATIVE_FUNCTION = /^fn\s+(<[^>]+>|.+?)\s+\[([^\]]*)\]\s*$/;
const SSA_BLOCK = /^\s*(b\d+)\(/;
const BYTECODE_SECTION = /^\s+(constants|code)\b/;
const CLIF_BLOCK = /^\s*(?:@[0-9a-fA-F]+\s+)?(block\d+)\b(?=\(|:)/;
const MACHINE_SECTION = /^\s+;\s+(function body|entry wrapper)\b/;

export function parseIr(kind: IrKind, lines: readonly string[]): IrFunction[] {
    const functions: IrFunction[] = [];
    const functionPattern = { ssa: SSA_FUNCTION, bytecode: BYTECODE_FUNCTION, machine: NATIVE_FUNCTION, clif: NATIVE_FUNCTION }[kind];
    const blockPattern = { ssa: SSA_BLOCK, bytecode: BYTECODE_SECTION, machine: MACHINE_SECTION, clif: CLIF_BLOCK }[kind];

    lines.forEach((text, line) => {
        const header = functionPattern.exec(text);
        if (header) {
            functions.push({ name: header[1], index: functions.length, flags: header[2] ?? "", line, endLine: line, blocks: [] });
            return;
        }
        const current = functions[functions.length - 1];
        if (!current) return;
        const block = blockPattern.exec(text);
        if (block) current.blocks.push({ id: block[1], line, endLine: line });
    });

    functions.forEach((fn, position) => {
        const limit = (functions[position + 1]?.line ?? lines.length) - 1;
        fn.endLine = lastNonBlank(lines, fn.line, limit);
        fn.blocks.forEach((block, at) => {
            const blockLimit = (fn.blocks[at + 1]?.line ?? fn.endLine + 1) - 1;
            block.endLine = lastNonBlank(lines, block.line, Math.min(blockLimit, fn.endLine));
        });
    });
    return functions;
}

function lastNonBlank(lines: readonly string[], from: number, to: number): number {
    let end = Math.max(from, to);
    while (end > from && lines[end].trim() === "") end--;
    return end;
}

export function functionAt(functions: readonly IrFunction[], line: number): IrFunction | undefined {
    return functions.find((fn) => line >= fn.line && line <= fn.endLine);
}

export function functionForClosure(functions: readonly IrFunction[], closureIndex: number): IrFunction | undefined {
    const offset = functions[0]?.name === "<module>" ? 1 : 0;
    return functions[closureIndex + offset];
}

export interface IrToken {
    text: string;
    start: number;
    end: number;
}

const TOKEN = /\bL\d+\b|tir#\d+|#\d+|0x[0-9a-fA-F]+|\b(?:global|native)@\d+|@\d+|\bic\d+\b|\b(?:block|sig|fn|gv|ss)\d+\b|\b[vbr]\d+\b|[A-Za-z_][\w.]*/g;

export function tokenAt(text: string, character: number): IrToken | undefined {
    for (const match of text.matchAll(TOKEN)) {
        const start = match.index ?? 0;
        const end = start + match[0].length;
        if (character >= start && character <= end) return { text: match[0], start, end };
    }
    return undefined;
}

export function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface SourceLink {
    kind: IrKind;
    sourceUri: string;
}

export function sourceOf(uri: { scheme: string; query: string }): SourceLink | undefined {
    const kind = (Object.keys(SCHEMES) as IrKind[]).find((candidate) => SCHEMES[candidate] === uri.scheme);
    if (!kind || !uri.query) return undefined;
    return { kind, sourceUri: decodeURIComponent(uri.query) };
}
