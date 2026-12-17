/**
 * Smoke-тесты теневого оверхола ThreeForge (логика, без WebGL).
 * Запуск: npm run shadow
 */
import * as THREE from 'three';
import { SunLightShadow as RefSunLightShadow } from 'three/addons/lights/SunLightShadow.js';

const TF = await import('../../threeForge.js');

let failures = 0;
let checks = 0;
function ok(cond, label, extra) {
	checks++;
	if (cond !== true) {
		failures++;
		console.error('✗ ' + label + (extra !== undefined ? ' — ' + extra : ''));
	}
}
function near(a, b, eps = 1e-9) { return Math.abs(a - b) <= eps; }
function section(name) { console.log('— ' + name); }

function makeViewCamera(pos, target) {
	const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
	cam.position.copy(pos);
	cam.lookAt(target);
	cam.updateMatrixWorld(true);
	cam.updateProjectionMatrix();
	return cam;
}

// ---------------------------------------------------------------- 1. CSM
section('SunLightShadow: эквивалентность дефолтов эталону three (N=2, λ=0.5, fade=0.1)');
{
	const light = new TF.SunLight(0xffffff, 3);
	light.position.set(0.4, 0.8, 0.3).multiplyScalar(1000);
	light.updateMatrixWorld(true);
	const ref = new RefSunLightShadow();
	const mine = new TF.SunLightShadow();
	for (const sh of [ref, mine]) {
		sh.mapSize.set(1024, 1024);
		sh.radius = 1.6;
		sh.bias = -0.0004;
		sh.normalBias = 0.03;
		sh.camera.near = 0.5;
		sh.camera.far = 260;
	}
	const cam = makeViewCamera(new THREE.Vector3(10, 5, 20), new THREE.Vector3(0, 0, 0));
	ref.updateMatrices(light, cam);
	mine.updateMatrices(light, cam);
	ok(mine.getViewportCount() === 2, 'viewportCount=2');
	ok(mine._frameExtents.equals(ref._frameExtents), 'frameExtents равны', mine._frameExtents.toArray() + ' vs ' + ref._frameExtents.toArray());
	for (let i = 0; i < 2; i++) {
		const split = mine._cascadeData[i], expected = ref._cascadeData[i];
		ok(split.x === expected.x && split.y === expected.y && split.z === expected.z,
			`cascadeData[${i}]: границы и фейд совпадают`);
		ok(mine._viewports[i].equals(ref._viewports[i]), `viewport[${i}] равен`);
		const a = mine.getMatrix(i).elements, b = ref.getMatrix(i).elements;
		let same = true;
		for (let k = 0; k < 16; k++) if (!near(a[k], b[k], 1e-12)) same = false;
		ok(same, `matrix[${i}] равна`);
		const ca = mine.getCamera(i), cb = ref.getCamera(i);
		ok(near(ca.left, cb.left, 1e-9) && near(ca.far, cb.far, 1e-9) && ca.position.distanceTo(cb.position) < 1e-9,
			`camera[${i}] равна`);
	}
	mine.dispose();
}

section('SunLightShadow: splitLambda / cascadeFade / cascadeTiles');
{
	const light = new TF.SunLight();
	light.position.set(0, 1, 0);
	light.updateMatrixWorld(true);
	const cam = makeViewCamera(new THREE.Vector3(0, 2, 10), new THREE.Vector3(0, 0, 0));
	const sh = new TF.SunLightShadow({ cascades: 2 });
	sh.camera.near = 0.5; sh.camera.far = 200;

	sh.setSplitLambda(1).updateMatrices(light, cam);
	const uniformSplit = sh._cascadeData[0].y;   // конец каскада 0 = splits[1]
	sh.setSplitLambda(0).updateMatrices(light, cam);
	const logSplit = sh._cascadeData[0].y;
	sh.setSplitLambda(0.5).updateMatrices(light, cam);
	const midSplit = sh._cascadeData[0].y;
	ok(uniformSplit > logSplit, 'λ=1 (uniform) дальше λ=0 (log)', `${uniformSplit} vs ${logSplit}`);
	ok(near(midSplit, (uniformSplit + logSplit) / 2, 1e-9), 'λ=0.5 = среднее (прежнее поведение)');

	sh.setCascadeFade(0.3).updateMatrices(light, cam);
	const c0 = sh._cascadeData[0];
	ok(near(c0.z, c0.y - 0.3 * (c0.y - 0.1), 1e-6), 'cascadeFade=0.3: fadeStart = far − 0.3·(far−near)',
		`${c0.z} vs ${c0.y - 0.3 * (c0.y - 0.1)}`);

	sh.setCascadeTiles([2, 1]);
	ok(sh._frameExtents.x === 3 && sh._frameExtents.y === 1, 'frameExtents [2,1] → 3×1');
	sh.updateMatrices(light, cam);
	ok(near(sh._viewports[0].z, 2, 0.01) && near(sh._viewports[1].x, 2, 0.01), 'тайлы: каскад0 шириной 2, каскад1 с x=2');
	// разрешение каскада 0 вдвое выше → его тексель вдвое мельче (снап точнее)
	ok(sh._cameras[0].right > 0 && isFinite(sh._cameras[0].right), 'камера каскада 0 валидна');
	sh.dispose();
}

section('setSunCascadeCount: default for new shadows only');
{
	const before = new TF.SunLightShadow();
	try {
		TF.setSunCascadeCount(4);
		const after = new TF.SunLightShadow();
		ok(after.getCascadeCount() === 4 && before.getCascadeCount() === 2,
			'новый дефолт не меняет живую тень');
		const explicit = new TF.SunLightShadow({ cascades: 1 });
		ok(explicit.getCascadeCount() === 1, 'явное число каскадов имеет приоритет');
	} finally { TF.setSunCascadeCount(2); }
	const mat = TF.installSunShadowPatch(new THREE.MeshStandardMaterial());
	const cloned = TF.cloneMaterialPatched(mat);
	ok(cloned.__tfSunShadowPatched === true, 'cloneMaterialPatched переносит патч теней');
	mat.dispose();
	cloned.dispose();
}

// ------------------------------------------------------- 2. Качество/GLSL
section('setShadowQuality: генерация GLSL, cache key, униформы');
{
	const key0 = (() => { const m = new THREE.MeshStandardMaterial(); TF.installSunShadowPatch(m); return m.customProgramCacheKey(); })();
	TF.setShadowQuality({ taps: 24, soft: { mix: 0.7, depthGrowth: 0.3, radius: 2.5 } });
	const q = TF.getShadowQuality();
	ok(q.taps === 24 && q.soft === true, 'состояние quality обновлено');
	const vogelCount = (s) => (s.match(/vogelDiskSample\( \d+/g) || []).length;
	ok(vogelCount(TF.TF_SUN_SHADOW_FN) === 48, 'GLSL: 24 тапа × 2 кольца', vogelCount(TF.TF_SUN_SHADOW_FN));
	ok(near(TF.TF_SHADOW_UNIFORMS.tfShadowSoft.value.x, 0.7) && near(TF.TF_SHADOW_UNIFORMS.tfShadowSoft.value.z, 2.5), 'униформа tfShadowSoft');
	const m2 = new THREE.MeshStandardMaterial();
	TF.installSunShadowPatch(m2);
	const key1 = m2.customProgramCacheKey();
	ok(key1 !== key0, 'cache key изменился после setShadowQuality');
	ok(key1.indexOf(':t24:s:f') !== -1, 'cache key кодирует taps/soft/fade', key1);
	TF.setShadowQuality({ taps: 12, soft: false, fadeAllLights: true });
	ok(vogelCount(TF.TF_SUN_SHADOW_FN) === 12, 'возврат: 12 тапов, одно кольцо');
	ok(TF.TF_SUN_SHADOW_FN.indexOf('tfFadeShadow') !== -1, 'helper фейда присутствует');
	TF.setShadowQuality({ fadeAllLights: false });
	ok(TF.getShadowQuality().fadeAllLights === false, 'fadeAllLights выключается');
	TF.setShadowQuality({ fadeAllLights: true });
}

// ------------------------------------------------------------ 3. SunCycle
section('SunCycle: плавные тени (фикс «застывшей ночи»), луна');
{
	const sun = new TF.SunLight();
	sun.castShadow = true;
	const moon = new TF.DirectionalLight(0xbcd0ff, 0);
	moon.castShadow = true;
	moon.shadow.autoUpdate = false;
	const cycle = new TF.SunCycle({ sun, moon, autoAdvance: false, hoursPerSecond: 0 });
	cycle.setTime(12);
	ok(sun.shadow.intensity > 0.99 && sun.shadow.autoUpdate === true, 'полдень: тени солнца на полную');
	cycle.setTime(0);
	ok(sun.shadow.intensity === 0, 'полночь: shadow.intensity = 0 (застывшая карта НЕ сэмплируется)');
	ok(sun.shadow.autoUpdate === false, 'полночь: shadow-проход солнца выключен');
	ok(moon.shadow.autoUpdate === true, 'полночь: тени луны обновляются');
	ok(cycle.shadowFactor === 0 && cycle.moonShadowFactor > 0.99, 'shadowFactor / moonShadowFactor');
	cycle.setTime(6);
	ok(sun.shadow.intensity > 0 && sun.shadow.intensity < 1, 'рассвет: промежуточная интенсивность (без щелчка)');
	cycle.setTime(12);
}

section('createLightRig: moonShadow + bindShadowCamera');
{
	const scene = new THREE.Scene();
	const cam = makeViewCamera(new THREE.Vector3(0, 3, 12), new THREE.Vector3(0, 1, 0));
	const rig = TF.createLightRig({
		scene, autoAdvance: false, moonShadow: { mapSize: 512, range: 40 }
	});
	ok(rig.moon.castShadow === true, 'луна кастует тени');
	ok(rig.moon.shadow.mapSize.x === 512, 'карта луны 512');
	ok(rig.moon.shadow.autoUpdate === false, 'днём тени луны не рендерятся');
	rig.bindShadowCamera(cam);
	rig.setTime(0);
	rig.update(1 / 60);
	ok(rig.moon.shadow.autoUpdate === true, 'ночью тени луны включены');
	// followCamera делает тексельный снап позиции света (анти-мерцание) и
	// пересчитывает target от snapped-позиции → допуск ~тексель (range*2/mapSize)
	ok(rig.moon.target.position.distanceTo(cam.position) < 0.2, 'target луны ≈ камера (снап)', rig.moon.target.position.distanceTo(cam.position));
	const dist = rig.moon.position.distanceTo(cam.position);
	ok(dist > 10 && dist < 1000, 'луна перебазирована к камере (dist=' + dist.toFixed(1) + ')');
	const dirToMoon = new THREE.Vector3().subVectors(rig.moon.position, rig.moon.target.position).normalize();
	ok(dirToMoon.dot(rig.cycle.moonDirection) > 0.999, 'направление луны сохранено');
	rig.setTime(12);
	rig.update(1 / 60);
	ok(rig.moon.shadow.autoUpdate === false, 'днём снова выключены');
	rig.dispose();
	scene.clear();
}

// -------------------------------------------------------- 4. LightManager
// Обрабатываем запросы как WebGLShadowMap: после прохода карта существует,
// needsUpdate погашен. Реальные глубины и пиксели проверяет test:lighting.
function shadowFrame(manager) {
	manager.update(1 / 60);
	const grants = [];
	for (const light of manager.scene.children) {
		if (!light.isLight || !light.castShadow || !light.shadow.needsUpdate) continue;
		grants.push(light);
		light.shadow.map ??= new THREE.WebGLRenderTarget(1, 1);
		light.shadow.needsUpdate = false;
	}
	return grants;
}

section('LightManager: shadowRate / shadowBudget');
{
	const scene = new THREE.Scene();
	const cam = makeViewCamera(new THREE.Vector3(0, 2, 8), new THREE.Vector3(0, 0, 0));
	const mkLight = (x) => {
		const l = new TF.PointLight(0xffaa55, 8, 20, 2);
		l.position.set(x, 2, 0);
		l.castShadow = true;
		return l;
	};

	// (a) дефолт: каждый кадр
	{
		const lm = new TF.LightManager({ scene, camera: cam, maxPointLights: 2, pointShadowSlots: 2, maxSpotLights: 0 });
		lm.add(mkLight(0), { shadow: true });
		lm.add(mkLight(2), { shadow: true });
		shadowFrame(lm);
		ok(lm.stats.shadowUpdates === 2, 'дефолт: оба слота обновляются', lm.stats.shadowUpdates);
		shadowFrame(lm);
		ok(lm.stats.shadowUpdates === 2, 'дефолт: каждый кадр (без rate)');
		lm.dispose();
	}

	// (b) rate 10 Гц
	{
		const lm = new TF.LightManager({ scene, camera: cam, maxPointLights: 1, maxSpotLights: 0, shadowRate: 10 });
		const e = lm.add(mkLight(0), { shadow: true });
		shadowFrame(lm);
		ok(lm.stats.shadowUpdates === 1, 'rate: первый кадр (map==null) — всегда грант');
		let grants = 0;
		for (let i = 0; i < 30; i++) grants += shadowFrame(lm).length;
		// 0.5 c при 10 Гц → ~5 грантов (±1)
		ok(grants >= 4 && grants <= 6, 'rate 10 Гц: ~5 грантов за 0.5 с, получено ' + grants);
		ok(e.shadowRate === 10, 'entry.shadowRate из defaultShadowRate');
		lm.dispose();
	}

	// (c) budget 1 на три источника — round robin
	{
		const lm = new TF.LightManager({ scene, camera: cam, maxPointLights: 3, maxSpotLights: 0,
			pointShadowSlots: 3, shadowBudget: 1 });
		lm.add(mkLight(0), { shadow: true });
		lm.add(mkLight(1), { shadow: true });
		lm.add(mkLight(2), { shadow: true });
		const slots = shadowFrame(lm);
		ok(lm.stats.shadowUpdates === 3, 'budget=1: все новые карты инициализируются сразу', lm.stats.shadowUpdates);
		ok(slots.length === 3 && lm.stats.shadowInitializations === 3, 'нет shadow-слотов без первой карты');
		const who = [];
		for (let i = 0; i < 6; i++) {
			const grants = shadowFrame(lm);
			ok(grants.length === 1 && lm.stats.shadowPending === 2, 'одна карта и два ожидающих');
			who.push(grants[0]?.position.x);
		}
		ok(who.length === 6, '6 кадров → 6 грантов');
		for (let i = 0; i <= 3; i++) ok(new Set(who.slice(i, i + 3)).size === 3,
			'каждое окно из трёх кадров покрывает все слоты', JSON.stringify(who));
		ok(lm.stats.shadowWaitFrames === 2, 'максимум два пропущенных кадра');
		// Восстановление контекста: повторная инициализация даже при лимите.
		for (const light of slots) { light.shadow.map.dispose(); light.shadow.map = null; }
		ok(shadowFrame(lm).length === 3, 'после сброса карт бюджет не блокирует инициализацию');
		lm.dispose();
	}
	scene.clear();
}

section('LightManager: движение, видимость и границы действия при редком обновлении');
{
	const scene = new THREE.Scene();
	const group = new THREE.Group();
	const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
	mesh.castShadow = true;
	group.add(mesh);
	const lm = new TF.LightManager({ scene, maxPointLights: 2, maxSpotLights: 0, pointShadowSlots: 2,
		shadowRate: 0.1, shadowBudget: 1 });
	const left = lm.add({ intensity: 1, distance: 5 }, { shadow: true });
	const right = lm.add({ intensity: 1, distance: 5, position: new THREE.Vector3(20, 0, 0) }, { shadow: true });
	shadowFrame(lm);
	const at = x => {
		const grants = shadowFrame(lm);
		return grants.length === 1 && grants[0].position.x === x;
	};
	scene.add(group);
	ok(at(0), 'добавлена ветка с отбрасывающим тень объектом');
	left.light.color.set(0xff0000);
	lm.setIntensity(left, 2);
	ok(shadowFrame(lm).length === 0, 'изменение цвета и интенсивности не меняет глубину');
	mesh.position.x = 1;
	ok(at(0), 'движение рядом с первым светом не затрагивает второй');
	group.position.x = 20;
	ok(at(0) && lm.stats.shadowPending === 1, 'выход из старой области обновляет старую карту');
	ok(at(20) && lm.stats.shadowWaitFrames === 1, 'вход в новую область обновляет новую карту');
	group.visible = false;
	ok(at(20), 'скрытие родителя');
	group.visible = true;
	ok(at(20), 'возврат родителя');
	group.remove(mesh);
	ok(at(20), 'удаление из вложенной группы');
	mesh.position.x++;
	ok(shadowFrame(lm).length === 0, 'удалённый объект не портит карту');
	right.light.position.x++;
	ok(at(21), 'движение света обходит shadowRate');
	right.light.shadow.camera.near = 0.2;
	ok(at(21), 'сдвиг ближней плоскости обходит shadowRate');
	lm.setRange(right, 7);
	ok(at(21), 'изменение глубины освещения');
	lm.setBudget(null, null, { shadowBudget: 2 });
	ok(shadowFrame(lm).length === 0, 'смена только бюджета не пересоздаёт карты');
	lm.invalidateShadows();
	ok(shadowFrame(lm).length === 2, 'явное обновление после деформации');
	lm.dispose();
	mesh.geometry.dispose();
	mesh.material.dispose();
}

section('LightManager: смена владельцев и общая очередь point + spot');
{
	const scene = new THREE.Scene();
	const lm = new TF.LightManager({ scene, maxPointLights: 2, maxSpotLights: 1, fadeReserve: 0,
		pointShadowSlots: 1, spotShadowSlots: 1, shadowRate: 0.1, shadowBudget: 1 });
	const a = lm.add({ intensity: 2 }, { shadow: true });
	const b = lm.add({ intensity: 1 }, { shadow: true });
	const spot = lm.add({ type: 'spot', intensity: 1 }, { shadow: true });
	const [pointSlot, spotSlot] = shadowFrame(lm);
	const pointMap = pointSlot.shadow.map;
	b.light.shadow.intensity = 0.6;
	lm.setPriority(b, 5);
	spot.light.target.position.x++;
	ok(shadowFrame(lm)[0] === pointSlot && b.slot === 0 && a.slot === 1 &&
		pointSlot.shadow.intensity === 0.6, 'запрос из обычного слота получает теневой');
	ok(spotSlot.shadow.intensity === 0, 'ожидающий прожектор не показывает старую проекцию');
	for (let i = 0; i < 10; i++) {
		lm.setPriority(b, i % 2 ? 5 : 0);
		spot.light.target.position.x++;
		const grants = shadowFrame(lm);
		const granted = i % 2 ? pointSlot : spotSlot;
		const waiting = i % 2 ? spotSlot : pointSlot;
		ok(grants.length === 1 && grants[0] === granted && lm.stats.shadowWaitFrames === 1 &&
			waiting.shadow.intensity === 0 && granted.shadow.intensity > 0,
			'непрерывные смены владельца/цели не отнимают очередь; кадр ' + i);
	}
	ok(pointSlot.shadow.map === pointMap, 'перестановка владельцев не перевыделяет карту');
	shadowFrame(lm);
	spot.light.angle *= 0.7;
	ok(shadowFrame(lm)[0] === spotSlot, 'смена конуса прожектора');
	lm.setEnabled(b, false);
	ok(shadowFrame(lm)[0] === pointSlot && a.slot === 0, 'угасающий владелец сразу уступает теневой слот');
	lm.dispose();
}

section('LightManager: размер карты активного слота после смены профиля');
{
	const lm = new TF.LightManager({ scene: new THREE.Scene(), maxPointLights: 1, maxSpotLights: 1 });
	const point = lm.add(new TF.PointLight(), { shadow: true });
	const spot = lm.add(new TF.SpotLight(), { shadow: true });
	point.light.shadow.mapSize.set(128, 128);
	spot.light.shadow.mapSize.set(64, 64);
	const [p, s] = shadowFrame(lm);
	ok(p.shadow.mapSize.x === 128 && s.shadow.mapSize.x === 64, 'без профиля наследуется размер от источника');
	for (const name of ['low', 'ultra']) {
		const preset = TF.applyShadowQuality(name, { lights: lm });
		shadowFrame(lm);
		shadowFrame(lm);
		ok(p.shadow.mapSize.x === preset.pointMapSize && s.shadow.mapSize.x === preset.spotMapSize,
			'активные слоты сохраняют размер профиля ' + name);
		ok(point.light.shadow.mapSize.x === 128 && spot.light.shadow.mapSize.x === 64,
			'размеры исходных источников не изменены');
	}
	lm.dispose();
}

// ------------------------------------------------------------- 5. Пресеты
section('applyShadowQuality + SunShadowHelper');
{
	const scene = new THREE.Scene();
	const cam = makeViewCamera(new THREE.Vector3(0, 3, 10), new THREE.Vector3(0, 0, 0));
	const rig = TF.createLightRig({ scene, autoAdvance: false, moonShadow: true });
	const lights = new TF.LightManager({ scene, camera: cam });
	const p = TF.applyShadowQuality('ultra', { rig, lights });
	ok(p !== null && p.cascades === 4, 'ultra: 4 каскада');
	ok(TF.getSunCascadeCount() === 2, 'пресет рига не меняет дефолт новых теней');
	ok(rig.sun.shadow.getCascadeCount() === 4, 'солнце рига переконфигурировано');
	ok(rig.sun.shadow.mapSize.x === 1536, 'sun mapSize 1536');
	ok(rig.sun.shadow._frameExtents.x === 5, 'tiles [2,1,1,1] → атлас 5×');
	ok(rig.sun.shadow.splitLambda === 0.6, 'splitLambda 0.6');
	ok(TF.getShadowQuality().taps === 12 && TF.getShadowQuality().soft === false, 'пресет рига не меняет фильтр по умолчанию');
	TF.applyShadowQuality('high', { rig, lights });
	ok(rig.sun.shadow.getCascadeCount() === 2 && rig.sun.shadow.mapSize.x === 1024, 'high восстановил атлас рига');

	const helper = new TF.SunShadowHelper(rig.sun);
	scene.add(helper);
	helper.update(cam);
	ok(helper._geometry.drawRange.count === 2 * 24 + 2, 'helper: 2 каскада + направление', helper._geometry.drawRange.count);
	let finite = true;
	for (let i = 0; i < helper._geometry.drawRange.count * 3; i++) {
		if (!isFinite(helper._positions[i])) finite = false;
	}
	ok(finite, 'helper: координаты конечны');
	rig.sun.shadow.setCascadeCount(4);
	rig.sun.shadow.setCascadeTiles([2, 1, 1, 1]);
	helper.update(cam);
	ok(helper._geometry.drawRange.count === 4 * 24 + 2, 'helper: 4 каскада');
	helper.dispose();
	rig.dispose();
	lights.dispose();
	scene.clear();
}

// ------------------------------------------------- D2 (v2.9): лунная карта днём
section('D2: shadow.map луны существует с первого кадра (день/ночь)');
{
	const scene = new THREE.Scene();
	const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
	cam.position.set(0, 2, 0);
	const rig = TF.createLightRig({ scene, camera: cam, moonShadow: { mapSize: 256, range: 40 } });

	// полдень: проход луны выключен, но карта обязана быть запрошена к рендеру
	rig.setTime(12);
	rig.update(0);
	ok(rig.moon.castShadow === true, 'D2: луна — shadow-caster');
	ok(rig.moon.shadow.autoUpdate === false, 'D2: днём autoUpdate выключен');
	ok(rig.moon.shadow.needsUpdate === true, 'D2: днём needsUpdate=true (карта отрисуется первым кадром)');
	ok(rig.moon.shadow.intensity === 0, 'D2: днём вклад лунной тени = 0');

	// ночь: проход включается штатно
	rig.setTime(23);
	rig.update(0);
	ok(rig.moon.shadow.autoUpdate === true, 'D2: ночью autoUpdate включён');
	ok(rig.moon.shadow.intensity > 0.5, 'D2: ночью интенсивность лунной тени > 0.5');

	// SunCycle днём не сбрасывает needsUpdate (иначе карта не родится)
	rig.setTime(12);
	rig.update(0);
	ok(rig.moon.shadow.needsUpdate === true, 'D2: SunCycle не сбрасывает needsUpdate днём');
	rig.dispose();
	scene.clear();
}

// ---------------------------------------------------------------- итог
console.log(`\nSmoke: ${checks - failures}/${checks} проверок пройдено`);
if (failures > 0) { console.error('✗ ЕСТЬ ПАДЕНИЯ'); process.exit(1); }
console.log('✓ smoke OK');
