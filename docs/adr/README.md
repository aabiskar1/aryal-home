# ARYAL — Architecture Decision Register

The product decisions in this register reflect the approved [vision](../vision.md). Technical ADR candidates require individual implementation design review before acceptance. Keep the existing candidate identifiers when adding or revising entries.

## Agreed product decisions reflected in `docs/vision.md`

| Decision                                       | Agreed direction                                                                                                                                                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose                                        | Local, privacy-first personal intelligence that connects scattered facts and gives useful, grounded insights                                                                                                                    |
| First focus                                    | Whole-home intelligence, with A environmental comfort, C lighting/activity, D whole-home overview                                                                                                                               |
| UX                                             | Home Assistant only; standalone UI not planned unless later evidence justifies it                                                                                                                                               |
| Communication                                  | Scheduled briefings and important event-driven insights; dashboard for non-urgent results                                                                                                                                       |
| Push destinations                              | Explicit, category-specific devices; no recipients by default and no broadcast                                                                                                                                                  |
| Initial autonomy                               | Insights and proactive recommendations only; no automatic actions in first Home Intelligence milestone                                                                                                                          |
| Later autonomy                                 | Intelligent decisions within previously approved bounds; proposed new behaviours require approval                                                                                                                               |
| Learning                                       | Initially suggest inferred patterns for confirmation; continuously adaptive tentative learning later                                                                                                                            |
| Installation                                   | Home Assistant-native configuration, minimal setup effort                                                                                                                                                                       |
| Model hosting                                  | Existing local Ollama first; assisted/managed model installation later                                                                                                                                                          |
| Audience                                       | Configurable, reusable open-source system for other HA households                                                                                                                                                               |
| Adaptive intelligence and graceful degradation | Discover supported capabilities from permitted sources. Missing or unreliable evidence limits dependent claims. Independent situations remain eligible, and useful coverage can grow as trustworthy evidence becomes available. |
| Future sources                                 | Calendar/tomorrow briefings, later transport, energy and other opt-in sources                                                                                                                                                   |

## ADR candidates

### ADR-001 — Trustworthy Home Assistant reporting timestamps

**Status.** Deferred technical candidate. PR #18 can be reviewed using the [Milestone 0 evidence gates](../roadmap.md#milestone-0--stabilise-existing-assessment-foundations). This proposal can be considered independently of adaptive intelligence design.

**Observed problem.** A comparison on Home Assistant Core 2026.10.4 found that REST state reads could return an older `last_reported` for unchanged readings than a live read-only template render. The upstream report describes stale serialised values over REST and WebSocket `get_states`. On 20 December 2026, GitHub showed the issue open and the attempted fix closed without a merge. [Home Assistant Core issue #181392](https://github.com/home-assistant/core/issues/181392), [attempted fix #181577](https://github.com/home-assistant/core/pull/181577).

**Conditional proposal.** Retain REST for values and attributes. If further review justifies a workaround, evaluate a narrowly scoped, policy-filtered read-only timestamp snapshot. Validate entity identity, values, attributes relevant to the claim and update times across reads. Missing or inconsistent results leave freshness unverified. Reporting activity still cannot establish physical measurement age. Keep the interface restricted to the intended timestamp read, with no general template facility or service-call authority.

**Reconsideration and removal.** Require repeated evidence of material impact on useful supported assessments and reproduce the discrepancy on supported Home Assistant versions. Look for an upstream fix and evaluate privacy, request overhead, consistency between snapshots and maintenance costs. Any adopted workaround needs a removal plan. When supported versions consistently return correct reporting times across repeated unchanged reports, document the verification and remove the extra retrieval path.

### ADR-002 — Home Assistant-native integration and engine packaging (before Milestone 1B)

**Question:** What lightweight deployment contract supports an HA-only interface, existing local Ollama servers and the TypeScript engine across HA installation types?

**Options to evaluate:** HA custom integration plus separately hosted engine, optionally HA-managed App where supported. Preserve one user interface, local transport and secure configuration. Do not prematurely mandate an HA App for every installation.

### ADR-003 — Situation detection and efficient local inference (before Milestone 1A)

**Question:** How are bounded scheduled checks and selected HA events converted into evidence-driven situation candidates without running the model for every update?

**Decision criteria:** Source-policy enforcement, area/whole-home scope, relevance, bounded request budgets, deterministic preflight, no-action behaviour, duplicate suppression, testable trigger semantics and modest hardware use.

[ADR-008](#adr-008--capability-based-evidence-discovery-and-graceful-degradation) proposes how deterministic code establishes which situations and claims the available evidence can support. ADR-003 uses that eligibility to decide which changes or scheduled checks warrant assessment and how to budget inference. Review the interface between them together.

### ADR-004 — Insight lifecycle, dashboard representation and data retention (before Milestone 1B)

**Question:** Where are validated insights, their evidence summaries, feedback and notification status kept so Home Assistant can show them safely?

**Decision criteria:** Local storage, privacy, retention limits, inspectability, correctness updates, no untrusted raw model rationale, no unnecessary full home-state history.

### ADR-005 — Explicit notification routing and interruption policy (before Milestone 1B)

**Decision:** Destinations are per-category, explicitly configured, deny-by-default and checked by deterministic application logic; model cannot choose endpoints. Review HA notification service handling, unavailable devices, quiet hours, scheduling, deduplication and sensitive message content.

### ADR-006 — Pattern provenance and confirmed preferences (before Milestone 2)

**Decision:** Historical observations, tentative inferred patterns, approved preferences and behavioural authorisations are separate records and trust levels. No implicit preference write, no implicit capability approval. Review data retention and edit/revoke semantics.

### ADR-007 — Approved low-risk actions (before Milestone 3)

**Question:** Which capability-scoped grants, fresh checks, rate limits, action audits and revocation flows make adaptive low-risk execution safe? Keep existing execution authority boundaries; no inference-based grants.

### ADR-008 — Capability-based evidence discovery and graceful degradation

**Status.** Proposed for [Milestone 1A](../roadmap.md#milestone-1a--adaptive-household-intelligence). The adaptive product principle is approved. Capability mapping, eligibility rules and representations require implementation design review.

**Capability and evidence.** Start with the existing [observation catalogue and metadata](../architecture.md) and [policy resolver](../entity-policy.md). Map validated domain and device-class definitions, units, registry scope and source metadata to explicitly supported meanings. Track whether the household has a permitted source separately from whether a particular reading is usable. Record the source reference, scope, freshness basis and applicable time limits. Keep reporting activity, state changes and physical measurement time distinct. Future permitted sources can enrich existing situations once their semantics, scope, provenance and validation are explicit.

**Source selection and failure handling.** Multiple sources can support an understood capability when their meanings, units, scope and timing are compatible with the claim. Define how to handle ambiguity or disagreement before substituting or combining sources. For example, an indoor lux sensor cannot be replaced by outdoor daylight, and motion does not establish occupancy. Never silently pick favourable readings. Unsupported, missing, disabled, unavailable, stale, invalid, conflicting and ambiguous sources leave affected evidence unavailable or uncertain. Use deterministic policy with deny precedence before projecting discovery or diagnostics to the model or user. Denied entities must remain undisclosed, including through counts or reasons that would reveal them.

**Situation and claim eligibility.** Evaluate required and optional evidence deterministically within a situation's scope. Establish eligibility for the assessment, then for individual claims and recommendations. For example, usable indoor temperature can support a scoped report, while a trend needs history and an outdoor comparison needs compatible outdoor data. Missing humidity blocks humidity claims. A separate lighting assessment can still proceed. Describe partial room coverage explicitly and distinguish insufficient visibility from no noteworthy findings in assessed areas. With no eligible situations, report the coverage limitation where relevant and skip the model.

**Model boundary and evaluation.** Supply only bounded, relevant, permitted evidence with compact provenance references. Independently validate each proposed claim and its supporting references against the applicable rules after inference. Deterministic code retains control over source trust, freshness, required evidence, policy, consent, routing and execution authority. Evaluate sparse, rich, conflicting and partially observed households using sanitised and synthetic cases, including source loss, denied sources, no eligible situations, false positives and enrichment when evidence is added.

**Review questions.** Decide the smallest useful capability and claim representations, source conflict rules and coverage reporting for the first vertical slice. Reuse current types and checks where practical and review the handoff to [ADR-003](#adr-003--situation-detection-and-efficient-local-inference-before-milestone-1a). Keep discovery bounded to supported semantics and keep raw inventories outside model context. Defer generic entity interpretation, plugin infrastructure, knowledge graphs, vector stores, embeddings, dynamic code generation and additional agents. Evaluate the slice on small local models and constrained hardware before generalising it.

## Documentation governance

- `docs/vision.md` is the durable **product goal** and guardrails.
- `docs/roadmap.md` is the changeable **delivery plan**, with current status and acceptance gates.
- `docs/adr/` records **technical trade-offs and reversal/removal criteria**.
- `AGENTS.md` tells coding assistants to read these documents and protect the invariants; it must be updated after vision/roadmap approval, not before.
- `.codex/checkpoint.md` is a private, local **development state**, not the canonical product vision.
- Neither chat memory nor inferred user preferences supersedes the agreed repository documents.
