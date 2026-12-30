/**
 * Валидация GLSL теневых шейдеров ThreeForge через glslangValidator (ESSL 3.00).
 *
 * Сборка: onBeforeCompile-патчи движка → ассемблер (glslassm.mjs) → glslang.
 * Матрица комбинаций: тип карты теней × число каскадов × тиры тапов × soft ×
 * состав источников (sun/dir/spot/point).
 *
 * Запуск: npm run shaders   (или node tools/dev/validate-shaders.mjs)
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GLSLANG_URL = 'https://github.com/KhronosGroup/glslang/releases/download/16.6.0/glslang-16.6.0-linux-x86_64-release.tar.gz';
const GLSLANG_SHA256 = '2c34071f56ecf39d16233294d3739cf43f981fd39080f2fd9dccb782101191ce';

/** Резолв бинаря glslang: GLSLANG_PATH → tools/dev/bin/glslang → автозагрузка. */
async function resolveGlslang() {
	if (process.env.GLSLANG_PATH && fs.existsSync(process.env.GLSLANG_PATH)) return process.env.GLSLANG_PATH;
	const local = path.join(__dirname, 'bin', process.platform === 'win32' ? 'glslang.exe' : 'glslang');
	if (fs.existsSync(local)) return local;
	if (process.platform !== 'linux' || process.arch !== 'x64') {
		throw new Error('glslang не найден: установите GLSLANG_PATH на бинарь glslangValidator 15+ '
			+ '(npm-пакет glslang-validator-prebuilt не годится — глючный ESSL300-билд, ложные ошибки на three r186)');
	}
	console.log('glslang не найден — скачиваю 16.6.0 в tools/dev/bin/ …');
	const res = await fetch(GLSLANG_URL);
	if (!res.ok) throw new Error('не удалось скачать glslang: HTTP ' + res.status);
	const archive = Buffer.from(await res.arrayBuffer());
	if (createHash('sha256').update(archive).digest('hex') !== GLSLANG_SHA256) {
		throw new Error('Не совпадает SHA-256 архива glslang; установка отменена.');
	}
	const binDir = path.dirname(local);
	fs.mkdirSync(binDir, { recursive: true });
	const staging = fs.mkdtempSync(path.join(binDir, '.glslang-'));
	try {
		execFileSync('tar', ['-xz', '-C', staging, '--strip-components=1', 'bin/glslang'],
			{ input: archive, stdio: 'pipe' });
		const executable = path.join(staging, 'glslang');
		fs.chmodSync(executable, 0o755);
		// Publish only an executable, complete file, even when two runs install it.
		fs.renameSync(executable, local);
	} finally {
		fs.rmSync(staging, { recursive: true, force: true });
	}
	return local;
}
const glslangPath = await resolveGlslang();

import { assembleFragment, rawLibFragment, SHADOWMAP_TYPE_DEFINES } from './glslassm.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-glsl-'));
let failures = 0;
let passed = 0;

export function validateFragment(label, glsl) {
	const file = path.join(tmpDir, label.replace(/[^\w.-]/g, '_') + '.frag');
	fs.writeFileSync(file, glsl);
	try {
		execFileSync(glslangPath, [file], { stdio: 'pipe' });
		passed++;
		return true;
	} catch (e) {
		// Ошибка запуска валидатора не является ошибкой GLSL.
		if (e.code) throw e;
		failures++;
		console.error('✗ ' + label);
		const out = String(e.stdout || '') + String(e.stderr || '');
		console.error(out.split('\n').slice(0, 14).map(l => '    ' + l).join('\n'));
		return false;
	}
}

// ------------------------------------------------------------------ драйвер
async function main() {
	const TF = await import('../../threeForge.js');
	const THREE = await import('three');

	// 0. Sanity: чистый physical-шейдер three с тенями (без патчей движка)
	for (const [type, def] of Object.entries(SHADOWMAP_TYPE_DEFINES)) {
		const glsl = assembleFragment(rawLibFragment('physical'),
			{ numSunLights: 1, numSunLightShadows: 1, numDirLights: 1, numDirLightShadows: 1,
				numSpotLights: 1, numSpotLights1Shadows: 0, numSpotLightShadows: 1, numSpotLightMaps: 0,
				numSpotLightShadowsWithMaps: 0, numPointLights: 1, numPointLightShadows: 1,
				numHemiLights: 0, numRectAreaLights: 0 },
			['USE_SHADOWMAP', def]);
		validateFragment('sanity-three-' + type, glsl);
	}

	// 1. Текущий патч движка (installSunShadowPatch) — базовая линия
	const combos = [];
	const tiers = TF.getShadowQuality !== undefined
		? [{ taps: 4, soft: false }, { taps: 12, soft: false }, { taps: 16, soft: true }, { taps: 24, soft: true }]
		: [{ taps: 12, soft: false }];
	for (const type of ['pcf', 'vsm', 'basic']) {
		for (const tier of tiers) {
			combos.push({ tier, type, sun: 1, dir: 1, spot: 0, point: 0, fadeAll: true });
		}
		combos.push({ tier: { taps: 12, soft: false }, type, sun: 0, dir: 1, spot: 1, point: 1, fadeAll: true });
	}
	combos.push({ tier: { taps: 12, soft: false }, type: 'pcf', sun: 0, dir: 1, spot: 0, point: 1, fadeAll: false });
	combos.push({ tier: { taps: 32, soft: true }, type: 'pcf', sun: 2, dir: 1, spot: 1, point: 1, fadeAll: true });
	combos.push({ tier: { taps: 8, soft: true }, type: 'pcf', sun: 1, dir: 0, spot: 0, point: 0, fadeAll: true });

	for (const c of combos) {
		if (TF.setShadowQuality !== undefined) TF.setShadowQuality({
			taps: c.tier.taps, soft: c.tier.soft, fadeAllLights: c.fadeAll
		});
		const material = new THREE.MeshStandardMaterial();
		TF.installSunShadowPatch(material);
		const shader = { uniforms: {}, fragmentShader: rawLibFragment('physical'), vertexShader: '' };
		material.onBeforeCompile(shader, null);

		const nums = {
			numSunLights: c.sun, numSunLightShadows: c.sun,
			numDirLights: c.dir, numDirLightShadows: c.dir,
			numSpotLights: c.spot, numSpotLightShadows: c.spot, numSpotLightMaps: 0,
			numSpotLightShadowsWithMaps: 0,
			numPointLights: c.point, numPointLightShadows: c.point,
			numHemiLights: 0, numRectAreaLights: 0
		};
		const glsl = assembleFragment(shader.fragmentShader, nums,
			['USE_SHADOWMAP', SHADOWMAP_TYPE_DEFINES[c.type]]);
		const label = `tf-t${c.tier.taps}${c.tier.soft ? '-soft' : ''}-${c.type}-s${c.sun}d${c.dir}p${c.spot}q${c.point}${c.fadeAll ? '' : '-nofade'}`;
		validateFragment(label, glsl);
	}

	// 2. Совместимость с туманом + дизером + terrain detail (цепочка патчей)
	{
		const material = new THREE.MeshStandardMaterial({ fog: true });
		const fog = new TF.FogManager({});
		TF.installSunShadowPatch(material);
		TF.installFogPatch(material, fog);
		TF.installDitherLODPatch(material);
		const shader = { uniforms: {}, fragmentShader: rawLibFragment('physical'),
			vertexShader: THREE.ShaderLib.physical.vertexShader };
		material.onBeforeCompile(shader, null);
		const glsl = assembleFragment(shader.fragmentShader,
			{ numSunLights: 1, numSunLightShadows: 1, numDirLights: 0, numDirLightShadows: 0,
				numSpotLights: 0, numSpotLightShadows: 0, numSpotLightMaps: 0, numSpotLightShadowsWithMaps: 0,
				numPointLights: 0, numPointLightShadows: 0, numHemiLights: 0, numRectAreaLights: 0 },
			['USE_SHADOWMAP', SHADOWMAP_TYPE_DEFINES.pcf, 'USE_FOG', 'FOG_LINEAR']);
		validateFragment('tf-chain-fog-dither', glsl);
	}

	// 3. v2.8 Gameplay Kit: stylized-материалы (rim) и final-пасс с grade
	{
		// toon + rim + туман + CSM-тени солнца (цепочка патчей v2.7+v2.8)
		const toon = TF.createStylizedMaterial({ color: 0x8899bb, steps: 3, rim: 0.4 });
		TF.installSunShadowPatch(toon);
		TF.installFogPatch(toon, new TF.FogManager({}));
		const shT = { uniforms: {}, fragmentShader: THREE.ShaderLib.toon.fragmentShader, vertexShader: THREE.ShaderLib.toon.vertexShader };
		toon.onBeforeCompile(shT, null);
		validateFragment('tf-stylized-toon-rim-fog-csm', assembleFragment(shT.fragmentShader,
			{ numSunLights: 1, numSunLightShadows: 1, numDirLights: 1, numDirLightShadows: 0,
				numSpotLights: 0, numSpotLightShadows: 0, numSpotLightMaps: 0,
				numSpotLightShadowsWithMaps: 0,
				numPointLights: 0, numPointLightShadows: 0, numHemiLights: 1, numRectAreaLights: 0 },
			['USE_SHADOWMAP', SHADOWMAP_TYPE_DEFINES.pcf, 'USE_FOG', 'FOG_LINEAR']));

		// rim-патч на standard-материале (PBR-путь)
		const std = new THREE.MeshStandardMaterial();
		TF.installStylizedPatch(std, { rim: 0.3, rimPower: 3.2 });
		const shS = { uniforms: {}, fragmentShader: THREE.ShaderLib.physical.fragmentShader, vertexShader: '' };
		std.onBeforeCompile(shS, null);
		validateFragment('tf-stylized-standard-rim', assembleFragment(shS.fragmentShader,
			{ numSunLights: 0, numSunLightShadows: 0, numDirLights: 1, numDirLightShadows: 0,
				numSpotLights: 0, numSpotLightShadows: 0, numSpotLightMaps: 0,
				numSpotLightShadowsWithMaps: 0,
				numPointLights: 0, numPointLightShadows: 0, numHemiLights: 0, numRectAreaLights: 0 },
			[]));

		// final-пасс с grade-униформами (виньетка/насыщенность/тон)
		validateFragment('tf-final-grade', assembleFragment(TF.TF_FINAL_FRAG,
			{ numSunLights: 0, numSunLightShadows: 0, numDirLights: 0, numDirLightShadows: 0,
				numSpotLights: 0, numSpotLightShadows: 0, numSpotLightMaps: 0,
				numSpotLightShadowsWithMaps: 0,
				numPointLights: 0, numPointLightShadows: 0, numHemiLights: 0, numRectAreaLights: 0 },
			[]));
	}

	// 4. Emissive: область объявления GLSL и локальная normal во всех lit-материалах.
	const emissiveVariants = {
		plain: {},
		map: { map: new THREE.Texture(), mask: 'alpha' },
		fresnel: { fresnel: { amount: 0.5 } },
		all: { map: new THREE.Texture(), fresnel: { amount: 0.5 }, instancePhase: true }
	};
	for (const [name, Constructor, lib] of [
		['standard', THREE.MeshStandardMaterial, 'physical'],
		['physical', THREE.MeshPhysicalMaterial, 'physical'],
		['lambert', THREE.MeshLambertMaterial, 'lambert'],
		['phong', THREE.MeshPhongMaterial, 'phong'],
		['toon', THREE.MeshToonMaterial, 'toon']
	]) {
		for (const [variant, options] of Object.entries(emissiveVariants)) {
			const material = new Constructor();
			TF.installEmissivePatch(material, options);
			const shader = { uniforms: {}, fragmentShader: rawLibFragment(lib),
				vertexShader: THREE.ShaderLib[lib].vertexShader };
			material.onBeforeCompile(shader, null);
			const defines = Object.entries(material.defines).map(([key, value]) => `${key} ${value}`);
			validateFragment(`tf-emissive-${name}-${variant}`,
				assembleFragment(shader.fragmentShader, { numDirLights: 1 }, defines));
			material.dispose();
		}
	}
	{
		const material = TF.createEmissiveMaterial({ fresnel: { amount: 0.4 }, instancePhase: true });
		TF.installSunShadowPatch(material);
		TF.installFogPatch(material, new TF.FogManager({}));
		TF.installDitherLODPatch(material);
		const shader = { uniforms: {}, fragmentShader: rawLibFragment(),
			vertexShader: THREE.ShaderLib.physical.vertexShader };
		material.onBeforeCompile(shader, null);
		validateFragment('tf-emissive-chain-fog-dither-csm', assembleFragment(shader.fragmentShader,
			{ numSunLights: 1, numSunLightShadows: 1 },
			[...Object.keys(material.defines), 'USE_SHADOWMAP', SHADOWMAP_TYPE_DEFINES.pcf, 'USE_FOG', 'FOG_LINEAR']));
		material.dispose();
	}
	for (const options of Object.values(emissiveVariants)) options.map?.dispose();

	// Закат × атмосфера × фазы луны; облака × streaks × shadow uniforms.
	for (const sunset of [false, true]) for (const atmosphere of [false, true]) for (const moonPhase of [false, true]) {
		const sky = new TF.SkyDome({ sunset: { enabled: sunset }, atmosphere: { enabled: atmosphere }, moonPhase: { enabled: moonPhase } });
		validateFragment(`sky-s${sunset}-a${atmosphere}-m${moonPhase}`, assembleFragment(sky.material.fragmentShader, {},
			Object.entries(sky.material.defines).map(([key, value]) => `${key} ${value}`)));
		sky.dispose();
	}
	for (const sunset of [false, true]) for (const streaks of [false, true]) for (const shadows of [false, true]) {
		const cloud = new TF.CloudLayer({ sunset: { enabled: sunset }, streaks: { enabled: streaks }, castShadows: shadows });
		validateFragment(`cloud-s${sunset}-st${streaks}-sh${shadows}`, assembleFragment(cloud.material.fragmentShader, {},
			Object.entries(cloud.material.defines).map(([key, value]) => `${key} ${value}`)));
		const mat = TF.createTerrainMaterial({ textures: false, fog: new TF.FogManager(),
			cloudShadows: { enabled: true, cloudLayer: cloud } });
		const shader = { uniforms: {}, fragmentShader: rawLibFragment(), vertexShader: THREE.ShaderLib.physical.vertexShader };
		TF.installDitherLODPatch(mat);
		mat.onBeforeCompile(shader, null);
		validateFragment(`terrain-cloud-s${sunset}-st${streaks}-sh${shadows}`, assembleFragment(shader.fragmentShader,
			{ numSunLights: 1, numSunLightShadows: 1 },
			[...Object.entries(mat.defines).map(([key, value]) => `${key} ${value}`), 'USE_FOG', 'USE_SHADOWMAP', SHADOWMAP_TYPE_DEFINES.pcf]));
		mat.dispose();
		cloud.dispose();
	}

	for (const sunset of [false, true]) {
		const cloud = new TF.CloudLayer({ style: 'lowpoly', sunset: { enabled: sunset } });
		validateFragment(`cloud-lowpoly-s${sunset}`, assembleFragment(cloud.material.fragmentShader, {},
			Object.entries(cloud.material.defines).map(([key, value]) => `${key} ${value}`)));
		cloud.dispose();
	}

	for (const sunset of [false, true]) {
		const cloud = new TF.CloudLayer({ style: 'lowpoly', sunset: { enabled: sunset } });
		cloud.bindWeather({ mode: 'storm', rain: 1, snow: 0 });
		cloud.update(0.25);
		const canopy = cloud._weatherCanopy.material;
		validateFragment(`cloud-lowpoly-weather-s${sunset}`, assembleFragment(canopy.fragmentShader, {},
			Object.entries(canopy.defines).map(([key, value]) => `${key} ${value}`)));
		cloud.dispose();
	}

	// L1: композит использует tone mapping вручную, вне автоматического TONE_MAPPING.
	for (const mode of [0, 1, 2, 3, 4, 6, 7]) for (const ao of [false, true]) {
		validateFragment(`post-composite-tone-${mode}-ao-${ao}`,
			assembleFragment(TF.TF_COMPOSITE_FRAG, {},
				[`TF_TONE_MODE ${mode}`, ...(ao ? ['TF_COMP_AO'] : [])]));
	}
	{
		const sky = TF.createStarfield({count: 32, nebula: 0});
		const effects = new TF.EffectBatch({capacity: 16});
		const atmosphere = TF.createAtmosphereMaterial();
		const shaders = [atmosphere, ...[...sky.children, ...effects.root.children].map(mesh => mesh.material)];
		for (const [i, material] of shaders.entries()) {
			validateFragment('space-effect-' + i, assembleFragment(material.fragmentShader, {},
				Object.entries(material.defines).map(([key, value]) => `${key} ${value}`)));
		}
		sky.dispose();
		effects.dispose();
		atmosphere.dispose();
	}
	validateFragment('post-final-grade', assembleFragment(TF.TF_FINAL_FRAG));
	validateFragment('post-fxaa', assembleFragment(TF.TF_FXAA_FRAG));
	for (const mode of ['gpu-sprite', 'gpu-streak', 'gpu-points', 'cpu']) for (const additive of [false, true]) for (const ground of [false, true]) {
		const material = TF.createParticleMaterial({ mode, additive, ground });
		validateFragment(`particles-${mode}-add${additive}-ground${ground}`, assembleFragment(material.fragmentShader, {},
			Object.entries(material.defines).map(([key, value]) => `${key} ${value}`)));
		material.dispose();
	}

	console.log(`\nGLSL validation: ${passed} passed, ${failures} failed`);
	if (failures > 0) process.exit(1);
	console.log('✓ все шейдеры компилируются');
}

main().catch((e) => { console.error(e); process.exit(1); });
