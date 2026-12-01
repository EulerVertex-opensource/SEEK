# Library and research packages

Reusing finished work: exporting a project as a research package, importing packages as known results, and collections extracted from papers and notes.

## Research packages

A finished project can be reused by later ones, the way a library is imported in a programming language. Exporting packages the project's approved results; importing one copies them into another project's library, with the citations they need, as known results that are never re-proved there.

- **What goes in.** The results under `exports` (by default the `required_results` of `project.md`) and everything they depend on, through `depends_on` and `uses_definitions`, including library results. Every one must be approved, and none may be a conjecture: a result that rests on a conjecture is conditional and cannot be exported. Ideas, plans, checks, decisions, remarks, and all manuscript files stay behind. A result proved in the project is cited, in the importing project, as this work at the location given when exporting (for example *Theorem 1.2*); a cited result keeps its citation.
- **This work's citation.** How importers cite this project is its own BibTeX entry in `research/package/citation.bib`, kept apart from the manuscript's bibliography, since a paper does not cite itself. Edit it in **Settings → This project's citation**, in the Export dialog, or with `package citation --set FILE`. It is one entry whose key is lowercase snake_case (importers use it as a paper-index slug) and which has a title; give it a `url`, `doi`, or `eprint` so importers have a stable link. Update it as the paper moves from preprint to journal and export again: importers get it with their next update.
- **Versions.** A statement is a result's interface and its proof the implementation, so versions follow semver from the content: a changed statement or a removed result is a major change, an added result a minor one, a changed proof a patch. Each export proposes the version and records the release in `research/package/releases.json`; share that file like any research file.
- **Importing.** A package comes from an exported `.rpkg.json` file, from another project's folder, or from a git URL with an optional branch, tag, or commit (`https://github.com/alice/heat-kernel.git#research-v1.2.0`). Its files land in `research/library/<alias>/` with IDs `lib_<alias>_<id>`, and `package.lock.json` pins the version, the source, and every file's digest. The package's BibTeX entries are merged into the bibliography by the work they name: an entry already present (same DOI, arXiv ID, or title and year) is reused, a key taken by a different work is renamed `<key>_<alias>`, and the paper index gains an entry for each. An imported collection is read-only: validation reports any edited or added file, and the agent hook refuses edits. To change a result, `library promote` copies it into the project.
- **Accepting.** The researcher accepts a package once, from the Library, from *Needs you*, or with `package approve <alias> --interactive` in a terminal; its results then count as approved under one record in `research/approvals/packages/<alias>.json`. Agents cannot accept packages.
- **Updating.** An update shows what changed between the versions. Results that did not change stay accepted; changed ones wait for the package to be accepted again; and approved results of this project that rest on a changed statement are reverted or flagged for a re-check, following the setting *When something a result rests on changes*. An update that drops a result still in use is refused.
- **Removing.** Removal deletes the package, its approval record, and the BibTeX entries and paper-index sections only it used; entries cited elsewhere, by a node or in the TeX, stay. It is refused while results of this project still use the package.

In the dashboard, the Library lists its collections as folds, packages first. At its top, **Import a package…** (from a file, a project folder, or a git URL; it previews everything before writing) and **Export this project…** (name, this work's citation, results to export, locations, and the proposed version). Each imported package's fold shows its version, whether it is accepted, and **Accept**, **Update…**, and **Remove**. The same actions are commands: *Import Research Package…*, *Export This Project as a Research Package…*, *Update Imported Research Package…*, and *Accept Imported Research Package…*. Changing packages waits while a loop stage is in progress.

From a terminal, each command previews and writes only with `--apply`:

```bash
research-loop package citation [--set FILE]
research-loop package export [--name N] [--citation FILE] [--exports a,b] [--location id="Theorem 1.2"] [--version X.Y.Z] [--out FILE] [--apply]
research-loop package import <file.rpkg.json | project folder | git URL[#ref]> [--as alias] [--apply]
research-loop package update <alias> [<source>] [--ref REF] [--apply]
research-loop package remove <alias> [--force] [--apply]
research-loop package approve <alias> --interactive
research-loop package list | package verify
```

To publish a package through git, export (which records the release), share the project with **Sync**, and optionally tag that commit. A git import at that commit then gets the recorded version; a commit with unreleased changes builds as a prerelease such as `1.1.0-dev`. Git sources are fetched with your own git credentials into `research-local/package-cache/`; only the research files are read.

### Collections from papers and notes

Known results extracted from a paper, your notes, or a thesis live in their own collection, `research/library/<collection>/`, beside the packages. Nothing upstream vouches for them, so they are governed differently: each result is checked against its source one at a time, and the files stay editable (an edit sends a checked result back to unchecked). `collection.md` says where a collection comes from:

```markdown
---
title: Smith, Rigidity of collapsing manifolds
kind: paper          # paper | note | thesis | other
paper_id: smith2021  # for kind: paper, an ID from the paper index
---
The main theorem and the two lemmas used here.
```

A paper collection holds every result to its paper: each must cite `smith2021` with an exact location, and validation reports one that does not. Without a declared kind, a collection whose results all cite one paper is treated as that paper's. In the Library, each collection's fold shows its paper, how many results are checked, and **Check N results…**, which steps through the unchecked ones, each with its place in the source and **Open paper**; **Remove…** deletes the collection's results and their approval records (refused while a result here still uses one) and keeps the paper in Papers and the bibliography.
