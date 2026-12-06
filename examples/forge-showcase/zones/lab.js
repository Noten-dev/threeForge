import * as THREE from 'three';
import * as TF from 'threeforge';

export const meta = {
	id: 'lab', label: 'Лаборатория API', spawn: [100, -100],
	description: 'Кисть рельефа, отражения воды, атмосфера, рецепты моделей и звук'
};

/** Все действия ниже исполняются в общей сцене; код показывается в API-навигаторе. */
export function build(ctx) {
	const { scene, engine, world, sky, post, audio, scope } = ctx;
	const [x, z] = meta.spawn;
	const group = new THREE.Group();
	group.name = 'api-laboratory';
	scope.add(scene, group);
	const section = ctx.addSection('lab', 'Лаборатория API');
	const status = document.createElement('p');
	status.className = 'ui-hint'; status.setAttribute('role', 'status');
	section.appendChild(status);
	const actions = {};

	function button(id, label, action) {
		actions[id] = action;
		const el = document.createElement('button');
		el.type = 'button'; el.className = 'ui-btn'; el.textContent = label;
		el.dataset.action = id;
		ctx.registerButton(el, () => { action(); post.resetHistory(); });
		section.appendChild(el);
	}
	function select(label, names, action) {
		const el = document.createElement('select');
		el.setAttribute('aria-label', label);
		for (const name of names) {
			const option = document.createElement('option');
			option.value = name; option.textContent = name; el.appendChild(option);
		}
		scope.listen(el, 'change', () => action(el.value));
		section.appendChild(el);
		return el;
	}

	// Кисть на общем мире: обновляются и Worker-чанки, и collision, и splatmap.
	const brushX = x - 12, brushZ = z + 2;
	const markerGeometry = scope.own(new THREE.TorusGeometry(6, 0.12, 6, 64));
	const markerMaterial = scope.own(new THREE.MeshBasicMaterial({ color: 0x69e9cf }));
	const marker = new THREE.Mesh(markerGeometry, markerMaterial);
	marker.rotation.x = -Math.PI / 2;
	marker.position.set(brushX, world.groundHeight(brushX, brushZ) + 0.2, brushZ);
	scope.add(group, marker);
	function replaceSplat(action) {
		const previous = world.splatmapTexture;
		action();
		if (previous && previous !== world.splatmapTexture) previous.dispose();
	}
	function edit(mode) {
		replaceSplat(() => world.editHeight(brushX, brushZ, 9, mode === 'flatten' || mode === 'smooth' ? 0.8 : 2, mode));
		marker.position.y = world.groundHeight(brushX, brushZ) + 0.2;
		status.textContent = 'Кисть ' + mode + ': поверхность ' + world.groundHeight(brushX, brushZ).toFixed(2) + ' м';
	}
	for (const [mode, label] of [['raise', 'Поднять рельеф'], ['lower', 'Опустить'], ['flatten', 'Выровнять'], ['smooth', 'Сгладить']]) {
		button('terrain-' + mode, label, () => edit(mode));
	}
	button('terrain-reset', 'Сброс рельефа', () => {
		replaceSplat(() => world.clearEdits()); marker.position.y = world.groundHeight(brushX, brushZ) + 0.2;
		status.textContent = 'Исходный рельеф восстановлен';
	});

	// Демонстрационный бассейн выше земли: отражение видно независимо от уровня моря.
	const waterX = x + 10, waterZ = z - 6;
	let level = -Infinity;
	for (const dx of [-8, 0, 8]) for (const dz of [-8, 0, 8]) {
		level = Math.max(level, world.groundHeight(waterX + dx, waterZ + dz) + 1);
	}
	const basin = scope.own(TF.createModel({ name: 'reflection-basin', parts: [
		{ geometry: { width: 17, height: 0.6, depth: 17 }, position: [0, -0.65, 0], color: 0x668c8e },
		{ geometry: { width: 0.4, height: 1.2, depth: 17 }, position: [-8.3, -0.3, 0], color: 0xa9b8b3, mirror: 'x' },
		{ geometry: { width: 17, height: 1.2, depth: 0.4 }, position: [0, -0.3, -8.3], color: 0xa9b8b3, mirror: 'z' },
		{ type: 'torus', geometry: { radius: 2.3, tube: 0.25 }, position: [0, 3, -5], color: 0xffb46c },
		{ type: 'box', geometry: { width: 1.5, height: 4, depth: 1.5 }, position: [-4, 1, -5], color: 0x5acabe }
	], position: [waterX, level, waterZ], fog: ctx.fog, sunShadow: true }));
	scope.add(group, basin);
	// Выделяем render targets до привязки depth-текстуры на первом кадре.
	const bufferSize = ctx.renderer.getDrawingBufferSize(new THREE.Vector2());
	post.setSize(bufferSize.x, bufferSize.y);
	const shore = scope.own(TF.createShoreHeightTexture(world.terrain, {
		centerX: waterX, centerZ: waterZ, worldSize: 32, size: 64, level, yOffset: world.yOffset
	}));
	const water = scope.own(new TF.WaterSurface({ level, size: 16, segments: 24, opacity: 0.8,
		fog: ctx.fog,
		reflection: { enabled: true, resolutionScale: 0.35, nearDistance: 64, farUpdateEvery: 4 },
		refraction: { enabled: true, strength: 0.04, depthTexture: post.sceneRT.depthTexture },
		waves: [0, 1, 2, 3].map(i => ({ direction: i, length: 7 + i, amplitude: 0.035, speed: 0.4 }))
	}));
	water.position.x = waterX; water.position.z = waterZ;
	const cycle = ctx.rig.cycle;
	const previousWaterUniforms = cycle.waterUniforms;
	scope.defer(() => {
		if (cycle.waterUniforms === water.uniforms) cycle.waterUniforms = previousWaterUniforms;
	});
	water.bindSunCycle(cycle);
	water.attachReflection(scene, ctx.renderer);
	scope.defer(() => water.bindPostPipeline(null));
	water.bindPostPipeline(post);
	water.setShoreHeightTexture(shore, { centerX: waterX, centerZ: waterZ, worldSize: 32 });
	scope.add(group, water);
	scope.system(water, 31);
	button('reflection', 'Отражение: вкл/выкл', () => {
		water.planarReflection.enabled = !water.planarReflection.enabled;
		// Отключённый render сохраняет последний кадр: убираем также его вклад.
		water.uniforms.uReflectionMap.value = water.planarReflection.enabled ? water.planarReflection.texture : null;
		status.textContent = 'PlanarReflection: ' + water.planarReflection.enabled;
	});
	button('refraction', 'Глубина воды: вкл/выкл', () => {
		const u = water.uniforms.uRefractionStrength;
		u.value = u.value > 0 ? 0 : 0.04;
		status.textContent = 'Поглощение по глубине: ' + (u.value > 0);
	});

	// Все пресеты доступны без ухода на отдельную страницу. Рецепт проверяется до сборки.
	let model = null;
	scope.defer(() => {
		model?.dispose();
		model = null;
	});
	function showModel(name) {
		const recipe = TF.getModelPreset(name);
		const check = TF.validateModelRecipe(recipe);
		if (!check.ok) throw new Error(JSON.stringify(check.errors));
		const position = [x, world.groundHeight(x, z - 16), z - 16];
		const next = TF.createModel({ ...recipe, position, anchor: 'base', fog: ctx.fog, sunShadow: true });
		const previous = model;
		model = next;
		previous?.dispose();
		group.add(model);
		status.textContent = 'createModel: ' + name + ' · рецепт корректен';
	}
	const presets = TF.getModelPresets().map(preset => preset.name);
	select('Пресет модели', presets, showModel);
	showModel(presets[0]);
	actions.model = showModel;

	// Настроения, многослойные облака, закат и ночь в том же мире.
	select('Атмосфера', Object.keys(TF.SKY_LOOK_PRESETS), name => {
		sky.setLook(name, {}, { duration: 2 });
		status.textContent = 'Переход атмосферы: ' + name + ' (2 с)';
	});
	button('sky-blend', 'Смешать день и закат', () => {
		sky.blendLooks('clear-noon', 'coral-sunset', 0.5, { duration: 2 });
	});
	let previousStretch;
	scope.defer(() => {
		if (previousStretch !== undefined) sky.clouds.uniforms.uCloudStretch.value.copy(previousStretch);
	});
	button('cloud-streaks', 'Вытянутые облака', () => {
		const stretch = sky.clouds.uniforms.uCloudStretch.value;
		previousStretch ??= stretch.clone();
		stretch.set(stretch.x === 1 ? 1 / 6 : 1, 1, Math.cos(0.4), Math.sin(0.4));
	});
	const lowpoly = scope.own(new TF.CloudLayer({ style: 'lowpoly', coverage: 0.7,
		lowpoly: { count: 64, seed: 9, size: 0.035, altitude: 0.3 } }));
	scope.defer(() => sky.sky.remove(lowpoly));
	lowpoly.attachTo(sky.sky); lowpoly.visible = false;
	lowpoly.bindSunCycle(ctx.rig.cycle); lowpoly.bindWeather(ctx.weather);
	scope.system(lowpoly, 6);
	scope.defer(() => {
		const index = post.prepassExclude.indexOf(lowpoly);
		if (index !== -1) post.prepassExclude.splice(index, 1);
	});
	post.prepassExclude.push(lowpoly);
	let previousVisibility;
	scope.defer(() => {
		if (previousVisibility === undefined) return;
		for (const [layer, visible] of previousVisibility) layer.visible = visible;
	});
	button('cloud-style', 'Процедурные / lowpoly', () => {
		previousVisibility ??= sky.cloudLayers.map(layer => [layer, layer.visible]);
		lowpoly.visible = !lowpoly.visible;
		for (const layer of sky.cloudLayers) layer.visible = !lowpoly.visible;
	});

	// Связанные тени облаков на отдельном образце материала.
	const patchMaterial = scope.own(TF.createTerrainMaterial({ terrain: world.terrain, fog: ctx.fog,
		textureSize: 64, cloudShadows: { cloudLayer: sky.clouds }, sunShadow: true }));
	for (const texture of patchMaterial.tfTerrain.ownedTextures || []) scope.own(texture);
	const patchGeometry = scope.own(new THREE.BoxGeometry(8, 0.4, 8));
	const patch = new THREE.Mesh(patchGeometry, patchMaterial);
	patch.position.set(x - 16, world.groundHeight(x - 16, z - 16) + 1.5, z - 16);
	scope.add(group, patch);

	button('audio', 'Пространственный звук', () => {
		audio.unlock();
		audio.playTone({ freq: 520, freqEnd: 180, duration: 0.6, gain: 0.15,
			position: new THREE.Vector3(x, world.groundHeight(x, z) + 2, z) });
		status.textContent = audio.supported ? 'Тон 520 → 180 Гц, источник в центре лаборатории' : 'WebAudio недоступен';
	});
	let swingTime = 1;
	const weapon = ctx.vm.items[0].object;
	const baseRotation = weapon.rotation.z;
	let beforeSwingVisible;
	scope.defer(() => { weapon.rotation.z = baseRotation; });
	scope.defer(() => {
		if (swingTime < 1) ctx.vm.visible = beforeSwingVisible;
	});
	const swingSystem = { update(dt) {
		const wasSwinging = swingTime < 1;
		swingTime = Math.min(1, swingTime + dt * 3);
		weapon.rotation.z = baseRotation - Math.sin(swingTime * Math.PI) * 1.2;
		if (wasSwinging && swingTime === 1) ctx.vm.visible = document.pointerLockElement === ctx.renderer.domElement;
	} };
	scope.system(swingSystem, 51);
	button('swing', 'Взмах мечом', () => {
		if (swingTime === 1) beforeSwingVisible = ctx.vm.visible;
		swingTime = 0;
		ctx.vm.visible = true;
	});
	button('profile', 'Профиль систем', () => {
		status.textContent = engine.getProfile().slice(0, 4).map(row => JSON.stringify(row)).join('\n');
	});

	return { actions, water };
}
