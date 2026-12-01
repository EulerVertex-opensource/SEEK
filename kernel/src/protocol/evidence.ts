import { WORDS } from './vocabulary';
import { workflowOfType, type WorkflowChoice } from './families';
import { evidenceHeadings, protocols, type EvidenceForm } from './workflows';
import { hasSection, sectionContent } from './sections';
import type { EvidenceWords } from './domain';

/**
 * A result's evidence (paper: an Asset is a statement and its evidence). The kernel owns the
 * shape; each workflow gives its form (WorkflowProtocol.evidence): the heading its evidence sits
 * under and the words it goes by. A file is read on its own, so the evidence section is found by
 * its heading, whichever workflow wrote it; text about one result takes the words of the workflow
 * the result goes through. Pure, like the rest of protocol/.
 */

export { evidenceHeadings };

/** The heading of the evidence section a body has, e.g. `Proof`; undefined when it has none. */
export function evidenceHeading(body: string): string | undefined {
  return protocols().map((protocol) => protocol.evidence?.headings[0]).find((heading): heading is string => Boolean(heading) && hasSection(body, heading!));
}

/** A result's evidence as written; '' when it has none. */
export function evidenceText(body: string): string {
  const heading = evidenceHeading(body);
  return heading ? sectionContent(body, heading) : '';
}

/** The evidence form of the workflow an Asset type goes through (the project's choice or the domain's default); undefined for a type with none. */
export function evidenceForm(type: unknown, choice?: WorkflowChoice): EvidenceForm | undefined {
  const name = workflowOfType(type, choice);
  return name ? protocols().find((protocol) => protocol.name === name)?.evidence : undefined;
}

/** What a result's evidence is called: its workflow's words, else the domain's general ones. */
export function evidenceWords(type: unknown, choice?: WorkflowChoice): EvidenceWords {
  return evidenceForm(type, choice)?.words ?? WORDS;
}

/**
 * How one result's evidence is written: the heading it has, else its workflow's (else the first any
 * workflow gives), and the words it goes by.
 */
export function evidenceOf(body: string, type: unknown, choice?: WorkflowChoice): { heading: string; words: EvidenceWords } {
  return { heading: evidenceHeading(body) ?? evidenceForm(type, choice)?.headings[0] ?? evidenceHeadings()[0] ?? 'Evidence', words: evidenceWords(type, choice) };
}

/** A word with its first letter capitalized, to start a sentence or a heading. */
export const capitalized = (word: string) => (word ? word[0].toUpperCase() + word.slice(1) : word);
