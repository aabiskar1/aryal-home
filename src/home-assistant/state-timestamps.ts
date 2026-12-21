import {historyTimestampSchema} from './history-schemas.js';

type StateTimestamps = {
	last_changed: unknown;
	last_updated: unknown;
	last_reported?: unknown;
};

const parseTimestamp = (input: unknown) => {
	const parsed = historyTimestampSchema.safeParse(input);
	if (!parsed.success) {
		return undefined;
	}

	// Date.parse truncates the sub-millisecond digits Home Assistant can supply.
	const remainder = /\.\d{3}(?<remainder>\d*[1-9])/v.exec(parsed.data)?.groups?.remainder ?? '';
	return {milliseconds: Date.parse(parsed.data), remainder};
};

/** HA activity timestamps are not physical measurement times. Missing reports stay missing. */
export const areStateTimestampsValid = (state: StateTimestamps, now: number): boolean => {
	if (!Number.isFinite(now)) {
		return false;
	}

	const timestamps = [
		state.last_changed,
		state.last_updated,
		...(Object.hasOwn(state, 'last_reported') ? [state.last_reported] : []),
	];
	let previous: ReturnType<typeof parseTimestamp>;
	for (const value of timestamps) {
		const time = parseTimestamp(value);
		if (
			time === undefined ||
			time.milliseconds > now ||
			(time.milliseconds === now && time.remainder !== '') ||
			(previous !== undefined &&
				(time.milliseconds < previous.milliseconds ||
					(time.milliseconds === previous.milliseconds && time.remainder < previous.remainder)))
		) {
			return false;
		}

		previous = time;
	}

	return true;
};
