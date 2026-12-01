/**
 * The domain slot. The four object families belong to the kernel; a domain plugin names the
 * object types within them (paper v11, §3.1), the workflow each type goes through, and the words
 * the loop uses for them. Kernel code imports the active domain as `@seek/domain`; the profile
 * decides which package fills it (tooling/build/build.cjs aliases it; tsconfig.json points it at
 * the default, SEEK-MATH). Everything here is data, so the webview reads it as the controller does.
 */
export interface DomainVocabulary {
  /** The domain's identifier, e.g. `math`. */
  readonly DOMAIN_ID: string;
  /** The product a researcher sees, e.g. `SEEK-MATH`, in messages and help text. */
  readonly PRODUCT_NAME: string;
  /** Every Asset type the domain defines. */
  readonly ASSET_TYPE_LIST: readonly string[];
  /** Asset types the loop works on as targets: it challenges them and establishes them through their workflow. */
  readonly TARGET_TYPE_LIST: readonly string[];
  /**
   * The binding table: the workflows, by name, each target type may go through, the default first,
   * and the tentative and refuting types too, whose handling the same workflow owns. A project may
   * choose another listed workflow per type (`workflows` in .research-assistant.json). The profile
   * must include each default; a workflow package provides it.
   */
  readonly WORKFLOWS_OF_TYPE: Readonly<Record<string, readonly string[]>>;
  /** What each workflow, by name, needs to know of the domain (the proof workflow: which type is a construction searched for by its specification). */
  readonly WORKFLOW_OPTIONS: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** The Asset type of a claim the project believes but has not committed to establish. */
  readonly TENTATIVE_TYPE: string;
  /** The types a tentative claim may be committed to when it becomes a goal. */
  readonly COMMITTED_TYPES: readonly string[];
  /** The Asset type that may refute another (`refutes`). */
  readonly REFUTING_TYPE: string;
  /** The types an idea may become as an intermediate result; the first is the default. */
  readonly AUXILIARY_TYPES: readonly string[];
  /**
   * What a Declaration may be (`definition_kind`): `definition`, the default, comes first. Each
   * kind is agreed on and never established, and a change to one makes the results using it stale.
   */
  readonly DECLARATION_KINDS: readonly DeclarationKind[];
  /** The Idea kinds (`idea_kind`), each with the statuses it may take. */
  readonly IDEA_KINDS: readonly IdeaKindSpec[];
  /** The idea kind of a claim believed but not yet precise: it may become an Asset of the tentative type. */
  readonly TENTATIVE_IDEA_KIND: string;
  /** The idea kind of an idea that names none, and of a way to establish a result: the default. */
  readonly DEFAULT_IDEA_KIND: string;
  /** The idea kind of an open question the loop records when the researcher is not asked or does not answer. */
  readonly QUESTION_IDEA_KIND: string;
  /** The idea kind of a doubt about a result, as the teaching chat records it. */
  readonly DOUBT_IDEA_KIND: string;
  /**
   * The idea kind that becomes an intermediate result (an Asset of an auxiliary type) once plans for
   * several results rely on it (`idea promote`); it is resolved only by the result it became.
   */
  readonly PROMOTED_IDEA_KIND: string;
  /** Words of the domain the loop's messages use. */
  readonly WORDS: DomainWords;
  /** The Markdown body a new research object of a given type starts from. */
  nodeTemplate(type: string, fields: { title: string; targetAsset?: string; targetLink?: string; definitionKind?: string }): string;
}

export interface DeclarationKind {
  /** The `definition_kind` value, e.g. `assumption`. */
  readonly kind: string;
  /** The title prefix, e.g. `Assumption`, as in `Assumption (bounded domain)`. */
  readonly title: string;
  /** One line telling the researcher what this kind fixes. */
  readonly hint: string;
}

export interface IdeaKindSpec {
  /** The `idea_kind` value, e.g. `approach`. */
  readonly kind: string;
  /**
   * The statuses an idea of this kind may take. They also say how it is settled: without
   * `resolved` it is never resolved, with `refuted` it may be found false (`idea refute`), and with
   * `obstructed` it may be shown not to work in general (`idea obstruct`).
   */
  readonly statuses: readonly string[];
  /** Used without being used up: a plan that uses it leaves it open for other results. */
  readonly reusable?: boolean;
}

/**
 * What establishes a result, in words: a workflow's for its own results (protocol/workflows.ts,
 * WorkflowProtocol.evidence), and the domain's for text about no one result.
 */
export interface EvidenceWords {
  /** What establishes a result, as in "no new X until they catch up", e.g. `proof`. */
  readonly evidence: string;
  /** Establishing a result, as in "the results to X", e.g. `prove`; its forms `proving` and `proved`. */
  readonly establish: string;
  readonly establishing: string;
  readonly established: string;
}

/**
 * How the domain's prose names things. The evidence words here are the field's general ones, for
 * text about no one result ("the results to prove"); text about one result takes the words of
 * the workflow it goes through (protocol/evidence.ts).
 */
export interface DomainWords extends EvidenceWords {
  /** The researcher, as the loop's messages call them, e.g. `mathematician`. */
  readonly researcher: string;
  /** The subject, as in "the X stays the same", e.g. `mathematics`. */
  readonly subject: string;
  /** The subject as an adjective, as in "no X content", e.g. `mathematical`. */
  readonly subjective: string;
  /** What refutes a claim, e.g. `counterexample`. */
  readonly refutation: string;
  /** One way to establish a result, as in "the obvious X failed" or "another X", e.g. `route`. */
  readonly approach: string;
  /** The nouns that name results in the domain's prose ("Main theorem", "Key lemma"), which search ignores. */
  readonly resultNouns: readonly string[];
  /** The skill that transcribes a paper into the papers folder, e.g. `import-math-paper`. */
  readonly paperImportSkill: string;
  /** The skill that extracts research objects from a paper or notes. */
  readonly extractionSkill: string;
  /** The skill that checks the manuscript's notation, e.g. `check-notation`; asking for it starts a writing chat. */
  readonly notationSkill: string;
}

/** Resolves to the module when it provides every slot export; a type error otherwise. */
export type DomainModule<T extends DomainVocabulary> = T;
