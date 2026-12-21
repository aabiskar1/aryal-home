import type {AuditData} from '../audit/collection.js';
import type {DiscoveredEntity} from '../home-assistant/discovery.js';
import {normalizeState} from '../home-assistant/state-normalizer.js';
import {
	historyTimestampSchema,
	learningConfigSchema,
	type LearningLocation,
} from '../home-assistant/history-schemas.js';
import {areStateTimestampsValid} from '../home-assistant/state-timestamps.js';
import {enrichEpisode} from '../lighting-learning/context.js';
import {MAX_MEASUREMENT_AGE_MS} from '../lighting-thresholds/evaluation.js';
import {
	thresholdPreferencesSchema,
	type PreferenceSnapshot,
} from '../lighting-thresholds/preferences.js';
import {toObservationState} from '../planning/observations.js';
import {
	AssessmentSelectionLimitError,
	isUnavailableState,
	prepareAssessmentRoom,
	type PreparedAssessmentRoom,
} from './room.js';
import {
	assessmentContextSchema,
	type AssessmentContext,
	type AssessmentObservation,
} from './schemas.js';

export type SelectedAssessment = {
	context: AssessmentContext;
	// Private mapping, never included in the model request. Rebuilt for each invocation.
	targets: ReadonlyMap<string, string>;
};

export const evidenceStatus = (
	measuredAt: AssessmentObservation['measuredAt'],
	updatedAt: AssessmentObservation['updatedAt'],
	now: number,
): AssessmentObservation['status'] => {
	if (
		measuredAt === null ||
		!areStateTimestampsValid({last_changed: measuredAt, last_updated: updatedAt}, now)
	) {
		return 'invalid';
	}

	return now - Date.parse(measuredAt) > MAX_MEASUREMENT_AGE_MS ? 'stale' : 'available';
};

const observationFor = (
	entity: DiscoveredEntity,
	index: number,
	now: number,
): AssessmentObservation => {
	const normalized = normalizeState(entity);
	const projected = toObservationState(normalized);
	const state = entity.homeAssistantState;
	const measured = historyTimestampSchema.safeParse(state.last_changed);
	const updated = historyTimestampSchema.safeParse(state.last_updated);
	const measuredAt = measured.success ? measured.data : null;
	const updatedAt = updated.success ? updated.data : null;
	const deviceClass = normalized.deviceClass as AssessmentObservation['deviceClass'];
	const isLux = deviceClass === 'illuminance';
	const isValid =
		projected !== undefined &&
		state.attributes.restored !== true &&
		(!isLux || (projected.unit === 'lx' && Number(projected.state) >= 0));
	const status = isValid ? evidenceStatus(measuredAt, updatedAt, now) : 'invalid';
	return {
		ref: `observation_${index + 1}`,
		source: 'home_assistant_state',
		deviceClass,
		status,
		value:
			status === 'available'
				? isLux
					? Number(projected!.state)
					: (projected!.state as 'on' | 'off')
				: null,
		unit: isLux && projected?.unit === 'lx' ? 'lx' : null,
		measuredAt,
		updatedAt,
	};
};

export const presenceFrom = (
	observations: Array<
		Pick<AssessmentObservation, 'value' | 'measuredAt' | 'updatedAt'> & {
			deviceClass: string;
			status: string;
		}
	>,
	now: number,
): AssessmentContext['presence'] => {
	const presence = observations.filter(
		(item) => item.deviceClass === 'presence' || item.deviceClass === 'occupancy',
	);
	const fresh = presence.filter(
		(item) =>
			item.status === 'available' &&
			evidenceStatus(item.measuredAt, item.updatedAt, now) === 'available',
	);
	const values = new Set(fresh.map((item) => item.value));
	if (values.size > 1) {
		return 'conflicting';
	}

	if (fresh.length === 0 || fresh.length !== presence.length) {
		return 'unknown';
	}

	return values.has('on') ? 'detected' : 'clear';
};

export const clockFor = (
	now: number,
	location: LearningLocation | undefined,
): AssessmentContext['clock'] => {
	if (location === undefined) {
		return {status: 'unavailable', source: 'ha_config_and_system_clock'};
	}

	const value = enrichEpisode(now, learningConfigSchema.parse(location));
	return {
		status: 'available',
		source: 'ha_config_and_system_clock',
		localDate: value.localDate,
		localTime: value.localTime,
		utcOffset: value.utcOffset,
		timeOfDay: value.timeOfDay,
		daylight: value.daylight,
		reliability: value.solarReliability,
	};
};

type LightingContextInput = {
	preferences: PreferenceSnapshot['preferences'];
	location: LearningLocation | undefined;
	now: number;
};

export const selectAssessmentContext = (
	input: LightingContextInput & {data: AuditData; area: string},
): SelectedAssessment =>
	projectLightingContext(prepareAssessmentRoom(input.data, input.area), input);

type ProjectedLightStates = {
	states: AssessmentContext['states'];
	targets: SelectedAssessment['targets'];
};

export const projectLightStates = (
	room: PreparedAssessmentRoom,
	capturedAt: number,
	mode: 'binary' | 'trusted_snapshot' = 'binary',
): ProjectedLightStates => {
	const lights = room.lighting.flatMap((entity) => {
		const {state} = entity.homeAssistantState;
		return entity.domain === 'light' && (state === 'on' || state === 'off')
			? [{entity, state} as const]
			: [];
	});
	if (lights.length > 16) {
		throw new AssessmentSelectionLimitError('Complete assessment selection exceeds item limits.');
	}

	const states: AssessmentContext['states'] = [];
	const targets = new Map<string, string>();
	const observedAt = new Date(capturedAt).toISOString();
	for (const {entity, state} of lights) {
		const original = entity.homeAssistantState;
		if (
			mode === 'trusted_snapshot' &&
			(original.attributes.restored === true || !areStateTimestampsValid(original, capturedAt))
		) {
			continue;
		}

		const ref = `light_${states.length + 1}`;
		states.push({
			ref,
			source: 'home_assistant_state',
			state,
			observedAt,
			supportedActions: ['turn_on'],
		});
		targets.set(ref, entity.entityId);
	}

	return {states, targets};
};

export const isAssessmentSnapshotCurrent = (capturedAt: number, now: number): boolean => {
	const age = now - capturedAt;
	return Number.isFinite(age) && age >= 0 && age <= MAX_MEASUREMENT_AGE_MS;
};

export const projectLightingContext = (
	room: PreparedAssessmentRoom,
	input: LightingContextInput,
	lights = projectLightStates(room, input.now),
): SelectedAssessment => {
	const {now} = input;
	const candidates = room.lighting.filter(
		(entity) => entity.domain !== 'light' && !isUnavailableState(entity.homeAssistantState.state),
	);
	if (candidates.length > 16) {
		throw new AssessmentSelectionLimitError('Complete assessment selection exceeds item limits.');
	}

	const observations = candidates.map((entity, index) => observationFor(entity, index, now));
	const preferences = thresholdPreferencesSchema.parse(input.preferences);
	const threshold = preferences.rooms.find((item) => item.areaId === room.areaId)?.thresholdLux;
	const capturedAt = new Date(now).toISOString();
	const context = assessmentContextSchema.parse({
		version: 1,
		goal: 'lighting_comfort',
		scope: 'selected_area',
		capturedAt,
		states: lights.states,
		observations,
		preference:
			threshold === undefined
				? {status: 'missing', source: 'local_threshold_preferences'}
				: {status: 'approved', source: 'local_threshold_preferences', thresholdLux: threshold},
		clock: clockFor(now, input.location),
		presence: presenceFrom(observations, now),
	});
	return {
		context,
		targets: lights.targets,
	};
};
