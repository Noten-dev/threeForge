/** Aggregate independent hardware runs. Never pool frames or substitute CPU time for missing GPU samples. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
assert.ok(files.length >= 3 && files.length === new Set(files).size,
	'Usage: node src/tools/dev/showcase-baseline.mjs run1.json run2.json run3.json […]');
const runs = files.map(file => JSON.parse(readFileSync(file, 'utf8')));
const { mode, config: firstConfig, environment, graphics, variants } = runs[0];
assert.ok(['baseline', 'vegetation', 'startup'].includes(mode), `Unsupported hardware report: ${mode}`);
function sharedConfig(config) {
	if (mode !== 'startup') return config;
	const { startup, ...common } = config;
	return common;
}
const config = sharedConfig(firstConfig);
assert.equal(config.samplesPerZone, 60, 'Aggregate full hardware series, not --quick smoke checks');
const strategies = ['globalGrow', 'globalRebuild', 'spatialGrow', 'spatialRebuild'];
const transitionLabels = ['afterBoundary', 'teleport', 'return'];
const pumpLabels = ['beforeBoundary', ...transitionLabels];
const orderCounts = Array(strategies.length).fill(0);
for (const run of runs) {
	if (mode === 'vegetation') {
		assert.equal(run.schemaVersion, 3, 'Vegetation requires schemaVersion 3 with balanced orders and rendered transitions');
	} else assert.ok(run.schemaVersion === 2 || run.schemaVersion === 3, 'Unsupported baseline schema');
	assert.equal(run.mode, mode);
	assert.equal(run.config.backend, 'hardware');
	assert.deepEqual(sharedConfig(run.config), config);
	assert.deepEqual(run.environment, environment);
	assert.deepEqual(run.graphics, graphics);
	if (mode === 'startup') {
		assert.equal(run.schemaVersion, 3);
		assert.equal(config.startupFrames, 60);
		assert.ok(['cold', 'warm'].includes(run.config.startup));
		assert.equal(run.startup.warmup, run.config.startup === 'warm');
		assert.ok(run.startup.handsDrawn > 0 && run.startup.horizontalDistance > 0, 'Missing hands or movement');
		validateSeries(run.startup.firstGameplay);
		validateSeries(run.startup.firstMovement);
	} else if (mode === 'baseline') {
		assert.deepEqual(run.route.map(v => v.zone), config.route.map(v => v.zone));
		assert.deepEqual(run.variants.map(v => v.variant), variants.map(v => v.variant));
		assert.deepEqual(run.variants.map(v => v.chunks), variants.map(v => v.chunks));
		for (const leg of [...run.route, ...run.variants]) validateSeries(leg);
	} else {
		const { vegetationOrder: order } = run;
		assert.ok(Number.isInteger(order) && order >= 0 && order < strategies.length, 'Invalid vegetationOrder');
		orderCounts[order]++;
		assert.deepEqual(run.vegetation.map(v => v.variant),
			[0, 1, 3, 2].map(i => strategies[(i + order) % strategies.length]), 'Vegetation order does not match the schedule');
		assert.equal(config.transitionMinFrames, 12, 'Aggregate full vegetation transitions');
		for (const { chunks, large, returned, checks, transitions, settledStreaming } of run.vegetation) {
			assert.equal(chunks, 289);
			validateSeries(large);
			validateSeries(returned);
			assert.deepEqual(transitions.map(leg => leg.label), transitionLabels);
			for (const leg of transitions) {
				assert.ok(Number.isInteger(leg.samples) && leg.samples >= config.transitionMinFrames,
					`Incomplete transition: ${leg.label}`);
				validateSeries(leg, leg.samples);
			}
			assert.deepEqual(checks.map(check => check.label), ['large', ...pumpLabels]);
			assert.ok(checks.every(({ changedFraction }) => Number.isFinite(changedFraction) &&
				changedFraction >= 0 && changedFraction <= 1), 'Invalid changed pixel fraction');
			assert.deepEqual(settledStreaming.map(leg => leg.label), pumpLabels);
		}
	}
}

if (mode === 'vegetation') assert.ok(orderCounts.every(count => count > 0 && count === orderCounts[0]),
	`Vegetation requires equal counts for --vegetation-order=0,1,2,3 (got ${orderCounts.join(',')})`);

function validateSeries(leg, samples = config.samplesPerZone) {
	assert.equal(leg.samples, samples);
	assert.equal(leg.gpuRenderMs.status, 'ok', `Invalid GPU timer: ${leg.gpuRenderMs.status}`);
	assert.equal(leg.gpuRenderMs.samples, leg.samples);
}

function median(values) {
	values.sort((a, b) => a - b);
	const mid = values.length >> 1;
	return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

function metric(values, timing = true) {
	assert.ok(values.every(x => Number.isFinite(x) && x >= 0), 'Invalid measurement');
	const center = median(values);
	const mad = median(values.map(value => Math.abs(center - value)));
	const tolerance = timing ? Math.max(1, center * 0.1, 3 * mad) : 3 * mad;
	return { median: +center.toFixed(3), mad: +mad.toFixed(3), tolerance: +tolerance.toFixed(3) };
}

function summarize(legs) {
	const result = { firstCpuMs: metric(legs.map(l => l.firstCpuMs)),
		shadowUpdates: metric(legs.map(l => l.shadows.updates), false),
		maxWaitFrames: Math.max(...legs.map(l => l.shadows.waitMax)) };
	for (const key of ['frameIntervalMs', 'cpuFrameMs', 'gpuRenderMs', 'drawCalls', 'triangles']) {
		result[key] = {};
		for (const p of ['p50', 'p95']) result[key][p] = metric(legs.map(l => l[key][p]), key.endsWith('Ms'));
	}
	return result;
}

function vegetation() {
	const timings = ['cpuFrameMs', 'gpuRenderMs', 'frameIntervalMs'];
	const baseline = runs.map(run => run.vegetation.find(entry => entry.variant === 'globalGrow'));
	function compare(series, select) {
		const legs = series.map(select);
		const summary = summarize(legs);
		if (series === baseline) return summary;
		// Pair within each browser run before aggregating: the order changes between runs.
		summary.pairedP95 = {};
		for (const key of timings) {
			const deltas = legs.map((leg, i) => leg[key].p95 - select(baseline[i])[key].p95);
			summary.pairedP95[key] = {
				medianDeltaMs: +median(deltas).toFixed(3),
				slowerRuns: deltas.reduce((count, delta) => count + (delta > 0), 0)
			};
		}
		return summary;
	}
	const variants = strategies.map(variant => {
		const series = variant === 'globalGrow' ? baseline : runs.map(run => run.vegetation.find(entry => entry.variant === variant));
		return { variant, large: compare(series, s => s.large),
			returned: compare(series, s => s.returned),
			transitions: transitionLabels.map((label, i) => {
				return { label, ...compare(series, s => s.transitions[i]),
					settledMs: metric(series.map(s => s.transitions[i].settledMs)) };
			}),
			settledStreaming: pumpLabels.map((label, i) => {
				const legs = series.map(s => s.settledStreaming[i]);
				return { label, elapsedMs: metric(legs.map(leg => leg.elapsedMs)),
					pumpCpuMs: metric(legs.map(leg => leg.pumpCpuMs)),
					workerMessageCpuMs: metric(legs.map(leg => leg.workerMessageCpuMs)) };
			}),
			maxChangedFraction: Math.max(...series.flatMap(s => s.checks.map(check => check.changedFraction))) };
	});
	const reference = variants[0], before = reference.large.triangles.p50.median;
	assert.ok(before > 0, 'globalGrow must submit a nonempty frame');
	function regressions(label, candidate, baseline) {
		return timings.filter(key => {
			const { median, tolerance } = baseline[key].p95;
			return candidate[key].p95.median > median + tolerance;
		}).map(key => `${label}.${key}`);
	}
	for (const result of variants) {
		const after = result.large.triangles.p50.median;
		result.triangleReduction = (before - after) / before;
		result.p95Regressions = ['large', 'returned'].flatMap(phase => regressions(phase, result[phase], reference[phase]));
		result.transitionP95Regressions = result.transitions.flatMap((leg, i) => regressions(leg.label, leg, reference.transitions[i]));
		// Compare triangle counts directly: 1 - 0.8 is less than 0.2 in binary floating point.
		result.meetsTarget = 5 * after <= 4 * before && result.maxChangedFraction <= 0.001 &&
			result.p95Regressions.length === 0 && result.transitionP95Regressions.length === 0;
	}
	return { orderCounts, settledStreamingScope: runs[0].settledStreamingScope, variants };
}

function startup() {
	const result = {};
	for (const name of ['cold', 'warm']) {
		const group = runs.filter(run => run.config.startup === name).map(run => run.startup);
		assert.ok(group.length >= 3 && group.length * 2 === runs.length,
			'Startup requires equal counts of cold and warm runs, at least three each');
		const summary = result[name] = { runs: group.length };
		for (const key of ['readyMs', 'navigationToReadyMs', 'firstGameplayToWMs', 'lastGameplayFrameToWMs', 'wToFirstMovementSubmitMs']) {
			summary[key] = metric(group.map(run => run[key]));
		}
		if (config.continuous !== undefined) {
			for (const run of group) {
				assert.ok(Math.abs(run.wToFrameStartMs + run.firstMovement.firstCpuMs - run.wToFirstMovementSubmitMs) <= 0.011,
					'Inconsistent W to frame timing');
			}
			summary.wToFrameStartMs = metric(group.map(run => run.wToFrameStartMs));
			summary.handsBeforeW = metric(group.map(run => run.handsBeforeW), false);
		}
		for (const phase of ['firstGameplay', 'firstMovement']) {
			const legs = group.map(run => run[phase]);
			const stats = summary[phase] = summarize(legs);
			stats.firstSubmitMs = metric(legs.map(leg => leg.firstSubmitMs));
			for (const key of ['frameIntervalMs', 'cpuFrameMs', 'gpuRenderMs']) {
				stats[key].max = metric(legs.map(leg => leg[key].max));
			}
		}
	}
	return result;
}

function baseline() {
	const disposed = {};
	for (const key of ['geometries', 'textures']) {
		const samples = runs.map(run => run.memory.map(c => c.disposed[key]));
		for (const values of samples) {
			assert.equal(values.length, config.mountCycles);
			assert.ok(values.every(n => Number.isInteger(n) && n >= 0), `Invalid disposed ${key}`);
			assert.ok(values.at(-1) <= values[0], `Showcase ${key} grew after disposal: ${values}`);
		}
		const all = samples.flat();
		disposed[key] = { min: Math.min(...all), max: Math.max(...all) };
	}

	return { disposed, route: config.route.map(({ zone }, i) => ({ zone, ...summarize(runs.map(r => r.route[i])) })),
		teleport: { firstMeshMs: metric(runs.map(r => r.teleport.firstMeshMs)),
			firstFrameAfterMeshMs: metric(runs.map(r => r.teleport.firstFrameAfterMeshMs)) },
		variants: variants.map(({ variant, chunks }, i) => ({ variant, chunks, ...summarize(runs.map(r => r.variants[i])) })) };
}

console.log(JSON.stringify({ schemaVersion: 3, mode, runs: runs.length, config, environment, graphics,
	...({ vegetation, baseline, startup }[mode]()) }, null, 2));
