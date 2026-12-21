# Repository Instructions

## Project purpose and canonical direction

ARYAL is a privacy-first, local **personal home intelligence** system for Home Assistant users.
Its first product milestone is **whole-home situational intelligence**, not a natural-language
remote control. It connects relevant permitted facts across environmental comfort (A),
lighting/room activity (C), and whole-home daily overview (D) to generate useful,
independently validated insights and proactive recommendations. Later milestones add
confirmation-led learning, explicitly approved low-risk actions, and broader personal
context (calendar, transport, energy). Natural-language commands are an optional interface.

**Before planning or implementing a feature, read** [docs/vision.md](docs/vision.md) and
[docs/roadmap.md](docs/roadmap.md). Consult the proposed/accepted technical decisions in
[docs/adr/README.md](docs/adr/README.md), plus relevant existing architecture documents.
The vision is product authority, the roadmap describes phased delivery, and ADR candidates
are not yet implementation approvals.

The intended product flow is:

```text
Permitted information sources
  -> validated, provenance-aware, relevant compact context
  -> deterministic candidate situation screening
  -> bounded local Ollama reasoning
  -> structured insight, recommendation, no-action or insufficient-context
  -> independent deterministic evidence and safety validation
  -> insight relevance, deduplication and category-based delivery rules
  -> Home Assistant dashboard and explicitly selected notification devices
  -> [later, separately approved] fresh authorization and controlled execution
```

First Home Intelligence milestone: **insights and proactive recommendations only**.
Do not connect advisory assessment outputs to existing execution paths. Do not introduce
autonomous actions, learned-preference writes or broad notification broadcasts.
Home Assistant is the only planned UI; do not create a standalone ARYAL dashboard.
Notification destinations must be explicitly selected for each category, default to none,
and never be chosen by the model. Support existing local Ollama installations first;
managed model installation is deferred. Use deterministic screening to avoid an LLM call
on each state update and preserve small-model efficiency.

The existing explicit light/switch command execution API remains a separate supported
capability under its existing safety rules; it is **not** a precedent for autonomous actions.
The LLM can reason and propose, but cannot authorise, approve or dispatch.

For each feature, check whether it improves cross-source understanding, user usefulness,
Home Assistant integration, trustworthy evidence, local performance or future controlled
autonomy; is reusable beyond one household; preserves privacy and deterministic safety;
and is needed for the current milestone rather than speculative infrastructure.

Design core intelligence for different household configurations. Use supported semantic
capabilities instead of assuming specific entities, manufacturers, devices or sensor combinations.
Distinguish source availability from usable evidence, and define evidence requirements for each
situation, claim and recommendation. When evidence is unavailable or unreliable, limit dependent
conclusions and preserve independent reasoning with sufficient evidence. Never infer missing facts
or weaken validation to force a positive result.

Reuse existing observation definitions, registry metadata, policy and evidence checks before
introducing abstractions. Validate relevant changes across multiple household configurations,
including source loss, and check whether a new source can enrich existing intelligence without
household-specific code.

## Deployment constraints

The project runs in a small Proxmox home lab:

- Dell OptiPlex 3060 SFF host with an Intel Core i5-8500 (6 cores/6 threads) and 16 GB RAM.
- Home Assistant OS runs in a separate VM.
- Ollama runs CPU-only in a separate Ubuntu LXC.
- The TypeScript orchestrator runs in another Ubuntu LXC.
- The currently preferred local model is Gemma 4 E2B.

Treat compute and memory as constrained. Prefer compact model context, relevant-state selection, event-driven processing, fewer LLM calls, reasonable timeouts, and simple infrastructure.

Keep model integration model-agnostic where practical.

Never put private IP addresses, private URLs, credentials, tokens, or installation-specific identifiers in source code or documentation.

## Safety invariants

Do not weaken these requirements without explicit approval:

- The LLM must never directly execute Home Assistant services.
- Treat all LLM output as untrusted input and validate it against a schema.
- Apply deterministic policy validation to proposed actions after model generation.
- Revalidate policy again at the final execution boundary.
- Only explicitly permitted entities may be controlled. Deny rules override allow rules.
- Never send the raw full Home Assistant state when normalized, relevant state is sufficient.
- Reject unknown entities and unsupported services.
- Reject duplicate and no-op actions when execution is implemented.
- Never claim success unless Home Assistant confirms the action.
- Never permit autonomous unlocking.
- Keep critical infrastructure entities denylisted.
- DRY_RUN=true must prevent every Home Assistant service POST, including through the execution API.

## Repository and privacy rules

This repository is public. Never commit:

- `.env`
- Home Assistant tokens or other credentials/secrets
- Private Home Assistant URLs or private LAN addresses where a generic example is sufficient
- Installation-specific `allowed-entities.json` or `denied-entities.json`
- Installation-specific `entity-policy.json`
- Private Home Assistant inventory or state dumps
- Real installation-specific entity IDs in public tests or examples

Use sanitized, generic values in public examples.

## Technology conventions

- TypeScript, Node.js 24+, and ESM
- Got for HTTP clients
- Zod for validation at runtime and external boundaries
- Vitest for tests
- XO for linting
- Prettier for formatting
- mise for development tool version management

Keep external API responses untrusted until validated. Prefer small modules with clear responsibilities. Keep HTTP transport, schemas, orchestration, policy validation, and execution separated. Avoid unnecessary dependencies.

## Development workflow

At the beginning of every development session:

1. Read `AGENTS.md` first.
2. Read `.codex/checkpoint.md` when it exists.
3. Verify checkpoint claims against the current branch, working tree, and repository contents before
   relying on them.

Maintain `.codex/checkpoint.md` as a local development checkpoint. Update it after every significant
completed task and whenever the user says they are stopping, pausing, finishing for the day, or
similar. Keep it concise and include the timestamp, current branch, sanitized Git status, current
milestone, completed work, architectural decisions, validation results, unresolved issues,
uncommitted work, and the exact recommended next step.

The checkpoint is gitignored and must never contain secrets, credentials, tokens, private URLs,
private IP addresses, installation-specific entity IDs, raw Home Assistant inventory, or contents
from installation-specific policy files. Verify its contents for privacy before writing it.

Before completing a change, run:

```sh
npm run format
npm run lint
npm run build
npm test
```

Do not make unrelated refactors during scoped work. Explain significant architectural changes before implementing them.

## Current development stage

Implemented:

- Home Assistant REST connectivity and state retrieval
- Zod validation of Home Assistant state
- State-based entity discovery with deterministic domain derivation
- Versioned selector-based entity policy supporting entity ID and domain selectors
- Default-deny policy resolution with deny-overrides-allow behavior
- Normalized AI-facing state
- Read-only Ollama planning with structured output validation
- Post-model validation against the resolved entity policy
- Discovery, policy, normalization, planning, and validation tests
- Registry enrichment, relevance selection, and deterministic execution readiness
- Fresh pre-dispatch policy/state revalidation with production-owned readers
- Separate sequential light/switch turn_on/turn_off dispatch API with fresh state confirmation
- Separate instruction-only execution CLI using the existing planning pipeline and execution API
- Semantic area/domain set intents with deterministic complete permitted-set expansion, shared
  post-model validation/readiness, and sanitized expansion diagnostics
- Separate read-only occupancy/presence and temperature/humidity planning evidence, with existing
  allow/deny exposure policy, deterministic area relevance, and complete request byte accounting
- Separate explicitly invoked context-driven assessment with an advisory lighting_comfort goal,
  compact permitted room evidence, read-only approved thresholds, one local model call and independent
  deterministic recommendation validation
- Separate environment_comfort assessment with permitted indoor temperature/humidity, installation-level
  current Home Assistant weather, local time and independently verified informational comparisons

Keep assessment separate from instruction-driven planning, readiness and execution. Missing saved
thresholds must never become the 40 lx advisory default. Missing/stale presence remains unknown;
time/daylight never substitutes for lux. Assessment recommendations grant no approval or dispatch
authority and must not be wired into executeReadyCommands(). See docs/assessment.md.

Environmental assessment must keep weather separate from room observations, require explicit weather
exposure permission, reject ambiguous sources, retain unknown comfort preferences and validate every
structured claim/reference. Comparison tolerances are labelled heuristics, never comfort limits.
Review suggestions carry no device actions or approval. See docs/environment-assessment.md.

Keep actionable `states` and read-only `observations` distinct. Only light/switch states enter action
context IDs, semantic set scopes, and readiness. Observations expose no supported actions or service
routing; allowing observation exposure never grants control. Reject missing/invalid required evidence
or over-budget complete context without silently trimming it. Evidence is a planning snapshot, not a
fresh execution condition check. See `docs/architecture.md` for the observation boundary.
Observation-only contexts use `observation_only` mode with no advertised set scopes. Generation and
response validation permit only `no_action`/`insufficient_context` and structurally empty actions;
retain the existing actionable intent modes and post-model policy/readiness gates for control requests.

The planning CLI remains read-only and stops at execution-ready commands. Deliberate execution uses
`executeReadyCommands()` to freshly authorize commands, dispatch only `DispatchAuthorizedCommand`
objects, and confirm current Home Assistant target state. Keep the lower-level dispatcher private.
Confirmation uses a bounded retry window for Home Assistant state propagation, retrying only valid
binary state mismatches and returning immediately on success or any other failure.
Service transport and confirmation helpers must remain non-exported within that same module.
DRY_RUN=true returns execution_disabled before authorization or confirmation reads; DRY_RUN=false
permits deliberately invoking the execution API. The planning CLI stays read-only in both cases.
Revalidate later commands after earlier dispatch/confirmation deferral. Do not broaden execution
beyond light/switch turn_on and turn_off or accept arbitrary service data without explicit scope.

After building, planning-only usage is `npm start -- "Turn off the example lamp"` with environment
variables configured (or `node --env-file=.env dist/index.js "Turn off the example lamp"`).
Deliberate execution is `npm run execute -- "Turn off the example lamp"`; it loads `.env` if present.
Keep `src/index.ts` read-only. The separate `src/execute.ts` wrapper calls `runExecutionCli()` and
only passes pipeline-produced readiness commands into `executeReadyCommands()`.
AI proposes; deterministic application code owns policy, current authorization, service routing,
dispatch, and confirmation. DRY_RUN=true may still plan but must never POST services.
CLI exit codes: 0 for all-confirmed with no earlier rejections or valid model no_action; 1 for
partial/rejected/insufficient-context/failed/error outcomes; 2 for invalid input; 3 for execution_disabled.
Never print raw exceptions, credentials, registry inventory, or untrusted model summary/reason prose
from the execution CLI. Partial success must remain visible and must not exit as complete success.

`Plan.actions` accepts existing concrete entity proposals or strict `set_action` intents using a
validated effective area name/alias, supported domain, and canonical action. Expand only complete
permitted scopes shown in model context; reject ambiguous, unknown, missing, or incomplete scopes.
Expanded `ConcretePlan` members must pass the existing policy/readiness pipeline. Set no-ops are
already satisfied; ineligible/non-permitted exclusions and material rejections keep outcomes partial.
Keep explicit entity targets single-target and explicit all/every requests from silently accepting
individual subsets. No labels/whole-home set scopes or batch confirmation thresholds are implemented.

Without an explicit entity-ID/friendly-name targeting signal, reject individual proposals belonging
to a relevant permitted area/domain scope with more than one member as
`contextual_subset_requires_set_intent`. Do not infer or convert to all: the model must return a proper
set intent or insufficient context. Non-universal scopes with one permitted member may use an entity
proposal; explicit universal requests still require set intents regardless of member count.
