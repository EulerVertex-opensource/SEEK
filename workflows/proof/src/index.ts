import type { ObjectSearch } from './objectSearch';
import type { Verification } from './verification';
import type { RouteWork } from './routeWork';
import type { Repair } from './repair';
import type { Intake } from './intake';
import type { ConjectureWork } from './conjectureWork';
import type { Planning } from './planning';
import './state';

/**
 * The proof workflow: the evidence modality that proves results. Its sections are the searcher
 * (object search), the verifier (independent checks and their verdicts), parallel routes, and the
 * intake and repair of the researcher's own proofs; its stages search, plan, execute, check, and
 * reduce. The domain binds its results, conjectures, and counterexamples to it by the name
 * `proof`; the kernel's loop reaches it only through what `proofWorkflow` gives (workflow.ts).
 */
export { proofWorkflow } from './workflow';

declare module '@seek/kernel/controller/Controller' {
  /** The proof workflow's sections, installed on the Controller when a profile assembles it. */
  interface Controller extends ObjectSearch, Verification, RouteWork, Repair, Intake, ConjectureWork, Planning {}
}
