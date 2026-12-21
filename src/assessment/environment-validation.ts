import {MAX_MEASUREMENT_AGE_MS} from '../lighting-thresholds/evaluation.js';
import {evidenceStatus} from './context.js';
import {environmentPresenceFrom} from './environment-values.js';
import {indoorReportingFreshness, weatherUpdateFreshness} from './environment-freshness.js';
import type {EnvironmentContext, EnvironmentProposal} from './environment-schemas.js';

const indoorProfile = (
	context: EnvironmentContext,
	deviceClass: 'temperature' | 'humidity',
	now: number,
) => {
	const items = context.observations.filter((item) => item.deviceClass === deviceClass);
	const refs = items.map((item) => item.ref);
	if (items.length === 0) {
		return {status: 'missing' as const, value: undefined, refs};
	}

	const recency = new Set(
		items.map((item) =>
			item.status === 'available'
				? indoorReportingFreshness(item, context.reportingPolicy, now)
				: 'unavailable_or_invalid',
		),
	);
	if (recency.has('unavailable_or_invalid')) {
		return {status: 'unusable' as const, value: undefined, refs};
	}

	if (
		recency.has('last_known_unverified') ||
		items.some((item) => item.freshness !== 'recently_reported')
	) {
		return {status: 'last_known_unverified' as const, value: undefined, refs};
	}

	const values = new Set(items.map((item) => item.value));
	if (values.size !== 1) {
		return {status: 'conflicting' as const, value: undefined, refs};
	}

	return {status: 'available' as const, value: items[0]!.value as number, refs};
};

/** Shared preflight/post-model facts: comparisons are not comfort preferences. */
export const evaluateEnvironmentEvidence = (context: EnvironmentContext, now: number) => {
	const issues: string[] = [];
	const age = now - Date.parse(context.capturedAt);
	const isSnapshotUsable = Number.isFinite(age) && age >= 0 && age <= MAX_MEASUREMENT_AGE_MS;
	if (!isSnapshotUsable) {
		issues.push('stale_snapshot');
	}

	const weather = context.outdoorWeather;
	const weatherRecency = weatherUpdateFreshness(weather, context.reportingPolicy, now);
	const weatherStatus = weather.status === 'available' ? weatherRecency : weather.status;
	const isWeatherFresh = weatherStatus === 'available';
	if (!isWeatherFresh) {
		issues.push(`weather_${weatherStatus}`);
	}

	const temperature = indoorProfile(context, 'temperature', now);
	const humidity = indoorProfile(context, 'humidity', now);
	if (temperature.status !== 'available' && humidity.status !== 'available') {
		issues.push('missing_or_unusable_indoor_environment');
	}

	const limitations = [
		isWeatherFresh ? 'weather_locality_unverified' : undefined,
		temperature.status === 'available' ? undefined : `indoor_temperature_${temperature.status}`,
		humidity.status === 'available' ? undefined : `indoor_humidity_${humidity.status}`,
		weather.temperature.status === 'available'
			? undefined
			: `outdoor_temperature_${weather.temperature.status}`,
		weather.humidity.status === 'available'
			? undefined
			: `outdoor_humidity_${weather.humidity.status}`,
	].filter((value): value is string => value !== undefined);
	return {
		isSnapshotUsable,
		weatherStatus,
		issues,
		limitations,
		temperature,
		humidity,
		isWeatherFresh,
		presence: environmentPresenceFrom(context.observations, now),
	};
};

export const temperatureComparison = (
	context: EnvironmentContext,
	evidence: ReturnType<typeof evaluateEnvironmentEvidence>,
) => {
	const outdoor = context.outdoorWeather.temperature;
	if (
		!evidence.isWeatherFresh ||
		evidence.temperature.value === undefined ||
		outdoor.status !== 'available' ||
		outdoor.value === null
	) {
		return 'not_compared';
	}

	const delta = Number((evidence.temperature.value - outdoor.value).toFixed(6));
	return Math.abs(delta) <= context.comparisonPolicy.temperatureDeltaC
		? 'similar'
		: delta > 0
			? 'indoor_warmer'
			: 'indoor_cooler';
};

const humidityComparison = (
	context: EnvironmentContext,
	evidence: ReturnType<typeof evaluateEnvironmentEvidence>,
) => {
	const outdoor = context.outdoorWeather.humidity;
	if (
		!evidence.isWeatherFresh ||
		evidence.humidity.value === undefined ||
		outdoor.status !== 'available' ||
		outdoor.value === null
	) {
		return 'not_compared';
	}

	const delta = Number((evidence.humidity.value - outdoor.value).toFixed(6));
	return Math.abs(delta) <= context.comparisonPolicy.humidityDeltaPercent
		? 'similar'
		: delta > 0
			? 'indoor_higher'
			: 'indoor_lower';
};

type InsightProposal = Extract<EnvironmentProposal, {evidenceRefs: string[]}>;
const isVentilationCategory = (category: InsightProposal['category']): boolean =>
	category === 'ventilation_review' || category === 'weather_caution';

const availableReferences = (
	context: EnvironmentContext,
	evidence: ReturnType<typeof evaluateEnvironmentEvidence>,
	now: number,
) => {
	const allowed = new Set<string>();
	for (const profile of [evidence.temperature, evidence.humidity]) {
		if (profile.status === 'available') {
			for (const ref of profile.refs) {
				allowed.add(ref);
			}
		}
	}

	for (const item of context.observations) {
		if (
			(item.deviceClass === 'occupancy' || item.deviceClass === 'presence') &&
			item.status === 'available' &&
			evidenceStatus(item.lastChangedAt, item.updatedAt, now) === 'available'
		) {
			allowed.add(item.ref);
		}
	}

	if (evidence.isWeatherFresh) {
		allowed.add('weather_1');
		for (const item of [context.outdoorWeather.temperature, context.outdoorWeather.humidity]) {
			if (item.status === 'available') {
				allowed.add(item.ref);
			}
		}
	}

	return allowed;
};

const validateReferences = (
	context: EnvironmentContext,
	evidence: ReturnType<typeof evaluateEnvironmentEvidence>,
	proposal: InsightProposal,
	now: number,
): string[] => {
	const allowed = availableReferences(context, evidence, now);
	const refs = new Set(proposal.evidenceRefs);
	const issues: string[] = [];
	if (refs.size !== proposal.evidenceRefs.length) {
		issues.push('duplicate_evidence_reference');
	}

	if (proposal.evidenceRefs.some((ref) => !allowed.has(ref))) {
		issues.push('unsupported_evidence_reference');
	}

	const hasIndoor = [evidence.temperature, evidence.humidity].some(
		(profile) => profile.status === 'available' && profile.refs.every((ref) => refs.has(ref)),
	);
	if (!refs.has('weather_1') || !hasIndoor) {
		issues.push('missing_multi_source_support');
	}

	if (
		proposal.temperatureRelation !== 'not_compared' &&
		(!refs.has('outdoor_temperature') ||
			evidence.temperature.refs.length === 0 ||
			evidence.temperature.refs.some((ref) => !refs.has(ref)))
	) {
		issues.push('missing_temperature_support');
	}

	if (
		proposal.humidityRelation !== 'not_compared' &&
		(!refs.has('outdoor_humidity') ||
			evidence.humidity.refs.length === 0 ||
			evidence.humidity.refs.some((ref) => !refs.has(ref)))
	) {
		issues.push('missing_humidity_support');
	}

	return issues;
};

const checkInsight = (
	context: EnvironmentContext,
	evidence: ReturnType<typeof evaluateEnvironmentEvidence>,
	proposal: InsightProposal,
	now: number,
) => {
	const issues = validateReferences(context, evidence, proposal, now);
	if (proposal.weatherCondition !== context.outdoorWeather.condition) {
		issues.push('weather_claim_mismatch');
	}

	if (
		proposal.temperatureRelation !== 'not_compared' &&
		proposal.temperatureRelation !== temperatureComparison(context, evidence)
	) {
		issues.push('unsupported_temperature_claim');
	}

	if (
		proposal.humidityRelation !== 'not_compared' &&
		proposal.humidityRelation !== humidityComparison(context, evidence)
	) {
		issues.push('unsupported_humidity_claim');
	}

	if (
		proposal.category === 'temperature_comparison' &&
		proposal.temperatureRelation === 'not_compared'
	) {
		issues.push('category_requires_temperature_comparison');
	}

	if (proposal.category === 'humidity_comparison' && proposal.humidityRelation === 'not_compared') {
		issues.push('category_requires_humidity_comparison');
	}

	const isBenignWeather = ['sunny', 'clear-night', 'cloudy', 'partlycloudy'].includes(
		proposal.weatherCondition,
	);
	if (isVentilationCategory(proposal.category)) {
		// This verifies the comparison and condition reported by the selected source.
		// The resulting review still depends on that source representing the home outdoors.
		if (proposal.temperatureRelation !== 'indoor_warmer') {
			issues.push('category_requires_warmer_indoors');
		}

		if ((proposal.category === 'ventilation_review') !== isBenignWeather) {
			issues.push('weather_category_contradiction');
		}
	}

	return issues;
};

const summaryFor = (proposal: InsightProposal) => {
	const temperatureWords = {
		indoor_warmer:
			'The reported indoor temperature is higher than the temperature reported by the selected weather source',
		indoor_cooler:
			'The reported indoor temperature is lower than the temperature reported by the selected weather source',
		similar:
			'The reported indoor temperature and the temperature from the selected weather source are similar',
		not_compared: 'Temperature was not compared',
	};
	const humidityWords = {
		indoor_higher:
			'The reported indoor relative humidity is higher than the relative humidity reported by the selected weather source',
		indoor_lower:
			'The reported indoor relative humidity is lower than the relative humidity reported by the selected weather source',
		similar:
			'The reported indoor relative humidity and the relative humidity from the selected weather source are similar',
		not_compared: 'Relative humidity was not compared',
	};
	const summaries = {
		temperature_comparison: `${temperatureWords[proposal.temperatureRelation]}. The similar band is an advisory comparison tolerance, not a comfort preference.`,
		humidity_comparison: `${humidityWords[proposal.humidityRelation]}. Relative humidity alone does not prove whether ventilation would reduce moisture.`,
		weather_caution: `${temperatureWords.indoor_warmer}. If that source represents conditions outside your home, the reported weather warrants caution before considering ventilation.`,
		ventilation_review: `${temperatureWords.indoor_warmer}. If that source represents conditions outside your home, cooler outdoor air may offer a cooling opportunity.`,
		comfort_preferences_review:
			'Reported indoor values and readings from the selected weather source are available. Comfort preferences are unknown. Review them before judging the indoor conditions.',
	};
	const qualification = isVentilationCategory(proposal.category)
		? ' Any ventilation decision also depends on window safety, outdoor air quality, preferences and intent.'
		: ' Whether the selected source represents conditions outside your home is unverified.';
	return `This advisory assessment uses recent Home Assistant activity. The physical measurement ages remain unknown. ${summaries[proposal.category]} The reported weather condition is ${proposal.weatherCondition}.${qualification} Presence is ${proposal.presence} and does not establish user intent.`;
};

export const validateEnvironmentAssessment = (
	context: EnvironmentContext,
	proposal: EnvironmentProposal,
	now: number,
) => {
	const evidence = evaluateEnvironmentEvidence(context, now);
	const issues = [...evidence.issues];
	if (proposal.presence !== evidence.presence) {
		issues.push('presence_mismatch');
	}

	const isInsight = proposal.outcome === 'insight' || proposal.outcome === 'recommend_review';
	if (isInsight) {
		issues.push(...checkInsight(context, evidence, proposal, now));
	}

	return {
		outcome: issues.length > 0 ? ('insufficient_context' as const) : proposal.outcome,
		validation: issues.length === 0 ? ('accepted' as const) : ('rejected' as const),
		issues: [...new Set(issues)],
		limitations: evidence.limitations,
		presence: evidence.presence,
		executionAuthority: 'none' as const,
		evidenceSemantics: 'recent_home_assistant_activity_not_verified_physical_measurements' as const,
		recommendations: [],
		insights:
			!isInsight || issues.length > 0
				? []
				: [
						{
							kind: proposal.outcome === 'insight' ? 'environment_insight' : 'environment_review',
							category: proposal.category,
							evidenceRefs: proposal.evidenceRefs,
							temperatureRelation: proposal.temperatureRelation,
							humidityRelation: proposal.humidityRelation,
							weatherCondition: proposal.weatherCondition,
							summary: summaryFor(proposal),
							requiresAdditionalContext: isVentilationCategory(proposal.category)
								? [
										'weather_locality',
										'window_safety',
										'outdoor_air_quality',
										'comfort_preferences',
										'user_intent',
									]
								: proposal.outcome === 'recommend_review'
									? ['comfort_preferences', 'user_intent']
									: [],
						},
					],
	};
};
