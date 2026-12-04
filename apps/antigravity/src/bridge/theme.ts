/**
 * The dashboard reads VS Code's theme variables (`--vscode-*`) and VS Code's body class for a dark
 * theme; the App gives its side pane its own design tokens (`--background`, `--foreground`, ...,
 * pushed by the sidecar SDK's page script). Each VS Code variable is defined from the App's tokens,
 * with fallbacks for a page opened outside the App.
 */
const mix = (color: string, base: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, ${base})`;
const bg = 'var(--background, #ffffff)';
const fg = 'var(--foreground, #1f1f1f)';
const border = 'var(--border, #d4d4d8)';
const primary = 'var(--primary, #1a73e8)';
const error = 'var(--error, #d93025)';
const warning = '#b7791f';

const VARIABLES: Record<string, string> = {
  'font-family': 'var(--font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)',
  'editor-font-family': 'var(--editor-font-family, ui-monospace, SFMono-Regular, Menlo, monospace)',
  'editor-background': bg,
  'editor-foreground': fg,
  'foreground': fg,
  'sideBar-background': `var(--card, ${bg})`,
  'editorWidget-background': `var(--card, ${bg})`,
  'panel-border': border,
  'input-border': border,
  'dropdown-border': border,
  'textBlockQuote-border': border,
  'input-background': `var(--card, ${bg})`,
  'input-foreground': fg,
  'dropdown-background': `var(--card, ${bg})`,
  'dropdown-foreground': fg,
  'focusBorder': `var(--ring, ${primary})`,
  'button-background': primary,
  'button-foreground': 'var(--primary-foreground, #ffffff)',
  'button-hoverBackground': mix(primary, fg, 85),
  'button-secondaryBackground': `var(--secondary, ${mix(fg, bg, 10)})`,
  'button-secondaryForeground': `var(--secondary-foreground, ${fg})`,
  'button-border': 'transparent',
  'descriptionForeground': `var(--muted-foreground, ${mix(fg, bg, 65)})`,
  'disabledForeground': `var(--placeholder, ${mix(fg, bg, 45)})`,
  'errorForeground': error,
  'inputValidation-errorForeground': error,
  'inputValidation-errorBorder': error,
  'inputValidation-errorBackground': mix(error, bg, 14),
  'inputValidation-warningBackground': mix(warning, bg, 14),
  'inputValidation-infoBackground': mix(primary, bg, 12),
  'editorWarning-foreground': warning,
  'notificationsWarningIcon-foreground': warning,
  'textLink-foreground': primary,
  'list-activeSelectionBackground': `var(--accent, ${mix(primary, bg, 18)})`,
  'list-activeSelectionForeground': `var(--accent-foreground, ${fg})`,
  'list-hoverBackground': `var(--muted, ${mix(fg, bg, 6)})`,
  'badge-background': `var(--secondary, ${mix(fg, bg, 12)})`,
  'badge-foreground': `var(--secondary-foreground, ${fg})`,
  'textCodeBlock-background': `var(--muted, ${mix(fg, bg, 6)})`,
  'testing-iconPassed': '#2e7d32',
  'terminal-ansiCyan': '#0e7c86',
  'charts-purple': '#8958a0',
  'charts-blue': '#2a78b5',
};

export const THEME_BRIDGE_CSS = `body {\n${Object.entries(VARIABLES).map(([name, value]) => `  --vscode-${name}: ${value};`).join('\n')}\n}`;

/** Whether the App's background is dark: VS Code's `vscode-dark` body class switches the dashboard's palette. */
export function applyThemeClass(): void {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
  // Outside the App there is no token, and the fallbacks above are a light palette.
  let dark = false;
  if (value) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    if (context) {
      context.fillStyle = '#808080';
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      dark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
    }
  }
  document.body?.classList.toggle('vscode-dark', dark);
  document.body?.classList.toggle('vscode-light', !dark);
}
