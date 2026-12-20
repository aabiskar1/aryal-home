import {z} from 'zod';

// Keep source identity and state shape validated. Timestamp fields remain untrusted until
// the selected evidence or execution target is checked against its own clock.
const requiredTimestamp = z.unknown().refine((value) => value !== undefined);
export const homeAssistantStateSchema = z.object({
	entity_id: z.string(),
	state: z.string(),
	attributes: z.record(z.string(), z.unknown()),
	last_changed: requiredTimestamp,
	last_updated: requiredTimestamp,
	last_reported: z.unknown().optional(),
});

export const homeAssistantStatesSchema = z.array(homeAssistantStateSchema);

export type HomeAssistantState = z.infer<typeof homeAssistantStateSchema>;
