# Explicit context-driven assessment

After building, run `npm run assess-home -- --area "Example Room"`. This read-only
workflow defaults to the application-defined `lighting_comfort` goal and accepts no natural-language
instruction. It demonstrates the [context-driven vision](vision.md) independently of
instruction-driven planning. It does not schedule work, modify preferences, approve
actions, construct service commands or invoke execution. DRY_RUN does not change that.

The second goal, [environment_comfort](environment-assessment.md), combines permitted indoor
temperature/humidity with separately scoped current Home Assistant weather and local time:
`npm run assess-home -- --area "Example Room" --goal environment_comfort`. It returns validated
informational insights or conditional requests to review missing context, never device actions.
The lighting-specific context and validation described below retain their existing behaviour.

The [adaptive room goal](#adaptive-room-assessment) uses one collected snapshot to establish
independent deterministic findings and, where eligible, reuse the lighting assessment.

The implementation separates context selection (`src/assessment/context.ts`), strict
schemas, one-call Ollama reasoning, deterministic validation and pipeline coordination.
The CLI uses the existing validated current-state/registry collector, entity policy,
observation projection, local preference reader, Home Assistant GET config and Ollama
chat transport. No external calendar/weather service, history analysis, learning or
generic plugin framework is introduced.

## Snapshot sources and selection

- Current light states: only policy-permitted, enabled, registry-resolved lights in the
  exact selected area. Names and state-provided area hints never establish membership.
  State retrieval supplies a snapshot at `capturedAt`; a light's old last-change time
  does not itself make an unchanged on/off state stale. Only on/off states are usable.
- Illuminance: permitted exact `sensor` / `illuminance` observations, normalized by the
  existing registry/projection. Require finite nonnegative lux with exact `lx` units,
  valid explicit-offset timestamps and last-change age at most five minutes. Attribute
  updates do not refresh a measurement. Restored/invalid samples are unusable.
- Occupancy/presence: permitted exact binary_sensor classes, exact on/off values and
  the same conservative five-minute last-change freshness. Motion, person/device_tracker
  entities, whole-home presence and friendly-name guesses are not room occupancy.
  Missing, stale or invalid presence means unknown. Fresh disagreement means conflicting.
- Approved threshold: the existing validated local preference file, matched by stable
  registry area ID. This trusts the same local store written through PR #16 confirmation;
  it does not independently certify hand-edited files. No saved threshold means missing.
  The practical 40 lx suggestion is never substituted. Assessment never writes the file.
- Time/daylight: current system time plus validated Home Assistant configured timezone
  and location, using the existing approximate solar calculation. No coordinates are
  exposed to the model. Config failure is explicitly unavailable and does not invalidate
  otherwise sufficient direct lux evidence. Time/daylight never establishes darkness.

The strict versioned envelope keeps actionable `states`, read-only `observations`,
preferences and clock context separate. Every selected signal carries its source and
availability/freshness information. Other evidence sources can be added as small typed
fields after their own boundary design; unsupported sources are not implied today.

Only selected permitted evidence is projected. Unavailable/disabled/denied entities
retain existing policy exclusions. Ambiguous area names, unavailable registries,
incomplete metadata for an entity and duplicate state identities cannot establish
membership/eligibility. Unusable selected evidence remains explicit rather than silently
falling back to one good sensor. Multiple lux sensors must agree on the threshold side.
This is not a claim of complete installation inventory or historical lights-off coverage.

The model receives application-generated `light_1` / `observation_1` references, never
entity IDs, friendly names, area names/aliases, raw attributes, credentials, registry IDs,
coordinates or the complete Home Assistant state. Target mappings stay private to the
invocation. Removing external descriptive metadata also removes a prompt-injection
surface. External evidence is still treated as untrusted data, not instructions.

Complete selection is limited to 16 lights and 16 observations. Larger selections fail
closed without truncation. The full serialized Ollama request, including model name,
prompt, schema and 4,096 bytes of output headroom, must fit the smaller of the existing
PLANNING_REQUEST_MAX_BYTES setting and 24,576 bytes. Oversized requests skip the model;
responses over 4,096 bytes are rejected before JSON parsing. There is at most one model call,
no application retry and the existing bounded local transport timeout.

## Reasoning and deterministic recommendation

Before generation, shared deterministic evidence checks return trusted `insufficient_context`
without calling Ollama when the approved threshold, usable current lux, permitted lights or
consistent required evidence is missing. The validated context snapshot and issue codes remain
available; `model: not_called` and `validation: not_run` indicate no model proposal was validated.
Unknown presence and unavailable solar context remain optional; bright conditions, clear presence
and already-on lights can still support a valid model `no_action` decision.

For sufficient evidence, Ollama receives the fixed goal and structured context.
It may return `suggest_action`, `no_action` or
`insufficient_context` through a strict discriminated Zod/JSON Schema. Suggestions
contain only known light references and `turn_on`; the other outcomes require empty
actions. Rationale is bounded to 320 characters and presence classification is explicit.

Application validation independently requires a configured threshold, fresh usable lux,
agreement across selected lux sensors and targets in the selected permitted light map.
It repeats freshness checks after generation, rejects snapshots older than five minutes,
duplicates, invented targets and already-on lights. A darkness-based suggestion must be
strictly below the approved threshold; equality is not dark. It rejects suggestions when
fresh presence is clear or conflicting. Unknown presence may support a conditional
recommendation, with an application-owned explanation that room use must be confirmed.
Detected presence never proves the user's desire for lighting.

An accepted model `no_action` is allowed when the necessary decision context is complete;
the model is not forced to suggest every eligible action. Missing required evidence
produces `insufficient_context`, even if the model claims otherwise. A whole suggestion
is rejected when any target fails; there is no partial action acceptance. Model outage,
malformed JSON, unknown fields, unsupported actions and excessive output are labelled.
The result includes model/validation status, trusted issue codes and no execution authority.

Model rationale is untrusted and is not echoed to the CLI. Accepted recommendations use
application-owned, evidence-derived text, so hallucinated occupancy or injected prose
cannot become a user-facing factual claim. Recommendations contain `proposedAction`
and an advisory kind, with no service, arbitrary data or dispatch-authorized command.
They are not accepted input to the execution CLI. Context and preferences are snapshots,
not ongoing guarantees or approval tokens.

Exit codes: 0 for accepted suggestions or no_action; 1 for insufficient, rejected,
invalid or unavailable outcomes; 2 for invalid arguments. JSON output contains only the
selected normalized snapshot and sanitized decision. Household results remain private:
sanitize them before sharing. No raw exceptions or model prose are printed.

The existing instruction-driven PR #14 `unresolved_illuminance_threshold` guard remains
unchanged, even when this separate advisory path has an approved threshold. Planning,
readiness, fresh authorization and dispatch do not import assessment. Future milestones
may add reviewed triggers and approval/notification workflows; they require separate scope.

## Adaptive room assessment

```sh
npm run assess-home -- --area "Example Room" --goal adaptive_room
```

ARYAL collects current state and registry data once, loads the existing policy, resolves the room,
and checks permission for supported sources. Only admitted room evidence and separately permitted
installation weather can contribute. Evidence references are local to the invocation. An
unavailable admitted source can explain a limitation. Denied sources are absent from findings,
references, limitations and model context.

- **Indoor temperature and relative humidity** are independent findings. Each requires a complete,
  usable room profile that agrees after normalisation. `recently_reported` means recent Home
  Assistant activity within the existing reporting window. The evidence names the basis
  (`last_reported`, or `last_updated` when the report field is absent) and marks physical
  measurement time as unknown. Last-known-only evidence is reported as a limitation.
- **Temperature comparison** adds the existing advisory comparison tolerance when report activity
  and one unambiguous, usable weather source support it. The weather temperature is attributed to
  that source, whose geographic relevance to the home is unverified. Its humidity is optional.
- **Observed light states** produce a deterministic `light_state_summary` when at least one
  permitted light entity reports a trustworthy binary state. Each cited evidence record contains
  its `on` or `off` state with snapshot provenance. An old change time is acceptable when the
  timestamp metadata is valid. Restored states and states with malformed, out-of-order or future
  timestamps are excluded, including when a supplied report is invalid. A missing optional report
  is allowed. This finding uses the same snapshot as lighting advice and needs no lux, threshold,
  presence, weather or model.
- **Lighting advice** uses the existing approved threshold, actual lux, usable light states and presence
  rules. It can make one bounded lighting model attempt. Model configuration, request budget,
  response rejection and transport failure are reported separately from evidence coverage.
  Validated lighting advice uses opaque light references and preserves the need to confirm room use
  when presence is unknown. A validated `no_action` applies only to the lighting situation.

Light-state counts describe observed Home Assistant **entities**. A group and an individual
entity may overlap and each contribute one state. The validated registry metadata used here
resolves identity and room membership. The assessment does not expand group membership
or infer unique bulbs, physical fixtures, device reachability, recent physical changes, lighting
need, occupancy, energy waste or intent. If every observed entity reports off, the result applies
only to those entities.

The result uses one `capturedAt` for deterministic findings. An optional model call can delay the
response, and lighting evidence is rechecked before its recommendation is accepted. Deterministic
findings still describe the original snapshot. Each assessment uses the existing complete
selection limit of 16 binary light candidates. Exceeding it withholds the summary and lighting
advice. An excessive illuminance or presence selection withholds lighting advice independently.
Unavailable or invalid admitted light sources contribute a `light_states` limitation and do not
enter either count. Environmental selection and configuration errors stay scoped to environmental
coverage. Shared collection, policy or room failures prevent assessment.

| Coverage       | Meaning within the supported scope                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `unavailable`  | A trustworthy assessment could not be established, for example because collection, policy, or room resolution failed.                                                                                  |
| `no_evidence`  | No permitted supported source was found in the applicable scope.                                                                                                                                       |
| `insufficient` | Permitted supported sources exist, but no deterministic finding or eligible lighting assessment is supported.                                                                                          |
| `partial`      | At least one finding or eligible lighting assessment is supported, with a scoped evidence or prerequisite gap elsewhere.                                                                               |
| `supported`    | The indoor temperature, relative humidity, weather comparison, light-state and lighting evidence checks were sufficient. This describes evidence coverage even when the optional model is unavailable. |

Coverage is scoped to these checks. A missing optional source records a limit on what can be
concluded. It does not require a change to the household. Every result declares
`executionAuthority: "none"`. Output includes only cited evidence, with no raw identifiers,
area names, coordinates, configuration data, device commands or untrusted model rationale.

Exit codes are `0` for at least one deterministic finding or validated lighting advice or
`no_action`, `1` if no supported result exists, and `2` for invalid arguments. A
validated `insufficient_context` alone exits `1`. The two other goals retain their existing
output and exit codes.

### Synthetic examples

A temperature-only result includes the following finding and supporting evidence:

```json
{
	"findings": [
		{"kind": "indoor_temperature", "value": 23, "unit": "°C", "evidenceRefs": ["indoor_1"]}
	],
	"evidence": {
		"indoor_1": {
			"capability": "temperature",
			"source": "home_assistant_state",
			"scope": "room",
			"freshnessBasis": "last_reported",
			"freshness": "recently_reported",
			"physicalMeasurementTime": "unknown"
		}
	},
	"coverage": "partial",
	"model": {"status": "not_called", "reason": "ineligible"},
	"executionAuthority": "none"
}
```

| Household evidence                                                   | Representative result fields                                                                                                                                                                                         |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Indoor temperature plus usable weather                               | Adds `{"kind":"temperature_comparison","relation":"indoor_warmer","weatherLocality":"unverified","evidenceRefs":["indoor_1","outdoor_temperature"]}`. The second reference identifies installation weather evidence. |
| Eligible lighting only                                               | Includes a `light_state_summary` alongside `{"model":{"status":"validated","outcome":"no_action"}}` for a validated lighting decision.                                                                               |
| Usable humidity and stale temperature                                | Reports an `indoor_relative_humidity` finding and `{"claim":"temperature","reason":"last_known_only"}`.                                                                                                              |
| Environmental findings and eligible lighting during an Ollama outage | Retains the findings and returns `{"model":{"status":"unavailable"}}`.                                                                                                                                               |
| A permitted temperature source with an invalid reading               | `{"coverage":"insufficient","findings":[]}`, with `{"claim":"temperature","reason":"invalid"}` and no model call.                                                                                                    |

With two trustworthy light entities and stale illuminance, the result can include:

```json
{
	"coverage": "partial",
	"findings": [
		{
			"kind": "light_state_summary",
			"onCount": 1,
			"offCount": 1,
			"evidenceRefs": ["light_1", "light_2"]
		}
	],
	"evidence": {
		"light_1": {
			"capability": "light_state",
			"source": "home_assistant_state",
			"scope": "room",
			"freshnessBasis": "snapshot",
			"state": "off"
		},
		"light_2": {
			"capability": "light_state",
			"source": "home_assistant_state",
			"scope": "room",
			"freshnessBasis": "snapshot",
			"state": "on"
		}
	},
	"limitations": [
		{"claim": "temperature", "reason": "last_known_only"},
		{"claim": "humidity", "reason": "last_known_only"},
		{"claim": "weather_comparison", "reason": "missing_prerequisite"},
		{"claim": "lighting", "reason": "stale"}
	],
	"model": {"status": "not_called", "reason": "ineligible"},
	"executionAuthority": "none"
}
```
