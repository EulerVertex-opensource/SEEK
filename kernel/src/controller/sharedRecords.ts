import * as path from 'path';
import { DecisionExtra, DecisionInfo, DecisionKind, decisionId, decisionMarkdown, parseDecision } from '../store/ResearchRecords';
import type { Controller } from './Controller';
import { workflows } from './workflows';

/**
 * Decisions recorded in the shared research folders.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class SharedRecords {

  // ---------- shared records ----------

  async writeDecision(this: Controller, kind: DecisionKind, target: string, text: string, extra: DecisionExtra = {}): Promise<string> {
    // A direction restarts the counts a workflow keeps for its target, as it does for failed plans (Workflow.direction).
    if (kind === 'direction') for (const workflow of workflows()) if (workflow.direction) extra = await workflow.direction.call(this, target, extra);
    const provenance = await this.provenance();
    const id = decisionId(kind, target, provenance, this.shortId());
    await this.writeOwned(`${this.shared.decisions}/${id}.md`, decisionMarkdown(kind, target, text, provenance, extra));
    return id;
  }

  async decisions(this: Controller): Promise<DecisionInfo[]> {
    const result: DecisionInfo[] = [];
    for (const file of await this.files.listFiles(this.shared.decisions)) {
      const info = parseDecision(path.posix.basename(file, '.md'), await this.files.readFile(file).catch(() => ''));
      if (info) result.push(info);
    }
    return result;
  }
}
