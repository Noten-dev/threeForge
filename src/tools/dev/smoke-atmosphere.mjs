/** Контракты закатных вариантов, общих uniforms и масштабирования тумана. */
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as TF from '../../threeforge-v2_6_0.js';

const plain = new TF.SkyDome();
assert.equal(plain.uniforms.uStarRotationSpeed.value, 0);
const rotatingSky = new TF.SkyDome({ starRotationSpeed: 0.015, timeScale: 2 });
rotatingSky.update(0.25);
assert.equal(rotatingSky.uniforms.uStarRotationSpeed.value, 0.015);
assert.equal(rotatingSky.uniforms.uTime.value, 0.5);
assert.match(rotatingSky.material.fragmentShader, /tfStarsLayer\( starDir/g);
// Видимое вращение противоположно вращению направления выборки в шейдере.
const east = new THREE.Vector3(0, 0, -1);
const rising = east.clone().applyAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 4);
const west = east.clone().applyAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
const sunPath = new TF.SunCycle({ autoAdvance: false });
sunPath.setTime(6);
assert.ok(east.distanceTo(sunPath.sunDirection) < 1e-10);
sunPath.setTime(18);
assert.ok(west.distanceTo(sunPath.sunDirection) < 1e-10);
assert.ok(rising.y > 0);
assert.match(rotatingSky.material.fragmentShader, /cs \* dir\.y \+ sn \* dir\.z, -sn \* dir\.y \+ cs \* dir\.z/);
rotatingSky.dispose();
const off = new TF.SkyDome({ sunset: { enabled: false } });
assert.equal(plain.material.fragmentShader, TF.TF_SKY_FRAG);
assert.equal(off.material.fragmentShader, plain.material.fragmentShader);
assert.equal(plain.uniforms.uSunsetShape, undefined);
const sunset = new TF.SkyDome({ sunset: { enabled: true, width: 0, bandHeight: -1, range: NaN } });
assert.equal(sunset.sunsetEnabled, true);
assert.ok(sunset.uniforms.uSunsetShape.value.x > 0);
assert.ok(sunset.uniforms.uSunsetShape.value.y > sunset.uniforms.uSunsetShape.value.x);
assert.equal(sunset.uniforms.uSunsetRange.value.y, 0.12);
const cloud = new TF.CloudLayer({ streaks: { enabled: true, stretch: 5, detail: 2, angle: 0.1 } });
cloud.attachTo(sunset);
assert.equal(cloud.uniforms.uSunsetShape, sunset.uniforms.uSunsetShape);
assert.equal(cloud.uniforms.uSunsetBand, sunset.uniforms.uSunsetBand);
const version = cloud.material.version;
cloud.shareSkyUniforms(sunset);
assert.equal(cloud.material.version, version, 'повторное связывание не перекомпилирует материал');
cloud.attachTo(plain);
assert.equal(cloud.sunsetEnabled, false);
assert.equal(cloud.material.defines.TF_SUNSET, undefined);
assert.equal(cloud.uniforms.uSunsetShape, undefined);
assert.equal(cloud.material.fragmentShader, TF.TF_CLOUD_FRAG);
const independent = new TF.CloudLayer({ sunset: { enabled: true, width: 0.04 } });
const ownShape = independent.uniforms.uSunsetShape;
independent.attachTo(sunset).attachTo(plain);
assert.equal(independent.uniforms.uSunsetShape, ownShape, 'восстановлена собственная палитра облаков');

const terrainMat = TF.createTerrainMaterial({ textures: false,
	cloudShadows: { enabled: true, cloudLayer: cloud } });
assert.equal(terrainMat.defines.TF_CLOUD_STREAKS, '1');
assert.equal(terrainMat.tfTerrain.cloudShadows.uniforms.uCloudStructure, cloud.uniforms.uCloudStructure);
assert.equal(terrainMat.tfTerrain.cloudShadows.uniforms.uCloudCover, cloud.uniforms.uCloudCover);
const cloudVersion = cloud.material.version;
cloud.configure({ variation: 0.8, massScale: 0.2, detail: 0.5, horizonBlur: 0.9 });
assert.equal(cloud.material.version, cloudVersion);
assert.equal(terrainMat.tfTerrain.cloudShadows.uniforms.uCloudStructure.value.x, 0.8);
assert.equal(terrainMat.tfTerrain.cloudShadows.uniforms.uCloudStretch, cloud.uniforms.uCloudStretch);
cloud.uniforms.uCloudStretch.value.x = 0.4;
assert.equal(terrainMat.tfTerrain.cloudShadows.uniforms.uCloudStretch.value.x, 0.4);
terrainMat.dispose();

const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 6500);
camera.position.y = 10;
const fog = new TF.FogManager({ camera, adaptiveFar: false, preset: 'haze', waterLevel: -100 });
const before = fog.getState();
const hDensity = fog.uniforms.tfFogHeight.value.x;
fog.setDistanceScale(4);
assert.equal(fog.uniforms.tfFogParams.value.x, before.near * 4);
assert.equal(fog.uniforms.tfFogParams.value.y, before.far * 4);
assert.ok(Math.abs(fog.uniforms.tfFogParams.value.z * 4 - 0.0042) < 1e-12);
assert.equal(fog.uniforms.tfFogHeight.value.x, hDensity / 4);
assert.equal(camera.far, 6500, 'adaptiveFar=false сохраняет clipping камеры');
sunset.bindFog(fog);
fog.setPreset('haze', true);
assert.equal(sunset.uniforms.uSkyFogAmt.value, 0.18);
fog.setEnabled(false);
assert.equal(sunset.uniforms.uSkyFogAmt.value, 0);
assert.equal(sunset.uniforms.uHorizonVeil.value, 0);
assert.equal(fog.uniforms.tfFogParams.value.z, 0);
assert.equal(fog.uniforms.tfFogHeight.value.w, 0);
fog.setEnabled(true);
assert.equal(sunset.uniforms.uHorizonVeil.value, sunset.horizonVeil);
assert.equal(sunset.uniforms.uSkyFogAmt.value, 0.18);
fog.submerge = 1;
fog.setDistanceScale(100);
assert.equal(fog.uniforms.tfFogParams.value.x, 1);
assert.equal(fog.uniforms.tfFogParams.value.y, 46);
assert.ok(Math.abs(fog.uniforms.tfFogParams.value.z - 0.05) < 1e-12);
for (const value of [0, -1, NaN, Infinity]) {
	assert.throws(() => fog.setDistanceScale(value), RangeError);
	assert.throws(() => new TF.FogManager({ distanceScale: value }), RangeError);
}
sunset.unbindFog();
assert.equal(fog.sky, null);
assert.equal(fog.skyUniforms, null);
cloud.dispose(); independent.dispose(); plain.dispose(); off.dispose(); sunset.dispose();
// Lowpoly: детерминизм, ветер, покрытие и жизненный цикл фасада.
const lowOptions = { style: 'lowpoly', lowpoly: { count: 8, seed: 17 } };
const low = new TF.CloudLayer(lowOptions);
const same = new TF.CloudLayer(lowOptions);
const other = new TF.CloudLayer({ style: 'lowpoly', lowpoly: { count: 8, seed: 18 } });
assert.deepEqual(low.geometry.attributes.position.array, same.geometry.attributes.position.array);
assert.notDeepEqual(low.geometry.attributes.tfCloudCenter.array, other.geometry.attributes.tfCloudCenter.array);
const lobeCounts = new Map();
for (const rank of low.geometry.attributes.tfCloudRank.array) lobeCounts.set(rank, (lobeCounts.get(rank) || 0) + 1);
assert.equal(lobeCounts.size, 8);
assert.ok(new Set(lobeCounts.values()).size > 1, 'облака состоят из разного числа частей');
for (const count of lobeCounts.values()) assert.ok(count >= 8 * 240 && count <= 14 * 240 && count % 240 === 0);
assert.equal(low.material.depthWrite, true);
low.update(0.1);
assert.ok(low.uniforms.uWindOff.value.length() > 0);
low.setCoverage(0);
for (let i = 0; i < 500; i++) low.update(0.25);
assert.ok(low.coverage < 1e-10);
const lowScene = new THREE.Scene();
const lowEngine = new TF.Engine();
const lowCycle = new TF.SunCycle();
const lowSystem = TF.createSkySystem({ scene: lowScene, engine: lowEngine, sunCycle: lowCycle,
	sky: { sunset: { enabled: true } }, clouds: lowOptions });
assert.equal(lowSystem.clouds.style, 'lowpoly');
assert.equal(lowSystem.clouds.uniforms.uSunDir, lowSystem.sky.uniforms.uSunDir);
assert.equal(lowSystem.clouds.sunsetEnabled, true);
assert.equal(lowEngine.systems.length, 1);
let lowDisposed = 0;
lowSystem.clouds.geometry.addEventListener('dispose', () => lowDisposed++);
lowSystem.clouds.material.addEventListener('dispose', () => lowDisposed++);
lowSystem.dispose();
assert.equal(lowDisposed, 2);
assert.equal(lowEngine.systems.length, 0);
assert.equal(lowScene.children.length, 0);
assert.equal(lowCycle.skyUniforms, null);
low.dispose(); same.dispose(); other.dispose();
// Художественные пресеты и живая смена палитры без потери общих uniforms.
const lookCycle = new TF.SunCycle({ autoAdvance: false });
const originalColor = lookCycle.zenithColor;
const lookFog = new TF.FogManager({ sunCycle: lookCycle, adaptiveFar: false });
const looks = TF.createSkySystem({ sunCycle: lookCycle, fog: lookFog });
assert.equal(looks.look, null);
assert.equal(looks.sky.material.fragmentShader, TF.TF_SKY_FRAG);
for (const name of Object.keys(TF.SKY_LOOK_PRESETS)) {
	looks.setLook(name);
	assert.equal(looks.getState().look, name);
	assert.equal(lookCycle.zenithColor, originalColor);
	assert.equal(looks.clouds.uniforms.uZenith.value, lookCycle.zenithColor);
	assert.ok(Math.abs(lookCycle.time - TF.SKY_LOOK_PRESETS[name].time) < 1e-10);
}
assert.equal(looks.clouds.uniforms.uSunsetDirectionality, looks.sky.uniforms.uSunsetDirectionality);
looks.setLook('coral-sunset');
const lookVersion = looks.sky.material.version;
looks.setLook('coral-sunset', { sunset: { directionality: 0, width: 0.2 }, clouds: { coverage: 0.4 } });
assert.equal(looks.sky.material.version, lookVersion);
assert.equal(looks.sky.uniforms.uSunsetDirectionality.value, 0);
assert.equal(looks.clouds.baseCoverage, 0.4);
assert.equal(TF.SKY_LOOK_PRESETS['coral-sunset'].sunset.width, 0.12);
looks.setLook('winter-day');
assert.equal(looks.sky.material.fragmentShader, TF.TF_SKY_FRAG);
assert.equal(looks.clouds.sunsetEnabled, false);
assert.throws(() => looks.setLook('missing'), /неизвестный/);
looks.dispose();
console.log('Atmosphere smoke OK: дефолты, uniforms, закат, lowpoly, семь настроений, переключение, dispose');

// Плавное смешивание, прерывание перехода и короткий путь через полночь.
const cycleT = new TF.SunCycle({ autoAdvance: false });
const continuous = TF.createSkySystem({ sunCycle: cycleT, look: 'winter-day' });
const startColor = cycleT.palette.zenithNight.clone();
continuous.setLook('rose-dusk', {}, { duration: 4 });
assert.ok(cycleT.palette.zenithNight.equals(startColor), 'нет скачка в начале');
continuous.update(2);
assert.equal(continuous.getState().transition, 0.5);
assert.ok(!cycleT.palette.zenithNight.equals(startColor));
const visibleColor = cycleT.palette.zenithNight.clone();
continuous.setLook('blue-hour', {}, { duration: 2 });
assert.ok(cycleT.palette.zenithNight.equals(visibleColor), 'новая цель берёт видимое состояние');
continuous.update(2);
assert.equal(continuous.getState().transition, 1);
continuous.setAtmosphere({ time: 23 });
continuous.setAtmosphere({ time: 1 }, { duration: 2 });
continuous.update(1);
assert.ok(cycleT.time < 0.01 || cycleT.time > 23.99, 'переход 23 → 1 через полночь');
continuous.update(1);
continuous.blendLooks('winter-day', 'coral-sunset', 0.5);
assert.ok(Math.abs(cycleT.time - 14.525) < 1e-9);
const stableMix = continuous.getAtmosphere();
continuous.setLook('starry-night');
continuous.blendLooks('winter-day', 'coral-sunset', 0.5);
assert.ok(continuous.getAtmosphere().sunset.horizonColor.equals(stableMix.sunset.horizonColor), 'смешивание не зависит от предыдущего настроения');
const copy = continuous.getAtmosphere(); copy.palette.zenithDay.set(0);
assert.notEqual(cycleT.palette.zenithDay.getHex(), 0);
continuous.dispose();
// Осадки закрывают даже исходно чистое небо; гроза темнее дождя.
for (const style of ['procedural', 'lowpoly']) {
	const wc = new TF.CloudLayer({ style, coverage: 0, variation: 0.9 });
	const driver = { rain: 0, snow: 0, mode: 'clear', windSpeed: 2, windAngle: 0 };
	wc.bindWeather(driver);
	assert.equal(wc.uniforms.uCloudStructure.value.x, 0.9);
	for (const mode of ['rain', 'snow', 'storm']) {
		driver.mode = mode; driver.rain = mode === 'rain' ? 0.85 : mode === 'storm' ? 1 : 0; driver.snow = mode === 'snow' ? 1 : 0;
		for (let i = 0; i < 160; i++) wc.update(0.25);
		assert.equal(wc.overcast, 1, style + ' ' + mode);
		assert.ok(wc.coverage > 0.999);
		if (mode === 'storm') assert.ok(wc._darken < 0.25);
		if (style === 'lowpoly') assert.equal(wc._weatherCanopy.visible, true);
	}
	driver.mode = 'clear'; driver.rain = driver.snow = 0;
	for (let i = 0; i < 200; i++) wc.update(0.25);
	assert.equal(wc.overcast, 0);
	assert.ok(wc.coverage < 0.001);
	wc.dispose();
}
console.log('Continuous atmosphere OK: смешивание, retarget, полночь, дождь/снег/гроза, lowpoly canopy');

// Слои владеют независимыми высотами/ветром, но общими светом и погодой.
const layerScene = new THREE.Scene(), layerEngine = new TF.Engine();
const layerCycle = new TF.SunCycle({ autoAdvance: false });
const layerPost = { prepassExclude: [], resetHistory() {} };
const layerWeather = { mode: 'clear', rain: 0, snow: 0, windSpeed: 3, windAngle: 0 };
const layered = TF.createSkySystem({ scene: layerScene, engine: layerEngine, sunCycle: layerCycle,
	post: layerPost, weather: layerWeather, night: { enabled: true }, look: 'rose-dusk', clouds: { layers: [
		{ altitude: 550, thickness: 0.8, seed: 31 },
		{ altitude: 1350, thickness: 0.5, seed: 73, windMultiplier: 1.2 },
		{ altitude: 2700, thickness: 0.2, seed: 109, windMultiplier: 1.5 }
	] } });
assert.equal(layered.clouds, layered.cloudLayers[0]);
assert.deepEqual(layered.getState().cloudLayers.map(c => c.altitude), [550, 1350, 2700]);
assert.equal(layerPost.prepassExclude.length, 4);
assert.equal(layerEngine.systems.length, 1);
assert.notDeepEqual(layered.cloudLayers[0].uniforms.uWindOff.value, layered.cloudLayers[1].uniforms.uWindOff.value);
for (const layer of layered.cloudLayers) assert.equal(layer.uniforms.uNightDarkness, layered.sky.uniforms.uNightDarkness);
layered.setAtmosphere({ clouds: { altitude: 600, layerSpread: 2 } });
assert.deepEqual(layered.getState().cloudLayers.map(c => c.altitude), [600, 2200, 4900]);
// Розовые сумерки сохраняются, но глубокая ночь темнеет и остывает.
layered.setTime(18.55);
assert.equal(layerCycle.nightDarkness, 0);
assert.ok(layerCycle.zenithColor.r > layerCycle.zenithColor.b * 0.5);
const eveningAmbient = layerCycle.hemiIntensity;
layered.setTime(23);
assert.equal(layerCycle.nightDarkness, 1);
assert.ok(layerCycle.zenithColor.b > layerCycle.zenithColor.r);
assert.ok(layerCycle.zenithColor.r < 0.002);
assert.ok(layerCycle.hemiIntensity < eveningAmbient * 0.3);
assert.equal(layered.sky.uniforms.uNightDarkness.value, 1);
let layerDisposals = 0;
for (const layer of layered.cloudLayers) {
	layer.geometry.addEventListener('dispose', () => layerDisposals++);
	layer.material.addEventListener('dispose', () => layerDisposals++);
}
layered.dispose();
assert.equal(layerDisposals, 6);
assert.equal(layerPost.prepassExclude.length, 0);
assert.equal(layerScene.children.length, 0);
assert.equal(layerEngine.systems.length, 0);
console.log('Layer/night OK: высоты, ветер, связи uniforms, независимая ночь, dispose');
