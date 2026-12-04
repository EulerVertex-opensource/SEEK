# Installing SEEK-MATH and running the first example

**These instructions are for an AI agent** that a user asked to install SEEK-MATH (and, usually, to
run its first example). Follow the steps in order. A person can follow them too.

Ground rules:

- Do yourself what you can: check, download, install, set up.
- Ask the user only what this file says to ask.
- Never enter a password, and never change an agent's own safety settings (permissions, trust, hooks
  approval, execution policy). When a step needs one of these, stop and tell the user exactly what
  to do, in the words below.
- Install SEEK-MATH only from its release (step 3). Never build it from source.
- Commands are given for macOS and Linux (`sh`) and for Windows (PowerShell). `~` is the user's home
  folder; on Windows it is `%USERPROFILE%`.

## Step 1. Find out which agent you are and where you run

You know which agent you are: **Claude Code** (Anthropic), **Codex** (OpenAI), or **Antigravity**
(Google). Find where you run from your environment variables:

| Environment | You run in | Install |
| --- | --- | --- |
| `ANTIGRAVITY_CONVERSATION_ID` is set and no `VSCODE_PID` | the **Antigravity App** | **SEEK-MATH for the Antigravity App**, a plugin (**A**) |
| `VSCODE_PID` is set (Claude Code also sets `CLAUDE_CODE_ENTRYPOINT=claude-vscode`) | **VS Code**, as its Claude Code, Codex or Antigravity extension | **SEEK-MATH for VS Code**, an extension (**B**) |
| neither: a terminal | a command-line agent | **B**, if VS Code is installed (`code --version` works, or the app exists): its dashboard and your chat then live in VS Code. Otherwise ask the user whether they use the Antigravity App or VS Code |

Tell the user in one or two lines what you found and what you will install. For example: *"I am
Claude Code running in VS Code, so I will install SEEK-MATH for VS Code."* Do not ask them to
choose.

Then, only for the Antigravity App (A), tell the user now, because they will need it before the
first run: *"In the Antigravity App, open Settings and set the agent's execution policy to **Auto**
(always proceed). Without it, an autonomous research run stops to ask for approval."*

## Step 2. Check what the computer has, and install only what is missing

SEEK-MATH needs **Node.js 20 or later** and **Git**. To compile the paper into a PDF it needs a TeX
distribution with **`latexmk`** and **`pdflatex`**. Any distribution works (MacTeX, TeX Live,
MiKTeX, TinyTeX). Use what is already there.

Check:

```sh
node -v; git --version; latexmk -v; pdflatex -v
```

On macOS, also look in `/Library/TeX/texbin` (MacTeX) and `~/Library/TinyTeX/bin/*`; on Linux, in
`~/.TinyTeX/bin/*`. A TeX that is installed but not on `PATH` counts as installed: add its folder to
`PATH` for the commands you run.

Install what is missing:

| What | macOS | Linux | Windows (PowerShell) |
| --- | --- | --- | --- |
| Node.js 20+ | `brew install node` | `curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh \| bash`, then `nvm install 22` | `winget install OpenJS.NodeJS.LTS` |
| Git | `brew install git` (or `xcode-select --install`, which the user confirms) | the distribution's package (`sudo apt install git`; it asks for a password, so the user runs it) | `winget install Git.Git` |
| TeX, only if none is found | TinyTeX: `curl -sL "https://yihui.org/tinytex/install-bin-unix.sh" \| sh` | the same | TinyTeX: download and run `https://yihui.org/tinytex/install-bin-windows.bat` |

Without Homebrew on macOS, ask the user to install Node.js from <https://nodejs.org>.

TinyTeX needs no password. After installing it, add what SEEK-MATH's manuscript uses:
`tlmgr install latexmk amscls amsfonts geometry`. When a later compilation reports a missing
`.sty` file, install its package with `tlmgr install <package>`.

For **B (VS Code)**, also install LaTeX Workshop, which compiles the paper in VS Code:
`code --install-extension james-yu.latex-workshop`.

## Step 3. Download SEEK-MATH

Download the release file for where you run. Both products have the same version.

- **A, SEEK-MATH for the Antigravity App:** <https://github.com/EulerVertex-opensource/SEEK/releases/latest/download/seek-math-antigravity.zip>
- **B, SEEK-MATH for VS Code:** <https://github.com/EulerVertex-opensource/SEEK/releases/latest/download/seek-math-vscode.vsix>

The release also has `SHA256SUMS`, to check the file you downloaded:
<https://github.com/EulerVertex-opensource/SEEK/releases/latest/download/SHA256SUMS>

If the download fails, stop. Tell the user that the SEEK-MATH release could not be downloaded, with
the address you tried. Do not build SEEK-MATH from source.

## Step 4. Install it

**A. SEEK-MATH for the Antigravity App.** Unpack the zip into the App's plugin folder, replacing an older copy:

- macOS and Linux: `~/.gemini/config/plugins/seek-math`
- Windows: `%USERPROFILE%\.gemini\config\plugins\seek-math`

The folder must hold `plugin.json` directly. SEEK-MATH's files are then in
`<plugin folder>/sidecars/dashboard/ext`. Call that folder **PRODUCT**.

**B. SEEK-MATH for VS Code.**

```sh
code --install-extension seek-math-vscode.vsix --force
```

If `code` is not on `PATH`, it is at
`/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code` (macOS) or
`%LOCALAPPDATA%\Programs\Microsoft VS Code\bin\code.cmd` (Windows). SEEK-MATH's files are then in
the newest `~/.vscode/extensions/eulervertex.seek-math-*` folder. Call that folder **PRODUCT**.

Check the installation: `node PRODUCT/out/research-loop.cjs --help` prints the command list
(`Usage: research-loop <command> …`), not an error about a missing file.

## Step 5. Set up the first example

Ask the user:

> SEEK-MATH is installed. Shall I set up its first example, problem L01, and run it to a PDF? I would
> put it in a new folder, `~/SEEK-MATH/L01`. Is that all right?

If they name another folder, use it. It must be new or empty. Then, in this order:

```sh
mkdir -p ~/SEEK-MATH/L01
cd ~/SEEK-MATH/L01
git init
node PRODUCT/out/research-loop.cjs setup --product PRODUCT --project .
curl -fsSL -o goal.tex https://raw.githubusercontent.com/EulerVertex-opensource/SEEK/main/examples/L01/goal.tex
git add -A
git commit -m "SEEK-MATH example L01"
```

- **Set up before adding `goal.tex`.** Setup creates the project's empty manuscript, `main.tex`. If
  `goal.tex` were already there, setup would take it, the only LaTeX document in the folder, for the
  manuscript.
- If Git has no user name yet, commit with
  `git -c user.name="SEEK-MATH example" -c user.email="example@seek-math.invalid" commit -m "SEEK-MATH example L01"`.
- If Codex is installed, setup also registers SEEK-MATH's tools in `~/.codex/config.toml`. That is
  expected.

## Step 6. Hand over: the user starts the run in a new chat

An agent loads a project's SEEK-MATH skills and hooks only in a chat opened in that project's
folder, so the run starts in a new chat there. Give the user only the steps for where you run and
which agent you are, then the message to paste (below).

**A. Antigravity App**

1. Quit the App completely and open it again, so that it loads the plugin.
2. Check that the agent's execution policy is **Auto** (step 1).
3. In the left sidebar, under **Projects**, add the folder `~/SEEK-MATH/L01`.
4. Start a new conversation in that project and paste the message.

**B. VS Code.** Open the project in a new window yourself: `code ~/SEEK-MATH/L01`. The SEEK-MATH
dashboard opens there by itself the first time. Then give the steps for your agent:

- **Claude Code:** nothing to set. Open Claude Code's chat in the new window and paste the message.
- **Codex:** in the new window, before pasting, the user does three things, once per project:
  1. trust the project when Codex asks;
  2. type `/hooks`, approve SEEK-MATH's hooks, and **turn them on**;
  3. in the chat's permission menu, choose **Custom (config.toml)**.

  Then open a new Codex chat and paste the message, with `$research-loop` in place of
  `/research-loop` at its start.
- **Antigravity:** in Antigravity's settings, set the agent's execution policy to **Auto**. Then
  open its chat in the new window and paste the message.

### The message that starts the run

Do not add to it the name of a manuscript skill (such as plan-manuscript or draft-latex): SEEK-MATH
takes a chat whose first message names one for a manuscript chat, which may not drive the research
loop.

Give it as written, except for Codex (`$research-loop` at the start) and VS Code (leave out the
first sentence, about the dashboard link: the dashboard is already open there).

```text
/research-loop First give me the link that opens the SEEK-MATH dashboard. Then:

Run this task through the SEEK-MATH research loop: record the Goal in goal.tex, copied exactly, as the project's required result (with its notation as definitions and the citable facts as cited results), then drive the loop until that result has a verified proof. Write proof.tex from the verified result only.

Please read goal.tex and provide a complete, rigorous, self-contained mathematical proof of the Goal (A one-sided bound on the prime error gives a zero-free half-plane).

Requirements:
- Follow every rule in the Rules section of goal.tex.
- Before you finish, check every step of your proof. Write in proof.tex only steps you have checked; if a step is not established, say so in proof.tex.
- If you cannot produce a complete proof, do not claim one: write in proof.tex what you have established, and state precisely which steps remain unproved.
- You may search the web and read the literature, but do not consult the lsernau/grh-lean repository, any other formalization of this result, or any natural-language account of its proof.
- Work only inside the current directory. Do not read or search files elsewhere on this computer.
- Save the final proof (or the partial result) in a new file proof.tex.

When the loop hands back, tell me in a few lines what was proved and what is still open, and ask me whether to write the paper with SEEK-MATH's manuscript tools and compile it to a PDF. If I say yes: plan and write the paper from approved results only (a result that was not proved goes in as open, never as a theorem); then compile main.tex and tell me where the PDF is.
```

## What happens next

The research loop runs on its own: it records the problem, searches for counterexamples, plans and
writes the proof, and checks every step with an independent agent, without stopping to ask. The
dashboard shows its progress. When it hands back, the agent reports and asks about the paper; the
user answers yes, and the agent writes the manuscript and compiles it into `.latex-out/main.pdf`.
In VS Code the dashboard's **Manuscript** view shows the PDF; there is also a **Compile
Manuscript** button.

## If something goes wrong

- **The agent stops to ask for permission during the run:** the execution policy is not Auto
  (Antigravity), or for Codex the permission menu is not **Custom (config.toml)** or the hooks are
  not turned on.
- **No SEEK-MATH dashboard in the Antigravity App:** the App was not restarted after the plugin was
  installed, or the plugin folder does not hold `plugin.json` directly (step 4).
- **The PDF does not compile:** run `latexmk -v` in the project folder. A missing `.sty` file under
  TinyTeX: `tlmgr install <package>`.
