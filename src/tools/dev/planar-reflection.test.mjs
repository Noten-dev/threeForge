import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Scene } from 'three';
import { WaterSurface } from '../../threeForge.js';

function fixture(t, options = { nearDistance: 64, farUpdateEvery: 4 }) {
	const renderer = {
		width: 800, height: 450, target: null, draws: 0,
		getSize(out) { return out.set(this.width, this.height); },
		getRenderTarget() { return this.target; },
		setRenderTarget(target) { this.target = target; },
		render() { this.draws++; }
	};
	const scene = new Scene();
	const water = new WaterSurface({ reflection: { enabled: true, ...options } });
	scene.add(water);
	water.attachReflection(scene, renderer);
	t.after(() => water.dispose());
	const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 2000);
	camera.position.set(0, 20, 200);
	camera.lookAt(water.position);
	const reflection = water.planarReflection;
	return { camera, water, renderer, reflection, frame: () => reflection.render(camera, 0) };
}

test('distant water reuses the rendered texture and matrix together, including during TAA jitter', t => {
	const { renderer, reflection, water, camera, frame } = fixture(t);
	assert.equal(frame(), true);
	const texture = water.uniforms.uReflectionMap.value;
	const matrix = reflection.textureMatrix.clone();
	for (let i = 0; i < 3; i++) {
		camera.position.x += 1;
		camera.projectionMatrix.elements[8] += 0.001;
		assert.equal(frame(), false);
		assert.equal(water.uniforms.uReflectionMap.value, texture);
		assert.ok(water.uniforms.uReflectionMatrix.value.equals(matrix));
	}
	assert.equal(renderer.draws, 1);
	assert.equal(frame(), true);
	assert.equal(renderer.draws, 2);
	assert.ok(!reflection.textureMatrix.equals(matrix));
});

test('nearby cameras and default WaterSurface settings keep a fresh reflection every render', t => {
	const near = fixture(t);
	near.frame();
	near.camera.position.z = 20;
	assert.deepEqual([near.frame(), near.frame(), near.frame()], [true, true, true]);
	assert.equal(near.renderer.draws, 4);
	const defaults = fixture(t, {});
	assert.deepEqual([defaults.frame(), defaults.frame(), defaults.frame()], [true, true, true]);
	assert.equal(defaults.renderer.draws, 3);
});

test('camera jumps, zoom, render-target resize, and toggling bypass a valid distant cache', t => {
	const { renderer, reflection, camera, water, frame } = fixture(t);
	assert.equal(frame(), true);
	assert.equal(frame(), false);
	camera.position.x += 40;
	assert.equal(frame(), true, 'teleport between distant positions');
	camera.rotateY(0.5);
	assert.equal(frame(), true, 'large turn');
	camera.zoom = 1.25;
	camera.updateProjectionMatrix();
	assert.equal(frame(), true, 'zoom at constant buffer size');
	const other = camera.clone();
	assert.equal(reflection.render(other, 0), true, 'another camera with the same pose');
	assert.equal(reflection.render(other, 0), false);
	renderer.width = 1200;
	assert.equal(reflection.render(other, 0), true, 'draw into the resized target before using it');
	assert.equal(reflection.renderTarget.width, 600);
	reflection.enabled = false;
	assert.equal(reflection.render(other, 0), false);
	reflection.enabled = true;
	assert.equal(reflection.render(other, 0), true);
	water.setLevel(1);
	assert.equal(reflection.render(other, 0), true, 'plane moved');
	assert.equal(reflection.render(other, 0), false);
});

test('surfacing immediately refreshes a reflection skipped underwater', t => {
	const { camera, frame } = fixture(t);
	assert.equal(frame(), true);
	camera.position.y = -1;
	assert.equal(frame(), false);
	camera.position.y = 20;
	assert.equal(frame(), true);
});
