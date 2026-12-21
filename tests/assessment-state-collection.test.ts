import {Buffer} from 'node:buffer';
import {constants} from 'node:fs';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {collectAuditData, type AuditData} from '../src/audit/collection.js';
import {runAssessmentCli} from '../src/cli/assess-home.js';
import {loadEntityPolicy} from '../src/config/policy.js';
import {getHomeAssistantRegistries} from '../src/home-assistant/registry-client.js';
import {resolveRegistryArea} from '../src/home-assistant/area.js';
import {discoverEntities} from '../src/home-assistant/discovery.js';
import {readThresholdPreferences} from '../src/lighting-thresholds/preferences.js';
import {resolveEntityPolicy} from '../src/policy/resolver.js';
import {
	addEntity,
	assessmentData,
	now,
	preferences,
	presenceId,
	proposal,
} from './assessment-fixture.js';
import {
	environmentData,
	environmentProposal,
	humidityId,
	registriesFor,
	stateFor,
	temperatureId,
} from './environment-fixture.js';
import {historical, location, sensorId} from './lighting-learning-fixture.js';

const files = vi.hoisted(() => ({
	open: vi.fn(),
	rename: vi.fn(),
	unlink: vi.fn(),
	writeFile: vi.fn(),
}));
vi.mock('node:fs/promises', () => files);
vi.mock(import('../src/home-assistant/discovery.js'), async (original) => {
	const module = await original();
	return {...module, discoverEntities: vi.fn(module.discoverEntities)};
});
vi.mock(import('../src/home-assistant/area.js'), async (original) => {
	const module = await original();
	return {...module, resolveRegistryArea: vi.fn(module.resolveRegistryArea)};
});
vi.mock(import('../src/policy/resolver.js'), async (original) => {
	const module = await original();
	return {...module, resolveEntityPolicy: vi.fn(module.resolveEntityPolicy)};
});

const http = vi.hoisted(() => ({get: vi.fn(), json: vi.fn(), post: vi.fn()}));
vi.mock('got', () => ({default: {extend: () => ({get: http.get, post: http.post})}}));
vi.mock('../src/config/policy.js', () => ({loadEntityPolicy: vi.fn()}));
vi.mock('../src/home-assistant/registry-client.js', () => ({getHomeAssistantRegistries: vi.fn()}));

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv('HA_URL', 'https://ha.example.test');
	vi.stubEnv('HA_TOKEN', 'example-assessment-token');
	http.get.mockReturnValue({json: http.json});
});
afterEach(() => vi.unstubAllEnvs());

const run = async (data: AuditData, answer: unknown, goal = 'environment_comfort') => {
	http.json.mockResolvedValue(data.states);
	vi.mocked(loadEntityPolicy).mockResolvedValue(data.policy!);
	vi.mocked(getHomeAssistantRegistries).mockResolvedValue(data.registries);
	const chat = vi.fn(async () => JSON.stringify(answer));
	const result = await runAssessmentCli(['--area', 'Example Room', '--goal', goal], {
		collect: collectAuditData,
		read: async () => ({preferences, text: undefined}),
		location: async () => location,
		chat,
		config: () => ({model: 'example-model', maxRequestBytes: 24_576}),
		now: () => now,
	});
	expect(http.get).toHaveBeenCalledExactlyOnceWith('states');
	expect(http.post).not.toHaveBeenCalled();
	return {result, output: JSON.parse(result.output) as unknown, chat};
};

describe('timestamp isolation through production state collection', () => {
	it.each(['denied', 'irrelevant', 'different-room'])(
		'retains usable environmental evidence with a %s invalid source',
		async (scope) => {
			const data = environmentData();
			const id = 'sensor.example_unrelated';
			const isInAnotherRoom = scope === 'different-room';
			if (isInAnotherRoom) {
				registriesFor(data).areas.push({
					area_id: 'example_other_area',
					name: 'Example Other Room',
					aliases: [],
					labels: [],
				});
			}

			addEntity(
				data,
				{
					...historical(id, '47', '2026-10-10T19:59:00Z', {
						device_class: scope === 'irrelevant' ? 'illuminance' : 'temperature',
						unit_of_measurement: scope === 'irrelevant' ? 'lx' : '°C',
						friendly_name: 'Example Metadata Marker',
						extra: 'example-private-attribute',
					}),
					last_reported: '2026-10-10T19:58:59Z',
				},
				isInAnotherRoom ? 'example_other_area' : undefined,
			);
			if (scope === 'denied') {
				data.policy!.deny.push({entityId: id});
			}

			const {result, output, chat} = await run(data, environmentProposal());

			expect(result.exitCode).toBe(0);
			expect(output).toMatchObject({
				context: {
					observations: expect.arrayContaining([
						expect.objectContaining({deviceClass: 'temperature', value: 23}),
					]) as unknown,
				},
				decision: {
					validation: 'accepted',
					limitations: ['weather_locality_unverified'],
					executionAuthority: 'none',
				},
			});
			expect(chat).toHaveBeenCalledTimes(1);
			const visible = result.output + JSON.stringify(chat.mock.calls);
			for (const marker of [
				id,
				'Example Metadata Marker',
				'example-private-attribute',
				'example_other_area',
				'19:58:59Z',
			]) {
				expect(visible).not.toContain(marker);
			}
		},
	);

	it('preserves independent lighting when an unrelated timestamp is malformed', async () => {
		const data = environmentData();
		stateFor(data, temperatureId).last_updated = null;

		const {result, output, chat} = await run(data, proposal(), 'lighting_comfort');

		expect(result.exitCode).toBe(0);
		expect(output).toMatchObject({
			decision: {outcome: 'suggest_action', validation: 'accepted', executionAuthority: 'none'},
		});
		expect(chat).toHaveBeenCalledTimes(1);
	});

	it('rejects selected illuminance with an impossible change date', async () => {
		const data = assessmentData();
		stateFor(data, sensorId).last_changed = '2026-02-30T12:00:00Z';

		const {result, output, chat} = await run(data, proposal(), 'lighting_comfort');

		expect(result.exitCode).toBe(1);
		expect(output).toMatchObject({
			context: {
				observations: expect.arrayContaining([
					expect.objectContaining({deviceClass: 'illuminance', status: 'invalid', value: null}),
				]) as unknown,
			},
			decision: {outcome: 'insufficient_context', model: 'not_called'},
		});
		expect(chat).not.toHaveBeenCalled();
	});

	it('uses the update fallback only when the selected report is absent', async () => {
		const data = environmentData();
		expect(Object.hasOwn(stateFor(data, temperatureId), 'last_reported')).toBe(false);
		const {result, output} = await run(data, environmentProposal());

		expect(result.exitCode).toBe(0);
		expect(output).toMatchObject({
			context: {
				observations: expect.arrayContaining([
					expect.objectContaining({
						deviceClass: 'temperature',
						freshnessBasis: 'last_updated',
						freshness: 'recently_reported',
					}),
				]) as unknown,
			},
		});
	});

	it.each([
		{last_reported: 'not-a-timestamp'},
		{last_reported: null},
		{last_reported: 123},
		{last_reported: {unexpected: 'example-private-report'}},
		{last_reported: '2026-10-10T19:58:59Z'},
		{last_reported: '2026-10-10T20:00:01Z'},
	])('blocks an invalid supplied report without update fallback %#', async (fields) => {
		const data = environmentData();
		Object.assign(stateFor(data, temperatureId), fields);
		data.policy!.deny.push({entityId: humidityId});

		const {result, output, chat} = await run(data, environmentProposal());

		expect(result.exitCode).toBe(1);
		expect(output).toMatchObject({
			context: {
				observations: expect.arrayContaining([
					expect.objectContaining({
						deviceClass: 'temperature',
						status: 'invalid',
						value: null,
						freshnessBasis: 'last_reported',
						freshness: 'unavailable_or_invalid',
					}),
				]) as unknown,
			},
			decision: {
				outcome: 'insufficient_context',
				model: 'not_called',
				limitations: expect.arrayContaining(['indoor_temperature_unusable']) as unknown,
			},
		});
		expect(chat).not.toHaveBeenCalled();
		expect(result.output).not.toContain('example-private-report');
	});

	it.each([
		{last_changed: null},
		{last_updated: '2026-02-30T19:59:00Z'},
		{last_updated: '2026-10-10T19:58:59Z'},
		{last_updated: '2026-10-10T20:00:01Z'},
	])(
		'keeps usable humidity alongside invalid required temperature timestamps %#',
		async (fields) => {
			const data = environmentData();
			Object.assign(stateFor(data, temperatureId), fields);
			const {result, output, chat} = await run(
				data,
				environmentProposal({
					category: 'humidity_comparison',
					temperatureRelation: 'not_compared',
					humidityRelation: 'indoor_higher',
					evidenceRefs: ['indoor_3', 'weather_1', 'outdoor_humidity'],
				}),
			);

			expect(result.exitCode).toBe(0);
			expect(output).toMatchObject({
				decision: {
					outcome: 'insight',
					validation: 'accepted',
					limitations: expect.arrayContaining(['indoor_temperature_unusable']) as unknown,
					insights: [{category: 'humidity_comparison'}],
				},
			});
			expect(chat).toHaveBeenCalledTimes(1);
		},
	);

	it('rejects a malformed state envelope before assessment', async () => {
		const data = environmentData();
		Object.assign(stateFor(data, temperatureId), {attributes: null});

		const {result, output, chat} = await run(data, environmentProposal());

		expect(result.exitCode).toBe(1);
		expect(output).toMatchObject({
			outcome: 'insufficient_context',
			issues: ['context_unavailable_or_invalid'],
		});
		expect(chat).not.toHaveBeenCalled();
	});
});

describe('adaptive room through production state collection', () => {
	it('collects and prepares once, uses read-only preferences, and makes only one lighting attempt', async () => {
		const data = environmentData();
		const original = structuredClone(data);
		http.json.mockResolvedValue(data.states);
		vi.mocked(loadEntityPolicy).mockResolvedValue(data.policy!);
		vi.mocked(getHomeAssistantRegistries).mockResolvedValue(data.registries);
		const content = Buffer.from(JSON.stringify(preferences));
		const preferenceFile = {
			stat: vi.fn(async () => ({isFile: () => true, nlink: 1, size: content.length})),
			read: vi.fn(async (buffer: Uint8Array) => ({bytesRead: content.copy(buffer)})),
			close: vi.fn(async () => undefined),
			writeFile: vi.fn(),
		};
		files.open.mockResolvedValue(preferenceFile);
		const read = vi.fn(readThresholdPreferences);
		const getLocation = vi.fn(async () => location);
		const chat = vi.fn(async () => JSON.stringify(proposal()));

		const result = await runAssessmentCli(['--area', 'Example Room', '--goal', 'adaptive_room'], {
			collect: collectAuditData,
			read,
			location: getLocation,
			chat,
			config: () => ({model: 'example-model', maxRequestBytes: 24_576}),
			now: () => now,
		});

		expect(result.exitCode).toBe(0);
		expect(JSON.parse(result.output) as unknown).toMatchObject({
			capturedAt: new Date(now).toISOString(),
			coverage: 'supported',
			model: {status: 'validated', outcome: 'lighting_advice'},
			executionAuthority: 'none',
		});
		expect(result.output).not.toMatch(
			/entityId|target|proposedAction|turn_on|Example Room|Example Lamp|example-assessment-token/v,
		);
		expect(chat).toHaveBeenCalledTimes(1);
		expect(read).toHaveBeenCalledTimes(1);
		expect(getLocation).toHaveBeenCalledTimes(1);
		expect(http.get).toHaveBeenCalledExactlyOnceWith('states');
		expect(http.post).not.toHaveBeenCalled();
		expect(getHomeAssistantRegistries).toHaveBeenCalledTimes(1);
		expect(loadEntityPolicy).toHaveBeenCalledTimes(1);
		expect(discoverEntities).toHaveBeenCalledTimes(1);
		expect(resolveRegistryArea).toHaveBeenCalledTimes(1);
		expect(resolveEntityPolicy).toHaveBeenCalledTimes(1);
		expect(files.open).toHaveBeenCalledExactlyOnceWith(
			'config/lighting-thresholds.json',
			constants.O_RDONLY + constants.O_NOFOLLOW,
		);
		expect(preferenceFile.writeFile).not.toHaveBeenCalled();
		expect(files.rename).not.toHaveBeenCalled();
		expect(files.unlink).not.toHaveBeenCalled();
		expect(files.writeFile).not.toHaveBeenCalled();
		expect(data).toEqual(original);
	});

	it('reports only observed light states with last-known indoor readings, usable weather and stale lux', async () => {
		const data = environmentData();
		data.states = data.states.filter((state) => state.entity_id !== presenceId);
		for (const id of [temperatureId, humidityId, sensorId]) {
			const state = stateFor(data, id);
			state.last_changed = '2026-10-10T16:00:00Z';
			state.last_updated = state.last_changed;
		}

		addEntity(data, historical('light.example_second', 'on', '2026-10-10T10:00:00Z'));
		const {result, output, chat} = await run(data, proposal(), 'adaptive_room');
		expect(result.exitCode).toBe(0);
		expect(output).toMatchObject({
			coverage: 'partial',
			findings: [
				{
					kind: 'light_state_summary',
					onCount: 1,
					offCount: 1,
					evidenceRefs: ['light_1', 'light_2'],
				},
			],
			evidence: {
				light_1: {capability: 'light_state', freshnessBasis: 'snapshot', state: 'off'},
				light_2: {capability: 'light_state', freshnessBasis: 'snapshot', state: 'on'},
			},
			limitations: [
				{claim: 'temperature', reason: 'last_known_only'},
				{claim: 'humidity', reason: 'last_known_only'},
				{claim: 'weather_comparison', reason: 'missing_prerequisite'},
				{claim: 'lighting', reason: 'stale'},
			],
			model: {status: 'not_called', reason: 'ineligible'},
			executionAuthority: 'none',
		});
		expect(output).not.toHaveProperty('lightingAdvice');
		expect(chat).not.toHaveBeenCalled();
		expect(getHomeAssistantRegistries).toHaveBeenCalledTimes(1);
		expect(loadEntityPolicy).toHaveBeenCalledTimes(1);
		expect(discoverEntities).toHaveBeenCalledTimes(1);
		expect(resolveRegistryArea).toHaveBeenCalledTimes(1);
		expect(resolveEntityPolicy).toHaveBeenCalledTimes(1);
	});

	it.each(['invalid states', 'unreadable policy'] as const)(
		'fails closed before inference for %s',
		async (failure) => {
			const data = environmentData();
			if (failure === 'invalid states') {
				Object.assign(stateFor(data, temperatureId), {attributes: null});
			} else {
				vi.mocked(loadEntityPolicy).mockRejectedValueOnce(
					new Error('private example policy error'),
				);
			}

			const {result, output, chat} = await run(data, proposal(), 'adaptive_room');
			expect(result.exitCode).toBe(1);
			expect(output).toMatchObject({
				coverage: 'unavailable',
				findings: [],
				model: {status: 'not_called'},
				executionAuthority: 'none',
			});
			expect(chat).not.toHaveBeenCalled();
			expect(result.output).not.toContain('private example policy error');
		},
	);
});
