import {describe, expect, it, vi} from 'vitest';
import type {assessRoom} from '../src/assessment/adaptive-room.js';
import type {AuditData} from '../src/audit/collection.js';
import {runAssessmentCli, type AssessmentDependencies} from '../src/cli/assess-home.js';
import {environmentReportingPolicySchema} from '../src/assessment/environment-freshness.js';
import {addEntity, now, preferences, presenceId, proposal} from './assessment-fixture.js';
import {
	environmentData,
	humidityId,
	registriesFor,
	stateFor,
	temperatureId,
	weatherId,
} from './environment-fixture.js';
import {historical, lightId, location, sensorId} from './lighting-learning-fixture.js';

type Output = Awaited<ReturnType<typeof assessRoom>>;
const adaptiveArgs = ['--area', 'Example Room', '--goal', 'adaptive_room'];
const lightingIds = [lightId, sensorId, presenceId];
const environmentIds = [temperatureId, humidityId, weatherId];

const keeping = (...ids: string[]) => {
	const data = environmentData();
	data.states = data.states.filter((state) => ids.includes(state.entity_id));
	return data;
};

const dependencies = (data: AuditData) => ({
	collect: vi.fn(async () => data),
	read: vi.fn(async () => ({preferences, text: undefined})),
	location: vi.fn(async () => location),
	chat: vi.fn(async () => JSON.stringify(proposal())),
	config: vi.fn(() => ({model: 'example-model', maxRequestBytes: 24_576})),
	now: vi.fn(() => now),
});

const assess = async (data: AuditData, overrides: Partial<AssessmentDependencies> = {}) => {
	const deps = {...dependencies(data), ...overrides};
	const result = await runAssessmentCli(adaptiveArgs, deps);
	const output = JSON.parse(result.output) as Output;
	expect(output.executionAuthority).toBe('none');
	for (const finding of output.findings) {
		expect(finding.evidenceRefs.length).toBeGreaterThan(0);
		for (const ref of finding.evidenceRefs) {
			expect(output.evidence[ref]).toBeDefined();
		}
	}

	for (const ref of output.lightingAdvice?.evidenceRefs ?? []) {
		expect(output.evidence[ref]).toBeDefined();
	}

	return {output, result, deps};
};

const findingKinds = (output: Output) => new Set(output.findings.map((finding) => finding.kind));
const semanticFindings = (output: Output) =>
	output.findings.map(({evidenceRefs, ...finding}) => ({
		...finding,
		evidence: evidenceRefs.map((ref) => output.evidence[ref]),
	}));

const expectLightSummary = (output: Output, onCount: number, offCount: number) => {
	const summaries = output.findings.filter((finding) => finding.kind === 'light_state_summary');
	expect(summaries).toHaveLength(1);
	const summary = summaries[0]!;
	expect(summary).toMatchObject({onCount, offCount});
	expect(summary.evidenceRefs).toHaveLength(onCount + offCount);
	expect(new Set(summary.evidenceRefs).size).toBe(onCount + offCount);
	const refsOn = summary.evidenceRefs.filter((ref) => {
		const source = output.evidence[ref];
		expect(source).toMatchObject({
			capability: 'light_state',
			source: 'home_assistant_state',
			scope: 'room',
			freshnessBasis: 'snapshot',
		});
		expect(source?.capability === 'light_state' && ['on', 'off'].includes(source.state)).toBe(true);
		return source?.capability === 'light_state' && source.state === 'on';
	});
	expect(refsOn).toHaveLength(onCount);
	return summary;
};

describe('deterministic adaptive room evidence', () => {
	it.each([
		{ids: [temperatureId], findings: ['indoor_temperature']},
		{ids: [humidityId], findings: ['indoor_relative_humidity']},
		{
			ids: [temperatureId, humidityId],
			findings: ['indoor_relative_humidity', 'indoor_temperature'],
		},
	])('reports $findings without weather or model configuration', async ({ids, findings}) => {
		const {output, result, deps} = await assess(keeping(...ids));
		expect(result.exitCode).toBe(0);
		expect(findingKinds(output)).toEqual(new Set(findings));
		expect(output.coverage).toBe('partial');
		expect(output.limitations).toContainEqual({
			claim: 'weather_comparison',
			reason: 'no_permitted_source',
		});
		expect(Object.values(output.evidence)).toHaveLength(findings.length);
		for (const evidence of Object.values(output.evidence)) {
			expect(evidence).toMatchObject({
				source: 'home_assistant_state',
				scope: 'room',
				freshnessBasis: 'last_updated',
				physicalMeasurementTime: 'unknown',
			});
		}

		expect(deps.chat).not.toHaveBeenCalled();
		expect(deps.read).not.toHaveBeenCalled();
		expect(deps.location).not.toHaveBeenCalled();
		expect(deps.config).not.toHaveBeenCalled();
	});

	it.each([
		{temperature: 16, relation: 'indoor_warmer'},
		{temperature: 23.5, relation: 'similar'},
		{temperature: 26, relation: 'indoor_cooler'},
	])(
		'uses the existing temperature comparison for $relation without weather humidity',
		async ({temperature, relation}) => {
			const data = keeping(temperatureId, weatherId);
			const weather = stateFor(data, weatherId);
			weather.attributes = {
				temperature,
				temperature_unit: '°C',
				latitude: 1,
				longitude: 2,
				friendly_name: 'Example Distant Weather',
			};
			const {output, result, deps} = await assess(data);
			expect(result.exitCode).toBe(0);
			const comparison = output.findings.find(
				(finding) => finding.kind === 'temperature_comparison',
			);
			expect(comparison).toMatchObject({relation, weatherLocality: 'unverified'});
			expect(comparison?.evidenceRefs.map((ref) => output.evidence[ref])).toEqual(
				expect.arrayContaining([
					expect.objectContaining({scope: 'room', capability: 'temperature'}),
					expect.objectContaining({
						scope: 'installation',
						source: 'home_assistant_weather_state',
						freshnessBasis: 'last_updated',
						valueC: temperature,
						physicalMeasurementTime: 'unknown',
					}),
				]),
			);
			expect(result.output).not.toMatch(/latitude|longitude|Example Distant Weather/v);
			expect(deps.chat).not.toHaveBeenCalled();
		},
	);

	it.each(['stale', 'invalid', 'ambiguous'] as const)(
		'withholds %s weather without affecting room temperature',
		async (reason) => {
			const data = keeping(temperatureId, weatherId);
			const weather = stateFor(data, weatherId);
			if (reason === 'stale') {
				weather.last_changed = '2026-10-10T19:00:00Z';
				weather.last_updated = weather.last_changed;
				weather.last_reported = new Date(now).toISOString();
			} else if (reason === 'invalid') {
				weather.attributes.temperature = '16';
			} else {
				addEntity(data, {...structuredClone(weather), entity_id: 'weather.example_second'});
			}

			const {output, deps} = await assess(data);
			expect(findingKinds(output)).toEqual(new Set(['indoor_temperature']));
			expect(output.limitations).toContainEqual({claim: 'weather_comparison', reason});
			expect(deps.chat).not.toHaveBeenCalled();
		},
	);

	it.each(['last_known_only', 'invalid', 'conflicting', 'unavailable'] as const)(
		'retains humidity with a %s temperature profile',
		async (reason) => {
			const data = keeping(temperatureId, humidityId, weatherId);
			const temperature = stateFor(data, temperatureId);
			switch (reason) {
				case 'last_known_only': {
					temperature.last_changed = '2026-10-10T19:00:00Z';
					temperature.last_updated = temperature.last_changed;
					break;
				}

				case 'invalid': {
					addEntity(data, {
						...structuredClone(temperature),
						entity_id: 'sensor.example_invalid_report',
						last_reported: null,
					});
					break;
				}

				case 'conflicting': {
					addEntity(data, {
						...structuredClone(temperature),
						entity_id: 'sensor.example_conflict',
						state: '26',
					});
					break;
				}

				case 'unavailable': {
					temperature.state = 'unavailable';
					break;
				}
			}

			const {output} = await assess(data);
			expect(findingKinds(output)).toEqual(new Set(['indoor_relative_humidity']));
			expect(output.limitations).toContainEqual({claim: 'temperature', reason});
			expect(output.limitations).toContainEqual({
				claim: 'weather_comparison',
				reason: 'missing_prerequisite',
			});
		},
	);

	it('normalises agreeing temperatures and cites each source with its own reporting basis', async () => {
		const data = keeping(temperatureId);
		const temperature = stateFor(data, temperatureId);
		temperature.last_changed = '2026-10-10T12:00:00Z';
		temperature.last_updated = temperature.last_changed;
		temperature.last_reported = '2026-10-10T19:59:30Z';
		addEntity(
			data,
			historical('sensor.example_fahrenheit', '73.4', '2026-10-10T19:59:00Z', {
				device_class: 'temperature',
				unit_of_measurement: '°F',
			}),
		);
		const {output} = await assess(data);
		const [finding] = output.findings;
		expect(output.findings).toHaveLength(1);
		expect(finding).toMatchObject({kind: 'indoor_temperature', value: 23, unit: '°C'});
		const bases = finding?.evidenceRefs.map((ref) => {
			const source = output.evidence[ref];
			return source && 'freshnessBasis' in source ? source.freshnessBasis : undefined;
		});
		expect(new Set(bases)).toEqual(new Set(['last_reported', 'last_updated']));
	});

	it.each([
		{state: 'unavailable', reason: 'unavailable'},
		{state: 'invalid value', reason: 'invalid'},
	])(
		'reports $reason evidence for an admitted source without emitting a value',
		async ({state, reason}) => {
			const data = keeping(temperatureId);
			stateFor(data, temperatureId).state = state;
			const {output, result, deps} = await assess(data);
			expect(result.exitCode).toBe(1);
			expect(output).toMatchObject({
				coverage: 'insufficient',
				findings: [],
				evidence: {},
			});
			expect(output.limitations).toContainEqual({claim: 'temperature', reason});
			expect(deps.chat).not.toHaveBeenCalled();
		},
	);

	it('uses no_evidence for unsupported sources and sources assigned to a different room', async () => {
		const data = keeping(temperatureId, presenceId);
		const registries = registriesFor(data);
		registries.areas.push({
			area_id: 'example_other_room',
			name: 'Example Other Room',
			aliases: [],
			labels: [],
		});
		registries.entities.find((entry) => entry.entity_id === temperatureId)!.area_id =
			'example_other_room';
		stateFor(data, presenceId).attributes.device_class = 'motion';
		const {output, result, deps} = await assess(data);
		expect(result.exitCode).toBe(1);
		expect(output).toMatchObject({
			coverage: 'no_evidence',
			findings: [],
			evidence: {},
			limitations: [],
		});
		expect(deps.chat).not.toHaveBeenCalled();
	});

	it('reports a stale snapshot without establishing as-of findings', async () => {
		const clock = vi.fn(() => now + 301_000).mockReturnValueOnce(now);
		const {output, result, deps} = await assess(keeping(temperatureId, lightId), {now: clock});
		expect(result.exitCode).toBe(1);
		expect(output.findings).toEqual([]);
		expect(output.limitations).toContainEqual({claim: 'temperature', reason: 'stale'});
		expect(output.limitations).toContainEqual({claim: 'light_states', reason: 'stale'});
		expect(deps.chat).not.toHaveBeenCalled();
	});
});

describe('deterministic light-state summary', () => {
	it.each([
		{states: ['on'], on: 1, off: 0},
		{states: ['off'], on: 0, off: 1},
		{states: ['on', 'off', 'on'], on: 2, off: 1},
		{states: ['off', 'off'], on: 0, off: 2},
	])(
		'counts observed light entities reporting $states without any other evidence',
		async ({states, on, off}) => {
			const data = keeping();
			for (const [index, state] of states.entries()) {
				addEntity(
					data,
					historical(`light.example_observed_${index}`, state, '2026-10-09T10:00:00Z'),
				);
			}

			const {output, result, deps} = await assess(data);
			expect(result.exitCode).toBe(0);
			expect(output.coverage).toBe('partial');
			expect(output.findings).toHaveLength(1);
			expectLightSummary(output, on, off);
			expect(output.lightingAdvice).toBeUndefined();
			expect(output.model).toEqual({status: 'not_called', reason: 'ineligible'});
			expect(deps.config).not.toHaveBeenCalled();
			expect(deps.chat).not.toHaveBeenCalled();
		},
	);

	it.each([
		{state: 'unknown', reason: 'unavailable'},
		{state: 'unavailable', reason: 'unavailable'},
		{state: 'standby', reason: 'invalid'},
	])(
		'withholds a summary when the only permitted light reports $state',
		async ({state, reason}) => {
			const data = keeping(lightId);
			stateFor(data, lightId).state = state;
			const {output, result, deps} = await assess(data);
			expect(result.exitCode).toBe(1);
			expect(output).toMatchObject({coverage: 'insufficient', findings: [], evidence: {}});
			expect(output.limitations).toContainEqual({claim: 'light_states', reason});
			expect(deps.chat).not.toHaveBeenCalled();
		},
	);

	it('counts only trustworthy binary states and reports gaps for admitted lights', async () => {
		const data = keeping(lightId);
		const staleActivity = '2026-10-08T10:00:00Z';
		const valid = stateFor(data, lightId);
		valid.last_changed = staleActivity;
		valid.last_updated = staleActivity;
		valid.last_reported = staleActivity;
		const excluded = [
			historical('light.example_unknown', 'unknown'),
			historical('light.example_unavailable', 'unavailable'),
			historical('light.example_restored', 'on', undefined, {restored: true}),
			{...historical('light.example_bad_report', 'on'), last_reported: null},
			{...historical('light.example_bad_update', 'on'), last_updated: 'not-a-date'},
			{...historical('light.example_future', 'on'), last_updated: '2026-10-10T20:00:01Z'},
		];
		for (const state of excluded) {
			addEntity(data, state);
		}

		const {output, result} = await assess(data);
		expect(output.coverage).toBe('partial');
		expectLightSummary(output, 0, 1);
		expect(output.limitations).toContainEqual({claim: 'light_states', reason: 'unavailable'});
		expect(output.limitations).toContainEqual({claim: 'light_states', reason: 'invalid'});
		for (const {entity_id: id} of excluded) {
			expect(result.output).not.toContain(id);
		}
	});

	it('keeps restored and malformed lights out of the shared projection and advice references', async () => {
		const data = keeping(...lightingIds);
		stateFor(data, lightId).state = 'on';
		addEntity(data, historical('light.example_other', 'off'));
		// Place excluded lights first to exercise reference allocation.
		addEntity(data, historical('light.example_restored', 'off', undefined, {restored: true}));
		addEntity(data, {...historical('light.example_bad_report', 'off'), last_reported: null});
		data.states = [...data.states.slice(-2), ...data.states.slice(0, -2)];
		const chat = vi.fn<AssessmentDependencies['chat']>(async () =>
			JSON.stringify({...proposal(), actions: [{lightRef: 'light_2', action: 'turn_on'}]}),
		);

		const {output} = await assess(data, {chat});
		const summary = expectLightSummary(output, 1, 1);
		const offRef = summary.evidenceRefs.find((ref) => {
			const source = output.evidence[ref];
			return source?.capability === 'light_state' && source.state === 'off';
		});
		expect(output.lightingAdvice?.lightRefs).toEqual([offRef]);
		expect(output.limitations).toContainEqual({claim: 'light_states', reason: 'invalid'});
		expect(chat).toHaveBeenCalledTimes(1);

		const request = chat.mock.calls[0]?.[0];
		const message = request?.messages.find((item) => item.role === 'user');
		expect(JSON.parse(message!.content) as unknown).toMatchObject({
			states: summary.evidenceRefs.map((ref) => ({ref, state: ref === offRef ? 'off' : 'on'})),
		});
	});

	it('excludes denied, disabled, incomplete and different-room lights from the observed scope', async () => {
		const baseline = await assess(keeping(lightId));
		const data = keeping(lightId);
		const registries = registriesFor(data);
		registries.areas.push({
			area_id: 'example_other_room',
			name: 'Example Other Room',
			aliases: [],
			labels: [],
		});
		addEntity(data, historical('light.example_denied', 'on'));
		addEntity(data, historical('light.example_disabled', 'on'));
		addEntity(data, historical('light.example_incomplete', 'on'), 'example_unknown_area');
		addEntity(data, historical('light.example_other', 'on'), 'example_other_room');
		data.policy!.deny.push({entityId: 'light.example_denied'});
		registries.entities.find((entry) => entry.entity_id === 'light.example_disabled')!.disabled_by =
			'user';

		const {result} = await assess(data);
		expect(result).toEqual(baseline.result);
		const none = await assess(keeping(temperatureId));
		expect(none.output.limitations).toContainEqual({
			claim: 'light_states',
			reason: 'no_permitted_source',
		});
	});

	it('represents a group and its overlapping member as two observed light entities', async () => {
		const data = keeping(lightId);
		addEntity(
			data,
			historical('light.example_group', 'on', undefined, {
				entity_id: [lightId, 'light.example_member'],
			}),
		);
		const {output, result} = await assess(data);
		expectLightSummary(output, 1, 1);
		expect(result.output).not.toMatch(/light\.example_|entity_id/v);
	});

	it('withholds an over-limit light selection without truncating or withholding environmental findings', async () => {
		const data = keeping(temperatureId, ...lightingIds);
		for (let index = 1; index <= 16; index++) {
			addEntity(data, historical(`light.example_extra_${index}`, 'on'));
		}

		const {output, deps} = await assess(data);
		expect(findingKinds(output)).toEqual(new Set(['indoor_temperature']));
		expect(output.limitations).toContainEqual({claim: 'light_states', reason: 'selection_limit'});
		expect(output.limitations).toContainEqual({claim: 'lighting', reason: 'selection_limit'});
		expect(deps.chat).not.toHaveBeenCalled();
	});

	it.each([
		{input: 'missing_lux', reason: 'no_permitted_source'},
		{input: 'stale_lux', reason: 'stale'},
		{input: 'invalid_lux', reason: 'invalid'},
		{input: 'conflicting_lux', reason: 'conflicting'},
		{input: 'conflicting_presence', reason: 'conflicting'},
		{input: 'missing_threshold', reason: 'missing_prerequisite'},
	])(
		'retains a light-state finding when lighting preflight reports $input',
		async ({input, reason}) => {
			const data = input === 'missing_lux' ? keeping(lightId) : keeping(...lightingIds);
			switch (input) {
				case 'stale_lux': {
					const lux = stateFor(data, sensorId);
					lux.last_changed = '2026-10-10T15:00:00Z';
					break;
				}

				case 'invalid_lux': {
					stateFor(data, sensorId).attributes.unit_of_measurement = 'invalid';
					break;
				}

				case 'conflicting_lux': {
					addEntity(
						data,
						historical('sensor.example_bright', '100', '2026-10-10T19:59:00Z', {
							device_class: 'illuminance',
							unit_of_measurement: 'lx',
						}),
					);
					break;
				}

				case 'conflicting_presence': {
					addEntity(
						data,
						historical('binary_sensor.example_clear', 'off', '2026-10-10T19:59:00Z', {
							device_class: 'occupancy',
						}),
					);
					break;
				}

				default: {
					break;
				}
			}

			const read = async () => ({
				preferences: input === 'missing_threshold' ? {...preferences, rooms: []} : preferences,
				text: undefined,
			});
			const {output, result, deps} = await assess(data, {read});
			expect(result.exitCode).toBe(0);
			expectLightSummary(output, 0, 1);
			expect(output.limitations).toContainEqual({claim: 'lighting', reason});
			expect(output.lightingAdvice).toBeUndefined();
			expect(deps.chat).not.toHaveBeenCalled();
		},
	);
});

describe('independent lighting and scoped failures', () => {
	it.each([
		{outcome: 'suggest_action', validated: 'lighting_advice'},
		{outcome: 'no_action', validated: 'no_action'},
		{outcome: 'insufficient_context', validated: 'insufficient_context'},
	] as const)(
		'retains validated lighting $outcome without environmental evidence',
		async ({outcome, validated}) => {
			const chat = vi.fn(async () => JSON.stringify(proposal(outcome)));
			const {output, result, deps} = await assess(keeping(...lightingIds), {chat});
			expect(result.exitCode).toBe(0);
			expect(output).toMatchObject({
				coverage: 'partial',
				model: {status: 'validated', outcome: validated},
			});
			const summary = expectLightSummary(output, 0, 1);
			expect(output.findings).toHaveLength(1);
			expect(chat).toHaveBeenCalledTimes(1);
			expect(deps.read).toHaveBeenCalledTimes(1);
			expect(deps.location).toHaveBeenCalledTimes(1);
			if (outcome === 'suggest_action') {
				expect(output.lightingAdvice).toMatchObject({confirmRoomUse: false});
				expect(output.lightingAdvice?.lightRefs).toEqual(summary.evidenceRefs);
				expect(result.output).not.toMatch(
					/entityId|turn_on|proposedAction|rationale|Example Lamp/v,
				);
			} else {
				expect(output.lightingAdvice).toBeUndefined();
			}
		},
	);

	it('keeps lighting conditional when occupancy and optional location are unavailable', async () => {
		const chat = vi.fn(async () => JSON.stringify(proposal('suggest_action', 'unknown')));
		const readLocation = vi.fn(async () => {
			throw new Error('example location failure');
		});
		const {output} = await assess(keeping(lightId, sensorId), {chat, location: readLocation});
		expectLightSummary(output, 0, 1);
		expect(output.lightingAdvice).toMatchObject({confirmRoomUse: true});
		expect(readLocation).toHaveBeenCalledTimes(1);
		expect(chat).toHaveBeenCalledTimes(1);
	});

	it('reports supported coverage with independent findings and eligible lighting', async () => {
		const {output, deps} = await assess(environmentData());
		expect(output.coverage).toBe('supported');
		expect(output.limitations).toEqual([]);
		expect(output.findings).toHaveLength(4);
		expectLightSummary(output, 0, 1);
		expect(output.model).toEqual({status: 'validated', outcome: 'lighting_advice'});
		expect(deps.chat).toHaveBeenCalledTimes(1);
	});

	it.each(['environment', 'lighting'] as const)(
		'contains a complete-selection limit in %s',
		async (category) => {
			const data = environmentData();
			for (let index = 0; index < 17; index++) {
				const className = category === 'environment' ? 'temperature' : 'illuminance';
				addEntity(
					data,
					historical(`sensor.example_extra_${index}`, '10', '2026-10-10T19:59:00Z', {
						device_class: className,
						unit_of_measurement: category === 'environment' ? '°C' : 'lx',
					}),
				);
			}

			const {output, result, deps} = await assess(data);
			expect(result.exitCode).toBe(0);
			expect(output.coverage).toBe('partial');
			expect(output.limitations).toContainEqual({
				claim: category === 'environment' ? 'temperature' : 'lighting',
				reason: 'selection_limit',
			});
			expect(output.findings).toHaveLength(category === 'environment' ? 1 : 4);
			expectLightSummary(output, 0, 1);
			expect(deps.chat).toHaveBeenCalledTimes(category === 'environment' ? 1 : 0);
		},
	);

	it('does not include lighting presence in the complete numeric selection', async () => {
		const data = keeping(temperatureId, ...lightingIds);
		for (let index = 0; index < 17; index++) {
			addEntity(data, {
				...stateFor(data, presenceId),
				entity_id: `binary_sensor.example_presence_${index}`,
			});
		}

		const {output, deps} = await assess(data);
		expect(findingKinds(output)).toEqual(new Set(['indoor_temperature', 'light_state_summary']));
		expect(output.limitations).toContainEqual({claim: 'lighting', reason: 'selection_limit'});
		expect(deps.chat).not.toHaveBeenCalled();
	});

	it('keeps lighting eligible through invalid environmental reporting configuration', async () => {
		const {output, deps} = await assess(environmentData(), {
			reportingPolicy: () => environmentReportingPolicySchema.parse({indoorMaxReportAgeSeconds: 0}),
		});
		expect(findingKinds(output)).toEqual(new Set(['light_state_summary']));
		expect(output.limitations).toContainEqual({
			claim: 'temperature',
			reason: 'configuration_unavailable',
		});
		expect(output.model).toEqual({status: 'validated', outcome: 'lighting_advice'});
		expect(deps.chat).toHaveBeenCalledTimes(1);
	});

	it.each(['preferences', 'model'] as const)(
		'retains findings through unavailable %s configuration',
		async (category) => {
			const error = new Error('example private configuration');
			const override =
				category === 'preferences'
					? {
							async read() {
								throw error;
							},
						}
					: {
							config() {
								throw error;
							},
						};
			const {output, result, deps} = await assess(environmentData(), override);
			expect(result.exitCode).toBe(0);
			expect(output.findings).toHaveLength(4);
			expectLightSummary(output, 0, 1);
			expect(result.output).not.toContain(error.message);
			expect(deps.chat).not.toHaveBeenCalled();
			if (category === 'preferences') {
				expect(output.limitations).toContainEqual({
					claim: 'lighting',
					reason: 'configuration_unavailable',
				});
			} else {
				expect(output.model).toEqual({status: 'not_called', reason: 'configuration_unavailable'});
				expect(output.coverage).toBe('supported');
			}
		},
	);

	it('skips inference when the request is over budget', async () => {
		const {output, result, deps} = await assess(environmentData(), {
			config: () => ({model: 'example-model', maxRequestBytes: 1}),
		});
		expect(result.exitCode).toBe(0);
		expect(output.findings).toHaveLength(4);
		expectLightSummary(output, 0, 1);
		expect(output.model).toEqual({status: 'not_called', reason: 'request_budget'});
		expect(deps.chat).not.toHaveBeenCalled();
	});

	it.each(['ECONNREFUSED', 'ETIMEDOUT'])(
		'keeps identical deterministic evidence after %s',
		async (code) => {
			const baseline = await assess(environmentData());
			const chat = vi.fn(async () => {
				throw Object.assign(new Error('example private transport failure'), {code});
			});
			const {output, result} = await assess(environmentData(), {chat});
			expect(result.exitCode).toBe(0);
			expect(semanticFindings(output)).toEqual(semanticFindings(baseline.output));
			expect(output.coverage).toBe(baseline.output.coverage);
			expect(output.model).toEqual({status: 'unavailable'});
			expect(output.lightingAdvice).toBeUndefined();
			expect(result.output).not.toContain('example private transport failure');
			expect(chat).toHaveBeenCalledTimes(1);
		},
	);

	it.each([
		{response: '{', reason: 'invalid_output'},
		{
			response: JSON.stringify({
				...proposal(),
				actions: [{lightRef: 'light_99', action: 'turn_on'}],
			}),
			reason: 'unsupported_proposal',
		},
	])('isolates $reason from deterministic findings', async ({response, reason}) => {
		const chat = vi.fn(async () => response);
		const {output, result} = await assess(environmentData(), {chat});
		expect(result.exitCode).toBe(0);
		expect(output.findings).toHaveLength(4);
		expectLightSummary(output, 0, 1);
		expect(output.model).toEqual({status: 'rejected', reason});
		expect(output.lightingAdvice).toBeUndefined();
		expect(chat).toHaveBeenCalledTimes(1);
	});

	it('rechecks lighting after inference while keeping the original snapshot findings', async () => {
		let clock = now;
		const chat = vi.fn(async () => {
			clock += 1_801_000;
			return JSON.stringify(proposal());
		});
		const baseline = await assess(environmentData());
		const {output, result} = await assess(environmentData(), {chat, now: () => clock});
		expect(result.exitCode).toBe(0);
		expect(output.capturedAt).toBe(new Date(now).toISOString());
		expect(semanticFindings(output)).toEqual(semanticFindings(baseline.output));
		expect(output.model).toEqual({status: 'rejected', reason: 'evidence_expired'});
		expect(output.lightingAdvice).toBeUndefined();
		expect(chat).toHaveBeenCalledTimes(1);
	});
});

describe('adaptive room boundaries', () => {
	it.each([
		{removed: [weatherId], lost: ['temperature_comparison']},
		{removed: [humidityId], lost: ['indoor_relative_humidity']},
		{
			removed: environmentIds,
			lost: ['indoor_temperature', 'indoor_relative_humidity', 'temperature_comparison'],
		},
		{removed: lightingIds, lost: ['light_state_summary']},
	])('preserves independent conclusions after removing $removed', async ({removed, lost}) => {
		const baseline = await assess(environmentData());
		const data = environmentData();
		data.states = data.states.filter((state) => !removed.includes(state.entity_id));
		const {output, deps} = await assess(data);
		expect(semanticFindings(output)).toEqual(
			semanticFindings(baseline.output).filter((finding) => !lost.includes(finding.kind)),
		);
		if (removed.includes(lightId)) {
			expect(deps.chat).not.toHaveBeenCalled();
			expect(output.lightingAdvice).toBeUndefined();
		} else {
			expect(deps.chat).toHaveBeenCalledTimes(1);
			expect(output.lightingAdvice).toEqual(baseline.output.lightingAdvice);
		}
	});

	it('makes explicitly denied sources invisible in the result and model request', async () => {
		const baselineChat = vi.fn(async () => JSON.stringify(proposal()));
		const otherChat = vi.fn(async () => JSON.stringify(proposal()));
		const baseline = await assess(environmentData(), {chat: baselineChat});
		const data = environmentData();
		const denied = [
			{...stateFor(data, lightId), entity_id: 'light.example_denied'},
			{...stateFor(data, sensorId), entity_id: 'sensor.example_denied_lux'},
			{...stateFor(data, temperatureId), entity_id: 'sensor.example_denied_temperature'},
			{...stateFor(data, weatherId), entity_id: 'weather.example_denied'},
		];
		for (const state of denied) {
			addEntity(data, state);
			data.policy!.deny.push({entityId: state.entity_id});
		}

		const compared = await assess(data, {chat: otherChat});
		expect(compared.result).toEqual(baseline.result);
		expect(otherChat.mock.calls).toEqual(baselineChat.mock.calls);
		expect(otherChat).toHaveBeenCalledTimes(1);
	});

	it.each(['duplicate', 'unknown_room', 'ambiguous_room', 'registry_failure'] as const)(
		'fails closed for %s',
		async (failure) => {
			const data = environmentData();
			switch (failure) {
				case 'duplicate': {
					data.states.push(structuredClone(stateFor(data, temperatureId)));
					break;
				}

				case 'unknown_room': {
					registriesFor(data).areas[0]!.name = 'Example Unmatched Room';
					break;
				}

				case 'ambiguous_room': {
					const registries = registriesFor(data);
					registries.areas.push({...registries.areas[0]!, area_id: 'example_ambiguous'});
					break;
				}

				case 'registry_failure': {
					data.registries = {status: 'unavailable'};
					break;
				}
			}

			const {output, result, deps} = await assess(data);
			expect(result.exitCode).toBe(1);
			expect(output).toMatchObject({coverage: 'unavailable', findings: [], evidence: {}});
			expect(deps.chat).not.toHaveBeenCalled();
			expect(deps.read).not.toHaveBeenCalled();
		},
	);

	it.each([
		['--goal', 'adaptive_room'],
		['--area', '', '--goal', 'adaptive_room'],
		['--area', 'Example Room', '--goal', 'adaptive_room', '--goal', 'lighting_comfort'],
	])('rejects invalid adaptive arguments %j without collection', async (...args) => {
		const deps = dependencies(environmentData());
		const result = await runAssessmentCli(args, deps);
		expect(result.exitCode).toBe(2);
		expect(result.output).toContain('adaptive_room');
		expect(deps.collect).not.toHaveBeenCalled();
	});
});
