import * as THREE from 'three';
import * as TF from 'threeforge';
import { SITES } from './route.js';

const catalog = new URL('../../catalog/', import.meta.url);

export async function buildEquipment({ scene, engine, camera, physics, ground, solidGroup, playerGroup, probeGroup, fog }) {
	const response = await fetch(new URL('prefabs/field-beacon@2.json', catalog));
	if (!response.ok) throw new Error(`Каталог маяков: HTTP ${response.status}`);
	const { model, prefab } = await response.json();
	// Scene 1 is the playable beacon; its catalogue origin is off-centre.
	const source = { kind: 'gltf', url: new URL(`models/${model}/beacon.gltf`, catalog).href, scene: 1 };
	const [ox, , oz] = prefab.sockets.top.position;
	const place = (x, z) => [x - ox, ground(x, z), z - oz];
	const cache = TF.createGLTFCache();
	const objects = [];
	const signals = [];
	let batch;
	try {
		for (const [site, dx, dz, priority] of [['relay', -1.8, 2.7, 0], ['tower', 3.2, 1, 1]]) {
			const { x, z } = SITES[site];
			const instance = await TF.createModelPrefab({ ...source, prefab: {
				...prefab, colliders: { base: { ...prefab.colliders.base, collisionGroup: solidGroup, collisionMask: playerGroup | probeGroup } },
			} }, { cache, parent: scene, physics, position: place(x + dx, z + dz) });
			objects.push(instance);
			signals.push({ animator: instance.animator, priority });
		}
		batch = await TF.createModelPrefabBatch({ ...source, prefab: { lod: prefab.lod } }, { cache, parent: scene,
			placements: [[3, 21], [-3.6, 8], [5.8, 4], [14, 6], [21, -6], [20.4, -26], [13, -38], [-9, -42], [5, -52]]
				.map(([x, z]) => ({ position: place(x, z) })) });
	} catch (error) {
		for (const instance of objects) instance.dispose();
		throw error;
	}
	const budget = TF.createAnimationBudget({ maxUpdatesPerFrame: 1 });
	for (const item of signals) budget.add(item.animator, { priority: item.priority, minInterval: 1 / 30 });
	for (const root of [...objects.map(instance => instance.root), batch.root]) root.traverse(obj => {
		if (!obj.isMesh) return;
		for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
			if (!material.userData.lastSignalFog) {
				material.userData.lastSignalFog = true;
				TF.installFogPatch(material, fog);
				TF.installSunShadowPatch(material);
			}
		}
	});
	const temporary = new THREE.Vector3();
	const light = new THREE.PointLight(0xff982f, 0, 14);
	objects[1].sockets.top.add(light);
	let transmitting = false;
	const system = { update(dt) {
		for (const instance of objects) instance.updateLOD(camera);
		batch.updateLOD(camera);
		budget.update(dt);
		light.intensity = transmitting ? 14 + 10 * Math.sin(engine.elapsed * 6) : 0;
	} };
	engine.addSystem(system, 42);
	return {
		position: site => objects[site === 'relay' ? 0 : 1].sockets.top.getWorldPosition(temporary),
		takeRelay() { signals[0].animator.play('signal'); },
		transmit() { transmitting = true; signals[1].animator.play('signal'); },
		reset() {
			transmitting = false;
			for (const { animator } of signals) animator.stop();
		},
		dispose() {
			engine.removeSystem(system);
			budget.dispose();
			batch.dispose();
			for (const instance of objects) instance.dispose();
		},
	};
}

export function buildRadio(engine, camera) {
	const radio = TF.createModel({ name: 'Портативная рация', parts: [
		{ name: 'case', type: 'box', geometry: { width: .22, height: .33, depth: .105 }, material: { color: '#202e26' } },
		{ name: 'bezel', type: 'box', position: [0, .068, .059], geometry: { width: .16, height: .085, depth: .015 }, material: { color: '#372619' } },
		{ name: 'display', type: 'box', position: [0, .068, .069], geometry: { width: .132, height: .057, depth: .009 }, material: { color: '#813e10', emissive: '#ff8b27', emissiveIntensity: .8 } },
		{ name: 'antenna', type: 'cylinder', position: [-.075, .248, 0], geometry: { radiusTop: .008, radiusBottom: .013, height: .206, segments: 7 }, material: { color: '#1b2620' } },
		{ name: 'dial', type: 'cylinder', position: [.073, .171, 0], geometry: { radius: .024, height: .055 }, material: { color: '#121c17' } },
		...[-.038, -.060, -.082].map(y => ({ name: `speaker-${y}`, type: 'box', position: [0, y, .056], geometry: { width: .13, height: .008, depth: .01 }, material: { color: '#101a15' } })),
	] });
	const view = new TF.ViewModel({ camera, visible: false });
	view.add(radio, { offset: { x: .20, y: -.34, z: -.76 }, rotation: { x: -.12, y: -.21, z: -.16 } });
	view.scene.add(new THREE.HemisphereLight(0xffe6c6, 0x8c9795, 2));
	view.attach(engine);
	return {
		scene: view.scene,
		update(dt, controller, visible) { view.visible = visible; if (visible) view.update(dt, controller); },
		dispose() { view.detach(engine); view.clear(); radio.dispose(); },
	};
}
