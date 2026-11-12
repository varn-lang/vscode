import * as vscode from "vscode";
import { describeOperation } from "./opcodes.js";
import { escapeRegExp, functionAt, functionForClosure, parseIr, tokenAt, type IrFunction, type IrKind } from "./model.js";

interface Found {
    line: number;
    start: number;
    end: number;
}

interface Parsed {
    kind: IrKind;
    lines: string[];
    functions: IrFunction[];
}

function parse(document: vscode.TextDocument): Parsed {
    const kind: IrKind = document.languageId === "vn-ssa" ? "ssa" : "bytecode";
    const lines = Array.from({ length: document.lineCount }, (_, index) => document.lineAt(index).text);
    return { kind, lines, functions: parseIr(kind, lines) };
}

function toRange(found: Found): vscode.Range {
    return new vscode.Range(found.line, found.start, found.line, found.end);
}

function search(lines: readonly string[], from: number, to: number, pattern: RegExp): Found | undefined {
    for (let line = from; line <= to; line++) {
        const match = pattern.exec(lines[line]);
        if (match) {
            const start = (match.index ?? 0) + (match[0].length - (match[1] ?? match[0]).length);
            return { line, start, end: start + (match[1] ?? match[0]).length };
        }
    }
    return undefined;
}

function occurrences(lines: readonly string[], from: number, to: number, token: string): Found[] {
    const found: Found[] = [];
    const pattern = new RegExp(`(?<![\\w#@])${escapeRegExp(token)}(?![\\w])`, "g");
    for (let line = from; line <= to; line++) {
        for (const match of lines[line].matchAll(pattern)) {
            const start = match.index ?? 0;
            found.push({ line, start, end: start + token.length });
        }
    }
    return found;
}

function headerName(parsed: Parsed, fn: IrFunction): Found {
    const text = parsed.lines[fn.line];
    const start = text.indexOf(fn.name);
    return { line: fn.line, start, end: start + fn.name.length };
}

function definitionOf(parsed: Parsed, token: string, atLine: number): Found | undefined {
    const { kind, lines, functions } = parsed;
    const closure = /^tir#(\d+)$/.exec(token);
    if (closure) {
        const target = functionForClosure(functions, Number(closure[1]));
        return target ? headerName(parsed, target) : undefined;
    }
    const fn = functionAt(functions, atLine);
    if (!fn) return undefined;
    const escaped = escapeRegExp(token);
    if (kind === "ssa") {
        if (/^v\d+$/.test(token)) return search(lines, fn.line, fn.endLine, new RegExp(`\\b(${escaped})\\b(?=\\s*[:=])`));
        if (/^b\d+$/.test(token)) return search(lines, fn.line, fn.endLine, new RegExp(`^\\s*(${escaped})\\(`));
        return undefined;
    }
    if (/^#\d+$/.test(token)) return search(lines, fn.line, fn.endLine, new RegExp(`^\\s+(${escaped})\\s`));
    if (/^r\d+$/.test(token)) {
        const assignment = new RegExp(`\\b(${escaped})\\b\\s*=(?!=)`);
        for (let line = atLine; line >= fn.line; line--) {
            const match = assignment.exec(lines[line]);
            if (match) return { line, start: match.index, end: match.index + token.length };
        }
        return headerName(parsed, fn);
    }
    return undefined;
}

function scopeOf(parsed: Parsed, token: string, atLine: number): [number, number] | undefined {
    if (/^tir#\d+$/.test(token)) return [0, parsed.lines.length - 1];
    const fn = functionAt(parsed.functions, atLine);
    return fn ? [fn.line, fn.endLine] : undefined;
}

function predecessors(parsed: Parsed, fn: IrFunction, block: string): string[] {
    const sources: string[] = [];
    for (const candidate of fn.blocks) {
        for (let line = candidate.line; line <= candidate.endLine; line++) {
            if (/^\s*(branch|jump|switch)\b/.test(parsed.lines[line]) && new RegExp(`\\b${block}\\b`).test(parsed.lines[line])) {
                sources.push(candidate.id);
                break;
            }
        }
    }
    return sources;
}

export class IrLanguageFeatures
    implements
        vscode.DocumentSymbolProvider,
        vscode.FoldingRangeProvider,
        vscode.DefinitionProvider,
        vscode.ReferenceProvider,
        vscode.DocumentHighlightProvider,
        vscode.HoverProvider
{
    provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
        const parsed = parse(document);
        return parsed.functions.map((fn) => {
            const name = headerName(parsed, fn);
            const symbol = new vscode.DocumentSymbol(
                fn.name,
                fn.flags,
                vscode.SymbolKind.Function,
                new vscode.Range(fn.line, 0, fn.endLine, parsed.lines[fn.endLine].length),
                toRange(name),
            );
            symbol.children = fn.blocks.map((block) => {
                const text = parsed.lines[block.line];
                const start = text.search(/\S/);
                return new vscode.DocumentSymbol(
                    block.id,
                    "",
                    parsed.kind === "ssa" ? vscode.SymbolKind.Namespace : vscode.SymbolKind.Constant,
                    new vscode.Range(block.line, 0, block.endLine, parsed.lines[block.endLine].length),
                    new vscode.Range(block.line, start, block.line, start + block.id.length),
                );
            });
            return symbol;
        });
    }

    provideFoldingRanges(document: vscode.TextDocument): vscode.FoldingRange[] {
        const parsed = parse(document);
        const ranges: vscode.FoldingRange[] = [];
        for (const fn of parsed.functions) {
            if (fn.endLine > fn.line) ranges.push(new vscode.FoldingRange(fn.line, fn.endLine));
            for (const block of fn.blocks) if (block.endLine > block.line) ranges.push(new vscode.FoldingRange(block.line, block.endLine));
        }
        return ranges;
    }

    provideDefinition(document: vscode.TextDocument, position: vscode.Position): vscode.Location | undefined {
        const token = tokenAt(document.lineAt(position.line).text, position.character);
        if (!token) return undefined;
        const found = definitionOf(parse(document), token.text, position.line);
        return found ? new vscode.Location(document.uri, toRange(found)) : undefined;
    }

    provideReferences(document: vscode.TextDocument, position: vscode.Position): vscode.Location[] {
        const parsed = parse(document);
        const token = tokenAt(document.lineAt(position.line).text, position.character);
        const scope = token && scopeOf(parsed, token.text, position.line);
        if (!token || !scope || !/^(tir#\d+|[vbr]\d+|#\d+)$/.test(token.text)) return [];
        return occurrences(parsed.lines, scope[0], scope[1], token.text).map((found) => new vscode.Location(document.uri, toRange(found)));
    }

    provideDocumentHighlights(document: vscode.TextDocument, position: vscode.Position): vscode.DocumentHighlight[] {
        const parsed = parse(document);
        const token = tokenAt(document.lineAt(position.line).text, position.character);
        const scope = token && scopeOf(parsed, token.text, position.line);
        if (!token || !scope || !/^(tir#\d+|[vbr]\d+|#\d+)$/.test(token.text)) return [];
        const definition = definitionOf(parsed, token.text, position.line);
        return occurrences(parsed.lines, scope[0], scope[1], token.text).map((found) => {
            const isDefinition = definition?.line === found.line && definition.start === found.start;
            return new vscode.DocumentHighlight(toRange(found), isDefinition ? vscode.DocumentHighlightKind.Write : vscode.DocumentHighlightKind.Read);
        });
    }

    provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
        const parsed = parse(document);
        const token = tokenAt(document.lineAt(position.line).text, position.character);
        if (!token) return undefined;
        const range = new vscode.Range(position.line, token.start, position.line, token.end);
        const markdown = new vscode.MarkdownString();

        const description = describeOperation(parsed.kind, token.text);
        if (description) {
            markdown.appendMarkdown(`**${token.text}**  \n${description}`);
            return new vscode.Hover(markdown, range);
        }

        const closure = /^tir#(\d+)$/.exec(token.text);
        if (closure) {
            const target = functionForClosure(parsed.functions, Number(closure[1]));
            if (!target) return undefined;
            markdown.appendMarkdown(`Function **${target.name}**${target.flags ? ` \`[${target.flags}]\`` : ""}  \n${target.blocks.length} ${parsed.kind === "ssa" ? "blocks" : "sections"}, line ${target.line + 1}`);
            return new vscode.Hover(markdown, range);
        }

        const fn = functionAt(parsed.functions, position.line);
        if (!fn) return undefined;
        const definition = definitionOf(parsed, token.text, position.line);
        if (/^b\d+$/.test(token.text) && parsed.kind === "ssa") {
            const from = predecessors(parsed, fn, token.text);
            markdown.appendMarkdown(`Block **${token.text}**  \n${from.length ? `reached from ${from.join(", ")}` : "entry block or unreachable"}`);
            return new vscode.Hover(markdown, range);
        }
        if (definition && /^([vr]\d+|#\d+)$/.test(token.text)) {
            markdown.appendCodeblock(parsed.lines[definition.line].trim(), parsed.kind === "ssa" ? "vn-ssa" : "vn-bytecode");
            return new vscode.Hover(markdown, range);
        }
        return undefined;
    }
}

export function registerIrLanguageFeatures(): vscode.Disposable {
    const features = new IrLanguageFeatures();
    const registrations: vscode.Disposable[] = [];
    for (const language of ["vn-ssa", "vn-bytecode"]) {
        const selector: vscode.DocumentSelector = { language };
        registrations.push(
            vscode.languages.registerDocumentSymbolProvider(selector, features),
            vscode.languages.registerFoldingRangeProvider(selector, features),
            vscode.languages.registerDefinitionProvider(selector, features),
            vscode.languages.registerReferenceProvider(selector, features),
            vscode.languages.registerDocumentHighlightProvider(selector, features),
            vscode.languages.registerHoverProvider(selector, features),
        );
    }
    return vscode.Disposable.from(...registrations);
}
