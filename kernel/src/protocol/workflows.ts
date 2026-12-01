import { PROTOCOLS } from '@seek/protocols';
import type { SettingsContribution } from './kernelSettings';
import type { EvidenceWords } from './domain';

/**
 * What a workflow adds to the kernel's protocol: the formats of the files it writes, the settings
 * it reads, and the words the researcher sees for its stages and requests. Pure data and
 * functions, so the webview reads them as the controller does. The profile fills the
 * `@seek/protocols` slot with the workflows that declare a protocol module (`seek.protocol`).
 *
 * The kernel reads the protocols only inside functions, never while its modules load: a
 * workflow's protocol module imports kernel protocol modules, which import this one.
 */
export interface WorkflowProtocol {
  /** The workflow's name, e.g. `proof`. */
  readonly name: string;
  /** Relation fields a plan of this workflow may carry beside the kernel's (`route_lemmas`, say). */
  readonly planRelations?: readonly string[];
  /** Relations among them that hold one node ID rather than a list. */
  readonly singleRelations?: readonly string[];
  /** Problems with a plan beyond the kernel's rules, for a plan of a known status. */
  planProblems?(id: string, data: Record<string, any>, content: string): string[];
  /** Problems with an Asset of a type this workflow gives a format (a counterexample, a tentative claim). */
  assetProblems?(id: string, data: Record<string, any>, content: string): string[];
  /** Problems with a file in a shared records folder; undefined when the record is not one of this workflow's. */
  recordProblems?(folder: 'checks' | 'candidates', id: string, data: Record<string, any>, content: string, options: { committed?: boolean }): string[] | undefined;
  /** How this workflow's evidence is written and named (protocol/evidence.ts). */
  readonly evidence?: EvidenceForm;
  /** What the researcher sees (protocol/copy.ts). */
  readonly copy?: WorkflowCopy;
  /** Shared decision kinds the workflow adds (their titles) and the fields they carry (store/ResearchRecords.ts). */
  readonly decisions?: { readonly titles?: Readonly<Record<string, string>>; readonly fields?: readonly DecisionField[] };
  /** Approval record kinds the workflow adds: their folder under the approvals folder, their place among the folders, and whether the digest covers the statement only. */
  readonly approvalRecords?: ReadonlyArray<{ kind: string; folder: string; order: number; digest?: 'statement' }>;
  /** The loop settings the workflow reads (protocol/settings.ts, protocol/loopSettings.ts). */
  readonly settings?: SettingsContribution;
}

/**
 * The form a workflow's evidence takes (paper: its evidence modality). A result's evidence is the
 * section under the first heading; a later heading is one the workflow writes in its place for
 * some results (a construction a search found, say). Every heading ends the statement.
 */
export interface EvidenceForm {
  /** E.g. `['Proof', 'Construction']`. */
  readonly headings: readonly string[];
  /** What the evidence is called in text about one of this workflow's results. */
  readonly words: EvidenceWords;
}

/** One field of a shared decision record: its name as read, as stored, its place in the file, and how its stored value is read. */
export interface DecisionField { field: string; stored: string; order: number; read(value: unknown): unknown }

/** The researcher-facing words a workflow adds (protocol/copy.ts). */
export interface WorkflowCopy {
  /** What the loop is doing at each of the workflow's stages, as a phrase after "The agent is …"; `{result}` is a node title. */
  readonly stages?: Readonly<Record<string, string>>;
  /** Why a result is set aside, for the park reasons the workflow uses: a short label and a clause. */
  readonly parkLabels?: Readonly<Record<string, string>>;
  readonly parkClauses?: Readonly<Record<string, string>>;
  /** The two ways on from a result set aside for one of the workflow's reasons: the researcher's own idea, or back to the agent. */
  readonly parkActions?: Readonly<Record<string, { newIdea: string; keepTrying: string }>>;
  /** For each approval kind the workflow adds: the card title, the accept button, and the short label. */
  readonly approvals?: Readonly<Record<string, { title(title: string): string; accept: string; label: string }>>;
}

/** Every heading a result's evidence may sit under (EvidenceForm.headings), each workflow's, in profile order: each ends the statement. */
export function evidenceHeadings(): readonly string[] {
  return [...new Set(PROTOCOLS.flatMap((protocol) => protocol.evidence?.headings ?? []))];
}

/** The protocols of the profile's workflows, in profile order. */
export function protocols(): readonly WorkflowProtocol[] {
  return PROTOCOLS;
}
