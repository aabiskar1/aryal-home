# Multi-source environmental assessment

After building, run:

```sh
npm run assess-home -- --area "Example Room" --goal environment_comfort
```

The default goal remains `lighting_comfort`. Environmental assessment uses the same
explicit invocation, validated collection, policy resolver, compact context, bounded
Ollama transport, preflight and post-model validation pattern. It adds no command parser,
provider framework, external weather client, forecast request, monitoring or control path.
See the [vision](vision.md) and [assessment foundation](assessment.md).

## Selected sources

Indoor `sensor` temperature/humidity and `binary_sensor` occupancy/presence require exact
registry-backed membership in the requested area and explicit allow/deny policy permission.
Names and state area hints do not establish membership. Disabled or incomplete metadata
is ineligible. Unknown/unavailable values from explicitly permitted read-only sources
are retained only as availability diagnostics, with null values. Shared room preparation applies
the existing selector resolver to an availability-only view. Deny selectors and metadata
exclusions remain authoritative. Evidence projections receive the original state values, and
lighting still excludes unknown or unavailable states from its evidence. The availability view
never enters planning or execution.

Current weather comes only from existing Home Assistant `weather` entity states. It is
installation-level context, even if a registry happens to assign the entity to a room.
Installation scope describes where ARYAL uses the source. Its geographic relevance to
conditions outside the home remains unverified. The `outdoorWeather` field and
`outdoor_temperature` and `outdoor_humidity` references denote readings from that source.
Weather needs its own explicit policy permission; allowing room sensors or lights does
not implicitly allow weather. Exactly one eligible, permitted weather source must exist.
Multiple permitted sources are labelled `multiple_sources`, even when their current values
agree. ARYAL never silently selects a preferred provider or mixes their attributes.
No permitted source yields `missing_or_not_permitted`; it does not imply weather availability.

Only the documented [current conditions and attributes](https://www.home-assistant.io/integrations/weather/#state-and-state-attributes)
are projected: condition, temperature with an explicit supported unit, and relative humidity
in Home Assistant's documented percent units. Optional attributes can be missing or invalid
without inventing replacements. Unknown/unavailable conditions, invalid timestamps, restored
state and unrecognized condition strings cannot establish current weather. Forecasts, names,
coordinates, attribution text, raw attributes, entity IDs and registry IDs never reach Ollama.

If configuration is needed, review `config/entity-policy.json` locally. Add allow selectors
only for the intended indoor observations and one intended current weather entity, for example
`{"entityId":"weather.example_current"}`. Existing deny selectors still override this grant.
If a broad weather grant selects several sources, narrow the grant or explicitly deny unwanted
sources after reviewing them. ARYAL never modifies policy automatically. Weather exposure grants
no supported control action or Home Assistant service permission.

## Values, availability and freshness

Indoor numeric normalization reuses the observation catalogue/projection. Temperature accepts
exact `°C`, `°F` or `K`, converts to Celsius and retains the original unit. Humidity requires
`%` and a value in 0–100. Temperatures below absolute zero and non-finite/non-decimal values
are invalid. Weather attributes must be actual finite numbers, not numeric strings.
Canonical temperatures round to six decimal places for stable cross-unit comparisons.

Home Assistant distinguishes [state changes, updates and reports](https://www.home-assistant.io/docs/configuration/state_object/):
`last_changed` records a value change, `last_updated` a state or attribute update, and optional
`last_reported` records state reporting activity even when values remain unchanged. The shared
state reader validates the response shape and preserves timestamp values for consumers to check.
Environmental assessment validates timezone-qualified syntax, change ≤ update ≤ report when
provided, and future-time bounds for selected sources. A timestamp fault makes the affected
evidence unusable while independent sources remain assessable. Only a genuinely absent
`last_reported` permits the update-time fallback. A malformed supplied report blocks that evidence.
None of these timestamps establishes when a device physically measured its environment.
Collection time, online status and battery level cannot establish measurement freshness either.

Indoor numeric observations distinguish value availability from reporting recency:

- `recently_reported`: a valid value/unit and recent Home Assistant activity. Use `last_reported`
  when supplied; otherwise explicitly label the `last_updated` fallback. The default maximum
  activity age is 900 seconds (15 minutes).
- `last_known_unverified`: a valid value remains visible, but activity is too old to support a
  current advisory comparison. It is uncertain last-known context, never verified current data.
- `unavailable_or_invalid`: unavailable, restored, malformed or invalid values/units/timestamps
  have null values and cannot support comparisons.

All indoor observations explicitly retain `physical_measurement_time_unknown`, including recent
reports. These are activity-based advisory comparisons of reported values, never a guarantee of
current physical conditions. An unchanged value can be recently reported even after days without
a change; a recent report can also contain a cached value.

Weather independently uses `last_updated`, with a default maximum age of 1800 seconds (30 minutes).
A condition can remain unchanged while attributes update. A recent unchanged `last_reported`
does not refresh old weather attributes. Weather retains `provider_measurement_time_unknown`;
Home Assistant activity does not prove a new provider measurement.

The two defaults are application policy for low-risk, explicitly invoked advice: a shorter indoor
activity window and a separate, longer weather update allowance. They are not verified device or
provider reporting intervals, physical validity guarantees, or claims about any integration's
firmware. Configure them locally with `ENVIRONMENT_INDOOR_REPORT_MAX_AGE_SECONDS` and
`ENVIRONMENT_WEATHER_UPDATE_MAX_AGE_SECONDS` (integer seconds, 1–86400). Invalid configuration
fails closed for environmental assessment. The effective policy is included in the compact
snapshot. Increasing a window never establishes physical measurement freshness. Presence and
lighting retain their existing five-minute rules; the assessment snapshot itself also retains
its five-minute age limit.

Each source carries provenance, scope, availability, timestamps and its freshness basis.
Missing, unavailable and invalid observations are not numbers. Last-known numeric values remain
labelled and cannot support current claims or evidence references. Different canonical values
among usable selected indoor sensors of the same numeric class make that profile conflicting; there
is no averaging or arbitrary subset selection. A different usable profile can still support an
insight: temperature-only and humidity-only evidence are supported, while a claim cannot cite a
conflicting, last-known or otherwise unusable profile. No profile is silently reduced to a favorable
subset when one of its selected sensors is unusable. Missing/stale
presence stays unknown; presence conflicts stay explicit. Neither determines physical temperature
or humidity, and neither proves the user's intent.

The model receives separate indoor observations, installation weather, configured local time,
unknown environmental preferences and an empty actionable `states` list. Local time/approximate
solar context reuse Home Assistant configuration and the system clock; failure is explicit and
optional. Time and weather words never substitute for measurements. Environmental assessment
does not read or interpret the lighting preference file as a comfort preference.

## Reasoning and independent checks

Preflight skips Ollama when the snapshot is unusable, weather condition is not current/unambiguous,
or neither indoor temperature nor humidity has recently reported usable evidence. Both last-known
profiles preserve values and diagnostics but skip inference. A numeric weather attribute is
required only for a claim comparing that quantity. Valid indoor evidence plus current weather can
still justify asking for comfort preferences even when optional weather attributes are missing.
Unknown preferences and missing presence do not block informational comparisons.

Strict model output supports `insight`, `recommend_review`, `no_action` or `insufficient_context`.
Insights/reviews use bounded categories, weather condition, relative temperature/humidity claims,
explicit presence and references to supporting normalized evidence. They cannot represent device
actions, services, forecasts, window/heating states or comfort thresholds. Rationale is bounded to
320 characters and never echoed as factual proof.

Application validation recomputes freshness and profile consistency after generation. It checks
every reference, complete supporting profile, weather condition and claimed comparison. It rejects
duplicate, invented, stale or conflicting references and contradictory categories. The labelled
comparison tolerances are 0.5 °C for similar temperatures and one percentage point for similar
relative humidity. These are advisory comparison heuristics, not user preferences or universal
comfort limits. Relative humidity alone cannot establish absolute moisture or a ventilation benefit.

Informational comparisons attribute weather values to the selected source. Ventilation review
requires a reported indoor temperature higher than that source's reading and a reported sunny,
clear-night, cloudy or partlycloudy condition. Other conditions may support a weather caution.
Similar readings cannot support a cooling review. Both categories condition any outdoor
implication on the source representing conditions outside the home and list `weather_locality`
as a prerequisite, alongside window safety, outdoor air quality, preferences and intent.
Freshness and source permission cannot establish locality or safe ventilation. Results remain
informational or requests to review context, with no device actions.

Accepted output uses application-owned explanations and checked relationships between reported
values, explicitly stating that physical measurement ages remain unknown, rather than model
prose. Every outcome has `executionAuthority: none` and no executable recommendations. Unknown
preferences do not prevent an insight, but interpreting conditions as comfortable/uncomfortable
requires a later explicit preference design. No preference storage or automatic approval is added.

The existing 16-observation complete-selection cap, 24,576-byte maximum full request including
4,096 bytes of response headroom, response limit, transport timeout and one-call maximum remain.
Requests never silently trim evidence. No model retries or extra inference calls are introduced.
Output remains private household data: sanitize it before sharing. Existing lighting comparisons,
readiness, authorization, dispatch, DRY_RUN and the instruction-driven illuminance guard are unchanged.

A future integration may supply independently documented measurement timestamps or reporting
guarantees. Such evidence would need its own validated provenance and semantics; it must not
silently reinterpret Home Assistant activity timestamps as physical measurements. No provider
specific reporting assumptions or confidence scores are introduced here.
