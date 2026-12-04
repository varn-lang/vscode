import * as net from "node:net";
import * as vscode from "vscode";
import { CLI } from "./cli.js";
import { log } from "./log.js";

const HEADER_END = "\r\n\r\n";
const EXIT_GRACE_MS = 2000;

export class TerminalDebugAdapter implements vscode.DebugAdapter {
    private readonly messages = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
    readonly onDidSendMessage = this.messages.event;

    private readonly server: net.Server;
    private readonly disposables: vscode.Disposable[] = [this.messages];
    private readonly queued: string[] = [];
    private socket: net.Socket | undefined;
    private execution: vscode.TaskExecution | undefined;
    private buffer = Buffer.alloc(0);
    private exited = false;

    constructor(executable: string, cwd: string, scope: vscode.WorkspaceFolder | vscode.TaskScope) {
        this.server = net.createServer((socket) => this.attach(socket));
        this.server.on("error", (error) => this.fail(`cannot listen for the debug adapter: ${error.message}`));
        this.server.listen(0, "127.0.0.1", () => void this.launch(executable, cwd, scope));
    }

    handleMessage(message: vscode.DebugProtocolMessage): void {
        const body = JSON.stringify(message);
        const framed = `Content-Length: ${Buffer.byteLength(body)}${HEADER_END}${body}`;
        if (this.socket) this.socket.write(framed);
        else this.queued.push(framed);
    }

    dispose(): void {
        this.server.close();
        this.socket?.destroy();
        const execution = this.execution;
        if (execution && !this.exited) {
            setTimeout(() => {
                if (!this.exited) execution.terminate();
            }, EXIT_GRACE_MS);
        }
        setTimeout(() => this.disposables.forEach((disposable) => disposable.dispose()), EXIT_GRACE_MS);
    }

    private async launch(
        executable: string,
        cwd: string,
        scope: vscode.WorkspaceFolder | vscode.TaskScope,
    ): Promise<void> {
        const { port } = this.server.address() as net.AddressInfo;
        const task = new vscode.Task(
            { type: "vn", task: "debug", port },
            scope,
            "Debug",
            "Varn",
            new vscode.ProcessExecution(executable, CLI.debugAdapter(`127.0.0.1:${port}`), { cwd }),
            [],
        );
        task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, focus: true, clear: true };
        this.disposables.push(
            vscode.tasks.onDidEndTaskProcess((event) => {
                if (event.execution.task.definition.port !== port) return;
                this.exited = true;
                if (!this.socket) this.fail(`vn dap exited with code ${event.exitCode} before connecting`);
            }),
        );
        try {
            this.execution = await vscode.tasks.executeTask(task);
        } catch (error) {
            this.fail(`cannot start the debug terminal: ${String(error)}`);
        }
    }

    private attach(socket: net.Socket): void {
        this.server.close();
        this.socket = socket;
        socket.on("data", (chunk) => this.receive(chunk));
        socket.on("error", (error) => log().warn(`debug adapter socket: ${error.message}`));
        for (const framed of this.queued.splice(0)) socket.write(framed);
    }

    private receive(chunk: Buffer): void {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        for (;;) {
            const split = this.buffer.indexOf(HEADER_END);
            if (split < 0) return;
            const length = /Content-Length: (\d+)/.exec(this.buffer.subarray(0, split).toString());
            if (!length) {
                this.fail("the debug adapter sent a message without Content-Length");
                return;
            }
            const start = split + HEADER_END.length;
            const end = start + Number(length[1]);
            if (this.buffer.length < end) return;
            const body = this.buffer.subarray(start, end).toString();
            this.buffer = this.buffer.subarray(end);
            this.messages.fire(JSON.parse(body) as vscode.DebugProtocolMessage);
        }
    }

    private fail(message: string): void {
        log().warn(message);
        void vscode.window.showErrorMessage(`Varn debug: ${message}`);
        void vscode.debug.stopDebugging();
    }
}
