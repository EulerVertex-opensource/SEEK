import { MANUSCRIPT_CHAT_NOTE } from '@seek/kernel/roles/chatRoles';

/**
 * Whether the manuscript typesets nothing yet. A new project's main document is a skeleton with
 * no sections until the paper is planned and drafted; LaTeX then makes no PDF ("No pages of
 * output") and reports that as a failure, which reads like a broken build. The dashboard checks
 * first, and says what to do instead.
 */

/** What LaTeX's log says when the document had nothing to typeset. */
export const NO_PAGES_PATTERN = /No pages of output/;

/** The instruction that writes the paper, in a chat beside the loop's (it names manuscript skills). */
export const DRAFT_MANUSCRIPT_PROMPT = `Use the plan-manuscript skill to plan the paper from the approved results, then use the draft-latex skill to write its sections into the manuscript. ${MANUSCRIPT_CHAT_NOTE}`;

/** The text without comments (`%` to the end of a line, unless escaped). */
function withoutComments(text: string): string {
  return text.split('\n').map((line) => line.replace(/(^|[^\\])%.*$/, '$1')).join('\n');
}

const INPUT = /\\(?:input|include)\s*\{([^}]*)\}/g;

function blank(body: string, read: (name: string) => string | undefined, depth: number): boolean {
  if (depth > 8) return false;
  const rest = body.replace(INPUT, (match, name: string) => {
    const inner = read(name.trim());
    return inner !== undefined && blank(withoutComments(inner), read, depth + 1) ? '' : match;
  });
  return rest.trim() === '';
}

/**
 * Whether the main document's body (between `\begin{document}` and `\end{document}`), without
 * comments, is blank, or only inputs files that are blank themselves. `read` gives an input's text
 * by the name the document uses, undefined when it is missing (a missing input is LaTeX's to
 * report). A document without a body this can find is not called empty.
 */
export function manuscriptIsEmpty(mainText: string, read: (name: string) => string | undefined): boolean {
  const text = withoutComments(mainText);
  const begin = text.indexOf('\\begin{document}');
  const end = text.lastIndexOf('\\end{document}');
  if (begin < 0 || end < begin) return false;
  return blank(text.slice(begin + '\\begin{document}'.length, end), read, 0);
}
