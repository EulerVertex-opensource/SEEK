import { THEME_CSS } from './themeCss';

/** Where the host serves the dashboard's files from, and what the page needs to load them. */
export interface DashboardPage {
  /** The built page script (`out/webview/main.js`) and stylesheet (`main.css`), as the page reaches them. */
  scriptUri: string;
  cssUri: string;
  /** PDF.js's worker (`out/webview/pdf.worker.min.mjs`), for the manuscript preview. */
  pdfWorkerUri: string;
  /** The origin the page's files come from, for the Content-Security-Policy. */
  cspSource: string;
  /** A fresh random value per page: only scripts carrying it run. */
  nonce: string;
  title: string;
}

/**
 * The dashboard's HTML: the page every host (the VS Code webview, the Antigravity App's side pane)
 * shows. The host gives the addresses of the built files; the page is the same everywhere.
 */
export function dashboardHtml(page: DashboardPage): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
             script-src 'nonce-${page.nonce}';
             worker-src ${page.cspSource} blob:;
             connect-src ${page.cspSource};
             style-src ${page.cspSource} 'unsafe-inline';
             font-src ${page.cspSource};" />
  <link rel="stylesheet" href="${page.cssUri}" />
  <title>${page.title}</title>
  <style>
    ${THEME_CSS}
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html, body, #root { height: 100%; width: 100%; overflow: hidden; }
    body {
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-font-family);
      font-size: 14px;
    }

    /* Markdown prose styles for .md-preview */
    .md-preview { font-size: 14px; line-height: 1.8; }
    .md-preview h1 { font-size: 1.6em; font-weight: 700; margin: 0.8em 0 0.4em; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 0.2em; }
    .md-preview h2 { font-size: 1.3em; font-weight: 600; margin: 0.8em 0 0.4em; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 0.2em; }
    .md-preview h3 { font-size: 1.1em; font-weight: 600; margin: 0.7em 0 0.3em; }
    .md-preview h4, .md-preview h5, .md-preview h6 { font-size: 1em; font-weight: 600; margin: 0.6em 0 0.3em; }
    .md-preview p { margin: 0.5em 0; }
    .compact-md .md-preview > :first-child { margin-top: 0; }
    .compact-md .md-preview > :last-child { margin-bottom: 0; }
    .md-preview.md-inline { display: inline; font-size: inherit; line-height: 1.5; }
    .md-preview.md-inline p { display: inline; margin: 0; }
    .md-preview ul, .md-preview ol { padding-left: 1.6em; margin: 0.4em 0; }
    .md-preview li { margin: 0.15em 0; }
    .md-preview li input[type="checkbox"] { margin-right: 0.4em; }
    .md-preview blockquote { border-left: 3px solid var(--vscode-panel-border); margin: 0.5em 0; padding: 0.2em 0.8em; opacity: 0.8; }
    .md-preview code { font-family: var(--vscode-editor-font-family, monospace); font-size: 0.9em; background: var(--vscode-textCodeBlock-background); padding: 0.1em 0.35em; border-radius: 3px; }
    .md-preview pre { background: var(--vscode-textCodeBlock-background); border-radius: 4px; padding: 0.8em 1em; margin: 0.6em 0; overflow-x: auto; }
    .md-preview pre code { background: none; padding: 0; font-size: 0.88em; }
    .md-preview table { border-collapse: collapse; margin: 0.6em 0; width: 100%; }
    .md-preview th, .md-preview td { border: 1px solid var(--vscode-panel-border); padding: 0.35em 0.7em; text-align: left; }
    .md-preview th { background: var(--vscode-list-hoverBackground); font-weight: 600; }
    .md-preview a { color: var(--vscode-textLink-foreground); text-decoration: underline; cursor: pointer; }
    .md-preview hr { border: none; border-top: 1px solid var(--vscode-panel-border); margin: 1em 0; }
    .md-preview .katex-display { overflow-x: auto; }
  </style>
</head>
<body>
  <div id="root"></div>
  <script nonce="${page.nonce}">window.__RESEARCH_ASSISTANT_PDF_WORKER__ = ${JSON.stringify(page.pdfWorkerUri)};</script>
  <script nonce="${page.nonce}" src="${page.scriptUri}"></script>
</body>
</html>`;
}
