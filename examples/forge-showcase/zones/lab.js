import * as THREE from 'three';
import * as TF from 'threeforge';

export const meta = {
	id: 'lab', label: 'Лаборатория API', spawn: [100, -100],
	description: 'Кисть рельефа, отражения воды, атмосфера, рецепты моделей и звук'
};

/** Все действия ниже исполняются в общей сцене; код показывается в API-навигаторе. */
export function build(ctx) {
	const { scene, engine, world, sky, post, audio } = ctx;
	const [x, z] = meta.spawn;
	const group = new THREE.Group();
	group.name = 'api-laboratory';
	scene.add(group);
	const section = ctx.addSection('lab', 'Лаборатория API');
	const status = document.createElement('p');
	status.className = 'ui-hint'; status.setAttribute('role', 'status');
	section.appendChild(status);
	const cleanups = [];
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
		el.addEventListener('change', () => action(el.value));
		section.appendChild(el);
		return el;
	}

	// Кисть на общем мире: обновляются и Worker-чанки, и collision, и splatmap.
	const brushX = x - 12, brushZ = z + 2;
	const marker = new THREE.Mesh(new THREE.TorusGeometry(6, 0.12, 6, 64),
		new THREE.MeshBasicMaterial({ color: 0x69e9cf }));
	marker.rotation.x = -Math.PI / 2;
	marker.position.set(brushX, world.groundHeight(brushX, brushZ) + 0.2, brushZ);
	group.add(marker);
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
	const basin = TF.createModel({ name: 'reflection-basin', parts: [
		{ geometry: { width: 17, height: 0.6, depth: 17 }, position: [0, -0.65, 0], color: 0x668c8e },
		{ geometry: { width: 0.4, height: 1.2, depth: 17 }, position: [-8.3, -0.3, 0], color: 0xa9b8b3, mirror: 'x' },
		{ geometry: { width: 17, height: 1.2, depth: 0.4 }, position: [0, -0.3, -8.3], color: 0xa9b8b3, mirror: 'z' },
		{ type: 'torus', geometry: { radius: 2.3, tube: 0.25 }, position: [0, 3, -5], color: 0xffb46c },
		{ type: 'box', geometry: { width: 1.5, height: 4, depth: 1.5 }, position: [-4, 1, -5], color: 0x5acabe }
	], position: [waterX, level, waterZ], fog: ctx.fog, sunShadow: true });
	group.add(basin);
	// Выделяем render targets до привязки depth-текстуры на первом кадре.
	const bufferSize = ctx.renderer.getDrawingBufferSize(new THREE.Vector2());
	post.setSize(bufferSize.x, bufferSize.y);
	const water = new TF.WaterSurface({ level, size: 16, segments: 24, opacity: 0.8,
		fog: ctx.fog, sunCycle: ctx.rig.cycle,
		reflection: { enabled: true, resolutionScale: 0.35 },
		refraction: { enabled: true, strength: 0.04, post },
		waves: [0, 1, 2, 3].map(i => ({ direction: i, length: 7 + i, amplitude: 0.035, speed: 0.4 }))
	});
	water.position.x = waterX; water.position.z = waterZ;
	water.attachReflection(scene, ctx.renderer);
	water.bindPostPipeline(post);
	const shore = TF.createShoreHeightTexture(world.terrain, {
		centerX: waterX, centerZ: waterZ, worldSize: 32, size: 64, level, yOffset: world.yOffset
	});
	water.setShoreHeightTexture(shore, { centerX: waterX, centerZ: waterZ, worldSize: 32 });
	group.add(water); engine.addSystem(water, 31);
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
	function showModel(name) {
		const recipe = TF.getModelPreset(name);
		const check = TF.validateModelRecipe(recipe);
		if (!check.ok) throw new Error(JSON.stringify(check.errors));
		const next = TF.createModel({ ...recipe, anchor: 'base', fog: ctx.fog, sunShadow: true });
		next.position.set(x, world.groundHeight(x, z - 16), z - 16);
		if (model) { group.remove(model); model.dispose(); }
		model = next; group.add(model);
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
	button('cloud-streaks', 'Вытянутые облака', () => {
		const stretch = sky.clouds.uniforms.uCloudStretch.value;
		stretch.set(stretch.x === 1 ? 1 / 6 : 1, 1, Math.cos(0.4), Math.sin(0.4));
	});
	const lowpoly = new TF.CloudLayer({ style: 'lowpoly', coverage: 0.7, lowpoly: { count: 64, seed: 9, size: 0.035, altitude: 0.3 } });
	lowpoly.attachTo(sky.sky); lowpoly.visible = false;
	lowpoly.bindSunCycle(ctx.rig.cycle); lowpoly.bindWeather(ctx.weather);
	engine.addSystem(lowpoly, 6); post.prepassExclude.push(lowpoly);
	button('cloud-style', 'Процедурные / lowpoly', () => {
		lowpoly.visible = !lowpoly.visible;
		for (const layer of sky.cloudLayers) layer.visible = !lowpoly.visible;
	});

	// Связанные тени облаков на отдельном образце материала.
	const patchMaterial = TF.createTerrainMaterial({ terrain: world.terrain, fog: ctx.fog,
		textureSize: 64, cloudShadows: { cloudLayer: sky.clouds }, sunShadow: true });
	const patch = new THREE.Mesh(new THREE.BoxGeometry(8, 0.4, 8), patchMaterial);
	patch.position.set(x - 16, world.groundHeight(x - 16, z - 16) + 1.5, z - 16);
	group.add(patch);

	button('audio', 'Пространственный звук', () => {
		audio.unlock();
		audio.playTone({ freq: 520, freqEnd: 180, duration: 0.6, gain: 0.15,
			position: new THREE.Vector3(x, world.groundHeight(x, z) + 2, z) });
		status.textContent = audio.supported ? 'Тон 520 → 180 Гц, источник в центре лаборатории' : 'WebAudio недоступен';
	});
	let swingTime = 1;
	const weapon = ctx.vm.items[0].object;
	const baseRotation = weapon.rotation.z;
	const swingSystem = { update(dt) {
		const wasSwinging = swingTime < 1;
		swingTime = Math.min(1, swingTime + dt * 3);
		weapon.rotation.z = baseRotation - Math.sin(swingTime * Math.PI) * 1.2;
		if (wasSwinging && swingTime === 1) ctx.vm.visible = document.pointerLockElement === ctx.renderer.domElement;
	} };
	engine.addSystem(swingSystem, 51);
	button('swing', 'Взмах мечом', () => { swingTime = 0; ctx.vm.visible = true; });
	button('profile', 'Профиль систем', () => {
		status.textContent = engine.getProfile().slice(0, 4).map(row => JSON.stringify(row)).join('\n');
	});

	cleanups.push(() => {
		engine.removeSystem(water); engine.removeSystem(lowpoly); engine.removeSystem(swingSystem);
		weapon.rotation.z = baseRotation;
		post.prepassExclude.splice(post.prepassExclude.indexOf(lowpoly), 1);
		lowpoly.dispose(); water.dispose(); shore.dispose(); basin.dispose(); model.dispose();
		marker.geometry.dispose(); marker.material.dispose(); patch.geometry.dispose();
		for (const texture of patchMaterial.tfTerrain.ownedTextures || []) texture.dispose();
		patchMaterial.dispose(); scene.remove(group); section.parentElement.remove();
	});
	let disposed = false;
	return {
		actions, water,
		dispose() {
			if (disposed) return; disposed = true;
			for (const cleanup of cleanups) cleanup();
		}
	};
}
