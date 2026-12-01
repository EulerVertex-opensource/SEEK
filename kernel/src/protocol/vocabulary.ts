import { PRODUCT_NAME, WORDS } from '@seek/domain';

/**
 * The domain's words the loop's messages use (protocol/domain.ts): the product's name and the
 * domain's names for its researcher, its subject, and its extraction skills. Pure, like families.ts.
 */
export { PRODUCT_NAME, WORDS };

/** Items as prose: `a`, `a or b`, `a, b, or c`. */
export function orList(items: readonly string[]): string {
  if (items.length <= 2) return items.join(' or ');
  return `${items.slice(0, -1).join(', ')}, or ${items[items.length - 1]}`;
}

/** A noun phrase with its indefinite article: `an observation`, `a test case`. */
export function withArticle(phrase: string): string {
  return `${/^[aeiou]/i.test(phrase) ? 'an' : 'a'} ${phrase}`;
}

/** The text with its first letter capitalized, to start a sentence or a heading. */
export function capitalized(text: string): string { return text ? text[0].toUpperCase() + text.slice(1) : text; }
const capital = capitalized;
/** The domain's words capitalized, to start a sentence or a heading: `Proof`, `Proved`. */
export const CAPITAL: { readonly [K in keyof typeof WORDS]: string } = Object.fromEntries(Object.entries(WORDS).map(([key, value]) => [key, capital(String(value))])) as { [K in keyof typeof WORDS]: string };
