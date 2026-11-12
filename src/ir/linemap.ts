import { type IrFunction, type IrKind } from "./model.js";

export interface CfgInstruction {
    dest?: string;
    line: number;
    op: string;
    repr: string;
}

export interface CfgSuccessor {
    kind: string;
    target: string;
    cond?: string;
    args?: string[];
}

export interface CfgBlock {
    id: string;
    params: string[];
    insts: CfgInstruction[];
    preds: string[];
    successors: CfgSuccessor[];
    term_line: number;
    terminator: string;
}

export interface CfgFunction {
    name: string;
    entry: string;
    is_async: boolean;
    is_generator: boolean;
    blocks: CfgBlock[];
}

export interface CfgData {
    filename: string;
    functions: CfgFunction[];
}

/** Maps the lines of an IR document to the source lines (one based) they were made from. */
export function mapToSource(kind: IrKind, lines: readonly string[], functions: readonly IrFunction[], cfg?: CfgData): Map<number, number> {
    const map = new Map<number, number>();
    if (kind === "machine" || kind === "clif") {
        const annotation = kind === "machine" ? /^\s+[0-9a-f]{4,}\s+(\d+)\s{2}/ : /;\s+line\s+(\d+)\s*$/;
        lines.forEach((text, line) => {
            const found = annotation.exec(text);
            if (found) map.set(line, Number(found[1]));
        });
        return map;
    }
    if (kind === "bytecode") {
        lines.forEach((text, line) => {
            const instruction = /^\s+\d{4}\s+(\d+)\s+[A-Z]/.exec(text);
            if (instruction) map.set(line, Number(instruction[1]));
        });
        return map;
    }
    if (!cfg || cfg.functions.length !== functions.length) return map;
    functions.forEach((fn, position) => {
        const data = cfg.functions[position];
        if (data.name !== fn.name) return;
        fn.blocks.forEach((block, at) => {
            const blockData = data.blocks[at];
            if (!blockData) return;
            const body: number[] = [];
            for (let line = block.line + 1; line <= block.endLine; line++) if (lines[line].trim() !== "") body.push(line);
            if (body.length !== blockData.insts.length + 1) return;
            blockData.insts.forEach((inst, index) => map.set(body[index], inst.line));
            map.set(body[body.length - 1], blockData.term_line);
        });
    });
    return map;
}

export function invert(map: ReadonlyMap<number, number>): Map<number, number[]> {
    const inverted = new Map<number, number[]>();
    for (const [irLine, sourceLine] of map) {
        const lines = inverted.get(sourceLine) ?? [];
        lines.push(irLine);
        inverted.set(sourceLine, lines);
    }
    return inverted;
}
