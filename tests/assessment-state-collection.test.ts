import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {collectAuditData, type AuditData} from '../src/audit/collection.js';
import {runAssessmentCli} from '../src/cli/assess-home.js';
import {loadEntityPolicy} from '../src/config/policy.js';
import {getHomeAssistantRegistries} from '../src/home-assistant/registry-client.js';
import {addEntity, assessmentData, now, preferences, proposal} from './assessment-fixture.js';
import {
	environmentData,
	environmentProposal,
	humidityId,
	registriesFor,
	stateFor,
	temperatureId,
} from './environment-fixture.js';
import {historical, location, sensorId} from './lighting-learning-fixture.js';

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
