import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameProfiler } from '../../threeForge.js';

test('FrameProfiler computes nearest ranks over a bounded window without inventing GPU samples', () => {
	const p = new FrameProfiler({ capacity: 100 });
	assert.equal(p.beginGPU(), false);
	for (let i = 0; i <= 10000; i++) p.record(i, 2, 4);
	assert.deepEqual(p.snapshot().frameMs, { samples: 100, mean: 9950.5, p50: 9950, p95: 9995, p99: 9999, max: 10000 });
	assert.equal(p.snapshot().gpuMs, null);
	p.reset();
	p.record(20);
	assert.equal(p.snapshot().fps, 50);
	assert.equal(p.snapshot().simulationMs, null);
	assert.throws(() => new FrameProfiler({ capacity: 0 }), RangeError);
});

test('FrameProfiler caps pending queries, drops disjoint samples and deletes every query once', () => {
	let issued = 0, deleted = 0, ready = false, disjoint = false;
	const gl = {
		getExtension: () => ({}), getParameter: () => disjoint, QUERY_RESULT_AVAILABLE: 1,
		createQuery: () => ++issued, deleteQuery: () => ++deleted, beginQuery() {}, endQuery() {},
		getQueryParameter: (q, key) => key === 1 ? ready : 1_500_000
	};
	const p = new FrameProfiler({ renderer: { getContext: () => gl } });
	for (let i = 0; i < 80; i++) { p.beginGPU(); p.endGPU(); }
	assert.equal(issued, 16);
	disjoint = true;
	p.poll();
	assert.equal(deleted, 16);
	assert.equal(p.snapshot().gpuMs, null);
	disjoint = false;
	ready = true;
	p.beginGPU(); p.endGPU(); p.poll();
	assert.equal(p.snapshot().gpuMs.mean, 1.5);
	p.beginGPU();
	p.dispose(); p.dispose();
	assert.equal(deleted, issued);
});
