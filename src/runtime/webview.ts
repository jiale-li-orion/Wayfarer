import * as vscode from "vscode";
import { randomUUID } from "node:crypto";

/**
 * The canvas document, shared by both activation paths.
 *
 * The trial path must render exactly the same bundle as the window path, so the
 * document is built in one place; only what backs its messages differs.
 */
export function renderMapWebview(webview: vscode.Webview, extensionUri: vscode.Uri) {
  const nonce = randomUUID().replaceAll("-", "");
  const asset = (file: string) =>
    webview
      .asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", file))
      .toString();
  webview.html =
    '<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src ' +
    webview.cspSource +
    " data:; style-src " +
    webview.cspSource +
    " 'unsafe-inline'; font-src " +
    webview.cspSource +
    "; script-src 'nonce-" +
    nonce +
    "'; connect-src " +
    webview.cspSource +
    '; worker-src blob:;"><link rel="stylesheet" href="' +
    asset("ui.css") +
    '"></head><body><div id="root"></div><script nonce="' +
    nonce +
    '">window.layoutUri=' +
    JSON.stringify(asset("layout.js")) +
    ';</script><script nonce="' +
    nonce +
    '" src="' +
    asset("ui.js") +
    '"></script></body></html>';
}
