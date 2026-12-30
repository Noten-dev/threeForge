import { SimulationWorker } from '../../src/threeForge.js';
import { createBackgroundModel } from './background-model.js';

export function createBackground(count, seed = 1) {
	if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Количество фоновых объектов');
	const runner = new SimulationWorker({
		url: new URL('./background-worker.js', import.meta.url),
		init: { count, seed }, fallback: createBackgroundModel
	});
	return {
		advanceTo(tick) { runner.advanceTo(tick); },
		get pending() { return runner.stats.pending; },
		get stats() {
			const { status, tick, pending, value, ms, error } = runner.stats;
			return { status, tick, pending, count, checksum: value?.checksum ?? 0, ms, error };
		},
		dispose() { runner.dispose(); }
	};
}
