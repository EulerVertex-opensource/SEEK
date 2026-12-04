# SEEK-MATH for the Antigravity App

Mathematical research with AI agents, run as an engineering project: claims, proofs, and reviews
as versioned files in Git. This plugin brings the SEEK-MATH dashboard, the same one as in the VS
Code extension, into the Antigravity App's side pane.

## Use

1. Open your project folder in a conversation.
2. Open **SEEK-MATH** from the side pane's **+** menu (turn the plugin's sidecar on in
   Customizations if the App asks).
3. A folder that is not set up yet shows **Initialize**; a set-up project shows its dashboard.
4. Start the research loop from the dashboard, then send `/research-loop` in the chat (the
   dashboard offers to send it for you).

Settings, approvals, the research loop, the library, and the manuscript (built with the project's
LaTeX command, previewed in the dashboard) work as in VS Code. What VS Code shows around the
dashboard (popups, input boxes, the status bar, its command palette) appears at the bottom of the
pane; **Commands** lists the commands of VS Code's palette.

Requires Node.js on the PATH, and a LaTeX distribution (`latexmk`) to build the manuscript.
