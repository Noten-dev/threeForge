import * as T from 'three';
import { applyShadowQuality, installSunShadowPatch, LightManager, SunCycle, SunLight, TF_SHADOW_UNIFORMS } from '../../threeForge.js';

// Runs in the reference page, using its WebGL context. Read before the next render.
export function runShadowRegressions(renderer) {
	const width = 480, height = 360;
	renderer.setSize(width, height);
	renderer.toneMapping = T.NoToneMapping;
	renderer.outputColorSpace = T.SRGBColorSpace;
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = T.PCFShadowMap;
	const gl = renderer.getContext();
	const failures = [], images = {};
	let checks = 0;
	function check(ok, label, actual) {
		checks++;
		if (!ok) failures.push({ label, actual });
	}
	const pixels = new Uint8Array(3 * 3 * 4);
	const ndc = new T.Vector3();
	function sample(camera, x, z) {
		ndc.set(x, 0, z).project(camera);
		const u = Math.floor((ndc.x + 1) * width / 2);
		const v = Math.floor((ndc.y + 1) * height / 2);
		if (u < 1 || v < 1 || u >= width - 1 || v >= height - 1 || Math.abs(ndc.z) >= 1) {
			throw new Error(`Probe outside view: world (${x}, ${z}), NDC ${ndc.toArray()}`);
		}
		gl.readPixels(u - 1, v - 1, 3, 3, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
		const rgb = [0, 0, 0];
		for (let i = 0; i < pixels.length; i += 4) {
			for (let c = 0; c < 3; c++) rgb[c] += pixels[i + c];
		}
		return rgb.map(sum => Math.round(sum / 9));
	}
	function render(scene, camera, label) {
		renderer.render(scene, camera);
		const error = gl.getError();
		check(error === gl.NO_ERROR, `${label}: gl.getError`, error);
	}
	function plane(geometry, material, x, y, z) {
		const mesh = new T.Mesh(geometry, material);
		mesh.rotation.x = -Math.PI / 2;
		mesh.position.set(x, y, z);
		return mesh;
	}

	const slots = ['point', 'spot'].map(type => {
		const scene = new T.Scene();
		const camera = new T.OrthographicCamera(-5, 5, 3.75, -3.75, 0.1, 20);
		camera.position.y = 10;
		camera.up.set(0, 0, -1);
		camera.lookAt(0, 0, 0);
		const floor = plane(new T.PlaneGeometry(12, 12), new T.MeshStandardMaterial({ color: 0xaaaaaa }), 0, 0, 0);
		floor.receiveShadow = true;
		scene.add(floor, new T.AmbientLight(0xffffff, 0.12));
		const isPoint = type === 'point';
		const manager = new LightManager({ scene, camera, maxPointLights: isPoint ? 1 : 0,
			maxSpotLights: isPoint ? 0 : 1, fadeReserve: 1, fadeTime: 0.10, hysteresis: 0.15,
			pointShadowMapSize: 128, spotShadowMapSize: 128 });
		const cycle = new SunCycle({ autoAdvance: false, time: 12 }).bindLightManager(manager);
		const shadowSlot = scene.children.find(light => light.isLight && light.castShadow);
		// With PCF, even an empty shadow slot must have a comparison texture on frame one.
		manager.update(0.04);
		render(scene, camera, `${type} empty slot`);
		const map = shadowSlot.shadow.map;
		check(map?.depthTexture != null, `${type} empty slot: depth texture`, map?.depthTexture != null);
		const ambient = sample(camera, -2, 0);
		const Light = isPoint ? T.PointLight : T.SpotLight;
		function add(color, intensity, x, dayDim, shadow) {
			const light = new Light(color, intensity, 7);
			light.position.set(x, 3, 0);
			if (!isPoint) light.target.position.set(x, 0, 0);
			light.shadow.mapSize.set(128, 128);
			manager.add(light, { dayDim, shadow, phase: 0 });
		}
		add(0xff0000, 20, -2, 0, true);
		add(0x0000ff, 60, 2, 1, false);
		const frames = [];
		function step(hour, label, dt = 0.04) {
			cycle.setTime(hour);
			manager.update(dt);
			render(scene, camera, `${type} ${label} ${hour}`);
			frames.push({ label, hour, dayFactor: cycle.dayFactor,
				red: sample(camera, -2, 0)[0] - ambient[0],
				blue: sample(camera, 2, 0)[2] - ambient[2] });
			return frames.at(-1);
		}
		function hold(hour, label) {
			let frame;
			for (let i = 0; i < 16; i++) frame = step(hour, label);
			return frame;
		}
		function transition(from, to, label) {
			let previous = frames.at(-1), maxJump = 0, overlap = false;
			for (let i = 0; i <= 128; i++) {
				const next = step(from + (to - from) * i / 128, label, 0.01);
				maxJump = Math.max(maxJump, Math.abs(next.red - previous.red), Math.abs(next.blue - previous.blue));
				overlap ||= next.red > 12 && next.blue > 12 && next.dayFactor > 0 && next.dayFactor < 1;
				previous = next;
			}
			check(overlap && maxJump <= 35, `${type} ${label}: visible crossfade without a flash`, { overlap, maxJump });
			return { overlap, maxJump };
		}
		const day = hold(12, 'day');
		const dusk = transition(17, 18.7, 'dusk');
		const night = hold(0, 'night');
		images[`slots-${type}-night`] = renderer.domElement.toDataURL();
		const dawn = transition(5.3, 7, 'dawn');
		const dayAgain = hold(12, 'day again');
		check(ambient[0] > 15 && ambient[0] < 100, `${type}: floor renders before lights are assigned`, ambient);
		check(day.red > 45 && Math.abs(day.blue) <= 2, `${type}: day source wins`, day);
		check(night.blue > 65 && Math.abs(night.red) <= 2, `${type}: day-dimmed source wins at night`, night);
		check(Math.abs(dayAgain.red - day.red) <= 2 && Math.abs(dayAgain.blue - day.blue) <= 2,
			`${type}: original daylight returns`, { day, dayAgain });
		check(map != null && shadowSlot.shadow.map === map, `${type}: shadow slot retains its map across the cycle`);
		manager.dispose();
		floor.geometry.dispose();
		floor.material.dispose();
		return { type, ambient, dusk, dawn, frames };
	});

	// Red point + blue spot share a single grant. With the light at y=3 and
	// caster at y=1 the projected center is 1.5 * caster.x - 0.5 * light.x.
	const budget = [];
	{
		const scene = new T.Scene();
		const camera = new T.OrthographicCamera(-5, 5, 3.75, -3.75, 0.1, 20);
		camera.position.y = 10;
		camera.up.set(0, 0, -1);
		camera.lookAt(0, 0, 0);
		const floor = plane(new T.PlaneGeometry(12, 12), new T.MeshStandardMaterial({ color: 0xaaaaaa }), 0, 0, 0);
		floor.receiveShadow = true;
		const caster = plane(new T.PlaneGeometry(0.8, 0.8), new T.MeshBasicMaterial({
			side: T.DoubleSide, colorWrite: false, depthWrite: false
		}), -0.8, 1, 0);
		caster.castShadow = true;
		scene.add(floor, caster, new T.AmbientLight(0xffffff, 0.12));
		const manager = new LightManager({ scene, camera, maxPointLights: 2, maxSpotLights: 1,
			pointShadowSlots: 1, spotShadowSlots: 1, shadowBudget: 1, shadowRate: 0.1,
			fadeTime: 0.001, fadeReserve: 0, pointShadowMapSize: 128, spotShadowMapSize: 128 });
		const point = new T.PointLight(0xff0000, 40, 10);
		const other = new T.PointLight(0xff0000, 40, 10);
		const spot = new T.SpotLight(0x0000ff, 40, 10, Math.PI / 3);
		point.position.set(0, 3, 0);
		other.position.set(2.4, 3, 0);
		spot.position.set(0, 3, 0);
		manager.add(point, { shadow: true });
		manager.add(other, { shadow: true, enabled: false });
		manager.add(spot, { shadow: true });
		const [pointSlot, spotSlot] = scene.children.filter(light => light.isLight && light.castShadow);
		const draws = new Set();
		caster.onBeforeShadow = (renderer, object, view, shadowCamera) => draws.add(shadowCamera);
		function step(label, expected) {
			draws.clear();
			manager.update(1 / 60);
			render(scene, camera, label);
			const { shadowUpdates, shadowInitializations, shadowWaitFrames, shadowPending } = manager.stats;
			const frame = { label, shadowUpdates, shadowInitializations, shadowWaitFrames, shadowPending,
				point: draws.has(pointSlot.shadow.camera), spot: draws.has(spotSlot.shadow.camera),
				left: sample(camera, -1.2, 0), center: sample(camera, 0, 0), right: sample(camera, 1.2, 0),
				farRight: sample(camera, 3.6, 0) };
			budget.push(frame);
			check(draws.size === shadowUpdates && shadowUpdates - shadowInitializations <= 1 &&
				shadowWaitFrames <= 1 && frame.point === expected.includes('point') && frame.spot === expected.includes('spot'),
			`${label}: actual shadow passes, budget and wait`, frame);
			return frame;
		}
		const initial = step('cold maps', 'point+spot');
		check(initial.left[0] + 45 < initial.right[0] && initial.left[2] + 45 < initial.right[2],
			'both shadows start on the left', initial);
		step('static', '');
		caster.position.x = 0.8;
		const moved = step('caster moved', 'point');
		check(moved.right[0] + 45 < moved.left[0] && moved.left[2] > 100 && moved.right[2] > 100,
			'stationary light follows caster; pending spot has no ghost', moved);
		manager.setEnabled(point, false).setEnabled(other, true);
		const pending = step('change point owner', 'spot');
		check(pending.left[2] > pending.right[2] + 45 && pending.right[0] > 100 && pending.farRight[0] > 100,
			'older spot wins and the new point never samples the previous owner', pending);
		const swapped = step('new point projection', 'point');
		check(swapped.center[0] + 45 < swapped.right[0] && swapped.right[2] + 45 < swapped.center[2],
			'changed point now projects to the center, spot remains on the right', swapped);
		images['shadow-budget-swap'] = renderer.domElement.toDataURL();
		manager.setEnabled(point, true).setEnabled(other, false);
		const returned = step('return within shadowRate', 'point');
		check(returned.right[0] + 45 < returned.center[0], 'returning owner cannot reuse another projection', returned);
		for (let i = 0; i < 6; i++) {
			caster.position.x *= -1;
			const frame = step(`moving caster ${i}`, i % 2 ? 'spot' : 'point');
			const channel = i % 2 ? 2 : 0;
			const dark = i % 2 ? frame.right : frame.left, bright = i % 2 ? frame.left : frame.right;
			check(frame.shadowPending === 1 && dark[channel] + 45 < bright[channel] && dark[2 - channel] > 100 &&
				bright[2 - channel] > 100, 'continuous motion: fresh granted map, no deferred ghost', frame);
		}
		manager.dispose();
		for (const mesh of [floor, caster]) { mesh.geometry.dispose(); mesh.material.dispose(); }
	}

	const scene = new T.Scene();
	const camera = new T.PerspectiveCamera(54, width / height, 0.5, 60);
	const sun = new SunLight(0xffffff, 2);
	sun.castShadow = true;
	sun.shadow.mapSize.set(512, 512);
	sun.shadow.bias = -0.0004;
	const splitLambda = 0.5, fade = 0.20;
	sun.shadow.setSplitLambda(splitLambda).setCascadeFade(fade);
	const floorGeometry = new T.PlaneGeometry(120, 160);
	const standard = new T.MeshStandardMaterial({ color: 0xaaaaaa, roughness: 1 });
	const patched = installSunShadowPatch(standard.clone());
	const floor = plane(floorGeometry, standard, 0, 0, -30);
	floor.receiveShadow = true;
	const mask = new T.DataTexture(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 0]), 2, 1);
	mask.needsUpdate = true;
	const casterGeometry = new T.PlaneGeometry(8, 90);
	// Only the ground projection belongs in the color pass and pixel probes.
	const casterMaterial = new T.MeshStandardMaterial({ map: mask, alphaTest: 0.5,
		side: T.DoubleSide, colorWrite: false, depthWrite: false });
	const caster = plane(casterGeometry, casterMaterial, 3, 0.9, -23);
	scene.add(floor, caster, sun, new T.AmbientLight(0xffffff, 0.18));
	// PostPipeline writes global fog fade from its camera. Test the cascade's
	// own fade in isolation, with distance fog beyond every tested camera.
	const fogFade = [60, 61];
	TF_SHADOW_UNIFORMS.tfShadowFade.value.set(...fogFade);
	TF_SHADOW_UNIFORMS.tfShadowRot.value = 0;
	const cascades = [];
	let previousMatrix;
	for (const [label, x, z, fov, cameraFar, shadowFar, elevation] of [
		['initial', 0, 12, 54, 60, 42, 48],
		['camera moved', 1, 8, 54, 60, 42, 48],
		['wider FOV', 1, 8, 72, 60, 42, 48],
		['shorter shadow range', 1, 8, 72, 60, 29, 48],
		['shorter view range', 1, 8, 72, 33, 42, 48],
		['low sun', 0, 12, 64, 60, 42, 8]
	]) {
		camera.position.set(x, 7, z);
		camera.lookAt(x, 0, z - 14);
		camera.fov = fov;
		camera.far = cameraFar;
		camera.updateProjectionMatrix();
		sun.shadow.camera.far = shadowFar;
		const radians = T.MathUtils.degToRad(elevation);
		sun.position.set(Math.cos(radians), Math.sin(radians), 0).multiplyScalar(100);
		// Keep the low-sun sample out of the noise floor, without raising ambient.
		sun.intensity = 1.4 / Math.sin(radians);
		const shadowX = caster.position.y / Math.tan(radians);
		const far = Math.min(cameraFar, shadowFar);
		const split = T.MathUtils.lerp(Math.sqrt(camera.near * far), (camera.near + far) / 2, splitLambda);
		const fadeStart = far - fade * (far - split);
		const depths = [split - fade * (split - camera.near) / 2, split - 0.4, split + 0.4,
			fadeStart - 0.7, (fadeStart + far) / 2, far - 1];
		if (shadowFar < cameraFar) depths.push(far + 1.5);
		const probes = depths.map(depth => z - (depth * Math.sqrt(5) - 7) / 2);
		for (const [material, receiver] of [[standard, 'three'], [patched, 'patched']]) {
			floor.material = material;
			const name = `${label}/${receiver}`;
			function readProbes() {
				return probes.map(pz => [sample(camera, 1 - shadowX, pz)[0], sample(camera, 5.5 - shadowX, pz)[0]]);
			}
			caster.castShadow = false;
			render(scene, camera, `${name} no caster`);
			const unshadowed = readProbes();
			caster.castShadow = true;
			render(scene, camera, name);
			if (receiver === 'three') {
				const matrix = sun.shadow.getMatrix(0).elements;
				if (previousMatrix) {
					check(matrix.some((value, i) => Math.abs(value - previousMatrix[i]) > 1e-6),
						`${label}: near cascade refits after view/light change`);
				}
				previousMatrix = matrix.slice();
			}
			const shadowed = readProbes();
			const contrast = shadowed.map(([opaque, hole], i) => [unshadowed[i][0] - opaque, unshadowed[i][1] - hole]);
			const beforeEnd = contrast[3][0];
			check(unshadowed.every(([opaque, hole]) => opaque > 110 && Math.abs(opaque - hole) <= 3),
				`${name}: reference probes hit lit floor, not the caster`, unshadowed);
			check(contrast.slice(0, 4).every(([opaque]) => opaque > 45), `${name}: occlusion survives overlap and both sides of split`, contrast);
			check(Math.abs(contrast[1][0] - contrast[2][0]) <= 12, `${name}: no hard seam at split`, contrast);
			check(contrast.every(([, hole]) => Math.abs(hole) <= 6), `${name}: alpha-cutout transmits light`, contrast);
			const middle = contrast[4][0], nearEnd = contrast[5][0];
			check(middle > nearEnd + 8 && middle < beforeEnd - 8 && Math.abs(nearEnd) < beforeEnd / 3,
				`${name}: shadows fade at the effective far plane`, contrast);
			if (depths.length === 7) check(Math.abs(contrast[6][0]) <= 3, `${name}: no shadow beyond shadow range`, contrast);
			cascades.push({ label, receiver, camera: [x, 7, z], fov, cameraFar, shadowFar, elevation, split, depths,
				unshadowed, shadowed, contrast });
			if (receiver === 'patched' && (label === 'initial' || label === 'low sun')) {
				images[`csm-${label.replaceAll(' ', '-')}`] = renderer.domElement.toDataURL();
			}
		}
	}

	// Alternate between scenes on the same renderer, with the same materials.
	const originalChunk = T.ShaderChunk.shadowmap_pars_fragment;
	camera.position.set(0, 7, 12);
	camera.lookAt(0, 0, -2);
	camera.fov = 54;
	camera.far = 60;
	camera.updateProjectionMatrix();
	function makeCascadeScene(count) {
		const scene = new T.Scene();
		const light = new SunLight(0xffffff, 1.4, { cascades: count });
		light.castShadow = true;
		light.shadow.camera.far = 42;
		light.shadow.mapSize.set(256, 256);
		const receiver = plane(floorGeometry, standard, 0, 0, -30);
		receiver.receiveShadow = true;
		const occluder = plane(casterGeometry, casterMaterial, 3, 0.9, -23);
		occluder.castShadow = true;
		const group = new T.Group().add(light);
		scene.add(receiver, occluder, group, new T.AmbientLight(0xffffff, 0.18));
		return { scene, receiver, light, group };
	}
	const a = makeCascadeScene(2), b = makeCascadeScene(1);
	applyShadowQuality({ cascades: 1, taps: 4, sunMapSize: 256 }, { sun: b.light });
	function probeScene(test, material, label) {
		test.receiver.material = material;
		render(test.scene, camera, label);
		const pairs = [-6, -21].map(z => [sample(camera, 1, z)[0], sample(camera, 5.5, z)[0]]);
		check(pairs.every(([dark, lit]) => lit > 110 && lit - dark > 45), `${label}: near and far shadows`, pairs);
		return pairs.flat();
	}
	const isolation = [];
	for (const [material, label] of [[standard, 'three'], [patched, 'patched']]) {
		const before = probeScene(b, material, `${label} B before`);
		for (const count of [2, 4, 3, 2]) {
			applyShadowQuality({ cascades: count, taps: 16, sunMapSize: 512,
				soft: count === 4 ? { mix: 0.25, depthGrowth: 0, radius: 1.5 } : false,
				sunTiles: count === 4 ? [2, 1, 1, 1] : null }, { sun: a.light });
			const first = probeScene(a, material, `${label} A/${count}`);
			const second = probeScene(b, material, `${label} B after A/${count}`);
			check(second.every((v, i) => Math.abs(v - before[i]) <= 1), `${label}: B pixels unchanged`, second);
			const expectedWidth = (count === 4 ? 5 : count) * 512;
			check(a.light.shadow.map.width === expectedWidth && b.light.shadow.map.width === 256,
				`${label}: only A's atlas resizes`, [a.light.shadow.map.width, b.light.shadow.map.width]);
			isolation.push({ label, count, a: first, b: second });
		}
	}
	// The zero-intensity sun still occupies the first sampler slot.
	const decoy = new SunLight(0xffffff, 0, { cascades: 3 });
	decoy.castShadow = true;
	decoy.shadow.mapSize.set(128, 128);
	a.group.remove(a.light).add(decoy, a.light);
	probeScene(a, standard, 'mixed 3+2 / three');
	probeScene(a, patched, 'mixed 3+2 / patched');
	check(T.ShaderChunk.shadowmap_pars_fragment === originalChunk, 'three shader chunk stays unchanged');
	for (const light of [a.light, b.light, decoy]) light.dispose();
	sun.dispose();
	floorGeometry.dispose();
	casterGeometry.dispose();
	standard.dispose();
	patched.dispose();
	casterMaterial.dispose();
	mask.dispose();
	return { checks, failures, slots, budget, cascades, isolation, settings: { width, height, splitLambda, fade, fogFade }, images };
}
