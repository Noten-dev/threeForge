/**
 * Smoke-тесты Gameplay Kit v2.8 (логика, без WebGL).
 * Запуск: npm run game   (или npm run smoke — цепочкой)
 */
import * as THREE from 'three';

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
function near(a, b, eps = 1e-6) { return Math.abs(a - b) <= eps; }
function section(name) { console.log('— ' + name); }
function finiteGeo(geo) {
	const p = geo.attributes.position.array;
	for (let i = 0; i < p.length; i++) if (!Number.isFinite(p[i])) return false;
	return true;
}

class FakeInput {
	constructor() {
		this.keys = new Set();
		this.enabled = true;
		this.pointerLocked = false;
		this._delta = new THREE.Vector2();
	}
	isKeyDown(c) { return this.keys.has(c); }
	consumeMouseDelta(out) { out.copy(this._delta); this._delta.set(0, 0); return out; }
	pushMouse(dx, dy) { this._delta.set(dx, dy); }
	lockPointer() { this.pointerLocked = true; }
	unlockPointer() { this.pointerLocked = false; }
}

// ------------------------------------------------------------- 1. геометрии
section('GK1/GK2/GK3: процедурные геометрии');
{
	const sword = TF.createSwordGeometry({ bladeLength: 1.05, gripLength: 0.24 });
	ok(finiteGeo(sword), 'меч: позиции конечны');
	ok(sword.attributes.color !== undefined, 'меч: вершинные цвета есть');
	sword.computeBoundingBox();
	const bb = sword.boundingBox;
	ok(bb.max.y > 1.0 && bb.max.y < 1.2, 'меч: верх ≈ клинок', bb.max.y);
	ok(bb.min.y < -0.25 && bb.min.y > -0.45, 'меч: низ ≈ рукоять+навершие', bb.min.y);
	ok(bb.max.x > 0.15 && bb.max.x < 0.2, 'меч: перекрестье по X', bb.max.x);

	const giant = TF.createSwordGeometry({ bladeLength: 6 });
	giant.computeBoundingBox();
	ok(giant.boundingBox.max.y > 5.9, 'меч: масштабируемый клинок', giant.boundingBox.max.y);

	const fist = TF.createFistGeometry();
	ok(finiteGeo(fist), 'кулак: позиции конечны');
	ok(fist.boundingSphere.radius < 0.25, 'кулак: радиус < 0.25', fist.boundingSphere.radius);

	const flower = TF.createFlowerGeometry({ stemHeight: 0.22, petals: 5 });
	ok(finiteGeo(flower), 'цветок: позиции конечны');
	flower.computeBoundingBox();
	ok(flower.boundingBox.max.y > 0.2 && flower.boundingBox.max.y < 0.4, 'цветок: высота головки', flower.boundingBox.max.y);
	ok(flower.attributes.color !== undefined, 'цветок: вершинные цвета есть');
	ok(TF.TF_DETAIL_TYPES !== undefined && TF.TF_DETAIL_TYPES.indexOf('flower') !== -1, 'детали: тип flower зарегистрирован');
}

// ------------------------------------------------------------- 2. stylized
section('GK8: stylized-материалы и gradientMap');
{
	const gm = TF.createGradientMap(4);
	ok(gm.image.width === 4 && gm.image.height === 1, 'gradientMap: размер 4x1');
	ok(gm.magFilter === THREE.NearestFilter, 'gradientMap: NearestFilter');
	const d = gm.image.data;
	ok(d[0] < d[4] && d[4] < d[8] && d[8] < d[12], 'gradientMap: ступени монотонны');

	const mat = TF.createStylizedMaterial({ color: 0x8899bb, steps: 3, rim: 0.4 });
	ok(mat.isMeshToonMaterial === true, 'stylized: это MeshToonMaterial');
	ok(mat.gradientMap !== null && mat.gradientMap.image.width === 3, 'stylized: gradientMap 3 ступени');
	ok(mat.__tfStylizedPatched === true, 'stylized: rim-патч установлен');
	ok(mat.__tfStylizedUniforms.tfStylRimStrength.value === 0.4, 'stylized: сила rim из options');

	const copy = TF.cloneMaterialPatched(mat);
	ok(copy.__tfStylizedPatched === true, 'stylized: cloneMaterialPatched воспроизводит патч');
	ok(copy.__tfStylizedUniforms === mat.__tfStylizedUniforms, 'stylized: клон делит uniforms');

	const noRim = TF.createStylizedMaterial({ rim: false });
	ok(noRim.__tfStylizedPatched !== true, 'stylized: rim:false без патча');

	const std = new THREE.MeshStandardMaterial();
	TF.installStylizedPatch(std, { rim: 0.3 });
	const sh = { uniforms: {}, fragmentShader: THREE.ShaderLib.physical.fragmentShader, vertexShader: '' };
	std.onBeforeCompile(sh, null);
	ok(sh.uniforms.tfStylRimColor !== undefined && sh.uniforms.tfStylRimPower !== undefined, 'stylized: uniforms в шейдере');
	ok(sh.fragmentShader.indexOf('tfStylRim') !== -1, 'stylized: GLSL вставлен');
	ok(sh.fragmentShader.indexOf('tfStylRimColor * tfStylRim') !== -1, 'stylized: добавка в gl_FragColor');
}

// ------------------------------------------------------------- 3. FP controller
section('GK6: FirstPersonController — кинематика');
{
	const cam = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 500);
	const ctl = new TF.FirstPersonController({ camera: cam, groundFn: () => 0 });
	ctl.teleport(0, 5, 0);
	ok(near(ctl.feet.y, 5), 'FP: teleport');
	for (let i = 0; i < 240; i++) ctl.update(1 / 60);
	ok(ctl.onGround === true && near(ctl.feet.y, 0, 1e-6), 'FP: падение и опора', ctl.feet.y);
	ok(near(ctl.velocity.y, 0), 'FP: vy обнулён на опоре');
	ok(near(cam.position.y, ctl.eyeHeight + ctl.bobOffset, 1e-9), 'FP: камера = ноги + глаз');

	// прыжок
	const ctl2 = new TF.FirstPersonController({ camera: new THREE.PerspectiveCamera(), groundFn: () => 0 });
	ctl2.teleport(0, 0, 0);
	const inp = new FakeInput();
	ctl2.input = inp;
	inp.keys.add('Space');
	ctl2.update(1 / 60);
	ok(ctl2.velocity.y > 4 && ctl2.onGround === false, 'FP: прыжок дал vy', ctl2.velocity.y);
	const apex = (ctl2.jumpSpeed * ctl2.jumpSpeed) / (2 * ctl2.gravity);
	let maxY = 0;
	for (let i = 0; i < 200; i++) { ctl2.update(1 / 60); maxY = Math.max(maxY, ctl2.feet.y); }
	ok(Math.abs(maxY - apex) < 0.15, 'FP: апекс ≈ v²/2g', maxY + ' vs ' + apex);
	ok(ctl2.onGround === true, 'FP: приземление');

	// ходьба вперёд (-Z при yaw=0) и спринт
	const ctl3 = new TF.FirstPersonController({ camera: new THREE.PerspectiveCamera(), groundFn: () => 0 });
	ctl3.teleport(0, 0, 0);
	const inp3 = new FakeInput();
	ctl3.input = inp3;
	inp3.keys.add('KeyW');
	for (let i = 0; i < 120; i++) ctl3.update(1 / 60);
	ok(ctl3.feet.z < -3, 'FP: W идёт в -Z', ctl3.feet.z);
	ok(ctl3.speedRatio > 0.95, 'FP: speedRatio ≈ 1', ctl3.speedRatio);
	ok(near(Math.hypot(ctl3.velocity.x, ctl3.velocity.z), ctl3.speed, 0.05), 'FP: скорость = speed');
	inp3.keys.add('ShiftLeft');
	for (let i = 0; i < 120; i++) ctl3.update(1 / 60);
	ok(near(Math.hypot(ctl3.velocity.x, ctl3.velocity.z), ctl3.sprintSpeed, 0.05), 'FP: спринт = sprintSpeed');
	ok(Math.abs(ctl3.bobOffset) <= ctl3.headBobAmp + 1e-6, 'FP: bob в пределах amp', ctl3.bobOffset);

	// мышь: yaw/pitch clamp
	const ctl4 = new TF.FirstPersonController({ camera: new THREE.PerspectiveCamera(), groundFn: () => 0 });
	const inp4 = new FakeInput();
	ctl4.input = inp4;
	inp4.pointerLocked = true;
	inp4.pushMouse(300, 0);
	ctl4.update(1 / 60);
	ok(ctl4.yaw < 0, 'FP: dx>0 поворачивает yaw влево', ctl4.yaw);
	inp4.pushMouse(0, 100000);
	ctl4.update(1 / 60);
	ok(near(ctl4.pitch, -ctl4.maxPitch, 1e-9), 'FP: pitch_CLAMP вниз', ctl4.pitch);
	inp4.pushMouse(0, -1000000);
	ctl4.update(1 / 60);
	ok(near(ctl4.pitch, ctl4.maxPitch, 1e-9), 'FP: pitch clamp вверх', ctl4.pitch);

	// наклонная опора
	const ctl5 = new TF.FirstPersonController({ camera: new THREE.PerspectiveCamera(), groundFn: (x, z) => z * 0.1 });
	ctl5.teleport(0, 0, 10);
	for (let i = 0; i < 60; i++) ctl5.update(1 / 60);
	ok(near(ctl5.feet.y, 1.0, 1e-6), 'FP: groundFn наклонной поверхности', ctl5.feet.y);
}

// ------------------------------------------------------------- 4. scatter
section('GK4: scatterProps');
{
	const geo = TF.createSwordGeometry();
	const mat = new THREE.MeshStandardMaterial();
	const a = TF.scatterProps({ geometry: geo, material: mat, count: 40, seed: 7, radius: 50, chunkSize: 32, scale: [4, 7], tiltMax: 0.3 });
	const b = TF.scatterProps({ geometry: geo, material: mat, count: 40, seed: 7, radius: 50, chunkSize: 32, scale: [4, 7], tiltMax: 0.3 });
	const c = TF.scatterProps({ geometry: geo, material: mat, count: 40, seed: 8, radius: 50, chunkSize: 32, scale: [4, 7], tiltMax: 0.3 });
	ok(a.count === 40, 'scatter: count соблюдён', a.count);
	ok(a.meshes.length > 1, 'scatter: чанки > 1', a.meshes.length);
	const sameAB = a.meshes.length === b.meshes.length && a.meshes.every((m, i) => {
		const x = m.instanceMatrix.array, y = b.meshes[i].instanceMatrix.array;
		for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return false;
		return true;
	});
	ok(sameAB, 'scatter: детерминизм seed');
	let diff = false;
	{
		const x = a.meshes[0].instanceMatrix.array, y = c.meshes[0].instanceMatrix.array;
		for (let k = 0; k < x.length && !diff; k++) if (x[k] !== y[k]) diff = true;
	}
	ok(diff, 'scatter: другой seed → другая раскладка');
	let inRadius = true;
	for (const m of a.meshes) {
		const arr = m.instanceMatrix.array;
		for (let i = 0; i < m.count; i++) {
			const x = arr[i * 16 + 12], z = arr[i * 16 + 14];
			if (Math.hypot(x, z) > 50.001) inRadius = false;
		}
		ok(m.boundingSphere.radius > 0 && Number.isFinite(m.boundingSphere.radius), 'scatter: boundingSphere чанка');
	}
	ok(inRadius, 'scatter: все внутри radius');
	const zero = TF.scatterProps({ geometry: geo, material: mat, count: 20, seed: 3, radius: 10, densityFn: () => 0 });
	ok(zero.count === 0, 'scatter: densityFn=0 → пусто', zero.count);
	const sunk = TF.scatterProps({ geometry: geo, material: mat, count: 5, seed: 3, radius: 10, sink: 0.5, heightFn: () => 2 });
	{
		const y = sunk.meshes[0].instanceMatrix.array[13];
		ok(near(y, 1.5, 1e-9), 'scatter: sink учитывается', y);
	}
	a.dispose();
	ok(a.meshes.length === 0 && a.group.children.length === 0, 'scatter: dispose чистит');
	let threw = false;
	try { TF.scatterProps({ geometry: geo }); } catch { threw = true; }
	ok(threw, 'scatter: без material — ошибка');
}

// ------------------------------------------------------------- 5. ViewModel
section('GK7: ViewModel');
{
	const renderer = {
		autoClear: true,
		info: { autoReset: true, reset() {} },
		target: null,
		calls: [],
		getDrawingBufferSize(out) { return out.set(32, 32); },
		getRenderTarget() { return this.target; },
		getActiveCubeFace() { return 0; },
		getActiveMipmapLevel() { return 0; },
		setRenderTarget(target) { this.target = target; },
		render(scene) { this.calls.push({ scene, target: this.target, autoClear: this.autoClear }); }
	};
	const camera = new THREE.PerspectiveCamera();
	const scene = new THREE.Scene();
	const fog = new TF.FogManager({ scene, camera });
	const engine = new TF.Engine({ renderer, scene, camera });
	const sword = new THREE.Mesh(TF.createSwordGeometry(), new THREE.MeshStandardMaterial());
	const vm = new TF.ViewModel({ camera });
	const vm2 = new TF.ViewModel({ camera });
	vm.add(sword, { offset: { x: 0.3, y: -0.3, z: -0.7 } });
	vm2.add(new THREE.Mesh(sword.geometry, sword.material));
	const hookScene = new THREE.Scene();
	const hook = r => r.render(hookScene, camera);
	const options = { renderer, scene, camera, fog, ao: { enabled: false },
		fxaa: false, taa: { velocityPass: false }, scenePassHook: hook };
	const post = new TF.PostPipeline(options);
	const replacement = new TF.PostPipeline(options);
	const frame = () => {
		renderer.calls.length = 0;
		engine.frame(1 / 60);
		return renderer.calls;
	};
	const draws = (calls, target, ...scenes) => calls.length === scenes.length &&
		scenes.every((item, i) => calls[i].scene === item && calls[i].target === target);

	vm.attach(engine);
	let calls = frame();
	ok(draws(calls, null, scene, vm.scene), 'VM: основной мир и вьюмодель без постобработки');
	ok(calls[1]?.autoClear === false && renderer.autoClear === true, 'VM: не очищает буфер и восстанавливает autoClear');
	post.attach(engine);
	calls = frame();
	ok(calls.length === 4 && draws(calls.slice(0, -1), post.sceneRT, scene, hookScene, vm.scene) &&
		calls.at(-1).target === null, 'VM → post: сцена, пользовательский хук и VM в sceneRT до композита');

	vm.detach();
	vm2.attach(engine).attach(engine);
	calls = frame();
	ok(draws(calls.slice(0, -1), post.sceneRT, scene, hookScene, vm2.scene), 'Post → VM: один проход после повторного attach');
	vm.attach(engine);
	vm2.detach();
	ok(draws(frame().slice(0, -1), post.sceneRT, scene, hookScene, vm.scene), 'VM: detach ранней регистрации не снимает позднюю');

	replacement.attach(engine);
	post.dispose();
	ok(draws(frame().slice(0, -1), replacement.sceneRT, scene, hookScene, vm.scene),
		'Post: dispose заменённого пайплайна не снимает новый или его хук');
	ok(fog.shaderColorSpace === 'linear' && renderer.info.autoReset === false, 'Post: замена сохраняет настройки активного пайплайна');
	replacement.enabled = false;
	ok(draws(frame(), null, scene, hookScene, vm.scene), 'Post: bypass вызывает хук и VM в буфере вывода');

	const manual = new THREE.Scene();
	engine.renderOverride = e => e.renderer.render(manual, e.camera);
	ok(draws(frame(), null, manual), 'Engine: renderOverride заменяет автоматическую композицию кадра');
	replacement.detach();
	ok(draws(frame(), null, manual), 'Post: detach не меняет пользовательский override');
	ok(fog.shaderColorSpace === 'srgb' && renderer.info.autoReset === true, 'Post: detach восстанавливает renderer и fog');
	replacement.attach(engine);
	ok(draws(frame(), null, manual), 'Post: attach не перезаписывает существующий override');
	replacement.detach();
	engine.renderOverride = null;
	ok(draws(frame(), null, scene, vm.scene), 'Post: detach оставляет VM в прямом рендере');
	replacement.attach(engine);
	engine.dispose();
	ok(fog.shaderColorSpace === 'srgb' && renderer.info.autoReset === true, 'Engine: dispose снимает активный пайплайн');
	replacement.dispose();
	sword.geometry.dispose();
	sword.material.dispose();

	// sway/bob ограничен
	const vm3 = new TF.ViewModel({ camera });
	const holder = vm3.add(new THREE.Mesh(geo0(), new THREE.MeshStandardMaterial()));
	const base = holder.position.clone();
	for (let i = 0; i < 300; i++) vm3.update(1 / 60, { speedRatio: 1, bobPhase: i * 0.1 });
	const d = holder.position.distanceTo(base);
	ok(d <= vm3.swayAmp + vm3.bobAmp + 1e-6, 'VM: sway/bob в пределах амплитуд', d);
	ok(vm3.remove(holder.children[0]) === true || vm3.remove(holder) === true, 'VM: remove работает');

	function geo0() { return new THREE.BoxGeometry(0.1, 0.1, 0.1); }
}

// ------------------------------------------------------------- 6. FloatingProps
section('GK5: FloatingProps');
{
	const fp = new TF.FloatingProps();
	const obj = new THREE.Object3D();
	obj.position.set(3, 10, -4);
	fp.add(obj, { amp: 0.5, freq: 0.06, rotSpeed: 0.1, tilt: 0.05 });
	let minY = Infinity, maxY = -Infinity;
	for (let i = 0; i < 600; i++) {
		fp.update(1 / 60);
		minY = Math.min(minY, obj.position.y);
		maxY = Math.max(maxY, obj.position.y);
	}
	ok(minY > 9.49 && maxY < 10.51, 'float: bob в пределах amp', minY + '..' + maxY);
	ok(obj.position.x === 3 && obj.position.z === -4, 'float: X/Z не тронуты');
	ok(Math.abs(obj.rotation.y) > 0.5, 'float: rotSpeed крутит', obj.rotation.y);
	ok(Math.abs(obj.rotation.z) <= 0.051, 'float: tilt в пределах', obj.rotation.z);
	ok(fp.remove(obj) === true && fp.items.length === 0, 'float: remove');
}

// ------------------------------------------------------------- 7. Hud headless
section('GK10: Hud без DOM');
{
	const hud = new TF.Hud({ hints: ['Tab — конструктор'] });
	ok(hud.available === false, 'Hud: headless флаг');
	let threw = false;
	try { hud.setHints(['a'], 'ИГРА'); hud.setPrompt('x'); hud.setCrosshair(true); hud.dispose(); } catch { threw = true; }
	ok(threw === false, 'Hud: headless-методы безопасны');
}

// ------------------------------------------------------------- 7.5 Terrain.scatterWeights (F4)
{
	const t1 = new TF.Terrain({ seed: 3 });
	const c1 = {};
	for (const it of t1.scatter(0, 0, 64, 400)) c1[it.type] = (c1[it.type] || 0) + 1;
	ok(c1.flower === undefined && c1.grass > 0 && c1.tree > 0, 'scatter: дефолт = палитра v2.7 (без flower)');
	const t2 = new TF.Terrain({ seed: 3, scatterWeights: { grass: 1, flower: 1 } });
	const c2 = {};
	for (const it of t2.scatter(0, 0, 64, 400)) c2[it.type] = (c2[it.type] || 0) + 1;
	ok(c2.flower > 15 && c2.grass > 15 && c2.tree === undefined, 'scatter: кастомные веса дают flower', JSON.stringify(c2));
	const a = t2.scatter(1, 2, 64, 200), b = t2.scatter(1, 2, 64, 200);
	ok(a.length === b.length && a.every((it, i) => it.type === b[i].type), 'scatter: детерминизм по чанку');
}

// ------------------------------------------------------------- 8. PostPipeline grade
section('Terrain: прямое подключение к контроллеру и scatterProps');
{
	const terrain = new TF.Terrain({ seed: 42 });
	const controller = new TF.FirstPersonController({ camera: new THREE.PerspectiveCamera(), terrain });
	controller.teleport(3, undefined, 4);
	ok(near(controller.feet.y, terrain.height(3, 4)), 'FP: terrain задаёт высоту teleport');
	controller.update(1 / 60);
	ok(Number.isFinite(controller.feet.y), 'FP: update с реальным Terrain');
	const override = new TF.FirstPersonController({ terrain, groundFn: () => 42 });
	ok(override.groundHeightAt(3, 4) === 42, 'FP: groundFn приоритетнее terrain');
	const geometry = new THREE.BoxGeometry();
	const material = new THREE.MeshStandardMaterial();
	const props = TF.scatterProps({ geometry, material, terrain, count: 8, radius: 10, seed: 7 });
	ok(props.count === 8, 'scatter: прямой Terrain создаёт все экземпляры');
	const matrix = new THREE.Matrix4();
	let followsTerrain = true;
	for (const mesh of props.meshes) {
		for (let i = 0; i < mesh.count; i++) {
			mesh.getMatrixAt(i, matrix);
			const [x, y, z] = [matrix.elements[12], matrix.elements[13], matrix.elements[14]];
			if (!near(y, terrain.height(x, z), 1e-4)) followsTerrain = false;
		}
	}
	ok(followsTerrain, 'scatter: экземпляры лежат на Terrain.height');
	const custom = TF.scatterProps({ geometry, material, terrain, heightFn: () => 42, count: 1 });
	ok(custom.meshes[0].instanceMatrix.array[13] === 42, 'scatter: heightFn приоритетнее terrain');
	props.dispose(); custom.dispose(); geometry.dispose(); material.dispose();
}

// ------------------------------------------------------------- 8. PostPipeline grade
section('GK9: grade финального пасса');
{
	const fakeRenderer = {
		extensions: { get: () => null },
		info: { autoReset: true },
		capabilities: { isWebGL2: true }
	};
	const pipe = new TF.PostPipeline({ renderer: fakeRenderer });
	ok(pipe.gradeOptions.vignette === 0 && pipe.gradeOptions.saturation === 1, 'grade: дефолт нейтрален');
	ok(pipe.scenePassHook === null, 'grade: scenePassHook дефолт null');
	ok(pipe.finalMat.uniforms.uVignette !== undefined && pipe.finalMat.uniforms.uTint !== undefined, 'grade: униформы в finalMat');
	pipe.setGrade({ vignette: 0.35, saturation: 1.12, tint: 0xb8c4ff });
	ok(pipe.finalMat.uniforms.uVignette.value === 0.35, 'grade: setGrade vignette');
	ok(near(pipe.finalMat.uniforms.uSaturation.value, 1.12), 'grade: setGrade saturation');
	ok(pipe.finalMat.uniforms.uTint.value.b > 0.9, 'grade: setGrade tint');
	ok(TF.TF_FINAL_FRAG.indexOf('uVignette') !== -1, 'grade: GLSL виньетки в TF_FINAL_FRAG');
	// F1: tint числом/строкой в конструкторе не должен ронять пайплайн
	const pipe2 = new TF.PostPipeline({ renderer: fakeRenderer, grade: { vignette: 0.3, tint: 0xc9d2ff } });
	ok(pipe2.gradeOptions.tint.isColor === true, 'grade: tint числом нормализован в Color');
	ok(pipe2.finalMat.uniforms.uTint !== undefined || pipe2.finalMat.uniforms.uTint.value.isColor === true, 'grade: uTint — Color');
	const pipe3 = new TF.PostPipeline({ renderer: fakeRenderer, grade: { tint: '#aabbee' } });
	ok(pipe3.gradeOptions.tint.isColor === true, 'grade: tint строкой нормализован в Color');
}

// ------------------------------------------------------------- 9. экспорт
section('InputManager: кнопки геймпада и выбор контроллера');
{
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
	let polls = 0;
	const first = { connected: true, axes: [0.75], buttons: [{ pressed: false }, { pressed: false }] };
	const second = { connected: true, axes: [-0.5], buttons: [{ pressed: false }] };
	const pads = [null, first, second];
	Object.defineProperty(globalThis, 'navigator', {
		configurable: true, value: { getGamepads: () => { polls++; return pads; } }
	});
	const input = new TF.InputManager();
	try {
		input.bind('jump', 'Space', 'Gamepad0').bind('fire', 'Mouse0', 'Gamepad1');
		input.bindAxis('move', 'KeyA', 'KeyD', 0);
		ok(input.gamepad() === first && near(input.axis('move'), (0.75 - input.gamepadDeadzone) / (1 - input.gamepadDeadzone)), 'input: первый подключённый и его оси');
		ok(!input.isDown('jump') && !input.isPressed('jump'), 'input: кнопка изначально отпущена');
		input.endFrame();
		first.buttons[0].pressed = true;
		const before = polls;
		ok(input.isPressed('jump') && input.isDown('jump') && input.isPressed('jump'), 'input: нажатие стабильно внутри кадра');
		ok(polls === before + 1, 'input: один опрос на кадр');
		first.buttons[1].pressed = true;
		ok(!input.isDown('fire'), 'input: кнопки сохраняют снимок кадра');
		input.endFrame();
		ok(input.isDown('jump') && !input.isPressed('jump'), 'input: удержание без повторного нажатия');
		ok(input.isPressed('fire'), 'input: вторая кнопка');
		input.endFrame();
		first.buttons[0].pressed = false;
		ok(input.isReleased('jump') && !input.isDown('jump') && !input.isPressed('jump'), 'input: отпускание');
		input.endFrame();
		ok(!input.isReleased('jump'), 'input: отпускание только на один кадр');
		input.endFrame();
		first.connected = false;
		input.gamepadIndex = 1;
		ok(input.gamepad() === null && input.isReleased('fire'), 'input: отключение выбранного контроллера отпускает кнопки');
		ok(input.axis('move') === 0, 'input: выбранный отключённый контроллер не заменяется другим');
		input.endFrame();
		input.gamepadIndex = 2;
		second.buttons[0].pressed = true;
		ok(input.isPressed('jump') && near(input.axis('move'), -(0.5 - input.gamepadDeadzone) / (1 - input.gamepadDeadzone)), 'input: выбор второго контроллера');
		input.setEnabled(false);
		ok(input.gamepad() === null && !input.isDown('jump') && !input.isPressed('jump') && input.axis('move') === 0,
			'input: выключение очищает кнопки и оси');
		input.setEnabled(true);
		ok(input.isPressed('jump'), 'input: включение заново опрашивает кнопки в том же кадре');
		input._onBlur();
		ok(input._gamepadButtons.size === 0 && !input._gamepadCached, 'input: blur очищает снимок геймпада');
		second.buttons[0].pressed = false;
		input._onKeyDown({ code: 'Space', repeat: false });
		input._onMouseDown({ button: 0 });
		ok(input.isDown('jump') && input.isPressed('jump') && input.isDown('fire') && input.isPressed('fire'),
			'input: клавиатура и мышь работают с общими привязками');
		input.endFrame();
		input._onKeyUp({ code: 'Space' });
		input._onMouseUp({ button: 0 });
		ok(input.isReleased('jump') && input.isReleased('fire'), 'input: отпускания клавиатуры и мыши сохранены');
		input.endFrame();
		second.buttons[0].pressed = true;
		input.endFrame();
		ok(input.isDown('jump') && !input.isPressed('jump'), 'input: пропуск чтения действий не задерживает нажатие');
		input.disconnect();
		ok(input._gamepadButtons.size === 0 && !input._gamepadCached, 'input: disconnect сбрасывает состояние без DOM');
		Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
		ok(input.gamepad() === null && !input.isDown('jump'), 'input: отсутствие Gamepad API безопасно');
	} finally {
		input.dispose();
		if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
		else delete globalThis.navigator;
	}
}

section('Экспорты v2.8');
{
	const need = ['FirstPersonController', 'ViewModel', 'FloatingProps', 'Hud', 'scatterProps',
		'createSwordGeometry', 'createFistGeometry', 'createFlowerGeometry', 'createModel',
		'createModelSchema', 'validateModelRecipe', 'getModelPresets', 'getModelPreset', 'TF_MODEL_PRESETS',
		'createGLTFCache',
		'installStylizedPatch', 'createStylizedMaterial', 'createGradientMap',
		'InteractionSystem', 'TriggerVolume', 'Inventory', 'ObjectiveManager',
		'ObjectPool', 'TweenManager', 'TF_EASING', 'CameraShake', 'WaypointPath', 'NpcController', 'AudioBus'];
	for (const n of need) ok(typeof TF[n] !== 'undefined', 'экспорт ' + n);
	ok(typeof TF.createGLTFCache().load === 'function', 'кэш glTF создаётся без DOM');
}

section('Примеры Gameplay Kit');
{
	const fs = await import('node:fs');
	const { parse } = await import('acorn');
	let parsed = true;
	try {
		parse(fs.readFileSync(new URL('../../../examples/gameplay-systems.js', import.meta.url), 'utf8'),
			{ ecmaVersion: 'latest', sourceType: 'module' });
	} catch (error) {
		parsed = false;
		console.error(error.message);
	}
	ok(parsed, 'examples/gameplay-systems.js — синтаксис модуля');
}

console.log(`\nGameplay Kit smoke: ${checks - failures}/${checks} проверок пройдено`);
if (failures > 0) { console.error('✗ smoke FAIL'); process.exit(1); }
console.log('✓ gameplay smoke OK');
