import {ZodError} from 'zod';
import type {AuditData} from '../audit/collection.js';
import type {LearningLocation} from '../home-assistant/history-schemas.js';
import type {PreferenceSnapshot} from '../lighting-thresholds/preferences.js';
import type {OllamaChatTransport} from '../ollama/client.js';
import {
	clockFor,
	isAssessmentSnapshotCurrent,
	projectLightingContext,
	projectLightStates,
} from './context.js';
import {projectEnvironmentContext} from './environment-context.js';
import {
	environmentReportingPolicySchema,
	type EnvironmentReportingPolicy,
} from './environment-freshness.js';
import {evaluateEnvironmentEvidence, temperatureComparison} from './environment-validation.js';
import {assessContext} from './pipeline.js';
import {
	AssessmentSelectionLimitError,
	isUnavailableState,
	prepareAssessmentRoom,
	type PreparedAssessmentRoom,
} from './room.js';
import type {AssessmentContext} from './schemas.js';
import {evaluateAssessmentEvidence, type AssessmentIssue} from './validation.js';

type Reading =
	{kind: 'indoor_temperature'; unit: '°C'} | {kind: 'indoor_relative_humidity'; unit: '%'};
type Finding = (
	| (Reading & {value: number})
	| {kind: 'light_state_summary'; onCount: number; offCount: number}
	| {
			kind: 'temperature_comparison';
			relation: 'indoor_warmer' | 'indoor_cooler' | 'similar';
			weatherLocality: 'unverified';
	  }
) & {evidenceRefs: string[]};

type Evidence =
	| {
			capability: 'temperature' | 'relative_humidity';
			source: 'home_assistant_state';
			scope: 'room';
			freshnessBasis: 'last_reported' | 'last_updated';
			freshness: 'recently_reported';
			physicalMeasurementTime: 'unknown';
	  }
	| {
			capability: 'temperature';
			source: 'home_assistant_weather_state';
			scope: 'installation';
			freshnessBasis: 'last_updated';
			valueC: number;
			physicalMeasurementTime: 'unknown';
	  }
	| {
			capability: 'light_state';
			source: 'home_assistant_state';
			scope: 'room';
			freshnessBasis: 'snapshot';
			state: 'on' | 'off';
	  }
	| {
			capability: 'illuminance' | 'presence' | 'occupancy';
			source: 'home_assistant_state';
			scope: 'room';
			freshnessBasis: 'last_changed';
	  }
	| {capability: 'darkness_threshold'; source: 'approved_room_preference'; scope: 'room'};

type Claim =
	'room' | 'temperature' | 'humidity' | 'weather_comparison' | 'light_states' | 'lighting';
type LimitationReason =
	| 'no_permitted_source'
	| 'last_known_only'
	| 'stale'
	| 'invalid'
	| 'unavailable'
	| 'conflicting'
	| 'ambiguous'
	| 'missing_prerequisite'
	| 'selection_limit'
	| 'configuration_unavailable';
type Limitation = {claim: Claim; reason: LimitationReason};

type ModelResult =
	| {status: 'not_called'; reason: 'ineligible' | 'request_budget' | 'configuration_unavailable'}
	| {status: 'unavailable'}
	| {status: 'rejected'; reason: 'invalid_output' | 'unsupported_proposal' | 'evidence_expired'}
	| {status: 'validated'; outcome: 'lighting_advice' | 'no_action' | 'insufficient_context'};

type LightingAdvice = {lightRefs: string[]; evidenceRefs: string[]; confirmRoomUse: boolean};

type AdaptiveRoomResult = {
	scope: 'room';
	capturedAt?: string;
	coverage: 'unavailable' | 'no_evidence' | 'insufficient' | 'partial' | 'supported';
	findings: Finding[];
	evidence: Record<string, Evidence>;
	limitations: Limitation[];
	model: ModelResult;
	lightingAdvice?: LightingAdvice;
	executionAuthority: 'none';
};

type AssessmentInputs = {
	data: AuditData;
	area: string;
	capturedAt: number;
	now: () => number;
	read: () => Promise<PreferenceSnapshot>;
	location: () => Promise<LearningLocation>;
	reportingPolicy?: () => EnvironmentReportingPolicy;
	config: () => {model: string; maxRequestBytes: number};
	chat: OllamaChatTransport;
};

export const unavailableAdaptiveRoom = (): AdaptiveRoomResult => ({
	scope: 'room',
	coverage: 'unavailable',
	findings: [],
	evidence: {},
	limitations: [{claim: 'room', reason: 'unavailable'}],
	model: {status: 'not_called', reason: 'ineligible'},
	executionAuthority: 'none',
});

const addEnvironmentLimitations = (result: AdaptiveRoomResult, reason: LimitationReason): void => {
	for (const claim of ['temperature', 'humidity', 'weather_comparison'] as const) {
		result.limitations.push({claim, reason});
	}
};

const addEnvironmentFindings = (
	room: PreparedAssessmentRoom,
	input: AssessmentInputs,
	result: AdaptiveRoomResult,
): void => {
	// Presence is relevant to lighting only. Keep the complete numeric selection bound.
	const indoor = room.indoor.filter((entity) => entity.domain === 'sensor');
	if (indoor.length === 0 && room.weather.length === 0) {
		addEnvironmentLimitations(result, 'no_permitted_source');
		return;
	}

	let reportingPolicy: EnvironmentReportingPolicy | undefined;
	try {
		reportingPolicy = environmentReportingPolicySchema.parse(input.reportingPolicy?.() ?? {});
	} catch (error) {
		if (!(error instanceof ZodError)) {
			throw error;
		}

		addEnvironmentLimitations(result, 'configuration_unavailable');

		return;
	}

	let context;
	try {
		({context} = projectEnvironmentContext(
			{...room, indoor},
			{
				now: input.capturedAt,
				location: undefined,
				reportingPolicy,
			},
		));
	} catch (error) {
		if (!(error instanceof AssessmentSelectionLimitError)) {
			throw error;
		}

		addEnvironmentLimitations(result, 'selection_limit');

		return;
	}

	const facts = evaluateEnvironmentEvidence(context, input.now());
	if (!facts.isSnapshotUsable) {
		addEnvironmentLimitations(result, 'stale');
		return;
	}

	const profiles = [
		{
			claim: 'temperature',
			profile: facts.temperature,
			finding: {kind: 'indoor_temperature', unit: '°C'},
		},
		{
			claim: 'humidity',
			profile: facts.humidity,
			finding: {kind: 'indoor_relative_humidity', unit: '%'},
		},
	] as const;
	for (const {claim, profile, finding} of profiles) {
		const sources = context.observations.filter((source) => source.deviceClass === claim);
		if (profile.status === 'available') {
			result.findings.push({...finding, value: profile.value, evidenceRefs: profile.refs});
			for (const source of sources) {
				result.evidence[source.ref] = {
					capability: claim === 'temperature' ? 'temperature' : 'relative_humidity',
					source: source.source,
					scope: 'room',
					freshnessBasis:
						source.freshnessBasis === 'last_reported' ? 'last_reported' : 'last_updated',
					freshness: 'recently_reported',
					physicalMeasurementTime: 'unknown',
				};
			}

			continue;
		}

		const reason = {
			missing: 'no_permitted_source',
			conflicting: 'conflicting',
			last_known_unverified: 'last_known_only',
			unusable: sources.some((source) => source.status === 'invalid') ? 'invalid' : 'unavailable',
		} as const;
		result.limitations.push({claim, reason: reason[profile.status]});
	}

	const relation = temperatureComparison(context, facts);
	const weather = context.outdoorWeather;
	if (relation !== 'not_compared' && weather.temperature.value !== null) {
		result.evidence[weather.temperature.ref] = {
			capability: 'temperature',
			source: weather.source,
			scope: weather.scope,
			freshnessBasis: 'last_updated',
			valueC: weather.temperature.value,
			physicalMeasurementTime: 'unknown',
		};
		result.findings.push({
			kind: 'temperature_comparison',
			relation,
			weatherLocality: 'unverified',
			evidenceRefs: [...facts.temperature.refs, weather.temperature.ref],
		});
		return;
	}

	const weatherReason = {
		missing_or_not_permitted: 'no_permitted_source',
		multiple_sources: 'ambiguous',
		stale: 'stale',
		invalid: 'invalid',
		unavailable: 'unavailable',
		available: 'missing_prerequisite',
	} as const;
	const reason =
		facts.weatherStatus === 'available' && context.outdoorWeather.temperature.status === 'invalid'
			? 'invalid'
			: weatherReason[facts.weatherStatus];
	result.limitations.push({claim: 'weather_comparison', reason});
};

const lightingLimitation = (
	issues: readonly AssessmentIssue[],
	context: AssessmentContext,
	room: PreparedAssessmentRoom,
): LimitationReason => {
	if (issues.includes('stale_snapshot')) {
		return 'stale';
	}

	if (issues.includes('conflicting_illuminance') || issues.includes('conflicting_presence')) {
		return 'conflicting';
	}

	if (issues.includes('unusable_illuminance')) {
		return context.observations.some(
			(item) => item.deviceClass === 'illuminance' && item.status === 'invalid',
		)
			? 'invalid'
			: 'stale';
	}

	if (issues.includes('no_permitted_lights') || issues.includes('missing_illuminance')) {
		const missingInputs = room.lighting.filter(
			(entity) =>
				(issues.includes('no_permitted_lights') && entity.domain === 'light') ||
				(issues.includes('missing_illuminance') && entity.domain === 'sensor'),
		);
		if (missingInputs.length === 0) {
			return 'no_permitted_source';
		}

		return missingInputs.every((entity) => isUnavailableState(entity.homeAssistantState.state))
			? 'unavailable'
			: 'invalid';
	}

	return 'missing_prerequisite';
};

const addLightStateFinding = (
	room: PreparedAssessmentRoom,
	lights: ReturnType<typeof projectLightStates>,
	result: AdaptiveRoomResult,
): void => {
	const observedIds = new Set(lights.targets.values());
	const permittedSources = room.lighting.filter((entity) => entity.domain === 'light');
	const limitations = new Set<LimitationReason>();
	if (permittedSources.length === 0) {
		limitations.add('no_permitted_source');
	}

	for (const source of permittedSources) {
		if (!observedIds.has(source.entityId)) {
			limitations.add(
				isUnavailableState(source.homeAssistantState.state) ? 'unavailable' : 'invalid',
			);
		}
	}

	for (const reason of limitations) {
		result.limitations.push({claim: 'light_states', reason});
	}

	if (lights.states.length === 0) {
		return;
	}

	const onCount = lights.states.filter((light) => light.state === 'on').length;
	result.findings.push({
		kind: 'light_state_summary',
		onCount,
		offCount: lights.states.length - onCount,
		evidenceRefs: lights.states.map((light) => light.ref),
	});
	for (const {ref, source, state} of lights.states) {
		result.evidence[ref] = {
			capability: 'light_state',
			source,
			scope: 'room',
			freshnessBasis: 'snapshot',
			state,
		};
	}
};

const addLightingResult = async (
	room: PreparedAssessmentRoom,
	lights: ReturnType<typeof projectLightStates>,
	input: AssessmentInputs,
	result: AdaptiveRoomResult,
): Promise<void> => {
	if (room.lighting.every((entity) => entity.domain !== 'light' && entity.domain !== 'sensor')) {
		result.limitations.push({claim: 'lighting', reason: 'no_permitted_source'});
		return;
	}

	let preferences: PreferenceSnapshot['preferences'];
	try {
		({preferences} = await input.read());
	} catch {
		result.limitations.push({claim: 'lighting', reason: 'configuration_unavailable'});
		return;
	}

	let selected;
	try {
		selected = projectLightingContext(
			room,
			{
				preferences,
				location: undefined,
				now: input.capturedAt,
			},
			lights,
		);
	} catch (error) {
		if (!(error instanceof AssessmentSelectionLimitError)) {
			throw error;
		}

		result.limitations.push({claim: 'lighting', reason: 'selection_limit'});
		return;
	}

	const {context, targets} = selected;
	const preflight = evaluateAssessmentEvidence(context, input.now());
	if (preflight.issues.length > 0) {
		result.limitations.push({
			claim: 'lighting',
			reason: lightingLimitation(preflight.issues, context, room),
		});
		return;
	}

	let config;
	try {
		config = input.config();
	} catch {
		result.model = {status: 'not_called', reason: 'configuration_unavailable'};
		return;
	}

	// Clock context is optional. The existing pipeline rechecks the same evidence after this read
	// and again after any model response, using the original capture time.
	const location = await input.location().catch(() => undefined);
	context.clock = clockFor(input.capturedAt, location);

	const decision = await assessContext({selected, ...config, chat: input.chat, now: input.now});
	if (decision.model === 'not_called') {
		const {issues}: {issues: readonly string[]} = decision;
		if (issues.includes('context_over_budget')) {
			result.model = {status: 'not_called', reason: 'request_budget'};
		} else {
			result.limitations.push({claim: 'lighting', reason: 'stale'});
		}
	} else if (decision.model === 'unavailable') {
		result.model = {status: 'unavailable'};
	} else if (decision.validation === 'rejected') {
		result.model = {
			status: 'rejected',
			reason:
				decision.model === 'invalid_output'
					? 'invalid_output'
					: decision.issues.some(
								(issue) => issue === 'stale_snapshot' || issue === 'unusable_illuminance',
						  )
						? 'evidence_expired'
						: 'unsupported_proposal',
		};
	} else if (decision.outcome === 'suggest_action') {
		const advised = new Set(
			decision.recommendations.map((recommendation) => recommendation.entityId),
		);
		const lightRefs = [...targets].filter(([, id]) => advised.has(id)).map(([ref]) => ref);
		const observations = context.observations.filter(
			(item) =>
				item.status === 'available' &&
				(item.deviceClass === 'illuminance' || decision.presence === 'detected'),
		);
		for (const item of observations) {
			result.evidence[item.ref] = {
				capability: item.deviceClass,
				source: item.source,
				scope: 'room',
				freshnessBasis: 'last_changed',
			};
		}

		result.evidence.approved_threshold = {
			capability: 'darkness_threshold',
			source: 'approved_room_preference',
			scope: 'room',
		};
		result.model = {status: 'validated', outcome: 'lighting_advice'};
		result.lightingAdvice = {
			lightRefs,
			evidenceRefs: [...lightRefs, ...observations.map((item) => item.ref), 'approved_threshold'],
			confirmRoomUse: decision.recommendations.some(
				(recommendation) => recommendation.requiresPresenceConfirmation,
			),
		};
	} else {
		result.model = {
			status: 'validated',
			outcome: decision.outcome === 'no_action' ? 'no_action' : 'insufficient_context',
		};
	}
};

const assessRoomLighting = async (
	room: PreparedAssessmentRoom,
	input: AssessmentInputs,
	result: AdaptiveRoomResult,
): Promise<void> => {
	if (!isAssessmentSnapshotCurrent(input.capturedAt, input.now())) {
		result.limitations.push(
			{claim: 'light_states', reason: 'stale'},
			{claim: 'lighting', reason: 'stale'},
		);
		return;
	}

	let lights;
	try {
		lights = projectLightStates(room, input.capturedAt, 'trusted_snapshot');
	} catch (error) {
		if (!(error instanceof AssessmentSelectionLimitError)) {
			throw error;
		}

		result.limitations.push(
			{claim: 'light_states', reason: 'selection_limit'},
			{claim: 'lighting', reason: 'selection_limit'},
		);
		return;
	}

	addLightStateFinding(room, lights, result);
	await addLightingResult(room, lights, input, result);
};

export const assessRoom = async (input: AssessmentInputs): Promise<AdaptiveRoomResult> => {
	const room = prepareAssessmentRoom(input.data, input.area);
	const result: AdaptiveRoomResult = {
		scope: 'room',
		capturedAt: new Date(input.capturedAt).toISOString(),
		coverage: 'no_evidence',
		findings: [],
		evidence: {},
		limitations: [],
		model: {status: 'not_called', reason: 'ineligible'},
		executionAuthority: 'none',
	};
	if (room.lighting.length === 0 && room.indoor.length === 0 && room.weather.length === 0) {
		return result;
	}

	addEnvironmentFindings(room, input, result);
	await assessRoomLighting(room, input, result);
	const hasEligibleLighting = result.limitations.every(
		(limitation) => limitation.claim !== 'lighting',
	);
	if (result.findings.length === 0 && !hasEligibleLighting) {
		result.coverage = 'insufficient';
	} else {
		result.coverage = result.limitations.length > 0 ? 'partial' : 'supported';
	}

	return result;
};
