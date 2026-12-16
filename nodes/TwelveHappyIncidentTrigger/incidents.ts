import type { IDataObject } from 'n8n-workflow';

/** What a poll remembers between runs, per kind of event. Small: ids and one time. */
export interface OpenedState {
	/** opened_at of the newest incident seen. */
	at: string;
	/** The ids of the incidents seen at exactly that time (two can open in the same second). */
	ids: string[];
}

export interface ResolvedState extends OpenedState {
	/** The ids that were open at the last poll. `at` and `ids` are the same marker as for opened: incidents that opened and closed between two polls were never in this list. */
	open: string[];
}

export interface PollData {
	opened?: OpenedState;
	resolved?: ResolvedState;
}

const time = (row: IDataObject, field: string): number => Date.parse(String(row[field] ?? '')) || 0;

/** An incident inside a maintenance window: recorded, never alerted, so never a trigger. */
export const isSuppressed = (row: IDataObject): boolean => row.suppressed === true;

/**
 * The incidents opened since the last poll, oldest first, and the state to keep. `rows` are the incidents opened at
 * or after `state.at` (the API's `from` is inclusive), in any order.
 */
export function newlyOpened(rows: IDataObject[], state: OpenedState): { fresh: IDataObject[]; next: OpenedState } {
	const seen = new Set(state.ids);
	const fresh = rows
		.filter((r) => !seen.has(String(r.id)) && !isSuppressed(r))
		.sort((a, b) => time(a, 'opened_at') - time(b, 'opened_at'));

	// Every row advances the marker, a suppressed one too: it is passed over once, not looked at forever.
	let at = state.at;
	for (const r of rows) {
		if (r.opened_at && time(r, 'opened_at') > Date.parse(at)) at = String(r.opened_at);
	}
	const ids = new Set<string>(at === state.at ? state.ids : []);
	for (const r of rows) {
		if (r.opened_at && time(r, 'opened_at') === Date.parse(at)) ids.add(String(r.id));
	}

	return { fresh, next: { at, ids: [...ids] } };
}

/** The ids that were open at the last poll and no longer are. */
export function noLongerOpen(before: string[], nowOpen: IDataObject[]): string[] {
	const open = new Set(nowOpen.map((r) => String(r.id)));
	return before.filter((id) => !open.has(id));
}

/** Resolved incidents, oldest resolution first, without the suppressed ones. */
export function resolvedOnly(rows: IDataObject[]): IDataObject[] {
	return rows
		.filter((r) => r.status === 'closed' && !isSuppressed(r))
		.sort((a, b) => time(a, 'closed_at') - time(b, 'closed_at'));
}
