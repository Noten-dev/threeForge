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

function aggregate(t, orderNumbers) {
	const dir = mkdtempSync(join(tmpdir(), 'showcase-baseline-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const files = orderNumbers.map((order, i) => {
		const file = join(dir, `${i}.json`);
		const vegetation = orders[order].map(variant => {
			const triangles = { globalGrow: 1000, globalRebuild: 801, spatialGrow: 800, spatialRebuild: 750 }[variant];
			return { variant, chunks: 289, large: series(60, triangles), returned: series(60, triangles),
				transitions: transitions.map(label => ({ label, settledMs: 210,
					...series(18, triangles, label === 'teleport' && variant === 'spatialRebuild' ? 5 : 3) })),
				checks: ['large', ...pumpPhases].map(label => ({ label, changedFraction: 0 })),
				settledStreaming: pumpPhases.map(label => ({ label, elapsedMs: 90, pumpCpuMs: 2, workerMessageCpuMs: 10 })) };
		});
		writeFileSync(file, JSON.stringify({ schemaVersion: 3, mode: 'vegetation', vegetationOrder: order,
			config: { backend: 'hardware', samplesPerZone: 60, transitionMinFrames: 12 }, vegetation }));
		return file;
	});
	return spawnSync(process.execPath, [baseline, ...files], { encoding: 'utf8' });
}

test('exactly 20% can pass, but a transition-only regression fails the gate', t => {
	const result = aggregate(t, [2, 0, 3, 1]);
	assert.equal(result.status, 0, result.stderr);
	const variants = Object.fromEntries(JSON.parse(result.stdout).variants.map(entry => [entry.variant, entry]));
	assert.equal(variants.globalRebuild.meetsTarget, false);
	assert.equal(variants.spatialGrow.triangleReduction, 0.2);
	assert.equal(variants.spatialGrow.meetsTarget, true);
	assert.deepEqual(variants.spatialRebuild.p95Regressions, []);
	assert.deepEqual(variants.spatialRebuild.transitionP95Regressions, ['teleport.gpuRenderMs']);
	assert.equal(variants.spatialRebuild.meetsTarget, false);
});

test('apparently valid individual reports cannot substitute for a balanced series', t => {
	const result = aggregate(t, [0, 1, 2, 2]);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /requires equal counts for --vegetation-order=0,1,2,3/);
});
