import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

interface WebviewMessage {
  type: string;
}

class GeminiCatWebviewBridge implements vscode.WebviewViewProvider {
  private sidebarView?: vscode.WebviewView;
  private floatingPanel?: vscode.WebviewPanel;

  constructor(private readonly extensionUri: vscode.Uri) {}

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
    });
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
    });
  }

  public broadcast(payload: unknown): void {
    this.sidebarView?.webview.postMessage(payload);
    this.floatingPanel?.webview.postMessage(payload);
  }

  private wireWebview(webview: vscode.Webview): void {
    webview.onDidReceiveMessage((msg: WebviewMessage) => {
      if (msg.type === 'ready') {
        webview.postMessage({ type: 'init' });
      }
    });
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
    const assetUri = (fileName: string) =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'assets', fileName)).toString();

    return rawHtml
      .replace('<!-- CSP_META -->', `<meta http-equiv="Content-Security-Policy" content="${csp}">`)
      .replace('<!-- SIDECAR_BOOT -->', '')
      .replace('./logo.svg', assetUri('logo.svg'))
      .replace('./gemini-cat-avatar.png', mediaUri('gemini-cat-avatar.png'))
      .replace(/<script\s+/g, `<script nonce="${nonce}" `);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const bridge = new GeminiCatWebviewBridge(context.extensionUri);

  context.subscriptions.push(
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
