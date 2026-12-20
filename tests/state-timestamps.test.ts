import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {homeAssistantStateSchema} from '../src/home-assistant/schemas.js';
import {createHomeAssistantStateReader} from '../src/home-assistant/state-reader.js';
import {areStateTimestampsValid} from '../src/home-assistant/state-timestamps.js';

const http = vi.hoisted(() => ({json: vi.fn(), post: vi.fn(), get: vi.fn()}));
vi.mock('got', () => ({default: {extend: () => ({get: http.get, post: http.post})}}));
const now = Date.parse('2026-10-10T20:00:00Z');
const state = () => ({
	entity_id: 'sensor.example_temperature',
	state: '20',
	attributes: {},
	last_changed: '2026-10-09T15:00:00Z',
	last_updated: '2026-10-10T19:30:00Z',
});
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	vi.clearAllMocks();
	http.get.mockReturnValue({json: http.json});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe('strict optional Home Assistant reporting timestamps', () => {
	it('preserves change/update fields and does not invent an absent last_reported', () => {
		const parsed = homeAssistantStateSchema.parse(state());
		expect(parsed).toEqual(state());
		expect(Object.hasOwn(parsed, 'last_reported')).toBe(false);
	});
	it('retains an explicitly provided report and accepts equivalent timezone offsets', () => {
		const raw = {...state(), last_reported: '2026-10-10T20:59:00+01:00'};
		const parsed = homeAssistantStateSchema.parse(raw);
		expect(parsed).toEqual(raw);
		expect(areStateTimestampsValid(parsed, now)).toBe(true);
	});
	it.each([
		'not-a-timestamp',
		'2026-10-10T19:59:00',
		'',
		null,
		123,
		{},
		'2026-10-10T20:00:00.000001Z',
	])(
		'preserves an invalid supplied report %j and rejects it as timestamp evidence',
		(last_reported) => {
			const raw = {...state(), last_reported};
			const parsed = homeAssistantStateSchema.parse(raw);
			expect(parsed).toEqual(raw);
			expect(areStateTimestampsValid(parsed, now)).toBe(false);
		},
	);
	it.each([
		{last_changed: 'bad'},
		{last_updated: '2026-10-10'},
		{last_changed: '2026-10-10T19:31:00Z'},
		{last_reported: '2026-10-10T19:29:59Z'},
		{last_updated: '2026-10-10T20:00:00.001Z'},
		{last_changed: '2026-10-10T20:00:00.001Z', last_updated: '2026-10-10T20:00:00.001Z'},
		{last_changed: '2026-02-30T10:00:00Z'},
		{last_updated: null},
		{last_changed: '2026-10-10T19:30:00.123002Z', last_updated: '2026-10-10T19:30:00.123001Z'},
	])('rejects invalid ordering, malformed and future change/update timestamps %#', (fields) => {
		const parsed = homeAssistantStateSchema.parse({...state(), ...fields});
		expect(areStateTimestampsValid(parsed, now)).toBe(false);
	});
	it.each(['true', 'false'])(
		'only GETs states and preserves invalid evidence alongside valid states with DRY_RUN=%s',
		async (dryRun) => {
			vi.stubEnv('DRY_RUN', dryRun);
			const raw = {...state(), last_reported: '2026-10-10T19:59:00Z'};
			http.json.mockResolvedValue([raw]);
			const read = createHomeAssistantStateReader('https://ha.example.test', 'example-test-token');
			expect(await read()).toEqual([raw]);
			expect(http.get).toHaveBeenCalledExactlyOnceWith('states');
			expect(http.post).not.toHaveBeenCalled();
			const unrelated = {...state(), entity_id: 'sensor.example_other', last_reported: null};
			http.json.mockResolvedValue([raw, unrelated]);
			await expect(read()).resolves.toEqual([raw, unrelated]);
			expect(http.post).not.toHaveBeenCalled();
		},
	);

	it.each([{entity_id: 12}, {state: null}, {attributes: []}, {last_changed: undefined}])(
		'still rejects a malformed required state shape %#',
		(fields) => {
			expect(homeAssistantStateSchema.safeParse({...state(), ...fields}).success).toBe(false);
		},
	);
});
