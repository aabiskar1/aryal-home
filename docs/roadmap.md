# ARYAL — Development Roadmap

This roadmap records the approved delivery priorities. Milestones are gated by evidence and working user experience.

## Current baseline (verified against GitHub, 20 December 2026)

- `main` includes the explicitly invoked, read-only `lighting_comfort` assessment, local Ollama structured reasoning, deterministic entity policy and relevance selection, Home Assistant data/metadata audit, advisory lighting history and threshold utilities, and separate, deliberately invoked light/switch execution.
- [PR #18](https://github.com/aabiskar1/aryal-home/pull/18) is open and unmerged at `fa06e67`. Its branch adds `environment_comfort` with source-specific freshness and strict factual validation. Preflight requires usable current weather and at least one usable indoor temperature or humidity profile. It reports 1,609 passing tests across 49 files, with positive cases using controlled model responses.
- PR #18 reports a read-only live trial that returned `insufficient_context` and skipped inference with last-known indoor evidence and no permitted selected weather source. A separate REST/template observation identified a possible source limitation documented in [ADR-001](adr/README.md#adr-001--trustworthy-home-assistant-reporting-timestamps). The timestamp workaround remains a proposal.
- The adaptive situation engine, proactive briefings and notifications, Home Assistant insight feed and feedback, confirmation-led pattern learning, and approved autonomous behaviours are planned.

## Milestone 0 — Stabilise existing assessment foundations

Review and validate PR #18 as a read-only advisory assessment.

- Preserve evidence integrity and provenance. Validate timestamp syntax, ordering and bounds. Keep indoor reporting and weather update windows independently configurable and retain their distinct meanings. Recent reporting activity cannot certify physical measurement age. Retain independent lighting and presence freshness rules.
- Review policy and deny precedence, permitted-source selection, complete-request bounds, redaction and deterministic preflight and post-model checks. Verify truthful insufficient-context outcomes, `executionAuthority: none` and zero device-control requests.
- Require targeted and full regression validation. Demonstrate useful positive environmental behaviour with controlled tests using trustworthy evidence. Cover missing, stale, invalid and contradictory inputs, including cases that skip inference and cases rejected after generation.
- Use read-only live validation to check source behaviour, negative/stale scenarios and privacy. A positive live result is valuable when permitted evidence supports it. A documented, reproducible source limitation with verified safe `insufficient_context` may satisfy the affected live scenario, subject to review. Preserve policy and validation when reproducing it.
- Treat additional timestamp retrieval as a separate improvement. Reconsider it if repeated evidence shows material loss of useful supported assessments and the discrepancy still reproduces on supported Home Assistant versions. Check available upstream fixes and weigh privacy, request overhead, snapshot consistency and maintenance costs. Require a verified removal strategy for any adopted workaround. See [ADR-001](adr/README.md#adr-001--trustworthy-home-assistant-reporting-timestamps).

**Exit** requires review of PR #18, controlled positive validation, targeted and full regressions, and adequate live validation including review of any documented source limitation. Record the evidence before declaring this milestone complete or making a merge decision. Milestone 1A design can begin during review, independently of any decision to pursue the workaround or repeat the affected live scenario.

## Milestone 1 — First Home Intelligence product demonstration (A + C + D)

The first major product milestone combines adaptive situational intelligence with proactive Home Assistant delivery. The three product scenarios describe what the release should demonstrate across households.

- **A — Environmental comfort.** Report or interpret supported indoor conditions and make conditional comparisons where the corresponding indoor, outdoor and other evidence is usable.
- **C — Lighting and room activity.** Combine light state, indoor illuminance, approved preferences and usable activity context where relevant. Evaluate the usefulness of each recommendation.
- **D — Whole-home overview.** Prioritise noteworthy validated situations across rooms and categories. Communicate which areas and topics the assessment covered.

### Milestone 1A — Adaptive household intelligence

Deliver the following slices incrementally. Keep each slice grounded in A, C or D and reuse the smallest existing components that meet its needs. The sequence lets design and evaluation progress without committing to a generic framework or a fixed number of PRs.

#### A. Capability discovery and evidence availability

- Identify supported semantic capabilities from permitted entities. Reuse the [observation definitions and registry metadata](architecture.md), [entity policy](entity-policy.md), source metadata and evidence validation.
- Track whether a permitted capability has a source and whether its evidence is usable for a specific purpose. Preserve provenance, scope and freshness. Accept multiple potential sources for an understood capability only with validated semantics and explicit handling of ambiguity and disagreement.
- Handle unsupported, missing, disabled, unavailable, stale, contradictory and ambiguous sources safely. Keep policy-denied information out of capability discovery outputs to both the model and the user, including diagnostics.

#### B. Situation eligibility and partial evidence

- Define the required and optional evidence for each situation and for individual claims and recommendations. A broad assessment can remain eligible while specific conclusions are unavailable. Use optional evidence to enrich supported conclusions and keep unsupported ones out.
- Screen situations deterministically within their scope. Keep independently eligible situations running when another lacks evidence. Skip inference when no permitted supported capabilities or eligible situations remain, and explain insufficient visibility. Avoid a household-wide readiness flag.
- Review a compact typed situation candidate with scope, relevant source references, evidence status, timing and reason for assessment. Bound the complete local model request and independently validate structured `insight | recommendation | no_action | insufficient_context` outputs. Advisory results carry no executable commands. See [ADR-003](adr/README.md#adr-003--situation-detection-and-efficient-local-inference-before-milestone-1a) and [ADR-008](adr/README.md#adr-008--capability-based-evidence-discovery-and-graceful-degradation).

#### C. Adaptive environmental and lighting intelligence

- Extend the explicit assessment foundations where appropriate. Demonstrate different useful outputs for different evidence combinations with strict factual validation at each level.
- Report indoor temperature as current only when provenance and freshness support it. Require suitable history for a trend and usable outdoor evidence for an outdoor comparison or conditional cooling opportunity. Use humidity where it is relevant and withhold humidity claims when unavailable. Keep reporting time, change time and physical measurement time distinct.
- Keep independently supported lighting conclusions available when temperature or occupancy evidence is missing. Require indoor evidence for brightness claims. Light state alone cannot establish lighting need, and daylight cannot substitute for indoor lux. Motion and silence cannot establish whether a room is occupied or empty.

#### D. Cross-room and whole-home prioritisation

- Combine eligible, validated findings across rooms and categories. Prioritise meaningful, relevant and trustworthy findings in a concise overview, without exposing raw entity inventories.
- Describe partial room or category coverage. Distinguish no noteworthy findings within observed information from insufficient visibility. A quiet overview cannot establish that the entire home is fine.

#### E. Multi-household evaluation

- Use sanitised and synthetic fixtures representing different household configurations, including no supported permitted capability, single-source setups and richer mixed setups. Remove individual sources to verify that only dependent conclusions are lost.
- Evaluate usefulness, factual correctness, unnecessary inference, missing evidence handling and false positives. Show how additional supported evidence enriches existing intelligence without household-specific code.

**Milestone 1A exit** requires at least one defensible cross-source insight for each of A, C and D under supporting evidence, along with tested partial, no-action and insufficient-context outcomes. Show which evidence supported each finding and which gaps limited the assessment.

### Milestone 1B — Proactivity and Home Assistant-native user experience

- Provide a bounded **scheduled briefing** and a bounded **event-driven assessment** path that deliver only eligible, validated findings across different household capabilities. Preserve partial-coverage limitations and apply rate limits, deduplication, cooldowns, quiet hours and observable failure handling.
- Build a minimal Home Assistant integration surface for **insight feed, status, configuration and feedback**. Home Assistant is the only planned UI; no ARYAL-hosted standalone dashboard.
- Use Home Assistant notifications with **per-category explicit destination allowlists**. No recipients by default, no broad broadcasting, no new-device auto-enrolment, and no silent fallback to different recipients.
- Apply deterministic notification eligibility and routing after validated insight generation; the model never sets destination addresses.
- Separate dashboard-visible insights from interruption-worthy notifications; honour schedule, quiet hours, sensitivity and suppression settings.
- Allow feedback `useful`, `not useful`, `incorrect`; store locally for evaluation, **not** as implicit preference or action permission.
- Start with the user connecting an **existing local Ollama** instance. Keep engine local and small-model friendly.
- Provide essential everyday controls within Home Assistant, aiming to minimise CLI configuration, without prematurely building a general installer or complex standalone UI.

**Milestone 1B exit:** A meaningful situation is noticed without a manual CLI request, shown in Home Assistant, optionally pushed to only the chosen destination(s), and can be marked useful/incorrect. Repeated non-events do not flood the user or model. No autonomous device execution.

### Milestone 1 acceptance gate

- A, C and D demonstrated end-to-end across representative household configurations, with supporting, missing and conflicting evidence tested for each.
- At least one scheduled and one event-triggered path demonstrated, with no-action and duplicate suppression.
- Insight history and feedback accessible inside Home Assistant.
- Device-category permissions independently tested, including no configured device and a newly discovered device.
- Full safety regression suite, privacy checks and bounded local model benchmarks pass.
- Review examples for factual accuracy, situational relevance and actual usefulness before declaring the milestone complete.

## Milestone 2 — Confirmation-led learning and personalisation

**Outcome:** ARYAL finds possible household routines and asks before treating them as preferences.

- Collect only permissioned, appropriately retained history; distinguish direct observations from inferred routines.
- Propose candidate patterns with evidence coverage and uncertainty; ask for user confirmation via Home Assistant.
- Store confirmed preferences separately from tentative patterns and separately from action permissions.
- Provide review/edit/forget controls; do not silently activate inferred thresholds or automations.
- Validate with cases that look regular but are misleading, including conflicting behaviour and sparse history.

**Exit:** A user can inspect, accept, reject, edit or remove a proposed pattern. Rejection prevents treating it as established fact.

## Milestone 3 — Explicitly opted-in low-risk autonomy

**Outcome:** ARYAL may choose _when_ to exercise a specific approved capability, never _what it may authorise_.

- Define narrowly scoped low-risk capability grants, allowed devices/actions, contextual preconditions, time bounds and revocation.
- Introduce approval for newly proposed behaviours; no grant from an insight, learned pattern or model suggestion alone.
- Revalidate source evidence and policy immediately before dispatch; use existing hardened execution foundations only where applicable.
- Provide preview/audit/disable controls through Home Assistant. Critical infrastructure, locks and other restricted actions remain out of scope.

**Exit:** Demonstrated automatic execution is bounded, observable, reversible where appropriate, and rejects changed or missing conditions. Revocation takes effect before the next action.

## Milestone 4 — Broader personal intelligence and optional integrations

- **Calendar + tomorrow briefing:** Match explicit events to relevant weather and approved routines; suggest preparation without guessing personal plans.
- **Transport later:** Optional external journey APIs, real departure information and service disruptions; verify source freshness, route identity and user opt-in.
- **Energy intelligence later:** Device usage, tariffs and saving sessions as optional, separately validated sources; no automatic switching without later approved capabilities.
- **Assisted model setup:** Explore a Home Assistant-managed local Ollama/model experience without requiring it for installations with existing servers.
- **Continuous adaptive learning (later):** Maintain tentative patterns automatically and recognise drift, but require approval for changes to confirmed preferences or action authority.

**Exit:** Each added source increases useful contextual understanding without requiring a new standalone application or bypassing the same evidence/safety architecture.

## Work explicitly deferred

- A separate ARYAL web dashboard (not planned; only reconsider for clear compelling benefit).
- Unrestricted autonomous home control, cloud LLM dependencies or unsupervised action authority.
- A generic integration/plugin framework, knowledge graph or vector database without a concrete proven need.
- Learning user preferences solely from low-quality provenance signals.
- Background polling of every sensor or calling Ollama on every change.
- Full transport, calendar, energy, managed Ollama and continuous adaptive learning in the first Home Intelligence release.

## Evaluation, scope control and review

Every feature/PR should answer: Which user situation does it improve? What evidence is required? What happens when evidence is missing? Why is a small model useful? What deterministic checks remain authoritative? How will a real user judge the result? How does it affect notifications, privacy and performance?

Do not equate a growing test count or number of sensors with product intelligence. Establish measurable baselines for factual accuracy, false positives, user usefulness, model calls per day, latency, memory use and notification volume using real pilot trials and test fixtures. Declare milestone success only after a real Home Assistant demonstration.

**Next work item.** Review PR #18 against the Milestone 0 evidence and safety gates and document the reproducible live limitations. In parallel, review ADR-008 with ADR-003 and design the first Milestone 1A vertical slice around existing typed, policy-permitted observations. Use sparse and richer fixtures to define a supported single-source finding, its enrichment with optional evidence and an independent lighting case when environmental evidence is unavailable.
