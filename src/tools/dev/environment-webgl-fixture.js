import * as T from 'three';
import { createEnvironmentLighting, createSkySystem, Engine, PostPipeline } from '../../threeForge.js';

export function runEnvironmentRegressions(renderer) {
	const size = 64;
	renderer.setSize(size, size);
	renderer.toneMapping = T.NoToneMapping;
	renderer.outputColorSpace = T.SRGBColorSpace;
	const gl = renderer.getContext();
	const scene = new T.Scene();
	const camera = new T.PerspectiveCamera(45, 1, 0.1, 20);
	camera.position.z = 3;
	const geometry = new T.PlaneGeometry(10, 10);
	const material = new T.MeshStandardMaterial({ color: new T.Color(0.5, 0.5, 0.5), roughness: 1 });
	const plane = new T.Mesh(geometry, material);
	const ambient = new T.HemisphereLight(0xffffff, 0xffffff, 0.25);
	scene.add(plane);
	scene.background = new T.Color(0x16283c);
	const background = scene.background;
	const failures = [], pixels = {};
	let checks = 0;
	function check(ok, label, actual) {
		checks++;
		if (!ok) failures.push({ label, actual });
	}
	const pixel = new Uint8Array(4);
	function sample(label) {
		renderer.render(scene, camera);
		gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
		return pixels[label] = Array.from(pixel.subarray(0, 3));
	}
	function near(a, b) { return a.every((v, i) => Math.abs(v - b[i]) <= 3); }
	const hdr = new Float32Array(64 * 32 * 4);
	for (let i = 0; i < hdr.length; i += 4) hdr.set([2, 0.13, 0.04, 1], i);
	const texture = new T.DataTexture(hdr, 64, 32, T.RGBAFormat, T.FloatType, T.EquirectangularReflectionMapping);
	texture.needsUpdate = true;
	let sourceDisposals = 0;
	texture.addEventListener('dispose', () => sourceDisposals++);
	const aoMap = new T.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
	aoMap.needsUpdate = true;

	const off = sample('off');
	check(off.every(v => v < 3), 'без IBL и источников PBR-поверхность чёрная', off);
	scene.environmentIntensity = 0.7;
	const ibl = createEnvironmentLighting({ renderer, scene, texture, intensity: 0.35 });
	const diffuse = sample('diffuse');
	check(diffuse[0] > diffuse[1] + 45 && diffuse[1] > diffuse[2] + 6, 'HDR-панорама освещает диффузный материал', diffuse);
	material.metalness = 1;
	material.roughness = 0.12;
	const reflection = sample('reflection');
	check(reflection[0] > reflection[1] + 55, 'PMREM даёт отражение на металле', reflection);
	material.metalness = 0;
	material.roughness = 1;
	scene.add(ambient);
	const combined = sample('hemi+ibl');
	check(combined[1] > diffuse[1] + 12 && combined[0] > combined[1] + 20, 'hemi и IBL складываются', combined);
	material.aoMap = aoMap;
	material.needsUpdate = true;
	const occluded = sample('material AO');
	check(occluded.every(v => v < 3), 'материальный AO гасит hemi и IBL', occluded);
	const direct = new T.DirectionalLight(0xffffff, 1);
	direct.position.z = 3;
	scene.add(direct);
	const occludedDirect = sample('material AO+direct');
	check(occludedDirect[0] > 45 && near(occludedDirect, [occludedDirect[0], occludedDirect[0], occludedDirect[0]]),
		'материальный AO не гасит прямой свет', occludedDirect);
	scene.remove(ambient, direct);
	material.aoMap = null;
	material.needsUpdate = true;

	const obstacleGeometry = new T.BoxGeometry(0.7, 0.7, 0.2);
	const obstacle = new T.Mesh(obstacleGeometry, material);
	obstacle.position.z = 0.1;
	scene.add(obstacle);
	const post = new PostPipeline({ renderer, scene, camera, hdr: true, fxaa: false,
		ao: { enabled: true, radius: 0.45, intensity: 2, resolutionScale: 1, strength: 1, ambientShare: 0.8 } });
	function postPixels() {
		post.render();
		const buffer = new Uint8Array(size * size * 4);
		gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
		return buffer;
	}
	const withAO = postPixels();
	post.setAO({ enabled: false });
	const withoutAO = postPixels();
	let darkened = 0;
	for (let i = 0; i < withAO.length; i += 4) if (withoutAO[i] - withAO[i] > 7) darkened++;
	check(darkened > 12 && darkened < size * size / 2, 'экранный AO локально затемняет IBL вокруг препятствия', darkened);
	post.dispose();
	scene.remove(obstacle);
	obstacleGeometry.dispose();

	ibl.dispose();
	ibl.dispose();
	check(scene.environment === null && scene.environmentIntensity === 0.7 && scene.background === background && sourceDisposals === 0,
		'dispose восстанавливает состояние и не освобождает внешнюю панораму', { sourceDisposals, intensity: scene.environmentIntensity });
	const restored = sample('restored');
	check(near(off, restored), 'пиксели совпадают после выключения IBL', restored);

	const face = document.createElement('canvas');
	face.width = face.height = 16;
	const ctx = face.getContext('2d');
	ctx.fillStyle = '#42b743';
	ctx.fillRect(0, 0, 16, 16);
	const cube = new T.CubeTexture(Array(6).fill(face));
	cube.colorSpace = T.SRGBColorSpace;
	cube.needsUpdate = true;
	const cubeIBL = createEnvironmentLighting({ renderer, scene, texture: cube });
	const green = sample('cube');
	check(green[1] > green[0] + 35 && green[1] > green[2] + 35, 'cubemap освещает сцену', green);
	cubeIBL.dispose();

	const otherScene = new T.Scene();
	otherScene.environment = texture;
	otherScene.environmentIntensity = 0.2;
	scene.environment = texture; // Внешнее окружение, которое контроллер должен вернуть.
	const skySystem = createSkySystem({ clouds: false, sky: { sunHalo: 0, sunsetGlow: 0, belowDarken: 1 } });
	const sky = skySystem.sky;
	const setSkyColor = (r, g, b) => {
		sky.uniforms.uZenith.value.setRGB(r, g, b);
		sky.uniforms.uHorizon.value.copy(sky.uniforms.uZenith.value);
	};
	setSkyColor(0.06, 0.18, 0.7);
	// Захват не должен зависеть от положения, масштаба или локального тумана купола.
	sky.position.set(12345, 300, -3200);
	sky.scale.setScalar(0.125);
	sky.uniforms.uFlash.value = 6;
	sky.uniforms.uSkyFogAmt.value = 1;
	const engine = new Engine({ scene, renderer });
	const warmed = renderer.info.memory.textures;
	for (let cycle = 0; cycle < 2; cycle++) {
		const dynamic = createEnvironmentLighting({ engine, sky, size: 32, updateInterval: 0.25 });
		const first = scene.environment;
		const blue = sample(`sky first ${cycle}`);
		check(blue[2] > blue[0] + 35, 'захватывается цвет купола, а не туман/молния', blue);
		setSkyColor(0.75, 0.08, 0.05);
		engine.frame(0.125);
		check(scene.environment === first && near(blue, sample(`sky before interval ${cycle}`)), 'до интервала PMREM не меняется');
		const active = renderer.info.memory.textures;
		engine.frame(0.125);
		const second = scene.environment;
		const red = sample(`sky after interval ${cycle}`);
		check(second !== first && red[0] > blue[0] + 30, 'после интервала отражается новый цвет неба', red);
		setSkyColor(0.06, 0.18, 0.7);
		dynamic.refresh();
		check(scene.environment !== second && near(blue, sample(`sky manual ${cycle}`)), 'ручное обновление меняет свет немедленно');
		check(renderer.info.memory.textures === active, 'каждое обновление освобождает предыдущий render target', renderer.info.memory.textures - active);
		check(otherScene.environment === texture && otherScene.environmentIntensity === 0.2, 'другая сцена не затронута');
		if (cycle === 1) {
			scene.environment = cube;
			scene.environmentIntensity = 0.4;
			dynamic.refresh();
		}
		dynamic.dispose();
		engine.frame(0.25);
		check(scene.environment === (cycle ? cube : texture) && scene.environmentIntensity === (cycle ? 0.4 : 0.7),
			'после dispose прежнее или внешнее окружение сохраняется', { cycle, intensity: scene.environmentIntensity });
		check(renderer.info.memory.textures === warmed, 'после dispose нет утечки PMREM в повторных циклах', renderer.info.memory.textures - warmed);
	}
	engine.dispose();
	skySystem.dispose();
	geometry.dispose();
	material.dispose();
	aoMap.dispose();
	texture.dispose();
	cube.dispose();
	const error = gl.getError();
	check(error === gl.NO_ERROR, 'gl.getError', error);
	return { checks, failures, pixels };
}
