import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

interface WebviewMessage {
  type: string;
}

class GeminiCatWebviewBridge implements vscode.WebviewViewProvider, vscode.Disposable {
  private sidebarView?: vscode.WebviewView;
  private floatingPanel?: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly extensionUri: vscode.Uri) {}

  public dispose(): void {
    const panel = this.floatingPanel;
    this.floatingPanel = undefined;
    panel?.dispose();
    this.sidebarView = undefined;
    while (this.disposables.length > 0) {
      this.disposables.pop()?.dispose();
    }
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.sidebarView = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'media'),
        vscode.Uri.joinPath(this.extensionUri, 'assets'),
      ],
    };
    webviewView.webview.html = this.buildHtml(webviewView.webview);
    this.wireWebview(webviewView.webview);

    webviewView.onDidDispose(() => {
      if (this.sidebarView === webviewView) {
        this.sidebarView = undefined;
      }
    }, null, this.disposables);
  }

  public openDashboardPanel(): void {
    if (this.floatingPanel) {
      this.floatingPanel.reveal(vscode.ViewColumn.Beside);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'geminiCat.dashboard',
      'Gemini Cat Companion',
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, 'media'),
          vscode.Uri.joinPath(this.extensionUri, 'assets'),
        ],
      },
    );

    this.floatingPanel = panel;
    panel.webview.html = this.buildHtml(panel.webview);
    this.wireWebview(panel.webview);

    panel.onDidDispose(() => {
      if (this.floatingPanel === panel) {
        this.floatingPanel = undefined;
      }
    }, null, this.disposables);
  }

  public broadcast(payload: unknown): void {
    this.sidebarView?.webview.postMessage(payload);
    this.floatingPanel?.webview.postMessage(payload);
  }

  private wireWebview(webview: vscode.Webview): void {
    webview.onDidReceiveMessage((msg: WebviewMessage) => {
      if (msg.type === 'ready') {
        webview.postMessage({ type: 'init', version: 1 });
      }
    }, null, this.disposables);
  }

  private buildHtml(webview: vscode.Webview): string {
    const htmlPath = path.join(this.extensionUri.fsPath, 'media', 'panel.html');
    const rawHtml = fs.readFileSync(htmlPath, 'utf8');
    const nonce = crypto.randomBytes(16).toString('hex');
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      'connect-src http://127.0.0.1:*',
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    const mediaUri = (fileName: string) =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', fileName)).toString();

    return rawHtml
      .replace('<!-- CSP_META -->', `<meta http-equiv="Content-Security-Policy" content="${csp}">`)
      .replace('<!-- SIDECAR_BOOT -->', '')
      .replace('./gemini-cat-avatar.png', mediaUri('gemini-cat-avatar.png'))
      .replace(/<script\s+/g, `<script nonce="${nonce}" `);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const bridge = new GeminiCatWebviewBridge(context.extensionUri);

  let prevErrorCount = 0;
  let diagTimer: ReturnType<typeof setTimeout> | undefined;
  let lastDiagEmitMs = 0;
  const countWorkspaceErrors = (): number => {
    let total = 0;
    for (const [, diags] of vscode.languages.getDiagnostics()) {
      for (const d of diags) {
        if (d.severity === vscode.DiagnosticSeverity.Error) total += 1;
      }
    }
    return total;
  };
  prevErrorCount = countWorkspaceErrors();

  const diagDisp = vscode.languages.onDidChangeDiagnostics(() => {
    if (diagTimer) clearTimeout(diagTimer);
    diagTimer = setTimeout(() => {
      diagTimer = undefined;
      const nowMs = Date.now();
      const nextCount = countWorkspaceErrors();
      const delta = nextCount - prevErrorCount;
      const hadErrors = prevErrorCount > 0;
      prevErrorCount = nextCount;
      if (hadErrors && nextCount === 0) {
        lastDiagEmitMs = nowMs;
        bridge.broadcast({ type: 'ide-event', kind: 'error_cleared', errorCount: 0, delta });
      } else if (delta >= 3 && nowMs - lastDiagEmitMs >= 5000) {
        lastDiagEmitMs = nowMs;
        bridge.broadcast({ type: 'ide-event', kind: 'error_surge', errorCount: nextCount, delta });
      }
    }, 600);
  });

  const extraDisposables: vscode.Disposable[] = [
    diagDisp,
    {
      dispose: () => {
        if (diagTimer) {
          clearTimeout(diagTimer);
          diagTimer = undefined;
        }
      },
    },
  ];

  // Optional terminal shell-execution exit hook (guarded for VS Code API >= 1.93 compatibility).
  const winAny = vscode.window as unknown as {
    onDidEndTerminalShellExecution?: (
      listener: (e: { exitCode?: number; execution?: { commandLine?: { value?: string } } }) => void,
    ) => vscode.Disposable;
  };
  if (typeof winAny.onDidEndTerminalShellExecution === 'function') {
    extraDisposables.push(
      winAny.onDidEndTerminalShellExecution((e) => {
        if (typeof e?.exitCode === 'number') {
          bridge.broadcast({
            type: 'ide-event',
            kind: 'terminal_exit',
            exitCode: e.exitCode,
          });
        }
      }),
    );
  }

  // Optional git commit watcher (zero extra deps; fires when COMMIT_EDITMSG updates).
  const gitWatcher = vscode.workspace.createFileSystemWatcher('**/.git/COMMIT_EDITMSG');
  let lastCommitEmitMs = 0;
  const emitGitCommit = () => {
    const nowMs = Date.now();
    if (nowMs - lastCommitEmitMs < 3000) return;
    lastCommitEmitMs = nowMs;
    bridge.broadcast({ type: 'ide-event', kind: 'git_commit', ts: nowMs });
  };
  gitWatcher.onDidChange(emitGitCommit, null, extraDisposables);
  gitWatcher.onDidCreate(emitGitCommit, null, extraDisposables);
  extraDisposables.push(gitWatcher);

  context.subscriptions.push(
    bridge,
    ...extraDisposables,
    vscode.window.registerWebviewViewProvider('geminiCat.panelView', bridge, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('geminiCat.openPanel', () => bridge.openDashboardPanel()),
    vscode.workspace.onDidChangeTextDocument((event) => {
      const scheme = event.document.uri.scheme;
      if (scheme !== 'file' && scheme !== 'untitled') {
        return;
      }
      if (event.reason !== undefined) {
        return;
      }
      if (
        event.contentChanges.length === 0 ||
        event.contentChanges.length > 2 ||
        event.contentChanges.some((change) => change.text.length > 4)
      ) {
        return;
      }
      const chars = event.contentChanges.reduce(
        (sum, change) => sum + change.text.length,
        0,
      );
      if (chars > 0) {
        bridge.broadcast({ type: 'editor-keystroke', chars });
      }
    }),
  );
}

export function deactivate(): void {}
