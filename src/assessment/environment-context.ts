import type {AuditData} from '../audit/collection.js';
import type {DiscoveredEntity} from '../home-assistant/discovery.js';
import type {LearningLocation} from '../home-assistant/history-schemas.js';
import {clockFor} from './context.js';
import {
	AssessmentSelectionLimitError,
	prepareAssessmentRoom,
	type PreparedAssessmentRoom,
} from './room.js';
import {
	environmentReportingPolicySchema,
	weatherUpdateFreshness,
	type EnvironmentReportingPolicy,
} from './environment-freshness.js';
import {
	environmentContextSchema,
	weatherConditionSchema,
	type EnvironmentContext,
	type OutdoorWeather,
} from './environment-schemas.js';
import {
	environmentTimestamps,
	environmentalValue,
	indoorEnvironmentFor,
	environmentPresenceFrom,
} from './environment-values.js';

export type SelectedEnvironmentAssessment = {
	context: EnvironmentContext;
	targets: ReadonlyMap<string, string>;
};

const emptyWeather = (status: OutdoorWeather['status']): OutdoorWeather => ({
	ref: 'weather_1',
	source: 'home_assistant_weather_state',
	scope: 'installation',
	status,
	condition: null,
	freshnessBasis: 'last_updated_snapshot',
	measurementTime: 'provider_measurement_time_unknown',
	lastChangedAt: null,
	updatedAt: null,
	temperature: {
		ref: 'outdoor_temperature',
		status: 'missing',
		value: null,
		unit: null,
		originalUnit: null,
	},
	humidity: {
		ref: 'outdoor_humidity',
		status: 'missing',
		value: null,
		unit: null,
		originalUnit: null,
	},
});

const weatherFor = (
	entities: DiscoveredEntity[],
	now: number,
	policy: EnvironmentReportingPolicy,
): OutdoorWeather => {
	if (entities.length !== 1) {
		return emptyWeather(entities.length === 0 ? 'missing_or_not_permitted' : 'multiple_sources');
	}

	const entity = entities[0]!;
	const state = entity.homeAssistantState;
	const {timestamps, valid: areTimestampsValid} = environmentTimestamps(entity, now);
	const condition = weatherConditionSchema.safeParse(state.state);
	if (state.state === 'unknown' || state.state === 'unavailable') {
		return {...emptyWeather('unavailable'), ...timestamps};
	}

	if (!condition.success || state.attributes.restored === true) {
		return {...emptyWeather('invalid'), ...timestamps};
	}

	// A condition can stay unchanged while current attributes update. Validate ordering first.
	const status = areTimestampsValid ? weatherUpdateFreshness(timestamps, policy, now) : 'invalid';
	if (status !== 'available') {
		return {...emptyWeather(status), ...timestamps};
	}

	return {
		...emptyWeather('available'),
		...timestamps,
		condition: condition.data,
		temperature: environmentalValue(
			'outdoor_temperature',
			state.attributes.temperature,
			state.attributes.temperature_unit,
		),
		humidity: environmentalValue('outdoor_humidity', state.attributes.humidity, '%'),
	};
};

type EnvironmentContextInput = {
	location: LearningLocation | undefined;
	now: number;
	reportingPolicy?: EnvironmentReportingPolicy | undefined;
};

export const selectEnvironmentContext = (
	input: EnvironmentContextInput & {data: AuditData; area: string},
): SelectedEnvironmentAssessment =>
	projectEnvironmentContext(prepareAssessmentRoom(input.data, input.area), input);

export const projectEnvironmentContext = (
	room: PreparedAssessmentRoom,
	input: EnvironmentContextInput,
): SelectedEnvironmentAssessment => {
	const {now} = input;
	if (room.indoor.length > 16) {
		throw new AssessmentSelectionLimitError(
			'Complete environmental selection exceeds item limits.',
		);
	}

	const reportingPolicy = environmentReportingPolicySchema.parse(input.reportingPolicy ?? {});
	const observations = room.indoor.map((entity, index) =>
		indoorEnvironmentFor(entity, index, now, reportingPolicy),
	);
	const context = environmentContextSchema.parse({
		version: 1,
		goal: 'environment_comfort',
		scope: 'selected_area',
		capturedAt: new Date(now).toISOString(),
		states: [],
		observations,
		outdoorWeather: weatherFor(room.weather, now, reportingPolicy),
		preference: {status: 'unknown', source: 'environment_preferences_not_configured'},
		clock: clockFor(now, input.location),
		presence: environmentPresenceFrom(observations, now),
		reportingPolicy,
		comparisonPolicy: {
			source: 'advisory_comparison_tolerance_not_comfort_preference',
			temperatureDeltaC: 0.5,
			humidityDeltaPercent: 1,
		},
	});
	return {context, targets: new Map()};
};
