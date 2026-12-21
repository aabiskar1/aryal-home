import type {AuditData} from '../audit/collection.js';
import {resolveRegistryArea} from '../home-assistant/area.js';
import {discoverEntities, type DiscoveredEntity} from '../home-assistant/discovery.js';
import {observationRegistry} from '../observations/registry.js';
import {resolveEntityPolicy} from '../policy/resolver.js';

export type PreparedAssessmentRoom = {
	areaId: string;
	lighting: DiscoveredEntity[];
	indoor: DiscoveredEntity[];
	weather: DiscoveredEntity[];
};

export class AssessmentSelectionLimitError extends Error {}

export const isUnavailableState = (state: string): boolean =>
	state === 'unknown' || state === 'unavailable';

export const prepareAssessmentRoom = (data: AuditData, area: string): PreparedAssessmentRoom => {
	if (new Set(data.states.map((state) => state.entity_id)).size !== data.states.length) {
		throw new Error('Duplicate state identity.');
	}

	const {area_id: areaId} = resolveRegistryArea(data.registries, area);
	const candidates = discoverEntities(data.states, data.registries).flatMap((entity) => {
		if (entity.metadata.status !== 'available') {
			return [];
		}

		if (entity.domain === 'weather') {
			return [{entity, isLighting: false, isIndoor: false}];
		}

		if (entity.metadata.areaId !== areaId) {
			return [];
		}

		const deviceClass = entity.homeAssistantState.attributes.device_class;
		const observation = observationRegistry.find(
			entity.domain,
			typeof deviceClass === 'string' ? deviceClass : undefined,
		);
		const isPresence =
			observation?.deviceClass === 'presence' || observation?.deviceClass === 'occupancy';
		const isLighting =
			entity.domain === 'light' || observation?.deviceClass === 'illuminance' || isPresence;
		const isIndoor =
			observation?.deviceClass === 'temperature' ||
			observation?.deviceClass === 'humidity' ||
			isPresence;
		return isLighting || isIndoor ? [{entity, isLighting, isIndoor}] : [];
	});

	// This temporary view checks permission for availability diagnostics only. The resolver still
	// enforces deny and disablement. Every projection below receives the original state.
	const exposure = resolveEntityPolicy(
		candidates.map(({entity}) =>
			isUnavailableState(entity.homeAssistantState.state)
				? {
						...entity,
						homeAssistantState: {...entity.homeAssistantState, state: 'read_only_availability'},
					}
				: entity,
		),
		data.policy ?? {version: 1, allow: [], deny: []},
	);
	const room: PreparedAssessmentRoom = {areaId, lighting: [], indoor: [], weather: []};
	for (const {entity, isLighting, isIndoor} of candidates) {
		if (
			!exposure.allowedEntityIds.has(entity.entityId) ||
			exposure.deniedEntityIds.has(entity.entityId)
		) {
			continue;
		}

		if (isLighting) {
			room.lighting.push(entity);
		}

		if (isIndoor) {
			room.indoor.push(entity);
		}

		if (entity.domain === 'weather') {
			room.weather.push(entity);
		}
	}

	return room;
};
