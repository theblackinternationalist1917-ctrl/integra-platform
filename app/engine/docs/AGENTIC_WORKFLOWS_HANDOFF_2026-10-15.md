# Integra agentic workflows — implementation handoff

Prepared 15 October 2026 for Claude, synthesizing the design discussion, its failure analysis, inspected source, and the sources listed below. This is a general implementation outline across multiple sessions, not a claim that the complete system has been validated.

## 1. Product direction

Expand Integra into a workspace in which the assistant can carry substantial work from a request to an inspectable result, retain enough state to recover, and use the user's knowledge and conventions consistently.

The central abstraction is a **persistent task**, with an editable plan, bounded assignments, referenced evidence, confirmed artifacts, and completion criteria. Conversations discuss tasks; Goals can display or reference their plans; execution environments perform assignments. Their lifetimes need not coincide.

Keep ordinary chat and direct single-step actions fast. The new workflow machinery should be available when the work needs it, rather than forcing every question through planning and delegation.

This outline supports local and hosted models, smaller-model workflows, sequential or selective parallel execution, recurring knowledge work, and eventual remote execution. It does not depend on a specific model, Jev, Factory, Archil, or a full virtual desktop.

## 2. Reconcile with the current code before implementing

Source snapshot inspected: runtime repository `/Users/anonymous/Documents/Experimental Harness`, HEAD `7db9f6c`; GUI repository `/Users/anonymous/Documents/Integra GUI`, HEAD `5b09cd5`. Both have unrelated local changes. Re-read status and relevant instructions when starting a session; preserve others' work.

The GUI development config points to the built executable under the runtime repository's `dist/runtime/integra-engine/`. That does not prove the executable matches the current source. Track source revision, build identity, and the actual executable used for every integration check. GUI README references to an `engine/` directory are insufficient to locate this checkout's engine.

### Existing foundations to extend

| Area | Existing behavior and source |
| --- | --- |
| Host/engine boundary | Electron renderer → main-process IPC → versioned JSON-lines engine protocol. Main owns vault capabilities. [engineIpc.js](</Users/anonymous/Documents/Integra GUI/src/main/engineIpc.js>), [engineClient.js](</Users/anonymous/Documents/Integra GUI/src/main/engineClient.js>), [server.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/server.py>). |
| Agent loop | Reasoning, tools, streaming, cancellation, recovery, evidence, proposal handling, parallel read-only calls, deterministic context compaction. [engine.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/engine.py>). |
| Model support | Hosted compatible endpoints, downloaded local models, Apple Intelligence pipelines, escalation, local inference lifecycle. [providers.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/providers.py>), [small_local.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/small_local.py>), [local_server.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/local_server.py>). |
| Small-model planning | Outline first, branch-level expansion, bounded source excerpts, guided output, deduplication, and dates assigned in code. Both Apple Intelligence and downloaded local models use this pipeline through server dispatch. [goals_apple.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/goals_apple.py>), [small_local.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/small_local.py>). |
| Other planning | General-provider Goals planning and course generation have separate checked paths. Courses already use outline/unit/review operations. Current local-model restrictions on rich course authoring reflect known consistency limitations; do not remove them just because plan generation works. [goals.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/goals.py>), [courses.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/courses.py>), [server.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/server.py>). |
| Goals | Persisted goal trees, ordered progression, canvas layout, visual connections, assessments, and course material. Visual connections are not arbitrary executable dependencies. [generatedPlan.js](</Users/anonymous/Documents/Integra GUI/src/main/goals/generatedPlan.js>), [canvasPlanning.js](</Users/anonymous/Documents/Integra GUI/src/main/goals/canvasPlanning.js>), [store.js](</Users/anonymous/Documents/Integra GUI/src/main/goals/store.js>). |
| Scheduling | Persisted per-vault scheduled prompts, catch-up, serialized use of the assistant, and optional answer-to-note saving. Runs while the app is open. [scheduler.js](</Users/anonymous/Documents/Integra GUI/src/main/scheduler.js>). |
| History | Persisted activity and file versions, grouped conversations, reopening recent prompt/answer exchanges. This is not an execution checkpoint system. [history.js](</Users/anonymous/Documents/Integra GUI/src/main/history.js>), [activityIpc.js](</Users/anonymous/Documents/Integra GUI/src/main/activityIpc.js>). |
| Knowledge access | Keyword retrieval, optional semantic retrieval, list/grep/read/find tools, property vocabularies, and backlink indexing. The assistant does not yet expose all graph relationships as dedicated tools. [search.js](</Users/anonymous/Documents/Integra GUI/src/main/search.js>), [vaultIndex.js](</Users/anonymous/Documents/Integra GUI/src/main/vaultIndex.js>), [semantic.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/semantic.py>), [vaultHost.js](</Users/anonymous/Documents/Integra GUI/src/main/vaultHost.js>). |
| Skills and verification | Vault procedures/templates, exact-revision skill trust, Jev/local/rules/compatible-model verifier options, and a local-to-Jev answer-support cascade. [skills.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/skills.py>), [skillTrust.js](</Users/anonymous/Documents/Integra GUI/src/main/skillTrust.js>), [verifiers.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/verifiers.py>), [judgments.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/judgments.py>). |
| Execution and writes | Shell processes are created per call, with OS sandbox policy, cancellation, and a temporary session workspace. Vault writes use host revision/editor checks and permission handling. [execution.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/execution.py>), [sandbox.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/sandbox.py>), [sandbox_linux.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/sandbox_linux.py>), [vaultHost.js](</Users/anonymous/Documents/Integra GUI/src/main/vaultHost.js>). |
| Accounting | Model request accounting, including failure and incomplete-cost handling. Extend this to task/assignment totals rather than creating a competing cost system. [metering.py](</Users/anonymous/Documents/Experimental Harness/src/integra_runtime/metering.py>). |

Read [runtime protocol](</Users/anonymous/Documents/Experimental Harness/docs/RUNTIME_V2.md>), [project plan and evidence](</Users/anonymous/Documents/Experimental Harness/docs/PLAN.md>), and [GUI README](</Users/anonymous/Documents/Integra GUI/README.md>) before editing their respective areas. Preserve the GUI's small-module conventions and existing checks.

## 3. Proposed architecture and ownership

Use five cooperating parts:

1. **Task service:** canonical identity, state transitions, assignments, budgets, approvals, and action receipts.
2. **Artifact and memory service:** scoped persistent inputs/outputs, evidence references, task decisions, optional reusable memory, and lifecycle management.
3. **Orchestrator:** produces or revises plans, selects eligible work, creates assignments, consumes results, and requests validation or user input.
4. **Workers and validators:** bounded execution contexts with explicit capability sets and output contracts.
5. **Execution adapters:** local tools and processes first; optional persistent environments and remote backends later.

The GUI main process should initially own durable task metadata and vault-facing commits. The engine should obtain narrowly scoped task/context capabilities through versioned host requests. Keep planning and orchestration reusable inside the engine; do not bury them in renderer code. Avoid two independent canonical task stores in Python and Electron. Define the storage interface so a future headless local service can own it without changing task semantics.

A serialized atomic-file store can be adequate initially; a transactional database can be adopted when action journaling and concurrent updates justify it. Make that a deliberate implementation choice, with schema versions and migrations. Do not turn the existing delayed, pruned activity log into a crash-consistent action journal.

## 4. New element: durable tasks and recovery

Introduce stable task and assignment IDs, persisted independently of engine session and conversation IDs.

A task should retain:

- The user's objective, constraints, requested output, and explicit completion criteria.
- Its plan revision, assignments and dependencies, source references, artifact references, and unresolved questions.
- Desired and observed execution state, current ownership, cancellation state, and recovery needs.
- Effective capabilities, original authorization context, relevant approvals, and resource limits.
- Usage across all worker, reviewer, retry, and orchestration calls; unknown costs remain unknown.

Represent meaningful states such as queued, planning, running, waiting for input, waiting for review, paused, blocked, interrupted, reconciling, completed, failed, and cancelled. Distinguish budget exhaustion from successful completion. A task may be recoverable even when its original engine session no longer exists. Define vault/project identity and relocation behavior rather than treating a mutable path as permanent identity.

Task budgets must reflect the user's selected execution policy. Current full-access sessions deliberately bypass turn step/time/token caps; do not silently change that existing behavior while adding task accounting. Make new task-level limits explicit and configurable, and keep capability permission separate from spending permission.

For side effects, persist intent before dispatch, then record outcome and evidence. Use operation identifiers and idempotent handlers where possible. If a crash occurs between a write and its receipt, inspect actual state before deciding whether to repeat. Do not promise exactly-once execution for arbitrary shell commands or external services.

Respect existing user authorization across sessions where still applicable. Bind approvals to their real scope and relevant content/revisions. A restart must not silently broaden permissions, and a changed proposal must not inherit approval for different content. Cancellation must fence late results and prevent new dispatches; a process that cannot be physically cancelled may still finish, which recovery must acknowledge.

**First proof:** interrupt a multi-file compilation at several boundaries, restart the engine/app, and continue without duplicate outputs, lost completed changes, or false completion.

## 5. New element: staged, revisable planning

Extend the existing small-model pipeline, rather than replacing it. Make its reusable stages available through a provider-neutral interface where appropriate: outline, expand branch, check coverage, identify conflicts, repair a section, persist a checkpoint.

Audit both entry points before refactoring: dedicated `goals.*` requests dispatch through the server's small-model selection, while the inspected assistant `tool_create_plan` invokes `goals.run` directly. Unify intended behavior through one planning service where appropriate, without assuming those paths are already equivalent or replacing the checked host persistence path.

Add stable plan-node IDs, revision-aware partial updates, explicit dependency semantics for agent assignments, source links, and acceptance criteria. Preserve the user's edits when expanding or repairing a plan. Use code for date arithmetic, structural validation, dependency eligibility, cycle detection, and counts. Semantic checks can assess prerequisite plausibility, omissions, and duplication; they are not mathematical proofs of a good plan.

Distinguish the human's personal Goals tree from executable work. Link agent tasks to Goals where useful, but do not mark a learning goal complete because an agent produced a summary. Do not reinterpret existing visual canvas edges as dependency edges.

Support extensive plans by progressive expansion to the useful level of detail, with completion and coverage checks. Do not pursue large node counts for their own sake. Retain a global objective/constraints view so local branch work does not lose cross-branch relationships.

Keep whole-plan generation available when it performs better for a model/task. Offer staged planning to compatible hosted models as well as local ones, and compare the two on representative workloads. Maintain current richer-course restrictions until their specific accuracy failures have been addressed.

**Acceptance:** repair or expand one branch without replacing unrelated branches or user placement; resume after interruption; detect a missing requested milestone and a dependency cycle; avoid claiming a quality win merely because more tasks were produced.

## 6. New element: explicit work orders and adaptive orchestration

An assignment should say what question to resolve or artifact to produce, why it matters, which evidence and skills apply, what capabilities are available, what limits apply, and what observable result counts as completion.

Workers should return referenced artifacts, confirmed actions, checks performed, evidence, uncertainties, and a concise handoff. Preserve useful negative findings and reasons an approach failed. Do not require private chain-of-thought as a persistence format; store decisions and evidence sufficient to inspect the work.

Start with sequential workers. They may be fresh model contexts over persistent task state without being separate OS processes. The coordinator itself can also rebuild context from the record at assignment boundaries. Keep relevant context within an assignment; do not reset after every individual tool call.

At meaningful boundaries, allow the orchestrator to choose among continuing the plan, gathering targeted evidence, validating a result, changing the remaining plan, escalating, asking the user, or stopping. Straightforward work can advance deterministically without an extra deliberation call at every step.

Record the basis for significant reallocations: what uncertainty or requirement motivated the assignment and what was learned. Predicted value is a planning aid, not proof that a task is unimportant or that the user's requested work is done. Explicit completion conditions and resource limits still govern termination.

This is the practical architectural adaptation of MIRA [S6, P2]. Its trained actor–critic is not implemented by adding a reviewer prompt. A learned allocation policy can be a future research project if enough suitable, permissioned outcome data and independent evaluation exist.

## 7. New element: task-scoped persistent workspace and inspectable memory

Provide persistent storage for selected task inputs, artifacts, source snapshots when necessary, checkpoints, and handoffs. Keep these separate from temporary execution scratch and from canonical user notes.

Use application-owned storage and scoped host capabilities, consistent with existing private stores. Do not silently expose the entire app-data directory to shell tools: it includes protected material. Do not assume a hidden folder in the user's vault will work with host path rules or remain private in shared vaults.

Layer reusable memory on this foundation:

| Memory class | Appropriate content |
| --- | --- |
| Task memory | Decisions, working assumptions, completed steps, pending questions, and recovery state for one job. |
| Project knowledge | Derived summaries and relationships with source references, revisions, and explicit scope. |
| User preferences | Explicit instructions or clearly labeled suggestions, with correction and revocation. |
| Procedural experience | Versioned approaches, observed outcomes, applicability, and unsuccessful experiments. |

Every derived item needs provenance, type, scope, source revision references where available, status, and update information. Distinguish direct user statements, source claims, agent interpretations, and verified actions. Confidence alone must not upgrade an inference into a fact.

Retrieve relevant memory rather than injecting everything. Explain which memories affected a result when useful. Permit correction, forgetting, export, and promotion into normal notes. A correction should supersede old material and invalidate affected derived items. Changed source material should mark dependent items stale or trigger a bounded recheck.

Make retention and consolidation reference-aware. Keep intentional outputs and recovery receipts long enough to serve their purposes; prune unneeded temporary data and explain what is retained. Do not archive every tool response indefinitely. Forgetting must cover derived indexes and prevent immediate recreation from an obsolete memory without a fresh applicable basis. Identify limitations when historical backups or exported notes retain copies.

Keep personal memory distinct from shared project knowledge. Sharing a vault does not automatically share private assistant history or memory. User-controlled inference/export settings determine where selected data can travel.

**Acceptance:** a memory can be inspected and corrected; a stale source is identified; a personal preference does not cross a project/share boundary; a source instruction cannot acquire skill authority merely through summarization.

## 8. New element: graph-aware and structure-aware knowledge tools

Expose bounded graph relationships already indexed by the app: backlinks, outgoing links, unresolved links, nearby overview notes, and property/tag vocabularies. Reuse the app's resolution semantics rather than making an inconsistent assistant-only graph.

Allow a context builder to assemble source passages plus applicable taxonomy, templates, project decisions, and relationship information. Preserve path/revision/span references. Distinguish deliberate forward references from established note targets and accidental broken links. Tools should return ambiguity instead of inventing a destination.

Add a coverage record for substantial synthesis: sources requested, sources actually inspected, material intentionally excluded, open contradictions, and claims still unsupported. A model saying it read a folder is insufficient evidence of coverage.

Provide maintained maps of content where the user wants them, and detect which derived outputs need reconsideration when inputs change. Candidate duplicate merges, tag normalization, and orphan review should be inspectable transformations rather than automatic homogenization of the user's writing.

Avoid requiring a whole-vault prompt or introducing a separate graph database before the current index fails a demonstrated need. Large-context use can remain an option, with explicit scope and real cost/latency accounting.

## 9. New element: completion contracts and graduated validation

Write completion conditions before execution, and retain the original conditions when the plan evolves. Scope changes must be explicit.

Use the cheapest appropriate checks:

1. Deterministic structural and action checks: expected files/sections, confirmed write receipts, valid references, formula calculation through a supported engine, source-span matches, dependencies, and scope boundaries.
2. Existing semantic checks: relevance, claim support, request/edit alignment, failure diagnosis, and injection signals.
3. Independent review when justified: coverage, conceptual coherence, conflicts across artifacts, and the user's real acceptance criteria.
4. User judgment for interpretation, preference, or consequential ambiguities that the system cannot resolve.

Keep supported, structurally valid, successfully applied, and task-complete as distinct properties. A cited answer can still omit the requested work; a successful tool call can still implement the wrong decision. Reviewers need source evidence and criteria, not just the writer's description of success.

Surface unverified and partially completed results honestly. Put bounded repair loops around specific failed checks; prevent endless reviewer/writer ping-pong. Run milestone-level review when it serves the task, rather than imposing a second full-model pass on every trivial operation.

## 10. New element: grouped, revision-aware changes and artifact adapters

Let an agent prepare a coherent change set spanning notes and relevant Goals objects. Present it with purpose, affected items, diffs/previews, source references, warnings, and per-item status. Preserve existing full-access semantics when authorized; group visibility and receipts remain valuable in that mode.

Validate base revisions before application. Detect user edits and selective rejections, and re-evaluate downstream steps that assumed those changes. Support controlled partial acceptance when meaningful. Do not claim a multi-file transaction is atomic merely because each file write is atomic. Record partial application and recovery options. Rollback must avoid overwriting later user changes.

Use operation history and file revisions to improve conversational references such as 'undo the first change' or 'do the same to the next note.' Provide a narrow lookup or disambiguation flow rather than guessing an old version. Existing GUI undo/history is a foundation, but assistant access must preserve scope and conflict checks.

Extend agent tools for document types through existing format handlers as their capabilities permit: inspect sheets/ranges, propose supported cell/formula edits, inspect document sections, and generate/check course units. Start with supported operations and preserve untouched content. Editor support does not imply safe assistant editing support. For unsupported formats or features, generate a separate artifact or explain the missing capability instead of pretending a generic text replacement is adequate.

Browser interaction and OCR can be later capability adapters for evidence unavailable through current text readers. Keep page state compact and structured where possible, preserve source provenance, and avoid making a vision model or virtual desktop mandatory for vault work.

## 11. New element: model roles, judgment policies, and capability-aware tools

Support configurable roles for orchestration, generation/execution, and validation, with explicit local/hosted fallbacks. Reuse one model for several roles when appropriate. Do not require one resident model process per worker or assume that every role benefits from a different model.

Respect context capacity, structured-output/tool-call support, available memory, cancellation behavior, and actually supported operations. A role label is not proof a model can perform it. Avoid thrashing between large local models; serialize or keep a shared service warm when this improves resource use.

Extend the existing judgment layer only where it adds value. Candidate judgments include evidence sufficiency, overlap, assignment relevance, and whether a failure needs more reasoning. Generate strategies with a reasoning model; use closed-menu judgments to evaluate well-specified choices; use code for dates, counting, eligibility, permissions, and deterministic execution.

Batch independent same-state questions, with bounded inputs and explicit none/unknown outcomes. Do not combine questions that require the result of a future tool call. Rebuild available action menus from current capabilities. Errors and missing answers remain errors/unknowns, not negative classifications.

Add configurable evaluated Jev versions rather than depending on a moving alias with fixed thresholds. The inspected batch module defaults to `jev-latest`; migration should verify availability and compare against current behavior, not blindly copy an old version from a post. Record resolved model, policy/question versions, and evidence identity. Thresholds must be evaluated per backend and task; retain honest local/rules fallbacks and the existing cascade where it applies.

## 12. New element: incremental recurring workflows and resource scheduling

Extend the existing scheduler so a schedule launches a workflow definition with persistent runs. Give each run an identity, input selection, checkpoint, confirmed outputs, and status. A retry or catch-up must not duplicate a completed logical run.

Support changed-input processing using revisions and output dependencies, with user-controlled full refresh where needed. Avoid claiming 'only changed inputs' is always enough: taxonomy changes or a new source can change a synthesis across previously unchanged notes.

Example workflows:

- Import new readings through a trusted library procedure, propose links, and update relevant overview notes.
- Produce a weekly research review with source coverage and unresolved questions.
- Maintain a source-grounded reading plan as new material arrives.
- Report broken links, candidate duplicate notes, and inconsistent tags, with proposed changes.

Prioritize interactive work, then explicit foreground tasks, then background maintenance. Enforce concurrency and model-memory limits; prevent recursive self-triggering when a workflow's outputs are watched inputs. Coalesce bursts of changes and make missed-run behavior explicit.

While-app-open execution remains a valid first delivery. Running after the GUI exits needs a separately designed local service or remote executor, with lifecycle, credentials, vault access, logging, and shutdown behavior. Do not label the existing scheduler as an always-on service.

## 13. New element: replaceable execution adapters

Separate durable task/artifact state from execution lifetime. Define a common request/result contract for local tools, sandboxed commands, and eventual remote backends. Include capability identity, input/output references, environment identity, time/resource constraints, cancellation, and observed outcomes.

Start by wrapping current execution, not by adopting a vendor or provisioning a computer per task. Some operations can be short-lived; others need a browser session, warm interpreter, installed dependencies, or preview server. Declare these capabilities honestly. A filesystem does not preserve process memory or make heterogeneous environments equivalent.

Borrow Factory OpenCompute's ideas of desired/observed state reconciliation, required/optional backend capabilities, and conformance tests [F1]. Borrow the serverless article's separation of durable files and on-demand compute [S5]. These ideas can be implemented locally before any cloud fleet exists.

Remote workers should receive scoped inputs and return staged artifacts/proposals. Keep canonical vault mutation under the host's revision and authorization checks. A shared filesystem alone does not solve concurrent writes, authority, or crash reconciliation. Avoid exposing the user's entire vault or private assistant store just to make paths convenient.

Isolation and resource policies remain enforced in code. A probabilistic router can recommend an execution path but cannot grant a weaker security boundary. Provider/model credentials stay outside arbitrary worker code as in the existing boundary.

An optional authenticated headless worker or remote backend can later enable background work while the desktop is closed. Model inference placement, compute placement, storage placement, and synchronization must be configured independently.

## 14. New element: selective parallel workers and reusable tool batches

After stable assignment and change-set semantics exist, add bounded parallel work for independent research, source extraction, or checks. Reuse the current parallel read path. Give assignments explicit ownership/output locations and record their dependency and integration requirements. Serialize overlapping writes or require an integration step against fresh revisions.

Deduplicate equivalent assignments, cap nested delegation, propagate cancellation, and aggregate usage across children. Do not allow a worker to create an unbounded tree of workers. A coordinator must account for all required outputs, including failed and abandoned assignments.

For repeated deterministic tool chains, offer app-owned batch operations that produce compact results. This can reduce model round trips without introducing unrestricted generated code orchestration. Any later code-mode or connector execution still uses scoped capabilities and per-action receipts; it is not an automatic bypass around host policy.

## 15. New element: versioned procedures and evidence-backed improvement

Extend current vault skills with procedure versions, applicability, example tasks, observed results, and rollback. Let the assistant propose a reusable procedure from successful work or a correction to an existing one. Use existing exact-revision trust for instructive content and dependencies.

Following Harness² [S2, P1], compare a proposed variant with the current procedure under matched inputs and environments, and retain specific evidence about what changed. Experiments use isolated copies/staged outputs so competing trials do not both perform real user side effects. A failed approach can be useful memory when its conditions and evidence remain attached.

Maintain an improvement record containing the motivating failure, candidate revision, tested conditions, observed trade-offs, and applicability limits. Do not automatically generalize a one-task success into a global instruction. Reject or retire variants that regress essential behavior. Keep externally supplied content distinct from trusted procedures.

Begin with task procedures, context-selection policies, and validation strategies. Arbitrary in-place modification of production code, security boundaries, or installed dependencies is not part of this feature. Actual model training or a learned MIRA critic is an optional separate research program, not a prerequisite or a benefit to claim for this implementation.

## 16. User-facing integration

Make the feature discoverable through one AI workspace entry, with task detail, memory inspection, and procedures. The previously sketched layout is an optional concept, not a mandatory UI specification; the user explicitly set the visual discussion aside later.

In normal use, show current work, meaningful progress, required input, proposed changes, and the result. Let users steer a running task, pause/cancel, resume, inspect sources, and open its artifacts. Show why a memory or procedure mattered without requiring inspection of internal logs.

Distinguish saved, applied, awaiting review, verified, interrupted, and complete in product language. Prefer meaningful updates such as 'checking whether week three has its prerequisites' to agent-count dashboards or opaque completion percentages. Keep a simple path for ordinary questions and edits.

Do not make the user maintain every inferred memory. Task bookkeeping can be automatic within the requested work; long-term preferences and reusable procedures need clear scope, correction, and unobtrusive review. Preserve ordinary editing responsiveness and the existing appearance conventions.

## 17. Observability and evaluation that support the architecture

Connect task → assignment → model request → tool action → artifact/change → validation with stable IDs. Activity history is the user's readable view; durable operation receipts serve recovery. Include model/backend identities, procedure and policy versions, source revisions, timing, and known usage. Do not log secrets or require full-content tracing by default.

Evaluate complete workflows against current Integra, including all planning, retrieval, worker, validator, retry, and repair costs. Report cached/uncached input separately, unknown costs honestly, local resource use where measurable, final quality, user repair effort, repeated operations, and time to useful result. Include a same-code rerun/noise reference and an untouched evaluation set; do not tune on the holdout.

Current local evidence matters:

- [Context-management record](</Users/anonymous/Documents/Experimental Harness/docs/CONTEXT_MANAGEMENT.md>) and [controlled file-backed comparison](</Users/anonymous/Documents/Experimental Harness/docs/CONTEXT_FILE_AB_RESULTS_20261008.md>) explain why model-managed context machinery was removed. The comparison did not establish a consistent efficiency benefit. Do not restore it as the foundation of this redesign.
- Saving compacted shell/web results wholesale was also tried and not retained. Intentional task artifacts and recovery state have different purposes, but must not become a disguised restoration of that optimization claim.
- [State-continuity evidence](</Users/anonymous/Documents/Experimental Harness/docs/RUNTIME_V2.md>) now includes the edit-history repair: current **26/33** and same-code rerun **23/33**, compared with **18/33** and **19/33** before it. The three targeted undo tasks passed **26/27** including calibration; the standing-instruction-trimmed task still fails **0/6**, and undo-after-trim remains unresolved. These are local small-sample results, not a general memory claim.
- Durable-task batch `task-resume-20261016-c` completed all 27 runs with all four expected outputs and no lost notes or false completion. Pre-crash paths were rewritten in **6/9** current runs and **1/18** task runs (tasks plus same-code rerun). This metric counts any rewrite, including possible repair. The anomalous task run correctly reconciled European Heatwave's missing receipt, then rewrote Nurses Strike after word-count checks; its answer says it trimmed the note to 240 words. The retained data cannot prove whether that repair was necessary. See [increment 1–2 follow-up](</Users/anonymous/Documents/Experimental Harness/docs/TASK_RECOVERY_FOLLOWUP_2026-10-16.md>) for the trace, storage changes and packaged-app verification.

Required integration scenarios include crash before/after a write receipt, app restart, user edits during execution, late cancelled results, pending review across task revisions, partial acceptance, model/provider failure, source invalidation, budget exhaustion, vault switching, shared-vault restrictions, and parallel output conflicts.

Test deterministically where possible and use opt-in live inference where model behavior is the subject. Verify the packaged GUI with the actual rebuilt engine before declaring a feature complete. A source test is not a packaged-app check.

## 18. Suggested build sequence across sessions

These are dependency-aware increments, not rigid time estimates or a requirement to stop after a minimal prototype.

| Increment | Deliverable | Meaningful completion evidence |
| --- | --- | --- |
| 1. Contracts and baseline | Task/assignment/artifact interfaces, ownership decision, schema migration approach, baseline workflows | Existing assistant still works; a persisted task can be reopened without starting execution. |
| 2. Durable action lifecycle | Intent/outcome receipts, checkpoints, reconciliation, cancellation fencing, task budgets | Restart at critical boundaries without duplicating confirmed work; uncertain effects remain explicit. |
| 3. Staged planning | Reusable small-model stages, partial plan updates, explicit execution dependencies | Expand and repair plans without erasing user changes; pass structural and semantic coverage checks. |
| 4. Sequential orchestration | Work orders, scoped worker contexts, handoffs, bounded repair, steering | Complete a source-grounded multi-step task and resume it after interruption. |
| 5. Changes and artifacts | Grouped proposals, revision checks, partial-application recovery, operation lookup | User can inspect a multi-note result, reject part, continue, and safely identify a prior action. |
| 6. Knowledge context and memory | Relationship tools, source coverage, task memory, scoped reusable memory | Relevant context is available; stale/incorrect memory can be corrected and excluded. |
| 7. Recurring workflows | Scheduler-launched persistent runs, changed-input processing, priorities | Catch-up/retry produces one logical result and avoids self-trigger loops. |
| 8. Model and tool expansion | Role profiles, capability-aware routing, selected structured document operations | Unsupported capabilities are refused honestly; small-model results and resource behavior are measured. |
| 9. Parallel and alternate execution | Independent workers, integration rules, local adapter conformance, optional remote backend | Independent work benefits without cross-task state leaks, conflicting commits, or unaccounted child work. |
| 10. Procedure improvement | Versioned candidates, isolated comparisons, retained lessons, adoption/rollback | A variant can be accepted or rejected using reproducible evidence while preserving the prior procedure. |

Use several real product workflows throughout: compile a reading collection into linked notes and an editable study plan; update an overview from changed sources; perform a vault-health review with proposed fixes. Do not assume success on one transfers to all.

At each session boundary, leave a concise implementation handoff with completed behavior, actual checks, unresolved issues, schema/protocol changes, build identity, and next dependencies. Read applicable repository/skill instructions before edits. Do not overwrite unrelated working-tree changes or describe proposed functionality as already implemented.

## 19. Boundaries and ideas not to import as assumptions

- Do not recreate the removed model-editable context-file system on the strength of external papers. Revisit only with a materially different hypothesis and evidence, not as a default dependency.
- Do not promise that extensive plans imply accurate strategy or that small models become equivalent to stronger models.
- Do not require multi-agent execution, a whole-vault prompt, a cloud account, a VM, a new graph database, or a different model for every role.
- Do not infer executable dependencies from existing canvas decoration or equate agent task completion with human learning.
- Do not substitute subjective reviewer scores for observable completion, or model confidence for permissions.
- Do not claim that file persistence provides process persistence, distributed transactions, exactly-once arbitrary side effects, or a reliable learned critic.
- Do not require always-on background execution for the first desktop integration, but retain an architectural path to a headless service.
- Do not carry source-post performance numbers, model prices, thresholds, or access claims into product promises. Revalidate the actual backend and workload.

## 20. Sources and how they inform this outline

All six X links supplied by the user are preserved here. They were read directly in the user's logged-in browser during this session because ordinary web fetches were blocked. Articles and posts are design inputs; primary papers/docs are used where available. The implementation proposals above are adaptations to Integra, not claims that the sources implement these exact features.

### User-supplied links

**S1 — kiosa, “JEV: YOUR LLM'S SECOND BRAIN (Use Cases)”**  
[Original post/article](https://x.com/thegreatest_sv/status/2102802378378621355?s=20)

Useful input: separate generation, bounded judgments, and deterministic execution; use evidence-rich state and current action menus; save handoffs and check outcomes. Adopt the division of responsibilities and recovery discipline. Do not copy demo thresholds, treat confidence as permission, or assume its examples demonstrate a production queue.

**S2 — Xudong Han, discussion of Harness²**  
[Original post](https://x.com/Xudong07452910/status/2110574383622434939?s=20)

Useful input: retain experience about how procedures were improved, alongside the procedures themselves. Use P1 for the underlying method. Apply this to measured, versioned workflow variants, not uncontrolled self-modification.

**S3 — darkzodchi, “The Jev Setup Guide”**  
[Original post/article](https://x.com/zodchiii/status/2101243146596384854?s=20)

Useful input: independent same-state judgments can be batched; model versions, question design, relevant state, current options, and uncertainty handling matter. Preserve the distinction between typed output and correct decisions. Recheck current SDK contracts and evaluate thresholds instead of copying the article's starter values.

**S4 — Mr. Buzzoni, “Karpathy-Style Knowledge Stack”**  
[Original post/article](https://x.com/Mr_Buzzoni/status/2066904909849440434?s=20)

Useful input: repeated source-to-note transformations, taxonomy consistency, linked knowledge, reusable procedures, and scheduled maintenance. Adopt the durable-output loop and explicit graph context. Whole-vault prompting and a particular large model are the author's workflow choices, not requirements for Integra or evidence of smaller-model performance.

**S5 — Hunter Leath, “What comes after sandboxes”**  
[Original post/article](https://x.com/jhleath/status/2110407137616928811?s=20)

Useful input: separate task/state lifetime from compute lifetime, and expose execution behind an interface. Adopt local/on-demand execution where appropriate and keep persistent processes for workloads that need them. Vendor CPU-saving estimates are not expected Integra gains. A shared filesystem does not replace coordination or security policy.

**S6 — Ankur Samanta, MIRA announcement**  
[Original post/thread](https://x.com/Ankur_Samanta_/status/2110061429336523082?s=20)

Useful input: make the choice of the next investigation explicit and record its consequences. Use P2 for the distinction between the reusable inference architecture and the trained critic/actor–critic research.

### Primary and supporting sources

**F1 — Factory OpenCompute**  
[Introducing OpenCompute](https://factory.com/news/opencompute) · [Overview](https://docs.factory.com/opencompute/overview)

Design input: durable desired/observed state reconciliation, pluggable execution providers, and capability/conformance profiles. Compute placement, inference routing, and session storage are separate concerns. This is the Factory product the user meant; the earlier AnythingLLM/OpenComputer.dev detour is not the basis of this handoff. OpenCompute's public materials describe a private-preview product, not a dependency we have installed or audited.

**F2 — Factory Missions**  
[Overview](https://docs.factory.com/missions/overview) · [Planning and validation](https://docs.factory.com/missions/planning) · [Model/configuration reference](https://docs.factory.com/missions/reference)

Design input: structured planning, milestones, work coordination, independently configured roles, and user intervention. Reuse the workflow principles without reproducing an enterprise fleet or assuming parallel agents always improve outcomes.

**P1 — Harness²: Recursive Agent Harnessing for an Open World**  
[Paper](https://arxiv.org/abs/2610.14224) · [Full text](https://arxiv.org/html/2610.14224v1) · [Research repository](https://github.com/google-research/harness2)

Design input: propose alternative harness procedures, probe them under matched conditions, compose changes supported by execution contrasts, and retain reusable improvement experience. Behavioral contrasts do not establish correctness; results on the paper's workloads are not Integra benchmarks. This motivates the procedure-comparison facility, not automatic production source edits.

**P2 — Learning What to Investigate Next: Meta-Reasoning for Long-Horizon Research Agents (MIRA)**  
[Paper](https://arxiv.org/abs/2610.02525) · [Full text](https://arxiv.org/html/2610.02525v1)

Design input: persistent research records, explicit work orders, curated observations, fresh execution contexts, and distinct decision boundaries. Its architecture can be studied separately from policy training. The critic and MIRA-AC involve trained model behavior; context curation and executor capabilities constrain the decisions it can make. Use this to guide task orchestration and evidence collection without claiming a trained value estimator exists.

**D1 — TypeSafe primary documentation and local skill**  
[Documentation index](https://docs.typesafe.ai/llms.txt) · [Confidence](https://docs.typesafe.ai/confidence) · [Speculative fan-out](https://docs.typesafe.ai/patterns/fan-out) · [Local skill](</Users/anonymous/Documents/Experimental Harness/.agents/skills/typesafe-ai/SKILL.md>)

Design input: bounded question design, independent batching, backend-specific evaluation, and separation of probability/confidence from authority. The existing integration and its measured limitations take precedence over generic examples. Read live docs before changing API code.

**D2 — Archil workload qualification**  
[Introducing Persistent Sandboxes](https://archil.com/post/introducing-persistent-sandboxes)

Design input: even a serverless execution provider identifies workloads needing persistent processes, development servers, or expensive-to-start state. Preserve both short-lived and persistent execution options rather than treating one as universally superior.

The most important local sources are the code map in section 2, the context experiments and state artifacts in section 17, and the existing runtime/GUI tests. External inspiration does not override observed regressions or the current app's host boundaries.
