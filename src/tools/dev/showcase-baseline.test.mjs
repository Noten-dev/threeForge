import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const baseline = fileURLToPath(new URL('./showcase-baseline.mjs', import.meta.url));
const orders = [
	['globalGrow', 'globalRebuild', 'spatialRebuild', 'spatialGrow'],
	['globalRebuild', 'spatialGrow', 'globalGrow', 'spatialRebuild'],
	['spatialGrow', 'spatialRebuild', 'globalRebuild', 'globalGrow'],
	['spatialRebuild', 'globalGrow', 'spatialGrow', 'globalRebuild']
];
const transitions = ['afterBoundary', 'teleport', 'return'];
const pumpPhases = ['beforeBoundary', ...transitions];

function series(samples, triangles, gpuP95 = 3) {
	return { samples, firstCpuMs: 2, shadows: { updates: 0, waitMax: 0 },
		frameIntervalMs: { p50: 16, p95: 17 }, cpuFrameMs: { p50: 1, p95: 2 },
		gpuRenderMs: { status: 'ok', samples, p50: 2, p95: gpuP95 },
		drawCalls: { p50: 30, p95: 32 }, triangles: { p50: triangles, p95: triangles } };
}

function runReports(t, reports) {
	const dir = mkdtempSync(join(tmpdir(), 'showcase-baseline-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const files = reports.map((report, i) => {
		const file = join(dir, `${i}.json`);
		writeFileSync(file, JSON.stringify(report));
		return file;
	});
	return spawnSync(process.execPath, [baseline, ...files], { encoding: 'utf8' });
}

function aggregate(t, orderNumbers) {
	return runReports(t, orderNumbers.map(order => {
		const vegetation = orders[order].map(variant => {
			const triangles = { globalGrow: 1000, globalRebuild: 801, spatialGrow: 800, spatialRebuild: 750 }[variant];
			const returnGpu = variant === 'spatialGrow' ? [4, 6, 3, 5][order] : [3, 7, 4, 5][order];
			return { variant, chunks: 289, large: series(60, triangles), returned: series(60, triangles),
				transitions: transitions.map(label => ({ label, settledMs: 210,
					...series(18, triangles, label === 'return' ? returnGpu :
						label === 'teleport' && variant === 'spatialRebuild' ? 5 : 3) })),
				checks: ['large', ...pumpPhases].map(label => ({ label, changedFraction: 0 })),
				settledStreaming: pumpPhases.map(label => ({ label, elapsedMs: 90, pumpCpuMs: 2, workerMessageCpuMs: 10 })) };
		});
		return { schemaVersion: 3, mode: 'vegetation', vegetationOrder: order,
			config: { backend: 'hardware', samplesPerZone: 60, transitionMinFrames: 12 }, vegetation };
	}));
}

test('exactly 20% can pass, but a transition-only regression fails the gate', t => {
	const result = aggregate(t, [2, 0, 3, 1]);
	assert.equal(result.status, 0, result.stderr);
	const variants = Object.fromEntries(JSON.parse(result.stdout).variants.map(entry => [entry.variant, entry]));
	assert.equal(variants.globalRebuild.meetsTarget, false);
	assert.equal(variants.spatialGrow.triangleReduction, 0.2);
	assert.equal(variants.spatialGrow.meetsTarget, true);
	// Equal group medians, but paired deltas +1, -1, -1, 0. Ties aren't slower.
	assert.deepEqual(variants.spatialGrow.transitions[2].pairedP95.gpuRenderMs,
		{ medianDeltaMs: -0.5, slowerRuns: 1 });
	assert.deepEqual(variants.spatialGrow.large.pairedP95.cpuFrameMs, { medianDeltaMs: 0, slowerRuns: 0 });
	assert.deepEqual(variants.spatialRebuild.p95Regressions, []);
	assert.deepEqual(variants.spatialRebuild.transitionP95Regressions, ['teleport.gpuRenderMs']);
	assert.equal(variants.spatialRebuild.meetsTarget, false);
});

test('apparently valid individual reports cannot substitute for a balanced series', t => {
	const result = aggregate(t, [0, 1, 2, 2]);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /requires equal counts for --vegetation-order=0,1,2,3/);
});

test('startup separates gameplay from movement, rejects incomplete and mismatched trials', t => {
	function phase(max) {
		const leg = series(60, 1000);
		leg.firstSubmitMs = 5;
		leg.cpuFrameMs.max = leg.gpuRenderMs.max = leg.frameIntervalMs.max = max;
		return leg;
	}
	const reports = [10, 4, 50, 8, 12, 6].map((delay, i) => ({
		schemaVersion: 3, mode: 'startup',
		config: { backend: 'hardware', samplesPerZone: 60, startupFrames: 60, startup: i % 2 ? 'warm' : 'cold' },
		startup: { warmup: Boolean(i % 2), handsDrawn: 60, horizontalDistance: 1,
			firstGameplay: phase(32), firstMovement: phase(delay + 20), readyMs: 200, navigationToReadyMs: 220,
			firstGameplayToWMs: 1100, lastGameplayFrameToWMs: 100, wToFirstMovementSubmitMs: delay }
	}));
	const result = runReports(t, reports);
	assert.equal(result.status, 0, result.stderr);
	const { cold, warm } = JSON.parse(result.stdout);
	assert.equal(cold.wToFirstMovementSubmitMs.median, 12);
	assert.equal(warm.firstMovement.cpuFrameMs.max.median, 26);
	assert.equal(warm.firstGameplay.cpuFrameMs.max.median, 32);
	assert.match(runReports(t, reports.slice(1)).stderr, /equal counts/);
	for (const report of reports) {
		report.config.continuous = true;
		report.startup.firstMovement.firstCpuMs = 2;
		report.startup.wToFrameStartMs = report.startup.wToFirstMovementSubmitMs - 2;
		report.startup.handsBeforeW = 1;
	}
	const continuous = runReports(t, reports);
	assert.equal(continuous.status, 0, continuous.stderr);
	assert.equal(JSON.parse(continuous.stdout).warm.wToFrameStartMs.median, 4);
	reports[0].config.continuous = false;
	assert.notEqual(runReports(t, reports).status, 0);
	reports[0].config.continuous = true;
	reports[0].startup.wToFrameStartMs++;
	assert.match(runReports(t, reports).stderr, /Inconsistent W/);
	reports[0].startup.handsDrawn = 0;
	assert.match(runReports(t, reports).stderr, /Missing hands/);
	reports[0].startup.handsDrawn = 60;
	reports[0].startup.firstMovement.gpuRenderMs.status = 'disjoint';
	assert.match(runReports(t, reports).stderr, /Invalid GPU timer/);
});
