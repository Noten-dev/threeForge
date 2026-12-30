/**
 * ThreeForge Engine — единый ESM-модуль для three.js r186.
 * Версия: VERSION. История изменений: CHANGELOG.md.
 *
 * v2.7 (SH1..SH9): конфигурируемые каскады CSM 1–4 (setSunCascadeCount, splitLambda,
 * cascadeTiles), генерируемый PCF (setShadowQuality: тапы/soft/фейд всех источников),
 * плавные ночные тени и тени луны (SunCycle/createLightRig), бюджет обновлений
 * LightManager (shadowBudget/shadowRate), пресеты (applyShadowQuality), SunShadowHelper.
 * Дефолты = поведение v2.6. Имена прежних экспортов не менялись.
 *
 * v2.8 (GK1..GK10): Gameplay Kit — FirstPersonController, ViewModel,
 * scatterProps, FloatingProps, Hud, stylized-материалы
 * (createStylizedMaterial/installStylizedPatch/createGradientMap), процедурные
 * createSwordGeometry/createFistGeometry/createFlowerGeometry, тип детали 'flower',
 * grade финального пасса (vignette/saturation/tint). Дефолты нейтральны (186 экспортов).
 *
 * v2.9 (H1, S1–S3, D1–D3): H1 — горизонтальная вуаль неба (непрерывность тумана на
 * силуэте, SkyDome.bindFog, uHorizonVeil/uVeilHeight); S1–S3 — SSAO как контактная
 * подсветка стыков (квадратичный спад, плотные дефолты, ambient-only через
 * uAOAmbient/ao.lights/ambientShare); D1–D3 — dev-стенд (src/-раскладка), дневной
 * режим с CSM (moon.shadow.needsUpdate), build-standalone.
 *
 * Документация:
 *   API.md / API.json — справочник экспортов и примеры;
 *   QUICKSTART.md — подключение и рабочие примеры интеграции (8.5 — тени, 8.6 — Gameplay Kit);
 *   CHANGELOG.md — история исправлений (метки T/F/R/S/L/N/M/SH/GK).
 *
 * Все системы опциональны. Игровой цикл — Engine (fixed timestep); системы
 * подключаются через engine.addSystem({ fixedUpdate?(h), update?(dt, alpha) }, priority).
 * Крупные сборки «одним вызовом»: createTerrainSystem, createSkySystem, createLightRig.
 * Постобработка: PostPipeline.attach(engine) (регистрирует основной пайплайн).
 */
import * as THREE from 'three';

const {
	Vector2, Vector3, Color, Matrix4, Quaternion, Sphere, Box3, Ray,
	Timer,
	EventDispatcher, InstancedMesh, BufferGeometry, BufferAttribute,
	Vector4, Light, LightShadow, Object3D, OrthographicCamera, Frustum, Group,
	WebGPUCoordinateSystem,
	PerspectiveCamera, HemisphereLight, MeshStandardMaterial, RepeatWrapping,
	DirectionalLight: ThreeDirectionalLight, SpotLight: ThreeSpotLight,
	ShaderChunk,
	Mesh, ShaderMaterial, DataTexture, InstancedBufferAttribute,
	AdditiveBlending, NormalBlending, DoubleSide,
	LinearFilter, LinearMipmapLinearFilter, ClampToEdgeWrapping,
	RGBAFormat, UnsignedByteType, SRGBColorSpace
} = THREE;

const DYNAMIC_DRAW = THREE.DynamicDrawUsage;

const _tfNow = () => (typeof performance !== 'undefined' && performance.now !== undefined
	? performance.now() : Date.now());

/**
 * Скользящий профиль кадра. Интервал кадров, симуляция и подача команд CPU — мс.
 * Замер GPU опционален и асинхронен. Вызывающий владеет renderer и renderer.info.
 */
const FrameProfiler = class {
	constructor({ renderer = null, capacity = 240, gpu = true } = {}) {
		if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1e6) throw new RangeError('capacity');
		this.capacity = capacity;
		this._gl = gpu ? renderer?.getContext() : null;
		this._timer = this._gl?.getExtension('EXT_disjoint_timer_query_webgl2');
		this._pending = [];
		this._active = null;
		this.reset();
	}

	/** Начало блока команд. Неблокирующий пропуск, если драйвер отстаёт. */
	beginGPU() {
		if (!this._timer || this._active) return false;
		this.poll();
		if (this._pending.length >= 16) return false;
		const query = this._gl.createQuery();
		if (!query) return false;
		this._gl.beginQuery(this._timer.TIME_ELAPSED_EXT, query);
		this._active = query;
		return true;
	}

	/** Завершить замер из finally, даже если отрисовка не удалась. */
	endGPU() {
		if (!this._active) return;
		this._gl.endQuery(this._timer.TIME_ELAPSED_EXT);
		this._pending.push(this._active);
		this._active = null;
	}

	/** Собрать готовые результаты, не ожидая GPU. */
	poll() {
		const gl = this._gl;
		if (!this._timer || this._pending.length === 0) return 0;
		const invalid = gl.getParameter(this._timer.GPU_DISJOINT_EXT);
		if (invalid) this.disjoint++;
		while (this._pending.length) {
			const q = this._pending[0];
			if (!invalid && !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
			if (!invalid) {
				const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
				if (Number.isFinite(ms) && ms >= 0) this._gpu[this._gpuIndex++ % this.capacity] = ms;
			}
			gl.deleteQuery(this._pending.shift());
		}
		return this._pending.length;
	}

	/** Добавить один измеренный кадр. Пропущенные измерения остаются null. */
	record(frameMs, simulationMs = null, renderMs = null) {
		if (!Number.isFinite(frameMs) || frameMs <= 0) return;
		const i = this.frames++ % this.capacity;
		this._interval[i] = frameMs;
		this._simulation[i] = simulationMs;
		this._render[i] = renderMs;
	}

	/** Среднее и процентили по ближайшему рангу. Сортировка только по запросу. */
	snapshot() {
		const summary = buffer => {
			const a = buffer.filter(x => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
			if (!a.length) return null;
			const rank = p => a[Math.ceil(a.length * p) - 1];
			return { samples: a.length, mean: a.reduce((sum, x) => sum + x, 0) / a.length,
				p50: rank(.5), p95: rank(.95), p99: rank(.99), max: a[a.length - 1] };
		};
		const frameMs = summary(this._interval);
		return { frames: this.frames, fps: frameMs && 1000 / frameMs.mean, frameMs,
			simulationMs: summary(this._simulation), renderMs: summary(this._render), gpuMs: summary(this._gpu),
			gpuSupported: !!this._timer, pending: this._pending.length, disjoint: this.disjoint };
	}

	/** Начать независимую серию, удаляя в том числе запросы предыдущей. */
	reset() {
		this.endGPU();
		for (const query of this._pending) this._gl.deleteQuery(query);
		this._pending.length = 0;
		this._interval = [];
		this._render = [];
		this._simulation = [];
		this._gpu = [];
		this.frames = this._gpuIndex = this.disjoint = 0;
	}

	dispose() {
		this.reset();
		this._gl = this._timer = null;
	}
};

const Engine = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.renderer = options.renderer || null;
		this.scene = options.scene || null;
		this.camera = options.camera || null;
		this.fixedTimeStep = options.fixedTimeStep !== undefined ? options.fixedTimeStep : 1 / 60;
		this.maxSubSteps = options.maxSubSteps !== undefined ? options.maxSubSteps : 5;
		this.maxFrameDelta = options.maxFrameDelta !== undefined ? options.maxFrameDelta : 0.25;
		this.interpolation = options.interpolation !== undefined ? options.interpolation : true;
		this.timeScale = 1;
		this.running = false;
		this.paused = false;
		this.simTime = 0;
		this.elapsed = 0;
		this.frames = 0;
		this.systems = [];
		this.stats = { fps: 0, frameTime: 0, simSteps: 0, fpsAccum: 0, fpsFrames: 0, renderMs: 0 };
		this.renderOverride = options.renderOverride || null;
		this.postPipeline = null;
		this._viewModels = [];
		this.profile = options.profile === true;
		this._profile = new Map();
		this._timer = new Timer();
		if (typeof document !== 'undefined') this._timer.connect(document);
		this._accumulator = 0;
		this._rafId = 0;
		this._boundTick = this._tick.bind(this);
	}

	addSystem(system, priority = 0) {
		if (this.systems.some(entry => entry.system === system)) return this;
		const next = this.systems.slice();
		next.push({ system, priority });
		next.sort((a, b) => a.priority - b.priority);
		this.systems = next;
		return this;
	}

	removeSystem(system) {
		const i = this.systems.findIndex(entry => entry.system === system);
		if (i !== -1) { const next = this.systems.slice(); next.splice(i, 1); this.systems = next; }
		return this;
	}

	start() {
		if (this.running) return this;
		if (this.renderer === null && typeof requestAnimationFrame !== 'function') {
			console.warn('ThreeForge: Engine.start() — нет ни renderer, ни requestAnimationFrame; ' +
				'цикл не запущен. Дёргайте engine.frame(dt)/step() вручную (тесты, headless, воркер).');
			return this;
		}
		this.running = true;
		this._timer.update();
		if (this.renderer !== null) this.renderer.setAnimationLoop(this._boundTick);
		else this._rafId = requestAnimationFrame(this._boundTick);
		this.dispatchEvent({ type: 'start' });
		return this;
	}

	stop() {
		if (!this.running) return this;
		this.running = false;
		if (this.renderer !== null) this.renderer.setAnimationLoop(null);
		else cancelAnimationFrame(this._rafId);
		this.dispatchEvent({ type: 'stop' });
		return this;
	}

	pause() {
		this.paused = true;
		this.dispatchEvent({ type: 'pause' });
		return this;
	}

	resume() {
		this.paused = false;
		this._timer.update();
		this.dispatchEvent({ type: 'resume' });
		return this;
	}

	/**
	 * Ручной одиночный шаг (отладка, тесты, покадровая запись).
	 * @param {number} [h] - Шаг физики; по умолчанию fixedTimeStep.
	 * @returns {this}
	 */
	step(h = this.fixedTimeStep) {
		if (!(h > 0) || !Number.isFinite(h)) return this;
		this._fixedStep(h);
		this.stats.simSteps = 1;
		this._frame(h, 1);
		return this;
	}

	/**
	 * Тело цикла: берёт дельту из `Timer` и передаёт её в `frame()`.
	 *
	 * ИСПРАВЛЕНО (N16): `requestAnimationFrame` и `renderer.setAnimationLoop`
	 * передают в колбэк timestamp кадра, но прежняя сигнатура `_tick()` его
	 * отбрасывала, и дельта считалась от `performance.now()` в момент входа
	 * в колбэк. Расхождение с реальным временем кадра растёт вместе с задержкой
	 * между началом кадра и вызовом колбэка (очередь rAF, тяжелая сборка чанков),
	 * то есть симуляция систематически отставала от настенного времени.
	 * `Timer.update(timestamp)` для этого и предназначен — timestamp'ы rAF
	 * имеют ту же точку отсчёта, что `performance.now()`.
	 *
	 * @param {number} [timestamp] - Время кадра из rAF/setAnimationLoop, мс.
	 */
	_tick(timestamp) {
		if (!this.running) return;
		if (this.renderer === null) this._rafId = requestAnimationFrame(this._boundTick);
		this._timer.update(timestamp);
		this.frame(this._timer.getDelta());
	}

	/**
	 * Один кадр с ЯВНОЙ дельтой времени.
	 *
	 * ДОБАВЛЕНО (N17): раньше кадр можно было получить только из `_tick()`,
	 * который берёт dt из настенного таймера. Из-за этого движок было
	 * невозможно прогнать детерминированно — ни в тестах (число шагов физики
	 * зависело от скорости машины: на быстрых тиках аккумулятор не успевал
	 * набрать fixedTimeStep, и симуляция «замирала»), ни в реплеях, ни при
	 * headless-рендере/покадровой записи видео.
	 *
	 * `frame()` повторяет всю логику кадра (clamp, пауза, timeScale, аккумулятор,
	 * alpha, статистика, рендер) и используется самим `_tick()`, поэтому
	 * поведение обычного цикла не меняется.
	 *
	 * @param {number} [dt] - Дельта кадра в секундах. Отрицательная/NaN → 0.
	 * @returns {this}
	 */
	frame(dt) {
		if (!(dt > 0) || !Number.isFinite(dt)) dt = 0;
		const rawDt = dt;
		if (dt > this.maxFrameDelta) dt = this.maxFrameDelta;
		this.elapsed += dt;

		const t0 = _tfNow();
		if (!this.paused) this._simulate(dt * this.timeScale);
		else this.stats.simSteps = 0;
		const alpha = this.interpolation ? this._accumulator / this.fixedTimeStep : 1;
		this._frame(dt, alpha);
		const t1 = _tfNow();

		const s = this.stats;
		s.frameTime += (t1 - t0 - s.frameTime) * 0.1;
		s.fpsAccum += rawDt;
		s.fpsFrames++;
		if (s.fpsAccum >= 0.5) {
			s.fps = s.fpsFrames / s.fpsAccum;
			s.fpsAccum = 0;
			s.fpsFrames = 0;
		}
		this.frames++;
		return this;
	}

	_fixedStep(h) {
		this.simTime += h;
		const systems = this.systems;
		for (let i = 0; i < systems.length; i++) {
			const sys = systems[i].system;
			if (sys.fixedUpdate) {
				if (this.profile) this._profRun(sys, i, 'fixed', () => sys.fixedUpdate(h, this));
				else sys.fixedUpdate(h, this);
			}
		}
	}

	_simulate(dt) {
		this._accumulator += dt;
		this.stats.simSteps = 0;
		let steps = 0;
		while (steps < this.maxSubSteps) {
			const h = this.fixedTimeStep;
			// Different render cadences can sum to just under the same tick
			// boundary because of rounding. Do not lose that fixed update.
			if (!(this._accumulator >= h * (1 - 1e-12))) break;
			this._fixedStep(h);
			this._accumulator = Math.max(0, this._accumulator - h);
			steps++;
		}
		if (steps === this.maxSubSteps && this._accumulator > this.fixedTimeStep) {
			this._accumulator = this.fixedTimeStep;
		}
		this.stats.simSteps = steps;
	}

	_frame(dt, alpha) {
		const systems = this.systems;
		for (let i = 0; i < systems.length; i++) {
			const sys = systems[i].system;
			if (sys.update) {
				if (this.profile) this._profRun(sys, i, 'update', () => sys.update(dt, alpha, this));
				else sys.update(dt, alpha, this);
			}
		}
		this.dispatchEvent({ type: 'update', dt, alpha });
		if (this.renderer !== null && this.scene !== null && this.camera !== null) {
			if (this.profile) {
				const t0 = _tfNow();
				this._render(dt, alpha);
				const d = _tfNow() - t0;
				const s = this.stats;
				s.renderMs += (d - s.renderMs) * 0.1;
			} else {
				this._render(dt, alpha);
			}
			this.dispatchEvent({ type: 'postrender', dt, alpha });
		}
	}

	_render(dt, alpha) {
		if (this.renderOverride !== null) {
			this.renderOverride(this, dt, alpha);
		} else if (this.postPipeline !== null) {
			this.postPipeline.render();
		} else {
			this.renderer.render(this.scene, this.camera);
			this._renderScenePasses(this.renderer, this.camera);
		}
	}

	_renderScenePasses(renderer, camera) {
		const viewModels = this._viewModels;
		for (let i = 0; i < viewModels.length; i++) viewModels[i].renderPass(renderer, camera);
	}

	_profRun(sys, index, phase, fn) {
		const name = sys.name || (sys.constructor !== undefined && sys.constructor.name) || ('system#' + index);
		let entry = this._profile.get(name);
		if (entry === undefined) {
			entry = { name, fixed: 0, update: 0, fixedMax: 0, updateMax: 0, fixedCalls: 0, updateCalls: 0 };
			this._profile.set(name, entry);
		}
		const t0 = _tfNow();
		fn();
		const d = _tfNow() - t0;
		entry[phase] += (d - entry[phase]) * 0.1;
		const maxKey = phase + 'Max';
		if (d > entry[maxKey]) entry[maxKey] = d; else entry[maxKey] *= 0.995;
		entry[phase + 'Calls']++;
	}

	getProfile() {
		const out = [];
		for (const entry of this._profile.values()) {
			out.push({
				name: entry.name,
				fixedMs: +entry.fixed.toFixed(3),
				updateMs: +entry.update.toFixed(3),
				totalMs: +(entry.fixed + entry.update).toFixed(3),
				fixedMaxMs: +entry.fixedMax.toFixed(3),
				updateMaxMs: +entry.updateMax.toFixed(3),
				fixedCalls: entry.fixedCalls,
				updateCalls: entry.updateCalls
			});
		}
		out.sort((a, b) => b.totalMs - a.totalMs);
		return out;
	}

	resetProfile() {
		this._profile.clear();
		return this;
	}

	/**
	 * Остановка цикла + освобождение всех ссылок.
	 *
	 * ИСПРАВЛЕНО (N12): прежний dispose() оставлял `renderOverride` (замыкание
	 * на PostPipeline → renderer/сцену/камеру) и накопленный профиль, поэтому
	 * после dispose() весь граф сцены продолжал удерживаться в памяти.
	 */
	dispose() {
		this.stop();
		this.systems = [];
		this._timer.dispose();
		this._profile.clear();
		this.postPipeline?.detach();
		for (const vm of this._viewModels) vm.detach();
		this.renderOverride = null;
		this.scene = null;
		this.camera = null;
		this.renderer = null;
		this._accumulator = 0;
		this.dispatchEvent({ type: 'dispose' });
		this._listeners = {};
	}
};

const _ibMat4 = new Matrix4();
const _ibPos = new Vector3();
const _ibColor = new Color();
const _ibSphere = new Sphere();
const _ibQuatIdentity = new Quaternion();
const _ibUnitScale = new Vector3(1, 1, 1);

function _ibUploadRange(attribute, min, max, stride) {
	const start = min * stride;
	const end = (max + 1) * stride;
	const pending = attribute.updateRanges[0];
	if (pending === undefined) attribute.addUpdateRange(start, end - start);
	else {
		// Отсечённая страница могла ещё не передать изменения на GPU.
		const mergedEnd = Math.max(end, pending.start + pending.count);
		pending.start = Math.min(start, pending.start);
		pending.count = mergedEnd - pending.start;
	}
	attribute.needsUpdate = true;
}

const InstancedBatcher = class {
	constructor(options) {
		this.geometry = options.geometry;
		this.material = options.material;
		this.pageSize = options.pageSize !== undefined ? options.pageSize : 16384;
		this.parent = options.parent || null;
		this.useColor = options.useColor === true;
		this.boundsMode = options.bounds || 'grow';
		this.castShadow = options.castShadow === true;
		this.receiveShadow = options.receiveShadow === true;
		this.frustumCulled = options.frustumCulled !== false;
		this.pages = [];
		this.count = 0;
		this._pageGroups = options.groupPages === true ? new Map() : null;
		this._freePages = this._pageGroups !== null ? [] : null;
		this._rebuildPageBounds = options.rebuildPageBounds === true;
		this._geometryRadius = 0;
		if (this.geometry.boundingSphere === null) this.geometry.computeBoundingSphere();
		if (this.geometry.boundingSphere !== null) this._geometryRadius = this.geometry.boundingSphere.radius;
		this._localBounds = options.boundsPadding !== undefined && this.geometry.boundingSphere !== null
			? this.geometry.boundingSphere.clone() : null;
		if (this._localBounds !== null) this._localBounds.radius += options.boundsPadding;
	}

	_allocatePage() {
		const mesh = new InstancedMesh(this.geometry, this.material, this.pageSize);
		mesh.castShadow = this.castShadow;
		mesh.receiveShadow = this.receiveShadow;
		mesh.frustumCulled = this.frustumCulled && this.boundsMode !== 'none';
		mesh.count = 0;
		mesh.boundingSphere = new Sphere(new Vector3(), -1);
		mesh.instanceMatrix.setUsage(DYNAMIC_DRAW);
		if (this.useColor) {
			mesh.setColorAt(0, _ibColor.setRGB(1, 1, 1));
			mesh.instanceColor.setUsage(DYNAMIC_DRAW);
			mesh.instanceColor.clearUpdateRanges();
			mesh.count = 0;
		}
		const page = {
			mesh,
			used: 0,
			handles: new Array(this.pageSize).fill(null),
			boundsDirty: false,
			dirtyMin: Infinity,
			dirtyMax: -1,
			colorDirtyMin: Infinity,
			colorDirtyMax: -1
		};
		this.pages.push(page);
		if (this.parent !== null) this.parent.add(mesh);
		return page;
	}

	add(matrix, color = null, group = null) {
		const groups = this._pageGroups;
		let pages = this.pages;
		if (groups !== null) {
			pages = groups.get(group);
			if (pages === undefined) groups.set(group, pages = []);
		}
		let page = null;
		for (let i = 0; i < pages.length; i++) {
			if (pages[i].used < this.pageSize) { page = pages[i]; break; }
		}
		if (page === null) {
			page = this._freePages?.pop() ?? this._allocatePage();
			if (groups !== null) {
				page.group = group;
				page.mesh.visible = true;
				pages.push(page);
			}
		}

		const slot = page.used++;
		const handle = { pool: this, page, slot, alive: true };
		page.handles[slot] = handle;

		page.mesh.setMatrixAt(slot, matrix);
		this._markDirty(page, slot);
		this._growBounds(page, matrix, slot);

		if (this.useColor) {
			if (color !== null) _ibColor.set(color);
			else _ibColor.setRGB(1, 1, 1);
			page.mesh.setColorAt(slot, _ibColor);
			this._markColorDirty(page, slot);
		}
		page.mesh.count = page.used;
		this.count++;
		return handle;
	}

	_validHandle(handle) {
		return handle !== null && handle !== undefined && typeof handle === 'object' &&
			handle.alive !== false && handle.page !== undefined && handle.page !== null &&
			(handle.pool === undefined || handle.pool === this);
	}

	setMatrix(handle, matrix, growBounds = true) {
		if (!this._validHandle(handle)) return this;
		handle.page.mesh.setMatrixAt(handle.slot, matrix);
		this._markDirty(handle.page, handle.slot);
		if (growBounds === true) this._growBounds(handle.page, matrix, handle.slot);
		return this;
	}

	setTransform(handle, position, quaternion = null, scale = null) {
		_ibMat4.compose(
			position,
			quaternion !== null ? quaternion : _ibQuatIdentity.identity(),
			scale !== null ? scale : _ibUnitScale.set(1, 1, 1)
		);
		return this.setMatrix(handle, _ibMat4);
	}

	setColor(handle, color) {
		if (!this._validHandle(handle) || !this.useColor) return this;
		_ibColor.set(color);
		handle.page.mesh.setColorAt(handle.slot, _ibColor);
		this._markColorDirty(handle.page, handle.slot);
		return this;
	}

	getMatrix(handle, out) {
		if (!this._validHandle(handle)) return out.identity();
		handle.page.mesh.getMatrixAt(handle.slot, out);
		return out;
	}

	remove(handle) {
		if (!this._validHandle(handle)) return this;
		const page = handle.page;
		const mesh = page.mesh;
		const slot = handle.slot;
		const last = page.used - 1;

		if (slot !== last) {
			mesh.getMatrixAt(last, _ibMat4);
			mesh.setMatrixAt(slot, _ibMat4);
			this._markDirty(page, slot);
			if (this.useColor && mesh.instanceColor !== null) {
				mesh.getColorAt(last, _ibColor);
				mesh.setColorAt(slot, _ibColor);
				this._markColorDirty(page, slot);
			}
			const moved = page.handles[last];
			page.handles[last] = null;
			if (moved !== null) {
				moved.slot = slot;
				page.handles[slot] = moved;
			} else {
				page.handles[slot] = null;
			}
		} else {
			page.handles[slot] = null;
		}

		page.used = last;
		mesh.count = page.used;
		if (last === 0 && this._pageGroups !== null) {
			const pages = this._pageGroups.get(page.group);
			pages.splice(pages.indexOf(page), 1);
			if (pages.length === 0) this._pageGroups.delete(page.group);
			page.group = null;
			mesh.visible = false;
			mesh.boundingSphere.makeEmpty();
			page.boundsDirty = false;
			this._freePages.push(page);
		} else if (this._rebuildPageBounds) {
			page.boundsDirty = true;
		}
		handle.alive = false;
		this.count--;
		return this;
	}

	_markDirty(page, slot) {
		if (slot < page.dirtyMin) page.dirtyMin = slot;
		if (slot > page.dirtyMax) page.dirtyMax = slot;
	}

	_markColorDirty(page, slot) {
		if (slot < page.colorDirtyMin) page.colorDirtyMin = slot;
		if (slot > page.colorDirtyMax) page.colorDirtyMax = slot;
	}

	_growBounds(page, matrix, slot) {
		if (this.boundsMode !== 'grow') return;
		if (this._localBounds !== null) {
			// Ограничиваем именно записанную Float32-матрицу, которую использует GPU.
			if (slot !== undefined) {
				page.mesh.getMatrixAt(slot, _ibMat4);
				matrix = _ibMat4;
			}
			_ibSphere.copy(this._localBounds).applyMatrix4(matrix);
			page.mesh.boundingSphere.union(_ibSphere);
			return;
		}
		const e = matrix.elements;
		_ibPos.set(e[12], e[13], e[14]);
		const sx = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
		const sy = e[4] * e[4] + e[5] * e[5] + e[6] * e[6];
		const sz = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
		let maxScaleSq = sx;
		if (sy > maxScaleSq) maxScaleSq = sy;
		if (sz > maxScaleSq) maxScaleSq = sz;
		const r = this._geometryRadius * Math.sqrt(maxScaleSq);
		_ibSphere.center.copy(_ibPos);
		_ibSphere.radius = r >= 0 ? r : 0;
		page.mesh.boundingSphere.union(_ibSphere);
	}

	flush() {
		for (let i = 0; i < this.pages.length; i++) {
			const page = this.pages[i];
			const mesh = page.mesh;
			if (page.boundsDirty) this._computePageBounds(page);
			if (page.dirtyMax >= page.dirtyMin) {
				_ibUploadRange(mesh.instanceMatrix, page.dirtyMin, page.dirtyMax, 16);
				page.dirtyMin = Infinity;
				page.dirtyMax = -1;
			}
			if (mesh.instanceColor !== null && page.colorDirtyMax >= page.colorDirtyMin) {
				_ibUploadRange(mesh.instanceColor, page.colorDirtyMin, page.colorDirtyMax, 3);
				page.colorDirtyMin = Infinity;
				page.colorDirtyMax = -1;
			}
		}
		return this;
	}

	_computePageBounds(page) {
		page.mesh.boundingSphere.makeEmpty();
		for (let s = 0; s < page.used; s++) {
			page.mesh.getMatrixAt(s, _ibMat4);
			this._growBounds(page, _ibMat4);
		}
		page.boundsDirty = false;
	}

	computeBounds() {
		for (let i = 0; i < this.pages.length; i++) this._computePageBounds(this.pages[i]);
		return this;
	}

	/**
	 * Мгновенно удалить все инстансы (страницы и GPU-буферы сохраняются).
	 * ДОБАВЛЕНО: смена уровня/сцены раньше требовала remove() по одному хендлу.
	 * @returns {this}
	 */
	clear() {
		if (this._pageGroups !== null) {
			this._pageGroups.clear();
			this._freePages.length = 0;
		}
		for (let i = 0; i < this.pages.length; i++) {
			const page = this.pages[i];
			for (let s = 0; s < page.used; s++) {
				const h = page.handles[s];
				if (h !== null) h.alive = false;
				page.handles[s] = null;
			}
			this.count -= page.used;
			page.used = 0;
			page.mesh.count = 0;
			page.mesh.boundingSphere.center.set(0, 0, 0);
			page.mesh.boundingSphere.radius = -1;
			page.dirtyMin = Infinity;
			page.dirtyMax = -1;
			page.colorDirtyMin = Infinity;
			page.boundsDirty = false;
			if (this._pageGroups !== null) {
				page.group = null;
				page.mesh.visible = false;
				this._freePages.push(page);
			}
			page.colorDirtyMax = -1;
		}
		this.count = 0;
		return this;
	}

	get capacity() { return this.pages.length * this.pageSize; }
	get pageCount() { return this.pages.length; }

	forEachInstance(callback) {
		for (let p = 0; p < this.pages.length; p++) {
			const page = this.pages[p];
			for (let s = 0; s < page.used; s++) {
				page.mesh.getMatrixAt(s, _ibMat4);
				callback(_ibMat4, p, s);
			}
		}
	}

	dispose() {
		for (let i = 0; i < this.pages.length; i++) {
			const mesh = this.pages[i].mesh;
			if (mesh.parent !== null) mesh.parent.remove(mesh);
			mesh.dispose();
		}
		this.pages.length = 0;
		this.count = 0;
		if (this._pageGroups !== null) {
			this._pageGroups.clear();
			this._freePages.length = 0;
		}
	}
};

const _slLightOrientationMatrix = new Matrix4();
const _slViewToLightMatrix = new Matrix4();
const _slLightDirection = new Vector3();
const _slUp = new Vector3();
const _slCenter = new Vector3();
const _slNearCorners = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const _slFarCorners = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const _slCascadeCorners = [
	new Vector3(), new Vector3(), new Vector3(), new Vector3(),
	new Vector3(), new Vector3(), new Vector3(), new Vector3()
];

const SUN_CASCADE_COUNT = 2;
const SUN_CASCADE_FADE = 0.1;

// The module-level setting is only a default for newly constructed shadows.
let _tfSunCascades = SUN_CASCADE_COUNT;
const _tfShadowMaterials = [];

/** Default cascade count for newly constructed SunLightShadow instances. */
function getSunCascadeCount() { return _tfSunCascades; }

/** Set the default (1–4) for new shadows without changing live scenes. */
function setSunCascadeCount(n) {
	_tfSunCascades = _tfClampCascadeCount(n);
	return _tfSunCascades;
}

function _tfClampCascadeCount(n) {
	n = Math.round(Number(n));
	return isFinite(n) ? Math.max(1, Math.min(4, n)) : SUN_CASCADE_COUNT;
}

const _tfSunScenes = new WeakMap();
const _tfSunQuality = new WeakMap();

function _tfTrackSunScene(light) {
	let scene = light.parent;
	while (scene !== null && !scene.isScene) scene = scene.parent;
	if (scene === null) return;
	const tracked = _tfSunScenes.get(scene);
	if (tracked !== undefined) {
		tracked.suns.add(light);
		return;
	}
	const layouts = new WeakMap(), suns = new Set([light]);
	_tfSunScenes.set(scene, { layouts, suns });
	const before = scene.onBeforeRender;
	scene.onBeforeRender = function (renderer, root, camera, target) {
		before.call(this, renderer, root, camera, target);
		let nonDefault = false, quality;
		for (const sun of suns) {
			let visible = sun.visible, parent = sun.parent;
			while (parent !== null && parent !== root) {
				visible = visible && parent.visible;
				parent = parent.parent;
			}
			if (parent !== root) {
				suns.delete(sun);
				continue;
			}
			if (!visible || !sun.layers.test(camera.layers)) continue;
			quality ??= _tfSunQuality.get(sun);
			nonDefault ||= sun.castShadow && sun.shadow.getViewportCount() !== SUN_CASCADE_COUNT;
		}
		let layout = layouts.get(camera);
		if (layout === undefined) layouts.set(camera, layout = {});
		layout.total = 0;
		layout.quality = quality;
		if (!nonDefault || !renderer.shadowMap?.enabled) return;
		// Native three materials keep their filtering. Only their CSM array
		// declarations/indexing need adapting to the packed data from r186.
		if (root.overrideMaterial) _tfInstallNativeSunLayout(root.overrideMaterial);
		root.traverseVisible(object => {
			if (object.isSunLight && object.castShadow && object.layers.test(camera.layers)) {
				layout.total += object.shadow.getViewportCount();
			}
			const material = object.material;
			if (Array.isArray(material)) {
				for (const entry of material) _tfInstallNativeSunLayout(entry);
			} else if (material) _tfInstallNativeSunLayout(material);
		});
	};
}

const _tfSunLayoutMaterials = new WeakMap();
const _tfSunLayoutChunks = new Map();

function _tfInstallNativeSunLayout(material) {
	if (material.isMeshStandardMaterial || material.isMeshPhongMaterial || material.isMeshLambertMaterial ||
		material.isMeshToonMaterial || material.isShadowMaterial || material.lights === true) {
		_tfInstallSunLayout(material);
	}
}

function tfPackedSunLoop(source) {
	return source.replace('int cascadeOffset = shadowIndex * SUN_LIGHT_CASCADES;', `int cascadeOffset = 0;
			for ( int j = 0; j < shadowIndex; ++j ) {
				int count = int( sunShadowCascade[ cascadeOffset ].w );
				cascadeOffset += count > 0 ? count : SUN_LIGHT_CASCADES;
			}
			int count = int( sunShadowCascade[ cascadeOffset ].w );
			int cascadeCount = count > 0 ? count : SUN_LIGHT_CASCADES;`)
		.replace('int i = SUN_LIGHT_CASCADES - 1;', 'int i = cascadeCount - 1;');
}

function _tfSunLayoutChunk(total) {
	let chunk = _tfSunLayoutChunks.get(total);
	if (chunk !== undefined) return chunk;
	const arraySize = 'NUM_SUN_LIGHT_SHADOWS * SUN_LIGHT_CASCADES';
	chunk = tfPackedSunLoop(ShaderChunk.shadowmap_pars_fragment.replaceAll(arraySize, String(total)));
	_tfSunLayoutChunks.set(total, chunk);
	return chunk;
}

function _tfInstallSunLayout(material) {
	let state = _tfSunLayoutMaterials.get(material);
	if (state !== undefined) return state;
	state = { total: 0, quality: undefined };
	_tfSunLayoutMaterials.set(material, state);
	const before = material.onBeforeRender;
	material.onBeforeRender = function (renderer, scene, camera, geometry, object, group) {
		before.call(this, renderer, scene, camera, geometry, object, group);
		const layout = _tfSunScenes.get(scene)?.layouts.get(camera);
		const total = layout?.total ?? 0;
		const quality = this.__tfSunShadowPatched ? layout?.quality : undefined;
		if (total !== state.total || quality !== state.quality) {
			state.total = total;
			state.quality = quality;
			this.needsUpdate = true;
		}
		if (state.soft !== undefined) {
			if (quality === undefined) state.soft.value.copy(TF_SHADOW_UNIFORMS.tfShadowSoft.value);
			else state.soft.value.set(quality.softMix, quality.softDepthGrowth, quality.softRadius);
		}
	};
	tfAddProgramCacheKey(material, { toString: () => 'csm:' + state.total });
	if (!material.__tfSunShadowPatched) tfChainOnBeforeCompile(material, shader => {
		if (!material.__tfSunShadowPatched && state.total !== 0) {
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <shadowmap_pars_fragment>', _tfSunLayoutChunk(state.total));
		}
	});
	return state;
}

function _tfRegisterShadowMaterial(material) {
	if (typeof WeakRef === 'undefined') return;
	for (let i = _tfShadowMaterials.length - 1; i >= 0; i--) {
		const m = _tfShadowMaterials[i].deref();
		if (m === undefined) _tfShadowMaterials.splice(i, 1);
		else if (m === material) return;
	}
	_tfShadowMaterials.push(new WeakRef(material));
}

function _tfMarkShadowMaterials() {
	if (typeof WeakRef === 'undefined') return;
	for (let i = _tfShadowMaterials.length - 1; i >= 0; i--) {
		const m = _tfShadowMaterials[i].deref();
		if (m === undefined) { _tfShadowMaterials.splice(i, 1); continue; }
		m.needsUpdate = true;
	}
}

const SunLightShadow = class extends LightShadow {
	/**
	 * Каскадные тени солнца (CSM) поверх атласа: N фрустумов-срезов view-камеры
	 * упакованы в одну карту (mapSize = размер ОДНОГО каскада; атлас =
	 * mapSize × сумма тайлов). Настройки:
	 * @param {{cascades?:number, splitLambda?:number, cascadeFade?:number, cascadeTiles?:number[]}} [options]
	 *   cascades — число каскадов 1..4 (по умолчанию — глобальное getSunCascadeCount());
	 *   splitLambda — схема сплитов: 0 = логарифмическая, 1 = равномерная,
	 *     0.5 = их среднее (прежнее поведение three-эталона);
	 *   cascadeFade — доля глубины каскада, растворяющаяся в следующем (0.02..0.9);
	 *   cascadeTiles — целые ВЕСА каскадов в атласе ([2,1] — ближний каскад
	 *     вдвое шире → вдвое выше разрешение вблизи); null/undefined = по 1.
	 */
	constructor(options = {}) {
		super(new OrthographicCamera(-5, 5, 5, -5, 0.5, 500));
		this.isSunLightShadow = true;
		this.mapSize.set(1024, 1024);
		this.splitLambda = 0.5;
		this.cascadeFade = SUN_CASCADE_FADE;
		this.cascadeTiles = null;
		this._tiles = [];
		this._tileOffsets = [];
		this._initCascades(options.cascades !== undefined ? options.cascades : _tfSunCascades);
		if (options.splitLambda !== undefined) this.setSplitLambda(options.splitLambda);
		if (options.cascadeFade !== undefined) this.setCascadeFade(options.cascadeFade);
		if (options.cascadeTiles !== undefined) this.setCascadeTiles(options.cascadeTiles);
	}

	_initCascades(count) {
		count = _tfClampCascadeCount(count);
		this._cascadeCount = count;
		this._cameras = [];
		this._matrices = [];
		this._frustums = [];
		this._cascadeData = [];
		this._cascadeSplits = new Array(count + 1).fill(0);
		this._viewports.length = 0;
		for (let i = 0; i < count; i++) {
			this._cameras.push(new OrthographicCamera());
			this._matrices.push(new Matrix4());
			this._frustums.push(new Frustum());
			this._cascadeData.push(new Vector4(0, 0, 0, i === 0 ? count : 0));
			this._viewports.push(new Vector4());
		}
		this._viewportCount = count;
		this._updateTiles();
		if (this.map !== null && this.map !== undefined) {
			this.map.dispose();
			this.map = null;
		}
		this.needsUpdate = true;
	}

	_updateTiles() {
		const n = this._cascadeCount;
		const src = this.cascadeTiles;
		this._tiles.length = 0;
		this._tileOffsets.length = 0;
		let acc = 0;
		for (let i = 0; i < n; i++) {
			const w = (src !== null && src !== undefined && src[i] !== undefined)
				? Math.max(1, Math.min(8, Math.round(src[i]))) : 1;
			this._tiles.push(w);
			this._tileOffsets.push(acc);
			acc += w;
		}
		this._frameExtents.set(acc, 1);
	}

	/** Число каскадов 1..4 (пересоздаёт камеры/атлас; карта будет пересобрана). */
	setCascadeCount(n) {
		n = _tfClampCascadeCount(n);
		if (n !== this._cascadeCount) this._initCascades(n);
		return this;
	}

	getCascadeCount() { return this._cascadeCount; }

	/** Схема сплитов: 0 = логарифмическая, 1 = равномерная (дефолт 0.5). */
	setSplitLambda(x) {
		x = Number(x);
		this.splitLambda = isFinite(x) ? Math.max(0, Math.min(1, x)) : 0.5;
		return this;
	}

	/** Доля глубины каскада, растворяющаяся в следующем (0.02..0.9). */
	setCascadeFade(f) {
		f = Number(f);
		this.cascadeFade = isFinite(f) ? Math.max(0.02, Math.min(0.9, f)) : SUN_CASCADE_FADE;
		return this;
	}

	/** Веса каскадов в атласе ([2,1,1,1] — ближний вдвое детальнее); null = по 1. */
	setCascadeTiles(tiles) {
		this.cascadeTiles = Array.isArray(tiles) ? tiles.slice(0, 4) : null;
		this._updateTiles();
		if (this.map !== null && this.map !== undefined) {
			this.map.dispose();
			this.map = null;
		}
		this.needsUpdate = true;
		return this;
	}

	getCamera(cascadeIndex = 0) { return this._cameras[cascadeIndex]; }
	getMatrix(cascadeIndex = 0) { return this._matrices[cascadeIndex]; }
	getFrustum(cascadeIndex = 0) { return this._frustums[cascadeIndex]; }

	updateMatrices(light, viewCamera) {
		if (viewCamera === undefined) return;

		const cascadeCount = this._cascadeCount;
		const tiles = this._tiles;
		const tileOffsets = this._tileOffsets;

		const insetX = Math.min(0.25, (Math.ceil(this.radius) + 1) / this.mapSize.x);
		const insetY = Math.min(0.25, (Math.ceil(this.radius) + 1) / this.mapSize.y);
		for (let i = 0; i < cascadeCount; i++) {
			this._viewports[i].set(tileOffsets[i] + insetX, insetY, tiles[i] - 2 * insetX, 1 - 2 * insetY);
		}

		const resolutionY = this.mapSize.y * (1 - 2 * insetY);

		const camera = this.camera;
		const cameraNear = viewCamera.near;
		const cameraFar = Math.max(cameraNear + 1e-6, Math.min(camera.far, viewCamera.far));

		const splits = this._cascadeSplits;
		const lambda = this.splitLambda;
		splits[0] = cameraNear;
		for (let i = 1; i < cascadeCount; i++) {
			const amount = i / cascadeCount;
			const uniform = cameraNear + (cameraFar - cameraNear) * amount;
			const logarithmic = cameraNear > 0 ? cameraNear * Math.pow(cameraFar / cameraNear, amount) : uniform;
			splits[i] = logarithmic + (uniform - logarithmic) * lambda;
		}
		splits[cascadeCount] = cameraFar;

		_slLightDirection.setFromMatrixPosition(light.matrixWorld).negate().normalize();

		_slUp.set(0, 1, 0);
		if (Math.abs(_slUp.dot(_slLightDirection)) > 0.99) _slUp.set(0, 0, 1);

		_slLightOrientationMatrix.lookAt(_slCenter.set(0, 0, 0), _slLightDirection, _slUp);
		_slViewToLightMatrix.copy(_slLightOrientationMatrix).transpose().multiply(viewCamera.matrixWorld);

		const zNear = viewCamera.reversedDepth ? 1 : (viewCamera.coordinateSystem === WebGPUCoordinateSystem ? 0 : -1);
		const inverseProjectionMatrix = viewCamera.projectionMatrixInverse;

		let globalMaxZ = -Infinity;
		for (let i = 0; i < 4; i++) {
			const x = i === 0 || i === 1 ? 1 : -1;
			const y = i === 0 || i === 3 ? 1 : -1;
			const nearCorner = _slNearCorners[i].set(x, y, zNear).applyMatrix4(inverseProjectionMatrix);
			const farCorner = _slFarCorners[i];
			if (viewCamera.isPerspectiveCamera === true) {
				farCorner.copy(nearCorner).multiplyScalar(cameraFar / cameraNear);
			} else {
				farCorner.set(nearCorner.x, nearCorner.y, -cameraFar);
			}
			nearCorner.applyMatrix4(_slViewToLightMatrix);
			farCorner.applyMatrix4(_slViewToLightMatrix);
			globalMaxZ = Math.max(globalMaxZ, nearCorner.z, farCorner.z);
		}
		globalMaxZ += cameraFar;

		const shadowNear = camera.near;
		const cascadeFade = this.cascadeFade;

		for (let i = 0; i < cascadeCount; i++) {
			const cascadeNear = i === 0 ? splits[0] : this._cascadeData[i - 1].z;
			const cascadeFar = splits[i + 1];
			const fadeStart = cascadeFar - cascadeFade * (cascadeFar - splits[i]);
			// r186 packs cascades consecutively; w on the first entry gives the stride.
			this._cascadeData[i].set(i === 0 ? -1e10 : cascadeNear, cascadeFar, fadeStart, i === 0 ? cascadeCount : 0);

			const nearAlpha = (cascadeNear - cameraNear) / (cameraFar - cameraNear);
			const farAlpha = (cascadeFar - cameraNear) / (cameraFar - cameraNear);
			_slCenter.set(0, 0, 0);
			for (let j = 0; j < 4; j++) {
				_slCascadeCorners[j * 2].lerpVectors(_slNearCorners[j], _slFarCorners[j], nearAlpha);
				_slCascadeCorners[j * 2 + 1].lerpVectors(_slNearCorners[j], _slFarCorners[j], farAlpha);
				_slCenter.add(_slCascadeCorners[j * 2]).add(_slCascadeCorners[j * 2 + 1]);
			}
			_slCenter.multiplyScalar(1 / 8);

			let radiusSq = 0;
			let minZ = Infinity;
			for (let j = 0; j < 8; j++) {
				radiusSq = Math.max(radiusSq, _slCascadeCorners[j].distanceToSquared(_slCenter));
				minZ = Math.min(minZ, _slCascadeCorners[j].z);
			}
			let radius = Math.sqrt(radiusSq);

			const resolutionX = this.mapSize.x * (tiles[i] - 2 * insetX);
			const resolution = Math.min(resolutionX, resolutionY);
			if (resolution > 1) {
				radius /= 1 - 1 / resolution;
				const texelSizeX = 2 * radius / resolutionX;
				const texelSizeY = 2 * radius / resolutionY;
				_slCenter.x = Math.round(_slCenter.x / texelSizeX) * texelSizeX;
				_slCenter.y = Math.round(_slCenter.y / texelSizeY) * texelSizeY;
			}

			_slCenter.z = globalMaxZ + shadowNear;
			_slCenter.applyMatrix4(_slLightOrientationMatrix);

			const cascadeCamera = this._cameras[i];
			cascadeCamera.position.copy(_slCenter);
			cascadeCamera.quaternion.setFromRotationMatrix(_slLightOrientationMatrix);
			cascadeCamera.left = -radius;
			cascadeCamera.right = radius;
			cascadeCamera.top = radius;
			cascadeCamera.bottom = -radius;
			cascadeCamera.near = shadowNear;
			cascadeCamera.far = globalMaxZ - minZ + 2 * shadowNear;
			cascadeCamera.coordinateSystem = camera.coordinateSystem;
			cascadeCamera._reversedDepth = camera.reversedDepth;
			cascadeCamera.updateProjectionMatrix();
			cascadeCamera.updateMatrixWorld();

			this._updateMatrix(cascadeCamera, this._matrices[i], this._frustums[i], this._viewports[i]);
		}
	}

	copy(source, recursive) {
		super.copy(source, recursive);
		if (source.splitLambda !== undefined) this.splitLambda = source.splitLambda;
		if (source.cascadeFade !== undefined) this.cascadeFade = source.cascadeFade;
		if (source.cascadeTiles !== undefined && source.cascadeTiles !== null) {
			this.cascadeTiles = source.cascadeTiles.slice();
		} else {
			this.cascadeTiles = null;
		}
		const n = source._cascadeCount !== undefined ? source._cascadeCount : this._cascadeCount;
		if (n !== this._cascadeCount) this._initCascades(n);
		else this._updateTiles();
		return this;
	}

	toJSON() {
		const data = super.toJSON();
		data.cascades = this._cascadeCount;
		data.splitLambda = this.splitLambda;
		data.cascadeFade = this.cascadeFade;
		if (this.cascadeTiles !== null) data.cascadeTiles = this.cascadeTiles.slice();
		return data;
	}
};

const SunLight = class extends Light {
	/**
	 * @param {number|THREE.Color|string} [color]
	 * @param {number} [intensity]
	 * @param {object} [shadowOptions] Опции SunLightShadow (cascades, splitLambda,
	 *   cascadeFade, cascadeTiles) — применяются к this.shadow.
	 */
	constructor(color, intensity, shadowOptions) {
		super(color, intensity);
		this.isSunLight = true;
		this.type = 'SunLight';
		this.position.copy(Object3D.DEFAULT_UP);
		this.updateMatrix();
		this.shadow = new SunLightShadow(shadowOptions !== undefined && shadowOptions !== null ? shadowOptions : {});
		this.addEventListener('added', () => _tfTrackSunScene(this));
	}

	updateMatrixWorld(force) {
		// Also catches a light added to a detached group before it joins a scene.
		_tfTrackSunScene(this);
		super.updateMatrixWorld(force);
	}

	dispose() {
		if (typeof super.dispose === 'function') super.dispose();
		if (this.shadow !== null && this.shadow !== undefined) this.shadow.dispose();
	}

	copy(source, recursive) {
		super.copy(source, recursive);
		this.shadow = source.shadow.clone();
		return this;
	}

	toJSON(meta) {
		const data = super.toJSON(meta);
		data.object.shadow = this.shadow.toJSON();
		return data;
	}
};

function tfAddProgramCacheKey(material, key) {
	if (material === undefined || material === null) return material;
	if (material.__tfCacheKeys === undefined) {
		material.__tfCacheKeys = [];
		const hasOwn = Object.prototype.hasOwnProperty.call(material, 'customProgramCacheKey');
		const proto = Object.getPrototypeOf(material);
		const src = hasOwn ? material.customProgramCacheKey
			: (proto !== null ? proto.customProgramCacheKey : undefined);
		const base = typeof src === 'function' ? src.bind(material) : null;
		material.customProgramCacheKey = function () {
			const b = base !== null ? base() : '';
			return this.__tfCacheKeys === undefined || this.__tfCacheKeys.length === 0
				? b : b + '|tf(' + this.__tfCacheKeys.join(';') + ')';
		};
	}
	if (material.__tfCacheKeys.indexOf(key) === -1) material.__tfCacheKeys.push(key);
	return material;
}

function tfRecordPatch(material, entry) {
	if (material === undefined || material === null) return material;
	if (material.__tfPatches === undefined) material.__tfPatches = [];
	material.__tfPatches.push(entry);
	return material;
}

function tfChainOnBeforeCompile(material, apply) {
	const prev = material.onBeforeCompile;
	material.onBeforeCompile = function (shader, renderer) {
		if (typeof prev === 'function') prev.call(this, shader, renderer);
		apply.call(this, shader, renderer);
	};
	material.needsUpdate = true;
}

/**
 * Клонировать материал, СОХРАНИВ патчи ThreeForge (туман/тени/дизер/emissive).
 *
 * `material.clone()` в three r186 не переносит onBeforeCompile — копия
 * возвращается «голой». Этот метод клонирует материал и повторяет на копии
 * все зарегистрированные патчи в исходном порядке.
 *
 * @param {THREE.Material} material
 * @returns {THREE.Material} Клон с теми же патчами.
 */
function cloneMaterialPatched(material) {
	if (material === undefined || material === null) return material;
	const copy = material.clone();
	const patches = material.__tfPatches;
	if (patches !== undefined) {
		for (let i = 0; i < patches.length; i++) {
			const p = patches[i];
			if (p !== null && typeof p.replay === 'function') p.replay(copy);
		}
	}
	return copy;
}

// ---------------------------------------------------------------------------
// Качество теней (v2.7 Shadow Overhaul). GLSL-функции ГЕНЕРИРУЮТСЯ под настройки:
//   taps          — число Vogel-тапов PCF (1..64; дефолт 12 = прежнее поведение);
//   soft          — второе «широкое» PCF-кольцо: мягкие тени с усилением по
//                   дальности (аппроксимация contact hardening; ×2 стоимость
//                   сэмплинга, работает только в SHADOWMAP_TYPE_PCF);
//   softMix / softDepthGrowth / softRadius — значения униформы tfShadowSoft(x,y,z):
//                   базовая доля широкого кольца, прирост доли на view-глубину
//                   (нормируется на tfShadowFade.y), множитель радиуса кольца;
//   fadeAllLights — растворять в дымке (tfShadowFade) тени ВСЕХ источников
//                   (directional/spot/point), а не только солнца (дефолт вкл).
// Global filter changes invalidate installed patches; a targeted preset selects
// the filter and the packed layout at draw time.
// ---------------------------------------------------------------------------
const TF_SHADOW_QUALITY = {
	taps: 12,
	soft: false,
	softMix: 0.55,
	softDepthGrowth: 0.45,
	softRadius: 3.0,
	fadeAllLights: true
};

// Общие униформы качества теней (значения пишут PostPipeline / setShadowQuality):
//   tfShadowRot  — временнóе вращение Vogel-диска (кадровая фаза): с TAA шум
//                  PCF усредняется накоплением, без TAA остаётся 0 (статично);
//   tfShadowFade — (start, end) view-глубины: тени растворяются в тумане —
//                  вдали, где 1 экранный пиксель накрывает десятки текселей
//                  карты теней, PCF-алиасинг уходит вместе с тенью;
//   tfShadowSoft — (mix, depthGrowth, radiusMul) мягких теней (soft-режим).
const TF_SHADOW_UNIFORMS = {
	tfShadowRot: { value: 0 },
	tfShadowFade: { value: new Vector2(1e8, 1e8 + 1) },
	tfShadowSoft: { value: new Vector3(TF_SHADOW_QUALITY.softMix, TF_SHADOW_QUALITY.softDepthGrowth, TF_SHADOW_QUALITY.softRadius) }
};

function tfShadowQualityKey(q) {
	return 'sunshadow:t' + q.taps + (q.soft ? ':s' : '') + (q.fadeAllLights ? ':f' : '');
}

const _tfShadowQualitySources = new Map();
function tfGetShadowSource(q, packed) {
	const key = tfShadowQualityKey(q) + (packed ? ':packed' : '');
	let source = _tfShadowQualitySources.get(key);
	if (source === undefined) {
		source = tfBuildShadowFn(q);
		if (packed) source = tfPackedSunLoop(source);
		_tfShadowQualitySources.set(key, source);
	}
	return source;
}

function tfVogelRing(taps, radiusExpr, phiExpr) {
	const rows = [];
	for (let i = 0; i < taps; i++) {
		rows.push('\t\t\ttexture( smap, vec3( shadowCoord.xy + vogelDiskSample( ' + i + ', ' +
			taps + ', ' + phiExpr + ' ) * ' + radiusExpr + ', shadowCoord.z ) )');
	}
	return rows.join(' +\n');
}

function tfBuildShadowFn(q) {
	const taps = Math.max(1, Math.min(64, Math.round(q.taps) || 12));
	const weight = (1 / taps).toFixed(7);
	const soft = q.soft === true;
	const softBlock = soft ? `
		if ( softMix > 0.001 ) {
			// второе кольцо: шире в tfShadowSoft.z раз и повёрнуто на π —
			// вместе с TAA-ротацией даёт плотное покрытие penumbra-зоны
			float radiusSoft = radius * max( tfShadowSoft.z, 1.0 );
			float shadowSoft = (
` + tfVogelRing(taps, 'radiusSoft', 'phi + 3.14159265') + `
			) * ${weight};
			shadow = mix( shadow, shadowSoft, softMix );
		}` : '';
	const softMixExpr = soft
		? 'clamp( tfShadowSoft.x + tfShadowSoft.y * viewDepth / max( tfShadowFade.y, 1.0 ), 0.0, 1.0 )'
		: '0.0';
	return `
#if defined( USE_SHADOWMAP ) && ( NUM_SUN_LIGHT_SHADOWS > 0 || NUM_DIR_LIGHT_SHADOWS > 0 || NUM_SPOT_LIGHT_SHADOWS > 0 || NUM_POINT_LIGHT_SHADOWS > 0 )
uniform float tfShadowRot;
uniform vec2 tfShadowFade;
uniform vec3 tfShadowSoft;

// Растворение тени в дымке расстояния (единый метрик для всех источников:
// view-глубина -geometryPosition.z == vSunShadowWorldPosition.w солнца).
float tfFadeShadow( float shadow, float viewDepth ) {
	float f = 1.0 - smoothstep( tfShadowFade.x, tfShadowFade.y, viewDepth );
	return mix( 1.0, shadow, f );
}

// ИСПРАВЛЕНО (C2): three объявляет interleavedGradientNoise()/vogelDiskSample()
// ТОЛЬКО под #if defined( SHADOWMAP_TYPE_PCF ), а sunShadowMap — это
// sampler2DShadow лишь в PCF-ветке (в Basic/VSM это sampler2D). Vogel-сэмплинг
// существует только в PCF-ветке, прочие режимы используют встроенный getShadow()
// того же типа сэмплера — патч корректен при ЛЮБОМ shadowMap.type.
#if defined( SHADOWMAP_TYPE_PCF ) && NUM_SUN_LIGHT_SHADOWS > 0

float tfGetShadowSample( sampler2DShadow smap, vec2 smapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord, float softMix ) {
	shadowCoord.xyz /= shadowCoord.w;
	shadowCoord.z += shadowBias;
	bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
	bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
	float shadow = 1.0;
	if ( frustumTest ) {
		vec2 texelSize = vec2( 1.0 ) / smapSize;
		// радиус PCF: базовый (в текселях) НО не меньше экранного футпринта
		// пикселя (fwidth shadowCoord): вдали пиксель накрывает много
		// текселей — taps должны покрывать эту площадь, иначе salt&pepper
		float foot = max( fwidth( shadowCoord.x ), fwidth( shadowCoord.y ) );
		float radius = max( shadowRadius * texelSize.x, foot * 1.25 );
		float phi = ( interleavedGradientNoise( gl_FragCoord.xy ) + tfShadowRot ) * PI2;
		shadow = (
${tfVogelRing(taps, 'radius', 'phi')}
		) * ${weight};${softBlock}
	}
	return mix( 1.0, shadow, shadowIntensity );
}

float tfSunCascadeSample( sampler2DShadow smap, SunLightShadow sls, vec4 shadowCoord, float softMix ) {
	return tfGetShadowSample( smap, sls.shadowMapSize, sls.shadowIntensity, sls.shadowBias, sls.shadowRadius, shadowCoord, softMix );
}

#elif NUM_SUN_LIGHT_SHADOWS > 0

// Basic / VSM: один вызов встроенного getShadow() (перегрузка под sampler2D
// объявлена в shadowmap_pars_fragment для обоих режимов); softMix игнорируется.
float tfSunCascadeSample( sampler2D smap, SunLightShadow sls, vec4 shadowCoord, float softMix ) {
	return getShadow( smap, sls.shadowMapSize, sls.shadowIntensity, sls.shadowBias, sls.shadowRadius, shadowCoord );
}

#endif

#if NUM_SUN_LIGHT_SHADOWS > 0

float tfGetSunShadow(
	#if defined( SHADOWMAP_TYPE_PCF )
		sampler2DShadow smap,
	#else
		sampler2D smap,
	#endif
	SunLightShadow sls, int shadowIndex ) {
	vec4 shadowWorldPosition = vec4( vSunShadowWorldPosition.xyz + vSunShadowWorldNormal * sls.shadowNormalBias, 1.0 );
	float viewDepth = vSunShadowWorldPosition.w;
	int cascadeOffset = shadowIndex * SUN_LIGHT_CASCADES;
	float shadow = 1.0;
	// soft-режим: чем дальше пиксель, тем шире penumbra (contact hardening
	// по дальности; нормировка на tfShadowFade.y = границу растворения теней)
	float softMix = ${softMixExpr};
	// Blend cascades from far to near.
	for ( int i = SUN_LIGHT_CASCADES - 1; i >= 0; i -- ) {
		vec4 c = sunShadowCascade[ cascadeOffset + i ];
		if ( viewDepth >= c.x && viewDepth < c.y ) {
			float cs = tfSunCascadeSample( smap, sls, sunShadowMatrix[ cascadeOffset + i ] * shadowWorldPosition, softMix );
			shadow = mix( cs, shadow, smoothstep( c.z, c.y, viewDepth ) );
		}
	}
	// растворение теней в дымке расстояния (борьба с PCF-алиасингом
	// вдали + воздушная перспектива: реальные тени в тумане не читаются)
	float fade = 1.0 - smoothstep( tfShadowFade.x, tfShadowFade.y, viewDepth );
	shadow = mix( 1.0, shadow, fade );
	return shadow;
}
#endif
#endif
`;
}

let TF_SUN_SHADOW_FN = tfBuildShadowFn(TF_SHADOW_QUALITY);

/** Текущие настройки качества теней (копия). */
function getShadowQuality() { return Object.assign({}, TF_SHADOW_QUALITY); }

/**
 * Изменить фильтрацию по умолчанию для материалов с installSunShadowPatch.
 * Пресеты с целевым SunLight имеют приоритет в его сцене.
 *
 * Смена taps/soft/fadeAllLights перегенерирует GLSL и помечает пропатченные
 * материалы на рекомпиляцию (one-time фриз — зовите на паузе/загрузке);
 * softMix/softDepthGrowth/softRadius — униформы (без рекомпиляции).
 *
 * @param {{taps?:number, soft?:boolean|{mix?:number, depthGrowth?:number, radius?:number, enabled?:boolean},
 *   softMix?:number, softDepthGrowth?:number, softRadius?:number, fadeAllLights?:boolean}} [q]
 * @returns {object} Итоговые настройки (копия).
 */
function setShadowQuality(q) {
	if (q === undefined || q === null) return getShadowQuality();
	const Q = TF_SHADOW_QUALITY;
	const oldKey = tfShadowQualityKey(Q);
	tfUpdateShadowQuality(Q, q);
	if (tfShadowQualityKey(Q) !== oldKey) {
		TF_SUN_SHADOW_FN = tfGetShadowSource(Q, false);
		_tfMarkShadowMaterials();
	}
	TF_SHADOW_UNIFORMS.tfShadowSoft.value.set(Q.softMix, Q.softDepthGrowth, Q.softRadius);
	return getShadowQuality();
}

function tfUpdateShadowQuality(Q, q) {
	if (q.taps !== undefined) Q.taps = Math.max(1, Math.min(64, Math.round(Number(q.taps)) || 12));
	const softObj = (q.soft !== undefined && q.soft !== null && typeof q.soft === 'object') ? q.soft : null;
	const softFlag = softObj !== null
		? (softObj.enabled === true || softObj.enabled === undefined)
		: (q.soft === true ? true : (q.soft === false ? false : null));
	if (softFlag !== null) Q.soft = softFlag;
	const setNum = (v, key, min, max) => {
		if (v === undefined) return;
		const n = Number(v);
		if (!isFinite(n)) return;
		Q[key] = Math.max(min, Math.min(max, n));
	};
	if (softObj !== null) {
		setNum(softObj.mix, 'softMix', 0, 1);
		setNum(softObj.depthGrowth, 'softDepthGrowth', 0, 4);
		setNum(softObj.radius, 'softRadius', 1, 12);
	}
	setNum(q.softMix, 'softMix', 0, 1);
	setNum(q.softDepthGrowth, 'softDepthGrowth', 0, 4);
	setNum(q.softRadius, 'softRadius', 1, 12);
	if (q.fadeAllLights !== undefined) Q.fadeAllLights = q.fadeAllLights !== false;
	return Q;
}

// Якоря вызовов встроенных теневых функций в lights_fragment_begin (r186):
// патч оборачивает их в tfFadeShadow(<call>, -geometryPosition.z) — единое
// растворение в дымке для directional/spot/point (метрик глубины тот же,
// что у солнца: geometryPosition = -vViewPosition = mvPosition.xyz).
const TF_FADE_WRAP_HEADS = [
	'getShadow( directionalShadowMap[ i ]',
	'getShadow( spotShadowMap[ i ]',
	'getPointShadow( pointShadowMap[ i ]'
];

function tfWrapShadowCallsWithFade(chunkSrc) {
	let src = chunkSrc;
	let wrapped = 0;
	for (let h = 0; h < TF_FADE_WRAP_HEADS.length; h++) {
		const head = TF_FADE_WRAP_HEADS[h];
		const at = src.indexOf(head);
		if (at === -1) continue;
		let depth = 0;
		let end = -1;
		for (let i = at; i < src.length; i++) {
			const ch = src.charAt(i);
			if (ch === '(') depth++;
			else if (ch === ')') { depth--; if (depth === 0) { end = i; break; } }
		}
		if (end === -1) continue;
		const call = src.slice(at, end + 1);
		src = src.slice(0, at) + 'tfFadeShadow( ' + call + ', -geometryPosition.z )' + src.slice(end + 1);
		wrapped++;
	}
	return wrapped > 0 ? src : null;
}

function installSunShadowPatch(material) {
	if (material.__tfSunShadowPatched === true) return material;
	material.__tfSunShadowPatched = true;
	const state = _tfInstallSunLayout(material);
	state.soft = { value: TF_SHADOW_UNIFORMS.tfShadowSoft.value.clone() };
	tfAddProgramCacheKey(material, { toString: () => tfShadowQualityKey(state.quality ?? TF_SHADOW_QUALITY) });
	tfRecordPatch(material, { name: 'sunshadow', replay: (copy) => installSunShadowPatch(copy) });
	_tfRegisterShadowMaterial(material);
	tfChainOnBeforeCompile(material, function (shader) {
		const q = state.quality ?? TF_SHADOW_QUALITY;
		const packed = state.total !== 0;
		shader.uniforms.tfShadowRot = TF_SHADOW_UNIFORMS.tfShadowRot;
		shader.uniforms.tfShadowFade = TF_SHADOW_UNIFORMS.tfShadowFade;
		shader.uniforms.tfShadowSoft = state.soft;
		const parsTag = '#include <shadowmap_pars_fragment>';
		const beginTag = '#include <lights_fragment_begin>';
		if (shader.fragmentShader.indexOf(parsTag) === -1 || shader.fragmentShader.indexOf(beginTag) === -1) {
			if (packed) shader.fragmentShader = shader.fragmentShader.replace(parsTag, _tfSunLayoutChunk(state.total));
			console.warn('ThreeForge: sun shadow patch — чанки не найдены, материал останется на встроенном пути');
			return;
		}
		let beginChunk = ShaderChunk.lights_fragment_begin;
		const callSrc = 'getSunShadow( sunShadowMap[ i ], sunLightShadow, UNROLLED_LOOP_INDEX )';
		if (beginChunk.indexOf(callSrc) === -1) {
			if (packed) shader.fragmentShader = shader.fragmentShader.replace(parsTag, _tfSunLayoutChunk(state.total));
			return;
		}
		beginChunk = beginChunk.replace(callSrc, 'tfGetSunShadow( sunShadowMap[ UNROLLED_LOOP_INDEX ], sunLightShadow, UNROLLED_LOOP_INDEX )');
		if (q.fadeAllLights === true) {
			const wrapped = tfWrapShadowCallsWithFade(beginChunk);
			if (wrapped !== null) beginChunk = wrapped;
		}
		const pars = packed ? _tfSunLayoutChunk(state.total) : parsTag;
		shader.fragmentShader = shader.fragmentShader
			.replace(parsTag, pars + '\n' + tfGetShadowSource(q, packed))
			.replace(beginTag, beginChunk);
	});
	return material;
}

const _scSmooth = (a, b, x) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

const SunCycle = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.time = options.time !== undefined ? options.time : 10.0;
		this.hoursPerSecond = options.hoursPerSecond !== undefined ? options.hoursPerSecond : 0.1;
		this.autoAdvance = options.autoAdvance !== undefined ? options.autoAdvance : true;
		this.maxElevation = (options.maxElevationDeg !== undefined ? options.maxElevationDeg : 62) * (Math.PI / 180);
		this.sunDistance = options.sunDistance !== undefined ? options.sunDistance : 1000;
		this.sunIntensityMax = options.sunIntensityMax !== undefined ? options.sunIntensityMax : 3.3;
		this.hemiIntensityScale = Number.isFinite(options.hemiIntensityScale) ? Math.max(0, options.hemiIntensityScale) : 1;
		this.nightOptions = { enabled: false, strength: 1, ambientScale: 0.25, moonScale: 0.35,
			zenith: new Color(0x01030a), horizon: new Color(0x060d1b), sky: new Color(0x111d35), ground: new Color(0x03060d), moon: new Color(0x9cbfff) };
		if (options.night) {
			for (const key of Object.keys(this.nightOptions)) {
				if (options.night[key] === undefined) continue;
				if (this.nightOptions[key] && this.nightOptions[key].isColor) this.nightOptions[key].set(options.night[key]);
				else if (key === 'enabled') this.nightOptions[key] = options.night[key] === true;
				else if (Number.isFinite(options.night[key])) this.nightOptions[key] = Math.max(0, Math.min(1, options.night[key]));
			}
		}
		this.nightDarkness = 0;
		this.moonIntensityMax = options.moonIntensityMax !== undefined ? options.moonIntensityMax : 0.25;
		// v3.0: синодический лунный цикл (сутки). Визуально используется только
		// SkyDome (шаг 4.2) — здесь лишь вычисляем фазу, направление/свет луны
		// остаются прежними (обратная совместимость).
		this.moonPeriod = options.moonPeriod !== undefined ? options.moonPeriod : 29.53;
		if (!Number.isFinite(this.moonPeriod) || this.moonPeriod <= 0) {
			throw new Error('SunCycle: moonPeriod должен быть конечным положительным числом (сутки)');
		}
		this._moonPhaseOverride = null;
		if (options.moonPhase !== undefined && options.moonPhase !== null) {
			if (!Number.isFinite(options.moonPhase) || options.moonPhase < 0 || options.moonPhase > 1) {
				throw new Error('SunCycle: moonPhase должен быть числом в диапазоне [0, 1]');
			}
			this._moonPhaseOverride = options.moonPhase;
		}

		this.sun = options.sun || null;
		this.hemi = options.hemi || null;
		this.moon = options.moon || null;
		this.fogColor = options.fogColor || null;
		this.skyUniforms = options.skyUniforms || null;
		this.waterUniforms = options.waterUniforms || null;
		this.lights = options.lights !== undefined && options.lights !== null ? options.lights : null;
		this.shadowFadeOut = null;

		this.palette = {
			sunDeep: new Color(0xff5a2e),
			sunWarm: new Color(0xffb072),
			sunWhite: new Color(0xfff4e2),
			zenithDay: new Color(0x3f6fb5),
			zenithNight: new Color(0x05070f),
			horizonDay: new Color(0x9fc0dd),
			horizonNight: new Color(0x0c1220),
			sunset: new Color(0xff8a3d),
			hemiSkyDay: new Color(0xcfe4ff),
			hemiSkyNight: new Color(0x1c2a4a),
			groundDay: new Color(0x5c6442),
			groundNight: new Color(0x0b0f0c),
			moon: new Color(0xbcd0ff),
			waterTintNight: new Color(0x25364f)
		};

		this.sunDirection = new Vector3(0, 1, 0);
		this.moonDirection = new Vector3(0, -1, 0);
		this.sunColor = new Color(1, 1, 1);
		this.zenithColor = new Color();
		this.horizonColor = new Color();
		this.groundColor = new Color();
		this.elevation = 0;
		this.dayFactor = 0;
		this.nightFactor = 0;
		this.sunsetFactor = 0;
		this.sunIntensity = 0;
		this.hemiIntensity = 0;
		this.moonIntensity = 0;
		this.shadowFactor = 0;
		this.moonShadowFactor = 0;
		// 0/1 — новолуние, 0.5 — полнолуние. moonPhaseAngle — та же фаза в
		// радианах (moonPhase * 2π) для серпа/терминатора в SkyDome (шаг 4.2).
		this.moonPhase = 0;
		this.moonPhaseAngle = 0;
		this._moonElapsedDays = 0;
		this._white = new Color(1, 1, 1);

		this.update(0);
	}

	/** Частичная художественная палитра; Color-объекты сохраняют живые связи. */
	setPalette(values = {}) {
		for (const key of Object.keys(this.palette)) {
			if (values[key] !== undefined && values[key] !== null) this.palette[key].set(values[key]);
		}
		this.update(0);
		return this;
	}

	/** Нейтрально при enabled=false; сумерки плавно переходят в холодную ночь. */
	setNight(options = {}) {
		for (const key of Object.keys(this.nightOptions)) {
			if (options[key] === undefined) continue;
			if (this.nightOptions[key] && this.nightOptions[key].isColor) this.nightOptions[key].set(options[key]);
			else if (key === 'enabled') this.nightOptions[key] = options[key] === true;
			else if (Number.isFinite(options[key])) this.nightOptions[key] = Math.max(0, Math.min(1, options[key]));
		}
		this.update(0);
		return this;
	}

	setTime(hours) {
		if (!Number.isFinite(hours)) return this;
		this.time = ((hours % 24) + 24) % 24;
		this.update(0);
		return this;
	}

	get timeString() {
		const h = Math.floor(this.time);
		const m = Math.floor((this.time - h) * 60);
		return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
	}

	update(dt) {
		if (this.autoAdvance === true && dt > 0 && Number.isFinite(dt)) {
			const advancedHours = dt * this.hoursPerSecond;
			this.time = (this.time + advancedHours) % 24;
			this._moonElapsedDays += advancedHours / 24;
		}
		if (!Number.isFinite(this.time)) this.time = 0;
		this._computeMoonPhase();
		this._compute();
		this._apply();
		if (this._listeners !== undefined && this._listeners.update !== undefined) {
			this.dispatchEvent({
				type: 'update', time: this.time, dayFactor: this.dayFactor,
				nightFactor: this.nightFactor, sunsetFactor: this.sunsetFactor,
				sunIntensity: this.sunIntensity, elevation: this.elevation
			});
		}
		return this;
	}

	/** Привязать LightManager (часть 1.6): dayFactor будет синхронизироваться. */
	bindLightManager(lights) {
		this.lights = lights !== undefined && lights !== null ? lights : null;
		if (this.lights !== null && typeof this.lights.setDayFactor === 'function') {
			this.lights.setDayFactor(this.dayFactor);
		}
		return this;
	}

	_computeMoonPhase() {
		let phase;
		if (this._moonPhaseOverride !== null) {
			phase = this._moonPhaseOverride;
		} else {
			// Внутреннее время цикла в сутках; не зависит от this.time (часы
			// суток), чтобы фаза проходила полный синодический период.
			const day = ((this._moonElapsedDays % this.moonPeriod) + this.moonPeriod) % this.moonPeriod;
			phase = day / this.moonPeriod;
		}
		if (!Number.isFinite(phase) || phase < 0 || phase > 1) {
			console.warn('SunCycle: некорректная moonPhase (' + phase + '), сброс в 0');
			phase = 0;
		}
		this.moonPhase = phase;
		this.moonPhaseAngle = phase * Math.PI * 2;
		return this;
	}

	_compute() {
		const t = this.time;
		const elev = Math.sin(((t - 6) / 12) * Math.PI) * this.maxElevation;
		const azim = ((t - 6) / 12) * Math.PI - Math.PI / 2;
		this.elevation = elev;
		const ce = Math.cos(elev), se = Math.sin(elev);
		this.sunDirection.set(ce * Math.cos(azim), se, ce * Math.sin(azim));
		this.moonDirection.copy(this.sunDirection).negate();

		this.dayFactor = _scSmooth(-0.05, 0.22, se);
		this.nightFactor = 1 - _scSmooth(-0.14, -0.03, se);
		this.sunsetFactor = Math.exp(-Math.pow((se - 0.03) / 0.11, 2));

		const P = this.palette;
		this.sunColor.copy(P.sunDeep)
			.lerp(P.sunWarm, _scSmooth(-0.02, 0.18, se))
			.lerp(P.sunWhite, _scSmooth(0.12, 0.5, se));
		this.sunIntensity = this.sunIntensityMax * _scSmooth(-0.06, 0.16, se);

		this.zenithColor.copy(P.zenithNight).lerp(P.zenithDay, this.dayFactor);
		this.horizonColor.copy(P.horizonNight).lerp(P.horizonDay, Math.pow(this.dayFactor, 0.8));
		this.horizonColor.lerp(P.sunset, this.sunsetFactor * 0.6);
		this.groundColor.copy(P.groundNight).lerp(P.groundDay, this.dayFactor);

		this.hemiIntensity = (0.14 + 0.95 * this.dayFactor + 0.15 * this.sunsetFactor) * this.hemiIntensityScale;
		this.moonIntensity = this.moonIntensityMax * this.nightFactor;
		const N = this.nightOptions;
		this.nightDarkness = N.enabled ? (1 - _scSmooth(-0.6, -0.18, se)) * N.strength : 0;
		this.zenithColor.lerp(N.zenith, this.nightDarkness);
		this.horizonColor.lerp(N.horizon, this.nightDarkness);
		this.groundColor.lerp(N.ground, this.nightDarkness);
		this.hemiIntensity *= 1 + (N.ambientScale - 1) * this.nightDarkness;
		this.moonIntensity *= 1 + (N.moonScale - 1) * this.nightDarkness;

		// v2.7: множитель теней солнца/луны. ПЛАВНЫЙ (вместо прежнего порога
		// sunIntensity > 0.05): тени растворяются у горизонта вместе со светом —
		// ночью застывшая карта заката больше не сэмплируется (shadow.intensity
		// → 0), а на рассвете не «включается» скачком.
		this.shadowFactor = _scSmooth(-0.02, 0.1, se);
		this.moonShadowFactor = _scSmooth(-0.02, 0.1, -se);
	}

	_apply() {
		const sun = this.sun;
		if (sun !== null) {
			sun.position.copy(this.sunDirection).multiplyScalar(this.sunDistance);
			sun.color.copy(this.sunColor);
			sun.intensity = this.sunIntensity;
			if (sun.shadow !== undefined && sun.shadow !== null) {
				// v2.7: интенсивность теней следует за высотой солнца (0 ночью —
				// застывшая карта заката НЕ сэмплируется; рассвет/закат без щелчка).
				const intensity = sun.castShadow === true ? this.shadowFactor : 0;
				const active = intensity > 0.002;
				sun.shadow.intensity = intensity;
				if (active && sun.shadow.autoUpdate === false) sun.shadow.needsUpdate = true;
				sun.shadow.autoUpdate = active;
			}
		}
		if (this.hemi !== null) {
			this.hemi.color.copy(this.palette.hemiSkyNight).lerp(this.palette.hemiSkyDay, this.dayFactor);
			this.hemi.color.lerp(this.nightOptions.sky, this.nightDarkness);
			this.hemi.groundColor.copy(this.groundColor);
			this.hemi.intensity = this.hemiIntensity;
		}
		if (this.moon !== null) {
			this.moon.position.copy(this.moonDirection).multiplyScalar(this.sunDistance);
			this.moon.color.copy(this.palette.moon).lerp(this.nightOptions.moon, this.nightDarkness);
			this.moon.intensity = this.moonIntensity;
			// v2.7: лунные тени (если rig включил moon.castShadow): карта
			// обновляется только когда луна реально светит; днём проход теней
			// луны не рендерится (экономия 1 shadow map), состав источников
			// не меняется — без рекомпиляции программ.
			const moon = this.moon;
			if (moon.castShadow === true && moon.shadow !== undefined && moon.shadow !== null) {
				moon.shadow.intensity = this.moonShadowFactor;
				const on = this.moonIntensity > 0.01 && this.moonShadowFactor > 0.002;
				if (on && moon.shadow.autoUpdate === false) moon.shadow.needsUpdate = true;
				moon.shadow.autoUpdate = on;
			}
		}
		if (this.fogColor !== null) this.fogColor.copy(this.horizonColor);

		const sky = this.skyUniforms;
		if (sky !== null) {
			sky.uZenith.value.copy(this.zenithColor);
			sky.uHorizon.value.copy(this.horizonColor);
			sky.uSunColor.value.copy(this.sunColor);
			sky.uSunIntensity.value = this.sunIntensity;
			sky.uNightFactor.value = this.nightFactor;
			if (sky.uNightDarkness) sky.uNightDarkness.value = this.nightDarkness;
		}
		const water = this.waterUniforms;
		if (water !== null) {
			water.uSunColor.value.copy(this.sunColor);
			water.uSunIntensity.value = this.sunIntensity;
			const tint = Math.max(this.dayFactor, 0.3 * this.nightFactor);
			water.uTint.value.copy(this.palette.waterTintNight).lerp(this._white, tint);
			// v2.7: плавный фейд из shadow.intensity (раньше — булев autoUpdate):
			// блики воды гаснут/растут вместе с тенями на рассвете и закате
			let fade = (sun !== null && sun.shadow !== undefined && sun.shadow !== null && sun.shadow.intensity !== undefined)
				? Math.max(0, Math.min(1, sun.shadow.intensity)) : 0;
			if (this.shadowFadeOut !== null) fade *= this.shadowFadeOut();
			water.uShadowFade.value = fade;
		}
		const lm = this.lights;
		if (lm !== null && typeof lm.setDayFactor === 'function') lm.setDayFactor(this.dayFactor);
	}
};

const TF_LIGHT_TAU = Math.PI * 2;

const LIGHT_FLICKER = {
	none: null,
	pulse: { kind: 'pulse', speed: 1.2, amount: 0.22 },
	breath: { kind: 'pulse', speed: 0.35, amount: 0.45 },
	candle: { kind: 'noise', speed: 5.5, amount: 0.3, octaves: 2 },
	torch: { kind: 'noise', speed: 3.1, amount: 0.45, octaves: 3 },
	fire: { kind: 'noise', speed: 7.5, amount: 0.7, octaves: 3 },
	tv: { kind: 'noise', speed: 21.0, amount: 0.5, octaves: 2 },
	fluorescent: { kind: 'stutter', speed: 9.0, amount: 0.85, duty: 0.07, octaves: 1 },
	broken: { kind: 'stutter', speed: 4.0, amount: 1.0, duty: 0.22, octaves: 2 },
	strobe: { kind: 'strobe', speed: 5.0, amount: 1.0, duty: 0.12 },
	beacon: { kind: 'strobe', speed: 0.8, amount: 1.0, duty: 0.08 }
};

const _lfHash1 = (n) => {
	const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
	return s - Math.floor(s);
};
const _lfNoise1 = (x) => {
	const i = Math.floor(x);
	const f = x - i;
	const u = f * f * (3 - 2 * f);
	return _lfHash1(i) * (1 - u) + _lfHash1(i + 1) * u;
};

function tfFlickerValue(f, t, phase = 0) {
	if (f === null || f === undefined) return 1;
	const p = phase !== undefined ? phase : 0;
	switch (f.kind) {
		case 'pulse':
			return 1 + (f.amount || 0) * Math.sin(TF_LIGHT_TAU * ((t * (f.speed || 1)) + p));
		case 'strobe': {
			const s = (t * (f.speed || 1) + p) % 1;
			return s < (f.duty !== undefined ? f.duty : 0.1) ? 1 : 1 - (f.amount !== undefined ? f.amount : 1);
		}
		case 'stutter': {
			const n = _lfNoise1(t * (f.speed || 5) + p * 13.7);
			const drop = n < (f.duty !== undefined ? f.duty : 0.1) ? 1 - (f.amount !== undefined ? f.amount : 1) : 1;
			const jitter = 1 - 0.3 * (f.amount || 0) * (_lfNoise1(t * (f.speed || 5) * 3.3 + p) - 0.5);
			return drop * jitter;
		}
		case 'noise':
		default: {
			const oct = f.octaves !== undefined ? f.octaves : 2;
			let v = 0, amp = 1, tot = 0, fr = f.speed || 4;
			for (let o = 0; o < oct; o++) {
				v += amp * _lfNoise1(t * fr + p * 7.13 + o * 5.71);
				tot += amp; amp *= 0.5; fr *= 2.17;
			}
			v = tot > 0 ? v / tot : 0.5;
			return 1 + (f.amount || 0) * (v * 2 - 1);
		}
	}
}

const TFPointLightShadow = class extends LightShadow {
	constructor() {
		super(new PerspectiveCamera(90, 1, 0.5, 500));
		this.isPointLightShadow = true;
	}
};

const PointLight = class extends Light {
	constructor(color, intensity, distance = 0, decay = 2, options = {}) {
		super(color, intensity);
		this.isPointLight = true;
		this.type = 'PointLight';
		this.distance = distance;
		this.decay = decay;
		this.shadow = new TFPointLightShadow();
		const ms = options.shadowMapSize !== undefined ? options.shadowMapSize : 512;
		this.shadow.mapSize.set(ms, ms);
		this.shadow.bias = options.shadowBias !== undefined ? options.shadowBias : 0.005;
		this.shadow.normalBias = options.shadowNormalBias !== undefined ? options.shadowNormalBias : 0.02;
		this.shadow.radius = options.shadowRadius !== undefined ? options.shadowRadius : 2;
		if (options.shadowNear !== undefined) this.shadow.camera.near = options.shadowNear;
		if (options.shadowFar !== undefined) this.shadow.camera.far = options.shadowFar;
		if (options.castShadow === true) this.castShadow = true;
		this.priority = options.priority !== undefined ? options.priority : 1;
	}

	/** Световой поток в люменах (изотропный источник: lm = 4π·cd). */
	get power() { return this.intensity * 4 * Math.PI; }
	set power(p) { this.intensity = p / (4 * Math.PI); }

	/**
	 * Включить куб-тени и настроить качество.
	 * @param {number} [mapSize=512] Размер грани куб-карты (256/512/1024).
	 * @param {{near?:number, far?:number, bias?:number, normalBias?:number, radius?:number}} [o]
	 */
	enableShadow(mapSize = 512, o = {}) {
		this.castShadow = true;
		if (this.shadow.mapSize.x !== mapSize || this.shadow.mapSize.y !== mapSize) {
			this.shadow.mapSize.set(mapSize, mapSize);
			if (this.shadow.map !== null && this.shadow.map !== undefined) {
				this.shadow.map.dispose();
				this.shadow.map = null;
			}
		}
		if (o.near !== undefined) this.shadow.camera.near = o.near;
		if (o.far !== undefined) this.shadow.camera.far = o.far;
		if (o.bias !== undefined) this.shadow.bias = o.bias;
		if (o.normalBias !== undefined) this.shadow.normalBias = o.normalBias;
		if (o.radius !== undefined) this.shadow.radius = o.radius;
		this.shadow.needsUpdate = true;
		return this;
	}

	disableShadow() {
		this.castShadow = false;
		this.shadow.autoUpdate = false;
		this.shadow.needsUpdate = false;
		return this;
	}

	dispose() {
		if (typeof super.dispose === 'function') super.dispose();
		if (this.shadow !== null && this.shadow !== undefined) this.shadow.dispose();
	}

	copy(source, recursive) {
		super.copy(source, recursive);
		this.distance = source.distance;
		this.decay = source.decay;
		this.castShadow = source.castShadow;
		this.priority = source.priority !== undefined ? source.priority : 1;
		if (source.shadow !== undefined && source.shadow !== null) this.shadow = source.shadow.clone();
		return this;
	}

	toJSON(meta) {
		const data = super.toJSON(meta);
		data.object.distance = this.distance;
		data.object.decay = this.decay;
		data.object.castShadow = this.castShadow;
		if (this.shadow !== undefined && this.shadow !== null) data.object.shadow = this.shadow.toJSON();
		return data;
	}
};

const _dlBox = new Box3();
const _dlV1 = new Vector3();
const _dlV2 = new Vector3();
const _dlV3 = new Vector3();
const _dlRight = new Vector3();
const _dlUp = new Vector3();
const _dlBack = new Vector3();
const _dlCorner = new Vector3();

const DirectionalLight = class extends ThreeDirectionalLight {
	constructor(color, intensity, options = {}) {
		super(color, intensity);
		this.isTFDirectionalLight = true;
		const ms = options.shadowMapSize !== undefined ? options.shadowMapSize : 1024;
		this.shadow.mapSize.set(ms, ms);
		this.shadow.bias = options.shadowBias !== undefined ? options.shadowBias : -0.0005;
		this.shadow.normalBias = options.shadowNormalBias !== undefined ? options.shadowNormalBias : 0.02;
		this.shadow.radius = options.shadowRadius !== undefined ? options.shadowRadius : 1.5;
		if (options.range !== undefined) this.setShadowRange(0.5, options.range);
		if (options.castShadow === true) this.castShadow = true;
	}

	/** near/far теневой орто-камеры (диапазон кастеров вдоль направления). */
	setShadowRange(near, far) {
		this.shadow.camera.near = near;
		this.shadow.camera.far = far;
		this.shadow.camera.updateProjectionMatrix();
		return this;
	}

	/**
	 * Подогнать теневой орто-фрустум под объект (или Box3) и обновить матрицы.
	 *
	 * @param {THREE.Object3D|THREE.Box3} target Что накрывать тенями.
	 * @param {{padding?:number, snap?:boolean, casterMargin?:number}} [o]
	 *   padding — запас в мировых единицах по периметру;
	 *   snap — снап положения света на тексельную сетку (анти-мерцание);
	 *   casterMargin — запас по near/far для кастеров ВНЕ target.
	 * @returns {this}
	 */
	fitShadowCamera(target, o = {}) {
		if (target === undefined || target === null) return this;
		const box = target.isBox3 === true ? target : _dlBox.setFromObject(target);
		if (box.isEmpty()) return this;
		const padding = o.padding !== undefined ? o.padding : 0.5;
		const snap = o.snap !== false;
		const margin = o.casterMargin !== undefined ? o.casterMargin : 0;

		this.updateMatrixWorld(true);
		this.target.updateMatrixWorld(true);
		const shadow = this.shadow;
		shadow.updateMatrices(this);
		const cam = shadow.camera;

		const e = cam.matrixWorld.elements;
		_dlRight.set(e[0], e[1], e[2]);
		_dlUp.set(e[4], e[5], e[6]);
		_dlBack.set(e[8], e[9], e[10]);

		box.getCenter(_dlV1);
		let radius = 0;
		for (let i = 0; i < 8; i++) {
			_dlCorner.set(
				(i & 1) ? box.max.x : box.min.x,
				(i & 2) ? box.max.y : box.min.y,
				(i & 4) ? box.max.z : box.min.z
			);
			radius = Math.max(radius, _dlCorner.distanceTo(_dlV1));
		}
		radius += padding;

		const texel = radius * 2 / Math.max(1, shadow.mapSize.x);
		if (snap && texel > 0) {
			const cx = _dlV1.dot(_dlRight);
			const cy = _dlV1.dot(_dlUp);
			const sx = Math.round(cx / texel) * texel - cx;
			const sy = Math.round(cy / texel) * texel - cy;
			this.position.addScaledVector(_dlRight, sx).addScaledVector(_dlUp, sy);
			this.target.position.addScaledVector(_dlRight, sx).addScaledVector(_dlUp, sy);
			this.updateMatrixWorld(true);
			this.target.updateMatrixWorld(true);
			shadow.updateMatrices(this);
		}

		cam.left = -radius;
		cam.right = radius;
		cam.top = radius;
		cam.bottom = -radius;
		const depth = box.max.distanceTo(box.min) * 0.5 + radius;
		_dlV3.copy(this.target.position).sub(this.position);
		const axisLen = _dlV3.length();
		if (axisLen > 1e-6) _dlV3.multiplyScalar(1 / axisLen);
		else _dlV3.set(0, -1, 0);
		const distC = _dlV2.copy(_dlV1).sub(this.position).dot(_dlV3);
		cam.near = Math.max(0.01, Math.min(cam.near !== undefined ? cam.near : 0.5, distC - radius));
		cam.far = Math.max(cam.near + 1e-3, Math.max(depth * 2 + margin + radius, distC + radius + margin));
		cam.updateProjectionMatrix();
		shadow.updateMatrices(this);
		return this;
	}

	/**
	 * Держать свет и его цель привязанными к камере (бесконечный мир) и
	 * накрывать тенями сферу радиуса range вокруг точки интереса.
	 *
	 * @param {THREE.Camera} camera
	 * @param {{range?:number, distance?:number, focus?:THREE.Vector3|THREE.Object3D, snap?:boolean}} [o]
	 */
	followCamera(camera, o = {}) {
		if (camera === undefined || camera === null) return this;
		const range = o.range !== undefined ? o.range : 60;
		const dist = o.distance !== undefined ? o.distance : range * 2.5;
		camera.updateMatrixWorld(true);
		let focus;
		if (o.focus === undefined || o.focus === null) {
			focus = _dlV2.setFromMatrixPosition(camera.matrixWorld);
		} else if (o.focus.isObject3D === true) {
			o.focus.updateMatrixWorld(true);
			focus = _dlV2.setFromMatrixPosition(o.focus.matrixWorld);
		} else {
			focus = _dlV2.copy(o.focus);
		}
		_dlV1.copy(this.position).sub(this.target.position);
		if (_dlV1.lengthSq() < 1e-9) _dlV1.set(0, 1, 0);
		_dlV1.normalize().multiplyScalar(dist);
		this.target.position.copy(focus);
		this.position.copy(focus).add(_dlV1);
		this.target.updateMatrixWorld(true);
		this.updateMatrixWorld(true);
		const shadow = this.shadow;
		const cam = shadow.camera;
		const texel = range * 2 / Math.max(1, shadow.mapSize.x);
		if (o.snap !== false && texel > 0) {
			shadow.updateMatrices(this);
			const e = cam.matrixWorld.elements;
			_dlRight.set(e[0], e[1], e[2]);
			_dlUp.set(e[4], e[5], e[6]);
			const cx = focus.dot(_dlRight), cy = focus.dot(_dlUp);
			this.position.addScaledVector(_dlRight, Math.round(cx / texel) * texel - cx);
			this.position.addScaledVector(_dlUp, Math.round(cy / texel) * texel - cy);
			this.target.position.copy(this.position).sub(_dlV3.copy(_dlV1));
			this.target.updateMatrixWorld(true);
			this.updateMatrixWorld(true);
		}
		cam.left = -range; cam.right = range; cam.top = range; cam.bottom = -range;
		cam.near = Math.max(0.01, dist - range * 2);
		cam.far = dist + range * 2;
		cam.updateProjectionMatrix();
		shadow.updateMatrices(this);
		return this;
	}

	/** Направить свет на объект/точку (position остаётся, крутится target). */
	aimAt(target) {
		if (target === undefined || target === null) return this;
		if (target.isObject3D === true) {
			target.updateMatrixWorld(true);
			this.target.position.setFromMatrixPosition(target.matrixWorld);
		} else if (target.isVector3 === true) {
			this.target.position.copy(target);
		}
		this.target.updateMatrixWorld(true);
		return this;
	}

	copy(source, recursive) {
		Light.prototype.copy.call(this, source, recursive);
		this.target = source.target.clone();
		this.shadow = source.shadow.clone();
		this.isTFDirectionalLight = source.isTFDirectionalLight === true;
		return this;
	}
};

const SpotLight = class extends ThreeSpotLight {
	constructor(color, intensity, distance = 0, angle = Math.PI / 6, penumbra = 0, decay = 2, options = {}) {
		super(color, intensity, distance, angle, penumbra, decay);
		this.isTFSpotLight = true;
		const ms = options.shadowMapSize !== undefined ? options.shadowMapSize : 1024;
		this.shadow.mapSize.set(ms, ms);
		this.shadow.bias = options.shadowBias !== undefined ? options.shadowBias : -0.0005;
		this.shadow.normalBias = options.shadowNormalBias !== undefined ? options.shadowNormalBias : 0.02;
		this.shadow.radius = options.shadowRadius !== undefined ? options.shadowRadius : 1.5;
		this.shadow.focus = options.shadowFocus !== undefined ? options.shadowFocus : 1;
		this.priority = options.priority !== undefined ? options.priority : 1;
		if (options.castShadow === true) this.castShadow = true;
		if (options.target !== undefined && options.target !== null) this.aimAt(options.target);
	}

	get power() { return this.intensity * Math.PI; }
	set power(p) { this.intensity = p / Math.PI; }

	/** Угол конуса в ГРАДУСАХ + penumbra [0..1] (мягкость кромки). */
	setCone(angleDeg, penumbra) {
		if (angleDeg !== undefined) this.angle = Math.max(1e-4, Math.min(Math.PI / 2 - 1e-4, angleDeg * Math.PI / 180));
		if (penumbra !== undefined) this.penumbra = Math.max(0, Math.min(1, penumbra));
		return this;
	}

	aimAt(target) {
		if (target === undefined || target === null) return this;
		if (target.isObject3D === true) {
			target.updateMatrixWorld(true);
			this.target.position.setFromMatrixPosition(target.matrixWorld);
		} else if (target.isVector3 === true) {
			this.target.position.copy(target);
		}
		this.target.updateMatrixWorld(true);
		return this;
	}

	/**
	 * Настроить near/far теневой камеры под текущий конус.
	 * @param {number} [near=0.5]
	 * @param {number} [far] По умолчанию this.distance (или 100, если 0).
	 */
	fitShadowCamera(near = 0.5, far) {
		const f = far !== undefined ? far : (this.distance > 0 ? this.distance : 100);
		this.shadow.camera.near = Math.max(0.01, near);
		this.shadow.camera.far = Math.max(this.shadow.camera.near + 1e-3, f);
		this.shadow.camera.fov = Math.max(1e-3, this.angle * 2 * 180 / Math.PI);
		this.shadow.camera.updateProjectionMatrix();
		this.shadow.updateMatrices(this);
		return this;
	}

	copy(source, recursive) {
		super.copy(source, recursive);
		this.isTFSpotLight = source.isTFSpotLight === true;
		this.priority = source.priority !== undefined ? source.priority : 1;
		return this;
	}
};

function createLightRig(options = {}) {
	const scene = options.scene !== undefined && options.scene !== null ? options.scene : null;
	const group = options.group !== undefined && options.group !== null ? options.group : new Group();
	group.name = options.name !== undefined ? options.name : 'tfLightRig';

	const sun = options.sun !== undefined && options.sun !== null
		? options.sun
		: new SunLight(options.sunColor !== undefined ? options.sunColor : 0xfff4e2,
			options.sunIntensity !== undefined ? options.sunIntensity : 3.3);
	const hemi = options.hemi !== undefined && options.hemi !== null
		? options.hemi
		: new HemisphereLight(0xcfe4ff, 0x5c6442, 0.6);
	const moon = options.moon !== undefined && options.moon !== null
		? options.moon
		: new DirectionalLight(options.moonColor !== undefined ? options.moonColor : 0xbcd0ff, 0);

	if (options.sunShadow !== false) {
		sun.castShadow = true;
		const ms = options.sunShadowMapSize !== undefined ? options.sunShadowMapSize : 1024;
		sun.shadow.mapSize.set(ms, ms);
		sun.shadow.bias = options.sunShadowBias !== undefined ? options.sunShadowBias : -0.0004;
		sun.shadow.normalBias = options.sunShadowNormalBias !== undefined ? options.sunShadowNormalBias : 0.03;
		sun.shadow.radius = options.sunShadowRadius !== undefined ? options.sunShadowRadius : 1.6;
		sun.shadow.camera.near = options.shadowNear !== undefined ? options.shadowNear : 0.5;
		sun.shadow.camera.far = options.shadowFar !== undefined ? options.shadowFar : 260;
	}
	// v2.7: лунные тени (опция moonShadow). castShadow включается СРАЗУ —
	// состав источников (NUM_DIR_LIGHT_SHADOWS) не меняется в рантайме, поэтому
	// рекомпиляции программ при восходе/заходе луны нет; ночью SunCycle сам
	// включает autoUpdate, днём проход теней луны не рендерится.
	let moonShadowCfg = null;
	if (options.moonShadow === true || (options.moonShadow !== null && typeof options.moonShadow === 'object' && options.moonShadow !== undefined)) {
		const mo = options.moonShadow === true ? {} : options.moonShadow;
		moon.castShadow = true;
		const mms = mo.mapSize !== undefined ? mo.mapSize : 1024;
		moon.shadow.mapSize.set(mms, mms);
		moon.shadow.bias = mo.bias !== undefined ? mo.bias : -0.0004;
		moon.shadow.normalBias = mo.normalBias !== undefined ? mo.normalBias : 0.03;
		moon.shadow.radius = mo.radius !== undefined ? mo.radius : 1.6;
		moon.shadow.intensity = 0;
		moon.shadow.autoUpdate = false;
		// D2 (v2.9): карта луны обязана существовать с ПЕРВОГО кадра, даже днём:
		// castShadow=true держит NUM_DIR_LIGHT_SHADOWS>0 (sampler2DShadow в PCF),
		// а при shadow.map === null three биндит плейсхолдер без COMPARE_MODE →
		// GL INVALID_OPERATION (1282) → ВСЕ draw-pass'ы материалов с тенями
		// отбрасывались днём (кадр = одно небо). Однократный рендер карты на
		// первом кадре (needsUpdate) чинит сэмплер; вклад тени днём = 0
		// (shadow.intensity = 0), стоимость — один shadow-pass при старте.
		moon.shadow.needsUpdate = true;
		moonShadowCfg = {
			range: mo.range !== undefined ? mo.range : 60,
			distance: mo.distance !== undefined ? mo.distance : undefined
		};
	} else {
		moon.castShadow = false;
	}
	if (moon.target !== undefined && moon.target !== null) {
		group.add(moon.target);
		moon.target.position.set(0, 0, 0);
	}

	group.add(sun, hemi, moon);
	if (scene !== null) {
		scene.add(group);
		if (sun.isSunLight) _tfTrackSunScene(sun);
	}

	const cycle = options.cycle !== undefined && options.cycle !== null
		? options.cycle
		: new SunCycle(Object.assign({
			sun, hemi, moon,
			fogColor: options.fogColor !== undefined ? options.fogColor : null,
			skyUniforms: options.skyUniforms !== undefined ? options.skyUniforms : null,
			waterUniforms: options.waterUniforms !== undefined ? options.waterUniforms : null,
			time: options.time,
			hoursPerSecond: options.hoursPerSecond,
			autoAdvance: options.autoAdvance,
			sunIntensityMax: options.sunIntensity,
			moonIntensityMax: options.moonIntensity,
			maxElevationDeg: options.maxElevationDeg,
			sunDistance: options.sunDistance
		}, options.cycleOptions || {}));
	cycle.sun = sun; cycle.hemi = hemi; cycle.moon = moon;

	let shadowCamera = options.camera !== undefined && options.camera !== null ? options.camera : null;

	return {
		group, sun, hemi, moon, cycle,
		setTime(hours) { cycle.setTime(hours); return this; },
		/**
		 * Привязать камеру для лунных теней (опция moonShadow): орто-фрустум
		 * луны каждый кадр следует за камерой (followCamera + тексельный снап).
		 */
		bindShadowCamera(camera) { shadowCamera = camera !== undefined && camera !== null ? camera : null; return this; },
		update(dt) {
			cycle.update(dt);
			if (moonShadowCfg !== null && shadowCamera !== null && moon.castShadow === true &&
				cycle.moonIntensity > 0.01) {
				// cycle выставил moon.position = moonDirection * sunDistance (от
				// МИРОВОГО нуля); для followCamera на мгновение возвращаем target
				// в ноль — направление света сохранится, а база переедет к камере.
				if (moon.target !== undefined && moon.target !== null) moon.target.position.set(0, 0, 0);
				moon.followCamera(shadowCamera, {
					range: moonShadowCfg.range, distance: moonShadowCfg.distance
				});
			}
			return this;
		},
		dispose() {
			group.remove(sun, hemi, moon);
			if (moon.target !== undefined && moon.target !== null) group.remove(moon.target);
			if (group.parent !== null && group.parent !== undefined) group.parent.remove(group);
			if (sun.dispose !== undefined) sun.dispose();
			if (moon.dispose !== undefined) moon.dispose();
			if (hemi.dispose !== undefined) hemi.dispose();
		}
	};
}

const _lmRankCompare = (a, b) => {
	if (a.pin !== b.pin) return a.pin ? -1 : 1;
	return b.score - a.score;
};
const _lmCamPos = new Vector3();
const _lmSphere = new Sphere();

const _lmSlotRank = (a, b) => a.active !== b.active ? (a.active ? -1 : 1) : _lmRankCompare(a, b);
const _lmOldestRequest = (a, b) => a.waitSince - b.waitSince;

// Индекс нужен только там, где карта может пережить кадр без перерисовки.
// После подключения обходим лишь добавленные/удалённые ветки, а не всю сцену.
class LightShadowCasters {
	constructor(scene, slots) {
		this.slots = slots;
		this.casters = new Map();
		const added = event => event.child.traverse(attach);
		const removed = event => event.child.traverse(detach);
		const attach = object => {
			object.addEventListener('childadded', added);
			object.addEventListener('childremoved', removed);
			this.track(object);
		};
		const detach = object => {
			object.removeEventListener('childadded', added);
			object.removeEventListener('childremoved', removed);
			const state = this.casters.get(object);
			if (state?.visible) this.dirty(state.bounds);
			this.casters.delete(object);
		};
		scene.traverse(attach);
		this.dispose = () => scene.traverse(detach);
	}

	track(object) {
		if (!object.castShadow || !(object.isMesh || object.isLine || object.isPoints)) return;
		if (!this.casters.has(object)) this.casters.set(object, {
			object, visible: false, matrix: new Matrix4(), bounds: new Sphere()
		});
	}

	dirty(bounds) {
		for (let i = 0; i < this.slots.length; i++) {
			const slot = this.slots[i];
			const light = slot.light;
			const radius = bounds.radius + light.distance;
			if (bounds.center.distanceToSquared(light.position) <= radius * radius) slot.owner = null;
		}
	}

	update(layers) {
		for (const state of this.casters.values()) {
			const object = state.object;
			let visible = object.castShadow && (object.layers.mask & layers) !== 0 && object.material.visible !== false;
			for (let p = object; visible && p !== null; p = p.parent) visible = p.visible;
			if (!visible) {
				if (state.visible) this.dirty(state.bounds);
				state.visible = false;
				continue;
			}
			object.updateWorldMatrix(true, false, true);
			const geometry = object.geometry;
			const version = geometry.attributes.position?.version;
			const instances = object.instanceMatrix?.version;
			if (state.visible && state.matrix.equals(object.matrixWorld) && state.geometry === geometry &&
				state.version === version && state.instances === instances && state.count === object.count) continue;

			// Старый объём тоже важен: объект мог выйти из радиуса источника.
			if (state.visible) this.dirty(state.bounds);
			const source = object.boundingSphere !== undefined ? object : geometry;
			if (source.boundingSphere === null) source.computeBoundingSphere();
			state.bounds.copy(source.boundingSphere).applyMatrix4(object.matrixWorld);
			this.dirty(state.bounds);
			state.matrix.copy(object.matrixWorld);
			state.visible = true;
			state.geometry = geometry;
			state.version = version;
			state.instances = instances;
			state.count = object.count;
		}
	}
}

const LightManager = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.scene = options.scene !== undefined && options.scene !== null ? options.scene : null;
		this.camera = options.camera !== undefined && options.camera !== null ? options.camera : null;
		this.maxPointLights = options.maxPointLights !== undefined ? options.maxPointLights : 6;
		this.maxSpotLights = options.maxSpotLights !== undefined ? options.maxSpotLights : 3;
		this.pointShadowSlots = Math.min(this.maxPointLights,
			options.pointShadowSlots !== undefined ? options.pointShadowSlots : 1);
		this.spotShadowSlots = Math.min(this.maxSpotLights,
			options.spotShadowSlots !== undefined ? options.spotShadowSlots : 1);
		// v2.7: бюджет обновлений теневых карт (макс. рендеров shadow map на
		// кадр; 0 = без лимита) и частота по умолчанию (Гц; 0 = каждый кадр).
		this.shadowBudget = Math.max(0, options.shadowBudget !== undefined ? options.shadowBudget | 0 : 0);
		this.defaultShadowRate = Math.max(0, options.shadowRate !== undefined ? Number(options.shadowRate) || 0 : 0);
		this.fadeReserve = options.fadeReserve !== undefined ? options.fadeReserve : 2;
		this.fadeTime = Math.max(1e-3, options.fadeTime !== undefined ? options.fadeTime : 0.25);
		this.hysteresis = options.hysteresis !== undefined ? options.hysteresis : 0.2;
		this.defaultRange = options.defaultRange !== undefined ? options.defaultRange : 24;
		this.globalIntensity = options.globalIntensity !== undefined ? options.globalIntensity : 1;
		this.dayFactor = 0;
		this.enabled = options.enabled !== false;
		this.profile = options.profile === true;
		this.time = 0;
		this._frame = 0;
		this.entries = [];
		this.stats = { pointActive: 0, spotActive: 0, pointSlots: 0, spotSlots: 0, shadowUpdates: 0,
			shadowInitializations: 0, shadowPending: 0, shadowWaitFrames: 0, ms: 0, culled: 0 };
		this._pointSlots = [];
		this._spotSlots = [];
		this._shadowSlots = [];
		this._casters = null;
		this._casterFrame = -1;
		this._shadowQueue = [];
		this._frustum = new Frustum();
		this._pv = new Matrix4();
		this._hasFrustum = false;
		this._sorted = [];
		this._candidates = [];
		this._warned = { oversubscribed: false };
		this._slotsBuilt = false;
		this._slotOptions = Object.assign({}, options);
		if (this.scene !== null) this._buildSlots();
	}

	/**
	 * Изменить бюджет источников «на лету» (смена уровня графики, настройка).
	 *
	 * Пул слотов пересоздаётся: число источников в сцене изменится, поэтому
	 * three ОДИН раз перекомпилирует программы с новым NUM_POINT_LIGHTS /
	 * NUM_SPOT_LIGHTS / NUM_*_SHADOWS. Это дорогая операция — зовите её на
	 * паузе/загрузке, а НЕ каждый кадр.
	 *
	 * @param {number} [maxPoint] Активных точечных источников.
	 * @param {number} [maxSpot] Активных прожекторов.
	 * @param {{pointShadowSlots?:number, spotShadowSlots?:number,
	 *   pointShadowMapSize?:number, spotShadowMapSize?:number, shadowRate?:number, shadowBudget?:number}} [o]
	 * @returns {this}
	 */
	setBudget(maxPoint, maxSpot, o = {}) {
		const rebuild = maxPoint != null && maxPoint !== this.maxPointLights ||
			maxSpot != null && maxSpot !== this.maxSpotLights ||
			o.pointShadowSlots !== undefined && o.pointShadowSlots !== this.pointShadowSlots ||
			o.spotShadowSlots !== undefined && o.spotShadowSlots !== this.spotShadowSlots ||
			o.pointShadowMapSize !== undefined && o.pointShadowMapSize !== this._slotOptions.pointShadowMapSize ||
			o.spotShadowMapSize !== undefined && o.spotShadowMapSize !== this._slotOptions.spotShadowMapSize;
		if (maxPoint !== undefined && maxPoint !== null) {
			this.maxPointLights = Math.max(0, maxPoint | 0);
		}
		if (maxSpot !== undefined && maxSpot !== null) {
			this.maxSpotLights = Math.max(0, maxSpot | 0);
		}
		if (o.pointShadowSlots !== undefined) this.pointShadowSlots = Math.max(0, o.pointShadowSlots | 0);
		if (o.spotShadowSlots !== undefined) this.spotShadowSlots = Math.max(0, o.spotShadowSlots | 0);
		if (o.shadowBudget !== undefined) this.shadowBudget = Math.max(0, o.shadowBudget | 0);
		if (o.shadowRate !== undefined) {
			this.defaultShadowRate = Math.max(0, Number(o.shadowRate) || 0);
			for (let i = 0; i < this.entries.length; i++) {
				const e = this.entries[i];
				if (e._shadowRateExplicit !== true) e.shadowRate = this.defaultShadowRate;
			}
		}
		this.pointShadowSlots = Math.min(this.pointShadowSlots, this.maxPointLights);
		this.spotShadowSlots = Math.min(this.spotShadowSlots, this.maxSpotLights);
		Object.assign(this._slotOptions, o);
		if (!rebuild || this.scene === null) return this;
		this._disposeSlots();
		for (let i = 0; i < this.entries.length; i++) {
			this.entries[i].slot = -1;
			this.entries[i].blend = 0;
			this.entries[i].active = false;
		}
		this._warned.oversubscribed = false;
		return this._buildSlots();
	}

	/** Привязать сцену (пул слотов создаётся один раз). */
	setScene(scene) {
		if (this.scene === scene) return this;
		if (this.scene !== null && this._slotsBuilt === true) {
			this._disposeSlots();
			for (let i = 0; i < this.entries.length; i++) {
				this.entries[i].slot = -1;
				this.entries[i].blend = 0;
				this.entries[i].active = false;
			}
		}
		this.scene = scene !== undefined && scene !== null ? scene : null;
		if (this.scene !== null) this._buildSlots();
		return this;
	}

	_buildSlots() {
		if (this._slotsBuilt === true || this.scene === null) return this;
		this._slotsBuilt = true;
		const options = this._slotOptions;
		const pointTotal = this.maxPointLights + this.fadeReserve;
		const spotTotal = this.maxSpotLights + this.fadeReserve;
		for (let i = 0; i < pointTotal; i++) {
			const l = new PointLight(0xffffff, 0, this.defaultRange, 2);
			l.name = 'tfPointSlot' + i;
			if (i < this.pointShadowSlots) {
				l.enableShadow(options.pointShadowMapSize !== undefined ? options.pointShadowMapSize : 512);
				l.shadow.autoUpdate = false;
				// r186: даже пустой слот должен получить depth-texture до первого
				// draw, иначе samplerShadow конфликтует с нейтральным sampler2D.
				l.shadow.needsUpdate = true;
			}
			this.scene.add(l);
			this._addSlot(this._pointSlots, l);
		}
		for (let i = 0; i < spotTotal; i++) {
			const l = new SpotLight(0xffffff, 0, this.defaultRange, Math.PI / 6, 0.2, 2);
			l.name = 'tfSpotSlot' + i;
			if (i < this.spotShadowSlots) {
				l.castShadow = true;
				l.shadow.mapSize.set(options.spotShadowMapSize !== undefined ? options.spotShadowMapSize : 1024,
					options.spotShadowMapSize !== undefined ? options.spotShadowMapSize : 1024);
				l.shadow.autoUpdate = false;
				l.shadow.needsUpdate = true;
			}
			this.scene.add(l);
			if (l.target !== undefined && l.target !== null) this.scene.add(l.target);
			this._addSlot(this._spotSlots, l);
		}
		return this;
	}

	_addSlot(slots, light) {
		const slot = { light, shadowCapable: light.castShadow, entry: null, owner: null, waitSince: 0 };
		slots.push(slot);
		if (slot.shadowCapable) this._shadowSlots.push(slot);
	}

	/**
	 * Зарегистрировать источник.
	 *
	 * @param {THREE.PointLight|THREE.SpotLight|object} light Либо источник (в сцену
	 *   НЕ добавлять), либо дескриптор { type:'point'|'spot', color, intensity,
	 *   distance, decay, angle, penumbra, position }.
	 * @param {{range?:number, priority?:number, follow?:THREE.Object3D,
	 *   shadow?:boolean, flicker?:string|object, phase?:number, group?:string,
	 *   dayDim?:number, pin?:boolean, enabled?:boolean}} [options]
	 *   range — радиус действия для куллинга/скоринга (по умолчанию
	 *     light.distance, иначе defaultRange);
	 *   follow — объект, к которому привязана позиция источника;
	 *   shadow — просить теневой слот (если бюджет исчерпан, свет без теней);
	 *   flicker — имя пресета LIGHT_FLICKER или конфиг;
	 *   dayDim — насколько гасить свет днём (0..1, требует setDayFactor);
	 *   pin — гарантированное место в бюджете (например, фонарь игрока).
	 * @returns {object|null} Внутренняя запись (entry) или null.
	 */
	add(light, options = {}) {
		if (light === undefined || light === null) return null;
		let src = light;
		if (light.isLight !== true) {
			const d = light;
			const type = d.type === 'spot' ? 'spot' : 'point';
			src = type === 'spot'
				? new SpotLight(d.color, d.intensity, d.distance, d.angle, d.penumbra, d.decay)
				: new PointLight(d.color, d.intensity, d.distance, d.decay);
			if (d.position !== undefined && d.position !== null) src.position.copy(d.position);
		}
		const existing = this.find(src);
		if (existing !== null) return existing;
		const isSpot = src.isSpotLight === true;
		if (!isSpot && src.isPointLight !== true) {
			console.warn('ThreeForge: LightManager.add — поддержаны PointLight и SpotLight; ' +
				'для солнца/луны используйте SunLight/DirectionalLight напрямую (они не входят в бюджет).');
			return null;
		}
		const range = options.range !== undefined ? options.range
			: (src.distance > 0 ? src.distance : this.defaultRange);
		const entry = {
			light: src,
			type: isSpot ? 'spot' : 'point',
			range: Math.max(0.01, range),
			priority: options.priority !== undefined ? options.priority
				: (src.priority !== undefined ? src.priority : 1),
			follow: options.follow !== undefined && options.follow !== null ? options.follow : null,
			followTarget: options.followTarget !== undefined && options.followTarget !== null ? options.followTarget : null,
			shadow: options.shadow === true && src.shadow !== undefined && src.shadow !== null,
			shadowRate: options.shadowRate !== undefined ? Math.max(0, Number(options.shadowRate) || 0) : this.defaultShadowRate,
			_shadowRateExplicit: options.shadowRate !== undefined,
			_lastShadowTime: -1e9,
			_shadowSlot: false,
			flicker: this._resolveFlicker(options.flicker),
			phase: options.phase !== undefined ? options.phase : Math.random(),
			group: options.group !== undefined ? options.group : 'default',
			dayDim: options.dayDim !== undefined ? Math.max(0, Math.min(1, options.dayDim)) : 0,
			pin: options.pin === true,
			enabled: options.enabled !== false,
			blend: 0,
			slot: -1,
			score: 0,
			active: false,
			inFrustum: true,
			flickerValue: 1,
			_want: false,
			_dayMul: 1,
			position: new Vector3().copy(src.position),
			targetPosition: new Vector3(0, 0, -1),
			distanceToCamera: 0
		};
		this.entries.push(entry);
		return entry;
	}

	/** Снять источник с регистрации (слот освобождается на следующем кадре). */
	remove(light) {
		const entry = this._entry(light);
		if (entry === null) return this;
		const i = this.entries.indexOf(entry);
		if (i !== -1) this.entries.splice(i, 1);
		if (entry.slot >= 0) {
			const slots = entry.type === 'spot' ? this._spotSlots : this._pointSlots;
			const slot = slots[entry.slot];
			if (slot?.entry === entry) slot.entry = slot.owner = null;
			entry.slot = -1;
		}
		entry.blend = 0;
		return this;
	}

	find(light) {
		for (let i = 0; i < this.entries.length; i++) if (this.entries[i].light === light) return this.entries[i];
		return null;
	}

	setEnabled(light, on) {
		const e = this._entry(light);
		if (e !== null) e.enabled = on !== false;
		return this;
	}

	setIntensity(light, v) {
		const e = this._entry(light);
		if (e !== null) e.light.intensity = v;
		return this;
	}

	setRange(light, range) {
		const e = this._entry(light);
		if (e !== null) {
			e.range = Math.max(0.01, range);
			if (e.light.distance > 0) e.light.distance = e.range;
		}
		return this;
	}

	setPriority(light, p) {
		const e = this._entry(light);
		if (e !== null) e.priority = p;
		return this;
	}

	/**
	 * Частота фонового обновления карты (Гц; 0 = каждый кадр).
	 * Изменения света или отбрасывающих тень объектов не ждут таймера.
	 */
	setShadowRate(light, hz) {
		const e = this._entry(light);
		if (e !== null) {
			e.shadowRate = Math.max(0, Number(hz) || 0);
			e._shadowRateExplicit = true;
		}
		return this;
	}

	/**
	 * Перерисовать тени через общую очередь, например после процедурной деформации.
	 * Если castShadow включён уже в сцене, передайте этот меш для отслеживания.
	 * @param {THREE.Mesh} [caster] Меш в текущей сцене.
	 */
	invalidateShadows(caster) {
		if (caster && this._casters) this._casters.track(caster);
		for (let i = 0; i < this._shadowSlots.length; i++) this._shadowSlots[i].owner = null;
		return this;
	}

	/** Мерцание: имя пресета (LIGHT_FLICKER), конфиг или null (ровный свет). */
	setFlicker(light, preset) {
		const e = this._entry(light);
		if (e !== null) e.flicker = this._resolveFlicker(preset);
		return this;
	}

	_resolveFlicker(f) {
		if (f === undefined || f === null || f === false) return null;
		if (typeof f === 'string') {
			const p = LIGHT_FLICKER[f];
			if (p === undefined) {
				console.warn('ThreeForge: LightManager — неизвестный пресет мерцания: ' + f);
				return null;
			}
			return p;
		}
		return f;
	}

	/** Массовое включение/выключение группы (например, 'torches'). */
	setGroupEnabled(group, on) {
		for (let i = 0; i < this.entries.length; i++) {
			if (this.entries[i].group === group) this.entries[i].enabled = on !== false;
		}
		return this;
	}

	/** 0 = ночь, 1 = день. SunCycle пишет сам (options.lights / bindLightManager). */
	setDayFactor(f) {
		this.dayFactor = Math.max(0, Math.min(1, isFinite(f) ? f : 0));
		return this;
	}

	_entry(lightOrEntry) {
		if (lightOrEntry === undefined || lightOrEntry === null) return null;
		if (lightOrEntry.light !== undefined && lightOrEntry.blend !== undefined) return lightOrEntry;
		return this.find(lightOrEntry);
	}

	/**
	 * Кадровое обновление: куллинг → скоринг → бюджет → кроссфейд → запись в слоты.
	 * @param {number} dt Секунды с прошлого кадра.
	 * @param {THREE.Camera} [camera]
	 */
	update(dt, camera) {
		const t0 = this.profile === true ? _tfNow() : 0;
		if (!(dt > 0)) dt = 1 / 60;
		this.time += dt;
		if (this.enabled === false) return this;
		if (this._slotsBuilt === false) this._buildSlots();
		if (this._slotsBuilt === false) return this;

		const cam = (camera !== undefined && camera !== null &&
			(camera.isCamera === true || camera.isObject3D === true)) ? camera : this.camera;
		if (cam !== null && cam !== undefined) {
			cam.updateWorldMatrix(true, false);
			this._pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
			this._frustum.setFromProjectionMatrix(this._pv);
			this._hasFrustum = true;
			_lmCamPos.setFromMatrixPosition(cam.matrixWorld);
		} else {
			this._hasFrustum = false;
			_lmCamPos.set(0, 0, 0);
		}

		let culled = 0;
		const entries = this.entries;
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i];
			const src = e.light;
			if (e.follow !== null) {
				e.follow.updateWorldMatrix(true, false);
				e.position.setFromMatrixPosition(e.follow.matrixWorld);
			} else if (src.parent !== null && src.parent !== undefined) {
				src.updateWorldMatrix(true, false);
				e.position.setFromMatrixPosition(src.matrixWorld);
			} else {
				e.position.copy(src.position);
			}
			if (src.isSpotLight === true) {
				if (e.followTarget !== null) {
					e.followTarget.updateWorldMatrix(true, false);
					e.targetPosition.setFromMatrixPosition(e.followTarget.matrixWorld);
				} else if (src.target !== undefined && src.target !== null) {
					src.target.updateWorldMatrix(true, false);
					e.targetPosition.setFromMatrixPosition(src.target.matrixWorld);
				}
			}
			e.distanceToCamera = e.position.distanceTo(_lmCamPos);
			if (this._hasFrustum) {
				_lmSphere.center.copy(e.position);
				_lmSphere.radius = e.range;
				e.inFrustum = this._frustum.intersectsSphere(_lmSphere);
			} else {
				e.inFrustum = true;
			}
			const want = e.enabled === true && e.inFrustum === true;
			if (!want) culled++;
			const rn = e.distanceToCamera / e.range;
			const att = 1 / (1 + rn * rn * 4);
			e.flickerValue = e.flicker !== null ? tfFlickerValue(e.flicker, this.time, e.phase) : 1;
			const dayMul = e.dayDim > 0 ? 1 - e.dayDim * this.dayFactor : 1;
			e.score = want
				? Math.max(0, src.intensity) * att * Math.max(0, e.priority) * Math.max(0, e.flickerValue) * dayMul
				: 0;
			if (e.slot >= 0) e.score *= 1 + this.hysteresis;
			e._want = want;
			e._dayMul = dayMul;
		}

		for (let ti = 0; ti < 2; ti++) {
			const type = ti === 0 ? 'point' : 'spot';
			const budget = ti === 0 ? this.maxPointLights : this.maxSpotLights;
			const list = this._sorted;
			list.length = 0;
			for (let i = 0; i < entries.length; i++) if (entries[i].type === type) list.push(entries[i]);
			list.sort(_lmRankCompare);
			let n = 0, want = 0;
			for (let i = 0; i < list.length; i++) {
				const e = list[i];
				if (e._want === false) { e.active = false; continue; }
				want++;
				e.active = n < budget;
				if (e.active === true) n++;
			}
			if (want > budget && this._warned.oversubscribed === false) {
				this._warned.oversubscribed = true;
				console.warn('ThreeForge: LightManager — в зоне видимости ' + want + ' ' + type +
					'-источников при бюджете ' + budget + '. Лишние гасятся (считайте range/priority ' +
					'или поднимите max' + (ti === 0 ? 'Point' : 'Spot') + 'Lights).');
			}
		}

		const k = 1 - Math.exp(-dt / this.fadeTime);
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i];
			const target = e.active === true ? 1 : 0;
			e.blend += (target - e.blend) * k;
			if (e.blend < 0.002) e.blend = 0;
			else if (e.blend > 0.995) e.blend = 1;
		}

		this._frame++;
		const pointActive = this._assignSlots(this._pointSlots, 'point');
		const spotActive = this._assignSlots(this._spotSlots, 'spot');
		this._grantShadowUpdates(cam?.layers.mask ?? 1);

		this.stats.culled = culled;
		this.stats.pointActive = pointActive;
		this.stats.spotActive = spotActive;
		this.stats.pointSlots = this._pointSlots.length;
		this.stats.spotSlots = this._spotSlots.length;
		this.stats.entries = entries.length;
		if (this.profile === true) this.stats.ms = _tfNow() - t0;
		return this;
	}

	_assignSlots(slots, type) {
		const cand = this._candidates;
		cand.length = 0;
		for (let i = 0; i < this.entries.length; i++) {
			const e = this.entries[i];
			if (e.type !== type) continue;
			if (e.blend <= 0 && e.active !== true) {
				if (e.slot >= 0 && slots[e.slot] !== undefined && slots[e.slot].entry === e) {
					slots[e.slot].entry = null;
					e.slot = -1;
				}
				continue;
			}
			cand.push(e);
		}
		cand.sort(_lmSlotRank);
		const shadowCount = type === 'point' ? this.pointShadowSlots : this.spotShadowSlots;
		const fixedMapSize = type === 'point' ? this._slotOptions.pointShadowMapSize : this._slotOptions.spotShadowMapSize;
		// Сначала определяем право на теневой слот, затем сохраняем совместимые
		// назначения. Угасающий свет не блокирует активный; перестановка двух
		// лидеров внутри одного класса слотов не портит обе карты.
		let reserved = 0;
		for (let i = 0; i < cand.length; i++) {
			const e = cand[i];
			e._shadowSlot = e.active && e.shadow && reserved < shadowCount;
			if (e._shadowSlot) reserved++;
			if (i >= slots.length) {
				e.blend = 0;
				e.active = false;
			}
			if (e.slot < 0) continue;
			if (i >= slots.length || slots[e.slot].shadowCapable !== e._shadowSlot) {
				slots[e.slot].entry = null;
				e.slot = -1;
			}
		}
		for (let pass = 0; pass < 2; pass++) {
			let next = 0;
			for (let i = 0; i < cand.length && i < slots.length; i++) {
				const e = cand[i];
				if (e.slot >= 0 || e._shadowSlot !== (pass === 0)) continue;
				while (slots[next].entry !== null) next++;
				slots[next].entry = e;
				e.slot = next++;
			}
		}

		let active = 0;
		for (let i = 0; i < slots.length; i++) {
			const s = slots[i];
			const L = s.light;
			const e = s.entry;
			if (e === null) {
				L.intensity = 0;
				s.owner = null;
				continue;
			}
			const src = e.light;
			if (e.active === true) active++;
			const distance = src.distance > 0 ? src.distance : e.range;
			if (s.shadowCapable && e._shadowSlot) {
				const sh = L.shadow, source = src.shadow;
				// Явный размер слота/пресет важнее настроек логического света.
				// Смену размера карты источника откладываем до выдачи гранта.
				s.resize = fixedMapSize === undefined && !sh.mapSize.equals(source.mapSize);
				if (s.owner !== e || s.resize || !L.position.equals(e.position) || L.distance !== distance ||
					sh.camera.near !== source.camera.near || (L.isSpotLight &&
					(!L.target.position.equals(e.targetPosition) || L.angle !== src.angle ||
					sh.focus !== source.focus || sh.aspect !== source.aspect))) s.owner = null;
				if (sh.camera.near !== source.camera.near) {
					sh.camera.near = source.camera.near;
					sh.camera.updateProjectionMatrix();
				}
				if (L.isSpotLight) {
					sh.focus = source.focus;
					sh.aspect = source.aspect;
				}
				sh.bias = source.bias;
				sh.normalBias = source.normalBias;
				sh.radius = source.radius;
			}
			L.position.copy(e.position);
			L.color.copy(src.color);
			L.distance = distance;
			if (src.decay !== undefined) L.decay = src.decay;
			const dayMul = e._dayMul !== undefined ? e._dayMul : 1;
			L.intensity = src.intensity * e.blend * e.flickerValue * dayMul * this.globalIntensity;
			if (L.isSpotLight === true) {
				if (src.angle !== undefined) L.angle = src.angle;
				if (src.penumbra !== undefined) L.penumbra = src.penumbra;
				L.target.position.copy(e.targetPosition);
				L.target.updateMatrixWorld(true);
			}
		}
		return active;
	}

	_grantShadowUpdates(layers) {
		const slots = this._shadowSlots;
		const queue = this._shadowQueue;
		const budget = this.shadowBudget;
		let active = 0, throttled = false;
		for (let i = 0; i < slots.length; i++) {
			const e = slots[i].entry;
			if (e?._shadowSlot && e.blend > 0.02) {
				active++;
				if (e.shadowRate > 0) throttled = true;
			}
		}
		if (throttled || (budget > 0 && active > budget)) {
			if (this._casters === null) this._casters = new LightShadowCasters(this.scene, slots);
			// После серии кадров без лимита снимки объектов могли устареть.
			if (this._casterFrame !== this._frame - 1) this.invalidateShadows();
			this._casters.update(layers);
			this._casterFrame = this._frame;
		}

		let initializations = 0, wait = 0;
		for (let i = 0; i < slots.length; i++) {
			const s = slots[i], e = s.entry, sh = s.light.shadow;
			// r186 требует корректный samplerShadow даже у пустого слота.
			// Инициализация не отнимает грант у очереди повторных обновлений.
			const first = sh.map === null;
			if (first) initializations++;
			if (sh.needsUpdate) s.owner = null; // предыдущий рендер пропущен
			sh.needsUpdate = first;
			if (!e?._shadowSlot || e.blend <= 0.02) {
				s.owner = null;
				s.waitSince = 0;
				sh.intensity = 0;
				continue;
			}
			if (first) {
				if (s.resize) sh.mapSize.copy(e.light.shadow.mapSize);
				s.owner = e;
				s.waitSince = 0;
				e._lastShadowTime = this.time;
			}
			// Не показывать чужую или устаревшую карту, пока она ждёт бюджета.
			sh.intensity = s.owner === e ? e.light.shadow.intensity : 0;
			if (first) continue;
			if (s.owner !== e || e.shadowRate === 0 || this.time - e._lastShadowTime >= 1 / e.shadowRate) {
				if (!s.waitSince) s.waitSince = this._frame;
				wait = Math.max(wait, this._frame - s.waitSince);
				queue.push(s);
			} else s.waitSince = 0;
		}
		const grants = budget > 0 ? Math.min(queue.length, budget) : queue.length;
		if (grants < queue.length) queue.sort(_lmOldestRequest);
		for (let i = 0; i < grants; i++) {
			const s = queue[i], e = s.entry;
			if (s.resize) {
				const sh = s.light.shadow;
				sh.map.dispose();
				sh.map = null;
				sh.mapSize.copy(e.light.shadow.mapSize);
			}
			s.owner = e;
			s.waitSince = 0;
			s.light.shadow.needsUpdate = true;
			s.light.shadow.intensity = e.light.shadow.intensity;
			e._lastShadowTime = this.time;
		}
		this.stats.shadowUpdates = grants + initializations;
		this.stats.shadowInitializations = initializations;
		this.stats.shadowPending = queue.length - grants;
		this.stats.shadowWaitFrames = wait;
		queue.length = 0;
	}

	getStats() {
		return Object.assign({ entries: this.entries.length }, this.stats);
	}

	/** Список активных источников (для отладки/HUD). */
	getActive(out = []) {
		out.length = 0;
		for (let i = 0; i < this.entries.length; i++) if (this.entries[i].active === true) out.push(this.entries[i]);
		return out;
	}

	/** Сбросить все слоты и бленды (смена сцены/уровня, телепорт камеры). */
	restoreAll() {
		this._clearSlots(this._pointSlots);
		this._clearSlots(this._spotSlots);
		for (let i = 0; i < this.entries.length; i++) {
			const e = this.entries[i];
			e.blend = 0; e.slot = -1; e.active = false;
		}
		return this;
	}

	_clearSlots(slots) {
		for (let i = 0; i < slots.length; i++) {
			slots[i].light.intensity = 0;
			slots[i].entry = slots[i].owner = null;
			slots[i].waitSince = 0;
			const sh = slots[i].light.shadow;
			if (sh !== undefined && sh !== null) {
				sh.autoUpdate = false;
				sh.needsUpdate = slots[i].shadowCapable && sh.map === null;
				sh.intensity = 0;
			}
		}
		return this;
	}

	dispose() {
		this._disposeSlots();
		this._sorted.length = this._candidates.length = 0;
		this.entries.length = 0;
		return this;
	}

	_disposeSlots() {
		this._casters?.dispose();
		this._casters = null;
		this._shadowSlots.length = 0;
		this._removeLights(this._pointSlots);
		this._removeLights(this._spotSlots);
		this._slotsBuilt = false;
	}

	_removeLights(slots) {
		for (let i = 0; i < slots.length; i++) {
			const L = slots[i].light;
			if (this.scene !== null) {
				this.scene.remove(L);
				if (L.target !== undefined && L.target !== null) this.scene.remove(L.target);
			}
			if (L.dispose !== undefined) L.dispose();
		}
		slots.length = 0;
	}
};

// ---------------------------------------------------------------------------
// Пресеты качества теней (v2.7 Shadow Overhaul)
//
// Один вызов applyShadowQuality('ultra', { rig, lights }) настраивает:
// каскады CSM, тиры PCF-тапов, soft-режим, размеры карт солнца/луны/слотов
// LightManager, бюджет и частоту обновлений. Пресет 'high' = прежнее
// поведение движка по умолчанию (2 каскада × 1024, 12 тапов, без soft).
//
// VRAM карт солнца (depth, 4 байта/тексель, атлас = tiles × mapSize):
//   low/medium/high: 2×1024 → 2048×1024 ≈ 8 МБ;
//   ultra: tiles [2,1,1,1] × 1536 → 7680×1536 ≈ 47 МБ.
// ---------------------------------------------------------------------------
const SHADOW_QUALITY_PRESETS = {
	low: {
		cascades: 2, taps: 4, soft: false, fadeAllLights: true, splitLambda: 0.5,
		sunMapSize: 1024, sunTiles: null, moonMapSize: 512,
		dirMapSize: 512, spotMapSize: 512, pointMapSize: 256,
		shadowBudget: 1, shadowRate: 12
	},
	medium: {
		cascades: 2, taps: 8, soft: false, fadeAllLights: true, splitLambda: 0.5,
		sunMapSize: 1024, sunTiles: null, moonMapSize: 512,
		dirMapSize: 1024, spotMapSize: 1024, pointMapSize: 512,
		shadowBudget: 2, shadowRate: 24
	},
	high: {
		cascades: 2, taps: 12, soft: false, fadeAllLights: true, splitLambda: 0.5,
		sunMapSize: 1024, sunTiles: null, moonMapSize: 1024,
		dirMapSize: 1024, spotMapSize: 1024, pointMapSize: 512,
		shadowBudget: 0, shadowRate: 0
	},
	ultra: {
		cascades: 4, taps: 16, soft: { mix: 0.55, depthGrowth: 0.45, radius: 3.0 },
		fadeAllLights: true, splitLambda: 0.6,
		sunMapSize: 1536, sunTiles: [2, 1, 1, 1], moonMapSize: 1024,
		dirMapSize: 2048, spotMapSize: 2048, pointMapSize: 1024,
		shadowBudget: 0, shadowRate: 0
	}
};

const SHADOW_QUALITY_ORDER = ['low', 'medium', 'high', 'ultra'];

/**
 * Применить пресет качества теней ко всем связанным целям.
 *
 * Смена каскадов/тапов/soft ПЕРЕКОМПИЛИРУЕТ пропатченные материалы (one-time
 * фриз) — зовите на загрузке/паузе, не в бою.
 *
 * @param {string|object} preset Имя ('low'|'medium'|'high'|'ultra') или объект-пресет.
 * @param {{rig?:object, sun?:THREE.Light, lights?:LightManager, directional?:THREE.DirectionalLight}} [targets]
 *   rig — объект createLightRig (возьмёт sun и moon сам);
 *   sun — SunLight напрямую (если rig не задан);
 *   lights — LightManager (бюджет/частота/размеры карт слотов);
 *   directional — одиночный DirectionalLight (размер карты).
 * @returns {object|null} Применённый пресет (копия) или null.
 */
function applyShadowQuality(preset, targets = {}) {
	const p = typeof preset === 'string' ? SHADOW_QUALITY_PRESETS[preset] : preset;
	if (p === undefined || p === null) {
		console.warn('ThreeForge: applyShadowQuality — неизвестный пресет: ' + preset +
			' (ожидается ' + SHADOW_QUALITY_ORDER.join('/') + ' или объект)');
		return null;
	}
	const filter = { taps: p.taps, soft: p.soft ?? false, fadeAllLights: p.fadeAllLights !== false };

	const rig = targets.rig !== undefined && targets.rig !== null ? targets.rig : null;
	const sun = targets.sun !== undefined && targets.sun !== null
		? targets.sun : (rig !== null ? rig.sun : null);
	if (sun?.isSunLight) {
		const q = tfUpdateShadowQuality({ ...(_tfSunQuality.get(sun) ?? TF_SHADOW_QUALITY) }, filter);
		_tfSunQuality.set(sun, q);
		_tfTrackSunScene(sun);
	} else if (sun === null && targets.lights == null && targets.directional == null) {
		if (p.cascades !== undefined) setSunCascadeCount(p.cascades);
		setShadowQuality(filter);
	}
	if (sun !== null && sun.shadow !== undefined && sun.shadow !== null) {
		const sh = sun.shadow;
		if (p.cascades !== undefined && typeof sh.setCascadeCount === 'function') sh.setCascadeCount(p.cascades);
		if (p.sunMapSize !== undefined) sh.mapSize.set(p.sunMapSize, p.sunMapSize);
		if (p.splitLambda !== undefined && typeof sh.setSplitLambda === 'function') sh.setSplitLambda(p.splitLambda);
		if (typeof sh.setCascadeTiles === 'function') sh.setCascadeTiles(p.sunTiles !== undefined ? p.sunTiles : null);
		if (p.sunFade !== undefined && typeof sh.setCascadeFade === 'function') sh.setCascadeFade(p.sunFade);
		sh.needsUpdate = true;
	}

	const moon = rig !== null && rig.moon !== undefined ? rig.moon : null;
	if (moon !== null && moon.castShadow === true && moon.shadow !== undefined && moon.shadow !== null &&
		p.moonMapSize !== undefined) {
		moon.shadow.mapSize.set(p.moonMapSize, p.moonMapSize);
		moon.shadow.needsUpdate = true;
	}

	const dir = targets.directional !== undefined && targets.directional !== null ? targets.directional : null;
	if (dir !== null && dir.shadow !== undefined && dir.shadow !== null && p.dirMapSize !== undefined) {
		dir.shadow.mapSize.set(p.dirMapSize, p.dirMapSize);
		dir.shadow.needsUpdate = true;
	}

	const lights = targets.lights !== undefined && targets.lights !== null ? targets.lights : null;
	if (lights !== null) {
		if (p.shadowBudget !== undefined) lights.shadowBudget = Math.max(0, p.shadowBudget | 0);
		if (p.shadowRate !== undefined) {
			lights.defaultShadowRate = Math.max(0, Number(p.shadowRate) || 0);
			for (let i = 0; i < lights.entries.length; i++) {
				const e = lights.entries[i];
				if (e._shadowRateExplicit !== true) e.shadowRate = lights.defaultShadowRate;
			}
		}
		const resizeSlots = (slots, mapSize, key) => {
			if (mapSize === undefined) return;
			lights._slotOptions[key] = mapSize;
			for (let i = 0; i < slots.length; i++) {
				const s = slots[i];
				if (s.shadowCapable !== true) continue;
				const sh = s.light.shadow;
				if (sh === undefined || sh === null) continue;
				if (sh.mapSize.x !== mapSize || sh.mapSize.y !== mapSize) {
					sh.mapSize.set(mapSize, mapSize);
					if (sh.map !== null && sh.map !== undefined) { sh.map.dispose(); sh.map = null; }
					sh.needsUpdate = true;
				}
			}
		};
		resizeSlots(lights._pointSlots, p.pointMapSize, 'pointShadowMapSize');
		resizeSlots(lights._spotSlots, p.spotMapSize, 'spotShadowMapSize');
	}
	return Object.assign({}, p);
}

// ---------------------------------------------------------------------------
// SunShadowHelper — отладочная визуализация каскадов CSM (v2.7).
// LineSegments: боксы орто-фрустумов каждого каскада (свой цвет) + линия
// направления света. update(camera) пересчитывает матрицы каскадов сам —
// работает даже когда теневой проход выключен (ночь, autoUpdate=false).
// ---------------------------------------------------------------------------
const SSH_CASCADE_COLORS = [0x3dff88, 0xffe14d, 0xff9e4d, 0xff5c5d];
const _sshCorners = [];
for (let i = 0; i < 8; i++) _sshCorners.push(new Vector3());
const _sshA = new Vector3();
const _sshB = new Vector3();
const _sshCenter = new Vector3();
const _sshColor = new Color();

const SunShadowHelper = class extends Group {
	/**
	 * @param {SunLight} sun Солнце с SunLightShadow.
	 * @param {{colors?:number[], showDirection?:boolean, depthTest?:boolean}} [options]
	 */
	constructor(sun, options = {}) {
		super();
		this.name = 'tfSunShadowHelper';
		this.sun = sun !== undefined && sun !== null ? sun : null;
		this.showDirection = options.showDirection !== false;
		this.maxCascades = 4;
		const colors = options.colors !== undefined && options.colors !== null ? options.colors : SSH_CASCADE_COLORS;

		const vertCount = this.maxCascades * 24 + 2;
		const positions = new Float32Array(vertCount * 3);
		const colorAttr = new Float32Array(vertCount * 3);
		// цвета статичны: 24 вершины на каскад + 2 на направление
		let v = 0;
		for (let c = 0; c < this.maxCascades; c++) {
			_sshColor.setHex(colors[c % colors.length] !== undefined ? colors[c % colors.length] : 0xffffff);
			for (let k = 0; k < 24; k++) {
				colorAttr[(v + k) * 3] = _sshColor.r;
				colorAttr[(v + k) * 3 + 1] = _sshColor.g;
				colorAttr[(v + k) * 3 + 2] = _sshColor.b;
			}
			v += 24;
		}
		_sshColor.setHex(0xffffff);
		colorAttr[v * 3] = _sshColor.r; colorAttr[v * 3 + 1] = _sshColor.g; colorAttr[v * 3 + 2] = _sshColor.b;
		colorAttr[(v + 1) * 3] = _sshColor.r; colorAttr[(v + 1) * 3 + 1] = _sshColor.g; colorAttr[(v + 1) * 3 + 2] = _sshColor.b;

		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new BufferAttribute(positions, 3).setUsage(DYNAMIC_DRAW));
		geometry.setAttribute('color', new BufferAttribute(colorAttr, 3));
		geometry.setDrawRange(0, 0);
		this._positions = positions;
		this._geometry = geometry;
		this._lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
			vertexColors: true,
			depthTest: options.depthTest === true,
			transparent: true
		}));
		this._lines.renderOrder = 999;
		this._lines.frustumCulled = false;
		this.add(this._lines);
		this.matrixAutoUpdate = false;
	}

	_setEdge(vi, a, b) {
		const p = this._positions;
		p[vi * 3] = a.x; p[vi * 3 + 1] = a.y; p[vi * 3 + 2] = a.z;
		p[(vi + 1) * 3] = b.x; p[(vi + 1) * 3 + 1] = b.y; p[(vi + 1) * 3 + 2] = b.z;
	}

	/**
	 * Пересчитать геометрию под текущее состояние каскадов.
	 * @param {THREE.Camera} camera View-камера (как у рендера).
	 */
	update(camera) {
		const sun = this.sun;
		const geometry = this._geometry;
		if (sun === null || sun.shadow === undefined || sun.shadow === null ||
			typeof sun.shadow.updateMatrices !== 'function') {
			geometry.setDrawRange(0, 0);
			return this;
		}
		const shadow = sun.shadow;
		if (camera !== undefined && camera !== null) {
			sun.updateMatrixWorld(true);
			camera.updateMatrixWorld(true);
			shadow.updateMatrices(sun, camera);
		}
		const n = Math.min(this.maxCascades,
			shadow._cascadeCount !== undefined ? shadow._cascadeCount : SUN_CASCADE_COUNT);
		let vi = 0;
		_sshCenter.set(0, 0, 0);
		for (let c = 0; c < n; c++) {
			const cam = shadow.getCamera(c);
			if (cam === undefined || cam === null) continue;
			for (let k = 0; k < 8; k++) {
				_sshCorners[k].set(
					(k & 1) ? cam.right : cam.left,
					(k & 2) ? cam.top : cam.bottom,
					(k & 4) ? -cam.far : -cam.near
				).applyMatrix4(cam.matrixWorld);
			}
			// 12 рёбер: нижняя грань, верхняя, вертикали
			const E = [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
			for (let e = 0; e < 12; e++) {
				this._setEdge(vi, _sshCorners[E[e][0]], _sshCorners[E[e][1]]);
				vi += 2;
			}
			if (c === 0) {
				_sshCenter.copy(_sshCorners[0]);
				for (let k = 1; k < 8; k++) _sshCenter.add(_sshCorners[k]);
				_sshCenter.multiplyScalar(1 / 8);
			}
		}
		if (this.showDirection === true && n > 0) {
			// направление света: от центра ближнего каскада вдоль -position солнца
			_sshA.setFromMatrixPosition(sun.matrixWorld);
			if (_sshA.lengthSq() > 1e-9) _sshA.negate().normalize();
			else _sshA.set(0, -1, 0);
			const cam0 = shadow.getCamera(0);
			const len = cam0 !== undefined && cam0 !== null ? Math.max(cam0.right, 1) : 1;
			_sshB.copy(_sshCenter).addScaledVector(_sshA, len);
			this._setEdge(vi, _sshCenter, _sshB);
			vi += 2;
		}
		geometry.setDrawRange(0, vi);
		geometry.attributes.position.needsUpdate = true;
		return this;
	}

	dispose() {
		if (this._lines !== undefined) {
			this._lines.geometry.dispose();
			this._lines.material.dispose();
			this.remove(this._lines);
		}
		return this;
	}
};
/* ================================================================== */
/* v2.8 «GAMEPLAY KIT»: стилизованные материалы, FP-контроллер,         */
/* вьюмодель, рассеивание пропсов, парящие острова, HUD.                */
/* ================================================================== */

/** mulberry32 — компактный сидированный ГПСЧ для scatter/генераторов. */
function tfGameRng(seed) {
	let a = (seed >>> 0) || 1;
	return function () {
		a |= 0; a = (a + 0x6D2B79F5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/* --- GK8: стилизованный rim-патч (toon/pbr) ------------------------- */

const TF_STYLIZED_FRAG_HEAD = `
float tfStylNdv = clamp( dot( normalize( normal ), normalize( vViewPosition ) ), 0.0, 1.0 );
float tfStylRim = pow( 1.0 - tfStylNdv, tfStylRimPower ) * tfStylRimStrength;
`;
const TF_STYLIZED_FRAG_TAIL = `
gl_FragColor.rgb += tfStylRimColor * tfStylRim;
`;

/**
 * Rim-подсветка (френель) для любого материала с чанком <opaque_fragment>
 * (MeshToonMaterial/MeshStandardMaterial/...): пастельный контурный свет,
 * как у стилизованных night-сцен. Совместим с fog/shadow/sway-патчами и
 * material.copy (патч регистрируется в tfRecordPatch).
 * @param {THREE.Material} material
 * @param {object} [options] rim (сила), rimPower, rimColor, uniforms (shared).
 */
function installStylizedPatch(material, options = {}) {
	if (material === undefined || material === null) return material;
	if (material.__tfStylizedPatched === true) return material;
	const uniforms = options.uniforms !== undefined && options.uniforms !== null ? options.uniforms : {
		tfStylRimColor: { value: new Color(options.rimColor !== undefined ? options.rimColor : 0x9db8ff) },
		tfStylRimPower: { value: options.rimPower !== undefined ? options.rimPower : 2.6 },
		tfStylRimStrength: { value: options.rim !== undefined ? options.rim : 0.35 }
	};
	material.__tfStylizedPatched = true;
	material.__tfStylizedUniforms = uniforms;
	tfAddProgramCacheKey(material, 'stylized');
	tfRecordPatch(material, { name: 'stylized', replay: (copy) => installStylizedPatch(copy, Object.assign({}, options, { uniforms })) });
	tfChainOnBeforeCompile(material, function (shader) {
		shader.uniforms.tfStylRimColor = uniforms.tfStylRimColor;
		shader.uniforms.tfStylRimPower = uniforms.tfStylRimPower;
		shader.uniforms.tfStylRimStrength = uniforms.tfStylRimStrength;
		const anchor = '#include <opaque_fragment>';
		if (shader.fragmentShader.indexOf(anchor) === -1 || shader.fragmentShader.indexOf('#include <common>') === -1) {
			console.warn('ThreeForge: stylized patch — нет <opaque_fragment>/<common>, материал останется без rim');
			return;
		}
		const decl = 'uniform vec3 tfStylRimColor;\nuniform float tfStylRimPower;\nuniform float tfStylRimStrength;\n';
		shader.fragmentShader = shader.fragmentShader
			.replace('#include <common>', '#include <common>\n' + decl)
			.replace(anchor, TF_STYLIZED_FRAG_HEAD + anchor + TF_STYLIZED_FRAG_TAIL);
	});
	return material;
}

/**
 * Градиентная карта для MeshToonMaterial: ступени «toon»-освещения.
 * @param {number|number[]} stepsOrLevels число ступеней (2..8) или массив уровней 0..1.
 */
function createGradientMap(stepsOrLevels, options = {}) {
	const levels = Array.isArray(stepsOrLevels) ? stepsOrLevels.slice() : null;
	const steps = levels !== null ? levels.length
		: Math.max(2, Math.min(8, stepsOrLevels !== undefined ? stepsOrLevels | 0 : 3));
	const vals = levels !== null ? levels : (() => {
		const out = [];
		const lo = options.floor !== undefined ? options.floor : 0.42;
		for (let i = 0; i < steps; i++) out.push(lo + (1 - lo) * (i / (steps - 1)));
		return out;
	})();
	const data = new Uint8Array(steps * 4);
	for (let i = 0; i < steps; i++) {
		const v = Math.round(Math.max(0, Math.min(1, vals[i])) * 255);
		data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
	}
	const tex = new DataTexture(data, steps, 1, RGBAFormat, UnsignedByteType);
	tex.magFilter = THREE.NearestFilter;
	tex.minFilter = THREE.NearestFilter;
	tex.generateMipmaps = false;
	tex.needsUpdate = true;
	return tex;
}

/**
 * Stylized-материал «как на референсе»: MeshToonMaterial (ступенчатый свет)
 * + gradientMap + rim-френель. Дружит с туманом, тенями v2.7 и sway.
 */
function createStylizedMaterial(options = {}) {
	const mat = new THREE.MeshToonMaterial({
		color: options.color !== undefined ? options.color : 0xffffff,
		side: options.side !== undefined ? options.side : THREE.FrontSide
	});
	if (options.flatShading === true) mat.flatShading = true; // define FLAT_SHADED подхватит WebGLProgram
	if (options.opacity !== undefined) { mat.opacity = options.opacity; mat.transparent = options.opacity < 1; }
	mat.gradientMap = options.gradientMap !== undefined && options.gradientMap !== null
		? options.gradientMap : createGradientMap(options.steps !== undefined ? options.steps : 3);
	if (options.emissive !== undefined) mat.emissive.set(options.emissive);
	if (options.rim !== false) installStylizedPatch(mat, options);
	return mat;
}

/* --- GK6: контроллер от первого лица -------------------------------- */

const TF_FP_DEFAULT_KEYS = {
	forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD',
	sprint: 'ShiftLeft', jump: 'Space'
};
const _fpDelta = new Vector2();

/**
 * Walker от первого лица: pointer-lock обзор, WASD + спринт + прыжок,
 * гравитация, head-bob и опора по высоте или опциональная капсула { world, … }.
 * Головоногий: без document работает как чистая кинематика (input=null).
 */
const FirstPersonController = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.camera = options.camera !== undefined && options.camera !== null ? options.camera : null;
		this.input = options.input !== undefined && options.input !== null ? options.input : null;
		this.terrain = options.terrain !== undefined && options.terrain !== null ? options.terrain : null;
		this.groundFn = options.groundFn !== undefined && options.groundFn !== null ? options.groundFn
			: (this.terrain !== null ? (x, z) => this.terrain.height(x, z) : null);
		this.eyeHeight = options.eyeHeight !== undefined ? options.eyeHeight : 1.65;
		this.speed = options.speed !== undefined ? options.speed : 4.2;
		this.sprintSpeed = options.sprintSpeed !== undefined ? options.sprintSpeed : 7.6;
		this.accel = options.accel !== undefined ? options.accel : 12;
		this.gravity = options.gravity !== undefined ? options.gravity : 14;
		this.jumpSpeed = options.jumpSpeed !== undefined ? options.jumpSpeed : 4.6;
		this.mouseSensitivity = options.mouseSensitivity !== undefined ? options.mouseSensitivity : 0.0022;
		this.lookSpeed = options.lookSpeed !== undefined ? options.lookSpeed : 2;
		this.dragToLook = options.dragToLook === true;
		this.maxPitch = options.maxPitch !== undefined ? options.maxPitch : 1.52;
		this.headBobAmp = options.headBobAmp !== undefined ? options.headBobAmp : 0.045;
		this.headBobFreq = options.headBobFreq !== undefined ? options.headBobFreq : 1.9;
		this.keys = Object.assign({}, TF_FP_DEFAULT_KEYS, options.keys || {});
		this.enabled = options.enabled !== false;
		this.yaw = options.yaw !== undefined ? options.yaw : 0;
		this.pitch = options.pitch !== undefined ? options.pitch : 0;
		this.feet = new Vector3();
		this.velocity = new Vector3();
		this.moveAxis = new Vector2();
		this.onGround = false;
		this.bobPhase = 0;
		this.bobOffset = 0;
		this.speedRatio = 0;
		this._jumpHeld = false;
		this._sys = null;
		if (this.camera !== null) {
			this.camera.rotation.order = 'YXZ';
			this.feet.set(this.camera.position.x, this.camera.position.y - this.eyeHeight, this.camera.position.z);
		}
		this._capsule = options.capsule == null ? null : new _FirstPersonCapsule(this, options.capsule);
	}

	attach(engine, priority) {
		if (this._sys !== null) this.detach(this._engine);
		this._engine = engine;
		const capsule = this._capsule;
		this._sys = capsule === null ? { update: dt => this.update(dt) } : {
			fixedUpdate: dt => {
				capsule.previousFeet.copy(this.feet);
				this.update(dt);
			},
			update: (_dt, alpha) => {
				if (this.enabled && this.camera !== null) {
					this.camera.position.lerpVectors(capsule.previousFeet, this.feet, alpha);
					this.camera.position.y += this.eyeHeight + this.bobOffset;
				}
			}
		};
		capsule?.previousFeet.copy(this.feet);
		engine.addSystem(this._sys, priority ?? (capsule === null ? -10 : 10));
		return this;
	}

	detach(engine) {
		const eng = engine !== undefined && engine !== null ? engine : this._engine;
		if (eng !== undefined && eng !== null && this._sys !== null) eng.removeSystem(this._sys);
		this._sys = null;
		this._engine = null;
		return this;
	}

	lock() { if (this.input !== null) this.input.lockPointer(); return this; }
	unlock() { if (this.input !== null) this.input.unlockPointer(); return this; }

	groundHeightAt(x, z) {
		if (this._capsule === null) return this.groundFn !== null ? this.groundFn(x, z) : 0;
		const height = this._capsule.heightAt(x, z);
		return Number.isFinite(height) ? height : 0;
	}

	teleport(x, y, z) {
		this.feet.set(x, y !== undefined && y !== null ? y : this.groundHeightAt(x, z), z);
		this.velocity.set(0, 0, 0);
		this.moveAxis.set(0, 0);
		this.speedRatio = this.bobPhase = this.bobOffset = 0;
		this.onGround = this._capsule === null;
		if (this._capsule !== null) {
			this._capsule.support = null;
			this._capsule.previousFeet.copy(this.feet);
		}
		return this;
	}

	update(dt) {
		if (this.enabled !== true || this.camera === null) return this;
		if (this._capsule !== null && (!Number.isFinite(dt) || dt <= 0)) return this;
		const input = this.input;
		let ax = 0, az = 0, sprint = false, jump = false;
		if (input !== null && input.enabled !== false) {
			if (input.pointerLocked === true || (this.dragToLook && input._lookDrag === true)) {
				const d = input.consumeMouseDelta(_fpDelta);
				this.yaw -= d.x * this.mouseSensitivity;
				this.pitch -= d.y * this.mouseSensitivity;
				const mp = this.maxPitch;
				this.pitch = this.pitch > mp ? mp : (this.pitch < -mp ? -mp : this.pitch);
			}
			const k = this.keys;
			az = (input.isKeyDown(k.forward) === true ? 1 : 0) - (input.isKeyDown(k.back) === true ? 1 : 0);
			ax = (input.isKeyDown(k.right) === true ? 1 : 0) - (input.isKeyDown(k.left) === true ? 1 : 0);
			sprint = input.isKeyDown(k.sprint) === true || input.isKeyDown('ShiftRight') === true;
			jump = input.isKeyDown(k.jump) === true;
			if (typeof input.axis === 'function') {
				ax = Math.max(-1, Math.min(1, ax + input.axis('moveX')));
				az = Math.max(-1, Math.min(1, az - input.axis('moveZ')));
				this.yaw -= input.axis('lookX') * this.lookSpeed * dt;
				this.pitch -= input.axis('lookY') * this.lookSpeed * dt;
				this.pitch = Math.max(-this.maxPitch, Math.min(this.maxPitch, this.pitch));
			}
		}
		const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
		let wx = -sy * az + cy * ax;
		let wz = -cy * az - sy * ax;
		const wl = Math.hypot(wx, wz);
		if (wl > 1) { wx /= wl; wz /= wl; } else if (wl <= 1e-5) { wx = 0; wz = 0; }
		const target = sprint === true ? this.sprintSpeed : this.speed;
		const damp = Math.min(1, this.accel * dt);
		this.velocity.x += (wx * target - this.velocity.x) * damp;
		this.velocity.z += (wz * target - this.velocity.z) * damp;
		this._capsule?.prepare(this);
		if (jump === true && this.onGround === true && this._jumpHeld === false) {
			this.velocity.y = this.jumpSpeed;
			this.onGround = false;
		}
		this._jumpHeld = jump === true;
		this.velocity.y -= this.gravity * dt;
		if (this._capsule !== null) {
			this._capsule.move(this, dt);
		} else {
			this.feet.x += this.velocity.x * dt;
			this.feet.z += this.velocity.z * dt;
			this.feet.y += this.velocity.y * dt;
			const g = this.groundHeightAt(this.feet.x, this.feet.z);
			if (this.feet.y <= g + 1e-4 && this.velocity.y <= 0) {
				this.feet.y = g;
				this.velocity.y = 0;
				this.onGround = true;
			} else {
				this.onGround = this.velocity.y <= 0.001 && this.feet.y <= g + 0.02;
			}
		}
		const start = this._capsule?._start;
		const hs = start === undefined ? Math.hypot(this.velocity.x, this.velocity.z)
			: Math.hypot(this.feet.x - start.x, this.feet.z - start.z) / dt;
		this.speedRatio = Math.min(1, hs / Math.max(0.001, this.speed));
		this.moveAxis.set(ax, az);
		if (this.onGround === true && hs > 0.4) {
			this.bobPhase += dt * this.headBobFreq * 6.283185307 * (0.55 + 0.45 * this.speedRatio);
		}
		const bobTarget = (this.onGround === true && hs > 0.4)
			? Math.sin(this.bobPhase) * this.headBobAmp * this.speedRatio : 0;
		this.bobOffset += (bobTarget - this.bobOffset) * Math.min(1, 10 * dt);
		this.camera.position.set(this.feet.x, this.feet.y + this.eyeHeight + this.bobOffset, this.feet.z);
		this.camera.rotation.set(this.pitch, this.yaw, 0);
		return this;
	}
};

/* --- GK7: вьюмодель (оружие/руки от первого лица) -------------------- */

/**
 * Вьюмодель: отдельная сцена, рисуемая ПОСЛЕ основной в текущий render target
 * без очистки depth — корректная окклюзия миром и нулевой клиппинг дальних
 * объектов. Проход выполняется после сцены: в sceneRT при активной
 * постобработке, иначе в текущий буфер рендера.
 */
const ViewModel = class {
	constructor(options = {}) {
		this.camera = options.camera !== undefined && options.camera !== null ? options.camera : null;
		this.scene = new THREE.Scene();
		this.root = new Group();
		this.scene.add(this.root);
		this.items = [];
		this.visible = options.visible !== false;
		this.swayAmp = options.swayAmp !== undefined ? options.swayAmp : 0.018;
		this.bobAmp = options.bobAmp !== undefined ? options.bobAmp : 0.012;
		this._phase = 0;
		this._engine = null;
	}

	add(object, options = {}) {
		if (object === undefined || object === null) return null;
		const holder = new Group();
		holder.add(object);
		const off = options.offset !== undefined && options.offset !== null ? options.offset : null;
		holder.position.set(
			off !== null && off.x !== undefined ? off.x : 0.34,
			off !== null && off.y !== undefined ? off.y : -0.36,
			off !== null && off.z !== undefined ? off.z : -0.78);
		if (options.rotation !== undefined && options.rotation !== null) {
			holder.rotation.set(options.rotation.x || 0, options.rotation.y || 0, options.rotation.z || 0);
		}
		this.root.add(holder);
		this.items.push({
			holder, object,
			base: holder.position.clone(),
			baseRot: holder.rotation.clone(),
			sway: options.sway !== undefined ? options.sway : 1,
			bob: options.bob !== undefined ? options.bob : 1
		});
		return holder;
	}

	remove(object) {
		for (let i = 0; i < this.items.length; i++) {
			if (this.items[i].object === object || this.items[i].holder === object) {
				this.root.remove(this.items[i].holder);
				this.items.splice(i, 1);
				return true;
			}
		}
		return false;
	}

	clear() {
		for (let i = 0; i < this.items.length; i++) this.root.remove(this.items[i].holder);
		this.items.length = 0;
		return this;
	}

	/** Зарегистрировать проход сцены независимо от PostPipeline. */
	attach(engine) {
		if (this._engine === engine) return this;
		this.detach();
		this._engine = engine;
		engine._viewModels = [...engine._viewModels, this];
		return this;
	}

	detach() {
		if (this._engine === null) return this;
		this._engine._viewModels = this._engine._viewModels.filter(vm => vm !== this);
		this._engine = null;
		return this;
	}

	/** @param {object} [source] FirstPersonController или {speedRatio, bobPhase}. */
	update(dt, source) {
		if (this.camera !== null) {
			this.root.position.copy(this.camera.position);
			this.root.quaternion.copy(this.camera.quaternion);
		}
		const s = source !== undefined && source !== null ? source : null;
		const ratio = s !== null && s.speedRatio !== undefined ? Math.min(1, Math.max(0, s.speedRatio)) : 0;
		const bobPhase = s !== null && s.bobPhase !== undefined ? s.bobPhase : 0;
		this._phase += dt * (1.6 + 2.6 * ratio);
		const sw0 = Math.sin(this._phase * 1.7) * this.swayAmp * (0.35 + ratio);
		const bo0 = Math.sin(bobPhase) * this.bobAmp * Math.min(1, ratio * 1.4);
		for (let i = 0; i < this.items.length; i++) {
			const it = this.items[i];
			const sw = sw0 * it.sway;
			const bo = bo0 * it.bob;
			it.holder.position.set(it.base.x + sw, it.base.y + bo, it.base.z);
			it.holder.rotation.set(it.baseRot.x, it.baseRot.y, it.baseRot.z + sw * 1.6);
		}
		return this;
	}

	renderPass(renderer, camera) {
		const cam = camera !== undefined && camera !== null ? camera : this.camera;
		if (this.visible !== true || this.items.length === 0) return this;
		if (renderer === undefined || renderer === null || cam === undefined || cam === null) return this;
		if (this.camera !== null) {
			this.root.position.copy(this.camera.position);
			this.root.quaternion.copy(this.camera.quaternion);
		}
		const prevAuto = renderer.autoClear;
		renderer.autoClear = false;
		try {
			renderer.render(this.scene, cam);
		} finally {
			renderer.autoClear = prevAuto;
		}
		return this;
	}
};

/* --- GK5: парящие объекты (острова/камни в небе) -------------------- */

const FloatingProps = class {
	constructor(options = {}) {
		this.items = [];
		this.time = 0;
		this.enabled = options.enabled !== false;
		this.timeScale = options.speed !== undefined ? options.speed : 1;
		this._sys = null;
		this._engine = null;
	}

	add(object, options = {}) {
		if (object === undefined || object === null) return null;
		const item = {
			object,
			base: object.position.clone(),
			baseRot: object.rotation.clone(),
			amp: options.amp !== undefined ? options.amp : 0.5,
			freq: options.freq !== undefined ? options.freq : 0.06,
			phase: options.phase !== undefined ? options.phase : Math.random() * Math.PI * 2,
			rotSpeed: options.rotSpeed !== undefined ? options.rotSpeed : 0,
			tilt: options.tilt !== undefined ? options.tilt : 0
		};
		this.items.push(item);
		return item;
	}

	remove(object) {
		const i = this.items.findIndex(it => it.object === object);
		if (i !== -1) this.items.splice(i, 1);
		return i !== -1;
	}

	clear() { this.items.length = 0; return this; }

	update(dt) {
		if (this.enabled !== true) return this;
		this.time += dt * this.timeScale;
		const t = this.time;
		for (let i = 0; i < this.items.length; i++) {
			const it = this.items[i];
			it.object.position.y = it.base.y + Math.sin(t * it.freq * 6.283185307 + it.phase) * it.amp;
			if (it.rotSpeed !== 0) it.object.rotation.y = it.baseRot.y + t * it.rotSpeed;
			if (it.tilt !== 0) {
				it.object.rotation.z = it.baseRot.z + Math.sin(t * it.freq * 4.1 + it.phase) * it.tilt;
				it.object.rotation.x = it.baseRot.x + Math.cos(t * it.freq * 3.3 + it.phase) * it.tilt * 0.6;
			}
		}
		return this;
	}

	attach(engine, priority) {
		if (this._sys !== null) this.detach();
		this._engine = engine;
		this._sys = { update: (dt) => this.update(dt) };
		engine.addSystem(this._sys, priority !== undefined ? priority : -5);
		return this;
	}

	detach() {
		if (this._engine !== null && this._sys !== null) this._engine.removeSystem(this._sys);
		this._sys = null;
		this._engine = null;
		return this;
	}
};

/* --- GK10: HUD-плашка (DOM) ----------------------------------------- */

/**
 * Минимальный DOM-HUD в стиле референса: плашка-подсказка снизу
 * («ИГРА · Tab — … · Esc — …»), опциональные промпт и прицел.
 * В headless-среде (без document) — безопасные заглушки.
 */
const Hud = class {
	constructor(options = {}) {
		this.available = typeof document !== 'undefined';
		this.root = null;
		this.bar = null;
		this.prompt = null;
		this.cross = null;
		if (this.available !== true) return;
		const container = options.container !== undefined && options.container !== null
			? options.container : document.body;
		this.root = document.createElement('div');
		const rs = this.root.style;
		rs.position = 'fixed'; rs.inset = '0'; rs.pointerEvents = 'none';
		rs.zIndex = '30'; rs.userSelect = 'none';
		rs.fontFamily = 'ui-monospace, Menlo, Consolas, monospace';
		this.bar = document.createElement('div');
		const bs = this.bar.style;
		bs.position = 'absolute'; bs.left = '50%'; bs.bottom = '10px';
		bs.transform = 'translateX(-50%)';
		bs.background = 'rgba(24,18,30,0.72)';
		bs.border = '1px solid rgba(255,255,255,0.35)';
		bs.padding = '3px 10px'; bs.fontSize = '12px'; bs.color = '#f0eaf4';
		bs.letterSpacing = '0.4px'; bs.whiteSpace = 'nowrap';
		this.prompt = document.createElement('div');
		const ps = this.prompt.style;
		ps.position = 'absolute'; ps.left = '50%'; ps.top = '58%';
		ps.transform = 'translateX(-50%)';
		ps.background = 'rgba(24,18,30,0.66)';
		ps.border = '1px solid rgba(255,255,255,0.28)';
		ps.padding = '6px 12px'; ps.fontSize = '14px'; ps.color = '#ffffff';
		ps.display = 'none';
		this.cross = document.createElement('div');
		const cs = this.cross.style;
		cs.position = 'absolute'; cs.left = '50%'; cs.top = '50%';
		cs.width = '4px'; cs.height = '4px'; cs.margin = '-2px 0 0 -2px';
		cs.borderRadius = '50%'; cs.background = 'rgba(255,255,255,0.8)';
		cs.display = 'none';
		this.root.appendChild(this.bar);
		this.root.appendChild(this.prompt);
		this.root.appendChild(this.cross);
		container.appendChild(this.root);
		this.setHints(options.hints !== undefined ? options.hints : [], options.title !== undefined ? options.title : 'ИГРА');
		if (options.crosshair === true) this.setCrosshair(true);
	}

	setHints(hints, title) {
		if (this.available !== true) return this;
		const parts = [title !== undefined && title !== null ? title : 'ИГРА'].concat(hints || []).filter(Boolean);
		this.bar.textContent = parts.join(' · ');
		this.bar.style.display = parts.length > 0 ? 'block' : 'none';
		return this;
	}

	setPrompt(text) {
		if (this.available !== true) return this;
		if (text === undefined || text === null || text === '') this.prompt.style.display = 'none';
		else { this.prompt.textContent = String(text); this.prompt.style.display = 'block'; }
		return this;
	}

	setCrosshair(on) {
		if (this.available !== true) return this;
		this.cross.style.display = on === true ? 'block' : 'none';
		return this;
	}

	dispose() {
		if (this.available !== true) return this;
		if (this.root !== null && this.root.parentNode !== null) this.root.parentNode.removeChild(this.root);
		this.root = this.bar = this.prompt = this.cross = null;
		return this;
	}
};

/* --- GK11: игровые системы ----------------------------------------- */

/**
 * InteractionSystem — выбор интерактивного объекта перед камерой и событие
 * взаимодействия. Режим `proximity` берёт ближайший объект в радиусе,
 * `raycast` — ближайшее пересечение луча из центра экрана. Позволяет не
 * дублировать в каждой игре проверку «E — взаимодействовать».
 */
const InteractionSystem = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.camera = options.camera !== undefined && options.camera !== null ? options.camera : null;
		this.input = options.input !== undefined && options.input !== null ? options.input : null;
		this.range = Number.isFinite(options.range) && options.range > 0 ? options.range : 3;
		this.mode = options.mode === 'raycast' ? 'raycast' : 'proximity';
		this.action = typeof options.action === 'string' && options.action.length > 0 ? options.action : 'interact';
		this.enabled = options.enabled !== false;
		this.items = [];
		this.current = null;
		this._sys = null;
		this._engine = null;
		this._raycaster = null;
		this._pointer = new Vector2(0, 0);
		this._world = new Vector3();
		this._cameraPos = new Vector3();
	}

	add(object, options = {}) {
		if (object === null || object === undefined) throw new TypeError('InteractionSystem: нужен Object3D');
		const item = {
			object,
			label: options.label !== undefined ? options.label : null,
			range: Number.isFinite(options.range) && options.range > 0 ? options.range : this.range,
			priority: Number.isFinite(options.priority) ? options.priority : 0,
			enabled: options.enabled !== false,
			onInteract: typeof options.onInteract === 'function' ? options.onInteract : null,
			system: this,
			remove: () => this.remove(item)
		};
		this.items.push(item);
		return item;
	}

	remove(target) {
		const index = target !== null && target !== undefined && target.object !== undefined
			? this.items.indexOf(target)
			: this.items.findIndex(item => item.object === target);
		if (index !== -1) {
			const [item] = this.items.splice(index, 1);
			if (this.current === item) this._setFocus(null);
		}
		return this;
	}

	clear() {
		if (this.items.length === 0) return this;
		this.items.length = 0;
		if (this.current !== null) this._setFocus(null);
		return this;
	}

	getPrompt() {
		return this.current === null ? '' : this._label(this.current);
	}

	_label(item) {
		const label = item.label;
		if (typeof label === 'function') {
			const value = label(item, this);
			return value === null || value === undefined ? '' : String(value);
		}
		return label === null || label === undefined ? '' : String(label);
	}

	_position(object, out) {
		if (typeof object.getWorldPosition === 'function') object.getWorldPosition(out);
		else {
			const p = object.position !== undefined && object.position !== null ? object.position : object;
			out.set(p.x || 0, p.y || 0, p.z || 0);
		}
		return out;
	}

	_setFocus(next) {
		if (next === this.current) return;
		const previous = this.current;
		this.current = next;
		this.dispatchEvent({ type: 'focuschange', focus: next, previous });
	}

	update() {
		if (!this.enabled || this.camera === null) {
			this._setFocus(null);
			return this;
		}
		this._position(this.camera, this._cameraPos);
		let best = null;
		let bestDistance = Infinity;
		if (this.mode === 'raycast') {
			if (this._raycaster === null) this._raycaster = new THREE.Raycaster();
			this._raycaster.far = this.range;
			this._raycaster.setFromCamera(this._pointer, this.camera);
			const objects = [];
			const byObject = new Map();
			for (const item of this.items) {
				if (item.enabled) {
					item.object.updateWorldMatrix(true, true);
					objects.push(item.object);
					byObject.set(item.object, item);
				}
			}
			const hits = this._raycaster.intersectObjects(objects, true);
			for (const hit of hits) {
				let node = hit.object;
				while (node !== null && node !== undefined && !byObject.has(node)) node = node.parent;
				if (node !== null && node !== undefined) {
					best = byObject.get(node);
					bestDistance = hit.distance;
					break;
				}
			}
		} else {
			for (const item of this.items) {
				if (!item.enabled) continue;
				const distance = this._position(item.object, this._world).distanceTo(this._cameraPos);
				if (distance > item.range) continue;
				if (best === null || item.priority > best.priority ||
					(item.priority === best.priority && distance < bestDistance)) {
					best = item;
					bestDistance = distance;
				}
			}
		}
		this._setFocus(best);
		if (this.current !== null && this.input !== null && this.input.enabled !== false &&
			this.input.isPressed(this.action)) this.interact();
		return this;
	}

	interact() {
		if (!this.enabled || this.current === null) return false;
		const item = this.current;
		if (item.onInteract !== null) item.onInteract(item, this);
		this.dispatchEvent({ type: 'interact', focus: item, object: item.object });
		return true;
	}

	setEnabled(value) {
		this.enabled = value === true;
		if (!this.enabled) this._setFocus(null);
		return this;
	}

	attach(engine, priority = 20) {
		this.detach(this._engine);
		this._engine = engine;
		this._sys = { update: () => this.update() };
		engine.addSystem(this._sys, priority);
		return this;
	}

	detach(engine) {
		const eng = engine !== undefined && engine !== null ? engine : this._engine;
		if (eng !== null && eng !== undefined && this._sys !== null) eng.removeSystem(this._sys);
		this._sys = null;
		this._engine = null;
		return this;
	}

	dispose() {
		this.detach();
		this.clear();
		this._listeners = {};
		return this;
	}
};

/**
 * TriggerVolume — объёмная зона (AABB или сфера) с событиями enter/exit.
 * Может следовать за Object3D (`object`), чтобы триггер двигался вместе с
 * дверью, платформой или врагом.
 */
const TriggerVolume = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.shape = options.shape === 'sphere' ? 'sphere' : 'box';
		this.position = new Vector3();
		this.size = new Vector3(1, 1, 1);
		this.radius = 1;
		this.quaternion = new Quaternion();
		this.object = options.object !== undefined && options.object !== null ? options.object : null;
		this.enabled = options.enabled !== false;
		this.once = options.once === true;
		this._consumed = false;
		this._inside = new Set();
		this._targets = new Set();
		this._sys = null;
		this._engine = null;
		this._world = new Matrix4();
		this._inv = new Matrix4();
		this._local = new Vector3();
		this._targetPos = new Vector3();
		this._scale = new Vector3(1, 1, 1);
		this.configure(options);
		if (Array.isArray(options.targets)) for (const target of options.targets) this.add(target);
	}

	configure(options = {}) {
		if (options.position !== undefined) this.position.fromArray(options.position);
		if (options.size !== undefined) this.size.fromArray(options.size);
		if (options.radius !== undefined) this.radius = Number(options.radius);
		if (options.rotation !== undefined) {
			this.quaternion.setFromEuler(new THREE.Euler().fromArray(options.rotation));
		} else if (options.quaternion !== undefined) {
			this.quaternion.fromArray(options.quaternion);
		}
		if (this.shape === 'box') {
			if (!(this.size.x > 0) || !(this.size.y > 0) || !(this.size.z > 0)) {
				throw new RangeError('TriggerVolume: size должен быть положительным');
			}
		} else if (!(this.radius > 0)) {
			throw new RangeError('TriggerVolume: radius должен быть > 0');
		}
		return this;
	}

	add(target) {
		if (target === null || target === undefined) throw new TypeError('TriggerVolume: нужна цель');
		this._targets.add(target);
		return this;
	}

	remove(target) {
		this._targets.delete(target);
		this._inside.delete(target);
		return this;
	}

	clearTargets() {
		this._targets.clear();
		this._inside.clear();
		return this;
	}

	contains(target) {
		if (target === null || target === undefined) return false;
		if (typeof target.getWorldPosition === 'function') target.getWorldPosition(this._targetPos);
		else this._targetPos.set(target.x || 0, target.y || 0, target.z || 0);
		if (this.object !== null) {
			this.object.updateWorldMatrix(true, false);
			this._world.copy(this.object.matrixWorld);
		} else {
			this._world.compose(this.position, this.quaternion, this._scale);
		}
		this._inv.copy(this._world).invert();
		this._local.copy(this._targetPos).applyMatrix4(this._inv);
		if (this.shape === 'sphere') return this._local.lengthSq() <= this.radius * this.radius;
		return Math.abs(this._local.x) <= this.size.x * 0.5 &&
			Math.abs(this._local.y) <= this.size.y * 0.5 &&
			Math.abs(this._local.z) <= this.size.z * 0.5;
	}

	update() {
		if (!this.enabled) {
			if (this._inside.size > 0) this._exitAll();
			return this;
		}
		const inside = new Set();
		for (const target of this._targets) {
			if (!this.contains(target)) continue;
			inside.add(target);
			if (!this._inside.has(target)) {
				this._inside.add(target);
				this.dispatchEvent({ type: 'enter', object: target, trigger: this });
			}
		}
		const previous = new Set(this._inside);
		for (const target of previous) {
			if (inside.has(target)) continue;
			this._inside.delete(target);
			this.dispatchEvent({ type: 'exit', object: target, trigger: this });
		}
		if (this.once && inside.size > 0) {
			this._consumed = true;
			this.enabled = false;
			this._inside.clear();
		}
		return this;
	}

	_exitAll() {
		const previous = new Set(this._inside);
		for (const target of previous) this.dispatchEvent({ type: 'exit', object: target, trigger: this });
		this._inside.clear();
	}

	setEnabled(value) {
		this.enabled = value === true;
		if (!this.enabled && this._inside.size > 0) this._exitAll();
		return this;
	}

	reset() {
		this._inside.clear();
		this._consumed = false;
		this.enabled = true;
		return this;
	}

	attach(engine, priority = 30) {
		this.detach(this._engine);
		this._engine = engine;
		this._sys = { update: () => this.update() };
		engine.addSystem(this._sys, priority);
		return this;
	}

	detach(engine) {
		const eng = engine !== undefined && engine !== null ? engine : this._engine;
		if (eng !== null && eng !== undefined && this._sys !== null) eng.removeSystem(this._sys);
		this._sys = null;
		this._engine = null;
		return this;
	}

	dispose() {
		this.detach();
		this.clearTargets();
		this._listeners = {};
		return this;
	}
};

/**
 * Inventory — стековый инвентарь без DOM: предметы, лимиты, события и JSON.
 * `capacity` ограничивает число разных предметов, `maxStack` — количество
 * одного предмета в стеке.
 */
const Inventory = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.capacity = Number.isSafeInteger(options.capacity) && options.capacity >= 0 ? options.capacity : Infinity;
		this.maxStack = Number.isSafeInteger(options.maxStack) && options.maxStack >= 1 ? options.maxStack : 99;
		this.items = new Map();
	}

	_checkItem(item) {
		if (typeof item !== 'string' || item.trim().length === 0) {
			throw new TypeError('Inventory: имя предмета должно быть непустой строкой');
		}
		return item;
	}

	_checkCount(count) {
		if (!Number.isSafeInteger(count) || count <= 0) {
			throw new RangeError('Inventory: количество должно быть положительным целым');
		}
		return count;
	}

	add(item, count = 1) {
		this._checkItem(item);
		this._checkCount(count);
		const current = this.items.get(item) ?? 0;
		if (!this.items.has(item) && this.capacity !== Infinity && this.items.size >= this.capacity) {
			this.dispatchEvent({ type: 'full', item, requested: count, added: 0 });
			return 0;
		}
		const added = Math.min(count, Math.max(0, this.maxStack - current));
		if (added <= 0) {
			this.dispatchEvent({ type: 'full', item, requested: count, added: 0 });
			return 0;
		}
		this.items.set(item, current + added);
		this.dispatchEvent({ type: 'add', item, count: added, total: current + added });
		this.dispatchEvent({ type: 'change', item, total: current + added });
		return added;
	}

	remove(item, count = 1) {
		this._checkItem(item);
		this._checkCount(count);
		const current = this.items.get(item);
		if (current === undefined) return 0;
		const removed = Math.min(count, current);
		const total = current - removed;
		if (total === 0) this.items.delete(item);
		else this.items.set(item, total);
		this.dispatchEvent({ type: 'remove', item, count: removed, total });
		this.dispatchEvent({ type: 'change', item, total });
		return removed;
	}

	count(item) {
		return this.items.get(item) ?? 0;
	}

	has(item, count = 1) {
		this._checkCount(count);
		return this.count(item) >= count;
	}

	list() {
		const out = [];
		for (const [item, count] of this.items) out.push({ item, count });
		return out;
	}

	clear() {
		if (this.items.size === 0) return this;
		this.items.clear();
		this.dispatchEvent({ type: 'change', item: null, total: 0 });
		this.dispatchEvent({ type: 'clear', item: null, total: 0 });
		return this;
	}

	toJSON() {
		return { items: this.list() };
	}

	load(data) {
		if (data === null || typeof data !== 'object' || !Array.isArray(data.items)) {
			throw new TypeError('Inventory: ожидался объект {items:[{item,count}]}');
		}
		const next = new Map();
		for (const entry of data.items) {
			if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
				throw new TypeError('Inventory: запись предмета должна быть объектом {item,count}');
			}
			const item = this._checkItem(entry.item);
			const count = this._checkCount(entry.count);
			if (next.has(item)) throw new Error('Inventory: повтор предмета "' + item + '"');
			if (count > this.maxStack) throw new RangeError('Inventory: стек превышает maxStack');
			if (this.capacity !== Infinity && next.size >= this.capacity) {
				throw new RangeError('Inventory: превышена capacity');
			}
			next.set(item, count);
		}
		this.items = next;
		this.dispatchEvent({ type: 'load', items: this.list() });
		return this;
	}

	static fromJSON(data, options = {}) {
		return new Inventory(options).load(data);
	}

	dispose() {
		this.items.clear();
		this._listeners = {};
		return this;
	}
};

/**
 * ObjectiveManager — цели с прогрессом, завершением и сериализацией.
 * Необязательные цели не блокируют `allcomplete`.
 */
const ObjectiveManager = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.objectives = new Map();
		if (Array.isArray(options.objectives)) {
			for (const objective of options.objectives) {
				if (objective === null || typeof objective !== 'object' || typeof objective.id !== 'string') {
					throw new TypeError('ObjectiveManager: ожидается {id, ...}');
				}
				this.add(objective.id, objective);
			}
		}
	}

	add(id, options = {}) {
		if (typeof id !== 'string' || id.trim().length === 0) {
			throw new TypeError('ObjectiveManager: id цели должен быть непустой строкой');
		}
		if (this.objectives.has(id)) throw new Error('ObjectiveManager: цель уже существует: "' + id + '"');
		const target = options.target !== undefined ? options.target : 1;
		if (!Number.isSafeInteger(target) || target < 1) {
			throw new RangeError('ObjectiveManager: target должен быть положительным целым');
		}
		const count = options.count !== undefined ? options.count : 0;
		if (!Number.isSafeInteger(count) || count < 0 || count > target) {
			throw new RangeError('ObjectiveManager: count должен быть в диапазоне [0, target]');
		}
		const objective = {
			id,
			title: String(options.title !== undefined ? options.title : id),
			description: String(options.description !== undefined ? options.description : ''),
			target,
			count,
			optional: options.optional === true,
			active: options.active !== false,
			completed: count >= target,
			manager: this
		};
		this.objectives.set(id, objective);
		this.dispatchEvent({ type: 'add', objective });
		if (objective.completed) this.dispatchEvent({ type: 'complete', objective });
		return objective;
	}

	progress(id, amount = 1) {
		const objective = this.objectives.get(id);
		if (objective === undefined) throw new Error('ObjectiveManager: неизвестная цель "' + id + '"');
		if (!Number.isSafeInteger(amount) || amount < 0) {
			throw new RangeError('ObjectiveManager: amount должен быть неотрицательным целым');
		}
		if (objective.completed || !objective.active) return objective;
		const previous = objective.count;
		const next = Math.min(objective.target, previous + amount);
		if (next === previous) return objective;
		objective.count = next;
		if (next >= objective.target) objective.completed = true;
		this.dispatchEvent({ type: 'progress', objective, previous, amount: next - previous });
		if (objective.completed) this.dispatchEvent({ type: 'complete', objective });
		if (this.allComplete()) this.dispatchEvent({ type: 'allcomplete', objectives: this.list() });
		return objective;
	}

	complete(id) {
		const objective = this.objectives.get(id);
		if (objective === undefined) throw new Error('ObjectiveManager: неизвестная цель "' + id + '"');
		if (objective.completed) return objective;
		objective.active = true;
		return this.progress(id, objective.target - objective.count);
	}

	setActive(id, active) {
		const objective = this.objectives.get(id);
		if (objective === undefined) throw new Error('ObjectiveManager: неизвестная цель "' + id + '"');
		objective.active = active === true;
		if (objective.active && objective.completed && this.allComplete()) {
			this.dispatchEvent({ type: 'allcomplete', objectives: this.list() });
		}
		return this;
	}

	get(id) {
		return this.objectives.get(id) ?? null;
	}

	list() {
		const out = [];
		for (const objective of this.objectives.values()) {
			out.push({
				id: objective.id,
				title: objective.title,
				description: objective.description,
				target: objective.target,
				count: objective.count,
				optional: objective.optional,
				active: objective.active,
				completed: objective.completed
			});
		}
		return out;
	}

	isComplete(id) {
		const objective = this.objectives.get(id);
		return objective !== undefined && objective.completed;
	}

	allComplete() {
		for (const objective of this.objectives.values()) {
			if (!objective.optional && !objective.completed) return false;
		}
		return true;
	}

	reset() {
		for (const objective of this.objectives.values()) {
			objective.count = 0;
			objective.completed = false;
			objective.active = true;
		}
		this.dispatchEvent({ type: 'reset', objectives: this.list() });
		return this;
	}

	toJSON() {
		return { objectives: this.list() };
	}

	load(data) {
		if (data === null || typeof data !== 'object' || !Array.isArray(data.objectives)) {
			throw new TypeError('ObjectiveManager: ожидался объект {objectives:[...]}');
		}
		const next = new Map();
		for (const entry of data.objectives) {
			if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
				throw new TypeError('ObjectiveManager: запись цели должна быть объектом');
			}
			if (typeof entry.id !== 'string' || entry.id.trim().length === 0) {
				throw new TypeError('ObjectiveManager: id цели должен быть непустой строкой');
			}
			if (next.has(entry.id)) throw new Error('ObjectiveManager: повтор цели "' + entry.id + '"');
			const target = entry.target !== undefined ? entry.target : 1;
			const count = entry.count !== undefined ? entry.count : 0;
			if (!Number.isSafeInteger(target) || target < 1 || !Number.isSafeInteger(count) || count < 0 || count > target) {
				throw new RangeError('ObjectiveManager: неверный прогресс цели "' + entry.id + '"');
			}
			next.set(entry.id, {
				id: entry.id,
				title: String(entry.title !== undefined ? entry.title : entry.id),
				description: String(entry.description !== undefined ? entry.description : ''),
				target,
				count,
				optional: entry.optional === true,
				active: entry.active !== false,
				completed: entry.completed === true || count >= target,
				manager: this
			});
		}
		this.objectives = next;
		this.dispatchEvent({ type: 'load', objectives: this.list() });
		return this;
	}

	static fromJSON(data, options = {}) {
		const manager = new ObjectiveManager(options);
		return manager.load(data);
	}

	dispose() {
		this.objectives.clear();
		this._listeners = {};
		return this;
	}
};

/* --- GK12: игровые утилиты ----------------------------------------- */

/**
 * ObjectPool — пул повторно используемых объектов (пули, эффекты, звуки).
 * `create` обязателен; `reset` вызывается при выдаче, `dispose` — при
 * переполнении и очистке. `maxSize` ограничивает число одновременно живых
 * объектов, `initialSize` прогревает пул.
 */
const ObjectPool = class {
	constructor(options = {}) {
		if (typeof options.create !== 'function') throw new TypeError('ObjectPool: нужна функция create()');
		this.create = options.create;
		this.reset = typeof options.reset === 'function' ? options.reset : null;
		this.disposeObject = typeof options.dispose === 'function' ? options.dispose : null;
		this.maxSize = Number.isSafeInteger(options.maxSize) && options.maxSize > 0 ? options.maxSize : Infinity;
		this.initialSize = Number.isSafeInteger(options.initialSize) && options.initialSize > 0 ? options.initialSize : 0;
		this.available = [];
		this.active = new Set();
		this.created = 0;
		this.reused = 0;
		this._prewarm(this.initialSize);
	}

	_create() {
		const item = this.create();
		if (item === null || item === undefined) throw new Error('ObjectPool: create() вернул пустой объект');
		this.created++;
		return item;
	}

	_prewarm(count) {
		for (let i = 0; i < count; i++) {
			if (this.available.length >= this.maxSize) break;
			const item = this._create();
			if (this.reset !== null) this.reset(item);
			this.available.push(item);
		}
	}

	acquire() {
		if (this.active.size >= this.maxSize) return null;
		let item;
		if (this.available.length > 0) {
			item = this.available.pop();
			this.reused++;
		} else {
			item = this._create();
		}
		this.active.add(item);
		if (this.reset !== null) this.reset(item);
		return item;
	}

	release(item) {
		if (item === null || item === undefined || !this.active.has(item)) return false;
		this.active.delete(item);
		if (this.available.length < this.maxSize) this.available.push(item);
		else if (this.disposeObject !== null) this.disposeObject(item);
		return true;
	}

	releaseAll() {
		for (const item of this.active) {
			if (this.available.length < this.maxSize) this.available.push(item);
			else if (this.disposeObject !== null) this.disposeObject(item);
		}
		this.active.clear();
		return this;
	}

	stats() {
		return {
			available: this.available.length,
			active: this.active.size,
			created: this.created,
			reused: this.reused
		};
	}

	clear() {
		for (const item of this.available) if (this.disposeObject !== null) this.disposeObject(item);
		this.available.length = 0;
		for (const item of this.active) if (this.disposeObject !== null) this.disposeObject(item);
		this.active.clear();
		return this;
	}

	dispose() {
		this.clear();
		this.create = null;
		this.reset = null;
		this.disposeObject = null;
		return this;
	}
};

const TF_EASING = {
	linear: t => t,
	inQuad: t => t * t,
	outQuad: t => 1 - (1 - t) * (1 - t),
	inOutQuad: t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2,
	inCubic: t => t * t * t,
	outCubic: t => 1 - Math.pow(1 - t, 3),
	inOutCubic: t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2,
	inSine: t => 1 - Math.cos((t * Math.PI) / 2),
	outSine: t => Math.sin((t * Math.PI) / 2),
	inOutSine: t => -(Math.cos(Math.PI * t) - 1) / 2,
	outBack: t => {
		const c1 = 1.70158;
		const c3 = c1 + 1;
		return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
	},
	outElastic: t => {
		if (t === 0 || t === 1) return t;
		const c4 = (2 * Math.PI) / 3;
		return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
	}
};

/**
 * Tween — одна анимация числа или свойства объекта. Создаётся через
 * TweenManager.add(); напрямую не экспортируется.
 */
const Tween = class {
	constructor(manager, options) {
		this.manager = manager;
		this.duration = options.duration;
		this.delay = options.delay;
		this.easing = options.easing;
		this.from = options.from;
		this.to = options.to;
		this.object = options.object;
		this.property = options.property;
		this.repeat = options.repeat;
		this.yoyo = options.yoyo;
		this.onUpdate = options.onUpdate;
		this.onComplete = options.onComplete;
		this.onRepeat = options.onRepeat;
		this.elapsed = 0;
		this.value = this.from !== undefined ? this.from : 0;
		this.progress = 0;
		this.paused = false;
		this.finished = false;
		this._started = false;
		this._repeatLeft = this.repeat;
		this._from = this.from;
		this._to = this.to;
	}

	_start() {
		if (this._started) return;
		this._started = true;
		if (this.object !== null && this.property !== null) {
			if (this.from === undefined) this._from = Number(this.object[this.property]);
			if (this.to === undefined) throw new TypeError('Tween: нужно to или onUpdate');
		}
		if (!Number.isFinite(this._from) || !Number.isFinite(this._to)) {
			throw new TypeError('Tween: from/to должны быть конечными числами');
		}
	}

	_apply(t) {
		this.progress = t;
		this.value = this._from + (this._to - this._from) * this.easing(t);
		if (this.object !== null && this.property !== null) this.object[this.property] = this.value;
		if (this.onUpdate !== null) this.onUpdate(this.value, this);
	}

	update(dt) {
		if (this.finished || this.paused) return this;
		if (!(dt > 0) || !Number.isFinite(dt)) return this;
		this.elapsed += dt;
		if (this.elapsed < this.delay) return this;
		this._start();
		let active = this.elapsed - this.delay;
		let guard = 0;
		while (guard++ < 10000) {
			if (active < this.duration) {
				this._apply(this.duration > 0 ? active / this.duration : 1);
				return this;
			}
			this._apply(1);
			if (this._repeatLeft > 0 || this._repeatLeft === Infinity) {
				if (this._repeatLeft !== Infinity) this._repeatLeft--;
				active -= this.duration;
				if (this.yoyo === true) {
					const swap = this._from;
					this._from = this._to;
					this._to = swap;
				}
				if (this.onRepeat !== null) this.onRepeat(this);
				continue;
			}
			this.finished = true;
			if (this.onComplete !== null) this.onComplete(this);
			this.manager._remove(this);
			return this;
		}
		this.finished = true;
		this.manager._remove(this);
		return this;
	}

	pause() { this.paused = true; return this; }

	resume() { this.paused = false; return this; }

	kill() {
		if (this.finished) return this;
		this.finished = true;
		this.manager._remove(this);
		return this;
	}
};

/**
 * TweenManager — обновляет список твинов. Поддерживает задержку, easing,
 * повтор/yoyo, числа и свойства объекта, а также подключение к Engine.
 */
const TweenManager = class {
	constructor() {
		this.tweens = [];
		this._sys = null;
		this._engine = null;
	}

	add(options = {}) {
		const duration = options.duration !== undefined ? options.duration : 1;
		if (!Number.isFinite(duration) || duration <= 0) {
			throw new RangeError('TweenManager: duration должна быть конечным числом > 0');
		}
		const delay = options.delay !== undefined ? options.delay : 0;
		if (!Number.isFinite(delay) || delay < 0) {
			throw new RangeError('TweenManager: delay должна быть неотрицательным числом');
		}
		const repeat = options.repeat !== undefined ? options.repeat : 0;
		if (repeat !== Infinity && (!Number.isSafeInteger(repeat) || repeat < 0)) {
			throw new RangeError('TweenManager: repeat должна быть неотрицательным целым или Infinity');
		}
		let easing;
		if (typeof options.easing === 'function') easing = options.easing;
		else if (options.easing === undefined || options.easing === null) easing = TF_EASING.linear;
		else {
			easing = TF_EASING[options.easing];
			if (easing === undefined) throw new TypeError('TweenManager: неизвестный easing "' + options.easing + '"');
		}
		if (options.to === undefined || !Number.isFinite(options.to)) {
			throw new TypeError('TweenManager: to должно быть конечным числом');
		}
		if (options.from !== undefined && !Number.isFinite(options.from)) {
			throw new TypeError('TweenManager: from должно быть конечным числом');
		}
		const tween = new Tween(this, {
			duration, delay, easing,
			from: options.from !== undefined ? options.from
				: (options.object !== undefined && options.object !== null && options.property !== undefined ? undefined : 0),
			to: options.to,
			object: options.object !== undefined && options.object !== null ? options.object : null,
			property: options.property,
			repeat,
			yoyo: options.yoyo === true,
			onUpdate: typeof options.onUpdate === 'function' ? options.onUpdate : null,
			onComplete: typeof options.onComplete === 'function' ? options.onComplete : null,
			onRepeat: typeof options.onRepeat === 'function' ? options.onRepeat : null
		});
		this.tweens.push(tween);
		return tween;
	}

	update(dt) {
		if (!(dt > 0) || !Number.isFinite(dt)) return this;
		const list = this.tweens.slice();
		for (const tween of list) tween.update(dt);
		return this;
	}

	_remove(tween) {
		const index = this.tweens.indexOf(tween);
		if (index !== -1) this.tweens.splice(index, 1);
	}

	kill(tween) {
		tween.kill();
		return this;
	}

	clear() {
		for (const tween of this.tweens) tween.finished = true;
		this.tweens.length = 0;
		return this;
	}

	get length() { return this.tweens.length; }

	attach(engine, priority = 500) {
		this.detach(this._engine);
		this._engine = engine;
		this._sys = { update: dt => this.update(dt) };
		engine.addSystem(this._sys, priority);
		return this;
	}

	detach(engine) {
		const eng = engine !== undefined && engine !== null ? engine : this._engine;
		if (eng !== null && eng !== undefined && this._sys !== null) eng.removeSystem(this._sys);
		this._sys = null;
		this._engine = null;
		return this;
	}

	dispose() {
		this.detach();
		this.clear();
		return this;
	}
};

/**
 * CameraShake — тряска камеры по «травме» (trauma). update(dt) затухает,
 * apply(camera) добавляет смещение и поворот ПОСЛЕ базовой установки камеры
 * контроллером. Без сброса базовой позы смещение будет накапливаться.
 */
const CameraShake = class {
	constructor(options = {}) {
		this.trauma = 0;
		this.maxTrauma = Number.isFinite(options.maxTrauma) && options.maxTrauma > 0 ? options.maxTrauma : 1;
		this.decay = Number.isFinite(options.decay) && options.decay >= 0 ? options.decay : 1.5;
		this.frequency = Number.isFinite(options.frequency) && options.frequency > 0 ? options.frequency : 25;
		this.positionAmplitude = Number.isFinite(options.positionAmplitude) && options.positionAmplitude >= 0
			? options.positionAmplitude : 0.15;
		this.rotationAmplitude = Number.isFinite(options.rotationAmplitude) && options.rotationAmplitude >= 0
			? options.rotationAmplitude : 0.02;
		this._time = 0;
		this._offset = new Vector3();
		this._rotation = new Vector3();
	}

	addTrauma(amount) {
		const value = Number(amount);
		if (!Number.isFinite(value) || value < 0) {
			throw new RangeError('CameraShake: trauma должна быть неотрицательным числом');
		}
		this.trauma = Math.min(this.maxTrauma, this.trauma + value);
		return this;
	}

	setTrauma(value) {
		const trauma = Number(value);
		if (!Number.isFinite(trauma) || trauma < 0) {
			throw new RangeError('CameraShake: trauma должна быть неотрицательным числом');
		}
		this.trauma = Math.min(this.maxTrauma, trauma);
		return this;
	}

	update(dt) {
		if (!(dt > 0) || !Number.isFinite(dt)) dt = 0;
		this._time += dt;
		this.trauma = Math.max(0, this.trauma - this.decay * dt);
		const shake = this.trauma * this.trauma;
		if (shake <= 1e-8) {
			this._offset.set(0, 0, 0);
			this._rotation.set(0, 0, 0);
			return this;
		}
		const t = this._time * this.frequency;
		this._offset.set(
			Math.sin(t * 1.17 + 1.3),
			Math.sin(t * 1.31 + 4.1),
			Math.sin(t * 0.97 + 2.7)
		).multiplyScalar(this.positionAmplitude * shake);
		this._rotation.set(
			Math.sin(t * 1.21 + 0.7),
			Math.sin(t * 1.07 + 3.3),
			Math.sin(t * 1.33 + 5.1)
		).multiplyScalar(this.rotationAmplitude * shake);
		return this;
	}

	apply(camera) {
		if (camera === null || camera === undefined) return this;
		if (camera.position !== undefined && camera.position !== null) camera.position.add(this._offset);
		if (camera.rotation !== undefined && camera.rotation !== null) {
			camera.rotation.x += this._rotation.x;
			camera.rotation.y += this._rotation.y;
			camera.rotation.z += this._rotation.z;
		}
		return this;
	}

	reset() {
		this.trauma = 0;
		this._offset.set(0, 0, 0);
		this._rotation.set(0, 0, 0);
		return this;
	}

	dispose() {
		this.reset();
		return this;
	}
};

/**
 * WaypointPath — движение Object3D по ломаной с режимами loop/pingpong/once.
 * Точки задаются массивом [x,y,z], Vector3 или Object3D (берётся мировая
 * позиция на момент добавления). Позиция записывается в object.position,
 * то есть точки считаются в системе координат родителя объекта.
 */
const WaypointPath = class {
	constructor(options = {}) {
		this.object = options.object !== undefined && options.object !== null ? options.object : null;
		this.speed = Number.isFinite(options.speed) && options.speed >= 0 ? options.speed : 2;
		this.mode = options.mode === 'pingpong' || options.mode === 'once' ? options.mode : 'loop';
		this.onArrive = typeof options.onArrive === 'function' ? options.onArrive : null;
		this.onComplete = typeof options.onComplete === 'function' ? options.onComplete : null;
		this._points = [];
		this._lengths = [];
		this._total = 0;
		this._t = 0;
		this._finished = false;
		this._sys = null;
		this._engine = null;
		if (Array.isArray(options.waypoints)) {
			for (const point of options.waypoints) this.add(point);
		}
		if (this.object !== null && this._points.length > 0) this._apply(0);
	}

	add(point) {
		let target;
		if (point !== null && point !== undefined && typeof point.getWorldPosition === 'function') {
			target = point.getWorldPosition(new Vector3());
		} else if (Array.isArray(point)) {
			target = new Vector3(Number(point[0]), Number(point[1]), Number(point[2]));
		} else if (point !== null && point !== undefined) {
			target = new Vector3(Number(point.x), Number(point.y), Number(point.z));
		} else {
			throw new TypeError('WaypointPath: точка должна быть [x,y,z], Vector3 или Object3D');
		}
		if (!Number.isFinite(target.x) || !Number.isFinite(target.y) || !Number.isFinite(target.z)) {
			throw new TypeError('WaypointPath: координаты точки должны быть конечными числами');
		}
		this._points.push(target);
		this._recalc();
		if (this.object !== null) this._apply(this._t);
		return this;
	}

	_recalc() {
		this._lengths.length = 0;
		this._total = 0;
		for (let i = 1; i < this._points.length; i++) {
			const length = this._points[i].distanceTo(this._points[i - 1]);
			this._lengths.push(length);
			this._total += length;
		}
	}

	get length() { return this._total; }

	get finished() { return this._finished; }

	get progress() { return this._total > 0 ? this._t / this._total : 0; }

	set progress(value) {
		const progress = Number(value);
		if (!Number.isFinite(progress) || progress < 0 || progress > 1) {
			throw new RangeError('WaypointPath: progress должен быть в диапазоне [0,1]');
		}
		this._t = progress * this._total;
		this._finished = false;
		this._apply(this._t);
	}

	_pointAt(t) {
		if (this._points.length === 0) return null;
		if (this._points.length === 1) return this._points[0];
		if (t <= 0) return this._points[0];
		if (t >= this._total) return this._points[this._points.length - 1];
		let remaining = t;
		for (let i = 0; i < this._lengths.length; i++) {
			const length = this._lengths[i];
			if (remaining <= length) {
				const start = this._points[i];
				const end = this._points[i + 1];
				return _wpTmp.copy(start).lerp(end, length > 0 ? remaining / length : 0);
			}
			remaining -= length;
		}
		return this._points[this._points.length - 1];
	}

	_apply(t) {
		const point = this._pointAt(t);
		if (point !== null && this.object !== null) this.object.position.copy(point);
	}

	update(dt) {
		if (this.object === null || this._points.length < 2 || this._finished) return this;
		if (!(dt > 0) || !Number.isFinite(dt)) return this;
		const speed = Number.isFinite(this.speed) && this.speed >= 0 ? this.speed : 0;
		this._t += speed * dt;
		const total = this._total;
		if (total <= 0) return this;
		if (this.mode === 'once') {
			if (this._t >= total) {
				this._t = total;
				this._finished = true;
				this._apply(total);
				if (this.onArrive !== null) this.onArrive(this);
				if (this.onComplete !== null) this.onComplete(this);
				return this;
			}
			this._apply(this._t);
			return this;
		}
		if (this.mode === 'pingpong') {
			const cycle = total * 2;
			this._t %= cycle;
			if (this._t > total) this._t = cycle - this._t;
			this._apply(this._t);
			return this;
		}
		this._t %= total;
		this._apply(this._t);
		return this;
	}

	getCurrentPoint(target = new Vector3()) {
		const point = this._pointAt(this._t);
		return point === null ? null : target.copy(point);
	}

	reset() {
		this._t = 0;
		this._finished = false;
		this._apply(0);
		return this;
	}

	attach(engine, priority = 10) {
		this.detach(this._engine);
		this._engine = engine;
		this._sys = { update: dt => this.update(dt) };
		engine.addSystem(this._sys, priority);
		return this;
	}

	detach(engine) {
		const eng = engine !== undefined && engine !== null ? engine : this._engine;
		if (eng !== null && eng !== undefined && this._sys !== null) eng.removeSystem(this._sys);
		this._sys = null;
		this._engine = null;
		return this;
	}

	dispose() {
		this.detach();
		this._points.length = 0;
		this._lengths.length = 0;
		this._total = 0;
		this.object = null;
		this.onArrive = null;
		this.onComplete = null;
		return this;
	}
};

const _wpTmp = new Vector3();

/**
 * NpcController — патруль по WaypointPath, обнаружение цели по дистанции,
 * углу обзора и необязательному коллбэку line-of-sight, преследование и
 * возврат к текущей точке маршрута. Движение прямое, без обхода препятствий;
 * объект и цель должны находиться в одной системе координат.
 */
const NpcController = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.object = options.object !== undefined && options.object !== null ? options.object : null;
		this.path = options.path !== undefined && options.path !== null ? options.path : null;
		this.target = options.target !== undefined && options.target !== null ? options.target : null;
		this.detectionRange = Number.isFinite(options.detectionRange) && options.detectionRange >= 0
			? options.detectionRange : 8;
		this.detectionAngle = Number.isFinite(options.detectionAngle) && options.detectionAngle >= 0 && options.detectionAngle <= 360
			? options.detectionAngle : 360;
		this.loseRange = Number.isFinite(options.loseRange) && options.loseRange >= 0
			? options.loseRange : this.detectionRange * 1.5;
		this.chaseSpeed = Number.isFinite(options.chaseSpeed) && options.chaseSpeed >= 0
			? options.chaseSpeed : 3;
		this.returnSpeed = Number.isFinite(options.returnSpeed) && options.returnSpeed >= 0
			? options.returnSpeed : 2;
		this.arriveDistance = Number.isFinite(options.arriveDistance) && options.arriveDistance >= 0
			? options.arriveDistance : 0.2;
		this.lineOfSight = typeof options.lineOfSight === 'function' ? options.lineOfSight : null;
		this.onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : null;
		this.state = 'patrol';
		this._lastSeen = new Vector3();
		this._from = new Vector3();
		this._to = new Vector3();
		this._delta = new Vector3();
		this._forward = new Vector3();
		this._dir = new Vector3();
		this._goal = new Vector3();
		this._sys = null;
		this._engine = null;
	}

	setTarget(target) {
		this.target = target;
		return this;
	}

	_positionOf(value, out) {
		if (value === null || value === undefined) return out.set(0, 0, 0);
		if (typeof value.getWorldPosition === 'function') return value.getWorldPosition(out);
		return out.set(Number(value.x) || 0, Number(value.y) || 0, Number(value.z) || 0);
	}

	_canSee(range) {
		if (this.target === null) return false;
		const from = this._positionOf(this.object, this._from);
		const to = this._positionOf(this.target, this._to);
		if (from.distanceTo(to) > range) return false;
		if (this.detectionAngle < 360) {
			const forward = typeof this.object.getWorldDirection === 'function'
				? this.object.getWorldDirection(this._forward)
				: this._forward.set(0, 0, -1);
			this._dir.copy(to).sub(from);
			if (this._dir.lengthSq() > 1e-12) {
				this._dir.normalize();
				const cosine = Math.max(-1, Math.min(1, forward.dot(this._dir)));
				if (Math.acos(cosine) * 180 / Math.PI > this.detectionAngle / 2) return false;
			}
		}
		if (this.lineOfSight !== null && !this.lineOfSight(this.object, this.target)) return false;
		return true;
	}

	_setState(next) {
		if (this.state === next) return;
		const previous = this.state;
		this.state = next;
		this.dispatchEvent({ type: 'statechange', state: next, previous });
		if (this.onStateChange !== null) this.onStateChange(next, previous);
	}

	_moveToward(point, speed, dt) {
		const from = this._positionOf(this.object, this._from);
		const delta = this._delta.copy(point).sub(from);
		const distance = delta.length();
		if (distance <= this.arriveDistance) return true;
		delta.multiplyScalar(Math.min(distance, speed * dt) / distance);
		this.object.position.add(delta);
		return distance <= this.arriveDistance;
	}

	update(dt) {
		if (this.object === null || this.path === null) return this;
		if (!(dt > 0) || !Number.isFinite(dt)) return this;
		if (this.state === 'patrol') {
			if (this._canSee(this.detectionRange)) {
				this._setState('chase');
				this._positionOf(this.target, this._lastSeen);
			} else {
				this.path.update(dt);
				return this;
			}
		}
		if (this.state === 'chase') {
			if (!this._canSee(this.loseRange)) {
				this._setState('return');
				const goal = this.path.getCurrentPoint(this._goal);
				if (goal !== null && this._moveToward(goal, this.returnSpeed, dt)) {
					this._setState('patrol');
				}
				return this;
			}
			this._positionOf(this.target, this._lastSeen);
			this._moveToward(this._lastSeen, this.chaseSpeed, dt);
			return this;
		}
		if (this.state === 'return') {
			const goal = this.path.getCurrentPoint(this._goal);
			if (goal !== null && this._moveToward(goal, this.returnSpeed, dt)) {
				this._setState('patrol');
			}
			return this;
		}
		return this;
	}

	reset() {
		this._setState('patrol');
		this.path?.reset();
		this._lastSeen.set(0, 0, 0);
		return this;
	}

	attach(engine, priority = 15) {
		this.detach(this._engine);
		this._engine = engine;
		this._sys = { update: dt => this.update(dt) };
		engine.addSystem(this._sys, priority);
		return this;
	}

	detach(engine) {
		const eng = engine !== undefined && engine !== null ? engine : this._engine;
		if (eng !== null && eng !== undefined && this._sys !== null) eng.removeSystem(this._sys);
		this._sys = null;
		this._engine = null;
		return this;
	}

	dispose() {
		this.detach();
		this.object = null;
		this.path = null;
		this.target = null;
		this.lineOfSight = null;
		this.onStateChange = null;
		this._listeners = {};
		return this;
	}
};

/* --- GK4: рассеивание пропсов --------------------------------------- */

/**
 * Детерминированное инстанс-рассеивание пропсов (мечи, камни, декор):
 * случайные позиции в круге/rect с маской плотности, наклон/масштаб/yaw,
 * чанки InstancedMesh для frustum culling.
 * @returns {{group: THREE.Group, meshes: THREE.InstancedMesh[], count: number, dispose: Function}}
 */
function scatterProps(options = {}) {
	const geometry = options.geometry !== undefined && options.geometry !== null ? options.geometry : null;
	const material = options.material !== undefined && options.material !== null ? options.material : null;
	if (geometry === null || material === null) {
		throw new Error('ThreeForge: scatterProps — нужны options.geometry и options.material');
	}
	const rnd = tfGameRng(options.seed !== undefined ? options.seed : 1);
	const count = Math.max(1, options.count !== undefined ? options.count | 0 : 64);
	const center = options.center !== undefined && options.center !== null ? options.center : { x: 0, z: 0 };
	const radius = options.radius !== undefined ? options.radius : 60;
	const bounds = options.bounds !== undefined && options.bounds !== null ? options.bounds : null;
	const heightFn = options.heightFn !== undefined && options.heightFn !== null ? options.heightFn
		: (options.terrain !== undefined && options.terrain !== null ? (x, z) => options.terrain.height(x, z) : null);
	const scaleRange = options.scale !== undefined && options.scale !== null ? options.scale : [1, 1];
	const scaleMin = Array.isArray(scaleRange) ? scaleRange[0] : scaleRange;
	const scaleMax = Array.isArray(scaleRange) ? (scaleRange[1] !== undefined ? scaleRange[1] : scaleRange[0]) : scaleRange;
	const tiltMax = options.tiltMax !== undefined ? options.tiltMax : 0.12;
	const sink = options.sink !== undefined ? options.sink : 0;
	let br = options.baseRotation !== undefined && options.baseRotation !== null ? options.baseRotation : null;
	if (Array.isArray(br)) br = { x: br[0] || 0, y: br[1] || 0, z: br[2] || 0 };
	const densityFn = options.densityFn !== undefined && options.densityFn !== null ? options.densityFn : null;
	const chunkSize = options.chunkSize !== undefined ? options.chunkSize : 0;

	const placed = [];
	let guard = 0;
	while (placed.length < count && guard < count * 12) {
		guard++;
		let x, z;
		if (bounds !== null) {
			x = bounds.minX + rnd() * (bounds.maxX - bounds.minX);
			z = bounds.minZ + rnd() * (bounds.maxZ - bounds.minZ);
		} else {
			const r = Math.sqrt(rnd()) * radius;
			const a = rnd() * Math.PI * 2;
			x = center.x + Math.cos(a) * r;
			z = center.z + Math.sin(a) * r;
		}
		if (densityFn !== null) {
			const d = Math.max(0, Math.min(1, densityFn(x, z)));
			if (rnd() > d) continue;
		}
		const s0 = scaleMin + rnd() * Math.max(0, scaleMax - scaleMin);
		// heightFn может принимать масштаб инстанса третьим аргументом (F3):
		// позволяет «воткнуть» меч на нужную высоту над землёй.
		const y = heightFn !== null ? heightFn(x, z, s0) : 0;
		placed.push({
			x, y: y - sink, z,
			s: s0,
			rx: (rnd() * 2 - 1) * tiltMax,
			rz: (rnd() * 2 - 1) * tiltMax,
			ry: rnd() * Math.PI * 2
		});
	}

	const buckets = new Map();
	for (let i = 0; i < placed.length; i++) {
		const p = placed[i];
		const key = chunkSize > 0
			? Math.floor(p.x / chunkSize) + ',' + Math.floor(p.z / chunkSize) : 'all';
		let arr = buckets.get(key);
		if (arr === undefined) { arr = []; buckets.set(key, arr); }
		arr.push(p);
	}

	const group = new Group();
	const meshes = [];
	const m4 = new Matrix4();
	const q = new Quaternion();
	const eu = new THREE.Euler();
	const vP = new Vector3();
	const vS = new Vector3();
	const bx = br !== null ? (br.x || 0) : 0;
	const by = br !== null ? (br.y || 0) : 0;
	const bz = br !== null ? (br.z || 0) : 0;
	for (const arr of buckets.values()) {
		const mesh = new InstancedMesh(geometry, material, arr.length);
		for (let i = 0; i < arr.length; i++) {
			const p = arr[i];
			eu.set(p.rx + bx, p.ry + by, p.rz + bz);
			q.setFromEuler(eu);
			vP.set(p.x, p.y, p.z);
			vS.setScalar(p.s);
			m4.compose(vP, q, vS);
			mesh.setMatrixAt(i, m4);
		}
		mesh.instanceMatrix.needsUpdate = true;
		mesh.castShadow = options.castShadow !== false;
		mesh.receiveShadow = options.receiveShadow !== false;
		mesh.computeBoundingSphere();
		meshes.push(mesh);
		group.add(mesh);
	}
	return {
		group,
		meshes,
		count: placed.length,
		dispose() {
			for (let i = 0; i < meshes.length; i++) {
				group.remove(meshes[i]);
				meshes[i].dispose();
			}
			meshes.length = 0;
		}
	};
}


const TF_EMISSIVE_TIME = { value: 0 };

const TF_EMISSIVE_GLSL = `
uniform vec3 tfEmColor;
uniform float tfEmIntensity;
uniform vec4 tfEmUv;        // (scale.xy, offset.zw)
uniform vec2 tfEmScroll;    // UV в секунду
uniform vec4 tfEmAnim;      // (pulseHz, pulseAmount, flickerAmount, phase)
uniform vec4 tfEmParams;    // (fresnelPower, fresnelAmount, maskMode, unused)
uniform vec3 tfEmFresnelColor;
uniform float tfEmTime;
#ifdef TF_EM_MAP
uniform sampler2D tfEmMap;
#endif
varying vec2 vTfEmUv;
#ifdef TF_EM_INSTANCE
varying vec3 vTfEmInst;
#endif

float tfEmHash( float n ) { return fract( sin( n ) * 43758.5453123 ); }
float tfEmNoise( float x ) {
	float i = floor( x );
	float f = fract( x );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( tfEmHash( i ), tfEmHash( i + 1.0 ), f );
}
float tfEmFlicker( float t, float seed ) {
	return tfEmNoise( t * 11.0 + seed ) * 0.6 + tfEmNoise( t * 27.3 + seed * 1.7 ) * 0.4;
}

vec3 tfApplyEmissive( vec3 base, vec3 surfaceNormal, vec3 viewPosition ) {
	float phase = tfEmAnim.w;
	#ifdef TF_EM_INSTANCE
		phase += fract( dot( vTfEmInst, vec3( 12.9898, 78.233, 37.719 ) ) );
	#endif
	vec3 em = tfEmColor * tfEmIntensity;
	#ifdef TF_EM_MAP
		vec2 emUv = vTfEmUv * tfEmUv.xy + tfEmUv.zw + tfEmScroll * tfEmTime;
		vec4 emTexel = texture2D( tfEmMap, emUv );
		em *= emTexel.rgb;
		float emMask = 1.0;
		if ( tfEmParams.z > 1.5 ) {
			emMask = dot( emTexel.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
		} else if ( tfEmParams.z > 0.5 ) {
			emMask = emTexel.a;
		}
		em *= emMask;
	#endif
	float t = tfEmTime + phase * 3.7;
	float emPulse = 1.0 + tfEmAnim.y * sin( PI2 * tfEmAnim.x * t );
	float emFlick = mix( 1.0, tfEmFlicker( t, phase * 17.0 ) * 1.7, clamp( tfEmAnim.z, 0.0, 1.0 ) );
	em *= max( 0.0, emPulse ) * emFlick;
	#ifdef TF_EM_FRESNEL
		vec3 emViewDir = normalize( viewPosition );
		float emFres = pow( 1.0 - saturate( dot( surfaceNormal, emViewDir ) ), max( 0.05, tfEmParams.x ) );
		em += tfEmFresnelColor * ( emFres * tfEmParams.y * max( tfEmIntensity, 1.0 ) );
	#endif
	return base + em;
}
`;

const TF_EMISSIVE_VERT_GLSL = `
#ifdef TF_EM_INSTANCE
	vec4 tfEmInstPos = vec4( 0.0, 0.0, 0.0, 1.0 );
	#ifdef USE_INSTANCING
		tfEmInstPos = instanceMatrix * tfEmInstPos;
	#endif
	vTfEmInst = tfEmInstPos.xyz;
#endif
`;

function _tfEmissiveDefaults() {
	return {
		tfEmColor: { value: new Color(1, 1, 1) },
		tfEmIntensity: { value: 1 },
		tfEmUv: { value: new Vector4(1, 1, 0, 0) },
		tfEmScroll: { value: new Vector2(0, 0) },
		tfEmAnim: { value: new Vector4(0, 0, 0, 0) },
		tfEmParams: { value: new Vector4(3, 0, 0, 0) },
		tfEmFresnelColor: { value: new Color(1, 1, 1) },
		tfEmTime: TF_EMISSIVE_TIME
	};
}

/**
 * Включить на материале «живое» свечение (светящуюся текстуру).
 *
 * Патч компонуется с туманом/тенями/дизером и добавляет стабильный ключ кэша
 * программ (tfAddProgramCacheKey), поэтому материалы с разными опциями
 * свечения НЕ сливаются в одну шейдерную программу.
 *
 * @param {THREE.Material} material MeshStandard/Physical/Lambert/Phong/Toon.
 * @param {object} [options]
 * @param {THREE.Texture} [options.map] Текстура свечения (свой сэмплер,
 *   НЕ material.emissiveMap — штатная карта three продолжает работать).
 * @param {THREE.ColorRepresentation} [options.color=0xffffff] Цвет свечения.
 * @param {number} [options.intensity=1] HDR-сила; > 1 → попадает в bloom.
 * @param {[number,number]} [options.uvScale] / [options.uvOffset] Тайлинг.
 * @param {[number,number]} [options.scroll] Скорость UV-скролла (uv/с).
 * @param {number} [options.pulseSpeed] Гц пульсации (0 = нет).
 * @param {number} [options.pulseAmount] Глубина пульсации (0..1+).
 * @param {number} [options.flicker] Глубина мерцания (0..1).
 * @param {number} [options.phase] Фаза (для рассинхронизации экземпляров).
 * @param {'none'|'alpha'|'luma'} [options.mask] Канал маски свечения.
 * @param {object|false} [options.fresnel] { power, amount, color } — ободок.
 * @param {boolean} [options.instancePhase] Разная фаза на экземпляр InstancedMesh.
 * @returns {THREE.Material} Тот же материал (патчится на месте).
 */
function installEmissivePatch(material, options = {}) {
	if (material === undefined || material === null) return material;
	if (material.__tfEmissive === true) {
		applyEmissiveOptions(material, options);
		return material;
	}
	const fragTag = '#include <emissivemap_fragment>';
	const fragParsTag = '#include <emissivemap_pars_fragment>';
	const vertParsTag = '#include <uv_pars_vertex>';
	const vertTag = '#include <uv_vertex>';
	const probe = material.fragmentShader !== undefined ? material.fragmentShader : null;
	if (probe !== null && (probe.indexOf(fragTag) === -1 || probe.indexOf(fragParsTag) === -1)) {
		console.warn('ThreeForge: emissive-патч — материал не содержит <emissivemap_fragment> ' +
			'(нужен MeshStandard/Physical/Lambert/Phong/Toon). Для неосвещённого свечения ' +
			'используйте MeshBasicMaterial с color > 1.');
		return material;
	}
	material.__tfEmissive = true;

	const U = _tfEmissiveDefaults();
	material.__tfEmissiveUniforms = U;
	if (material.defines === undefined || material.defines === null) material.defines = {};

	const hasMap = options.map !== undefined && options.map !== null;
	if (hasMap) {
		U.tfEmMap = { value: options.map };
		material.defines.TF_EM_MAP = '';
	}
	if (options.instancePhase === true) material.defines.TF_EM_INSTANCE = '';
	const fresnel = options.fresnel !== undefined && options.fresnel !== null && options.fresnel !== false;
	if (fresnel) material.defines.TF_EM_FRESNEL = '';

	tfAddProgramCacheKey(material, 'em' + (hasMap ? 'M' : '') + (fresnel ? 'F' : '') +
		(options.instancePhase === true ? 'I' : ''));
	tfRecordPatch(material, {
		name: 'emissive',
		replay: (copy) => {
			if (copy.defines === undefined || copy.defines === null) copy.defines = {};
			copy.__tfEmissive = undefined;
			installEmissivePatch(copy, options);
		}
	});

	tfChainOnBeforeCompile(material, function (shader) {
		for (const k in U) shader.uniforms[k] = U[k];
		if (shader.fragmentShader.indexOf(fragTag) === -1 ||
			shader.fragmentShader.indexOf(fragParsTag) === -1 ||
			shader.vertexShader.indexOf(vertTag) === -1 ||
			shader.vertexShader.indexOf(vertParsTag) === -1) {
			console.warn('ThreeForge: emissive-патч — чанки не найдены, материал без свечения');
			return;
		}
		shader.vertexShader = shader.vertexShader
			.replace(vertParsTag, vertParsTag + '\nvarying vec2 vTfEmUv;\n#ifdef TF_EM_INSTANCE\nvarying vec3 vTfEmInst;\n#endif')
			.replace(vertTag, vertTag + '\nvTfEmUv = uv;\n' + TF_EMISSIVE_VERT_GLSL);
		shader.fragmentShader = shader.fragmentShader
			.replace(fragParsTag, fragParsTag + '\n' + TF_EMISSIVE_GLSL)
			.replace(fragTag, fragTag +
				'\n\ttotalEmissiveRadiance = tfApplyEmissive( totalEmissiveRadiance, normal, vViewPosition );');
	});

	applyEmissiveOptions(material, options);
	return material;
}

/**
 * Обновить параметры уже пропатченного материала (без рекомпиляции, если не
 * меняются define'ы: map/fresnel/instancePhase задаются один раз).
 */
function applyEmissiveOptions(material, options = {}) {
	const U = material.__tfEmissiveUniforms;
	if (U === undefined || U === null) {
		console.warn('ThreeForge: applyEmissiveOptions — материал не пропатчен (сначала installEmissivePatch)');
		return material;
	}
	if (options.color !== undefined) U.tfEmColor.value.set(options.color);
	if (options.intensity !== undefined) U.tfEmIntensity.value = options.intensity;
	if (options.uvScale !== undefined) { U.tfEmUv.value.x = options.uvScale[0]; U.tfEmUv.value.y = options.uvScale[1]; }
	if (options.uvOffset !== undefined) { U.tfEmUv.value.z = options.uvOffset[0]; U.tfEmUv.value.w = options.uvOffset[1]; }
	if (options.scroll !== undefined) U.tfEmScroll.value.set(options.scroll[0], options.scroll[1]);
	if (options.pulseSpeed !== undefined) U.tfEmAnim.value.x = options.pulseSpeed;
	if (options.pulseAmount !== undefined) U.tfEmAnim.value.y = options.pulseAmount;
	if (options.flicker !== undefined) U.tfEmAnim.value.z = options.flicker;
	if (options.phase !== undefined) U.tfEmAnim.value.w = options.phase;
	if (options.mask !== undefined) {
		U.tfEmParams.value.z = options.mask === 'alpha' ? 1 : (options.mask === 'luma' ? 2 : 0);
	}
	if (options.fresnel !== undefined && options.fresnel !== null && options.fresnel !== false) {
		const f = options.fresnel;
		if (f.power !== undefined) U.tfEmParams.value.x = f.power;
		if (f.amount !== undefined) U.tfEmParams.value.y = f.amount;
		if (f.color !== undefined) U.tfEmFresnelColor.value.set(f.color);
	}
	if (options.map !== undefined && options.map !== null) {
		if (U.tfEmMap === undefined) U.tfEmMap = { value: options.map };
		else U.tfEmMap.value = options.map;
	}
	return material;
}

const EmissiveManager = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.time = options.time !== undefined ? options.time : 0;
		this.timeUniform = TF_EMISSIVE_TIME;
		this.materials = [];
		this._tweens = [];
		this.autoTime = options.autoTime !== false;
		TF_EMISSIVE_TIME.value = this.time;
	}

	register(material) {
		if (material === undefined || material === null) return material;
		if (material.__tfEmissive !== true) installEmissivePatch(material, {});
		if (this.materials.indexOf(material) === -1) this.materials.push(material);
		return material;
	}

	unregister(material) {
		const i = this.materials.indexOf(material);
		if (i !== -1) this.materials.splice(i, 1);
		for (let k = this._tweens.length - 1; k >= 0; k--) if (this._tweens[k].material === material) this._tweens.splice(k, 1);
		return this;
	}

	/** Мгновенная сила свечения (без анимации). */
	setIntensity(material, v) {
		const U = material !== undefined && material !== null ? material.__tfEmissiveUniforms : null;
		if (U === undefined || U === null) return this;
		U.tfEmIntensity.value = v;
		return this;
	}

	/**
	 * Плавная смена силы свечения.
	 * @param {THREE.Material} material
	 * @param {number} to Целевая интенсивность.
	 * @param {number} [time=0.4] Секунды.
	 * @param {string} [easing='smooth'] 'linear'|'smooth'|'exp'.
	 */
	fadeIntensity(material, to, time = 0.4, easing = 'smooth') {
		const U = material !== undefined && material !== null ? material.__tfEmissiveUniforms : null;
		if (U === undefined || U === null) return this;
		this._tweens.push({
			material, uniform: U.tfEmIntensity, from: U.tfEmIntensity.value, to,
			t: 0, time: Math.max(1e-4, time), easing, kind: 'intensity'
		});
		return this;
	}

	/**
	 * Вспышка (взрыв, выстрел, удар): аддитивный пик силы с экспоненциальным
	 * спадом. Не конфликтует с fadeIntensity (пишет в отдельный множитель).
	 * @param {THREE.Material} material
	 * @param {number} [power=4] Высота пика (добавка к intensity).
	 * @param {number} [duration=0.3] Секунды.
	 */
	flash(material, power = 4, duration = 0.3) {
		const U = material !== undefined && material !== null ? material.__tfEmissiveUniforms : null;
		if (U === undefined || U === null) return this;
		this._tweens.push({
			material, uniform: U.tfEmIntensity, base: U.tfEmIntensity.value,
			power, t: 0, time: Math.max(1e-4, duration), kind: 'flash'
		});
		return this;
	}

	setTime(t) {
		this.time = t;
		TF_EMISSIVE_TIME.value = t;
		return this;
	}

	update(dt) {
		if (!(dt > 0)) dt = 1 / 60;
		if (this.autoTime === true) {
			this.time += dt;
			TF_EMISSIVE_TIME.value = this.time;
		}
		const tw = this._tweens;
		for (let i = tw.length - 1; i >= 0; i--) {
			const a = tw[i];
			a.t += dt;
			const p = Math.min(1, a.t / a.time);
			if (a.kind === 'flash') {
				const env = p < 0.08 ? p / 0.08 : Math.pow(1 - (p - 0.08) / 0.92, 2.4);
				a.uniform.value = a.base + a.power * Math.max(0, env);
			} else {
				const e = a.easing === 'linear' ? p : (a.easing === 'exp' ? 1 - Math.pow(1 - p, 3) : p * p * (3 - 2 * p));
				a.uniform.value = a.from + (a.to - a.from) * e;
			}
			if (p >= 1) {
				if (a.kind === 'flash') a.uniform.value = a.base;
				tw.splice(i, 1);
			}
		}
		return this;
	}

	getStats() {
		return { materials: this.materials.length, tweens: this._tweens.length, time: this.time };
	}

	dispose() {
		this.materials.length = 0;
		this._tweens.length = 0;
		return this;
	}
};

const EMISSIVE_TEXTURE_KINDS = ['glow', 'stripes', 'cells', 'grid', 'runes', 'noise', 'windows', 'scanline'];

/**
 * @param {string} [kind='glow'] Один из EMISSIVE_TEXTURE_KINDS.
 * @param {number} [size=256]
 * @param {{color?:THREE.ColorRepresentation, seed?:number, scale?:number,
 *   alphaMask?:boolean}} [options]
 * @returns {THREE.DataTexture}
 */
function createEmissiveTexture(kind = 'glow', size = 256, options = {}) {
	const n = Math.max(8, size | 0);
	const data = new Uint8Array(n * n * 4);
	const rnd = createPRNG(options.seed !== undefined ? options.seed : 1337);
	const seedK = rnd() * 1000;
	const col = new Color(options.color !== undefined ? options.color : 0xffffff);
	const scale = options.scale !== undefined ? options.scale : 1;
	const alphaMask = options.alphaMask === true;
	const k = EMISSIVE_TEXTURE_KINDS.indexOf(kind) !== -1 ? kind : 'glow';

	const put = (x, y, r, g, b, a) => {
		const o = (y * n + x) * 4;
		data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = a;
	};

	for (let y = 0; y < n; y++) {
		for (let x = 0; x < n; x++) {
			const u = (x + 0.5) / n, v = (y + 0.5) / n;
			let m = 0;
			switch (k) {
				case 'glow': {
					const dx = (u - 0.5) * 2, dy = (v - 0.5) * 2;
					const d = Math.sqrt(dx * dx + dy * dy) * scale;
					m = Math.max(0, 1 - d);
					m = m * m * (3 - 2 * m);
					break;
				}
				case 'stripes': {
					const s = Math.sin(v * Math.PI * 2 * 6 * scale) * 0.5 + 0.5;
					m = Math.pow(s, 6);
					break;
				}
				case 'cells': {
					const cs = 4 * scale;
					const cx = Math.floor(u * cs), cy = Math.floor(v * cs);
					const fx = u * cs - cx - 0.5, fy = v * cs - cy - 0.5;
					const d = Math.sqrt(fx * fx + fy * fy) * 2;
					m = Math.max(0, 1 - d);
					m *= 0.4 + 0.6 * _lfHash1(cx * 12.9898 + cy * 78.233 + seedK);
					break;
				}
				case 'grid': {
					const cs = Math.max(1, 8 * scale);
					const cellPx = n / cs;
					const lw = Math.max(1, cellPx * 0.14);
					const distX = (0.5 - Math.abs((u * cs) % 1 - 0.5)) * cellPx;
					const distY = (0.5 - Math.abs((v * cs) % 1 - 0.5)) * cellPx;
					const half = cellPx * 0.5;
					const lineX = 1 - Math.min(1, Math.max(0, (half - distX) / lw));
					const lineY = 1 - Math.min(1, Math.max(0, (half - distY) / lw));
					m = Math.max(lineX, lineY);
					break;
				}
				case 'runes': {
					const cs = 6 * scale;
					const cx = Math.floor(u * cs), cy = Math.floor(v * cs);
					const on = _lfHash1(cx * 3.1 + cy * 17.7 + seedK) > 0.55;
					const fx = Math.abs((u * cs) % 1 - 0.5) * 2;
					const fy = Math.abs((v * cs) % 1 - 0.5) * 2;
					const bar = (1 - Math.pow(fx, 8)) * (1 - Math.pow(fy, 2));
					const cross = (1 - Math.pow(fy, 12)) * (1 - Math.pow(fx, 1.4)) *
						(_lfHash1(cx * 7.7 + cy * 3.3 + seedK) > 0.5 ? 1 : 0);
					m = on ? Math.max(bar, cross) * 0.9 : 0;
					break;
				}
				case 'noise': {
					m = Math.pow(_lfHash1(x * 12.9898 + y * 78.233 + seedK), 2.2);
					break;
				}
				case 'windows': {
					const cs = 8 * scale;
					const cx = Math.floor(u * cs), cy = Math.floor(v * cs);
					const fx = (u * cs) % 1, fy = (v * cs) % 1;
					const inner = (fx > 0.2 && fx < 0.8 && fy > 0.15 && fy < 0.85) ? 1 : 0;
					const on = _lfHash1(cx * 4.7 + cy * 91.3 + seedK) > 0.45;
					m = inner && on ? 0.65 + 0.35 * _lfHash1(cx * 1.7 + cy * 3.9 + seedK) : 0;
					break;
				}
				case 'scanline':
				default: {
					const s = Math.sin((v * 40 + u * 2) * Math.PI * scale) * 0.5 + 0.5;
					m = Math.pow(s, 3) * (0.35 + 0.65 * (1 - Math.abs(u - 0.5) * 2));
					break;
				}
			}
			m = Math.max(0, Math.min(1, m));
			const a = alphaMask ? Math.round(m * 255) : 255;
			put(x, y,
				Math.round(col.r * m * 255),
				Math.round(col.g * m * 255),
				Math.round(col.b * m * 255),
				a);
		}
	}
	const tex = new DataTexture(data, n, n, RGBAFormat, UnsignedByteType);
	tex.colorSpace = SRGBColorSpace;
	tex.wrapS = tex.wrapT = RepeatWrapping;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.magFilter = LinearFilter;
	tex.generateMipmaps = true;
	tex.needsUpdate = true;
	return tex;
}

/**
 * Удобный конструктор «светящегося» материала: MeshStandardMaterial с
 * установленным emissive-патчем.
 *
 * @param {object} [options] См. installEmissivePatch + { roughness, metalness,
 *   color, emissive, emissiveIntensity, side, transparent }.
 * @returns {THREE.MeshStandardMaterial}
 */
function createEmissiveMaterial(options = {}) {
	const mat = new MeshStandardMaterial({
		color: options.color !== undefined ? options.color : 0x0a0a0c,
		roughness: options.roughness !== undefined ? options.roughness : 0.55,
		metalness: options.metalness !== undefined ? options.metalness : 0.0,
		side: options.side !== undefined ? options.side : THREE.FrontSide,
		transparent: options.transparent === true,
		emissive: options.emissive !== undefined ? options.emissive : 0x000000,
		emissiveIntensity: options.emissiveIntensity !== undefined ? options.emissiveIntensity : 1
	});
	if (options.emissiveMap !== undefined && options.emissiveMap !== null) mat.emissiveMap = options.emissiveMap;
	installEmissivePatch(mat, options);
	return mat;
}

const TF_FOG_GLSL = `
uniform vec3 tfFogColor;
uniform vec4 tfFogParams;
uniform vec4 tfFogHeight;
uniform vec4 tfFogInscatter;
uniform vec3 tfFogSunDir;

// Базовый фактор по view-глубине. Линейная ветка 1:1 совпадает со встроенным
// three.js (smoothstep по vFogDepth), exp2 — с FOG_EXP2. Смешиваются униформой:
// смена режима/плотности — без рекомпиляции программ.
float tfFogBaseFactor( float viewDepth ) {
	float fLin = smoothstep( tfFogParams.x, tfFogParams.y, viewDepth );
	float fExp = 1.0 - exp( - tfFogParams.z * tfFogParams.z * viewDepth * viewDepth );
	return mix( fLin, fExp, tfFogParams.w );
}

// Аналитический height-fog: плотность rho(y) = density * exp( -falloff * (y - base) ).
// Точный интеграл вдоль луча камера -> worldPos: при b = falloff*dir.y
//   I = e^{-a} * (1 - e^{-b*D}) / b,  a = falloff*(camY - base), D = |worldPos-cam|
// (при b -> 0 предел I = e^{-a} * D). Экспоненты клампятся от переполнения.
float tfFogHeightFactor( vec3 worldPos ) {
	vec3 d = worldPos - cameraPosition;
	float dist = length( d );
	if ( dist < 1e-4 ) return 0.0;
	vec3 dir = d / dist;
	float a = tfFogHeight.y * ( cameraPosition.y - tfFogHeight.z );
	float b = tfFogHeight.y * dir.y;
	float e0 = exp( clamp( -a, -30.0, 30.0 ) );
	float integral;
	if ( abs( b ) < 1e-5 ) {
		integral = e0 * dist;
	} else {
		float e1 = exp( clamp( -a - b * dist, -30.0, 30.0 ) );
		integral = ( e0 - e1 ) / b;
	}
	integral = clamp( integral, 0.0, 1e4 );
	return clamp( 1.0 - exp( - tfFogHeight.x * integral ), 0.0, 1.0 );
}

// Итоговый фактор: база ⊕ height-слой по непрозрачности (T = T_base * T_height).
// Ветвление по униформе — когерентное, при weight=0 слой бесплатный.
float tfFogFactor( vec3 worldPos, float viewDepth ) {
	float f = tfFogBaseFactor( viewDepth );
	if ( tfFogHeight.w > 0.0 ) {
		float fh = tfFogHeightFactor( worldPos ) * tfFogHeight.w;
		f = clamp( 1.0 - ( 1.0 - f ) * ( 1.0 - fh ), 0.0, 1.0 );
	}
	return f;
}

// Цвет тумана с инсаттерингом солнца: s^8 — три умножения вместо pow().
vec3 tfFogColorFor( vec3 worldPos ) {
	vec3 dir = normalize( worldPos - cameraPosition + vec3( 1e-6 ) );
	float s = max( dot( dir, tfFogSunDir ), 0.0 );
	s *= s; s *= s; s *= s;
	return tfFogColor + tfFogInscatter.rgb * ( s * tfFogInscatter.a );
}

vec3 tfApplyFog( vec3 color, vec3 worldPos, float viewDepth ) {
	return mix( color, tfFogColorFor( worldPos ), tfFogFactor( worldPos, viewDepth ) );
}

// Для аддитивных шейдеров (вспышки, огонь): туман не подмешивает цвет,
// а ослабляет вклад источника пропорционально прозрачности среды.
float tfFogTransmittance( vec3 worldPos, float viewDepth ) {
	return 1.0 - tfFogFactor( worldPos, viewDepth );
}
`;

function installFogPatch(material, fog) {
	if (material.__tfFogPatched === true) return material;
	if (fog === undefined || fog === null || fog.uniforms === undefined) {
		console.warn('ThreeForge: installFogPatch — нужен FogManager (или объект с .uniforms); материал останется на встроенном тумане three');
		return material;
	}
	material.__tfFogPatched = true;
	tfAddProgramCacheKey(material, 'fog');
	tfRecordPatch(material, { name: 'fog', replay: (copy) => installFogPatch(copy, fog) });
	const U = fog.uniforms;
	tfChainOnBeforeCompile(material, function (shader, renderer) {
		shader.uniforms.tfFogColor = U.tfFogColor;
		shader.uniforms.tfFogParams = U.tfFogParams;
		shader.uniforms.tfFogHeight = U.tfFogHeight;
		shader.uniforms.tfFogInscatter = U.tfFogInscatter;
		shader.uniforms.tfFogSunDir = U.tfFogSunDir;

		const parsV = '#include <fog_pars_vertex>';
		const vertV = '#include <fog_vertex>';
		const parsF = '#include <fog_pars_fragment>';
		const fragF = '#include <fog_fragment>';
		if (shader.vertexShader.indexOf(parsV) === -1 || shader.vertexShader.indexOf(vertV) === -1 ||
			shader.fragmentShader.indexOf(parsF) === -1 || shader.fragmentShader.indexOf(fragF) === -1) {
			console.warn('ThreeForge: fog patch — fog-чанки не найдены, материал останется на встроенном тумане');
			return;
		}
		shader.vertexShader = shader.vertexShader
			.replace(parsV, parsV + '\n#ifdef USE_FOG\n\tvarying vec3 vTfFogWorld;\n#endif')
			.replace(vertV, vertV + `
#ifdef USE_FOG
	vec4 tfFogWorld4 = vec4( transformed, 1.0 );
	#ifdef USE_BATCHING
		tfFogWorld4 = batchingMatrix * tfFogWorld4;
	#endif
	#ifdef USE_INSTANCING
		tfFogWorld4 = instanceMatrix * tfFogWorld4;
	#endif
	vTfFogWorld = ( modelMatrix * tfFogWorld4 ).xyz;
#endif`);
		shader.fragmentShader = shader.fragmentShader
			.replace(parsF, parsF + '\n#ifdef USE_FOG\nvarying vec3 vTfFogWorld;\n' + TF_FOG_GLSL + '\n#endif')
			.replace(fragF, `
#ifdef USE_FOG
	gl_FragColor.rgb = tfApplyFog( gl_FragColor.rgb, vTfFogWorld, vFogDepth );
#endif`);
	});
	return material;
}

const FOG_PRESETS = {
	clear: {
		label: 'ясно',
		near: 60, far: 448, density: 0.0022, mode: 0,
		hDensity: 0, hFalloff: 0.05, hWeight: 0,
		tint: new Color(0xffffff), tintAmt: 0,
		inscatter: 0.28, skyFog: 0
	},
	haze: {
		label: 'дымка',
		near: 24, far: 300, density: 0.0042, mode: 0.35,
		hDensity: 0.010, hFalloff: 0.05, hWeight: 0.30,
		tint: new Color(0xdfe6ee), tintAmt: 0.25,
		inscatter: 0.40, skyFog: 0.18
	},
	fog: {
		label: 'туман',
		near: 8, far: 180, density: 0.0125, mode: 0.85,
		hDensity: 0.030, hFalloff: 0.055, hWeight: 0.65,
		tint: new Color(0xc9d2dc), tintAmt: 0.45,
		inscatter: 0.50, skyFog: 0.55
	},
	dense: {
		label: 'плотный туман',
		near: 2, far: 86, density: 0.030, mode: 1,
		hDensity: 0.055, hFalloff: 0.07, hWeight: 0.90,
		tint: new Color(0xb9c2cc), tintAmt: 0.60,
		inscatter: 0.55, skyFog: 0.85
	}
};
const FOG_PRESET_ORDER = ['auto', 'clear', 'haze', 'fog', 'dense'];
const _fogAutoTint = new Color(0xc6cfda);

const _fogFarSteps = [36, 56, 84, 120, 170, 240, 340, 480, 640, 900, 1400, 3000];

const FogManager = class extends EventDispatcher {
	/**
	 * @param {object} [options]
	 * @param {boolean} [options.enabled=true] общий туман материалов/неба/облаков.
	 * @param {number} [options.distanceScale=1] >0: near/far × scale,
	 *   density/heightDensity ÷ scale; подводные расстояния не масштабируются.
	 */
	constructor(options = {}) {
		super();
		this.scene = options.scene || null;
		this.camera = options.camera || null;
		this.sunCycle = options.sunCycle || null;
		this.baseColor = options.baseColor || null;
		this.sky = options.sky || null;
		this.skyRadius = options.skyRadius !== undefined ? options.skyRadius : 2400;
		this.skyUniforms = options.skyUniforms || null;
		this.waterLevel = options.waterLevel !== undefined ? options.waterLevel : 0;
		this.heightBase = options.heightBase !== undefined ? options.heightBase : 0;
		this.baseFar = options.baseFar !== undefined ? options.baseFar : 3000;
		this.responseTime = options.responseTime !== undefined ? options.responseTime : 0.9;
		this.adaptiveFar = options.adaptiveFar !== undefined ? options.adaptiveFar : true;
		this.inscatterBoost = options.inscatterBoost !== undefined ? options.inscatterBoost : 1;
		this.enabled = options.enabled !== false;
		this.distanceScale = options.distanceScale !== undefined ? options.distanceScale : 1;
		if (!Number.isFinite(this.distanceScale) || this.distanceScale <= 0) {
			throw new RangeError('FogManager: distanceScale должен быть конечным числом > 0');
		}
		this.shaderColorSpace = options.shaderColorSpace === 'linear' ? 'linear' : 'srgb';

		this.preset = 'auto';
		this.submerge = 0;
		this.weather = null;
		this.visibility = this.baseFar;
		this.stats = { farUpdates: 0 };

		this.uniforms = {
			tfFogColor: { value: new Color(0x9fc0dd) },
			tfFogParams: { value: new Vector4(60, 448, 0.0022, 0) },
			tfFogHeight: { value: new Vector4(0, 0.05, this.heightBase, 0) },
			tfFogInscatter: { value: new Vector4(1, 0.95, 0.85, 0.28) },
			tfFogSunDir: { value: this.sunCycle !== null ? this.sunCycle.sunDirection : new Vector3(0, 1, 0) }
		};

		this._cur = {
			near: 60, far: 448, density: 0.0022, mode: 0,
			hDensity: 0, hFalloff: 0.05, hWeight: 0,
			tintAmt: 0, inscatter: 0.28, skyFog: 0
		};
		this._curColor = new Color(0x9fc0dd);
		this._target = {
			near: 60, far: 448, density: 0.0022, mode: 0,
			hDensity: 0, hFalloff: 0.05, hWeight: 0,
			tintAmt: 0, inscatter: 0.28, skyFog: 0,
			tint: new Color(0xffffff)
		};
		this._underwater = {
			near: 1, far: 46, density: 0.05, mode: 1,
			hWeight: 0, inscatter: 0.05, skyFog: 0.92,
			color: new Color(0x14425c)
		};
		this._finalColor = new Color();
		this._committed = { near: 60, far: 448, density: 0.0022, mode: 0, hWeight: 0, skyFog: 0, inscatter: 0.28 };
		this._tmpColor = new Color();
		this._sunSrgb = new Color();
		this._baseColorScratch = new Color(0x9fc0dd);
		this._farSteps = _fogFarSteps;
		this._farIdx = _fogFarSteps.length - 1;

		this.setPreset(options.preset || 'auto', true);
	}

	get presetLabel() {
		return this.preset === 'auto' ? 'авто' : (FOG_PRESETS[this.preset] !== undefined ? FOG_PRESETS[this.preset].label : this.preset);
	}

	get isUnderwater() { return this.submerge > 0.5; }

	setShaderColorSpace(mode) {
		this.shaderColorSpace = mode === 'linear' ? 'linear' : 'srgb';
		return this;
	}

	/** Включить туман одновременно для материалов, неба и облаков. */
	setEnabled(value) {
		this.enabled = value !== false;
		this._commit();
		return this;
	}

	/** Масштаб расстояний атмосферы; подводный слой сохраняет свои размеры. */
	setDistanceScale(value) {
		if (!Number.isFinite(value) || value <= 0) {
			throw new RangeError('FogManager: distanceScale должен быть конечным числом > 0');
		}
		this.distanceScale = value;
		this._commit();
		return this;
	}

	setPreset(name, immediate = false) {
		if (name !== 'auto' && FOG_PRESETS[name] === undefined) {
			console.warn('ThreeForge: FogManager — неизвестный пресет тумана: ' + name);
			return this;
		}
		this.preset = name;
		if (immediate === true) {
			if (this.camera !== null) {
				this.submerge = this.camera.position.y < this.waterLevel ? 1 : 0;
			}
			this._computeTarget(this._target);
			const c = this._cur, P = this._target;
			c.near = P.near; c.far = P.far; c.density = P.density; c.mode = P.mode;
			c.hDensity = P.hDensity; c.hFalloff = P.hFalloff; c.hWeight = P.hWeight;
			c.tintAmt = P.tintAmt; c.inscatter = P.inscatter; c.skyFog = P.skyFog;
			this._readBaseColor();
			this._curColor.copy(this._baseColorScratch).lerp(P.tint, P.tintAmt);
			this._commit();
		}
		this.dispatchEvent({ type: 'preset', preset: name, label: this.presetLabel });
		return this;
	}

	cyclePreset() {
		const i = FOG_PRESET_ORDER.indexOf(this.preset);
		return this.setPreset(FOG_PRESET_ORDER[(i + 1) % FOG_PRESET_ORDER.length]);
	}

	_computeTarget(P) {
		if (this.preset !== 'auto') {
			const p = FOG_PRESETS[this.preset];
			P.near = p.near; P.far = p.far; P.density = p.density; P.mode = p.mode;
			P.hDensity = p.hDensity; P.hFalloff = p.hFalloff; P.hWeight = p.hWeight;
			P.tintAmt = p.tintAmt; P.inscatter = p.inscatter; P.skyFog = p.skyFog;
			P.tint.copy(p.tint);
			return this._applyWeatherInfluence(P);
		}
		const c = FOG_PRESETS.clear;
		const sc = this.sunCycle;
		let morning = 0, evening = 0, sunset = 0, day = 1;
		if (sc !== null && sc !== undefined) {
			let d6 = Math.abs(sc.time - 6); d6 = Math.min(d6, 24 - d6);
			morning = Math.exp(-(d6 * d6) / (2.1 * 2.1));
			let d18 = Math.abs(sc.time - 18.5); d18 = Math.min(d18, 24 - d18);
			evening = 0.28 * Math.exp(-(d18 * d18) / (1.4 * 1.4));
			sunset = sc.sunsetFactor;
			day = sc.dayFactor;
		}
		const k = Math.min(1, morning + evening);
		P.near = c.near + (10 - c.near) * k;
		P.far = c.far + (250 - c.far) * k;
		P.density = c.density + (0.011 - c.density) * k;
		P.mode = 0.75 * k;
		P.hDensity = 0.004 + (0.05 - 0.004) * morning;
		P.hFalloff = 0.05;
		P.hWeight = Math.min(1, 0.9 * morning + 0.25 * evening);
		P.tint.copy(_fogAutoTint);
		P.tintAmt = 0.42 * k;
		P.inscatter = (0.24 + 0.5 * sunset) * (0.15 + 0.85 * day);
		P.skyFog = 0.62 * k;
		return this._applyWeatherInfluence(P);
	}

	_applyWeatherInfluence(P) {
		const w = this.weather;
		if (w === null || w === undefined) return P;
		const rain = w.rain > 0 ? w.rain : 0;
		const snow = w.snow > 0 ? w.snow : 0;
		if (rain < 0.002 && snow < 0.002) return P;
		P.far *= 1 - 0.45 * rain;
		P.near *= 1 - 0.5 * rain;
		P.density += 0.008 * rain;
		P.mode = Math.min(1, P.mode + 0.5 * rain);
		P.skyFog = Math.min(1, P.skyFog + 0.35 * rain);
		P.inscatter *= 1 - 0.6 * rain;
		P.far *= 1 - 0.35 * snow;
		P.density += 0.006 * snow;
		P.skyFog = Math.min(1, P.skyFog + 0.3 * snow);
		P.hDensity = Math.max(P.hDensity, 0.03 * snow);
		P.hWeight = Math.min(1, P.hWeight + 0.4 * snow);
		P.tintAmt = Math.min(1, P.tintAmt + 0.35 * snow);
		return P;
	}

	_readBaseColor() {
		if (this.baseColor !== null) this._baseColorScratch.copy(this.baseColor);
		else if (this.scene !== null && this.scene.fog !== null && this.scene.fog !== undefined) {
			this._baseColorScratch.copy(this.scene.fog.color);
		}
	}

	update(dt) {
		if (!(dt > 0)) dt = 0;
		if (dt > 0.25) dt = 0.25;
		if (this.camera !== null) {
			const tSub = this.camera.position.y < this.waterLevel ? 1 : 0;
			this.submerge += (tSub - this.submerge) * Math.min(1, dt * 5);
			if (this.submerge < 0.002 && tSub === 0) this.submerge = 0;
		}
		this._computeTarget(this._target);
		const k = 1 - Math.exp(-dt / Math.max(1e-3, this.responseTime));
		const c = this._cur, P = this._target;
		c.near += (P.near - c.near) * k;
		c.far += (P.far - c.far) * k;
		c.density += (P.density - c.density) * k;
		c.mode += (P.mode - c.mode) * k;
		c.hDensity += (P.hDensity - c.hDensity) * k;
		c.hFalloff += (P.hFalloff - c.hFalloff) * k;
		c.hWeight += (P.hWeight - c.hWeight) * k;
		c.tintAmt += (P.tintAmt - c.tintAmt) * k;
		c.inscatter += (P.inscatter - c.inscatter) * k;
		c.skyFog += (P.skyFog - c.skyFog) * k;
		this._readBaseColor();
		this._tmpColor.copy(this._baseColorScratch).lerp(P.tint, c.tintAmt);
		this._curColor.lerp(this._tmpColor, k);
		this._commit();
		return this;
	}

	_commit() {
		const c = this._cur, uw = this._underwater, s = this.submerge;
		const enabled = this.enabled !== false;
		const scale = this.distanceScale;
		const near = enabled ? c.near * scale + (uw.near - c.near * scale) * s : 1e10;
		const far = enabled ? c.far * scale + (uw.far - c.far * scale) * s : 2e10;
		const density = enabled ? c.density / scale + (uw.density - c.density / scale) * s : 0;
		const mode = c.mode + (uw.mode - c.mode) * s;
		const hWeight = enabled ? c.hWeight * (1 - s) : 0;
		const inscatter = enabled ? c.inscatter * (1 - s) + uw.inscatter * s : 0;
		const skyFog = enabled ? c.skyFog * (1 - s) + uw.skyFog * s : 0;
		this._finalColor.copy(this._curColor).lerp(uw.color, s);
		const scd = this.sunCycle;
		if (scd !== null && scd !== undefined) {
			const dusk = Math.min(1, 0.55 + 0.45 * scd.dayFactor + 0.2 * scd.sunsetFactor);
			this._finalColor.multiplyScalar(dusk);
			if (scd.nightDarkness > 0) this._finalColor.lerp(scd.horizonColor, scd.nightDarkness * (1 - s));
		}
		const cm = this._committed;
		cm.near = near; cm.far = far; cm.density = density;
		cm.mode = mode; cm.hWeight = hWeight; cm.skyFog = skyFog; cm.inscatter = inscatter;

		if (this.scene !== null && this.scene.fog !== null && this.scene.fog !== undefined) {
			this.scene.fog.near = near;
			this.scene.fog.far = far;
			this.scene.fog.color.copy(this._finalColor);
		}

		const U = this.uniforms;
		const linearShader = this.shaderColorSpace === 'linear';
		if (linearShader) U.tfFogColor.value.copy(this._finalColor);
		else this._finalColor.getRGB(U.tfFogColor.value, 'srgb');
		U.tfFogParams.value.set(near, far, density, mode);
		U.tfFogHeight.value.set(c.hDensity / scale, c.hFalloff, this.heightBase, hWeight);
		const sc = this.sunCycle;
		const ins = U.tfFogInscatter.value;
		if (sc !== null && sc !== undefined) {
			if (linearShader) {
				ins.set(sc.sunColor.r, sc.sunColor.g, sc.sunColor.b, inscatter * this.inscatterBoost);
			} else {
				sc.sunColor.getRGB(this._sunSrgb, 'srgb');
				ins.set(this._sunSrgb.r, this._sunSrgb.g, this._sunSrgb.b, inscatter * this.inscatterBoost);
			}
		} else {
			ins.set(1, 0.95, 0.85, inscatter * this.inscatterBoost);
		}

		if (this.skyUniforms !== null && this.skyUniforms.uSkyFogAmt !== undefined) {
			this.skyUniforms.uSkyFogAmt.value = skyFog;
			if (this.skyUniforms.uHorizonVeil !== undefined && this.sky !== null &&
				(!enabled || this._committedEnabled === false)) {
				this.skyUniforms.uHorizonVeil.value = enabled
					? (this.sky.horizonVeil !== undefined ? this.sky.horizonVeil : 1) : 0;
			}
		}
		this._committedEnabled = enabled;

		const visLin = near + 0.929 * Math.max(far - near, 1);
		const visExp = 2.3015 / Math.max(density, 1e-5);
		let vis = visLin + (visExp - visLin) * mode;
		if (hWeight > 0.05) vis *= 1 - 0.12 * hWeight;
		this.visibility = vis;

		if (this.camera !== null) {
			if (this.adaptiveFar === true) {
				const target = Math.min(this.baseFar, Math.max(this._farSteps[0], vis * 1.15 + 10));
				const steps = this._farSteps;
				let idx = this._farIdx;
				while (idx < steps.length - 1 && target > steps[idx]) idx++;
				while (idx > 0 && target < steps[idx - 1] * 0.92) idx--;
				if (idx !== this._farIdx) {
					this._farIdx = idx;
					this.camera.far = steps[idx];
					this.camera.updateProjectionMatrix();
					this.stats.farUpdates++;
					this.dispatchEvent({ type: 'farchange', far: steps[idx] });
				}
			}
			if (this.sky !== null) {
				this.sky.position.copy(this.camera.position);
				this.sky.scale.setScalar(Math.max(1e-4, this.camera.far * 0.98 / this.skyRadius));
			}
		}
	}

	getState() {
		const cm = this._committed;
		return {
			preset: this.preset,
			presetLabel: this.presetLabel,
			enabled: this.enabled,
			distanceScale: this.distanceScale,
			underwater: this.isUnderwater,
			submerge: +this.submerge.toFixed(3),
			near: +cm.near.toFixed(2),
			far: +cm.far.toFixed(2),
			density: +cm.density.toFixed(5),
			modeBlend: +cm.mode.toFixed(3),
			heightWeight: +cm.hWeight.toFixed(3),
			visibility: Math.round(this.visibility),
			cameraFar: this.camera !== null ? this.camera.far : null,
			farUpdates: this.stats.farUpdates,
			color: '#' + this._finalColor.getHexString()
		};
	}
};

const TFMesh = Mesh,
	TFShaderMaterial = ShaderMaterial,
	TFDataTexture = DataTexture,
	TFInstAttr = InstancedBufferAttribute,
	TFAdditiveBlend = AdditiveBlending,
	TFNormalBlend = NormalBlending,
	TFDoubleSide = DoubleSide,
	TFLinearFilter = LinearFilter,
	TFLinearMipmap = LinearMipmapLinearFilter,
	TFClampToEdge = ClampToEdgeWrapping,
	TFRGBAFormat = RGBAFormat,
	TFUnsignedByte = UnsignedByteType,
	TFSRGBSpace = SRGBColorSpace;

const TFInstancedBufferGeometry = class extends BufferGeometry {
	constructor() {
		super();
		this.isInstancedBufferGeometry = true;
		this.type = 'InstancedBufferGeometry';
		this.instanceCount = Infinity;
	}

	copy(source) {
		super.copy(source);
		this.instanceCount = source.instanceCount;
		return this;
	}
};

const TF_TILE_PAD = 0.02;
const TF_TILE_SCALE = 0.46;
const TF_TILE_PAD_UV = TF_TILE_PAD * 2;

function createParticleAtlas(size = 256) {
	const data = new Uint8Array(size * size * 4);
	const h = size >> 1;
	const hash2 = (x, y) => {
		const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
		return n - Math.floor(n);
	};
	const vnoise = (x, y) => {
		const xi = Math.floor(x), yi = Math.floor(y);
		const xf = x - xi, yf = y - yi;
		const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
		const a = hash2(xi, yi), b = hash2(xi + 1, yi);
		const c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
		return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
	};
	const nfbm = (x, y) => {
		let s = 0, amp = 0.5, f = 1;
		for (let o = 0; o < 4; o++) { s += vnoise(x * f, y * f) * amp; amp *= 0.5; f *= 2; }
		return s / 0.9375;
	};
	for (let ty = 0; ty < 2; ty++) {
		for (let tx = 0; tx < 2; tx++) {
			const tile = ty * 2 + tx;
			for (let y = 0; y < h; y++) {
				for (let x = 0; x < h; x++) {
					const u = (x + 0.5) / h, v = (y + 0.5) / h;
					const dx = u * 2 - 1, dy = v * 2 - 1;
					const d = Math.sqrt(dx * dx + dy * dy);
					let a = 0;
					if (tile === 0) {
						const f = Math.max(0, 1 - d);
						a = Math.pow(f, 1.9) * (0.85 + 0.15 * Math.pow(f, 8));
					} else if (tile === 1) {
						a = Math.exp(-d * d * 5.5) * 0.9 + Math.pow(Math.max(0, 1 - d), 7) * 0.7;
					} else if (tile === 2) {
						const hu = Math.max(0, 1 - Math.abs(dx));
						const core = Math.pow(hu, 6) * 0.85;
						const halo = Math.pow(hu, 1.7) * 0.5;
						const taper = 0.55 + 0.45 * Math.pow(Math.sin(Math.PI * v), 0.35);
						a = d <= 1 ? (core + halo) * taper : 0;
					} else {
						const n = nfbm(u * 4.2 + 3.1, v * 4.2 + 7.7);
						const n2 = nfbm(u * 9.0 + 1.3, v * 9.0 + 2.9);
						const dd = d * (0.72 + 0.42 * n);
						const edge = 1 - Math.min(1, Math.max(0, (dd - 0.42) / 0.58));
						a = edge * edge * (0.45 + 0.55 * n2);
					}
					const edgeDist = Math.min(x, y, h - 1 - x, h - 1 - y) / h;
					if (edgeDist < TF_TILE_PAD_UV) {
						const f = edgeDist / TF_TILE_PAD_UV;
						a *= f * f * (3 - 2 * f);
					}
					const px = tx * h + x, py = ty * h + y;
					const i = (py * size + px) * 4;
					data[i] = 255; data[i + 1] = 255; data[i + 2] = 255;
					data[i + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
				}
			}
		}
	}
	const tex = new TFDataTexture(data, size, size);
	tex.format = TFRGBAFormat;
	tex.type = TFUnsignedByte;
	tex.magFilter = TFLinearFilter;
	tex.minFilter = TFLinearMipmap;
	tex.generateMipmaps = true;
	tex.wrapS = TFClampToEdge;
	tex.wrapT = TFClampToEdge;
	tex.colorSpace = TFSRGBSpace;
	tex.needsUpdate = true;
	return tex;
}

const TF_PARTICLES_GLSL_COMMON_VERT = `
attribute vec4 aSeed;   // xyz — seed-позиция в [0,1)^3, w — джиттер размера
attribute vec4 aRand;   // x — фаза, y — джиттер скорости, z — джиттер альфы, w — скорость вращения

uniform float uTime;
uniform vec3 uCenter;   // центр бокса (камера)
uniform vec3 uCenterOff;// смещение центра бокса (поле не «зарывается» в землю)
uniform vec3 uBox;      // полные размеры wrap-бокса
uniform vec3 uWind;     // ветер (горизонталь), м/с
uniform vec4 uTravel;   // интеграл ветра x/z и падения y; w — включён
uniform vec4 uShape;    // x — flutter, y — rotation, z — nearFade, w — exposure
uniform float uFall;    // скорость падения, м/с
uniform vec2 uSize;     // sprite: (min,max); streak: (ширина, длина)
uniform vec4 uParams;   // x — амплитуда дрейфа, y — частота дрейфа, z — начало edge-fade, w — резерв
uniform float uIntensity;
uniform float uOpacity;
uniform vec2 uTile;
uniform vec2 uTileScale;

varying vec2 vAtlasUv;
varying float vAlpha;
varying vec3 vWorld;
varying float vViewDepth;

vec3 tfParticleVelocity() {
	return vec3( uWind.x, -uFall * ( 0.75 + 0.5 * aRand.y ), uWind.z );
}

vec3 tfParticleVirtualPos( vec3 vel ) {
	// время заворачивается по каждой оси отдельно: p ограничен боксом,
	// поэтому float32-точность не «плывёт» даже спустя часы uTime.
	vec3 axT = vec3(
		abs( vel.x ) > 1e-4 ? mod( uTime, uBox.x / abs( vel.x ) ) : 0.0,
		abs( vel.y ) > 1e-4 ? mod( uTime, uBox.y / abs( vel.y ) ) : 0.0,
		abs( vel.z ) > 1e-4 ? mod( uTime, uBox.z / abs( vel.z ) ) : 0.0
	);
	vec3 p = aSeed.xyz * uBox + vel * axT;
	if ( uTravel.w > 0.5 ) {
		p = aSeed.xyz * uBox + mod( vec3( uTravel.x, -uTravel.y * ( 0.75 + 0.5 * aRand.y ), uTravel.z ), uBox );
	}
	// дрейф (снег): две противофазные синусоиды с пер-частичной фазой/частотой
	p.x += sin( uTime * uParams.y * ( 0.6 + 0.8 * aRand.x ) + aRand.x * 6.2831853 ) * uParams.x * ( 0.4 + aSeed.w );
	p.z += cos( uTime * uParams.y * ( 0.5 + 0.7 * aRand.z ) + aRand.z * 6.2831853 ) * uParams.x * ( 0.4 + aRand.y );
	return p;
}

vec3 tfParticleWrap( vec3 p ) {
	vec3 ctr = uCenter + uCenterOff;
	return ctr + mod( p - ctr + uBox * 0.5, uBox ) - uBox * 0.5;
}

float tfParticleEdgeFade( vec3 world ) {
	vec3 ctr = uCenter + uCenterOff;
	vec3 rel = ( world - ctr ) / uBox * 2.0;
	float edge = max( max( abs( rel.x ), abs( rel.y ) ), abs( rel.z ) );
	float nearFade = uShape.z > 0.0 ? smoothstep( uShape.z * 0.25, uShape.z, distance( world, cameraPosition ) ) : 1.0;
	return ( 1.0 - smoothstep( uParams.z, 1.0, edge ) ) * nearFade;
}
`;

const TF_PARTICLES_SPRITE_VERT = TF_PARTICLES_GLSL_COMMON_VERT + `
void main() {
	vec3 vel = tfParticleVelocity();
	vec3 world = tfParticleWrap( tfParticleVirtualPos( vel ) );
	float edgeFade = tfParticleEdgeFade( world );
	vAlpha = uIntensity * uOpacity * edgeFade * ( 0.55 + 0.75 * aRand.z );
	vec4 mv = viewMatrix * vec4( world, 1.0 );
	vViewDepth = -mv.z;
	float size = mix( uSize.x, uSize.y, aSeed.w );
	float phase = uTime * ( 0.7 + aRand.y ) + aRand.x * 6.2831853;
	float ang = uTime * ( aRand.w - 0.5 ) * 1.6 * uShape.y + aRand.x * 6.2831853;
	float ca = cos( ang ), sa = sin( ang );
	vec2 q = position.xy * size;
	q.x *= mix( 1.0, 0.35 + 0.65 * abs( sin( phase ) ), uShape.x );
	mv.xy += vec2( q.x * ca - q.y * sa, q.x * sa + q.y * ca );
	vWorld = world;
	vAtlasUv = uTile + uv * uTileScale;
	gl_Position = projectionMatrix * mv;
}
`;

// Мелкие радиально-симметричные частицы. Одна вершина на частицу.
// gl_PointSize ограничен реализацией WebGL. Для крупных и вытянутых форм оставляем квады.
const _tfPointsVert = TF_PARTICLES_GLSL_COMMON_VERT + `
uniform float uViewportHeight;
void main() {
	vec3 world = tfParticleWrap(tfParticleVirtualPos(tfParticleVelocity()));
	vec4 mv = viewMatrix * vec4(world, 1.);
	gl_Position = projectionMatrix * mv;
	float diameter = mix(uSize.x, uSize.y, aSeed.w);
	float pixels = diameter * .5 * uViewportHeight * projectionMatrix[1][1] / max(.0001, gl_Position.w);
	gl_PointSize = max(pixels, 1.);
	vAlpha = uIntensity * uOpacity * tfParticleEdgeFade(world) * (.55 + .75 * aRand.z) * min(1., pixels * pixels);
	vViewDepth = -mv.z;
	vWorld = world;
	vAtlasUv = uTile;
}
`;

const TF_PARTICLES_STREAK_VERT = TF_PARTICLES_GLSL_COMMON_VERT + `
void main() {
	vec3 vel = tfParticleVelocity();
	vec3 world = tfParticleWrap( tfParticleVirtualPos( vel ) );
	float edgeFade = tfParticleEdgeFade( world );
	vAlpha = uIntensity * uOpacity * edgeFade * ( 0.45 + 0.85 * aRand.z );
	float speed = length( vel );
	vec3 dir = speed > 1e-4 ? vel / speed : vec3( 0.0, -1.0, 0.0 );
	vec3 toC = cameraPosition - world;
	vec3 side = cross( dir, toC / max( length( toC ), 1e-4 ) );
	float sl = length( side );
	if ( sl < 1e-4 ) {
		// взгляд вдоль падения — вырожденный случай: правый вектор камеры
		side = vec3( viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0] );
		sl = max( length( side ), 1e-4 );
	}
	side /= sl;
	float w = uSize.x * ( 0.7 + 0.6 * aSeed.w );
	float len = ( uSize.y + speed * uShape.w ) * ( 0.7 + 0.6 * aRand.y );
	vec3 wp = world + side * ( position.x * w ) + dir * ( position.y * len );
	vWorld = wp;
	vec4 mv = viewMatrix * vec4( wp, 1.0 );
	vViewDepth = -mv.z;
	vAtlasUv = uTile + uv * uTileScale;
	gl_Position = projectionMatrix * mv;
}
`;

const TF_PARTICLES_CPU_VERT = `
attribute vec4 aP0; // xyz — мировая позиция, w — размер
attribute vec4 aP1; // rgb — цвет (линейный), a — альфа (с огибающей жизни)
attribute vec4 aP2; // x — поворот, y — тайл атласа, z — растяжение Y, w — резерв

uniform float uIntensity;

varying vec2 vAtlasUv;
varying float vAlpha;
varying vec3 vColor;
varying vec3 vWorld;
varying float vViewDepth;

void main() {
	vec3 world = aP0.xyz;
	vWorld = world;
	vec4 mv = viewMatrix * vec4( world, 1.0 );
	vViewDepth = -mv.z;
	vec2 q = position.xy * vec2( aP0.w, aP0.w * aP2.z );
	float ang = aP2.x;
	float ca = cos( ang ), sa = sin( ang );
	mv.xy += vec2( q.x * ca - q.y * sa, q.x * sa + q.y * ca );
	float tile = aP2.y;
	vAtlasUv = vec2( mod( tile, 2.0 ), floor( tile * 0.5 ) ) * 0.5
		+ ${TF_TILE_PAD} + uv * ${TF_TILE_SCALE};
	vColor = aP1.rgb;
	vAlpha = aP1.a * uIntensity;
	gl_Position = projectionMatrix * mv;
}
`;

const TF_PARTICLES_FRAG = `
uniform sampler2D uAtlas;
#ifdef TF_P_POINTS
uniform vec2 uTileScale;
#endif
#ifndef TF_P_CPU
uniform vec3 uColor;
#endif
#ifdef TF_P_CPU
varying vec3 vColor;
#endif
varying vec2 vAtlasUv;
varying float vAlpha;
varying vec3 vWorld;
varying float vViewDepth;

// единый туман движка (часть 1.75) — общие uniform-объекты FogManager
// Карта высоты опциональна; мировая позиция фрагмента обрезает и концы следов.
#ifdef TF_P_GROUND
uniform sampler2D uGroundMap;
uniform vec4 uGroundBounds;
uniform float uGroundEnabled;
#endif
${TF_FOG_GLSL}

void main() {
	#ifdef TF_P_POINTS
	vec4 tex = texture2D(uAtlas, vAtlasUv + vec2(gl_PointCoord.x, 1.-gl_PointCoord.y) * uTileScale);
	#else
	vec4 tex = texture2D( uAtlas, vAtlasUv );
	#endif
	float a = tex.a * vAlpha;
	#ifdef TF_P_GROUND
	if ( uGroundEnabled > 0.5 ) {
		vec2 groundUv = ( vWorld.xz - uGroundBounds.xy ) / uGroundBounds.zw;
		if ( all( greaterThanEqual( groundUv, vec2( 0.0 ) ) ) && all( lessThanEqual( groundUv, vec2( 1.0 ) ) ) ) {
			float ground = texture2D( uGroundMap, groundUv ).r;
			a *= smoothstep( ground, ground + 0.18, vWorld.y );
		}
	}
	#endif
	if ( a < 0.004 ) discard; // экономия fillrate на крупных мягких квадах
	#ifdef TF_P_CPU
	vec3 col = vColor * tex.rgb;
	#else
	vec3 col = uColor * tex.rgb;
	#endif
	gl_FragColor = vec4( col, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#ifdef TF_P_ADDITIVE
	// аддитивные частицы в тумане ГАСНУТ (прозрачность среды), а не красятся
	float tfT = tfFogTransmittance( vWorld, vViewDepth );
	gl_FragColor.rgb *= tfT;
	gl_FragColor.a *= tfT;
	#else
	float f = tfFogFactor( vWorld, vViewDepth );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, tfFogColorFor( vWorld ), f );
	#endif
}
`;

function createParticleMaterial(options) {
	const mode = options.mode;
	const additive = options.additive === true;
	const defines = {};
	if (mode === 'gpu-points') defines.TF_P_POINTS = '';
	if (mode === 'cpu') defines.TF_P_CPU = '';
	if (additive) defines.TF_P_ADDITIVE = '';
	if (options.ground === true) defines.TF_P_GROUND = '';

	const F = options.fogUniforms !== undefined && options.fogUniforms !== null
		? options.fogUniforms
		: _tfDefaultFogUniforms();
	const uniforms = {
		uAtlas: { value: options.atlas },
		uIntensity: { value: options.intensity !== undefined ? options.intensity : 1 },
		tfFogColor: F.tfFogColor,
		tfFogParams: F.tfFogParams,
		tfFogHeight: F.tfFogHeight,
		tfFogInscatter: F.tfFogInscatter,
		tfFogSunDir: F.tfFogSunDir
	};
	if (options.ground === true) {
		uniforms.uGroundMap = { value: null };
		uniforms.uGroundBounds = { value: new Vector4(0, 0, 1, 1) };
		uniforms.uGroundEnabled = { value: 0 };
	}
	if (mode !== 'cpu') {
		const S = options.shared !== undefined && options.shared !== null
			? options.shared : _tfDefaultSharedUniforms();
		uniforms.uTime = S.uTime;
		uniforms.uCenter = S.uCenter;
		uniforms.uCenterOff = { value: new Vector3(0, 0, 0) };
		uniforms.uWind = S.uWind;
		uniforms.uTravel = { value: new Vector4(0, 0, 0, 0) };
		uniforms.uShape = { value: new Vector4(0, 1, 0, 0) };
		uniforms.uBox = { value: new Vector3(120, 60, 120) };
		uniforms.uFall = { value: 1 };
		uniforms.uSize = { value: new Vector2(0.08, 0.16) };
		uniforms.uParams = { value: new Vector4(0, 1, 0.62, 0) };
		uniforms.uOpacity = { value: 1 };
		uniforms.uColor = { value: new Color(1, 1, 1) };
		uniforms.uTile = { value: new Vector2(TF_TILE_PAD, TF_TILE_PAD) };
		uniforms.uTileScale = { value: new Vector2(TF_TILE_SCALE, TF_TILE_SCALE) };
	}

	let vertexShader;
	if (mode === 'cpu') vertexShader = TF_PARTICLES_CPU_VERT;
	else if (mode === 'gpu-points') {
		uniforms.uViewportHeight = { value: 1 };
		vertexShader = _tfPointsVert;
	}
	else if (mode === 'gpu-streak') vertexShader = TF_PARTICLES_STREAK_VERT;
	else vertexShader = TF_PARTICLES_SPRITE_VERT;

	return new TFShaderMaterial({
		defines,
		uniforms,
		vertexShader,
		fragmentShader: TF_PARTICLES_FRAG,
		transparent: true,
		depthWrite: false,
		depthTest: true,
		side: TFDoubleSide,
		blending: additive ? TFAdditiveBlend : TFNormalBlend,
		fog: false
	});
}

function _tfFillQuad(geo) {
	const pos = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]);
	const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
	geo.setAttribute('position', new BufferAttribute(pos, 3));
	geo.setAttribute('uv', new BufferAttribute(uvs, 2));
	geo.setIndex([0, 1, 2, 0, 2, 3]);
	return geo;
}

function _tfTileOffset(tile, out) {
	return out.set((tile % 2) * 0.5 + TF_TILE_PAD, Math.floor(tile / 2) * 0.5 + TF_TILE_PAD);
}

const ParticleField = class {
	constructor(options) {
		this.manager = options.manager;
		this.capacity = options.capacity | 0;
		const points = options.mode === 'points';
		this.mode = points ? 'points' : options.mode === 'streak' ? 'streak' : 'sprite';
		this.baseBudget = options.budget !== undefined ? options.budget : this.capacity;
		this.budget = this.baseBudget;
		this.intensity = 0;
		this._warm = 0;

		const rand = createPRNG(options.seed !== undefined ? options.seed : 9176);
		const geo = points ? new BufferGeometry() : new TFInstancedBufferGeometry();
		geo.instanceCount = 0;
		if (!points) _tfFillQuad(geo);
		const n4 = this.capacity * 4;
		const seeds = new Float32Array(n4);
		const rands = new Float32Array(n4);
		for (let i = 0; i < n4; i++) { seeds[i] = rand(); rands[i] = rand(); }
		const Attribute = points ? BufferAttribute : TFInstAttr;
		geo.setAttribute('aSeed', new Attribute(seeds, 4));
		geo.setAttribute('aRand', new Attribute(rands, 4));
		if (points) geo.setAttribute('position', geo.getAttribute('aSeed'));
		this.geometry = geo;

		this.material = createParticleMaterial({
			mode: 'gpu-' + this.mode,
			ground: options.ground === true,
			additive: options.additive === true,
			atlas: options.atlas,
			shared: options.shared,
			fogUniforms: options.fogUniforms
		});
		this.uniforms = this.material.uniforms;
		this.uniforms.uTravel.value.w = 1;
		this.configure(options);
		_tfTileOffset(options.tile | 0, this.uniforms.uTile.value);
		if (options.edgeFade !== undefined) this.uniforms.uParams.value.z = options.edgeFade;
		if (options.box !== undefined) this.uniforms.uBox.value.set(options.box[0], options.box[1], options.box[2]);
		this.uniforms.uIntensity.value = 0;

		this.mesh = points ? new THREE.Points(geo, this.material) : new TFMesh(geo, this.material);
		if (points) {
			const viewport = new Vector4();
			this.mesh.onBeforeRender = renderer => {
				this.uniforms.uViewportHeight.value = renderer.getCurrentViewport(viewport).w;
			};
		}
		this.mesh.frustumCulled = false;
		this.mesh.renderOrder = options.renderOrder !== undefined ? options.renderOrder : 5;
		if (options.parent) options.parent.add(this.mesh);
		this._refresh();
	}

	/** Частичная настройка формы без пересоздания буферов/материала. */
	configure(options = {}) {
		const u = this.uniforms;
		if (Number.isFinite(options.fall)) u.uFall.value = options.fall;
		if (Number.isFinite(options.opacity)) u.uOpacity.value = Math.max(0, options.opacity);
		if (options.color !== undefined) u.uColor.value.set(options.color);
		if (Array.isArray(options.size) && options.size.length === 2 && options.size.every(Number.isFinite)) u.uSize.value.set(Math.max(0, options.size[0]), Math.max(0, options.size[1]));
		if (Array.isArray(options.sway) && options.sway.length === 2 && options.sway.every(Number.isFinite)) {
			u.uParams.value.x = Math.max(0, options.sway[0]); u.uParams.value.y = Math.max(0, options.sway[1]);
		}
		for (const [key, component] of [['flutter', 'x'], ['rotation', 'y'], ['nearFade', 'z'], ['exposure', 'w']]) {
			if (Number.isFinite(options[key])) u.uShape.value[component] = Math.max(0, options[key]);
		}
		u.uShape.value.x = Math.min(1, u.uShape.value.x);
		return this;
	}

	setIntensity(v) {
		this.intensity = Number.isFinite(v) ? Math.max(0, v) : this.intensity;
		this.uniforms.uIntensity.value = this.intensity;
		this._refresh();
		return this;
	}

	setBudget(n) {
		if (Number.isFinite(n)) this.budget = Math.max(0, Math.min(this.capacity, n));
		this._refresh();
		return this;
	}

	setBox(x, y, z) {
		if ([x, y, z].every(v => Number.isFinite(v) && v > 0)) this.uniforms.uBox.value.set(x, y, z);
		return this;
	}

	/**
	 * ДОБАВЛЕНО (T10): ручное обновление standalone-поля (без ParticleManager):
	 * двигает общее время, центрирует wrap-бокс на камере, считает прогрев и
	 * видимость. При живом менеджере — no-op (менеджер обновляет поля сам в
	 * своём update(): иначе время двигалось бы дважды).
	 * @param {number} dt Секунды с прошлого кадра.
	 * @param {THREE.Camera} [camera] Камера (центр wrap-бокса частиц).
	 * @returns {this}
	 */
	update(dt, camera = null) {
		if (this.manager !== undefined && this.manager !== null) return this;
		dt = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 0.25)) : 0;
		this.uniforms.uTime.value += dt;
		if (camera !== undefined && camera !== null) {
			camera.getWorldPosition(this.uniforms.uCenter.value);
		}
		this._advance(dt);
		return this;
	}

	_advance(dt) {
		const u = this.uniforms, travel = u.uTravel.value, wind = u.uWind.value;
		travel.x += wind.x * dt; travel.z += wind.z * dt;
		travel.y += u.uFall.value * dt;
		this._warm++;
		this._refresh();
	}

	_refresh() {
		const active = this.intensity > 0.003;
		const warmup = this._warm < 2;
		const qm = this.manager !== undefined && this.manager !== null ? this.manager.qualityMul : 1;
		this.mesh.visible = active || warmup;
		this.geometry.instanceCount = (active || warmup)
			? Math.max(0, Math.min(this.capacity, Math.round(this.budget * qm)))
			: 0;
		if (this.mode === 'points') {
			this.geometry.setDrawRange(0, this.geometry.instanceCount);
			// THREE.Points отправляет drawArrays даже для нулевого drawRange.
			if (!this.geometry.instanceCount) this.mesh.visible = false;
		}
	}

	dispose() {
		if (this.mesh.parent !== null) this.mesh.parent.remove(this.mesh);
		this.geometry.dispose();
		this.material.dispose();
	}
};

const TF_PSTRIDE = 27;
const TF_P_POS = 0, TF_P_VEL = 3, TF_P_AGE = 6, TF_P_INVLIFE = 7,
	TF_P_SIZE0 = 8, TF_P_SIZE1 = 9, TF_P_ROT0 = 10, TF_P_ROTV = 11,
	TF_P_C0 = 12, TF_P_C1 = 15, TF_P_ALPHA = 18, TF_P_FADEIN = 19,
	TF_P_DRAG = 20, TF_P_GSCALE = 21, TF_P_TILE = 22, TF_P_STRETCH = 23,
	TF_P_WINDF = 24, TF_P_TURBA = 25, TF_P_TURBF = 26;

const TF_WHITE = new Color(1, 1, 1);

function _tfRange(v, def, rnd = Math.random) {
	if (v === undefined || v === null) return def;
	if (typeof v === 'number') return v;
	if (typeof v !== 'object') return def;
	return v.min + (v.max - v.min) * rnd();
}

const _psFallbackGravity = new Vector3(0, -22, 0);
const _psFallbackWind = new Vector3(0, 0, 0);
const _psZeroPos = new Vector3(0, 0, 0);
const _psEmptyCfg = {};
const _tfFin = (v, def) => (typeof v === 'number' && Number.isFinite(v)) ? v : def;

const ParticleSystem = class extends EventDispatcher {
	constructor(options) {
		super();
		this.manager = options.manager;
		this.capacity = options.capacity | 0;
		this.random = typeof options.random === 'function' ? options.random : Math.random;
		this.additive = options.additive === true;
		this.data = new Float32Array(this.capacity * TF_PSTRIDE);
		this.live = 0;
		this.emitters = [];
		this.spawnedTotal = 0;
		this.droppedTotal = 0;
		this._warm = 0;

		const geo = new TFInstancedBufferGeometry();
		geo.instanceCount = 0;
		_tfFillQuad(geo);
		this._aP0 = new Float32Array(this.capacity * 4);
		this._aP1 = new Float32Array(this.capacity * 4);
		this._aP2 = new Float32Array(this.capacity * 4);
		const at0 = new TFInstAttr(this._aP0, 4);
		const at1 = new TFInstAttr(this._aP1, 4);
		const at2 = new TFInstAttr(this._aP2, 4);
		at0.setUsage(DYNAMIC_DRAW);
		at1.setUsage(DYNAMIC_DRAW);
		at2.setUsage(DYNAMIC_DRAW);
		geo.setAttribute('aP0', at0);
		geo.setAttribute('aP1', at1);
		geo.setAttribute('aP2', at2);
		this.geometry = geo;

		this.material = createParticleMaterial({
			mode: 'cpu',
			additive: this.additive,
			atlas: options.atlas,
			shared: options.shared,
			fogUniforms: options.fogUniforms
		});
		this.uniforms = this.material.uniforms;

		this.mesh = new TFMesh(geo, this.material);
		this.mesh.frustumCulled = false;
		this.mesh.renderOrder = options.renderOrder !== undefined ? options.renderOrder : 5;
		if (options.parent) options.parent.add(this.mesh);
	}

	addEmitter(config) {
		const cfg = config !== undefined && config !== null ? config : _psEmptyCfg;
		const em = {
			system: this,
			rate: _tfFin(cfg.rate, 0),
			maxPerStep: Math.max(1, _tfFin(cfg.maxPerStep, 256) | 0),
			enabled: true,
			accum: 0,
			config: cfg.config !== undefined && cfg.config !== null ? cfg.config : cfg
		};
		this.emitters.push(em);
		return em;
	}

	removeEmitter(emitter) {
		const i = this.emitters.indexOf(emitter);
		if (i !== -1) this.emitters.splice(i, 1);
		return this;
	}

	burst(config, count) {
		let n = 0;
		if (typeof count === 'number' && Number.isFinite(count) && count > 0) n = Math.floor(count);
		if (n === 0) return this;
		const cfg = config !== undefined && config !== null ? config : _psEmptyCfg;
		// При переполнении не проходим остаток большого залпа. groundSnap
		// может отвергнуть частицу, поэтому проверяем именно число живых.
		for (let i = 0; i < n; i++) {
			if (this.live >= this.capacity) { this.droppedTotal += n - i; break; }
			this._spawnOne(cfg);
		}
		return this;
	}

	clear() {
		this.live = 0;
		return this;
	}

	_spawnOne(cfg) {
		if (this.live >= this.capacity) { this.droppedTotal++; return false; }
		const d = this.data;
		const o = this.live * TF_PSTRIDE;

		const pos = cfg.position !== undefined && cfg.position !== null ? cfg.position : _psZeroPos;
		const rnd = this.random;
		let x = _tfFin(pos.x, 0), y = _tfFin(pos.y, 0), z = _tfFin(pos.z, 0);
		const sb = cfg.spreadBox;
		if (sb !== undefined && sb !== null) {
			x += (rnd() * 2 - 1) * _tfFin(sb.x, 0);
			y += (rnd() * 2 - 1) * _tfFin(sb.y, 0);
			z += (rnd() * 2 - 1) * _tfFin(sb.z, 0);
		}
		const sr = Math.max(0, _tfFin(cfg.spreadRadius, 0));
		let dx = 0, dy = 0, dz = 0;
		if (sr > 0) {
			const u = rnd() * 2 - 1;
			const a = rnd() * 6.2831853;
			const s = Math.sqrt(1 - u * u);
			const r = sr * Math.cbrt(rnd());
			dx = s * Math.cos(a); dy = u; dz = s * Math.sin(a);
			x += dx * r; y += dy * r; z += dz * r;
		}
		if (cfg.groundSnap !== undefined && cfg.groundSnap !== null) {
			const gy = cfg.groundSnap(x, z);
			if (gy === null) return false;
			y = _tfFin(gy, y);
		}

		const speed = _tfFin(_tfRange(cfg.speed, 0, rnd), 0);
		let vx = 0, vy = 0, vz = 0;
		if (speed !== 0) {
			if (sr > 0 && (dx !== 0 || dy !== 0 || dz !== 0)) {
				vx = dx * speed; vy = dy * speed; vz = dz * speed;
			} else {
				const u = rnd() * 2 - 1;
				const a = rnd() * 6.2831853;
				const s = Math.sqrt(1 - u * u);
				vx = s * Math.cos(a) * speed; vy = u * speed; vz = s * Math.sin(a) * speed;
			}
		}
		const bias = cfg.bias;
		if (bias !== undefined && bias !== null) {
			vx += _tfFin(bias.x, 0); vy += _tfFin(bias.y, 0); vz += _tfFin(bias.z, 0);
		}

		const life = Math.max(1e-3, _tfFin(_tfRange(cfg.life, 1, rnd), 1));
		d[o + TF_P_POS] = x; d[o + TF_P_POS + 1] = y; d[o + TF_P_POS + 2] = z;
		d[o + TF_P_VEL] = vx; d[o + TF_P_VEL + 1] = vy; d[o + TF_P_VEL + 2] = vz;
		d[o + TF_P_AGE] = 0;
		d[o + TF_P_INVLIFE] = 1 / life;
		d[o + TF_P_SIZE0] = _tfFin(_tfRange(cfg.size0, 0.2, rnd), 0.2);
		d[o + TF_P_SIZE1] = _tfFin(_tfRange(cfg.size1, 0, rnd), 0);
		d[o + TF_P_ROT0] = rnd() * 6.2831853;
		d[o + TF_P_ROTV] = _tfFin(_tfRange(cfg.rotSpeed, 0, rnd), 0);

		const c0 = (cfg.color0 !== undefined && cfg.color0 !== null && Number.isFinite(cfg.color0.r)) ? cfg.color0 : TF_WHITE;
		const c1 = (cfg.color1 !== undefined && cfg.color1 !== null && Number.isFinite(cfg.color1.r)) ? cfg.color1 : c0;
		const cj = cfg.colorJitter ? _tfFin(1 + _tfFin(cfg.colorJitter, 0) * (rnd() * 2 - 1), 1) : 1;
		d[o + TF_P_C0] = _tfFin(c0.r, 1) * cj; d[o + TF_P_C0 + 1] = _tfFin(c0.g, 1) * cj; d[o + TF_P_C0 + 2] = _tfFin(c0.b, 1) * cj;
		d[o + TF_P_C1] = _tfFin(c1.r, 1) * cj; d[o + TF_P_C1 + 1] = _tfFin(c1.g, 1) * cj; d[o + TF_P_C1 + 2] = _tfFin(c1.b, 1) * cj;

		d[o + TF_P_ALPHA] = _tfFin(_tfRange(cfg.alpha0, 1, rnd), 1);
		d[o + TF_P_FADEIN] = Math.max(0, _tfFin(cfg.fadeIn, 0));
		d[o + TF_P_DRAG] = _tfFin(_tfRange(cfg.drag, 0, rnd), 0);
		d[o + TF_P_GSCALE] = _tfFin(_tfRange(cfg.gravityScale, 1, rnd), 1);
		d[o + TF_P_TILE] = _tfFin(cfg.tile, 0);
		d[o + TF_P_STRETCH] = _tfFin(_tfRange(cfg.stretch, 1, rnd), 1);
		d[o + TF_P_WINDF] = _tfFin(cfg.windFactor, 0);
		const tb = cfg.turbulence;
		d[o + TF_P_TURBA] = (tb !== undefined && tb !== null) ? Math.max(0, _tfFin(tb.amp, 0)) : 0;
		d[o + TF_P_TURBF] = (tb !== undefined && tb !== null) ? Math.max(0, _tfFin(tb.freq, 0)) : 0;

		this.live++;
		this.spawnedTotal++;
		return true;
	}

	_kill(i) {
		const last = --this.live;
		if (i !== last) {
			this.data.copyWithin(i * TF_PSTRIDE, last * TF_PSTRIDE, (last + 1) * TF_PSTRIDE);
		}
	}

	fixedUpdate(h) {
		const d = this.data;
		const mgr = this.manager !== undefined && this.manager !== null ? this.manager : null;
		const g = mgr !== null ? mgr.gravity : _psFallbackGravity;
		const w = mgr !== null ? mgr.wind : _psFallbackWind;
		let i = 0;
		while (i < this.live) {
			const o = i * TF_PSTRIDE;
			const age = d[o + TF_P_AGE] + h;
			d[o + TF_P_AGE] = age;
			if (age * d[o + TF_P_INVLIFE] >= 1) { this._kill(i); continue; }

			const dragK = 1 - d[o + TF_P_DRAG] * h;
			const k = dragK > 0 ? dragK : 0;
			const gs = d[o + TF_P_GSCALE];
			const wf = d[o + TF_P_WINDF];
			let vx = d[o + TF_P_VEL] + (g.x * gs + w.x * wf) * h;
			let vy = d[o + TF_P_VEL + 1] + (g.y * gs + w.y * wf) * h;
			let vz = d[o + TF_P_VEL + 2] + (g.z * gs + w.z * wf) * h;
			const ta = d[o + TF_P_TURBA];
			if (ta > 0) {
				const tf = age * d[o + TF_P_TURBF] + d[o + TF_P_ROT0] * 3.71;
				vx += Math.sin(tf) * ta * h;
				vy += Math.sin(tf * 1.31 + 1.7) * ta * 0.5 * h;
				vz += Math.cos(tf * 0.87 + 0.4) * ta * h;
			}
			d[o + TF_P_VEL] = vx * k;
			d[o + TF_P_VEL + 1] = vy * k;
			d[o + TF_P_VEL + 2] = vz * k;
			d[o + TF_P_POS] += d[o + TF_P_VEL] * h;
			d[o + TF_P_POS + 1] += d[o + TF_P_VEL + 1] * h;
			d[o + TF_P_POS + 2] += d[o + TF_P_VEL + 2] * h;
			i++;
		}

		for (let e = 0; e < this.emitters.length; e++) {
			const em = this.emitters[e];
			if (!em.enabled || !(em.rate > 0)) { em.accum = 0; continue; }
			em.accum += em.rate * h;
			let n = em.accum | 0;
			if (n > 0) {
				em.accum -= n;
				if (n > em.maxPerStep) n = em.maxPerStep;
				while (n-- > 0) this._spawnOne(em.config);
			}
		}
	}

	update() {
		this._warm++;
		const live = this.live;
		const d = this.data;
		const A0 = this._aP0, A1 = this._aP1, A2 = this._aP2;
		for (let i = 0; i < live; i++) {
			const o = i * TF_PSTRIDE;
			const t = d[o + TF_P_AGE] * d[o + TF_P_INVLIFE];
			const fi = d[o + TF_P_FADEIN];
			const tIn = fi > 0 ? Math.min(1, t / fi) : 1;
			const om = 1 - t;
			const env = tIn * om * om * (0.35 + 0.65 * om);
			const i4 = i * 4;
			const s0 = d[o + TF_P_SIZE0], s1 = d[o + TF_P_SIZE1];
			A0[i4] = d[o + TF_P_POS];
			A0[i4 + 1] = d[o + TF_P_POS + 1];
			A0[i4 + 2] = d[o + TF_P_POS + 2];
			A0[i4 + 3] = s0 + (s1 - s0) * t;
			const r0 = d[o + TF_P_C0], r1 = d[o + TF_P_C1];
			A1[i4] = r0 + (r1 - r0) * t;
			A1[i4 + 1] = d[o + TF_P_C0 + 1] + (d[o + TF_P_C1 + 1] - d[o + TF_P_C0 + 1]) * t;
			A1[i4 + 2] = d[o + TF_P_C0 + 2] + (d[o + TF_P_C1 + 2] - d[o + TF_P_C0 + 2]) * t;
			A1[i4 + 3] = d[o + TF_P_ALPHA] * env;
			A2[i4] = d[o + TF_P_ROT0] + d[o + TF_P_ROTV] * d[o + TF_P_AGE];
			A2[i4 + 1] = d[o + TF_P_TILE];
			A2[i4 + 2] = d[o + TF_P_STRETCH];
			A2[i4 + 3] = 0;
		}
		this.geometry.instanceCount = live;
		this.mesh.visible = live > 0 || this._warm < 2;
		if (live > 0) {
			const n = live * 4;
			const geo = this.geometry;
			const at0 = geo.attributes.aP0, at1 = geo.attributes.aP1, at2 = geo.attributes.aP2;
			at0.clearUpdateRanges(); at0.addUpdateRange(0, n); at0.needsUpdate = true;
			at1.clearUpdateRanges(); at1.addUpdateRange(0, n); at1.needsUpdate = true;
			at2.clearUpdateRanges(); at2.addUpdateRange(0, n); at2.needsUpdate = true;
		}
	}

	dispose() {
		if (this.mesh.parent !== null) this.mesh.parent.remove(this.mesh);
		this.geometry.dispose();
		this.material.dispose();
		this.emitters.length = 0;
		this.live = 0;
	}
};

const TF_QUALITY_MUL = { low: 0.35, medium: 0.65, high: 1.0 };
const TF_QUALITY_ORDER = ['auto', 'low', 'medium', 'high'];
const TF_QUALITY_TIERS = ['low', 'medium', 'high'];

function _tfDefaultFogUniforms() {
	return {
		tfFogColor: { value: new Color(0.62, 0.75, 0.87) },
		tfFogParams: { value: new Vector4(0, 1e5, 1e-6, 0) },
		tfFogHeight: { value: new Vector4(0, 0.05, 0, 0) },
		tfFogInscatter: { value: new Vector4(0, 0, 0, 0) },
		tfFogSunDir: { value: new Vector3(0, 1, 0) }
	};
}

function _tfDefaultSharedUniforms() {
	return {
		uTime: { value: 0 },
		uCenter: { value: new Vector3() },
		uWind: { value: new Vector3() }
	};
}

const _tfEffectVert = `
attribute vec4 aStart;    // xyz и радиус
attribute vec4 aEnd;      // xyz или разлёт и тип
attribute vec4 aTint;     // линейный RGB и яркость
attribute vec2 aPhase;    // доля жизни и случайный угол
varying vec4 vTint;
varying vec4 vFx;
void main() {
	float t = aPhase.x;
	float kind = aEnd.w;
	vTint = aTint;
	vFx = vec4(uv, kind, t);
	vec4 mv = modelViewMatrix * vec4(aStart.xyz, 1.);
	float size = aStart.w * length(modelViewMatrix[0].xyz);
#ifdef TF_FX_SHELL
	mv.xyz += mat3(modelViewMatrix) * position * aStart.w;
	vec3 eye = isOrthographic ? vec3(0.,0.,1.) : normalize(-mv.xyz);
	vFx.z = abs(dot(normalize(normalMatrix * normal), eye));
#elif defined(TF_FX_SHARD)
	float angle = aPhase.y + t * 9.;
	float c = cos(angle), s = sin(angle);
	mat3 spin = mat3(c,s,0., -s,c,0., 0.,0.,1.) * mat3(1.,0.,0., 0.,c,s, 0.,-s,c);
	vec3 shard = spin * (position * vec3(1., .42, .65)) * aStart.w * (1.-t*t);
	mv.xyz += mat3(modelViewMatrix) * (aEnd.xyz * t * (2.-t) + shard);
	vFx.z = .3 + .7 * abs(dot(normalize(normalMatrix * spin * normal), vec3(.48,.8,.36)));
#else
	if (kind == 1. || kind == 2.) {
		vec4 end = modelViewMatrix * vec4(aEnd.xyz, 1.);
		vec2 d = isOrthographic ? end.xy - mv.xy : mv.xy * end.z - end.xy * mv.z;
		vec2 side = dot(d,d) > 1e-12 ? normalize(vec2(-d.y,d.x)) : vec2(0.,1.);
		mv = mix(mv, end, uv.x);
		float taper = kind == 2. ? mix(.12, 1., uv.x) : 1.;
		mv.xy += side * position.y * 2. * size * taper;
	} else {
		if (kind == 3.) size *= .1 + .9 * t * (2.-t);
		mv.xy += position.xy * 2. * size;
	}
#endif
	gl_Position = projectionMatrix * mv;
}`;

const _tfEffectFrag = `
varying vec4 vTint;
varying vec4 vFx;
void main() {
	float t = vFx.w;
	vec3 color = vTint.rgb;
	float alpha;
#ifdef TF_FX_SHELL
	vec2 p = vFx.xy * vec2(16.,8.);
	vec2 cell = vec2(1.,1.73205);
	vec2 a = mod(p,cell) - .5 * cell, b = mod(p + .5 * cell,cell) - .5 * cell;
	vec2 h = abs(dot(a,a) < dot(b,b) ? a : b);
	float edge = max(h.x, dot(h, vec2(.5,.866025)));
	float grid = smoothstep(.417,.495,edge) * (1. - smoothstep(.3,1.,length(fwidth(p))));
	float rim = pow(max(0.,1.-vFx.z), 2.1);
	float wave = exp(-90. * pow(abs(vFx.z - 1. + t), 2.));
	alpha = .025 + grid * .16 + .8 * rim + .22 * wave;
	color *= 1. + rim * 2.;
#elif defined(TF_FX_SHARD)
	color = mix(color * 3., vec3(.19,.16,.15), smoothstep(.0,.8,t)) * vFx.z;
	alpha = 1.;
#else
	vec2 p = vFx.xy * 2. - 1.;
	float d = length(p);
	float kind = vFx.z;
	float hot = 0.;
	if (kind == 1. || kind == 2.) {
		hot = exp(-65. * p.y*p.y);
		alpha = .62 * (1.-abs(p.y)) * (1.-abs(p.y)) + .66 * hot;
		if (kind == 2.) alpha *= vFx.x;
	} else if (kind == 3.) {
		float r = abs(d - .89);
		alpha = .8 * exp(-680. * r*r) + .17 * exp(-46. * r*r);
	} else {
		hot = exp(-53. * d*d);
		alpha = exp(-6. * d*d) * .66 + hot;
		if (kind == 4.) {
			float rays = exp(-34.*abs(p.x)) + exp(-64.*abs(p.y));
			alpha = (alpha + rays * max(0., 1.-d)) * (1.-t);
		}
	}
	color += vec3(.62) * hot * hot;
#endif
	float energy = vTint.a * (1.-t);
	gl_FragColor = vec4(color * max(1.,energy), clamp(alpha * min(1.,energy), 0., 1.));
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

// Одна загрузка активного префикса на каждый из трёх видов геометрии.
function _tfEffectLayer(parent, capacity, source, defines) {
	const geometry = new TFInstancedBufferGeometry();
	if (source) geometry.copy(source);
	else _tfFillQuad(geometry);
	const data = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * 14), 14);
	data.setUsage(DYNAMIC_DRAW);
	for (const [name, offset, size] of [['aStart', 0, 4], ['aEnd', 4, 4], ['aTint', 8, 4], ['aPhase', 12, 2]]) {
		geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(data, size, offset));
	}
	const material = new ShaderMaterial({
		defines, vertexShader: _tfEffectVert, fragmentShader: _tfEffectFrag,
		transparent: true, depthWrite: false, blending: defines.TF_FX_SHARD ? NormalBlending : AdditiveBlending
	});
	const mesh = new Mesh(geometry, material);
	mesh.frustumCulled = mesh.visible = false;
	geometry.instanceCount = 0;
	mesh.renderOrder = defines.TF_FX_SHARD ? 5 : 6;
	parent.add(mesh);
	return { mesh, data };
}

/**
 * Короткоживущие визуальные эффекты с общим пулом и максимум тремя draw calls.
 * Координаты копируются в пространстве root. size — радиус, life — секунды,
 * life:0 — один кадр. Вызывайте update(dt) после эмиссии и перед рендером.
 */
const EffectBatch = class {
	constructor({ parent = null, capacity = 2048, seed = 1 } = {}) {
		if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('EffectBatch: capacity');
		this.capacity = capacity;
		this.root = new Group();
		this._random = createPRNG(seed);
		this._pool = new ObjectPool({ maxSize: capacity, create: () => ({
			start: new Vector3(), end: new Vector3(), color: new Color()
		}) });
		this._layers = [
			_tfEffectLayer(this.root, capacity, null, {}),
			_tfEffectLayer(this.root, capacity, new THREE.SphereGeometry(1, 24, 14), { TF_FX_SHELL: 1 }),
			_tfEffectLayer(this.root, capacity, new THREE.TetrahedronGeometry(), { TF_FX_SHARD: 1 })
		];
		this._dropped = 0;
		this._visible = 0;
		this._disposed = false;
		if (parent) parent.add(this.root);
	}

	_emit(kind, at, end, options, size, life, color) {
		if (this._disposed) return null;
		const e = this._pool.acquire();
		if (!e) { this._dropped++; return null; }
		e.kind = kind;
		e.start.copy(at);
		e.end.copy(end || at);
		e.size = Math.max(0, _tfFin(options.size, size));
		e.life = Math.max(0, _tfFin(options.life, life));
		e.intensity = Math.max(0, _tfFin(options.intensity, 1));
		e.color.set(options.color ?? color);
		e.age = -1;
		e.angle = 0;
		return e;
	}

	/** Луч с горячей сердцевиной. size задаёт полуширину вместе с ореолом. */
	beam(from, to, options = {}) {
		this._emit(1, from, to, options, .2, .12, 0x37bbff);
		return this;
	}

	/** Убывающий по ширине и яркости отрезок следа между последовательными позициями. */
	trail(previous, current, options = {}) {
		this._emit(2, previous, current, options, .25, .3, 0x62eeff);
		return this;
	}

	/** Мягкий ореол. По умолчанию испускается заново каждый кадр. */
	glow(at, options = {}) {
		this._emit(0, at, null, options, 1.5, 0, 0x76daff);
		return this;
	}

	/** Быстро затухающая вспышка с лучами. */
	flash(at, options = {}) {
		this._emit(4, at, null, options, 2, .25, 0xffc674);
		return this;
	}

	/** Расширяющееся до size кольцо. */
	shockwave(at, options = {}) {
		this._emit(3, at, null, options, 4, .65, 0xffac5c);
		return this;
	}

	/** Сферическая оболочка с ячейками, волной и краевым свечением. */
	shield(at, options = {}) {
		this._emit(5, at, null, options, 2, .7, 0x41beff);
		return this;
	}

	/** Разлёт count вращающихся осколков, size — радиус разлёта. */
	debris(at, options = {}) {
		const n = Math.max(0, Math.floor(_tfFin(options.count, 12)));
		const rnd = this._random;
		for (let i = 0; i < n; i++) {
			const e = this._emit(6, at, null, options, 4, .9, 0xff8939);
			if (!e) { if (!this._disposed) this._dropped += n - i - 1; break; }
			const y = rnd() * 2 - 1, r = Math.sqrt(1 - y * y);
			e.angle = rnd() * Math.PI * 2;
			e.end.set(r * Math.cos(e.angle), y, r * Math.sin(e.angle)).multiplyScalar(e.size * (.45 + rnd()));
			e.size *= .045 + rnd() * .075;
			e.life *= .55 + rnd() * .65;
		}
		return this;
	}

	/** Композиция вспышки и короткого выброса осколков. */
	impact(at, options = {}) {
		this.flash(at, options);
		return this.debris(at, { count: 4, life: .42, size: 2, ...options });
	}

	/** Композиция вспышки, ударной волны и объёмных осколков. */
	explosion(at, options = {}) {
		this.flash(at, { size: 4, ...options });
		return this.shockwave(at, options).debris(at, options);
	}

	/** Записать активный префикс. Новый эффект виден хотя бы один кадр даже при dt > life. */
	update(dt) {
		if (this._disposed) return this;
		dt = Math.max(0, _tfFin(dt, 0));
		for (const layer of this._layers) layer.mesh.geometry.instanceCount = 0;
		this._visible = 0;
		for (const e of this._pool.active) {
			e.age = e.age < 0 ? 0 : e.age + dt;
			if (e.life && e.age >= e.life) { this._pool.release(e); continue; }
			const { mesh, data } = this._layers[e.kind === 5 ? 1 : e.kind === 6 ? 2 : 0];
			const p = data.array, i = mesh.geometry.instanceCount++ * data.stride;
			e.start.toArray(p, i);
			p[i + 3] = e.size;
			e.end.toArray(p, i + 4);
			p[i + 7] = e.kind;
			e.color.toArray(p, i + 8);
			p[i + 11] = e.intensity;
			p[i + 12] = e.life ? e.age / e.life : 0;
			p[i + 13] = e.angle;
			this._visible++;
			if (!e.life) this._pool.release(e);
		}
		for (const { mesh, data } of this._layers) {
			const n = mesh.geometry.instanceCount;
			mesh.visible = n > 0;
			if (!n) continue;
			data.clearUpdateRanges();
			data.addUpdateRange(0, n * data.stride);
			data.needsUpdate = true;
		}
		return this;
	}

	/** active — занятые слоты, visible — переданные рендереру экземпляры до проверки глубины. */
	getStats() {
		return { capacity: this.capacity, active: this._pool.active.size,
			visible: this.root.visible ? this._visible : 0, dropped: this._dropped, created: this._pool.created };
	}

	/** Убрать все эффекты немедленно, сохранив пул и накопленные счётчики. */
	clear() {
		this._pool.releaseAll();
		this._visible = 0;
		for (const { mesh } of this._layers) {
			mesh.visible = false;
			mesh.geometry.instanceCount = 0;
		}
		return this;
	}

	/** Удалить группу и освободить все её GPU-буферы и материалы. */
	dispose() {
		if (this._disposed) return;
		this._disposed = true;
		this.clear();
		this._pool.dispose();
		this.root.removeFromParent();
		for (const { mesh } of this._layers) {
			mesh.removeFromParent();
			mesh.geometry.dispose();
			mesh.material.dispose();
		}
		this._layers.length = 0;
	}
};

/**
 * Аддитивная атмосферная оболочка для выпуклой поверхности.
 * lightDirection — мировое направление к источнику. Для планеты поместите
 * материал на сферу чуть большего радиуса и меняйте uniforms.uLight.value.
 */
function createAtmosphereMaterial({ color = 0x4ab6ff, lightDirection = new Vector3(1, 0, 0),
	intensity = 1, power = 3, night = .16 } = {}) {
	return new ShaderMaterial({
		transparent: true, depthWrite: false, blending: AdditiveBlending,
		uniforms: {
			uColor: { value: new Color(color) }, uLight: { value: new Vector3().copy(lightDirection) },
			uIntensity: { value: intensity }, uPower: { value: power }, uNight: { value: night }
		},
		vertexShader: `
			varying vec3 vNormalView, vToEye;
			void main() {
				vec4 mv = modelViewMatrix * vec4(position,1.);
				vToEye = isOrthographic ? vec3(0.,0.,1.) : -mv.xyz;
				vNormalView = normalMatrix * normal;
				gl_Position = projectionMatrix * mv;
			}`,
		fragmentShader: `
			uniform vec3 uColor, uLight;
			uniform float uIntensity, uPower, uNight;
			varying vec3 vNormalView, vToEye;
			void main() {
				vec3 n = normalize(vNormalView);
				float mu = clamp(dot(n,normalize(vToEye)), 0., 1.);
				vec3 l = mat3(viewMatrix) * uLight;
				float day = smoothstep(-.45, .55, dot(n,l / max(.0001,length(l))));
				float rim = pow(1.-mu, max(.01,uPower)) * smoothstep(.0,.23,mu);
				float alpha = rim * mix(uNight, 1., day) * uIntensity;
				gl_FragColor = vec4(uColor * max(1.,alpha), clamp(alpha,0.,1.));
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}`
	});
}

// Периодическое поле шума для пылевых облаков. Частоты смешиваются один раз при загрузке.
function _tfDustMap(seed) {
	const size = 256, data = new Uint8Array(size * size * 4);
	const noise = new SimplexNoise(seed);
	const sample = (x, y) => noise.noise2D(x * 7, y * 7) * .63 +
		noise.noise2D(x * 14, y * 14) * .25 + noise.noise2D(x * 28, y * 28) * .12;
	for (let y = 0; y < size; y++) {
		const v = y / size, ty = THREE.MathUtils.smoothstep(v, .73, 1);
		const row = x => ty ? sample(x, v) * (1 - ty) + sample(x, v - 1) * ty : sample(x, v);
		for (let x = 0; x < size; x++) {
			const u = x / size, tx = THREE.MathUtils.smoothstep(u, .73, 1);
			for (let c = 0; c < 4; c++) {
				const s = u + c * 3.13;
				const n = tx ? row(s) * (1 - tx) + row(s - 1) * tx : row(s);
				data[(y * size + x) * 4 + c] = Math.round(127.5 + n * 127.5);
			}
		}
	}
	const texture = new DataTexture(data, size, size);
	texture.magFilter = LinearFilter;
	texture.minFilter = LinearMipmapLinearFilter;
	texture.wrapS = texture.wrapT = RepeatWrapping;
	texture.generateMipmaps = texture.needsUpdate = true;
	return texture;
}

/**
 * Звёзды на всей небесной сфере и слой туманностей без горизонта.
 * Возвращает Group. Поворот группы задаёт ориентацию. Для параллакса и анимации
 * передавайте в setView смещение взгляда в радианах, масштаб и время в секундах.
 * count — бюджет на всю сферу, а не только на текущий кадр.
 */
function createStarfield({ count = 28000, seed = 420, size = 1, brightness = 1, nebula = 1,
	base = 0x07132b, cool = 0x2384ba, warm = 0xdb7e50, orthoFov = 43 } = {}) {
	if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('createStarfield: count');
	const group = new Group();
	group.renderOrder = -10000;
	const uniforms = {
		uOrthoScale: { value: Math.tan(THREE.MathUtils.degToRad(orthoFov) * .5) },
		uSkyPan: { value: new Vector2() }, uSkyZoom: { value: 1 }, uSkyTime: { value: -1 }
	};
	// Абсолютная поза позволяет вернуться к тому же небу после телепорта и загрузки.
	group.setView = (pan, zoom = 1, time = null) => {
		const x = pan == null ? 0 : pan.x, y = pan == null ? 0 : pan.y;
		if (!Number.isFinite(x) || !Number.isFinite(y) || !(zoom > 0 && Number.isFinite(zoom)) ||
			(time !== null && !(time >= 0 && Number.isFinite(time)))) throw new RangeError('createStarfield: setView');
		uniforms.uSkyPan.value.set(x, y);
		uniforms.uSkyZoom.value = zoom;
		uniforms.uSkyTime.value = time ?? -1;
		return group;
	};
	const projection = `
		uniform float uOrthoScale, uSkyZoom, uSkyTime;
		uniform vec2 uSkyPan;
		vec2 skyScale() {
			vec2 s = vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
			return isOrthographic ? s / (s.y * uOrthoScale) : s;
		}
		// Вращаем всю сферу вокруг осей камеры. Звёзды проецируются вперёд,
		// а для облаков восстанавливаем луч обратным (транспонированным) поворотом.
		mat3 skyRotation(float layer) {
			vec2 a = uSkyPan * layer, c = cos(a), s = sin(a);
			return mat3(c.x, -s.x*s.y, -s.x*c.y, 0., c.y, -s.y, s.x, c.x*s.y, c.x*c.y);
		}`;
	const dust = nebula > 0 ? _tfDustMap(seed) : null;
	const field = new Mesh(new THREE.PlaneGeometry(2, 2), new ShaderMaterial({
		transparent: true, depthWrite: false, blending: THREE.NoBlending,
		uniforms: { ...uniforms, uDust: { value: dust }, uNebula: { value: nebula },
			uBase: { value: new Color(base) }, uCool: { value: new Color(cool) }, uWarm: { value: new Color(warm) } },
		vertexShader: projection + `
			varying vec3 vDir, vVeil;
			vec3 skyRay(float layer) {
				vec2 xy = position.xy / (skyScale() * pow(uSkyZoom,layer));
				return vec3(xy,-1.) * skyRotation(layer) * mat3(modelViewMatrix);
			}
			void main() {
				vDir = skyRay(.36);
				vVeil = skyRay(.88);
				gl_Position = vec4(position.xy,1.,1.);
			}`,
		fragmentShader: `
			varying vec3 vDir, vVeil;
			uniform vec3 uBase, uCool, uWarm;
			uniform float uNebula, uSkyTime;
			uniform sampler2D uDust;
			void main() {
				vec3 col = uBase;
				if (uNebula > 0.) {
					vec3 d = normalize(vDir);
					vec2 p = d.xy + d.z * vec2(.15,.33);
					vec4 a = texture2D(uDust,p * .63) - .5;
					vec4 b = texture2D(uDust,p * 2.6 + a.xy * .24) - .5;
					vec4 c = texture2D(uDust,p * 11. + b.xz * .38) - .5;
					float fleck = texture2D(uDust,p * 45.).x - .5;
					vec4 n = a + b * .54 + c * .27 + fleck * .12;
					float path = d.y - .48 * d.x + n.x * .39;
					float band = exp(-24. * path * path);
					float wisps = max(.0, n.y + .44 - .76 * abs(n.z));
					float glow = band * wisps * wisps + .035 * (n.z + .8);
					float filament = exp(-135. * n.z * n.z) * max(.0, n.y + .3);
					vec3 tint = mix(uCool, uWarm, smoothstep(.17,.61,n.w - .27*d.x));
					col += uNebula * (tint * (.31 * glow + .11 * filament * band)
						+ vec3(.012,.008,.047) * (.8 + n.y) * (.75 + n.w));
					if (uSkyTime >= 0.) {
						// Ближняя пыль пропускает свет неоднородно. Слабо смещаем
						// только газ, чтобы созвездия оставались на своих местах.
						vec3 ray = normalize(vVeil);
						vec2 drift = .031 * vec2(sin(.021*uSkyTime), cos(.016*uSkyTime));
						vec2 uv = ray.xy * (1.5 + .55*ray.z) + drift;
						vec4 curl = texture2D(uDust,uv * 1.24) - .5;
						vec4 dust = texture2D(uDust,uv * 4.7 + curl.yw * .34 - drift * 2.) - .5;
						float ridge = curl.x + .46*dust.z + .16*(texture2D(uDust,uv*19.+dust.xy*.4).y-.5);
						float veil = smoothstep(.02,.38,curl.y + .52*dust.x);
						float edge = ray.y - .48*ray.x + .16 + .28*curl.w;
						float haze = exp(-55.*edge*edge);
						float thread = exp(-17.*abs(ridge)) * veil;
						col *= 1. - .64 * veil;
						vec3 gas = mix(uCool,uWarm,smoothstep(.0,.32,curl.z - .13*ray.x));
						col += uNebula * gas * (.055*veil + .25*thread) * (.04+.48*band+1.6*haze);
					}
				}
				gl_FragColor = vec4(max(col,vec3(0.)),1.);
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}`
	}));
	field.frustumCulled = false;
	field.renderOrder = -10000;
	group.add(field);
	const random = createPRNG(seed);
	const xyz = new Float32Array(count * 3), params = new Float32Array(count * 2);
	for (let i = 0; i < count; i++) {
		const y = random() * 2 - 1, r = Math.sqrt(1 - y * y), phi = random() * Math.PI * 2;
		xyz[3 * i] = r * Math.cos(phi);
		xyz[3 * i + 1] = y;
		xyz[3 * i + 2] = r * Math.sin(phi);
		params[2 * i] = random();
		params[2 * i + 1] = random();
	}
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new BufferAttribute(xyz, 3));
	geometry.setAttribute('aStar', new BufferAttribute(params, 2));
	const points = new THREE.Points(geometry, new ShaderMaterial({
		transparent: true, depthWrite: false, blending: AdditiveBlending,
		uniforms: { ...uniforms, uSize: { value: size }, uBrightness: { value: brightness } },
		vertexShader: projection + `
			attribute vec2 aStar;
			uniform float uSize;
			varying vec3 vStar;
			void main() {
				float depth = fract(dot(aStar,vec2(17.,37.)));
				float layer = .07 + .93*depth*depth;
				float zoom = pow(uSkyZoom,layer);
				vec3 dir = skyRotation(layer) * (mat3(modelViewMatrix) * position);
				gl_Position = vec4(dir.xy * skyScale() * zoom, -dir.z, -dir.z);
				gl_PointSize = uSize * sqrt(zoom) * (1.45 + 1.65*aStar.x + 14.*pow(aStar.x,35.));
				float light = 1.;
				if (uSkyTime >= 0.) {
					float phase = aStar.y*151. + uSkyTime*(.63 + 1.26*depth);
					light += (.09 + .14*depth) * sin(phase) + .05*sin(phase*2.41);
				}
				vStar = vec3(aStar,light);
			}`,
		fragmentShader: `
			uniform float uBrightness;
			varying vec3 vStar;
			void main() {
				vec2 p = 2.*gl_PointCoord - 1.;
				float d2 = dot(p,p);
				float big = pow(vStar.x, 25.);
				float rays = (exp(-38.*abs(p.x)) + exp(-38.*abs(p.y))) * max(0.,1.-d2);
				float star = exp(-d2 * (3. + 52.*big)) + big * (.13 * exp(-4.*d2) + rays * .36);
				vec3 tint = mix(vec3(.44,.67,1.),vec3(1.,.8,.54),smoothstep(.48,1.,vStar.y));
				gl_FragColor = vec4(tint * (1.+big*2.) * uBrightness * vStar.z, star * (.13 + .87*vStar.x*vStar.x));
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}`
	}));
	points.frustumCulled = false;
	points.renderOrder = -9999;
	group.add(points);
	let disposed = false;
	group.dispose = () => {
		if (disposed) return;
		disposed = true;
		group.removeFromParent();
		dust?.dispose();
		for (const mesh of [field, points]) {
			mesh.geometry.dispose();
			mesh.material.dispose();
			mesh.removeFromParent();
		}
	};
	return group;
}

const ParticleManager = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.scene = options.scene || null;
		this.camera = options.camera || null;
		this.gravity = options.gravity !== undefined ? options.gravity.clone() : new Vector3(0, -22, 0);
		this.wind = new Vector3(0, 0, 0);
		this.time = 0;
		this.shared = {
			uTime: { value: 0 },
			uCenter: { value: new Vector3() },
			uWind: { value: this.wind }
		};
		this.atlas = createParticleAtlas(options.atlasSize !== undefined ? options.atlasSize : 256);
		this.fogUniforms = options.fog !== null && options.fog !== undefined
			? options.fog.uniforms
			: _tfDefaultFogUniforms();
		this.fields = [];
		this.systems = [];
		this.qualityMode = options.quality || 'auto';
		this.quality = 'high';
		this.qualityMul = TF_QUALITY_MUL.high;
		this._fpsEma = 60;
		this._qCooldown = 2;
		this._applyQualityMode();
	}

	createField(options) {
		const field = new ParticleField(Object.assign({
			manager: this,
			parent: this.scene,
			atlas: this.atlas,
			shared: this.shared,
			fogUniforms: this.fogUniforms
		}, options));
		this.fields.push(field);
		return field;
	}

	createSystem(options) {
		const system = new ParticleSystem(Object.assign({
			manager: this,
			parent: this.scene,
			atlas: this.atlas,
			shared: this.shared,
			fogUniforms: this.fogUniforms
		}, options));
		this.systems.push(system);
		return system;
	}

	/**
	 * Уничтожить поле и снять его с регистрации в менеджере.
	 *
	 * ДОБАВЛЕНО (N1): field.dispose() освобождал GPU-ресурсы, но объект
	 * оставался в this.fields — менеджер продолжал каждый кадр дёргать у него
	 * _refresh() и учитывать его в getStats().
	 * WeatherManager.dispose() теперь зовёт именно этот метод.
	 *
	 * @param {ParticleField} field
	 * @returns {this}
	 */
	destroyField(field) {
		const i = this.fields.indexOf(field);
		if (i !== -1) this.fields.splice(i, 1);
		field.dispose();
		return this;
	}

	/** Уничтожить CPU-систему и снять её с регистрации. См. destroyField. */
	destroySystem(system) {
		const i = this.systems.indexOf(system);
		if (i !== -1) this.systems.splice(i, 1);
		system.dispose();
		return this;
	}

	setQuality(mode) {
		if (TF_QUALITY_ORDER.indexOf(mode) === -1) {
			console.warn('ThreeForge: ParticleManager — неизвестное качество: ' + mode);
			return this;
		}
		this.qualityMode = mode;
		this._applyQualityMode();
		this.dispatchEvent({ type: 'quality', quality: this.quality, mode: this.qualityMode });
		return this;
	}

	cycleQuality() {
		const i = TF_QUALITY_ORDER.indexOf(this.qualityMode);
		return this.setQuality(TF_QUALITY_ORDER[(i + 1) % TF_QUALITY_ORDER.length]);
	}

	_applyQualityMode() {
		if (this.qualityMode !== 'auto') this.quality = this.qualityMode;
		this.qualityMul = TF_QUALITY_MUL[this.quality];
		for (let i = 0; i < this.fields.length; i++) this.fields[i]._refresh();
	}

	_autoQuality(dt) {
		if (this.qualityMode !== 'auto') return;
		this._qCooldown -= dt;
		if (this._qCooldown > 0) return;
		const idx = TF_QUALITY_TIERS.indexOf(this.quality);
		if (this._fpsEma < 34 && idx > 0) {
			this.quality = TF_QUALITY_TIERS[idx - 1];
			this._qCooldown = 3;
			this._applyQualityMode();
			this.dispatchEvent({ type: 'quality', quality: this.quality, mode: this.qualityMode });
		} else if (this._fpsEma > 56 && idx < TF_QUALITY_TIERS.length - 1) {
			this.quality = TF_QUALITY_TIERS[idx + 1];
			this._qCooldown = 3;
			this._applyQualityMode();
			this.dispatchEvent({ type: 'quality', quality: this.quality, mode: this.qualityMode });
		}
	}

	fixedUpdate(h) {
		if (!(h > 0)) return;
		for (let i = 0; i < this.systems.length; i++) this.systems[i].fixedUpdate(h);
	}

	update(dt, alpha, engine) {
		if (!(dt > 0) || !Number.isFinite(dt)) dt = 0;
		if (dt > 0.25) dt = 0.25;
		this.time += dt;
		this.shared.uTime.value = this.time;
		if (this.camera !== null) this.camera.getWorldPosition(this.shared.uCenter.value);
		if (engine !== undefined && engine !== null && engine.stats !== undefined) {
			const f = engine.stats.fps;
			if (f > 0) this._fpsEma += (f - this._fpsEma) * 0.06;
		}
		this._autoQuality(dt);
		for (let i = 0; i < this.fields.length; i++) {
			const field = this.fields[i];
			field._advance(dt);
		}
		for (let i = 0; i < this.systems.length; i++) this.systems[i].update();
	}

	getStats() {
		let gpu = 0, cpu = 0, spawned = 0, dropped = 0;
		for (let i = 0; i < this.fields.length; i++) {
			const f = this.fields[i];
			if (f.mesh.visible) gpu += f.geometry.instanceCount;
		}
		for (let i = 0; i < this.systems.length; i++) {
			const s = this.systems[i];
			cpu += s.live;
			spawned += s.spawnedTotal;
			dropped += s.droppedTotal;
		}
		return {
			gpu, cpu,
			fields: this.fields.length,
			systems: this.systems.length,
			spawned, dropped,
			quality: this.quality,
			qualityMode: this.qualityMode,
			qualityMul: this.qualityMul
		};
	}

	dispose() {
		for (let i = 0; i < this.fields.length; i++) this.fields[i].dispose();
		for (let i = 0; i < this.systems.length; i++) this.systems[i].dispose();
		this.fields.length = 0;
		this.systems.length = 0;
		this.atlas.dispose();
	}
};

const WEATHER_MODES = {
	clear: { label: 'ясно' },
	rain: { label: 'дождь' },
	snow: { label: 'снег' },
	storm: { label: 'гроза' }
};
const WEATHER_ORDER = ['clear', 'rain', 'snow', 'storm'];

// Настройки погоды отделены от текущих сглаженных rain/snow.
function tfWeatherSettings() {
	return {
		intensity: 1, transition: 1.1, splashRate: 150,
		wind: { speed: null, direction: null, gusts: 0.35 },
		rain: { density: 0.028, speed: 18, width: 0.045, length: 0.55, exposure: 0.018, opacity: 0.55, radius: 45, height: 40 },
		snow: { density: 0.045, speed: 1.15, size: [0.08, 0.24], sway: 0.65, frequency: 0.9, flutter: 0.75, opacity: 0.9, radius: 35, height: 32 }
	};
}

const WeatherManager = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.camera = options.camera || null;
		this.particles = options.particles || null;
		this.fog = options.fog || null;
		this.audio = options.audio || null;
		this.terrain = options.terrain || null;
		this.groundFn = typeof options.groundFn === 'function' ? options.groundFn
			: this.terrain !== null ? (x, z) => this.terrain.height(x, z) : null;
		this._settings = tfWeatherSettings();
		this._groundMap = null;
		this._groundTime = 0;
		this._groundCenter = new Vector3(Infinity, 0, Infinity);
		this._cameraPosition = new Vector3();
		this.waterLevel = options.waterLevel !== undefined ? options.waterLevel : 0;
		this.skyUniforms = options.skyUniforms || null;
		this.lightning = options.lightning || null;
		this._ownsSplashSystem = !options.splashSystem && options.splashes === true && this.particles !== null;
		this.splashSystem = options.splashSystem || (this._ownsSplashSystem ? this.particles.createSystem({ capacity: 512 }) : null);

		this.mode = 'clear';
		this.rain = 0;
		this.snow = 0;
		this.windSpeed = 0;
		this.windAngle = 0;
		this.time = 0;
		this.underwater = false;

		this._nextStrike = 4 + Math.random() * 6;
		this._flashT = -1;
		this._flashDur = 0.5;
		this._flashSeed = 0;
		this._flashPower = 1;
		this._thunderTimers = [];
		this._audioReady = false;
		this._audioInitTried = false;
		this._rainHandle = null;
		this._windHandle = null;
		this._fogWeather = { rain: 0, snow: 0 };

		if (this.particles !== null) {
			this.rainField = this.particles.createField({
				mode: 'streak', ground: true, nearFade: 1.2,
				capacity: 40960, budget: 24000, seed: 7717,
				tile: 2, additive: false,
				color: new Color(0.64, 0.72, 0.86),
				sway: [0, 0],
				edgeFade: 0.62
			});
			this.snowField = this.particles.createField({
				mode: 'sprite', ground: true, nearFade: 0.8,
				capacity: 30000, budget: 20000, seed: 3313,
				tile: 0, additive: false,
				color: new Color(0.93, 0.95, 1.0),
				edgeFade: 0.6
			});
		} else {
			this.rainField = null;
			this.snowField = null;
		}

		this.splashEmitter = null;
		this._splashPos = new Vector3();
		if (this.splashSystem !== null) {
			const self = this;
			this.splashEmitter = this.splashSystem.addEmitter({
				rate: 0,
				maxPerStep: 24,
				config: {
					position: this._splashPos,
					spreadBox: new Vector3(19, 0, 19),
					speed: { min: 0.4, max: 1.3 },
					bias: new Vector3(0, 0.8, 0),
					life: { min: 0.14, max: 0.3 },
					size0: { min: 0.05, max: 0.11 },
					size1: { min: 0.16, max: 0.38 },
					color0: new Color(0.60, 0.68, 0.78),
					color1: new Color(0.52, 0.60, 0.72),
					alpha0: { min: 0.26, max: 0.5 },
					drag: { min: 1.5, max: 3.0 },
					gravityScale: { min: 1.0, max: 1.7 },
					windFactor: 0.08,
					tile: 0,
					stretch: { min: 1.2, max: 2.0 },
					groundSnap: (x, z) => {
						if (self.groundFn === null) return null;
						const y = self.groundFn(x, z);
						return Number.isFinite(y) && y > self.waterLevel + 0.02 ? y + 0.04 : null;
					}
				}
			});
		}

		if (this.fog !== null) this.fog.weather = this._fogWeather;
		this.configure(options);
		this.setMode(options.mode || 'clear', true);
	}

	/** Частичные настройки; нечисловые значения игнорируются, диапазоны ограничены. */
	configure(options = {}) {
		const s = this._settings;
		const number = (target, source, key, min, max) => {
			if (Number.isFinite(source[key])) target[key] = Math.min(max, Math.max(min, source[key]));
		};
		number(s, options, 'intensity', 0, 1);
		number(s, options, 'transition', 0, 60);
		number(s, options, 'splashRate', 0, 1000);
		const wind = options.wind || {};
		for (const key of ['speed', 'direction']) {
			if (wind[key] === null) s.wind[key] = null;
			else number(s.wind, wind, key, key === 'speed' ? 0 : -36000, key === 'speed' ? 60 : 36000);
		}
		number(s.wind, wind, 'gusts', 0, 1);
		for (const kind of ['rain', 'snow']) {
			const o = options[kind] || {}, target = s[kind];
			for (const [key, min, max] of [['density', 0, 1], ['speed', 0, 80], ['opacity', 0, 1], ['radius', 5, 100], ['height', 5, 100]]) number(target, o, key, min, max);
		}
		const rain = options.rain || {}, snow = options.snow || {};
		for (const [key, min, max] of [['width', 0.001, 1], ['length', 0, 10], ['exposure', 0, 0.1]]) number(s.rain, rain, key, min, max);
		for (const [key, min, max] of [['sway', 0, 5], ['frequency', 0, 10], ['flutter', 0, 1]]) number(s.snow, snow, key, min, max);
		if (Array.isArray(snow.size) && snow.size.length === 2 && snow.size.every(Number.isFinite)) {
			s.snow.size = snow.size.map(v => Math.max(0.005, Math.min(2, v))).sort((a, b) => a - b);
		}
		if (this.rainField) this.rainField.configure({ fall: s.rain.speed, size: [s.rain.width, s.rain.length], opacity: s.rain.opacity, exposure: s.rain.exposure });
		if (this.snowField) this.snowField.configure({ fall: s.snow.speed, size: s.snow.size, opacity: s.snow.opacity, sway: [s.snow.sway, s.snow.frequency], flutter: s.snow.flutter });
		this._groundTime = 0;
		return this;
	}

	/** Независимая копия настроек. Направление ветра — градусы, null — автоматическое. */
	getSettings() {
		const s = this._settings;
		return { ...s, wind: { ...s.wind }, rain: { ...s.rain }, snow: { ...s.snow, size: s.snow.size.slice() } };
	}

	/** Источник видимой поверхности: например (x,z) => world.groundHeight(x,z). */
	setGround(groundFn) {
		this.groundFn = typeof groundFn === 'function' ? groundFn : null;
		this._groundTime = 0;
		return this;
	}

	_updateGround(dt) {
		const fields = [this.rainField, this.snowField];
		for (const field of fields) if (field) field.uniforms.uGroundEnabled.value = this.groundFn !== null ? 1 : 0;
		if (this.groundFn === null || !fields.some(Boolean)) return;
		this._groundTime -= dt;
		const c = this._cameraPosition;
		if (this._groundTime > 0 && Math.abs(c.x - this._groundCenter.x) < 2 && Math.abs(c.z - this._groundCenter.z) < 2) return;
		const n = 64, radius = Math.max(this._settings.rain.radius, this._settings.snow.radius) + 4;
		const span = radius * 2, step = span / (n - 1);
		const x0 = c.x - radius, z0 = c.z - radius;
		if (this._groundMap === null) {
			this._groundMap = new THREE.DataTexture(new Float32Array(n * n), n, n, THREE.RedFormat, THREE.FloatType);
			this._groundMap.minFilter = this._groundMap.magFilter = THREE.NearestFilter;
			this._groundMap.generateMipmaps = false;
		}
		const data = this._groundMap.image.data;
		for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
			const h = this.groundFn(x0 + x * step, z0 + z * step);
			data[z * n + x] = Number.isFinite(h) ? Math.max(h, this.waterLevel) : this.waterLevel;
		}
		this._groundMap.needsUpdate = true;
		for (const field of fields) if (field) {
			field.uniforms.uGroundMap.value = this._groundMap;
			field.uniforms.uGroundBounds.value.set(x0 - step * 0.5, z0 - step * 0.5, span + step, span + step);
		}
		this._groundCenter.copy(c);
		this._groundTime = 0.25;
	}

	get modeLabel() { return WEATHER_MODES[this.mode].label; }

	setMode(name, immediate = false) {
		if (WEATHER_MODES[name] === undefined) {
			console.warn('ThreeForge: WeatherManager — неизвестный режим: ' + name);
			return this;
		}
		this.mode = name;
		if (immediate === true) {
			this.rain = (name === 'rain' ? 0.85 : name === 'storm' ? 1 : 0) * this._settings.intensity;
			this.snow = name === 'snow' ? this._settings.intensity : 0;
		}
		this.dispatchEvent({ type: 'mode', mode: name, label: this.modeLabel });
		return this;
	}

	cycleMode() {
		const i = WEATHER_ORDER.indexOf(this.mode);
		return this.setMode(WEATHER_ORDER[(i + 1) % WEATHER_ORDER.length]);
	}

	update(dt) {
		if (!(dt > 0) || !Number.isFinite(dt)) dt = 0;
		if (dt > 0.25) dt = 0.25;
		this.time += dt;
		const t = this.time;
		const m = this.mode;

		const s = this._settings;
		const tRain = (m === 'rain' ? 0.85 : m === 'storm' ? 1 : 0) * s.intensity;
		const tSnow = m === 'snow' ? s.intensity : 0;
		const k = s.transition === 0 ? 1 : 1 - Math.exp(-dt / s.transition);
		this.rain += (tRain - this.rain) * k;
		this.snow += (tSnow - this.snow) * k;
		if (Math.abs(tRain - this.rain) < 0.002) this.rain = tRain;
		if (Math.abs(tSnow - this.snow) < 0.002) this.snow = tSnow;

		const stormB = m === 'storm' ? 1 : 0;
		const windBase = s.wind.speed !== null ? s.wind.speed : this.rain * (5.5 + 5 * stormB) + this.snow * 1.9;
		const gust = 1 + s.wind.gusts * (0.65 * Math.sin(t * 0.63) + 0.35 * Math.sin(t * 1.91 + 2.2));
		this.windSpeed = windBase * gust;
		this.windAngle = s.wind.direction !== null ? s.wind.direction * Math.PI / 180 : t * 0.045 + Math.sin(t * 0.017) * 1.7;
		if (this.particles !== null) {
			this.particles.wind.set(
				Math.cos(this.windAngle) * this.windSpeed, 0,
				Math.sin(this.windAngle) * this.windSpeed
			);
		}

		const sub = this.fog !== null ? this.fog.submerge : 0;
		this.underwater = sub > 0.35;
		const hideK = this.underwater ? 0 : 1;
		if (this.camera !== null) this.camera.getWorldPosition(this._cameraPosition);
		if (hideK > 0 && (this.rain > 0.003 || this.snow > 0.003)) this._updateGround(dt);

		// Фиксированный объём: изменение тумана не перемещает всё поле.
		for (const kind of ['rain', 'snow']) {
			const field = kind === 'rain' ? this.rainField : this.snowField;
			if (field === null) continue;
			const cfg = s[kind], amount = this[kind] * hideK;
			const volume = 4 * cfg.radius * cfg.radius * cfg.height;
			field.setBox(cfg.radius * 2, cfg.height, cfg.radius * 2);
			field.uniforms.uCenterOff.value.set(0, cfg.height * 0.2, 0);
			// Интенсивность управляет плотностью; альфа остаётся читаемой и в морось.
			field.setBudget(volume * cfg.density * amount);
			field.setIntensity(Math.min(1, amount * 8));
		}

		if (this.splashEmitter !== null && this.camera !== null) {
			const rate = hideK * (this.snow > 0.5 ? 0 : s.splashRate * this.rain * this.rain);
			this.splashEmitter.rate = rate;
			this.splashEmitter.enabled = rate > 1;
			this._splashPos.copy(this._cameraPosition);
		}

		this._fogWeather.rain = this.rain * hideK;
		this._fogWeather.snow = this.snow * hideK;

		this._updateLightning(dt, m === 'storm' && this.rain > 0.55 && !this.underwater);
		this._updateAudio();
		return this;
	}

	_strike() {
		this._flashT = 0;
		this._flashDur = 0.45 + Math.random() * 0.5;
		this._flashSeed = Math.random() * 10;
		this._flashPower = 0.7 + Math.random() * 0.6;
		if (this.lightning !== null) {
			const a = Math.random() * Math.PI * 2;
			this.lightning.position.set(Math.cos(a) * 420, 380 + Math.random() * 220, Math.sin(a) * 420);
		}
		if (this.audio !== null) {
			const delay = 350 + Math.random() * 2200;
			const gain = 0.25 + 0.5 * (1 - delay / 2600);
			const id = setTimeout(() => {
				if (this.audio !== null) this.audio.play('wx_thunder', { gain, rate: 0.75 + Math.random() * 0.5 });
			}, delay);
			this._thunderTimers.push(id);
			if (this._thunderTimers.length > 8) clearTimeout(this._thunderTimers.shift());
		}
		this.dispatchEvent({ type: 'lightning' });
	}

	_updateLightning(dt, stormOn) {
		if (this._flashT >= 0) {
			this._flashT += dt;
			const k = this._flashT / this._flashDur;
			if (k >= 1) {
				this._flashT = -1;
				if (this.lightning !== null) this.lightning.intensity = 0;
				if (this.skyUniforms !== null && this.skyUniforms.uFlash !== undefined) this.skyUniforms.uFlash.value = 0;
			} else {
				const blink = Math.sin(k * Math.PI * 5.5 + this._flashSeed) * 0.5 + 0.5;
				const attack = k < 0.06 ? k / 0.06 : 1;
				const env = Math.pow(1 - k, 2.2) * (0.35 + 0.65 * blink) * attack;
				if (this.lightning !== null) this.lightning.intensity = 3.4 * env * this._flashPower;
				if (this.skyUniforms !== null && this.skyUniforms.uFlash !== undefined) {
					this.skyUniforms.uFlash.value = 0.85 * env * this._flashPower;
				}
			}
		}
		if (stormOn) {
			this._nextStrike -= dt;
			if (this._nextStrike <= 0) {
				this._strike();
				this._nextStrike = 3.5 + Math.random() * 7.5;
			}
		} else {
			this._nextStrike = Math.max(this._nextStrike, 1.5);
		}
	}

	_updateAudio() {
		const a = this.audio;
		if (a === null) return;
		if (!this._audioReady) {
			if (a.ctx === null) return;
			if (this._audioInitTried === true) return;
			this._audioInitTried = true;
			if (!a._buffers.has('wx_rain')) {
				const rainBuf = a.makeNoiseBuffer({ seconds: 4, color: 'pink' });
				const windBuf = a.makeNoiseBuffer({ seconds: 5, color: 'brown' });
				const thunderBuf = a.makeNoiseBuffer({ seconds: 2.6, color: 'brown', decay: 1.6 });
				if (rainBuf !== null) a.registerBuffer('wx_rain', rainBuf);
				if (windBuf !== null) a.registerBuffer('wx_wind', windBuf);
				if (thunderBuf !== null) a.registerBuffer('wx_thunder', thunderBuf);
			}
			this._rainHandle = a.playAmbient('wx_rain', { loop: true, gain: 0 });
			this._windHandle = a.playAmbient('wx_wind', { loop: true, gain: 0 });
			this._audioReady = this._rainHandle !== null || this._windHandle !== null;
			if (!this._audioReady) {
				console.warn('ThreeForge: WeatherManager — процедурный звук погоды недоступен (AmbientSource не создан), дальнейшие попытки отключены');
				return;
			}
		}
		const mute = this.underwater ? 0.15 : 1;
		if (this._rainHandle !== null) {
			this._rainHandle.setGain((this.rain * 0.16 + (this.mode === 'storm' ? 0.05 : 0)) * mute);
		}
		if (this._windHandle !== null) {
			this._windHandle.setGain((this.snow * 0.05 + this.rain * 0.03 * (this.mode === 'storm' ? 2 : 1)) * mute);
		}
	}

	getState() {
		return {
			mode: this.mode,
			label: this.modeLabel,
			rain: +this.rain.toFixed(2),
			snow: +this.snow.toFixed(2),
			windSpeed: +this.windSpeed.toFixed(1),
			windDeg: Math.round(this.windAngle * 180 / Math.PI % 360),
			lightning: this._flashT >= 0,
			underwater: this.underwater
		};
	}

	/**
	 * Полная остановка погоды: таймеры грома, амбиент-лупы, поля частиц.
	 *
	 * ИСПРАВЛЕНО (N1): поля частиц уничтожались через field.dispose(), но
	 * оставались зарегистрированными в ParticleManager (менеджер продолжал
	 * каждый кадр вызывать у них _refresh() и считать их в getStats());
	 * эмиттер брызг оставался в splashSystem.emitters и спавнил частицы
	 * в disposed-систему; ссылка fog.weather продолжала влиять на туман.
	 */
	dispose() {
		for (const id of this._thunderTimers) clearTimeout(id);
		this._thunderTimers.length = 0;
		if (this._rainHandle !== null) { this._rainHandle.stop(); this._rainHandle = null; }
		if (this._windHandle !== null) { this._windHandle.stop(); this._windHandle = null; }
		this._audioReady = false;
		const pm = this.particles;
		if (pm !== null && pm !== undefined) {
			if (this.rainField !== null) pm.destroyField(this.rainField);
			if (this.snowField !== null) pm.destroyField(this.snowField);
		} else {
			if (this.rainField !== null) this.rainField.dispose();
			if (this.snowField !== null) this.snowField.dispose();
		}
		this.rainField = null;
		this.snowField = null;
		if (this.splashEmitter !== null && this.splashSystem !== null) {
			this.splashSystem.removeEmitter(this.splashEmitter);
			this.splashEmitter = null;
		}
		if (this._ownsSplashSystem && this.splashSystem !== null) pm.destroySystem(this.splashSystem);
		this.splashSystem = null;
		if (this._groundMap !== null) { this._groundMap.dispose(); this._groundMap = null; }
		if (this.fog !== null && this.fog.weather === this._fogWeather) this.fog.weather = null;
		if (this.lightning !== null) this.lightning.intensity = 0;
		this.rain = 0;
		this.snow = 0;
		this._fogWeather.rain = 0;
		this._fogWeather.snow = 0;
	}
};

function createPRNG(seed) {
	let s = seed >>> 0;
	const random = function () {
		s |= 0;
		s = (s + 1831565813) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	random.getState = () => s >>> 0;
	return random;
}

const SIMPLEX_GRAD3 = new Float32Array([
	1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0,
	1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
	0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1
]);
const SIMPLEX_F2 = 0.5 * (Math.sqrt(3) - 1);
const SIMPLEX_G2 = (3 - Math.sqrt(3)) / 6;

const SimplexNoise = class {
	constructor(seed = 0) {
		const rand = typeof seed === 'function' ? seed : createPRNG(seed);
		const p = new Uint8Array(256);
		for (let i = 0; i < 256; i++) p[i] = i;
		for (let i = 255; i > 0; i--) {
			const j = Math.floor(rand() * (i + 1));
			const t = p[i]; p[i] = p[j]; p[j] = t;
		}
		this.perm = new Uint8Array(512);
		this.permMod12 = new Uint8Array(512);
		for (let i = 0; i < 512; i++) {
			this.perm[i] = p[i & 255];
			this.permMod12[i] = this.perm[i] % 12;
		}
	}

	noise2D(x, y) {
		const grad3 = SIMPLEX_GRAD3, perm = this.perm, permMod12 = this.permMod12;
		const F2 = SIMPLEX_F2, G2 = SIMPLEX_G2;
		let n0 = 0, n1 = 0, n2 = 0;
		const s = (x + y) * F2;
		const i = Math.floor(x + s);
		const j = Math.floor(y + s);
		const t = (i + j) * G2;
		const x0 = x - (i - t);
		const y0 = y - (j - t);
		let i1, j1;
		if (x0 > y0) { i1 = 1; j1 = 0; } else { i1 = 0; j1 = 1; }
		const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2;
		const x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
		const ii = i & 255, jj = j & 255;
		let t0 = 0.5 - x0 * x0 - y0 * y0;
		if (t0 >= 0) {
			const gi0 = permMod12[ii + perm[jj]] * 3;
			t0 *= t0;
			n0 = t0 * t0 * (grad3[gi0] * x0 + grad3[gi0 + 1] * y0);
		}
		let t1 = 0.5 - x1 * x1 - y1 * y1;
		if (t1 >= 0) {
			const gi1 = permMod12[ii + i1 + perm[jj + j1]] * 3;
			t1 *= t1;
			n1 = t1 * t1 * (grad3[gi1] * x1 + grad3[gi1 + 1] * y1);
		}
		let t2 = 0.5 - x2 * x2 - y2 * y2;
		if (t2 >= 0) {
			const gi2 = permMod12[ii + 1 + perm[jj + 1]] * 3;
			t2 *= t2;
			n2 = t2 * t2 * (grad3[gi2] * x2 + grad3[gi2 + 1] * y2);
		}
		return 70 * (n0 + n1 + n2);
	}
};

function fbm(noiseFn, x, y, options = {}) {
	const octaves = Math.max(1, Math.floor(options.octaves !== undefined ? options.octaves : 4));
	const lacunarity = options.lacunarity !== undefined ? options.lacunarity : 2;
	const gain = options.gain !== undefined ? options.gain : 0.5;
	let sum = 0, amp = 1, freq = 1, norm = 0;
	for (let o = 0; o < octaves; o++) {
		sum += noiseFn(x * freq, y * freq) * amp;
		norm += amp;
		amp *= gain;
		freq *= lacunarity;
	}
	return norm > 0 ? sum / norm : 0;
}

const TERRAIN_SAND = new Color(0.76, 0.70, 0.50);
const TERRAIN_SNOW = new Color(0.95, 0.96, 0.98);
const TERRAIN_ROCK = new Color(0.42, 0.40, 0.38);
const TERRAIN_GRASS_A = new Color(0.24, 0.45, 0.18);
const TERRAIN_GRASS_B = new Color(0.36, 0.42, 0.22);

const Terrain = class {
	constructor(options = {}) {
		this.seed = options.seed || 0;
		// F4: кастомные веса типов scatter (null = палитра v2.7)
		this.scatterWeights = null;
		if (options.scatterWeights !== undefined && options.scatterWeights !== null) {
			const entries = Object.entries(options.scatterWeights).filter(e => e[1] > 0);
			const total = entries.reduce((a, e) => a + e[1], 0);
			if (total > 0) {
				let acc = 0;
				this.scatterWeights = entries.map(e => {
					acc += e[1] / total;
					return { t: e[0], c: acc };
				});
			}
		}
		this.scale = options.scale !== undefined ? options.scale : 0.004;
		this.amplitude = options.amplitude !== undefined ? options.amplitude : 40;
		this.octaves = options.octaves !== undefined ? options.octaves : 5;
		this.ridgeMix = options.ridgeMix !== undefined ? options.ridgeMix : 0.35;
		this.waterLevel = options.waterLevel !== undefined ? options.waterLevel : -6;
		this.noise = new SimplexNoise(this.seed);
		this.noise2 = new SimplexNoise(this.seed + 1013);
		this._baseNoiseFn = (x, y) => this.noise.noise2D(x, y);
		this._ridgeNoiseFn = (x, y) => 1 - Math.abs(this.noise2.noise2D(x, y));
		this._baseOpts = { octaves: this.octaves };
		this._ridgeOpts = { octaves: 4 };
		this._palRGB = {
			sand: [TERRAIN_SAND.r, TERRAIN_SAND.g, TERRAIN_SAND.b],
			snow: [TERRAIN_SNOW.r, TERRAIN_SNOW.g, TERRAIN_SNOW.b],
			rock: [TERRAIN_ROCK.r, TERRAIN_ROCK.g, TERRAIN_ROCK.b],
			grassA: [TERRAIN_GRASS_A.r, TERRAIN_GRASS_A.g, TERRAIN_GRASS_A.b],
			grassB: [TERRAIN_GRASS_B.r, TERRAIN_GRASS_B.g, TERRAIN_GRASS_B.b]
		};
		if (options.palette !== undefined && options.palette !== null) {
			for (const k of ['sand', 'snow', 'rock', 'grassA', 'grassB']) {
				const v = options.palette[k];
				if (v !== undefined && v !== null && v.length === 3) this._palRGB[k] = [v[0], v[1], v[2]];
			}
		}
		this._colScratch = [0, 0, 0];
		// Sparse-слой рантайм-правок высот: Map<"ix,iz", delta> или null.
		// null — нейтральный дефолт: height() идёт по прежней ветке без аллокаций.
		this._edits = null;
		this._editRevision = 0;
		if (options.editCellSize !== undefined && options.editCellSize !== null) {
			const ecs = options.editCellSize;
			if (!(Number.isFinite(ecs) && ecs > 0)) throw new Error('Terrain: editCellSize должен быть > 0');
			this._editCellSize = ecs;
		} else {
			this._editCellSize = 1;
		}
	}

	height(x, z) {
		const s = this.scale;
		const base = fbm(this._baseNoiseFn, x * s, z * s, this._baseOpts);
		let ridge = fbm(this._ridgeNoiseFn, x * s * 0.7, z * s * 0.7, this._ridgeOpts);
		ridge = ridge * ridge;
		const h = (base * (1 - this.ridgeMix) + (ridge * 2 - 1) * this.ridgeMix) * this.amplitude;
		if (this._edits === null) return h;
		return h + this.getEditDelta(x, z);
	}

	_editKey(ix, iz) {
		return ix + ',' + iz;
	}

	_editNode(ix, iz) {
		const v = this._edits.get(this._editKey(ix, iz));
		return v === undefined ? 0 : v;
	}

	_addEditNode(ix, iz, delta) {
		if (delta === 0 || !Number.isFinite(delta)) return;
		const key = this._editKey(ix, iz);
		const prev = this._edits.get(key);
		this._edits.set(key, (prev === undefined ? 0 : prev) + delta);
	}

	/** Дельта высоты в точке (x,z): билинейная выборка sparse-сетки правок. */
	getEditDelta(x, z) {
		if (this._edits === null) return 0;
		const cell = this._editCellSize;
		const gx = x / cell, gz = z / cell;
		const ix = Math.floor(gx), iz = Math.floor(gz);
		const fx = gx - ix, fz = gz - iz;
		const d00 = this._editNode(ix, iz);
		const d10 = this._editNode(ix + 1, iz);
		const d01 = this._editNode(ix, iz + 1);
		const d11 = this._editNode(ix + 1, iz + 1);
		if (d00 === 0 && d10 === 0 && d01 === 0 && d11 === 0) return 0;
		const top = d00 + (d10 - d00) * fx;
		const bottom = d01 + (d11 - d01) * fx;
		return top + (bottom - top) * fz;
	}

	/**
	 * Рантайм-правка высот радиальной кистью.
	 * @param {number} x центр кисти по X
	 * @param {number} z центр кисти по Z
	 * @param {number} radius радиус кисти (> 0)
	 * @param {number} amount величина (raise/lower) или сила 0..1 (flatten/smooth)
	 * @param {'raise'|'lower'|'flatten'|'smooth'} [mode='raise']
	 * @returns {Terrain}
	 */
	editHeight(x, z, radius, amount, mode = 'raise') {
		if (!Number.isFinite(x) || !Number.isFinite(z)) {
			throw new Error('Terrain.editHeight: координаты должны быть конечными числами');
		}
		if (!(Number.isFinite(radius) && radius > 0)) {
			throw new Error('Terrain.editHeight: radius должен быть > 0');
		}
		if (!Number.isFinite(amount)) {
			throw new Error('Terrain.editHeight: amount должен быть конечным числом');
		}
		if (mode === undefined || mode === null) mode = 'raise';
		if (mode !== 'raise' && mode !== 'lower' && mode !== 'flatten' && mode !== 'smooth') {
			throw new Error('Terrain.editHeight: неизвестный mode "' + mode + '"');
		}
		if (this._edits === null) this._edits = new Map();

		const cell = this._editCellSize;
		const radiusSq = radius * radius;
		const minIX = Math.floor((x - radius) / cell);
		const maxIX = Math.ceil((x + radius) / cell);
		const minIZ = Math.floor((z - radius) / cell);
		const maxIZ = Math.ceil((z + radius) / cell);
		const needTarget = mode === 'flatten' || mode === 'smooth';
		const centerH = mode === 'flatten' ? this.height(x, z) : 0;

		// 4 числа на узел: ix, iz, вес, целевая высота.
		// Для smooth цель считается ДО применения правок — результат не зависит от порядка.
		const affected = [];
		for (let iz = minIZ; iz <= maxIZ; iz++) {
			const wz = iz * cell;
			const dz = wz - z;
			for (let ix = minIX; ix <= maxIX; ix++) {
				const wx = ix * cell;
				const dx = wx - x;
				const distSq = dx * dx + dz * dz;
				if (distSq > radiusSq) continue;
				const t = 1 - distSq / radiusSq;
				const weight = t * t;
				if (weight <= 0) continue;
				let target = 0;
				if (needTarget) {
					if (mode === 'flatten') target = centerH;
					else {
						target = (this.height(wx + cell, wz) + this.height(wx - cell, wz) +
							this.height(wx, wz + cell) + this.height(wx, wz - cell)) * 0.25;
					}
				}
				affected.push(ix, iz, weight, target);
			}
		}

		const magnitude = Math.abs(amount);
		const blend = needTarget ? Math.min(1, magnitude) : 0;
		for (let i = 0; i < affected.length; i += 4) {
			const ix = affected[i], iz = affected[i + 1];
			const weight = affected[i + 2];
			let delta;
			if (mode === 'raise') delta = magnitude * weight;
			else if (mode === 'lower') delta = -magnitude * weight;
			else {
				const wx = ix * cell, wz = iz * cell;
				delta = (affected[i + 3] - this.height(wx, wz)) * blend * weight;
			}
			this._addEditNode(ix, iz, delta);
		}
		if (affected.length > 0) this._editRevision++;
		return this;
	}

	/** Очистить все рантайм-правки (возврат к bit-for-bit базовому рельефу). */
	clearEdits() {
		if (this._edits !== null) this._editRevision++;
		this._edits = null;
		return this;
	}

	normal(x, z, out, eps = 0.5) {
		const hL = this.height(x - eps, z);
		const hR = this.height(x + eps, z);
		const hD = this.height(x, z - eps);
		const hU = this.height(x, z + eps);
		return out.set(hL - hR, 2 * eps, hD - hU).normalize();
	}

	buildChunkArrays(chunkX, chunkZ, size, segments = 24, options = null) {
		const seg = Math.max(1, segments | 0);
		const side = seg + 1;
		const gridVerts = side * side;
		const skirt = options !== null && options !== undefined && options.skirt > 0 ? options.skirt : 0;
		const skirtVerts = skirt > 0 ? 4 * side : 0;
		const vertCount = gridVerts + skirtVerts;
		const positions = new Float32Array(vertCount * 3);
		const normals = new Float32Array(vertCount * 3);
		const colors = new Float32Array(vertCount * 3);
		const uvs = new Float32Array(vertCount * 2);
		const originX = chunkX * size;
		const originZ = chunkZ * size;
		const step = size / seg;

		const heights = new Float64Array(gridVerts);
		for (let iz = 0; iz <= seg; iz++)
			for (let ix = 0; ix <= seg; ix++)
				heights[iz * side + ix] = this.height(originX + ix * step, originZ + iz * step);
		const hAt = (ix, iz) => {
			if (ix >= 0 && ix <= seg && iz >= 0 && iz <= seg) return heights[iz * side + ix];
			return this.height(originX + ix * step, originZ + iz * step);
		};

		const col = this._colScratch;
		let v = 0;
		for (let iz = 0; iz <= seg; iz++) {
			for (let ix = 0; ix <= seg; ix++) {
				const wx = originX + ix * step;
				const wz = originZ + iz * step;
				const h = heights[iz * side + ix];
				positions[v * 3] = wx - originX;
				positions[v * 3 + 1] = h;
				positions[v * 3 + 2] = wz - originZ;
				uvs[v * 2] = ix / seg;
				uvs[v * 2 + 1] = iz / seg;
				const hL = hAt(ix - 1, iz), hR = hAt(ix + 1, iz);
				const hD = hAt(ix, iz - 1), hU = hAt(ix, iz + 1);
				let nx = hL - hR, ny = 2 * step, nz = hD - hU;
				let inv = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
				normals[v * 3] = nx * inv;
				normals[v * 3 + 1] = ny * inv;
				normals[v * 3 + 2] = nz * inv;
				const fL = this.height(wx - 0.5, wz), fR = this.height(wx + 0.5, wz);
				const fD = this.height(wx, wz - 0.5), fU = this.height(wx, wz + 0.5);
				const fx = fL - fR, fy = 1, fz = fD - fU;
				inv = 1 / (Math.sqrt(fx * fx + fy * fy + fz * fz) || 1);
				const slope = 1 - fy * inv;
				this._terrainColorRGB(h, slope, col);
				colors[v * 3] = col[0];
				colors[v * 3 + 1] = col[1];
				colors[v * 3 + 2] = col[2];
				v++;
			}
		}

		const stitch = options !== null && options !== undefined ? options.stitch : null;
		if (stitch !== null && stitch !== undefined) {
			const edges = [
				{ n: stitch.south, alongX: true, fixed: 0, perpZ: originZ },
				{ n: stitch.north, alongX: true, fixed: seg, perpZ: originZ + size },
				{ n: stitch.west, alongX: false, fixed: 0, perpX: originX },
				{ n: stitch.east, alongX: false, fixed: seg, perpX: originX + size }
			];
			for (let e = 0; e < 4; e++) {
				const ed = edges[e];
				const nSeg = ed.n | 0;
				if (!(nSeg > 0) || nSeg >= seg) continue;
				const coarseStep = size / nSeg;
				for (let i = 1; i < seg; i++) {
					const along = (ed.alongX ? originX : originZ) + i * step;
					const k = along / coarseStep;
					const kf = Math.floor(k);
					const frac = k - kf;
					if (frac < 1e-9) continue;
					const a0 = kf * coarseStep;
					const a1 = a0 + coarseStep;
					let h0, h1;
					if (ed.alongX) {
						h0 = this.height(a0, ed.perpZ);
						h1 = this.height(a1, ed.perpZ);
					} else {
						h0 = this.height(ed.perpX, a0);
						h1 = this.height(ed.perpX, a1);
					}
					const y = h0 + (h1 - h0) * frac;
					const vi = ed.alongX ? (ed.fixed * side + i) : (i * side + ed.fixed);
					positions[vi * 3 + 1] = y;
				}
			}
		}

		let skirtBase = gridVerts;
		const sideDefs = skirt > 0 ? [
			{ alongX: true, fixed: 0, fwd: true },
			{ alongX: false, fixed: seg, fwd: true },
			{ alongX: true, fixed: seg, fwd: false },
			{ alongX: false, fixed: 0, fwd: false }
		] : null;
		if (skirt > 0) {
			for (let s = 0; s < 4; s++) {
				const def = sideDefs[s];
				for (let k = 0; k < side; k++) {
					const gx = def.alongX ? k : def.fixed;
					const gz = def.alongX ? def.fixed : k;
					const g = gz * side + gx;
					const sv = skirtBase + s * side + k;
					positions[sv * 3] = positions[g * 3];
					positions[sv * 3 + 1] = positions[g * 3 + 1] - skirt;
					positions[sv * 3 + 2] = positions[g * 3 + 2];
					normals[sv * 3] = normals[g * 3];
					normals[sv * 3 + 1] = normals[g * 3 + 1];
					normals[sv * 3 + 2] = normals[g * 3 + 2];
					colors[sv * 3] = colors[g * 3];
					colors[sv * 3 + 1] = colors[g * 3 + 1];
					colors[sv * 3 + 2] = colors[g * 3 + 2];
					uvs[sv * 2] = uvs[g * 2];
					uvs[sv * 2 + 1] = uvs[g * 2 + 1];
				}
			}
		}

		const indexCount = seg * seg * 6 + (skirt > 0 ? 4 * seg * 6 : 0);
		const index = vertCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
		let m = 0;
		for (let iz = 0; iz < seg; iz++) {
			for (let ix = 0; ix < seg; ix++) {
				const a = iz * side + ix;
				const b = a + 1;
				const c = a + side;
				const d = c + 1;
				index[m++] = a; index[m++] = c; index[m++] = b;
				index[m++] = b; index[m++] = c; index[m++] = d;
			}
		}
		if (skirt > 0) {
			for (let s = 0; s < 4; s++) {
				const def = sideDefs[s];
				const skBase = gridVerts + s * side;
				for (let k = 0; k < seg; k++) {
					const gix0 = def.alongX ? k : def.fixed;
					const giz0 = def.alongX ? def.fixed : k;
					const gix1 = def.alongX ? k + 1 : def.fixed;
					const giz1 = def.alongX ? def.fixed : k + 1;
					const A = giz0 * side + gix0;
					const B = giz1 * side + gix1;
					const SkA = skBase + k;
					const SkB = skBase + k + 1;
					if (def.fwd) {
						index[m++] = A; index[m++] = B; index[m++] = SkA;
						index[m++] = B; index[m++] = SkB; index[m++] = SkA;
					} else {
						index[m++] = B; index[m++] = A; index[m++] = SkA;
						index[m++] = SkB; index[m++] = B; index[m++] = SkA;
					}
				}
			}
		}
		return { positions, normals, colors, uvs, index, vertCount, indexCount, seg, side, skirt };
	}

	buildChunkGeometry(chunkX, chunkZ, size, segments = 24, options = null) {
		const a = this.buildChunkArrays(chunkX, chunkZ, size, segments, options);
		const geo = new BufferGeometry();
		geo.setAttribute('position', new BufferAttribute(a.positions, 3));
		geo.setAttribute('normal', new BufferAttribute(a.normals, 3));
		geo.setAttribute('color', new BufferAttribute(a.colors, 3));
		geo.setAttribute('uv', new BufferAttribute(a.uvs, 2));
		geo.setIndex(new BufferAttribute(a.index, 1));
		return geo;
	}

	_terrainColorRGB(h, slope, out3) {
		const o = out3 !== undefined && out3 !== null ? out3 : this._colScratch;
		const wl = this.waterLevel;
		const amp = this.amplitude;
		const P = this._palRGB;
		let a, b, t;
		if (h < wl + 1.5) {
			o[0] = P.sand[0]; o[1] = P.sand[1]; o[2] = P.sand[2];
			return o;
		}
		if (slope > 0.35 || h > amp * 0.72) {
			t = h > amp * 0.72 ? Math.min(1, (h - amp * 0.72) / (amp * 0.2)) : 0;
			a = P.rock; b = P.snow;
		} else {
			t = Math.min(1, Math.max(0, (h - wl) / (amp * 0.8)));
			a = P.grassA; b = P.grassB;
		}
		o[0] = a[0] + (b[0] - a[0]) * t;
		o[1] = a[1] + (b[1] - a[1]) * t;
		o[2] = a[2] + (b[2] - a[2]) * t;
		return o;
	}

	_terrainColor(h, slope, out) {
		const c = this._terrainColorRGB(h, slope, this._colScratch);
		out.setRGB(c[0], c[1], c[2]);
		return out;
	}

	/**
	 * Веса типов растительности для scatter() (F4): по умолчанию — палитра v2.7
	 * (tree/rock/bush/grass). Передайте options.scatterWeights {type: weight},
	 * чтобы добавить свои типы (например 'flower'): веса нормализуются.
	 */
	scatter(chunkX, chunkZ, size, count = 512) {
		const rand = createPRNG(chunkX * 73856093 ^ chunkZ * 19349663 ^ this.seed);
		const items = [];
		const baseX = chunkX * size;
		const baseZ = chunkZ * size;
		const nrm = new Vector3();
		for (let i = 0; i < count; i++) {
			const x = baseX + rand() * size;
			const z = baseZ + rand() * size;
			const h = this.height(x, z);
			if (h < this.waterLevel + 1) continue;
			this.normal(x, z, nrm);
			if (1 - nrm.y > 0.32) continue;
			const pick = rand();
			let type;
			const w = this.scatterWeights;
			if (w !== null) {
				type = w[w.length - 1].t;
				for (let k = 0; k < w.length; k++) {
					if (pick < w[k].c) { type = w[k].t; break; }
				}
			} else if (pick < 0.14) type = 'tree';
			else if (pick < 0.24) type = 'rock';
			else if (pick < 0.44) type = 'bush';
			else type = 'grass';
			items.push({
				type,
				position: new Vector3(x, h, z),
				scale: type === 'tree' ? 0.7 + rand() * 0.9
					: type === 'rock' ? 0.5 + rand() * 2.2
					: 0.6 + rand() * 0.8,
				rotationY: rand() * Math.PI * 2
			});
		}
		return items;
	}
};

const _physNormal = new Vector3();
const _physDelta = new Vector3();
const _physTmp1 = new Vector3();
const _physTmp2 = new Vector3();
const _physImpulse = new Vector3();
const _physSphere = new Sphere();
const _physBoxA = new Box3();
const _physBoxB = new Box3();
const _physBoxSelf = new Box3();
const _physSeenIds = new Set();
const _physRay = new Ray();
let _bodyIdCounter = 0;

const _physDefaultFilter = Object.freeze({});

function _physLayersMatch(groupA, maskA, groupB, maskB) {
	return (groupA & maskB) !== 0 && (groupB & maskA) !== 0;
}

function _physPairAllows(a, b) {
	return _physLayersMatch(a.collisionGroup, a.collisionMask, b.collisionGroup, b.collisionMask);
}

function _physPairKey(a, b) {
	const lo = Math.min(a.id, b.id), hi = Math.max(a.id, b.id);
	return hi <= 0x3ffffff ? hi * hi + lo : lo + ':' + hi;
}

function _physQueryAllows(body, group, mask, includeSensors, exclude) {
	return body !== exclude && (includeSensors || !body.sensor)
		&& _physLayersMatch(group, mask, body.collisionGroup, body.collisionMask);
}

function _physBodyTouchesBox(body, box) {
	if (body.shape !== 'sphere') return box.intersectsBox(body.getBounds(_physBoxB));
	return _physDelta.copy(body.position).clamp(box.min, box.max).distanceToSquared(body.position)
		<= body.radius * body.radius;
}

function _physBodiesTouch(a, b) {
	if (a.shape !== 'sphere') return _physBodyTouchesBox(b, a.getBounds(_physBoxA));
	if (b.shape !== 'sphere') return _physBodyTouchesBox(a, b.getBounds(_physBoxA));
	const reach = a.radius + b.radius;
	return a.position.distanceToSquared(b.position) <= reach * reach;
}

function _physCollectContact(state, key, a, b, sensor) {
	const previous = state.previous.get(key);
	const contact = previous?.sensor === sensor ? previous : { a, b, sensor };
	state.current.set(key, contact);
	state.events.push({ type: previous === undefined ? 'contactenter' : 'contactstay', ...contact });
}

const RigidBody = class {
	constructor(options = {}) {
		this.isBody = true;
		this.id = ++_bodyIdCounter;
		this.shape = options.shape || 'sphere';
		this.position = options.position !== undefined ? options.position.clone() : new Vector3();
		this.prevPosition = this.position.clone();
		this.velocity = options.velocity !== undefined ? options.velocity.clone() : new Vector3();
		this.radius = options.radius !== undefined ? options.radius : 0.5;
		this.halfExtents = options.halfExtents !== undefined ? options.halfExtents.clone() : new Vector3(0.5, 0.5, 0.5);
		this.mass = options.mass !== undefined ? options.mass : 1;
		this.invMass = this.mass > 0 ? 1 / this.mass : 0;
		this.restitution = options.restitution !== undefined ? options.restitution : 0.35;
		this.friction = options.friction !== undefined ? options.friction : 0.2;
		this.linearDamping = options.linearDamping !== undefined ? options.linearDamping : 0.02;
		this.type = options.type || (this.mass > 0 ? 'dynamic' : 'static');
		if (this.type !== 'dynamic') this.invMass = 0;
		this.collisionGroup = options.collisionGroup ?? 1;
		this.collisionMask = options.collisionMask ?? 0xffffffff;
		this.sensor = options.sensor === true;
		this.grounded = false;
		this.onGroundSurface = false;
		this.userData = options.userData !== undefined ? options.userData : null;
		this.sleeping = false;
		this.sleepThreshold = options.sleepThreshold !== undefined ? options.sleepThreshold : 0.04;
		this._still = 0;
	}

	getBounds(out) {
		if (this.shape === 'sphere') {
			out.min.set(this.position.x - this.radius, this.position.y - this.radius, this.position.z - this.radius);
			out.max.set(this.position.x + this.radius, this.position.y + this.radius, this.position.z + this.radius);
		} else {
			out.min.copy(this.position).sub(this.halfExtents);
			out.max.copy(this.position).add(this.halfExtents);
		}
		return out;
	}

	applyImpulse(impulse) {
		if (this.invMass === 0) return this;
		this.velocity.addScaledVector(impulse, this.invMass);
		this.sleeping = false;
		return this;
	}
};

// При |i| >= 2**53 выражение i++ может вернуть то же число.
// Такие диапазоны проверяем консервативно, как и очень большие тела.
function tfSafeCellRange(x0, x1, y0, y1, z0, z1) {
	return Number.isSafeInteger(x0) && Number.isSafeInteger(x1) &&
		Number.isSafeInteger(y0) && Number.isSafeInteger(y1) &&
		Number.isSafeInteger(z0) && Number.isSafeInteger(z1);
}

const SpatialHashGrid = class {
	constructor(cellSize = 8) {
		this.cellSize = cellSize;
		this.inv = 1 / cellSize;
		this.map = new Map();
		this._pool = [];
		this.pruneInterval = 60;
		this._frames = 0;
		this.maxCellsPerBody = 512;
		this._large = [];
	}

	/**
	 * Очистка перед новым шагом broadphase.
	 *
	 * ИСПРАВЛЕНО (C5): раньше пустые бакеты оставались в Map навсегда — тело,
	 * проехавшее через мир, «размазывало» по хешу тысячи мёртвых массивов
	 * (замер: 304 бакета после 200 позиций ОДНОГО тела; в открытом мире это
	 * неограниченный рост памяти и всё более дорогой обход Map). Теперь
	 * опустевшие бакеты возвращаются в пул, а пул периодически сбрасывается.
	 */
	clear() {
		for (const [key, bucket] of this.map) {
			bucket.length = 0;
			if (this._pool.length < 512) this._pool.push(bucket);
			this.map.delete(key);
		}
		this._large.length = 0;
		if (++this._frames >= this.pruneInterval) {
			this._frames = 0;
			this._pool.length = 0;
		}
	}
	_key(ix, iy, iz) {
		return (ix * 92837111) ^ (iy * 689287499) ^ (iz * 283923481) | 0;
	}
	insert(body) {
		body.getBounds(_physBoxSelf);
		const mn = _physBoxSelf.min, mx = _physBoxSelf.max;
		const x0 = Math.floor(mn.x * this.inv), x1 = Math.floor(mx.x * this.inv);
		const y0 = Math.floor(mn.y * this.inv), y1 = Math.floor(mx.y * this.inv);
		const z0 = Math.floor(mn.z * this.inv), z1 = Math.floor(mx.z * this.inv);
		const span = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
		if (span !== span) return;
		if (!(span <= this.maxCellsPerBody) || !tfSafeCellRange(x0, x1, y0, y1, z0, z1)) {
			this._large.push(body);
			return;
		}
		for (let ix = x0; ix <= x1; ix++)
			for (let iy = y0; iy <= y1; iy++)
				for (let iz = z0; iz <= z1; iz++) {
					const key = this._key(ix, iy, iz);
					let bucket = this.map.get(key);
					if (bucket === undefined) {
						bucket = this._pool.length > 0 ? this._pool.pop() : [];
						this.map.set(key, bucket);
					}
					bucket.push(body);
				}
	}
	queryBox(box, out) {
		const seen = _physSeenIds;
		seen.clear();
		const mn = box.min, mx = box.max;
		const x0 = Math.floor(mn.x * this.inv), x1 = Math.floor(mx.x * this.inv);
		const y0 = Math.floor(mn.y * this.inv), y1 = Math.floor(mx.y * this.inv);
		const z0 = Math.floor(mn.z * this.inv), z1 = Math.floor(mx.z * this.inv);
		for (let i = 0; i < this._large.length; i++) {
			const body = this._large[i];
			if (!seen.has(body.id)) { seen.add(body.id); out.push(body); }
		}
		const span = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
		if (span !== span) return out;
		if (span > this.map.size || !tfSafeCellRange(x0, x1, y0, y1, z0, z1)) {
			for (const bucket of this.map.values()) {
				for (let i = 0; i < bucket.length; i++) {
					const body = bucket[i];
					if (!seen.has(body.id)) { seen.add(body.id); out.push(body); }
				}
			}
			return out;
		}
		for (let ix = x0; ix <= x1; ix++)
			for (let iy = y0; iy <= y1; iy++)
				for (let iz = z0; iz <= z1; iz++) {
					const bucket = this.map.get(this._key(ix, iy, iz));
					if (bucket === undefined) continue;
					for (let i = 0; i < bucket.length; i++) {
						const body = bucket[i];
						if (!seen.has(body.id)) { seen.add(body.id); out.push(body); }
					}
				}
		return out;
	}
};

/**
 * Сеточный кэш высот для физики. Источник задаётся функцией height(x,z),
 * refreshRegion() перечитывает кэш в прямоугольнике (после правок террейна),
 * height() интерполирует значения билинейно. По умолчанию cellSize = 8.
 */
const TerrainHeightfield = class {
	constructor(options = {}) {
		this.source = null;
		this.cellSize = 8;
		this._cells = new Map();
		this._warnedNoSource = false;
		this.bounds = null;
		if (options.cellSize !== undefined && options.cellSize !== null) {
			this._checkCellSize(options.cellSize);
			this.cellSize = options.cellSize;
		}
		if (options.source !== undefined && options.source !== null) {
			this.setSource(options.source, options);
		}
	}

	_checkCellSize(cellSize) {
		if (!(Number.isFinite(cellSize) && cellSize > 0)) {
			throw new Error('TerrainHeightfield: cellSize должен быть > 0');
		}
	}

	setSource(fn, options = {}) {
		if (typeof fn !== 'function') {
			throw new Error('TerrainHeightfield.setSource: нужна функция height(x, z)');
		}
		if (options === null || options === undefined) options = {};
		if (options.cellSize !== undefined && options.cellSize !== null) {
			this._checkCellSize(options.cellSize);
			this.cellSize = options.cellSize;
		}
		this.source = fn;
		this._cells.clear();
		this._warnedNoSource = false;
		this.bounds = null;
		return this;
	}

	_sample(ix, iz) {
		const key = ix + ',' + iz;
		const cached = this._cells.get(key);
		if (cached !== undefined) return cached;
		const v = this.source(ix * this.cellSize, iz * this.cellSize);
		const value = Number.isFinite(v) ? v : 0;
		this._cells.set(key, value);
		return value;
	}

	/** Билинейная высота из кэш-сетки (пропуски досэмплируются лениво). */
	height(x, z) {
		if (this.source === null) {
			if (!this._warnedNoSource) {
				console.warn('ThreeForge: TerrainHeightfield.height — источник не задан, возвращается 0');
				this._warnedNoSource = true;
			}
			return 0;
		}
		if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;
		const cell = this.cellSize;
		const gx = x / cell, gz = z / cell;
		const ix = Math.floor(gx), iz = Math.floor(gz);
		const fx = gx - ix, fz = gz - iz;
		const d00 = this._sample(ix, iz);
		const d10 = this._sample(ix + 1, iz);
		const d01 = this._sample(ix, iz + 1);
		const d11 = this._sample(ix + 1, iz + 1);
		const top = d00 + (d10 - d00) * fx;
		const bottom = d01 + (d11 - d01) * fx;
		return top + (bottom - top) * fz;
	}

	/** Перечитать кэш в мировом прямоугольнике (инвалидация после правок). */
	refreshRegion(minX, minZ, maxX, maxZ) {
		if (!Number.isFinite(minX) || !Number.isFinite(minZ) ||
			!Number.isFinite(maxX) || !Number.isFinite(maxZ)) {
			throw new Error('TerrainHeightfield.refreshRegion: границы должны быть конечными числами');
		}
		if (minX > maxX || minZ > maxZ) {
			throw new Error('TerrainHeightfield.refreshRegion: minX/minZ должны быть <= maxX/maxZ');
		}
		if (this.source === null) {
			if (!this._warnedNoSource) {
				console.warn('ThreeForge: TerrainHeightfield.refreshRegion — источник не задан');
				this._warnedNoSource = true;
			}
			return this;
		}
		const cell = this.cellSize;
		const ix0 = Math.floor(minX / cell), ix1 = Math.ceil(maxX / cell);
		const iz0 = Math.floor(minZ / cell), iz1 = Math.ceil(maxZ / cell);
		for (let iz = iz0; iz <= iz1; iz++) {
			const wz = iz * cell;
			for (let ix = ix0; ix <= ix1; ix++) {
				const v = this.source(ix * cell, wz);
				this._cells.set(ix + ',' + iz, Number.isFinite(v) ? v : 0);
			}
		}
		this.bounds = { minX, minZ, maxX, maxZ };
		return this;
	}

	/** Полный сброс кэша; следующий height() снова досэмплирует источник. */
	clear() {
		this._cells.clear();
		this.bounds = null;
		return this;
	}
};

/**
 * @typedef {object} PhysicsQueryFilter
 * @property {number} [collisionGroup=0xffffffff] Группы виртуального тела запроса.
 * @property {number} [collisionMask=0xffffffff] Группы тел, принимаемые запросом.
 * @property {boolean} [includeSensors=false] Включить сенсоры в результаты.
 * @property {RigidBody} [exclude] Исключить это тело.
 */

const PhysicsWorld = class extends EventDispatcher {
	constructor(options = {}) {
		super();
		this.gravity = options.gravity !== undefined ? options.gravity.clone() : new Vector3(0, -25, 0);
		this.maxSpeed = options.maxSpeed !== undefined ? options.maxSpeed : 200;
		this.maxStep = options.maxStep !== undefined ? options.maxStep : 0.1;
		this.nanGuard = options.nanGuard !== false;
		this.iterations = options.iterations !== undefined ? options.iterations : 12;
		this.bodies = [];
		this.hash = new SpatialHashGrid(options.cellSize || 8);
		this.hashThreshold = options.hashThreshold !== undefined ? options.hashThreshold : 512;
		this.hashAwakeMin = options.hashAwakeMin !== undefined ? options.hashAwakeMin : 24;
		this.hashAwakeRatio = 0.15;
		this.heightfield = null;
		this.heightfieldGrid = null;
		this.heightfieldEps = 0.5;
		this.heightfieldGroup = options.heightfieldGroup ?? 1;
		this.heightfieldMask = options.heightfieldMask ?? 0xffffffff;
		this.contacts = [];
		this.recordContacts = options.recordContacts === true;
		this._contactState = options.contactEvents === true
			? { previous: new Map(), current: new Map(), events: [], dispatching: false }
			: null;
		this.wakeImpulse = 0.5;
		this.groundSlop = 0.06;
		this.sleepDelay = options.sleepDelay !== undefined ? options.sleepDelay : 0.25;
		this._pairSeen = new Set();
		this._queryBuf = [];
		this._pairs = [];
		this._awake = [];
		this._groundBodies = [];
		this.enabled = true;
	}

	addBody(options) {
		if (options.isBody === true) {
			if (this.bodies.indexOf(options) === -1) this.bodies.push(options);
			return options;
		}
		const body = new RigidBody(options);
		this.bodies.push(body);
		return body;
	}

	removeBody(body) {
		const i = this.bodies.indexOf(body);
		if (i === -1) return this;
		this.bodies.splice(i, 1);
		if (body.sensor) return this;
		const queue = [body];
		for (let q = 0; q < queue.length; q++) {
			const src = queue[q];
			const sp = src.position, sr = this._reach(src) + 0.25;
			for (let k = 0; k < this.bodies.length; k++) {
				const o = this.bodies[k];
				if (o.type !== 'dynamic' || !o.sleeping || o.sensor || !_physPairAllows(src, o)) continue;
				const reach = sr + this._reach(o);
				if (o.position.distanceToSquared(sp) <= reach * reach) {
					o.sleeping = false;
					o._still = 0;
					queue.push(o);
				}
			}
		}
		return this;
	}

	setHeightfield(fn) {
		this.heightfield = fn;
		return this;
	}

	/**
	 * Сеточный heightfield-коллайдер (TerrainHeightfield или объект с height(x,z)).
	 * Сосуществует с setHeightfield(): при наличии grid он имеет приоритет,
	 * heightfield остаётся нетронутым и снова используется после setHeightfieldGrid(null).
	 */
	setHeightfieldGrid(collider) {
		if (collider === null || collider === undefined) {
			this.heightfieldGrid = null;
			return this;
		}
		if (typeof collider === 'function') {
			this.heightfieldGrid = { height: collider };
			return this;
		}
		if (typeof collider.height !== 'function') {
			throw new Error('PhysicsWorld.setHeightfieldGrid: коллайдер должен иметь height(x, z)');
		}
		this.heightfieldGrid = collider;
		return this;
	}

	_heightAt(x, z) {
		const grid = this.heightfieldGrid;
		if (grid !== null) return grid.height(x, z);
		return this.heightfield(x, z);
	}

	step(dt) {
		if (!this.enabled) return this;
		if (!Number.isFinite(dt) || dt <= 0) return this;
		if (this._contactState?.dispatching) throw new Error('PhysicsWorld.step: нельзя вызвать рекурсивно из события контакта');
		if (dt > this.maxStep) dt = this.maxStep;
		const bodies = this.bodies;
		const guard = this.nanGuard === true;
		const hasHeightfield = this.heightfield !== null || this.heightfieldGrid !== null;
		const groundBodies = this._groundBodies;
		groundBodies.length = 0;

		const awake = this._awake;
		awake.length = 0;
		for (let i = 0; i < bodies.length; i++) {
			const b = bodies[i];
			if (b.type !== 'dynamic' || b.sleeping) continue;
			if (!b.sensor) {
				awake.push(b);
				if (hasHeightfield && this._matchesHeightfield(b)) groundBodies.push(b);
			}
			if (guard === true) {
				const p = b.position, v = b.velocity;
				if (!Number.isFinite(p.x + p.y + p.z)) {
					const pp = b.prevPosition;
					if (Number.isFinite(pp.x + pp.y + pp.z)) p.copy(pp);
					else p.set(0, 0, 0);
				}
				if (!Number.isFinite(v.x + v.y + v.z)) v.set(0, 0, 0);
			}
			b.prevPosition.copy(b.position);
			b.velocity.addScaledVector(this.gravity, dt);
			const speedSq = b.velocity.lengthSq();
			if (speedSq > this.maxSpeed * this.maxSpeed) b.velocity.multiplyScalar(this.maxSpeed / Math.sqrt(speedSq));
			const damp = 1 - b.linearDamping * dt;
			b.velocity.multiplyScalar(damp > 0 ? damp : 0);
			b.position.addScaledVector(b.velocity, dt);
			b.grounded = false;
			b.onGroundSurface = false;
		}
		this.contacts.length = 0;

		const awakeCount = awake.length;
		const useHash = bodies.length >= this.hashThreshold && awakeCount >= this.hashAwakeMin;
		const pairs = this._pairs;
		pairs.length = 0;
		if (useHash) {
			this.hash.clear();
			for (const body of bodies) if (!body.sensor) this.hash.insert(body);
			this._pairSeen.clear();
			for (const a of awake) {
				a.getBounds(_physBoxA);
				const query = this._queryBuf;
				query.length = 0;
				this.hash.queryBox(_physBoxA, query);
				const reachA = this._reach(a);
				for (let q = 0; q < query.length; q++) {
					const b = query[q];
					if (b === a || (a.invMass === 0 && b.invMass === 0) || !_physPairAllows(a, b)) continue;
					const pairId = _physPairKey(a, b);
					if (this._pairSeen.has(pairId)) continue;
					this._pairSeen.add(pairId);
					_physDelta.subVectors(b.position, a.position);
					const reach = reachA + this._reach(b);
					if (_physDelta.lengthSq() > reach * reach) continue;
					pairs.push(a, b);
				}
			}
		} else {
			for (let ai = 0; ai < awake.length; ai++) {
				const a = awake[ai];
				const reachA = this._reach(a);
				const ax = a.position.x, ay = a.position.y, az = a.position.z;
				for (let j = 0; j < bodies.length; j++) {
					const b = bodies[j];
					if (b === a || b.sensor) continue;
					if (b.type === 'dynamic' && !b.sleeping && b.id < a.id) continue;
					if ((a.invMass === 0 && b.invMass === 0) || !_physPairAllows(a, b)) continue;
					const dx = b.position.x - ax, dy = b.position.y - ay, dz = b.position.z - az;
					const reach = reachA + this._reach(b);
					if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
					pairs.push(a, b);
				}
			}
		}

		for (let iter = 0; iter < this.iterations; iter++) {
			for (let i = 0; i < groundBodies.length; i++) this._collideHeightfield(groundBodies[i]);
			for (let p = 0; p < pairs.length; p += 2) this._collidePair(pairs[p], pairs[p + 1]);
		}

		const minSpeedSq = Math.max(this.gravity.lengthSq() * dt * dt * 1.44, 0.04);
		for (let i = 0; i < bodies.length; i++) {
			const b = bodies[i];
			if (b.type !== 'dynamic' || b.sleeping) continue;
			const threshold = Math.max(b.sleepThreshold, minSpeedSq);
			if (b.grounded && b.velocity.lengthSq() < threshold) {
				b._still += dt;
				if (b._still >= this.sleepDelay) {
					b.velocity.set(0, 0, 0);
					b.sleeping = true;
					b.prevPosition.copy(b.position);
				}
			} else {
				b._still = 0;
			}
		}
		if (this._contactState !== null) this._dispatchContacts(hasHeightfield);
		return this;
	}

	_matchesHeightfield(body) {
		return _physLayersMatch(body.collisionGroup, body.collisionMask, this.heightfieldGroup, this.heightfieldMask);
	}

	_dispatchContacts(hasHeightfield) {
		const state = this._contactState;
		const bodies = this.bodies;
		const byHash = bodies.length > 1 && bodies.length >= this.hashThreshold;
		const query = this._queryBuf;
		// Solver candidates omit sleeping/static pairs and use pre-correction positions.
		if (byHash) {
			this.hash.clear();
			for (const body of bodies) this.hash.insert(body);
		}
		for (let i = 0; i < bodies.length; i++) {
			const a = bodies[i];
			if (hasHeightfield && (a.sensor || a.type === 'dynamic') && this._matchesHeightfield(a)) {
				const { x, y, z } = a.position;
				const support = a.shape === 'sphere' ? a.radius : a.halfExtents.y;
				const gap = y - support - this._heightAt(x, z);
				if (a.sensor ? gap <= 0 : gap < this.groundSlop) _physCollectContact(state, -a.id, a, null, a.sensor);
			}
			if (byHash) {
				query.length = 0;
				this.hash.queryBox(a.getBounds(_physBoxA), query);
			}
			const candidates = byHash ? query : bodies;
			for (let j = byHash ? 0 : i + 1; j < candidates.length; j++) {
				const b = candidates[j];
				if (byHash && b.id <= a.id) continue;
				const sensor = a.sensor || b.sensor;
				if ((!sensor && a.invMass === 0 && b.invMass === 0) || !_physPairAllows(a, b) || !_physBodiesTouch(a, b)) continue;
				const first = a.id < b.id;
				_physCollectContact(state, _physPairKey(a, b), first ? a : b, first ? b : a, sensor);
			}
		}
		query.length = 0;
		const { previous, current, events } = state;
		for (const [key, contact] of previous) {
			if (!current.has(key)) events.push({ type: 'contactexit', ...contact });
		}
		state.previous = current;
		state.current = previous;
		previous.clear();

		state.dispatching = true;
		try {
			for (const event of events) this.dispatchEvent(event);
		} finally {
			events.length = 0;
			state.dispatching = false;
		}
	}

	_reach(body) {
		return body.shape === 'sphere'
			? body.radius
			: body.halfExtents.x + body.halfExtents.y + body.halfExtents.z;
	}

	_collidePair(a, b) {
		if (a.shape === 'sphere' && b.shape === 'sphere') this._sphereSphere(a, b);
		else if (a.shape === 'sphere' && b.shape === 'box') this._sphereBox(a, b);
		else if (a.shape === 'box' && b.shape === 'sphere') this._sphereBox(b, a);
		else this._boxBox(a, b);
	}

	_sphereSphere(a, b) {
		_physDelta.subVectors(b.position, a.position);
		const rSum = a.radius + b.radius;
		const distSq = _physDelta.lengthSq();
		if (distSq >= rSum * rSum) return;
		const dist = Math.sqrt(distSq);
		if (dist > 0) {
			_physNormal.copy(_physDelta).multiplyScalar(1 / dist);
		} else {
			// Coincident centers have no normal. Keep the incoming side if known.
			_physNormal.subVectors(b.prevPosition, a.prevPosition);
			if (_physNormal.lengthSq() > 0) _physNormal.normalize();
			else _physNormal.set(1, 0, 0);
		}
		const depth = rSum - dist;
		const point = _physTmp1.copy(a.position).addScaledVector(_physNormal, a.radius);
		this._resolve(a, b, _physNormal, depth, point);
	}

	_sphereBox(sphere, box) {
		_physDelta.copy(sphere.position).clamp(
			_physTmp1.copy(box.position).sub(box.halfExtents),
			_physTmp2.copy(box.position).add(box.halfExtents)
		);
		_physNormal.subVectors(sphere.position, _physDelta);
		const distSq = _physNormal.lengthSq();
		if (distSq >= sphere.radius * sphere.radius) return;
		let dist = Math.sqrt(distSq);
		if (dist === 0) {
			// The closest point on the solid is the center itself. Find the
			// nearest surface instead and include the distance to it in depth.
			const x = sphere.position.x - box.position.x;
			const y = sphere.position.y - box.position.y;
			const z = sphere.position.z - box.position.z;
			const gapX = box.halfExtents.x - Math.abs(x);
			const gapY = box.halfExtents.y - Math.abs(y);
			const gapZ = box.halfExtents.z - Math.abs(z);
			let gap;
			if (gapY <= gapX && gapY <= gapZ) {
				_physNormal.set(0, y < 0 ? -1 : 1, 0);
				gap = gapY;
			} else if (gapX <= gapZ) {
				_physNormal.set(x < 0 ? -1 : 1, 0, 0);
				gap = gapX;
			} else {
				_physNormal.set(0, 0, z < 0 ? -1 : 1);
				gap = gapZ;
			}
			_physDelta.addScaledVector(_physNormal, gap);
			dist = -gap;
		} else {
			_physNormal.multiplyScalar(1 / dist);
		}
		const depth = sphere.radius - dist;
		this._resolve(box, sphere, _physNormal, depth, _physDelta);
	}

	_boxBox(a, b) {
		a.getBounds(_physBoxA);
		b.getBounds(_physBoxB);
		const ox = Math.min(_physBoxA.max.x, _physBoxB.max.x) - Math.max(_physBoxA.min.x, _physBoxB.min.x);
		if (ox <= 0) return;
		const oy = Math.min(_physBoxA.max.y, _physBoxB.max.y) - Math.max(_physBoxA.min.y, _physBoxB.min.y);
		if (oy <= 0) return;
		const oz = Math.min(_physBoxA.max.z, _physBoxB.max.z) - Math.max(_physBoxA.min.z, _physBoxB.min.z);
		if (oz <= 0) return;
		let depth;
		if (ox <= oy && ox <= oz) {
			_physNormal.set(a.position.x < b.position.x ? 1 : -1, 0, 0);
			depth = ox;
		} else if (oy <= oz) {
			_physNormal.set(0, a.position.y < b.position.y ? 1 : -1, 0);
			depth = oy;
		} else {
			_physNormal.set(0, 0, a.position.z < b.position.z ? 1 : -1);
			depth = oz;
		}
		this._resolve(a, b, _physNormal, depth, _physDelta.copy(a.position));
	}

	_resolve(a, b, normal, depth, point) {
		if (this.recordContacts) {
			this.contacts.push({ a, b, normal: normal.clone(), depth, point: point.clone() });
		}
		_physDelta.subVectors(b.velocity, a.velocity);
		const vn = _physDelta.dot(normal);

		const restitution = Math.min(a.restitution, b.restitution);
		const invMassSum = a.invMass + b.invMass;
		if (invMassSum === 0) return;

		const jn = -(1 + restitution) * Math.min(vn, 0) / invMassSum;
		const wake = Math.abs(jn) > this.wakeImpulse;
		const invA = (a.sleeping === true && wake === false) ? 0 : a.invMass;
		const invB = (b.sleeping === true && wake === false) ? 0 : b.invMass;
		const invEff = invA + invB;
		if (invEff === 0) return;
		const je = -(1 + restitution) * Math.min(vn, 0) / invEff;
		_physImpulse.copy(normal).multiplyScalar(je);
		a.velocity.addScaledVector(_physImpulse, -invA);
		b.velocity.addScaledVector(_physImpulse, invB);

		_physDelta.subVectors(b.velocity, a.velocity);
		_physTmp1.copy(normal).multiplyScalar(_physDelta.dot(normal));
		_physTmp2.subVectors(_physDelta, _physTmp1);
		const vt = _physTmp2.length();
		if (vt > 1e-6) {
			_physTmp2.multiplyScalar(1 / vt);
			const mu = Math.sqrt(a.friction * b.friction);
			let jt = -vt / invEff;
			const maxFriction = Math.abs(je) * mu;
			if (jt < -maxFriction) jt = -maxFriction;
			else if (jt > maxFriction) jt = maxFriction;
			a.velocity.addScaledVector(_physTmp2, -jt * invA);
			b.velocity.addScaledVector(_physTmp2, jt * invB);
		}

		const correction = Math.max(depth - 0.005, 0) / invEff * 0.55;
		a.position.addScaledVector(normal, -correction * invA);
		b.position.addScaledVector(normal, correction * invB);

		if (wake === true) {
			if (a.sleeping === true) { a.sleeping = false; a._still = 0; }
			if (b.sleeping === true) { b.sleeping = false; b._still = 0; }
		}
		if (normal.y > 0.6 && b.invMass > 0) b.grounded = true;
		if (normal.y < -0.6 && a.invMass > 0) a.grounded = true;
	}

	_collideHeightfield(body) {
		const x = body.position.x, z = body.position.z;
		const support = body.shape === 'sphere' ? body.radius : body.halfExtents.y;
		const groundY = this._heightAt(x, z);
		const penetration = groundY + support - body.position.y;
		if (penetration <= -this.groundSlop) return;
		if (penetration <= 0) {
			body.grounded = true;
			body.onGroundSurface = true;
			return;
		}
		const eps = this.heightfieldEps;
		const hL = this._heightAt(x - eps, z), hR = this._heightAt(x + eps, z);
		const hD = this._heightAt(x, z - eps), hU = this._heightAt(x, z + eps);
		_physNormal.set(hL - hR, 2 * eps, hD - hU);
		if (_physNormal.y < 0) _physNormal.y = -_physNormal.y;
		if (_physNormal.lengthSq() < 1e-12) _physNormal.set(0, 1, 0);
		_physNormal.normalize();

		if (body.type !== 'dynamic') return;
		const vn = body.velocity.dot(_physNormal);
		if (vn < 0) {
			const bounce = vn < -6 ? body.restitution : 0;
			body.velocity.addScaledVector(_physNormal, -(1 + bounce) * vn);
			_physTmp1.copy(_physNormal).multiplyScalar(body.velocity.dot(_physNormal));
			_physTmp2.subVectors(body.velocity, _physTmp1);
			if (_physTmp2.length() > 1e-6) {
				const friction = Math.min(1, body.friction * (1 + Math.abs(vn) * 0.02));
				body.velocity.addScaledVector(_physTmp2, -friction);
			}
		}
		body.position.addScaledVector(_physNormal, penetration);
		body.grounded = _physNormal.y > 0.6;
		body.onGroundSurface = true;
		if (vn < -this.wakeImpulse) body.sleeping = false;
		if (this.recordContacts) {
			this.contacts.push({
				a: body, b: null,
				normal: _physNormal.clone(), depth: penetration,
				point: new Vector3(x, groundY, z)
			});
		}
	}

	/**
	 * Ближайшее попадание луча по телам (сферы — точно, боксы — по AABB).
	 *
	 * ИСПРАВЛЕНО (N2):
	 *  · направление нормируется — Ray.intersectSphere/intersectBox требуют
	 *    единичный dir, иначе при `direction.length() !== 1` возвращаемая
	 *    `distance` была дистанцией в «длинях направления», а maxDistance
	 *    сравнивалось не с метрами (тихий источник багов прицеливания);
	 *  · результат можно писать в свой объект (`out`) — прежняя версия
	 *    аллоцировала `{body, point: Vector3.clone(), distance}` на каждое
	 *    улучшение хита, то есть до нескольких объектов за кадр в горячем пути
	 *    (рейкаст земли под игроком делается каждый шаг физики).
	 *
	 * @param {THREE.Vector3} origin - Начало луча (мир).
	 * @param {THREE.Vector3} direction - Направление (нормируется внутри).
	 * @param {number} [maxDistance=Infinity] - Ограничение дистанции, метры.
	 * @param {{body:RigidBody,point:THREE.Vector3,distance:number}|null} [out=null] - Куда писать хит.
	 * @param {PhysicsQueryFilter} [filter] Фильтр слоёв, сенсоров и исключаемого тела.
	 * @returns {{body:RigidBody,point:THREE.Vector3,distance:number}|null}
	 */
	raycast(origin, direction, maxDistance = Infinity, out = null, {
		collisionGroup = 0xffffffff, collisionMask = 0xffffffff, includeSensors = false, exclude = null
	} = _physDefaultFilter) {
		_physRay.origin.copy(origin);
		_physRay.direction.copy(direction);
		const len = _physRay.direction.length();
		if (!(len > 1e-9)) return null;
		_physRay.direction.multiplyScalar(1 / len);
		let closest = null;
		let best = maxDistance;
		for (let i = 0; i < this.bodies.length; i++) {
			const body = this.bodies[i];
			if (!_physQueryAllows(body, collisionGroup, collisionMask, includeSensors, exclude)) continue;
			let hitPoint = null;
			if (body.shape === 'sphere') {
				_physSphere.center.copy(body.position);
				_physSphere.radius = body.radius;
				hitPoint = _physRay.intersectSphere(_physSphere, _physTmp1);
			} else {
				body.getBounds(_physBoxA);
				hitPoint = _physRay.intersectBox(_physBoxA, _physTmp1);
			}
			if (hitPoint === null) continue;
			const dist = origin.distanceTo(_physTmp1);
			if (dist < best) {
				best = dist;
				if (closest === null) {
					closest = out !== null ? out : { body: null, point: new Vector3(), distance: 0 };
				}
				closest.body = body;
				closest.point.copy(_physTmp1);
				closest.distance = dist;
			}
		}
		return closest;
	}

	/**
	 * Добавляет в out тела, пересекающие мировой AABB (сферы проверяются точно).
	 * @param {THREE.Box3} box
	 * @param {RigidBody[]} [out]
	 * @param {PhysicsQueryFilter} [filter]
	 * @returns {RigidBody[]}
	 */
	overlapBox(box, out = [], {
		collisionGroup = 0xffffffff, collisionMask = 0xffffffff, includeSensors = false, exclude = null
	} = _physDefaultFilter) {
		for (const body of this.bodies) {
			if (_physQueryAllows(body, collisionGroup, collisionMask, includeSensors, exclude)
				&& _physBodyTouchesBox(body, box)) out.push(body);
		}
		return out;
	}

	explode(position, radius, strength) {
		for (let i = 0; i < this.bodies.length; i++) {
			const b = this.bodies[i];
			if (b.invMass === 0) continue;
			_physDelta.subVectors(b.position, position);
			const dist = _physDelta.length();
			if (dist > radius || dist === 0) continue;
			const falloff = 1 - dist / radius;
			b.applyImpulse(_physDelta.multiplyScalar(strength * falloff / dist));
		}
		return this;
	}

	/** Будит динамические тела, пересекающие круг в плоскости XZ. */
	wakeRegion(x, z, radius) {
		for (const body of this.bodies) {
			if (body.type !== 'dynamic' || !body.sleeping) continue;
			const reach = radius + this._reach(body);
			if ((body.position.x - x) ** 2 + (body.position.z - z) ** 2 <= reach ** 2) {
				body.sleeping = false;
				body._still = 0;
			}
		}
		return this;
	}

	clear() {
		this.hash.clear();
		this._awake.length = 0;
		this._groundBodies.length = 0;
		this._pairs.length = 0;
		this._queryBuf.length = 0;
		this._pairSeen.clear();
		this._contactState?.previous.clear();
		this.bodies.length = 0;
		this.contacts.length = 0;
		return this;
	}
};

// Upright kinematic capsule. Sweeping against a body is equivalent to sweeping
// the feet point against its box expanded by the capsule segment, then rounded.
const _FirstPersonCapsule = class {
	constructor(controller, { world, radius = 0.35, height = 1.8, stepHeight = 0.3,
		maxSlopeAngle = 50, groundSnap = 0.15, collisionGroup = 1, collisionMask = 0xffffffff, exclude = null }) {
		if (!(world instanceof PhysicsWorld)) throw new TypeError('FirstPersonController: capsule.world должен быть PhysicsWorld');
		if (!Number.isFinite(radius) || radius <= 0 || !Number.isFinite(height) || height < 2 * radius
			|| !Number.isFinite(stepHeight) || stepHeight < 0 || !Number.isFinite(groundSnap) || groundSnap < 0
			|| !Number.isFinite(maxSlopeAngle) || maxSlopeAngle < 0 || maxSlopeAngle >= 90) {
			throw new RangeError('FirstPersonController: недопустимые размеры капсулы, ступень, склон или привязка к земле');
		}
		this.controller = controller;
		this.world = world;
		this.radius = radius;
		this.height = height;
		this.stepHeight = stepHeight;
		this.groundSnap = groundSnap;
		this.walkY = Math.cos(maxSlopeAngle * Math.PI / 180);
		this.skin = Math.min(0.001, radius * 0.01);
		this.filter = { collisionGroup, collisionMask, exclude };
		this.previousFeet = controller.feet.clone();
		this.support = null;
		this.supportPosition = new Vector3();
		this._bounds = new Box3();
		this._core = new Box3();
		this._candidates = [];
		this._normal = new Vector3();
		this._hitNormal = new Vector3();
		this._start = new Vector3();
		this._step = new Vector3();
	}

	heightAt(x, z) {
		const world = this.world, filter = this.filter;
		if (!_physLayersMatch(filter.collisionGroup, filter.collisionMask, world.heightfieldGroup, world.heightfieldMask)) return -Infinity;
		if (this.controller.groundFn !== null) return this.controller.groundFn(x, z);
		return world.heightfield !== null || world.heightfieldGrid !== null ? world._heightAt(x, z) : -Infinity;
	}

	_terrainGap(x, y, z) {
		const h = this.heightAt(x, z);
		if (!Number.isFinite(h)) return Infinity;
		const e = this.radius * 0.25;
		const l = this.heightAt(x - e, z), r = this.heightAt(x + e, z);
		const b = this.heightAt(x, z - e), f = this.heightAt(x, z + e);
		this._normal.set((Number.isFinite(l) ? l : h) - (Number.isFinite(r) ? r : h), 2 * e,
			(Number.isFinite(b) ? b : h) - (Number.isFinite(f) ? f : h)).normalize();
		return (y + this.radius - h) * this._normal.y - this.radius - this.skin;
	}

	_setCore(body) {
		const core = this._core;
		let radius = this.radius + this.skin;
		if (body.shape === 'sphere') {
			core.min.copy(body.position);
			core.max.copy(body.position);
			radius += body.radius;
		} else {
			body.getBounds(core);
		}
		core.min.y -= this.height - this.radius;
		core.max.y -= this.radius;
		return radius;
	}

	_coreGap(x, y, z, radius) {
		const { min, max } = this._core;
		const dx = x - Math.max(min.x, Math.min(max.x, x));
		const dy = y - Math.max(min.y, Math.min(max.y, y));
		const dz = z - Math.max(min.z, Math.min(max.z, z));
		const distanceSq = dx * dx + dy * dy + dz * dz;
		if (distanceSq > 0) {
			const distance = Math.sqrt(distanceSq);
			this._normal.set(dx, dy, dz).multiplyScalar(1 / distance);
			return distance - radius;
		}
		const gx = Math.min(x - min.x, max.x - x);
		const gy = Math.min(y - min.y, max.y - y);
		const gz = Math.min(z - min.z, max.z - z);
		if (gx <= gy && gx <= gz) this._normal.set(x - min.x <= max.x - x ? -1 : 1, 0, 0);
		else if (gy <= gz) this._normal.set(0, y - min.y <= max.y - y ? -1 : 1, 0);
		else this._normal.set(0, 0, z - min.z <= max.z - z ? -1 : 1);
		return -Math.min(gx, gy, gz) - radius;
	}

	_query(feet, dx, dy, dz) {
		const { x, y, z } = feet, r = this.radius + this.skin;
		const bounds = this._bounds;
		bounds.min.set(x + Math.min(dx, 0) - r, y + Math.min(dy, 0) - this.skin, z + Math.min(dz, 0) - r);
		bounds.max.set(x + Math.max(dx, 0) + r, y + Math.max(dy, 0) + this.height + this.skin, z + Math.max(dz, 0) + r);
		this._candidates.length = 0;
		return this.world.overlapBox(bounds, this._candidates, this.filter);
	}

	_sweep(feet, dx, dy, dz, ignore = null) {
		const { x, y, z } = feet, normal = this._normal;
		this._hitTime = 1;
		this._hitBody = null;
		if (dx === 0 && dy === 0 && dz === 0) return false;
		for (const body of this._query(feet, dx, dy, dz)) {
			if (body === ignore) continue;
			const radius = this._setCore(body);
			// Advance to the separating plane, then recompute it on rounded edges.
			for (let t = 0, i = 0; t < this._hitTime && i < 24; i++) {
				const gap = this._coreGap(x + dx * t, y + dy * t, z + dz * t, radius);
				const closing = -dx * normal.x - dy * normal.y - dz * normal.z;
				if (closing <= 1e-9) break;
				if (gap <= 1e-7) {
					this._hitTime = t;
					this._hitBody = body;
					this._hitNormal.copy(normal);
					break;
				}
				t += gap / closing;
			}
		}
		this._candidates.length = 0;

		if (this.controller.groundFn !== null || this.world.heightfield !== null || this.world.heightfieldGrid !== null) {
			const limit = this._hitTime;
			const horizontal = Math.hypot(dx, dz) * limit;
			if (horizontal === 0) {
				const gap = this._terrainGap(x, y, z);
				const closing = -dy * normal.y;
				const hit = Number.isFinite(gap) && closing > 0 ? Math.max(0, gap / closing) : Infinity;
				if (hit < limit) {
					this._hitTime = hit;
					this._hitBody = null;
					this._hitNormal.copy(normal);
				}
			} else {
				// Height functions have no continuous query; find a bracket by sampling.
				const samples = Math.ceil(horizontal / (this.radius * 0.5));
				for (let i = 1, lo = 0; i <= samples; i++) {
					let hi = limit * i / samples;
					if (this._terrainGap(x + dx * hi, y + dy * hi, z + dz * hi) < -1e-7) {
						for (let n = 0; n < 16; n++) {
							const mid = (lo + hi) * 0.5;
							if (this._terrainGap(x + dx * mid, y + dy * mid, z + dz * mid) < -1e-7) hi = mid;
							else lo = mid;
						}
						this._terrainContactNormal(x + dx * hi, y + dy * hi, z + dz * hi);
						this._hitTime = lo;
						this._hitBody = null;
						break;
					}
					lo = hi;
				}
			}
		}
		return this._hitTime < 1;
	}

	_terrainContactNormal(x, y, z) {
		// Differentiate the capsule clearance, not just the height: its
		// radius shifts the support surface as the slope changes.
		const e = this.radius * 1e-4;
		const center = this._terrainGap(x, y, z);
		const vertical = this._normal.y;
		const nx = this._normal.x, nz = this._normal.z;
		const dx = this._terrainGap(x + e, y, z) - this._terrainGap(x - e, y, z);
		const dz = this._terrainGap(x, y, z + e) - this._terrainGap(x, y, z - e);
		this._hitNormal.set(Number.isFinite(center + dx) ? dx / (2 * e) : nx, vertical,
			Number.isFinite(center + dz) ? dz / (2 * e) : nz).normalize();
	}

	_slide(feet, dx, dy, dz, walking = false, ignore = null, landing = null) {
		let wall = false;
		for (let i = 0; i < 5 && dx * dx + dy * dy + dz * dz > 1e-14; i++) {
			const hit = this._sweep(feet, dx, dy, dz, ignore);
			const t = this._hitTime;
			feet.x += dx * t; feet.y += dy * t; feet.z += dz * t;
			if (!hit) break;
			const normal = this._hitNormal;
			const body = this._hitBody;
			if (landing !== null && dy < 0 && normal.y >= this.walkY) {
				this._land(landing);
				break;
			}
			// A rounded capsule edge must not turn a vertical riser into a ramp.
			const riser = body?.shape === 'box' && normal.y > 0
				&& body.position.y + body.halfExtents.y > feet.y + 2 * this.skin;
			if (walking && (normal.y < this.walkY || riser) && normal.x * normal.x + normal.z * normal.z > 1e-9) {
				normal.setY(0).normalize();
				wall = true;
			} else if (body === null && walking) {
				// Leave room for a tangential move on a curved height surface.
				feet.addScaledVector(normal, this.skin * 0.02);
			}
			const into = Math.min(0, dx * normal.x + dy * normal.y + dz * normal.z);
			dx = (dx - into * normal.x) * (1 - t);
			dy = (dy - into * normal.y) * (1 - t);
			dz = (dz - into * normal.z) * (1 - t);
		}
		return wall;
	}

	prepare(controller) {
		const feet = controller.feet, support = this.support;
		if (support !== null) {
			const { collisionGroup, collisionMask, exclude } = this.filter;
			if (this.world.bodies.includes(support) && _physQueryAllows(support, collisionGroup, collisionMask, false, exclude)) {
				this._slide(feet, support.position.x - this.supportPosition.x, support.position.y - this.supportPosition.y,
					support.position.z - this.supportPosition.z, false, support);
			} else {
				this.support = null;
				controller.onGround = false;
			}
		}
		// Moving bodies and teleports can start a step in penetration.
		for (let i = 0; i < 6; i++) {
			let gap = this._terrainGap(feet.x, feet.y, feet.z);
			this._hitNormal.copy(this._normal);
			for (const body of this._query(feet, 0, 0, 0)) {
				const distance = this._coreGap(feet.x, feet.y, feet.z, this._setCore(body));
				if (distance < gap) {
					gap = distance;
					this._hitNormal.copy(this._normal);
				}
			}
			this._candidates.length = 0;
			if (gap >= -1e-7) break;
			feet.addScaledVector(this._hitNormal, -gap + 1e-7);
		}
	}

	_tryStep(controller, dx, dz) {
		const feet = controller.feet;
		const start = this._start, trial = this._step.copy(start);
		const maxLift = this.stepHeight + 2 * this.skin;
		this._sweep(trial, 0, maxLift, 0);
		const lift = maxLift * this._hitTime;
		if (lift <= this.skin) return false;
		trial.y += lift;
		this._slide(trial, dx, 0, dz, true);
		const extra = (trial.x - feet.x) * dx + (trial.z - feet.z) * dz;
		if (extra <= 1e-7) return false;
		const down = -(lift + this.groundSnap + 2 * this.skin);
		if (!this._sweep(trial, 0, down, 0)) return false;
		trial.y += down * this._hitTime;
		const body = this._hitBody;
		const top = body?.shape === 'box' ? body.position.y + body.halfExtents.y : trial.y;
		// During a step onto a box, first contact may be on its rounded capsule
		// edge; the riser's actual top, not that normal, limits the step height.
		if (Math.max(trial.y, top) - start.y > lift
			|| this._hitNormal.y < (body?.shape === 'box' ? 1e-6 : this.walkY)) return false;
		feet.copy(trial);
		this._land(controller);
		return true;
	}

	_land(controller) {
		controller.velocity.y = 0;
		controller.onGround = true;
		this.support = this._hitBody;
		if (this.support !== null) this.supportPosition.copy(this.support.position);
	}

	move(controller, dt) {
		const { feet, velocity, onGround } = controller;
		const dx = velocity.x * dt, dz = velocity.z * dt, dy = velocity.y * dt;
		this._start.copy(feet);
		const wall = this._slide(feet, dx, 0, dz, true);
		if (wall && onGround && this.stepHeight > 0 && this._tryStep(controller, dx, dz)) return;

		controller.onGround = false;
		this.support = null;
		const snap = dy <= 0 ? (onGround ? this.groundSnap : 0) + 2 * this.skin : 0;
		const travel = dy - snap;
		if (!this._sweep(feet, 0, travel, 0)) {
			feet.y += dy;
		} else if (dy <= 0 && this._hitNormal.y >= this.walkY) {
			feet.y += travel * this._hitTime;
			this._land(controller);
		} else if (dy > 0) {
			feet.y += dy * this._hitTime;
			velocity.y = 0;
		} else {
			this._slide(feet, 0, dy, 0, false, null, controller);
		}
	}
};

const _inputMouseDelta = new Vector2();

const InputManager = class extends EventDispatcher {
	constructor(domElement = null) {
		super();
		this.domElement = domElement || (typeof document !== 'undefined' ? document.body : null);
		this.keys = new Set();
		this._pressed = new Set();
		this._released = new Set();
		this.mouse = { x: 0, y: 0, dx: 0, dy: 0, wheel: 0 };
		this.mouseButtons = new Set();
		this._lookDrag = false;
		this._actions = new Map();
		this._axes = new Map();
		this._context = 'default';
		this._contexts = new Map([[this._context, { actions: this._actions, axes: this._axes }]]);
		this._boundCodes = new Set();
		this.pointerLocked = false;
		this.gamepadIndex = null;
		this.gamepadDeadzone = 0.18;
		this.enabled = true;
		this._gamepadCache = null;
		this._gamepadCached = false;
		this._gamepadButtons = new Set();
		this._ignoredButtons = new Set();
		this._onKeyDown = this._onKeyDown.bind(this);
		this._onKeyUp = this._onKeyUp.bind(this);
		this._onMouseMove = this._onMouseMove.bind(this);
		this._onMouseDown = this._onMouseDown.bind(this);
		this._onMouseUp = this._onMouseUp.bind(this);
		this._onWheel = this._onWheel.bind(this);
		this._onContext = e => {
			if (this.enabled && this.domElement !== null && this.domElement.contains(e.target)) e.preventDefault();
		};
		this._onLockChange = this._onLockChange.bind(this);
		this._onLockError = event => this.dispatchEvent({ type: 'pointerlockerror', event });
		this._engine = null;
		this._endFrameSystem = null;
		this._onBlur = this._onBlur.bind(this);
		this._connected = false;
		this.connect();
	}

	connect() {
		if (this.domElement === null || typeof window === 'undefined') return this;
		if (this._connected === true) return this;
		this._connected = true;
		window.addEventListener('keydown', this._onKeyDown);
		window.addEventListener('keyup', this._onKeyUp);
		window.addEventListener('mousemove', this._onMouseMove);
		window.addEventListener('mousedown', this._onMouseDown);
		window.addEventListener('mouseup', this._onMouseUp);
		window.addEventListener('wheel', this._onWheel, { passive: true });
		window.addEventListener('contextmenu', this._onContext);
		window.addEventListener('blur', this._onBlur);
		document.addEventListener('visibilitychange', this._onBlur);
		document.addEventListener('pointerlockchange', this._onLockChange);
		document.addEventListener('pointerlockerror', this._onLockError);
		return this;
	}

	disconnect() {
		this._resetState();
		if (this.domElement === null || typeof window === 'undefined') return this;
		if (this._connected !== true) return this;
		this._connected = false;
		window.removeEventListener('keydown', this._onKeyDown);
		window.removeEventListener('keyup', this._onKeyUp);
		window.removeEventListener('mousemove', this._onMouseMove);
		window.removeEventListener('mousedown', this._onMouseDown);
		window.removeEventListener('mouseup', this._onMouseUp);
		window.removeEventListener('wheel', this._onWheel);
		window.removeEventListener('contextmenu', this._onContext);
		window.removeEventListener('blur', this._onBlur);
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', this._onBlur);
			document.removeEventListener('pointerlockchange', this._onLockChange);
			document.removeEventListener('pointerlockerror', this._onLockError);
		}
		return this;
	}

	/** Переключить набор привязок и очистить ввод предыдущего экрана. */
	setContext(name) {
		if (typeof name !== 'string' || !name.trim()) throw new TypeError('InputManager: ожидается имя контекста');
		if (name === this._context) return this;
		let context = this._contexts.get(name);
		if (!context) {
			context = { actions: new Map(), axes: new Map() };
			this._contexts.set(name, context);
		}
		this.gamepad();
		this._resetState(true);
		this._context = name;
		this._actions = context.actions;
		this._axes = context.axes;
		this._refreshBoundCodes();
		return this;
	}

	// Редкие изменения настроек. Одна клавиша может принадлежать нескольким действиям и осям.
	_refreshBoundCodes() {
		this._boundCodes.clear();
		for (const set of this._actions.values()) {
			for (const code of set) {
				if (!code.startsWith('Mouse') && !code.startsWith('Gamepad')) this._boundCodes.add(code);
			}
		}
		for (const { negative, positive } of this._axes.values()) {
			if (negative) this._boundCodes.add(String(negative));
			if (positive) this._boundCodes.add(String(positive));
		}
	}

	/** Привязки: KeyboardEvent.code, MouseN или GamepadN (индекс кнопки). */
	bind(action, ...codes) {
		let set = this._actions.get(action);
		if (set === undefined) { set = new Set(); this._actions.set(action, set); }
		for (const code of codes) set.add(String(code));
		this._refreshBoundCodes();
		return this;
	}

	/** Заменить все кнопки действия в активном контексте. */
	rebind(action, ...codes) {
		this._actions.delete(action);
		return this.bind(action, ...codes);
	}

	/** Снять привязки действия в активном контексте. */
	unbind(action) {
		if (this._actions.delete(action)) this._refreshBoundCodes();
		return this;
	}

	bindAxis(axis, negativeCode, positiveCode, gamepadAxis = null) {
		this._axes.set(axis, { negative: negativeCode, positive: positiveCode, gamepadAxis });
		this._refreshBoundCodes();
		return this;
	}

	/** Снять привязку оси в активном контексте. */
	unbindAxis(axis) {
		if (this._axes.delete(axis)) this._refreshBoundCodes();
		return this;
	}

	isDown(action) {
		const set = this._actions.get(action);
		if (set === undefined) return false;
		this.gamepad();
		for (const code of set) {
			if (code.startsWith('Mouse')) {
				if (this.mouseButtons.has(Number(code.slice(5)))) return true;
			} else if (code.startsWith('Gamepad')) {
				if (this._gamepadButtons.has(code)) return true;
			} else if (this.keys.has(code)) return true;
		}
		return false;
	}

	isPressed(action) {
		const set = this._actions.get(action);
		if (set === undefined) return false;
		this.gamepad();
		for (const code of set) if (this._pressed.has(code)) return true;
		return false;
	}

	isReleased(action) {
		const set = this._actions.get(action);
		if (set === undefined) return false;
		this.gamepad();
		for (const code of set) if (this._released.has(code)) return true;
		return false;
	}

	axis(name) {
		const def = this._axes.get(name);
		if (def === undefined) return 0;
		let value = 0;
		if (this.keys.has(def.negative)) value -= 1;
		if (this.keys.has(def.positive)) value += 1;
		const pad = this.gamepad();
		if (pad !== null && def.gamepadAxis !== null) {
			const stick = pad.axes[def.gamepadAxis] || 0;
			const dead = this.gamepadDeadzone;
			const magnitude = Math.abs(stick);
			if (magnitude > dead) {
				const scaled = (magnitude - dead) / Math.max(1e-6, 1 - dead);
				value += Math.sign(stick) * Math.min(1, scaled);
			}
		}
		return Math.max(-1, Math.min(1, value));
	}

	isKeyDown(code) { return this.keys.has(code); }

	/**
	 * Включить/выключить обработку ввода.
	 *
	 * ИСПРАВЛЕНО (N4): при `enabled = false` обработчики keyup/mouseup
	 * выходили сразу, поэтому зажатые в момент выключения клавиши оставались
	 * в this.keys навсегда — персонаж «бежал» после открытия меню/паузы.
	 * Теперь выключение сбрасывает всё текущее состояние (как при blur).
	 *
	 * @param {boolean} value
	 * @returns {this}
	 */
	setEnabled(value) {
		const next = value === true;
		if (next === this.enabled) return this;
		this.enabled = next;
		if (next === false) this._resetState();
		else this._gamepadCached = false;
		return this;
	}

	/**
	 * Накопленное движение мыши за кадр (dx, dy) с обнулением.
	 * P4: `out` по умолчанию — модульный скретч, а не новый Vector2 на вызов
	 * (метод зовётся каждый кадр в обработчике камеры).
	 */
	consumeMouseDelta(out = _inputMouseDelta) {
		out.set(this.mouse.dx, this.mouse.dy);
		this.mouse.dx = 0;
		this.mouse.dy = 0;
		return out;
	}

	/** Один опрос за кадр; gamepadIndex=null выбирает первый подключённый. */
	gamepad() {
		if (this._gamepadCached) return this._gamepadCache;
		this._gamepadCached = true;
		this._gamepadCache = null;
		if (this.enabled && typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
			let pads;
			try { pads = navigator.getGamepads(); }
			catch (error) {
				if (error.name !== 'SecurityError') throw error;
				pads = [];
			}
			if (this.gamepadIndex !== null) {
				const pad = pads[this.gamepadIndex];
				if (pad && pad.connected) this._gamepadCache = pad;
			} else {
				for (let i = 0; i < pads.length; i++) {
					if (pads[i] && pads[i].connected) { this._gamepadCache = pads[i]; break; }
				}
			}
		}
		const buttons = this._gamepadCache !== null ? this._gamepadCache.buttons : [];
		for (const code of this._ignoredButtons) {
			if (!buttons[Number(code.slice(7))]?.pressed) this._ignoredButtons.delete(code);
		}
		for (const code of this._gamepadButtons) {
			const button = buttons[Number(code.slice(7))];
			if (!button || !button.pressed) {
				this._gamepadButtons.delete(code);
				this._released.add(code);
			}
		}
		for (let i = 0; i < buttons.length; i++) {
			if (!buttons[i].pressed) continue;
			const code = 'Gamepad' + i;
			if (!this._ignoredButtons.has(code) && !this._gamepadButtons.has(code)) {
				this._gamepadButtons.add(code);
				this._pressed.add(code);
			}
		}
		return this._gamepadCache;
	}

	/** Сбрасывает переходные состояния после обновления систем движка. */
	attach(engine, priority = Infinity) {
		this.detach();
		this._engine = engine;
		this._endFrameSystem = { update: () => this.endFrame() };
		engine.addSystem(this._endFrameSystem, priority);
		return this;
	}

	detach() {
		if (this._engine !== null) this._engine.removeSystem(this._endFrameSystem);
		this._engine = null;
		this._endFrameSystem = null;
		return this;
	}

	lockPointer() {
		if (this.domElement !== null && this.domElement.requestPointerLock) {
			try {
				const result = this.domElement.requestPointerLock();
				if (result && typeof result.catch === 'function') result.catch(() => {});
			} catch (error) {
				this.dispatchEvent({ type: 'pointerlockerror', error });
			}
		}
		return this;
	}

	unlockPointer() {
		if (typeof document !== 'undefined' && document.exitPointerLock) document.exitPointerLock();
		return this;
	}

	endFrame() {
		// Обновляем удержания, даже если в этом кадре действия не читались.
		this.gamepad();
		this._pressed.clear();
		this._released.clear();
		this.mouse.wheel = 0;
		this.mouse.dx = 0;
		this.mouse.dy = 0;
		this._gamepadCached = false;
		this._gamepadCache = null;
	}

	_onKeyDown(event) {
		if (!this.enabled) return;
		if (this.pointerLocked && this._boundCodes.has(event.code)) event.preventDefault();
		if (event.repeat) return;
		this.keys.add(event.code);
		this._pressed.add(event.code);
		this.dispatchEvent({ type: 'keydown', code: event.code, event });
	}

	_onKeyUp(event) {
		if (!this.enabled) return;
		if (this.keys.delete(event.code)) this._released.add(event.code);
		this.dispatchEvent({ type: 'keyup', code: event.code, event });
	}

	_onMouseMove(event) {
		if (!this.enabled) return;
		if (this.pointerLocked || this.mouseButtons.has(0)) {
			this.mouse.dx += event.movementX || 0;
			this.mouse.dy += event.movementY || 0;
		}
		this.mouse.x = event.clientX;
		this.mouse.y = event.clientY;
	}

	_onMouseDown(event) {
		if (!this.enabled) return;
		this.mouseButtons.add(event.button);
		if (event.button === 0 && this.domElement !== null && this.domElement.contains(event.target)) this._lookDrag = true;
		this._pressed.add('Mouse' + event.button);
		this.dispatchEvent({ type: 'click', button: event.button, event });
	}

	_onMouseUp(event) {
		if (!this.enabled) return;
		if (this.mouseButtons.delete(event.button)) this._released.add('Mouse' + event.button);
		if (event.button === 0) this._lookDrag = false;
	}

	_onWheel(event) {
		if (!this.enabled) return;
		this.mouse.wheel += event.deltaY;
	}

	_onLockChange() {
		this.pointerLocked = typeof document !== 'undefined' && document.pointerLockElement === this.domElement;
		this.dispatchEvent({ type: 'pointerlockchange', locked: this.pointerLocked });
	}

	_resetState(changingContext = false) {
		this.keys.clear();
		this.mouseButtons.clear();
		this._lookDrag = false;
		if (changingContext) {
			for (const code of this._gamepadButtons) this._ignoredButtons.add(code);
		} else {
			this._ignoredButtons.clear();
			this._gamepadCache = null;
			this._gamepadCached = false;
		}
		this._gamepadButtons.clear();
		this._pressed.clear();
		this._released.clear();
		this.mouse.dx = 0;
		this.mouse.dy = 0;
		this.mouse.wheel = 0;
	}

	_onBlur() {
		this._resetState();
		this.dispatchEvent({ type: 'blur' });
	}

	dispose() {
		this.detach();
		this.disconnect();
		this._actions.clear();
		this._axes.clear();
		this._contexts.clear();
		this._boundCodes.clear();
	}
};

function tfAudioBusName(name) {
	if (typeof name !== 'string' || name.trim().length === 0) {
		throw new TypeError('AudioManager: имя шины должно быть непустой строкой');
	}
	return name;
}

/**
 * AudioBus — группа громкости (master/music/sfx/ui/...). Подключается к master
 * или другой шине; `play`, `playTone` и `playAmbient` принимают опцию `bus`.
 */
const AudioBus = class {
	constructor(context, destination, options = {}) {
		if (context === null || context === undefined || typeof context.createGain !== 'function') {
			throw new TypeError('AudioBus: нужен AudioContext с createGain()');
		}
		this.ctx = context;
		this.gain = context.createGain();
		this.volume = 1;
		this.muted = false;
		this._destination = null;
		this._connected = false;
		this.setVolume(options.volume !== undefined ? options.volume : 1);
		if (options.muted === true) this.setMuted(true);
		if (destination !== null && destination !== undefined) this.connect(destination);
	}

	connect(destination) {
		if (destination === null || destination === undefined) throw new TypeError('AudioBus: нужен destination');
		if (this._connected && this._destination === destination) return this;
		if (this._connected) this.disconnect();
		this.gain.connect(destination);
		this._destination = destination;
		this._connected = true;
		return this;
	}

	disconnect() {
		if (!this._connected) return this;
		try { this.gain.disconnect(); } catch { }
		this._connected = false;
		this._destination = null;
		return this;
	}

	setVolume(value) {
		const volume = Number(value);
		if (!Number.isFinite(volume) || volume < 0) {
			throw new RangeError('AudioBus: громкость должна быть конечным числом >= 0');
		}
		this.volume = volume;
		this._apply();
		return this;
	}

	setMuted(value) {
		this.muted = value === true;
		this._apply();
		return this;
	}

	_apply() {
		if (this.gain === null) return;
		const target = this.muted ? 0 : this.volume;
		const param = this.gain.gain;
		if (typeof param.setTargetAtTime === 'function' && Number.isFinite(this.ctx.currentTime)) {
			param.setTargetAtTime(target, this.ctx.currentTime, 0.01);
		} else {
			param.value = target;
		}
	}

	dispose() {
		this.disconnect();
		this.ctx = null;
		this.gain = null;
		return this;
	}
};

const AudioManager = class {
	constructor(options = {}) {
		this.maxVoices = Number.isSafeInteger(options.maxVoices) && options.maxVoices > 0 ? options.maxVoices : 24;
		const masterVolume = options.masterVolume !== undefined ? options.masterVolume : 0.7;
		if (!Number.isFinite(masterVolume) || masterVolume < 0) {
			throw new RangeError('AudioManager: masterVolume должна быть конечным числом >= 0');
		}
		this.masterVolume = masterVolume;
		this.ctx = null;
		this.master = null;
		this.listener = null;
		this._buffers = new Map();
		this._buses = new Map();
		this._active = new Set();
		this._spatial = new Set();
		this._voices = 0;
		this.supported = typeof window !== 'undefined' &&
			!!(window.AudioContext || window.webkitAudioContext);
	}

	unlock() {
		if (!this.supported) return this;
		if (this.ctx === null) {
			const Ctor = window.AudioContext || window.webkitAudioContext;
			if (Ctor === undefined) return this;
			this.ctx = new Ctor();
			this.master = this.ctx.createGain();
			this.master.gain.value = this.masterVolume;
			this.master.connect(this.ctx.destination);
			for (const bus of this._buses.values()) bus.connect(this.master);
		}
		if (this.ctx.state === 'suspended') this.ctx.resume();
		return this;
	}

	setVolume(v) {
		const volume = Number(v);
		if (!Number.isFinite(volume) || volume < 0) {
			throw new RangeError('AudioManager: громкость должна быть конечным числом >= 0');
		}
		this.masterVolume = volume;
		if (this.master !== null) this.master.gain.value = volume;
		return this;
	}
	/** Создать или получить шину; имя — непустая строка. */
	createBus(name, options = {}) {
		tfAudioBusName(name);
		if (this.ctx === null) this.unlock();
		if (this.ctx === null) return null;
		let bus = this._buses.get(name);
		if (bus === undefined) {
			bus = new AudioBus(this.ctx, this.master, options);
			this._buses.set(name, bus);
		} else {
			if (options.volume !== undefined) bus.setVolume(options.volume);
			if (options.muted !== undefined) bus.setMuted(options.muted === true);
		}
		return bus;
	}

	/** Шина по имени или null. */
	bus(name) {
		return this._buses.get(name) ?? null;
	}

	/** Отключить и удалить шину. */
	removeBus(name) {
		const bus = this._buses.get(name);
		if (bus === undefined) return this;
		bus.dispose();
		this._buses.delete(name);
		return this;
	}

	_busTarget(name) {
		if (name === undefined || name === null) return this.master;
		const bus = this.createBus(name);
		return bus === null ? this.master : bus.gain;
	}


	setListener(object3d) {
		this.listener = object3d;
		return this;
	}

	/** Обновляет слушателя и позиционные источники; вызывайте каждый кадр. */
	update() {
		this._updateListener();
		if (this._spatial.size > 0) this._updateSpatial();
		return this;
	}

	_pannerPosition(panner, position) {
		if (panner === null || position === null || position === undefined) return false;
		if (typeof position.getWorldPosition === 'function') {
			position.getWorldPosition(_audioPos);
		} else if (
			Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z)
		) {
			_audioPos.set(position.x, position.y, position.z);
		} else {
			return false;
		}
		if (panner.positionX !== undefined) {
			panner.positionX.value = _audioPos.x;
			panner.positionY.value = _audioPos.y;
			panner.positionZ.value = _audioPos.z;
		} else if (typeof panner.setPosition === 'function') {
			panner.setPosition(_audioPos.x, _audioPos.y, _audioPos.z);
		}
		return true;
	}

	_updateSpatial() {
		for (const item of this._spatial) this._pannerPosition(item.panner, item.object);
	}

	/** Останавливает все позиционные звуки, привязанные к объекту. */
	stopObject(object) {
		let count = 0;
		for (const item of this._spatial) {
			if (item.object === object) {
				item.stop();
				count++;
			}
		}
		return count;
	}

	_updateListener() {
		if (this.ctx === null || this.listener === null) return;
		const l = this.ctx.listener;
		const src = this.listener;
		if (typeof src.getWorldPosition === 'function') src.getWorldPosition(_audioPos);
		else _audioPos.copy(src.position);
		const fwd = typeof src.getWorldDirection === 'function' ? src.getWorldDirection(_audioFwd) : _audioFwd.set(0, 0, -1);
		if (l.positionX !== undefined) {
			l.positionX.value = _audioPos.x;
			l.positionY.value = _audioPos.y;
			l.positionZ.value = _audioPos.z;
			l.forwardX.value = fwd.x;
			l.forwardY.value = fwd.y;
			l.forwardZ.value = fwd.z;
		} else if (typeof l.setPosition === 'function') {
			l.setPosition(_audioPos.x, _audioPos.y, _audioPos.z);
			if (typeof l.setOrientation === 'function') l.setOrientation(fwd.x, fwd.y, fwd.z, 0, 1, 0);
		}
	}

	playTone(options = {}) {
		if (this.ctx === null || this._voices >= this.maxVoices) return this;
		const ctx = this.ctx;
		const target = this._busTarget(options.bus);
		const t0 = ctx.currentTime;
		const duration = Math.max(0.01, options.duration !== undefined ? options.duration : 0.2);

		const osc = ctx.createOscillator();
		osc.type = options.type || 'sine';
		osc.frequency.setValueAtTime(options.freq !== undefined ? options.freq : 440, t0);
		if (options.freqEnd !== undefined) {
			osc.frequency.exponentialRampToValueAtTime(Math.max(1, options.freqEnd), t0 + duration);
		}
		const gain = ctx.createGain();
		const volume = Math.max(1e-4, options.gain !== undefined ? options.gain : 0.3);
		gain.gain.setValueAtTime(volume, t0);
		gain.gain.exponentialRampToValueAtTime(1e-4, t0 + duration);
		osc.connect(gain);

		let panner = null;
		let spatial = null;
		if (options.position !== undefined && ctx.createPanner !== undefined) {
			this._updateListener();
			panner = ctx.createPanner();
			panner.panningModel = 'HRTF';
			panner.distanceModel = 'inverse';
			panner.refDistance = 5;
			if (typeof options.position.getWorldPosition === 'function') {
				spatial = { panner, object: options.position, stop: null };
				this._spatial.add(spatial);
			}
			this._pannerPosition(panner, options.position);
			gain.connect(panner);
			panner.connect(target);
		} else {
			gain.connect(target);
		}

		let ended = false;
		const cleanup = () => {
			if (ended) return;
			ended = true;
			if (this.ctx === ctx) this._voices--;
			osc.disconnect();
			gain.disconnect();
			if (panner !== null) panner.disconnect();
			if (spatial !== null) this._spatial.delete(spatial);
			this._active.delete(cleanup);
		};
		const stop = () => {
			try { osc.stop(); } catch { }
			cleanup();
		};
		if (spatial !== null) spatial.stop = stop;
		this._voices++;
		osc.onended = cleanup;
		this._active.add(cleanup);
		try {
			osc.start(t0);
			osc.stop(t0 + duration + 0.02);
		} catch (error) {
			cleanup();
			throw error;
		}
		return this;
	}

	registerBuffer(name, buffer) {
		this._buffers.set(name, buffer);
		return this;
	}

	async loadBuffer(name, url) {
		if (this.ctx === null) this.unlock();
		if (this.ctx === null) {
			console.warn('AudioManager: WebAudio недоступен, loadBuffer("' + name + '") пропущен');
			return null;
		}
		const ctx = this.ctx;
		try {
			const response = await fetch(url);
			const arrayBuffer = await response.arrayBuffer();
			if (this.ctx !== ctx) return null;
			const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
			if (this.ctx !== ctx) return null;
			this.registerBuffer(name, audioBuffer);
			return audioBuffer;
		} catch (err) {
			console.warn('AudioManager: не удалось загрузить "' + url + '":', err);
			return null;
		}
	}

	/**
	 * Проигрывание зарегистрированного сэмпла: {loop, rate, gain, position?}.
	 *
	 * ИСПРАВЛЕНО (N5):
	 *  · лимит maxVoices не применялся (в отличие от playTone) — залп из
	 *    сотни одновременных событий создавал сотню цепочек
	 *    source→gain→panner→master и вешал аудиопоток;
	 *  · зацикленный источник никогда не завершается, поэтому onended не
	 *    срабатывает и узлы остаются в графе навсегда (утечка). Возвращаем
	 *    объект с `stop()`, который корректно разрывает цепочку.
	 *
	 * @returns {{stop:Function, source:AudioBufferSourceNode, gain:GainNode}|null}
	 */
	play(name, options = {}) {
		const buffer = this._buffers.get(name);
		if (this.ctx === null || buffer === undefined) return null;
		if (this._voices >= this.maxVoices) return null;
		const ctx = this.ctx;
		const target = this._busTarget(options.bus);
		const source = ctx.createBufferSource();
		source.buffer = buffer;
		source.loop = options.loop === true;
		source.playbackRate.value = options.rate !== undefined ? options.rate : 1;
		const gain = ctx.createGain();
		gain.gain.value = options.gain !== undefined ? options.gain : 1;
		source.connect(gain);

		let panner = null;
		let spatial = null;
		if (options.position !== undefined && ctx.createPanner !== undefined) {
			this._updateListener();
			panner = ctx.createPanner();
			panner.panningModel = 'HRTF';
			panner.distanceModel = 'inverse';
			panner.refDistance = 8;
			if (typeof options.position.getWorldPosition === 'function') {
				spatial = { panner, object: options.position, stop: null };
				this._spatial.add(spatial);
			}
			this._pannerPosition(panner, options.position);
			gain.connect(panner);
			panner.connect(target);
		} else {
			gain.connect(target);
		}

		let stopped = false;
		const teardown = () => {
			if (stopped) return;
			stopped = true;
			if (this.ctx === ctx) this._voices--;
			source.disconnect();
			gain.disconnect();
			if (panner !== null) panner.disconnect();
			if (spatial !== null) this._spatial.delete(spatial);
			this._active.delete(teardown);
		};
		source.onended = teardown;
		this._active.add(teardown);
		this._voices++;
		try {
			source.start();
		} catch (error) {
			teardown();
			throw error;
		}
		const handle = {
			source,
			gain,
			panner,
			stop() {
				try { source.stop(); } catch { }
				teardown();
			}
		};
		if (spatial !== null) spatial.stop = () => handle.stop();
		return handle;
	}

	makeNoiseBuffer(options = {}) {
		if (this.ctx === null) this.unlock();
		if (this.ctx === null || !this.supported) return null;
		const seconds = options.seconds !== undefined ? options.seconds : 3;
		const color = options.color || 'white';
		const decay = options.decay !== undefined ? options.decay : 0;
		const rate = this.ctx.sampleRate;
		const length = Math.max(1, Math.floor(seconds * rate));
		const buffer = this.ctx.createBuffer(1, length, rate);
		const data = buffer.getChannelData(0);
		let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
		for (let i = 0; i < length; i++) {
			const white = Math.random() * 2 - 1;
			let s;
			if (color === 'pink') {
				b0 = 0.99886 * b0 + white * 0.0555179;
				b1 = 0.99332 * b1 + white * 0.0750759;
				b2 = 0.96900 * b2 + white * 0.1538520;
				b3 = 0.86650 * b3 + white * 0.3104856;
				b4 = 0.55000 * b4 + white * 0.5329522;
				b5 = -0.7616 * b5 - white * 0.0168980;
				s = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
				b6 = white * 0.115926;
			} else if (color === 'brown') {
				last = (last + 0.02 * white) / 1.02;
				s = last * 3.5;
			} else {
				s = white * 0.5;
			}
			if (decay > 0) s *= Math.exp(-decay * (i / length));
			data[i] = Math.max(-1, Math.min(1, s));
		}
		return buffer;
	}

	playAmbient(name, options = {}) {
		if (this.ctx === null) this.unlock();
		const buffer = this._buffers.get(name);
		if (this.ctx === null || buffer === undefined) return null;
		if (this._voices >= this.maxVoices) return null;
		const ctx = this.ctx;
		const target = this._busTarget(options.bus);
		const source = ctx.createBufferSource();
		source.buffer = buffer;
		source.loop = options.loop !== false;
		if (options.rate !== undefined) source.playbackRate.value = options.rate;
		const gain = ctx.createGain();
		gain.gain.value = options.gain !== undefined ? options.gain : 0;
		source.connect(gain);
		let panner = null;
		let spatial = null;
		if (options.position !== undefined && ctx.createPanner !== undefined) {
			this._updateListener();
			panner = ctx.createPanner();
			panner.panningModel = 'HRTF';
			panner.distanceModel = 'inverse';
			panner.refDistance = 8;
			if (typeof options.position.getWorldPosition === 'function') {
				spatial = { panner, object: options.position, stop: null };
				this._spatial.add(spatial);
			}
			this._pannerPosition(panner, options.position);
			gain.connect(panner);
			panner.connect(target);
		} else {
			gain.connect(target);
		}
		let stopped = false;
		const teardown = () => {
			if (stopped) return;
			stopped = true;
			if (this.ctx === ctx) this._voices--;
			source.disconnect();
			gain.disconnect();
			if (panner !== null) panner.disconnect();
			if (spatial !== null) this._spatial.delete(spatial);
			this._active.delete(teardown);
		};
		source.onended = teardown;
		this._active.add(teardown);
		this._voices++;
		try {
			source.start();
		} catch (error) {
			teardown();
			throw error;
		}
		const handle = {
			source,
			gain,
			panner,
			setGain(v, timeConstant = 0.4) {
				gain.gain.setTargetAtTime(Math.max(0, v), ctx.currentTime, timeConstant);
			},
			stop() {
				try { source.stop(); } catch { }
				teardown();
			}
		};
		if (spatial !== null) spatial.stop = () => handle.stop();
		return handle;
	}

	dispose() {
		for (const cleanup of this._active) cleanup();
		this._active.clear();
		this._spatial.clear();
		for (const bus of this._buses.values()) bus.dispose();
		this._buses.clear();
		if (this.ctx !== null) {
			try { this.ctx.close(); } catch { }
		}
		this.ctx = null;
		this.master = null;
		this.listener = null;
		this._buffers.clear();
		this._voices = 0;
	}
};

const _audioFwd = new Vector3();
const _audioPos = new Vector3();

const _cgSphereWorld = new Sphere();
const _cgSphereUnion = new Sphere();
const _cgLocalCenter = new Vector3();
const _cgWorldBox = new Box3();
const _cgWorldToLocal = new Matrix4();

const CullGroup = class extends Group {
	constructor() {
		super();
		this.isCullGroup = true;
		this.boundingSphere = null;
	}

	computeBoundingSphere() {
		this.updateWorldMatrix(true, true);
		const worldToLocal = _cgWorldToLocal.copy(this.matrixWorld).invert();
		let union = null;
		this.traverse(child => {
			if (child === this) return;
			const geometry = child.geometry;
			if (geometry === undefined) return;
			if (child.boundingSphere !== undefined && child.boundingSphere !== null && child.isInstancedMesh === true) {
				_cgSphereWorld.copy(child.boundingSphere).applyMatrix4(child.matrixWorld);
			} else {
				if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
				if (geometry.boundingSphere === null) return;
				_cgSphereWorld.copy(geometry.boundingSphere).applyMatrix4(child.matrixWorld);
			}
			union = union === null ? _cgSphereUnion.copy(_cgSphereWorld) : union.union(_cgSphereWorld);
		});
		if (union === null) {
			this.boundingSphere = null;
			return this;
		}
		if (this.boundingSphere === null) this.boundingSphere = new Sphere();
		this.boundingSphere.copy(union);
		_cgLocalCenter.copy(union.center).applyMatrix4(worldToLocal);
		this.boundingSphere.center.copy(_cgLocalCenter);
		return this;
	}

	setBoundingSphereFromWorldBox(box) {
		this.updateWorldMatrix(true, false);
		_cgWorldBox.copy(box);
		if (this.boundingSphere === null) this.boundingSphere = new Sphere();
		_cgWorldBox.getBoundingSphere(this.boundingSphere);
		const worldToLocal = _cgWorldToLocal.copy(this.matrixWorld).invert();
		this.boundingSphere.center.applyMatrix4(worldToLocal);
		return this;
	}

	intersectsFrustum(frustum) {
		const sphere = this.boundingSphere;
		if (sphere === null) return true;
		_cgSphereUnion.copy(sphere).applyMatrix4(this.matrixWorld);
		return frustum.intersectsSphere(_cgSphereUnion);
	}

	copy(source, recursive) {
		super.copy(source, recursive);
		this.boundingSphere = source.boundingSphere !== null ? source.boundingSphere.clone() : null;
		return this;
	}
};

const defaultFogUniforms = _tfDefaultFogUniforms;

const TF_FS_VERT = `
varying vec2 vTfUv;
void main() {
	vTfUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}`;

const TF_AO_FRAG = `
uniform sampler2D tDepth;
#ifdef TF_AO_NORMALS
uniform sampler2D tNormals;
#endif
uniform mat4 uProj;
uniform vec2 uProjScale;   // ( 1/proj[0][0], 1/proj[1][1] )
uniform float uNear;
uniform float uFar;
uniform float uRadius;     // мировой радиус семплинга
uniform float uBias;       // world-единицы: защита от self-occlusion
uniform float uRangeCheck; // дальние «окклюдеры» не учитываются
uniform float uIntensity;
uniform float uPower;
uniform float uFadeEnd;    // >0: гасить AO дальше этой view-дистанции (туман)
uniform vec2 uJitter;      // ИСПРАВЛЕНО (N9): NDC-джиттер TAA (0,0 без TAA)
varying vec2 vTfUv;

float tfAoPDToViewZ( float d ) {
	return ( uNear * uFar ) / ( ( uFar - uNear ) * d - uFar );
}

vec3 tfAoSampleDir( int i, float rot, vec3 n ) {
	float fi = float( i );
	// phyllotaxis: равномерное покрытие полусферы + золотое сечение на ротацию
	float r1 = ( fi + 0.5 ) / float( TF_AO_SAMPLES );
	float r2 = fract( ( fi + 1.0 ) * 0.6180339887 + rot );
	float phi = 6.2831853 * r2;
	float cosT = 1.0 - r1 * 0.85;                 // cos в [0.15..1] — без grazing
	float sinT = sqrt( max( 0.0, 1.0 - cosT * cosT ) );
	vec3 h = vec3( cos( phi ) * sinT, sin( phi ) * sinT, cosT );
	vec3 up = abs( n.z ) < 0.9 ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 );
	vec3 t = normalize( cross( up, n ) );
	vec3 b = cross( n, t );
	return normalize( t * h.x + b * h.y + n * h.z );
}

void main() {
	vec3 P;
	vec3 N;
#ifdef TF_AO_NORMALS
	vec4 nrmD = texture2D( tNormals, vTfUv );
	if ( nrmD.a <= 0.0 ) { gl_FragColor = vec4( 1.0 ); return; }  // небо (a=0)
	// джиттер вычитается: глубина/нормали писались джиттернутой проекцией,
	// а реконструируем мы в НЕджиттернутом view-пространстве
	vec2 ndc0 = vTfUv * 2.0 - 1.0 - uJitter;
	P = vec3( ndc0.x * nrmD.a * uProjScale.x, ndc0.y * nrmD.a * uProjScale.y, -nrmD.a );
	N = normalize( nrmD.xyz );
#else
	float d = texture2D( tDepth, vTfUv ).r;
	if ( d >= 1.0 ) { gl_FragColor = vec4( 1.0 ); return; }       // небо
	float vz = tfAoPDToViewZ( d );
	vec2 ndc0 = vTfUv * 2.0 - 1.0 - uJitter;
	P = vec3( ndc0.x * -vz * uProjScale.x, ndc0.y * -vz * uProjScale.y, vz );
	// нормаль из производных view-позиции (depth-only режим)
	N = normalize( cross( dFdx( P ), dFdy( P ) ) );
	if ( dot( N, P ) > 0.0 ) N = -N;   // развернуть к камере (P перед камерой: z<0)
#endif
	float rot = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
	float ao = 0.0;
	for ( int i = 0; i < TF_AO_SAMPLES; i++ ) {
		vec3 S = P + tfAoSampleDir( i, rot, N ) * uRadius;
		vec4 clip = uProj * vec4( S, 1.0 );
		if ( clip.w <= 0.0 ) continue;                    // за камерой
		vec2 suv = clip.xy / clip.w * 0.5 + 0.5;
		if ( suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0 ) continue;
		float sViewZ;
#ifdef TF_AO_NORMALS
		vec4 sn = texture2D( tNormals, suv );
		if ( sn.a <= 0.0 ) continue;
		sViewZ = -sn.a;
#else
		float sd = texture2D( tDepth, suv ).r;
		if ( sd >= 1.0 ) continue;
		sViewZ = tfAoPDToViewZ( sd );
#endif
		// семпл закрыт, если считанная геометрия БЛИЖЕ к камере (viewZ больше)
		float dv = sViewZ - S.z;
		if ( dv > uBias ) {
			// S1 (v2.9): контактная локализация. Вклад сэмпла гаснет квадратично
			// по дистанции до окклюдера (view-глубина): остаётся только окклюзия
			// «в стыке», метровые ореолы-«объятия» вокруг силуэтов исчезают.
			// Прежний бинарный range-check оставляем внешним отсечением.
			float od = abs( P.z - sViewZ );
			float contact = 1.0 - smoothstep( uRadius * 0.25, uRadius, od );
			ao += contact * contact * smoothstep( 0.0, 1.0, uRangeCheck / max( 1e-4, od ) );
		}
	}
	float occ = clamp( ( ao / float( TF_AO_SAMPLES ) ) * uIntensity, 0.0, 1.0 );
	float a = pow( 1.0 - occ, uPower );
	if ( uFadeEnd > 0.0 ) {
		float fade = 1.0 - smoothstep( uFadeEnd * 0.55, uFadeEnd, -P.z );
		a = mix( 1.0, a, fade );
	}
	gl_FragColor = vec4( a, a, a, 1.0 );
}`;

const TF_AO_BLUR_FRAG = `
uniform sampler2D tAO;
#ifdef TF_AO_NORMALS
uniform sampler2D tNormals;
#else
uniform sampler2D tDepth;
uniform float uNear;
uniform float uFar;
#endif
uniform vec2 uTexel;
uniform float uSharpness;
varying vec2 vTfUv;

#ifndef TF_AO_NORMALS
float tfBlPDToViewZ( float d ) {
	return ( uNear * uFar ) / ( ( uFar - uNear ) * d - uFar );
}
#endif

// viewZ пикселя (0 = небо)
float tfBlViewZ( vec2 uv ) {
#ifdef TF_AO_NORMALS
	float a = texture2D( tNormals, uv ).a;
	return a <= 0.0 ? 0.0 : -a;
#else
	float d = texture2D( tDepth, uv ).r;
	return d >= 1.0 ? 0.0 : tfBlPDToViewZ( d );
#endif
}

void main() {
	float v0 = tfBlViewZ( vTfUv );
	if ( v0 == 0.0 ) { gl_FragColor = vec4( 1.0 ); return; }  // небо — без AO
	float sum = 0.0;
	float wsum = 0.0;
	for ( int y = -2; y <= 1; y++ ) {
		for ( int x = -2; x <= 1; x++ ) {
			vec2 uv = vTfUv + ( vec2( float( x ), float( y ) ) + 0.5 ) * uTexel;
			float vz = tfBlViewZ( uv );
			if ( vz == 0.0 ) continue;
			float w = max( 0.0, 1.0 - abs( vz - v0 ) * uSharpness );
			sum += texture2D( tAO, uv ).r * w;
			wsum += w;
		}
	}
	float a = wsum > 0.0 ? sum / wsum : 1.0;
	gl_FragColor = vec4( a, a, a, 1.0 );
}`;

const TF_COMPOSITE_FRAG = `
uniform sampler2D tScene;
#ifdef TF_COMP_AO
uniform sampler2D tAO;
uniform float uAOStrength;
// S3 (v2.9): доля ambient в освещении кадра; AO гасит только её (прямой свет
// светила остаётся нетронутым — тени даёт теневая карта, а не AO).
uniform float uAOAmbient;
#endif
uniform sampler2D tBloom;        // 3.1d: HDR-ореол (¼ рез), добавляется до тонмаппинга
uniform float uBloomIntensity;
uniform float uDither;   // 1 = последний проход в canvas: гасим banding 8-бит
varying vec2 vTfUv;
#include <tonemapping_pars_fragment>
float tfCompIgn( vec2 p ) {
	return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) );
}
vec3 tfTonemap( vec3 color ) {
#if TF_TONE_MODE == 1
	return LinearToneMapping( color );
#elif TF_TONE_MODE == 2
	return ReinhardToneMapping( color );
#elif TF_TONE_MODE == 3
	return CineonToneMapping( color );
#elif TF_TONE_MODE == 4
	return ACESFilmicToneMapping( color );
#elif TF_TONE_MODE == 6
	return AgXToneMapping( color );
#elif TF_TONE_MODE == 7
	return NeutralToneMapping( color );
#else
	return color;
#endif
}
void main() {
	vec3 c = texture2D( tScene, vTfUv ).rgb;
#ifdef TF_COMP_AO
	float ao = texture2D( tAO, vTfUv ).r;
	c *= mix( 1.0, ao, uAOStrength * uAOAmbient );
#endif
	c += texture2D( tBloom, vTfUv ).rgb * uBloomIntensity;
	gl_FragColor = vec4( tfTonemap( c ), 1.0 );
	#include <colorspace_fragment>
	// dither ПОСЛЕ кодирования: ±0.5 кванта 8-бит убирает banding градиентов
	// неба/тумана (амплитуда ниже порога восприятия)
	gl_FragColor.rgb += ( tfCompIgn( gl_FragCoord.xy ) - 0.5 ) * ( uDither * ( 1.0 / 255.0 ) );
}`;

const TF_DEBUG_FRAG = `
uniform sampler2D tAO;
uniform sampler2D tDepth;
uniform sampler2D tNormals;
uniform sampler2D tVelocity;
uniform float uNear;
uniform float uFar;
uniform float uMode;
uniform float uHasNormals;
varying vec2 vTfUv;
void main() {
	if ( uMode < 1.5 ) {
		float a = texture2D( tAO, vTfUv ).r;
		gl_FragColor = vec4( a, a, a, 1.0 );
		return;
	}
	if ( uMode < 2.5 ) {
		float d = texture2D( tDepth, vTfUv ).r;
		float vz = ( uNear * uFar ) / ( ( uFar - uNear ) * d - uFar );
		float lin = clamp( -vz / uFar, 0.0, 1.0 );
		gl_FragColor = vec4( lin, lin, lin, 1.0 );
		return;
	}
	if ( uMode < 3.5 ) {
		vec3 n;
		if ( uHasNormals > 0.5 ) {
			vec4 nd = texture2D( tNormals, vTfUv );
			n = nd.a <= 0.0 ? vec3( 0.0 ) : normalize( nd.xyz );
		} else {
			float d = texture2D( tDepth, vTfUv ).r;
			if ( d >= 1.0 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, 1.0 ); return; }
			float vz = ( uNear * uFar ) / ( ( uFar - uNear ) * d - uFar );
			// приближение для дебага: проекция считается единичной (форма нормалей
			// важнее абсолютной точности)
			vec3 P = vec3( ( vTfUv * 2.0 - 1.0 ) * -vz, vz );
			n = normalize( cross( dFdx( P ), dFdy( P ) ) );
			if ( dot( n, P ) > 0.0 ) n = -n;
		}
		gl_FragColor = vec4( n * 0.5 + 0.5, 1.0 );
		return;
	}
	// motion vectors: RG = Δuv ×12 + 0.5, B = valid
	vec4 v = texture2D( tVelocity, vTfUv );
	gl_FragColor = vec4( v.xy * 12.0 + 0.5, v.z, 1.0 );
}`;

const TF_FXAA_FRAG = `
uniform sampler2D tColor;
uniform vec2 uTexel;
varying vec2 vTfUv;
float tfLuma( vec3 c ) { return dot( c, vec3( 0.299, 0.587, 0.114 ) ); }
void main() {
	vec2 uv = vTfUv;
	vec3 rgbM = texture2D( tColor, uv ).rgb;
	float lNW = tfLuma( texture2D( tColor, uv + vec2( -1.0, -1.0 ) * uTexel ).rgb );
	float lNE = tfLuma( texture2D( tColor, uv + vec2( 1.0, -1.0 ) * uTexel ).rgb );
	float lSW = tfLuma( texture2D( tColor, uv + vec2( -1.0, 1.0 ) * uTexel ).rgb );
	float lSE = tfLuma( texture2D( tColor, uv + vec2( 1.0, 1.0 ) * uTexel ).rgb );
	float lM = tfLuma( rgbM );
	float lMin = min( lM, min( min( lNW, lNE ), min( lSW, lSE ) ) );
	float lMax = max( lM, max( max( lNW, lNE ), max( lSW, lSE ) ) );
	if ( lMax - lMin < max( 0.0312, lMax * 0.125 ) ) {
		gl_FragColor = vec4( rgbM, 1.0 );  // плоская область — без работы
		return;
	}
	vec2 dir = vec2( -( ( lNW + lNE ) - ( lSW + lSE ) ), ( ( lNW + lSW ) - ( lNE + lSE ) ) );
	float dirReduce = max( ( lNW + lNE + lSW + lSE ) * 0.25 * ( 1.0 / 8.0 ), 1.0 / 128.0 );
	float rcpDirMin = 1.0 / max( 1e-4, min( abs( dir.x ), abs( dir.y ) ) );
	dir = min( vec2( 8.0 ), max( vec2( -8.0 ), dir * rcpDirMin ) ) * uTexel;
	vec3 rgbA = 0.5 * (
		texture2D( tColor, uv + dir * ( 1.0 / 3.0 - 0.5 ) ).rgb +
		texture2D( tColor, uv + dir * ( 2.0 / 3.0 - 0.5 ) ).rgb );
	vec3 rgbB = rgbA * 0.5 + 0.25 * (
		texture2D( tColor, uv + dir * -0.5 ).rgb +
		texture2D( tColor, uv + dir * 0.5 ).rgb );
	float lB = tfLuma( rgbB );
	gl_FragColor = vec4( ( lB < lMin || lB > lMax ) ? rgbA : rgbB, 1.0 );
	#include <colorspace_fragment>
	gl_FragColor.rgb += ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5 ) * ( 1.0 / 255.0 );
}`;

const TF_VELOCITY_VERT = `
uniform mat4 uProjJittered;        // ТОЧНАЯ копия projectionMatrix beauty-прохода (джиттернутая)
uniform mat4 uPrevModelViewProj;   // НЕджиттернутый prev view-proj × prev matrixWorld (per-object)
varying vec2 vVel;
varying float vValid;
void main() {
	vec4 local = vec4( position, 1.0 );
#ifdef USE_INSTANCING
	local = instanceMatrix * local;   // prev instanceMatrix не отслеживается:
	                                  // инстансы считаются статичными относительно меша
	                                  // (ошибка = camera-only репроекция, clamp гасит)
#endif
	// curClip вычисляется В ТОМ ЖЕ порядке операций, что и beauty-проход three
	// (projectionMatrix * (modelViewMatrix * local)) — глубина фрагмента
	// бит-в-бит совпадает со сценой, поэтому depthFunc EQUAL отбирает только
	// реально видимые пиксели объекта (alpha-test «дыры» velocity не пишут).
	vec4 curClip = uProjJittered * ( modelViewMatrix * local );
	vec4 prevClip = uPrevModelViewProj * local;
	gl_Position = curClip;
	bool ok = curClip.w > 1e-4 && prevClip.w > 1e-4;
	vVel = ok ? ( curClip.xy / curClip.w - prevClip.xy / prevClip.w ) * 0.5 : vec2( 0.0 );
	vValid = ok ? 1.0 : 0.0;
}`;

const TF_VELOCITY_FRAG = `
varying vec2 vVel;
varying float vValid;
void main() {
	gl_FragColor = vec4( vVel, vValid, 1.0 );
}`;

const TF_TAA_RESOLVE_FRAG = `
uniform sampler2D tCurrent;    // текущий LDR-кадр (после композита)
uniform sampler2D tHistory;    // разрешённый предыдущий кадр
uniform sampler2D tDepth;      // глубина сцены (джиттернутая)
uniform sampler2D tVelocity;   // motion vectors (z = valid)
uniform mat4 uCurInvProj;      // инверсия ДЖИТТЕРНУТОЙ проекции (согласована с глубиной)
uniform mat4 uPrevViewProj;    // НЕджиттернутый view-proj предыдущего кадра
uniform mat4 uCamWorld;        // matrixWorld камеры текущего кадра
uniform vec2 uTexel;
uniform float uMix;            // доля текущего кадра (≈ 1/N накопления)
uniform float uHasVelocity;    // 1 = velocity-буфер доступен
uniform float uHistoryValid;   // 0 = первый кадр/сброс → вывод = current
varying vec2 vTfUv;
void main() {
	vec3 cur = texture2D( tCurrent, vTfUv ).rgb;
	if ( uHistoryValid < 0.5 ) { gl_FragColor = vec4( cur, 1.0 ); return; }
	// 3×3 окрестность → AABB (анти-гостинг кламп истории)
	vec3 nMin = cur;
	vec3 nMax = cur;
	for ( int y = -1; y <= 1; y++ ) {
		for ( int x = -1; x <= 1; x++ ) {
			if ( x == 0 && y == 0 ) continue;
			vec3 c = texture2D( tCurrent, vTfUv + vec2( float( x ), float( y ) ) * uTexel ).rgb;
			nMin = min( nMin, c );
			nMax = max( nMax, c );
		}
	}
	// --- репроекция ---
	vec2 prevUv = vTfUv;
	float usedVel = 0.0;
	if ( uHasVelocity > 0.5 ) {
		vec4 v = texture2D( tVelocity, vTfUv );
		if ( v.z > 0.5 ) { prevUv = vTfUv - v.xy; usedVel = 1.0; }
	}
	bool inB = true;
	if ( usedVel < 0.5 ) {
		// camera-only: мир из глубины (джиттернутая инверсия) → prev view-proj
		float d = texture2D( tDepth, vTfUv ).r;
		vec4 vView = uCurInvProj * vec4( vTfUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0 );
		if ( abs( vView.w ) < 1e-6 ) {
			inB = false;
		} else {
			vec3 viewPos = vView.xyz / vView.w;
			vec3 worldPos;
			if ( d >= 1.0 ) {
				// небо: направление на «бесконечности» (трансляция камеры не влияет)
				vec3 dirV = normalize( viewPos );
				worldPos = uCamWorld[3].xyz + mat3( uCamWorld ) * dirV * 100000.0;
			} else {
				worldPos = ( uCamWorld * vec4( viewPos, 1.0 ) ).xyz;
			}
			vec4 prevClip = uPrevViewProj * vec4( worldPos, 1.0 );
			if ( prevClip.w > 0.0 ) {
				prevUv = ( prevClip.xy / prevClip.w ) * 0.5 + 0.5;
			} else {
				inB = false;
			}
		}
	}
	if ( prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0 ) inB = false;
	vec3 outc;
	if ( inB ) {
		vec3 hist = texture2D( tHistory, prevUv ).rgb;
		hist = clamp( hist, nMin, nMax );
		outc = mix( hist, cur, uMix );
	} else {
		outc = cur;
	}
	gl_FragColor = vec4( outc, 1.0 );
}`;

const TF_TAA_BLIT_FRAG = `
uniform sampler2D tColor;
uniform vec2 uTexel;
uniform float uSharpen;
varying vec2 vTfUv;
void main() {
	vec3 c = texture2D( tColor, vTfUv ).rgb;
	if ( uSharpen > 0.0 ) {
		vec3 n = (
			texture2D( tColor, vTfUv + vec2( uTexel.x, 0.0 ) ).rgb +
			texture2D( tColor, vTfUv - vec2( uTexel.x, 0.0 ) ).rgb +
			texture2D( tColor, vTfUv + vec2( 0.0, uTexel.y ) ).rgb +
			texture2D( tColor, vTfUv - vec2( 0.0, uTexel.y ) ).rgb ) * 0.25;
		c += ( c - n ) * uSharpen;
	}
	gl_FragColor = vec4( c, 1.0 );
	#include <colorspace_fragment>
	gl_FragColor.rgb += ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5 ) * ( 1.0 / 255.0 );
}`;

const TF_RAYS_BRIGHT_FRAG = `
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform float uThreshold;
varying vec2 vTfUv;
void main() {
	float d = texture2D( tDepth, vTfUv ).r;
	vec3 c = texture2D( tScene, vTfUv ).rgb;
	float sky = step( 0.9995, d );              // только небо = источник лучей
	float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	float b = max( l - uThreshold, 0.0 );
	gl_FragColor = vec4( c * ( sky * b ), 1.0 );
}`;

const TF_RAYS_BLUR_FRAG = `
uniform sampler2D tRays;
uniform vec2 uSunUv;
uniform float uDensity;
uniform float uDecay;
uniform float uWeight;
varying vec2 vTfUv;
void main() {
	vec2 coord = vTfUv;
	vec2 delta = ( coord - uSunUv ) * uDensity / float( TF_RAYS_SAMPLES );
	float illum = 1.0;
	vec3 acc = vec3( 0.0 );
	for ( int i = 0; i < TF_RAYS_SAMPLES; i ++ ) {
		coord -= delta;
		if ( coord.x < 0.0 || coord.x > 1.0 || coord.y < 0.0 || coord.y > 1.0 ) break;
		acc += texture2D( tRays, coord ).rgb * illum;
		illum *= uDecay;
	}
	gl_FragColor = vec4( acc * uWeight / float( TF_RAYS_SAMPLES ), 1.0 );
}`;

const TF_BLOOM_BRIGHT_FRAG = `
uniform sampler2D tScene;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vTfUv;
void main() {
	vec3 c = texture2D( tScene, vTfUv ).rgb;
	float l = max( c.r, max( c.g, c.b ) );
	// мягкое колено: квадратичный ramp в [t-k, t+k], выше порога — линейный вклад
	float k = max( 1e-4, uThreshold * uKnee );
	float soft = clamp( l - uThreshold + k, 0.0, 2.0 * k );
	soft = soft * soft / ( 4.0 * k );
	float contrib = max( soft, l - uThreshold ) / max( l, 1e-4 );
	gl_FragColor = vec4( c * contrib, 1.0 );
}`;

const TF_BLOOM_BLUR_FRAG = `
uniform sampler2D tBloomIn;
uniform vec2 uStep;   // texel * направление * разлёт
varying vec2 vTfUv;
void main() {
	vec3 c = texture2D( tBloomIn, vTfUv ).rgb * 0.2270270270;
	vec2 o1 = uStep * 1.3846153846;
	vec2 o2 = uStep * 3.2307692308;
	c += ( texture2D( tBloomIn, vTfUv + o1 ).rgb + texture2D( tBloomIn, vTfUv - o1 ).rgb ) * 0.3162162162;
	c += ( texture2D( tBloomIn, vTfUv + o2 ).rgb + texture2D( tBloomIn, vTfUv - o2 ).rgb ) * 0.0702702703;
	gl_FragColor = vec4( c, 1.0 );
}`;

const TF_FINAL_FRAG = `
uniform sampler2D tColor;
uniform sampler2D tRays;
uniform vec3 uRaysTint;
uniform float uRaysStrength;
uniform float uSharpen;
uniform vec2 uTexel;
uniform float uVignette;
uniform float uSaturation;
uniform vec3 uTint;
uniform vec4 uDistortion; // центр UV, радиус и сдвиг в долях высоты кадра
varying vec2 vTfUv;
void main() {
	vec2 sampleUv = vTfUv;
	if (uDistortion.w != 0. && uDistortion.z > 0.) {
		vec2 diff = sampleUv - uDistortion.xy;
		float dist = length(diff * vec2(uTexel.y / uTexel.x, 1.));
		float ring = (dist / uDistortion.z - .8) * 7.;
		sampleUv += diff * (uDistortion.w * exp(-ring * ring) / max(dist, .00001));
	}
	vec3 c = texture2D( tColor, sampleUv ).rgb;
	if ( uSharpen > 0.0 ) {
		vec3 n = (
			texture2D( tColor, sampleUv + vec2( uTexel.x, 0.0 ) ).rgb +
			texture2D( tColor, sampleUv - vec2( uTexel.x, 0.0 ) ).rgb +
			texture2D( tColor, sampleUv + vec2( 0.0, uTexel.y ) ).rgb +
			texture2D( tColor, sampleUv - vec2( 0.0, uTexel.y ) ).rgb ) * 0.25;
		c += ( c - n ) * uSharpen;
	}
	c += texture2D( tRays, sampleUv ).rgb * uRaysTint * uRaysStrength;
	if ( uVignette > 0.0 ) {
		vec2 tfVg = vTfUv - 0.5;
		c *= 1.0 - uVignette * clamp( dot( tfVg, tfVg ) * 2.2, 0.0, 1.0 );
	}
	c = mix( vec3( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) ), c, uSaturation );
	c *= uTint;
	gl_FragColor = vec4( c, 1.0 );
	#include <colorspace_fragment>
	gl_FragColor.rgb += ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5 ) * ( 1.0 / 255.0 );
}`;

const TF_VELOCITY_LAYER = 1;

function tfHalton(index, base) {
	let f = 1;
	let r = 0;
	let i = index;
	while (i > 0) {
		f /= base;
		r += f * (i % base);
		i = Math.floor(i / base);
	}
	return r;
}

const TF_NORMAL_VERT = `
varying vec3 vTfNrmView;
varying float vTfViewZ;
void main() {
	vec4 local = vec4( position, 1.0 );
	vec3 objectNormal = normal;
#ifdef USE_INSTANCING
	local = instanceMatrix * local;
	// ИСПРАВЛЕНО (N8): деление на квадрат длины столбцов instanceMatrix —
	// тот же приём, что в three <defaultnormal_vertex>. Без него normalMatrix
	// (инверс-транспозиция modelViewMatrix, БЕЗ инстанса) применялся к
	// уже масштабированной нормали: на неравномерно масштабированных
	// инстансах (InstancedBatcher: деревья/камни/трава) нормали «уезжали»,
	// и SSAO в режиме quality='high' давал пятна.
	mat3 im = mat3( instanceMatrix );
	objectNormal /= vec3( dot( im[ 0 ], im[ 0 ] ), dot( im[ 1 ], im[ 1 ] ), dot( im[ 2 ], im[ 2 ] ) );
	objectNormal = im * objectNormal;
#endif
	vec4 mvPosition = modelViewMatrix * local;
	gl_Position = projectionMatrix * mvPosition;
	vTfNrmView = normalize( normalMatrix * objectNormal );
	vTfViewZ = -mvPosition.z;
}`;

const TF_NORMAL_FRAG = `
varying vec3 vTfNrmView;
varying float vTfViewZ;
void main() {
	vec3 n = normalize( vTfNrmView );
	if ( ! gl_FrontFacing ) n = -n;
	gl_FragColor = vec4( n, vTfViewZ );
}`;

const _ppSize = new THREE.Vector2();
const _ppClearColor = new THREE.Color();
const _ppWhite = new THREE.Color(1, 1, 1);

const PostPipeline = class extends THREE.EventDispatcher {
	constructor(options = {}) {
		super();
		if (options.renderer === undefined || options.renderer === null) {
			throw new Error('ThreeForge: PostPipeline — нужен options.renderer (WebGLRenderer)');
		}
		this.renderer = options.renderer;
		this.scene = options.scene !== undefined && options.scene !== null ? options.scene : null;
		this.camera = options.camera !== undefined && options.camera !== null ? options.camera : null;
		this.fog = options.fog !== undefined ? options.fog : null;
		this.enabled = options.enabled !== false;
		this.profile = options.profile === true;

		this.quality = options.quality === 'high' ? 'high' : 'fast';
		let hasFloat = false;
		try {
			hasFloat = !!(this.renderer.extensions !== undefined &&
				(this.renderer.extensions.get('EXT_color_buffer_float') !== null ||
					this.renderer.extensions.get('EXT_color_buffer_half_float') !== null));
		} catch { hasFloat = false; }
		this.hdr = options.hdr !== undefined ? options.hdr === true : hasFloat;
		if (this.hdr && !hasFloat) {
			console.warn('ThreeForge: PostPipeline — EXT_color_buffer_float недоступен, HDR выключен (fallback LDR).');
			this.hdr = false;
		}

		this.samples = options.samples !== undefined ? options.samples : 0;
		this.fxaa = options.fxaa !== undefined ? options.fxaa : 'auto';
		this.taaOptions = Object.assign({
			enabled: false,
			samples: 16,
			mix: 0.1,
			sharpen: 0.35,
			velocityPass: true
		}, options.taa || {});
		if (this.taaOptions.velocityPass && !hasFloat) {
			console.warn('ThreeForge: PostPipeline — velocity-буфер требует float-RT; TAA будет camera-only.');
			this.taaOptions.velocityPass = false;
		}

		this.raysOptions = Object.assign({
			enabled: false,
			resolutionScale: 0.5,
			samples: 48,
			threshold: 0.5,
			density: 0.9,
			decay: 0.94,
			weight: 1.6,
			strength: 0.85,
			tint: new THREE.Color(1.0, 0.62, 0.28)
		}, options.godRays || {});
		this.sunDirection = options.sunDirection !== undefined ? options.sunDirection : null;

		// GK9: кино-грейд финального пасса (по умолчанию нейтрален = поведение v2.7).
		this.gradeOptions = Object.assign({
			vignette: 0,
			saturation: 1,
			tint: new Color(1, 1, 1)
		}, options.grade || {});
		// tint мог прийти числом/строкой через options.grade — нормализуем в Color (F1)
		if (this.gradeOptions.tint === null || this.gradeOptions.tint === undefined ||
			this.gradeOptions.tint.isColor !== true) {
			this.gradeOptions.tint = new Color(this.gradeOptions.tint);
		}
		// Пользовательский проход после рендера сцены в текущий render target.
		this.scenePassHook = options.scenePassHook !== undefined ? options.scenePassHook : null;

	this.bloomOptions = Object.assign({
		enabled: false,
		threshold: 1.0,
		knee: 0.5,
		intensity: 0.35,
		resolutionScale: 0.25,
		iterations: 2
	}, options.bloom || {});

		this.aoOptions = Object.assign({
			enabled: true,
			samples: 16,
			resolutionScale: 0.5,
			// S2 (v2.9): контактные дефолты — AO это подсветка стыков, а не замена
			// теней: радиус порядка десятков см, умеренная интенсивность.
			radius: 0.5,
			bias: 0.03,
			rangeCheck: 1.0,
			intensity: 1.15,
			power: 1.6,
			fadeEnd: 0,
			strength: 1.0,
			blurSharpness: 4.0,
			// S3 (v2.9): доля ambient-составляющей, к которой применимо AO.
			// При lights = {hemi, sun, moon} считается каждый кадр из живых
			// интенсивностей; иначе — эта константа.
			ambientShare: 0.6,
			lights: null
		}, options.ao || {});

		this.debug = options.debug || 'none';

		this.prepassExclude = options.prepassExclude !== undefined ? options.prepassExclude.slice() : [];

		this.stats = { ms: 0, msScene: 0, msAO: 0, msBlur: 0, msComposite: 0, msNormals: 0, msVelocity: 0, msTaa: 0, msRays: 0, msBloom: 0, passes: 0 };

		this._w = 0;
		this._h = 0;
		this._aoW = 0;
		this._aoH = 0;
		this.rtBloomA = null;
		this.rtBloomB = null;
		this._engine = null;
		this._prevAutoReset = true;
		this._prevFogCS = 'srgb';
		this._transparentHidden = [];

		this._fsScene = new THREE.Scene();
		this._fsCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
		this._quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
		this._quad.frustumCulled = false;
		this._fsScene.add(this._quad);

		const aoDefs = { TF_AO_SAMPLES: String(this.aoOptions.samples | 0) };
		if (this.quality === 'high') aoDefs.TF_AO_NORMALS = '';
		this.bloomBrightMat = new THREE.ShaderMaterial({
		uniforms: {
			tScene: { value: null },
			uThreshold: { value: this.bloomOptions.threshold },
			uKnee: { value: this.bloomOptions.knee }
		},
		vertexShader: TF_FS_VERT,
		fragmentShader: TF_BLOOM_BRIGHT_FRAG,
		depthTest: false,
		depthWrite: false,
		toneMapped: false
	});
	this.bloomBlurMat = new THREE.ShaderMaterial({
		uniforms: {
			tBloomIn: { value: null },
			uStep: { value: new THREE.Vector2(0, 0) }
		},
		vertexShader: TF_FS_VERT,
		fragmentShader: TF_BLOOM_BLUR_FRAG,
		depthTest: false,
		depthWrite: false,
		toneMapped: false
	});
	this.aoMat = new THREE.ShaderMaterial({
			defines: Object.assign({}, aoDefs),
			uniforms: {
				tDepth: { value: null },
				tNormals: { value: null },
				uProj: { value: this.camera !== null ? this.camera.projectionMatrix : new THREE.Matrix4() },
				uProjScale: { value: new THREE.Vector2(1, 1) },
				uNear: { value: 0.1 },
				uFar: { value: 1000 },
				uRadius: { value: this.aoOptions.radius },
				uBias: { value: this.aoOptions.bias },
				uRangeCheck: { value: this.aoOptions.rangeCheck || this.aoOptions.radius * 2.5 },
				uIntensity: { value: this.aoOptions.intensity },
				uPower: { value: this.aoOptions.power },
				uFadeEnd: { value: this.aoOptions.fadeEnd },
				uJitter: { value: new THREE.Vector2(0, 0) }
			},
			vertexShader: TF_FS_VERT,
			fragmentShader: TF_AO_FRAG,
			depthTest: false,
			depthWrite: false
		});
		this.blurMat = new THREE.ShaderMaterial({
			defines: this.quality === 'high' ? { TF_AO_NORMALS: '' } : {},
			uniforms: {
				tAO: { value: null },
				tDepth: { value: null },
				tNormals: { value: null },
				uNear: { value: 0.1 },
				uFar: { value: 1000 },
				uTexel: { value: new THREE.Vector2() },
				uSharpness: { value: this.aoOptions.blurSharpness }
			},
			vertexShader: TF_FS_VERT,
			fragmentShader: TF_AO_BLUR_FRAG,
			depthTest: false,
			depthWrite: false
		});
		this.compositeMat = new THREE.ShaderMaterial({
			defines: Object.assign({ TF_TONE_MODE: String(this.renderer.toneMapping | 0) },
				this.aoOptions.enabled === true ? { TF_COMP_AO: '' } : {}),
			uniforms: {
				tScene: { value: null },
				tAO: { value: null },
				uAOStrength: { value: this.aoOptions.strength },
				uAOAmbient: { value: this.aoOptions.ambientShare !== undefined ? this.aoOptions.ambientShare : 0.6 },
				tBloom: { value: null },
				uBloomIntensity: { value: 0 },
				uDither: { value: 1 }
			},
			vertexShader: TF_FS_VERT,
			fragmentShader: TF_COMPOSITE_FRAG,
			depthTest: false,
			depthWrite: false,
			toneMapped: false
		});
		if ((this.renderer.toneMapping | 0) === 5) {
			console.warn('ThreeForge: PostPipeline — CustomToneMapping не поддерживается композитом, используется passthrough');
		}
		this._toneMode = this.renderer.toneMapping | 0;
		this.debugMat = new THREE.ShaderMaterial({
			uniforms: {
				tAO: { value: null },
				tDepth: { value: null },
				tNormals: { value: null },
				tVelocity: { value: null },
				uNear: { value: 0.1 },
				uFar: { value: 1000 },
				uMode: { value: 1 },
				uHasNormals: { value: this.quality === 'high' ? 1 : 0 }
			},
			vertexShader: TF_FS_VERT,
			fragmentShader: TF_DEBUG_FRAG,
			depthTest: false,
			depthWrite: false,
			toneMapped: false
		});
		this.fxaaMat = new THREE.ShaderMaterial({
			uniforms: {
				tColor: { value: null },
				uTexel: { value: new THREE.Vector2() }
			},
			vertexShader: TF_FS_VERT,
			fragmentShader: TF_FXAA_FRAG,
			depthTest: false,
			depthWrite: false,
			toneMapped: false
		});
		this.normalMat = new THREE.ShaderMaterial({
			vertexShader: TF_NORMAL_VERT,
			fragmentShader: TF_NORMAL_FRAG,
			side: THREE.DoubleSide
		});

		this.velocityMat = new THREE.ShaderMaterial({
			uniforms: {
				uProjJittered: { value: new THREE.Matrix4() },
				uPrevModelViewProj: { value: new THREE.Matrix4() }
			},
			vertexShader: TF_VELOCITY_VERT,
			fragmentShader: TF_VELOCITY_FRAG,
			depthTest: true,
			depthFunc: THREE.EqualDepth,
			depthWrite: false,
			toneMapped: false
		});
		const self = this;
		this.velocityMat.onBeforeRender = function (renderer, scene, camera, geometry, object) {
			const entry = self._tracked.get(object);
			if (entry !== undefined) this.uniforms.uPrevModelViewProj.value.copy(entry.prevMVP);
			else this.uniforms.uPrevModelViewProj.value.copy(self._curViewProjClean);
		};
		this.taaResolveMat = new THREE.ShaderMaterial({
			uniforms: {
				tCurrent: { value: null },
				tHistory: { value: null },
				tDepth: { value: null },
				tVelocity: { value: null },
				uCurInvProj: { value: new THREE.Matrix4() },
				uPrevViewProj: { value: new THREE.Matrix4() },
				uCamWorld: { value: new THREE.Matrix4() },
				uTexel: { value: new THREE.Vector2() },
				uMix: { value: this.taaOptions.mix },
				uHasVelocity: { value: 0 },
				uHistoryValid: { value: 0 }
			},
			vertexShader: TF_FS_VERT,
			fragmentShader: TF_TAA_RESOLVE_FRAG,
			depthTest: false,
			depthWrite: false,
			toneMapped: false
		});
		this.raysBrightMat = new THREE.ShaderMaterial({
			uniforms: {
				tScene: { value: null },
				tDepth: { value: null },
				uThreshold: { value: this.raysOptions.threshold }
			},
			vertexShader: TF_FS_VERT,
			fragmentShader: TF_RAYS_BRIGHT_FRAG,
			depthTest: false,
			depthWrite: false,
			toneMapped: false
		});
		this.raysBlurMat = new THREE.ShaderMaterial({
			defines: { TF_RAYS_SAMPLES: String(this.raysOptions.samples | 0) },
			uniforms: {
				tRays: { value: null },
				uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
				uDensity: { value: this.raysOptions.density },
				uDecay: { value: this.raysOptions.decay },
				uWeight: { value: this.raysOptions.weight }
			},
			vertexShader: TF_FS_VERT,
			fragmentShader: TF_RAYS_BLUR_FRAG,
			depthTest: false,
			depthWrite: false,
			toneMapped: false
		});
		this.finalMat = new THREE.ShaderMaterial({
			uniforms: {
				tColor: { value: null },
				tRays: { value: null },
				uRaysTint: { value: this.raysOptions.tint.clone() },
				uRaysStrength: { value: 0 },
				uSharpen: { value: this.taaOptions.sharpen },
				uTexel: { value: new THREE.Vector2() },
				uVignette: { value: this.gradeOptions.vignette },
				uSaturation: { value: this.gradeOptions.saturation },
				uTint: { value: this.gradeOptions.tint.clone() },
				uDistortion: { value: new Vector4(0, 0, 0, 0) }
			},
			vertexShader: TF_FS_VERT,
			fragmentShader: TF_FINAL_FRAG,
			depthTest: false,
			depthWrite: false,
			toneMapped: false
		});
		this._raysFade = 0;
		this._sunUv = new THREE.Vector2(0.5, 0.5);
		this._sunProj = new THREE.Vector3();
		this._tracked = new Map();
		this._frameIdx = 0;
		this._histPing = 0;
		this._historyValid = false;
		this._jitterNdc = new THREE.Vector2();
		this._projClean = new THREE.Matrix4();
		this._invProjClean = new THREE.Matrix4();
		this._projJittered = new THREE.Matrix4();
		this._invProjJittered = new THREE.Matrix4();
		this._curViewProjClean = new THREE.Matrix4();
		this._curViewProjJittered = new THREE.Matrix4();
		this._prevViewProjClean = null;
		if (this.camera !== null && this.camera.layers !== undefined) {
			this.camera.layers.enable(TF_VELOCITY_LAYER);
		}

		this.sceneRT = null;
		this.refractionDepthRT = null;
		this._refractionSurfaces = new Set();
		this.normalRT = null;
		this.aoRT = null;
		this.aoBlurRT = null;
		this.ldrRT = null;
		this.rtVelocity = null;
		this.rtTaaA = null;
		this.rtTaaB = null;
		this.rtRaysA = null;
		this.rtRaysB = null;
		this.rtPost = null;
		this._onContextLost = () => {
			// Detach the old renderer's disposal callbacks before three replaces its
			// GL caches. Keep the targets and their texture bindings for the next draw.
			this._releaseBuffers();
			this.resetHistory();
		};

		if (options.width !== undefined && options.height !== undefined) {
			this.setSize(options.width, options.height);
		}
	}

	/** Локальное кольцевое преломление. Центр UV от левого нижнего угла,
	 * радиус и сила в долях высоты кадра. Вызов без аргументов выключает эффект. */
	setDistortion(x = .5, y = .5, radius = 0, strength = 0) {
		const d = this.finalMat.uniforms.uDistortion.value;
		if (radius > 0 && [x, y, radius, strength].every(Number.isFinite)) d.set(x, y, radius, strength);
		else d.set(0, 0, 0, 0);
		return this;
	}

	/** GK9: кино-цветокоррекция финального пасса: {vignette 0..1, saturation, tint}. */
	setGrade(options = {}) {
		const g = this.gradeOptions;
		if (options.vignette !== undefined) g.vignette = options.vignette;
		if (options.saturation !== undefined) g.saturation = options.saturation;
		if (options.tint !== undefined) {
			g.tint.copy(options.tint !== null && options.tint.isColor === true ? options.tint : new Color(options.tint));
		}
		this._syncGrade();
		return this;
	}

	_syncGrade() {
		const g = this.gradeOptions;
		const u = this.finalMat.uniforms;
		u.uVignette.value = g.vignette;
		u.uSaturation.value = g.saturation;
		u.uTint.value.copy(g.tint);
	}

	attach(engine) {
		if (this._engine === engine) return this;
		if (engine === undefined || engine === null) {
			console.warn('ThreeForge: PostPipeline.attach — нужен Engine');
			return this;
		}
		this.detach();
		engine.postPipeline?.detach();
		this._engine = engine;
		this._prevAutoReset = this.renderer.info.autoReset;
		engine.postPipeline = this;
		this.renderer.info.autoReset = false;
		this.renderer.domElement?.addEventListener?.('webglcontextlost', this._onContextLost);
		if (this.fog !== null) {
			this._prevFogCS = this.fog.shaderColorSpace;
			this.fog.setShaderColorSpace('linear');
		}
		return this;
	}

	detach() {
		const engine = this._engine;
		if (engine === null) return this;
		engine.postPipeline = null;
		this.renderer.info.autoReset = this._prevAutoReset;
		this.renderer.domElement?.removeEventListener?.('webglcontextlost', this._onContextLost);
		if (this.fog !== null) this.fog.setShaderColorSpace(this._prevFogCS);
		this._engine = null;
		return this;
	}

	setSize(width, height) {
		width = Math.max(1, width | 0);
		height = Math.max(1, height | 0);
		this._w = width;
		this._h = height;
		const hdrType = this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;

		if (this.sceneRT === null) {
			this.sceneRT = new THREE.WebGLRenderTarget(width, height, {
				type: hdrType,
				samples: this.samples,
				depthBuffer: true,
				stencilBuffer: false
			});
			if (this.hdr) this.sceneRT.texture.colorSpace = THREE.NoColorSpace;
			else this.sceneRT.texture.colorSpace = THREE.SRGBColorSpace;
			this.sceneRT.texture.generateMipmaps = false;
			this.sceneRT.depthTexture = new THREE.DepthTexture(width, height);
			this.sceneRT.depthTexture.type = THREE.UnsignedIntType;
		} else {
			this.sceneRT.setSize(width, height);
			this.sceneRT.depthTexture.image.width = width;
			this.sceneRT.depthTexture.image.height = height;
			this.sceneRT.depthTexture.needsUpdate = true;
		}

		const bScale = Math.min(1, Math.max(0.0625, this.bloomOptions.resolutionScale));
		const bw = Math.max(1, Math.round(width * bScale));
		const bh = Math.max(1, Math.round(height * bScale));
		const bOpts = { type: hdrType, depthBuffer: false, stencilBuffer: false };
		if (this.rtBloomA === null) {
			this.rtBloomA = new THREE.WebGLRenderTarget(bw, bh, bOpts);
			this.rtBloomB = new THREE.WebGLRenderTarget(bw, bh, bOpts);
		} else if (this.rtBloomA.width !== bw || this.rtBloomA.height !== bh) {
			this.rtBloomA.setSize(bw, bh);
			this.rtBloomB.setSize(bw, bh);
		}
		const aoScale = this.aoOptions.resolutionScale;
		this._aoW = Math.max(1, Math.round(width * aoScale));
		this._aoH = Math.max(1, Math.round(height * aoScale));
		if (this.aoRT === null) {
			this.aoRT = new THREE.WebGLRenderTarget(this._aoW, this._aoH, {
				type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false
			});
			this.aoBlurRT = new THREE.WebGLRenderTarget(this._aoW, this._aoH, {
				type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false
			});
		} else {
			this.aoRT.setSize(this._aoW, this._aoH);
			this.aoBlurRT.setSize(this._aoW, this._aoH);
		}

		if (this.quality === 'high') {
			if (this.normalRT === null) {
				this.normalRT = new THREE.WebGLRenderTarget(this._aoW, this._aoH, {
					type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: false
				});
				this.normalRT.texture.colorSpace = THREE.NoColorSpace;
			} else {
				this.normalRT.setSize(this._aoW, this._aoH);
				this.normalRT.depthTexture.image.width = this._aoW;
				this.normalRT.depthTexture.image.height = this._aoH;
				this.normalRT.depthTexture.needsUpdate = true;
			}
			if (this.normalRT.depthTexture === null) {
				this.normalRT.depthTexture = new THREE.DepthTexture(this._aoW, this._aoH);
				this.normalRT.depthTexture.type = THREE.UnsignedIntType;
			}
		}

		const needLdr = this._fxaaActive() || this.taaOptions.enabled === true;
		if (needLdr && this.ldrRT === null) {
			this.ldrRT = new THREE.WebGLRenderTarget(width, height, {
				type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false
			});
			this.ldrRT.texture.colorSpace = THREE.SRGBColorSpace;
		} else if (this.ldrRT !== null) {
			this.ldrRT.setSize(width, height);
		}

		if (this.raysOptions.enabled === true) {
			const rw = Math.max(1, Math.round(width * this.raysOptions.resolutionScale));
			const rh = Math.max(1, Math.round(height * this.raysOptions.resolutionScale));
			if (this.rtRaysA === null) {
				this.rtRaysA = new THREE.WebGLRenderTarget(rw, rh, { type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false });
				this.rtRaysA.texture.colorSpace = THREE.NoColorSpace;
				this.rtRaysB = new THREE.WebGLRenderTarget(rw, rh, { type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false });
				this.rtRaysB.texture.colorSpace = THREE.NoColorSpace;
			} else {
				this.rtRaysA.setSize(rw, rh);
				this.rtRaysB.setSize(rw, rh);
			}
		}

		if (this.taaOptions.enabled === true) {
			if (this.rtTaaA === null) {
				this.rtTaaA = new THREE.WebGLRenderTarget(width, height, {
					type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false
				});
				this.rtTaaA.texture.colorSpace = THREE.SRGBColorSpace;
				this.rtTaaB = new THREE.WebGLRenderTarget(width, height, {
					type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false
				});
				this.rtTaaB.texture.colorSpace = THREE.SRGBColorSpace;
			} else {
				this.rtTaaA.setSize(width, height);
				this.rtTaaB.setSize(width, height);
			}
			if (this.taaOptions.velocityPass === true) {
				if (this.rtVelocity === null) {
					this.rtVelocity = new THREE.WebGLRenderTarget(width, height, {
						type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: false
					});
					this.rtVelocity.texture.colorSpace = THREE.NoColorSpace;
				} else {
					this.rtVelocity.setSize(width, height);
				}
				this.rtVelocity.depthTexture = this.sceneRT.depthTexture;
			}
			this._historyValid = false;
		}
		return this;
	}

	_ensureLdr() {
		if (this.ldrRT === null) {
			this.ldrRT = new THREE.WebGLRenderTarget(this._w, this._h, {
				type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false
			});
			this.ldrRT.texture.colorSpace = THREE.SRGBColorSpace;
		} else if (this.ldrRT.width !== this._w || this.ldrRT.height !== this._h) {
			this.ldrRT.setSize(this._w, this._h);
		}
	}

	_fxaaActive() {
		if (this.enabled !== false && this.taaOptions.enabled === true) return false;
		return this.fxaa === true || (this.fxaa === 'auto' && this.samples === 0);
	}

	setAO(params) {
		const o = this.aoOptions;
		Object.assign(o, params);
		const u = this.aoMat.uniforms;
		if (params.radius !== undefined) u.uRadius.value = o.radius;
		if (params.bias !== undefined) u.uBias.value = o.bias;
		if (params.intensity !== undefined) u.uIntensity.value = o.intensity;
		if (params.power !== undefined) u.uPower.value = o.power;
		if (params.fadeEnd !== undefined) u.uFadeEnd.value = o.fadeEnd;
		if (params.rangeCheck !== undefined) u.uRangeCheck.value = o.rangeCheck || o.radius * 2.5;
		if (params.blurSharpness !== undefined) this.blurMat.uniforms.uSharpness.value = o.blurSharpness;
		if (params.strength !== undefined) this.compositeMat.uniforms.uAOStrength.value = o.strength;
		// S3 (v2.9): ambient-доля и привязка источников; фактическое значение
		// uniform uAOAmbient пересчитывается каждый кадр в _updateAOAmbient()
		if (params.ambientShare !== undefined) {
			o.ambientShare = Math.max(0, Math.min(1, Number(params.ambientShare) || 0));
		}
		if (params.lights !== undefined) o.lights = params.lights === false ? null : params.lights;
		if (params.enabled !== undefined) {
			const on = o.enabled === true;
			if (on) this.compositeMat.defines.TF_COMP_AO = '';
			else delete this.compositeMat.defines.TF_COMP_AO;
			this.compositeMat.needsUpdate = true;
		}
		return this;
	}

	setBloomEnabled(on) {
		this.bloomOptions.enabled = on === true;
		return this;
	}

	/**
	 * Переключение режима AO на лету: 'fast' (нормали из глубины) или
	 * 'high' (normal-prepass).
	 *
	 * ДОБАВЛЕНО: раньше `quality` можно было задать только в конструкторе —
	 * defines TF_AO_NORMALS и normalRT «запекались», и попытка поменять
	 * поле вручную оставляла пайплайн в несогласованном состоянии
	 * (шейдер с TF_AO_NORMALS читал tNormals = null).
	 *
	 * @param {'fast'|'high'} quality
	 * @returns {this}
	 */
	setQuality(quality) {
		const next = quality === 'high' ? 'high' : 'fast';
		if (next === this.quality) return this;
		this.quality = next;
		const high = next === 'high';
		if (high) {
			this.aoMat.defines.TF_AO_NORMALS = '';
			this.blurMat.defines.TF_AO_NORMALS = '';
		} else {
			delete this.aoMat.defines.TF_AO_NORMALS;
			delete this.blurMat.defines.TF_AO_NORMALS;
		}
		this.aoMat.needsUpdate = true;
		this.blurMat.needsUpdate = true;
		this.debugMat.uniforms.uHasNormals.value = high ? 1 : 0;
		if (!high && this.normalRT !== null) {
			if (this.normalRT.depthTexture !== null) this.normalRT.depthTexture.dispose();
			this.normalRT.dispose();
			this.normalRT = null;
		}
		if (this._w > 0) this.setSize(this._w, this._h);
		this.dispatchEvent({ type: 'quality', quality: next });
		return this;
	}

	/**
	 * Включение/выключение god-rays (v2.3). Создание RT отложено до setSize.
	 * @param {boolean} on
	 * @returns {this}
	 */
	setGodRays(on) {
		const next = on === true;
		if (next === this.raysOptions.enabled) return this;
		this.raysOptions.enabled = next;
		if (next === false && this.rtRaysA !== null) {
			this.rtRaysA.dispose();
			this.rtRaysB.dispose();
			this.rtRaysA = null;
			this.rtRaysB = null;
			this._raysFade = 0;
		}
		if (this._w > 0) this.setSize(this._w, this._h);
		this.dispatchEvent({ type: 'godrays', enabled: next });
		return this;
	}

	setGodRaysParams(params) {
		const o = this.raysOptions;
		const tint = o.tint;
		Object.assign(o, params);
		if (params.tint !== undefined) {
			tint.copy(params.tint !== null && params.tint.isColor === true ? params.tint : new Color(params.tint));
			o.tint = tint;
		}
		const bu = this.raysBlurMat.uniforms;
		if (params.density !== undefined) bu.uDensity.value = o.density;
		if (params.decay !== undefined) bu.uDecay.value = o.decay;
		if (params.weight !== undefined) bu.uWeight.value = o.weight;
		if (params.threshold !== undefined) this.raysBrightMat.uniforms.uThreshold.value = o.threshold;
		if (params.tint !== undefined) this.finalMat.uniforms.uRaysTint.value.copy(o.tint);
		return this;
	}

	setAOSamples(n) {
		n = Math.max(4, Math.min(32, n | 0));
		if (this.aoOptions.samples === n) return this;
		this.aoOptions.samples = n;
		this.aoMat.defines.TF_AO_SAMPLES = String(n);
		this.aoMat.needsUpdate = true;
		return this;
	}

	setDebug(mode) {
		this.debug = mode || 'none';
		const m = { none: 0, ao: 1, depth: 2, normals: 3, velocity: 4 }[this.debug];
		this.debugMat.uniforms.uMode.value = m !== undefined ? m : 0;
		return this;
	}

	setTAA(params) {
		const o = this.taaOptions;
		const wasEnabled = o.enabled === true;
		Object.assign(o, params);
		if (params.samples !== undefined) o.samples = Math.max(2, Math.min(64, o.samples | 0));
		if (params.mix !== undefined) this.taaResolveMat.uniforms.uMix.value = o.mix;
		if (o.enabled === true && !wasEnabled) {
			this.resetHistory();
			if (this._w > 0) this.setSize(this._w, this._h);
		}
		if (this.camera !== null && this.camera.layers !== undefined && o.enabled === true) {
			this.camera.layers.enable(TF_VELOCITY_LAYER);
		}
		return this;
	}

	trackObject(object) {
		const add = (o) => {
			if (o.geometry === undefined || o.geometry === null) return;
			if (this._tracked.has(o)) return;
			o.updateWorldMatrix(true, false);
			this._tracked.set(o, {
				prevMatrixWorld: new THREE.Matrix4().copy(o.matrixWorld),
				prevMVP: new THREE.Matrix4()
			});
			o.layers.enable(TF_VELOCITY_LAYER);
		};
		object.traverse(add);
		return this;
	}

	untrackObject(object) {
		const rem = (o) => {
			if (this._tracked.has(o)) {
				o.layers.disable(TF_VELOCITY_LAYER);
				this._tracked.delete(o);
			}
		};
		object.traverse(rem);
		return this;
	}

	resetHistory() {
		this._historyValid = false;
		this._prevViewProjClean = null;
		this._frameIdx = 0;
		return this;
	}

	_renderScenePasses(renderer, scene, camera) {
		if (this.scenePassHook !== null) this.scenePassHook(renderer, scene, camera);
		this._engine?._renderScenePasses(renderer, camera);
	}

	render() {
		const renderer = this.renderer;
		const scene = this.scene;
		const camera = this.camera;
		if (renderer === undefined || renderer === null || scene === null || camera === null) return;
		const target = renderer.getRenderTarget();
		const face = renderer.getActiveCubeFace();
		const mip = renderer.getActiveMipmapLevel();
		try {
			this._renderFrame(renderer, scene, camera);
		} catch (error) {
			this.resetHistory();
			renderer.setRenderTarget(target, face, mip);
			throw error;
		}
	}

	_renderFrame(renderer, scene, camera) {
		if (renderer.info.autoReset === false) renderer.info.reset();
		const tm = renderer.toneMapping | 0;
		if (tm !== this._toneMode) {
			this._toneMode = tm;
			this.compositeMat.defines.TF_TONE_MODE = String(tm);
			this.compositeMat.needsUpdate = true;
		}

		if (this.enabled === false) {
			renderer.setRenderTarget(null);
			renderer.render(scene, camera);
			this._renderScenePasses(renderer, scene, camera);
			return;
		}

		renderer.getDrawingBufferSize(_ppSize);
		if (this._w !== _ppSize.x || this._h !== _ppSize.y || this.sceneRT === null) {
			this.setSize(_ppSize.x, _ppSize.y);
		}

		const tAll = this.profile ? _tfNow() : 0;
		const aoOn = (this.aoOptions.enabled === true && this.debug === 'none') || this.debug === 'ao';
		const taaOn = this.taaOptions.enabled === true && this.debug === 'none';
		const velocityOn = taaOn && this.taaOptions.velocityPass === true && this._tracked.size > 0;
		if (taaOn && (this.rtTaaA === null || (this.taaOptions.velocityPass && this.rtVelocity === null))) {
			this.setSize(this._w, this._h);
		}

		camera.updateMatrixWorld();
		camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
		this._projClean.copy(camera.projectionMatrix);
		this._curViewProjClean.multiplyMatrices(this._projClean, camera.matrixWorldInverse);
		if (taaOn) TF_SHADOW_UNIFORMS.tfShadowRot.value = (TF_SHADOW_UNIFORMS.tfShadowRot.value + 0.6180339887) % 1;
		else TF_SHADOW_UNIFORMS.tfShadowRot.value = 0;
		const _vis = (this.fog !== null && this.fog !== undefined && this.fog.visibility > 0)
			? this.fog.visibility : camera.far * 0.5;
		TF_SHADOW_UNIFORMS.tfShadowFade.value.set(
			Math.min(_vis * 0.55, camera.far * 0.45),
			Math.min(_vis * 1.05, camera.far * 0.8)
		);
		if (taaOn) {
			this._frameIdx++;
			const seqLen = Math.max(2, this.taaOptions.samples | 0);
			const jIdx = ((this._frameIdx - 1) % seqLen) + 1;
			this._jitterNdc.set(
				(tfHalton(jIdx, 2) - 0.5) * 2 / this._w,
				(tfHalton(jIdx, 3) - 0.5) * 2 / this._h
			);
			this._projJittered.copy(this._projClean);
			this._projJittered.elements[8] += this._jitterNdc.x;
			this._projJittered.elements[9] += this._jitterNdc.y;
			this._invProjJittered.copy(this._projJittered).invert();
			this._curViewProjJittered.multiplyMatrices(this._projJittered, camera.matrixWorldInverse);
			this._invProjClean.copy(camera.projectionMatrixInverse);
			camera.projectionMatrix.copy(this._projJittered);
			camera.projectionMatrixInverse.copy(this._invProjJittered);
		}

		let t0;
		try {
			// Вода не может читать глубину того же framebuffer, куда рисуется.
			if (this._refractionSurfaces.size > 0) this._renderRefractionDepth(scene, camera);
			if (this.quality === 'high' && (aoOn || this.debug === 'normals')) {
				t0 = this.profile ? _tfNow() : 0;
				this._renderPrepass(scene, camera, this.normalRT, this.normalMat);
				if (this.profile) this.stats.msNormals = _tfNow() - t0;
			}

			t0 = this.profile ? _tfNow() : 0;
			renderer.setRenderTarget(this.sceneRT);
			renderer.render(scene, camera);
			this._renderScenePasses(renderer, scene, camera);
			if (this.profile) this.stats.msScene = _tfNow() - t0;
		} finally {
			if (taaOn) {
				camera.projectionMatrix.copy(this._projClean);
				camera.projectionMatrixInverse.copy(this._invProjClean);
			}
		}

		if (aoOn) {
			t0 = this.profile ? _tfNow() : 0;
			this._updateAOAmbient();          // S3: доля ambient для композита
			this._updateCameraUniforms(taaOn);
			const useNormals = this.quality === 'high';
			this.aoMat.uniforms.tDepth.value = this.sceneRT.depthTexture;
			this.aoMat.uniforms.tNormals.value = useNormals ? this.normalRT.texture : null;
			this._quad.material = this.aoMat;
			renderer.setRenderTarget(this.aoRT);
			renderer.render(this._fsScene, this._fsCamera);
			if (this.profile) { this.stats.msAO = _tfNow() - t0; t0 = _tfNow(); }

			const bu = this.blurMat.uniforms;
			bu.tAO.value = this.aoRT.texture;
			bu.tDepth.value = this.sceneRT.depthTexture;
			bu.tNormals.value = useNormals ? this.normalRT.texture : null;
			bu.uTexel.value.set(1 / this._aoW, 1 / this._aoH);
			this._quad.material = this.blurMat;
			renderer.setRenderTarget(this.aoBlurRT);
			renderer.render(this._fsScene, this._fsCamera);
			if (this.profile) this.stats.msBlur = _tfNow() - t0;
		}

		if (velocityOn) {
			t0 = this.profile ? _tfNow() : 0;
			const prevVP = this._prevViewProjClean !== null ? this._prevViewProjClean : this._curViewProjClean;
			for (const entry of this._tracked.values()) {
				entry.prevMVP.multiplyMatrices(prevVP, entry.prevMatrixWorld);
			}
			this.velocityMat.uniforms.uProjJittered.value.copy(this._projJittered);
			if (this.rtVelocity.depthTexture !== this.sceneRT.depthTexture) {
				this.rtVelocity.depthTexture = this.sceneRT.depthTexture;
			}
			this._renderPrepass(scene, camera, this.rtVelocity, this.velocityMat);
			if (this.profile) this.stats.msVelocity = _tfNow() - t0;
		}

		const raysOn = this.raysOptions.enabled === true && this.debug === 'none' && this.rtRaysA !== null;
		if (raysOn) {
			t0 = this.profile ? _tfNow() : 0;
			const sunDir = this.sunDirection !== null ? this.sunDirection
				: (this.fog !== null && this.fog !== undefined ? this.fog.uniforms.tfFogSunDir.value : null);
			let fadeTarget = 0;
			if (sunDir !== null && sunDir !== undefined) {
				this._sunProj.copy(sunDir).applyMatrix4(camera.matrixWorldInverse);
				if (this._sunProj.z < -0.02) {
					this._sunProj.copy(camera.position).addScaledVector(sunDir, 1000).project(camera);
					this._sunUv.set(this._sunProj.x * 0.5 + 0.5, this._sunProj.y * 0.5 + 0.5);
					fadeTarget = 1;
				}
			}
			this._raysFade += (fadeTarget - this._raysFade) * 0.08;
			const rb = this.raysBrightMat.uniforms;
			rb.tScene.value = this.sceneRT.texture;
			rb.tDepth.value = this.sceneRT.depthTexture;
			this._quad.material = this.raysBrightMat;
			renderer.setRenderTarget(this.rtRaysA);
			renderer.render(this._fsScene, this._fsCamera);
			const ru2 = this.raysBlurMat.uniforms;
			ru2.tRays.value = this.rtRaysA.texture;
			ru2.uSunUv.value.copy(this._sunUv);
			this._quad.material = this.raysBlurMat;
			renderer.setRenderTarget(this.rtRaysB);
			renderer.render(this._fsScene, this._fsCamera);
			if (this.profile) this.stats.msRays = _tfNow() - t0;
		} else {
			this._raysFade += (0 - this._raysFade) * 0.15;
		}

		const bloomOn = this.bloomOptions.enabled === true && this.debug === 'none';
		if (bloomOn) {
			t0 = this.profile ? _tfNow() : 0;
			if (this.rtBloomA === null) this.setSize(this._w, this._h);
			const bb = this.bloomBrightMat.uniforms;
			bb.tScene.value = this.sceneRT.texture;
			bb.uThreshold.value = this.bloomOptions.threshold;
			bb.uKnee.value = this.bloomOptions.knee;
			this._quad.material = this.bloomBrightMat;
			renderer.setRenderTarget(this.rtBloomA);
			renderer.render(this._fsScene, this._fsCamera);
			const bl = this.bloomBlurMat.uniforms;
			const bw = this.rtBloomA.width, bh = this.rtBloomA.height;
			const iters = this.bloomOptions.iterations >= 2 ? 2 : 1;
			for (let it = 0; it < iters; it++) {
				const spread = it === 0 ? 1 : 2.2;
				this._quad.material = this.bloomBlurMat;
				bl.tBloomIn.value = this.rtBloomA.texture;
				bl.uStep.value.set(spread / bw, 0);
				renderer.setRenderTarget(this.rtBloomB);
				renderer.render(this._fsScene, this._fsCamera);
				bl.tBloomIn.value = this.rtBloomB.texture;
				bl.uStep.value.set(0, spread / bh);
				renderer.setRenderTarget(this.rtBloomA);
				renderer.render(this._fsScene, this._fsCamera);
			}
			if (this.profile) this.stats.msBloom = _tfNow() - t0;
		}
		this.compositeMat.uniforms.tBloom.value = this.rtBloomA !== null ? this.rtBloomA.texture : null;
		this.compositeMat.uniforms.uBloomIntensity.value = bloomOn ? this.bloomOptions.intensity : 0;

		t0 = this.profile ? _tfNow() : 0;
		if (this.debug !== 'none') {
			this._historyValid = false;
			const du = this.debugMat.uniforms;
			this._updateCameraUniforms();
			du.tAO.value = this.aoBlurRT.texture;
			du.tDepth.value = this.sceneRT.depthTexture;
			du.tNormals.value = this.quality === 'high' ? this.normalRT.texture : null;
			du.tVelocity.value = this.rtVelocity !== null ? this.rtVelocity.texture : null;
			this._quad.material = this.debugMat;
			renderer.setRenderTarget(null);
			renderer.render(this._fsScene, this._fsCamera);
		} else {
			this.compositeMat.uniforms.tScene.value = this.sceneRT.texture;
			this.compositeMat.uniforms.tAO.value = this.aoBlurRT.texture;
			this._quad.material = this.compositeMat;
			if (taaOn) {
				this.compositeMat.uniforms.uDither.value = 0;
				this._ensureLdr();
				renderer.setRenderTarget(this.ldrRT);
				renderer.render(this._fsScene, this._fsCamera);
				if (this.profile) { this.stats.msComposite = _tfNow() - t0; t0 = _tfNow(); }
				const curRT = this._histPing === 0 ? this.rtTaaA : this.rtTaaB;
				const histRT = this._histPing === 0 ? this.rtTaaB : this.rtTaaA;
				const ru = this.taaResolveMat.uniforms;
				ru.tCurrent.value = this.ldrRT.texture;
				ru.tHistory.value = histRT.texture;
				ru.tDepth.value = this.sceneRT.depthTexture;
				ru.tVelocity.value = this.rtVelocity !== null ? this.rtVelocity.texture : null;
				ru.uCurInvProj.value.copy(this._invProjJittered);
				ru.uPrevViewProj.value.copy(this._prevViewProjClean !== null ? this._prevViewProjClean : this._curViewProjClean);
				ru.uCamWorld.value.copy(camera.matrixWorld);
				ru.uTexel.value.set(1 / this._w, 1 / this._h);
				ru.uHasVelocity.value = velocityOn ? 1 : 0;
				ru.uHistoryValid.value = this._historyValid ? 1 : 0;
				this._quad.material = this.taaResolveMat;
				renderer.setRenderTarget(curRT);
				renderer.render(this._fsScene, this._fsCamera);
				this._finalBlit(curRT.texture, raysOn);
				renderer.setRenderTarget(null);
				renderer.render(this._fsScene, this._fsCamera);
				this._historyValid = true;
				this._histPing = 1 - this._histPing;
				if (this._prevViewProjClean === null) this._prevViewProjClean = new THREE.Matrix4();
				this._prevViewProjClean.copy(this._curViewProjClean);
				for (const pair of this._tracked) {
					pair[1].prevMatrixWorld.copy(pair[0].matrixWorld);
				}
				if (this.profile) this.stats.msTaa = _tfNow() - t0;
			} else if (this._fxaaActive()) {
				this.compositeMat.uniforms.uDither.value = 0;
				this._ensureLdr();
				renderer.setRenderTarget(this.ldrRT);
				renderer.render(this._fsScene, this._fsCamera);
				this.fxaaMat.uniforms.tColor.value = this.ldrRT.texture;
				this.fxaaMat.uniforms.uTexel.value.set(1 / this._w, 1 / this._h);
				this._quad.material = this.fxaaMat;
				this._ensurePost();
				renderer.setRenderTarget(this.rtPost);
				renderer.render(this._fsScene, this._fsCamera);
				this._finalBlit(this.rtPost.texture, raysOn);
				renderer.setRenderTarget(null);
				renderer.render(this._fsScene, this._fsCamera);
			} else if (raysOn || this.finalMat.uniforms.uDistortion.value.w !== 0 || this.gradeOptions.vignette !== 0 || this.gradeOptions.saturation !== 1 ||
				!this.gradeOptions.tint.equals(_ppWhite)) {
				// Grade требует финального прохода и без AA/god-rays.
				// Нейтральный grade сохраняет прежний короткий маршрут в canvas.
				this.compositeMat.uniforms.uDither.value = 0;
				this._ensureLdr();
				renderer.setRenderTarget(this.ldrRT);
				renderer.render(this._fsScene, this._fsCamera);
				this._finalBlit(this.ldrRT.texture, raysOn);
				renderer.setRenderTarget(null);
				renderer.render(this._fsScene, this._fsCamera);
			} else {
				this.compositeMat.uniforms.uDither.value = 1;
				renderer.setRenderTarget(null);
				renderer.render(this._fsScene, this._fsCamera);
			}
		}
		if (this.profile) {
			if (this.debug !== 'none' || !taaOn) this.stats.msComposite = _tfNow() - t0;
			this.stats.ms = _tfNow() - tAll;
			this.stats.passes = renderer.info.render.calls;
		}
	}

	_renderPrepass(scene, camera, target, material) {
		const renderer = this.renderer;
		const velocity = material === this.velocityMat;
		const override = scene.overrideMaterial, mask = camera.layers.mask;
		const shadowAuto = renderer.shadowMap.autoUpdate, autoDepth = renderer.autoClearDepth;
		const alpha = renderer.getClearAlpha();
		renderer.getClearColor(_ppClearColor);
		try {
			if (velocity) {
				renderer.autoClearDepth = false;
				camera.layers.set(TF_VELOCITY_LAYER);
			} else {
				this._hideForPrepass(scene);
			}
			renderer.setClearColor(0x000000, 0);
			renderer.shadowMap.autoUpdate = false;
			scene.overrideMaterial = material;
			renderer.setRenderTarget(target);
			renderer.render(scene, camera);
		} finally {
			scene.overrideMaterial = override;
			camera.layers.mask = mask;
			renderer.shadowMap.autoUpdate = shadowAuto;
			renderer.autoClearDepth = autoDepth;
			renderer.setClearColor(_ppClearColor, alpha);
			if (!velocity) this._restoreAfterPrepass();
		}
	}

	_renderRefractionDepth(scene, camera) {
		const renderer = this.renderer;
		if (this.refractionDepthRT === null) {
			this.refractionDepthRT = new THREE.WebGLRenderTarget(this._w, this._h);
			this.refractionDepthRT.depthTexture = new THREE.DepthTexture(this._w, this._h, THREE.UnsignedIntType);
		} else this.refractionDepthRT.setSize(this._w, this._h);
		const target = renderer.getRenderTarget(), override = scene.overrideMaterial;
		const shadows = renderer.shadowMap.enabled;
		const visibility = [];
		this._hideForPrepass(scene);
		for (const surface of this._refractionSurfaces) {
			visibility.push([surface, surface.visible]); surface.visible = false;
		}
		try {
			renderer.shadowMap.enabled = false;
			scene.overrideMaterial = this.normalMat;
			renderer.setRenderTarget(this.refractionDepthRT);
			renderer.clear();
			renderer.render(scene, camera);
		} finally {
			scene.overrideMaterial = override;
			renderer.shadowMap.enabled = shadows;
			for (const [surface, visible] of visibility) surface.visible = visible;
			this._restoreAfterPrepass();
			renderer.setRenderTarget(target);
		}
		for (const surface of this._refractionSurfaces) surface.setDepthTexture(this.refractionDepthRT.depthTexture);
	}

	_finalBlit(colorTex, rays) {
		this._syncGrade();
		const u = this.finalMat.uniforms;
		u.tColor.value = colorTex;
		u.tRays.value = this.rtRaysB !== null ? this.rtRaysB.texture : null;
		u.uRaysStrength.value = rays === true ? this.raysOptions.strength * this._raysFade : 0;
		u.uSharpen.value = this.taaOptions.enabled === true ? this.taaOptions.sharpen : 0;
		u.uTexel.value.set(1 / this._w, 1 / this._h);
		this._quad.material = this.finalMat;
		return this;
	}

	_ensurePost() {
		if (this.rtPost === null) {
			this.rtPost = new THREE.WebGLRenderTarget(this._w, this._h, { type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false });
			this.rtPost.texture.colorSpace = THREE.SRGBColorSpace;
		} else if (this.rtPost.width !== this._w || this.rtPost.height !== this._h) {
			this.rtPost.setSize(this._w, this._h);
		}
	}

	/**
	 * S3 (v2.9): доля ambient-составляющей в освещении кадра — композит гасит
	 * AO только её (uniform uAOAmbient). При `aoOptions.lights = {hemi, sun, moon}`
	 * берётся из живых интенсивностей источников каждый кадр; иначе —
	 * `aoOptions.ambientShare`. Физика: AO — это окклюзия НЕБЕСНОГО света,
	 * прямой свет светила редактирует теневая карта, а не AO.
	 */
	_updateAOAmbient() {
		const o = this.aoOptions;
		let share = o.ambientShare !== undefined ? o.ambientShare : 0.6;
		const L = o.lights;
		if (L !== null && L !== undefined) {
			const hemi = L.hemi !== undefined && L.hemi !== null ? Math.max(0, L.hemi.intensity || 0) : 0;
			const sun = L.sun !== undefined && L.sun !== null ? Math.max(0, L.sun.intensity || 0) : 0;
			const moon = L.moon !== undefined && L.moon !== null ? Math.max(0, L.moon.intensity || 0) : 0;
			const total = hemi + sun + moon;
			if (total > 1e-4) share = hemi / total;
		}
		this.compositeMat.uniforms.uAOAmbient.value = Math.max(0.15, Math.min(0.85, share));
	}

	_updateCameraUniforms(jittered = false) {
		const camera = this.camera;
		if (camera === null) return;
		const u = this.aoMat.uniforms;
		const useJitter = jittered === true;
		u.uProj.value = useJitter ? this._projJittered : camera.projectionMatrix;
		if (useJitter) u.uJitter.value.copy(this._jitterNdc);
		else u.uJitter.value.set(0, 0);
		u.uNear.value = camera.near;
		u.uFar.value = camera.far;
		const e = u.uProj.value.elements;
		u.uProjScale.value.set(e[0] !== 0 ? 1 / e[0] : 1, e[5] !== 0 ? 1 / e[5] : 1);
		this.blurMat.uniforms.uNear.value = camera.near;
		this.blurMat.uniforms.uFar.value = camera.far;
		this.debugMat.uniforms.uNear.value = camera.near;
		this.debugMat.uniforms.uFar.value = camera.far;
		this.debugMat.uniforms.uHasNormals.value = this.quality === 'high' ? 1 : 0;
	}

	_hideForPrepass(scene) {
		const list = this._transparentHidden;
		list.length = 0;
		scene.traverse(obj => {
			if (obj.visible === false) return;
			const m = obj.material;
			if (m === undefined || m === null) return;
			const transparent = Array.isArray(m) ? m.some(mm => mm !== undefined && mm.transparent) : m.transparent === true;
			if (transparent) {
				obj.visible = false;
				list.push(obj);
			}
		});
		for (const obj of this.prepassExclude) {
			if (obj.visible === true) {
				obj.visible = false;
				list.push(obj);
			}
		}
	}

	_restoreAfterPrepass() {
		const list = this._transparentHidden;
		for (let i = 0; i < list.length; i++) list[i].visible = true;
		list.length = 0;
	}

	_releaseBuffers() {
		if (this.rtBloomA !== null) { this.rtBloomA.dispose(); this.rtBloomB.dispose(); }
		if (this.refractionDepthRT !== null) this.refractionDepthRT.dispose();
		if (this.sceneRT !== null) {
			this.sceneRT.dispose();
			if (this.sceneRT.depthTexture !== null && this.sceneRT.depthTexture !== undefined) {
				this.sceneRT.depthTexture.dispose();
			}
		}
		if (this.normalRT !== null) { this.normalRT.dispose(); if (this.normalRT.depthTexture) this.normalRT.depthTexture.dispose(); }
		if (this.aoRT !== null) this.aoRT.dispose();
		if (this.aoBlurRT !== null) this.aoBlurRT.dispose();
		if (this.ldrRT !== null) this.ldrRT.dispose();
		if (this.rtVelocity !== null) {
			this.rtVelocity.depthTexture = null;
			this.rtVelocity.dispose();
		}
		if (this.rtTaaA !== null) this.rtTaaA.dispose();
		if (this.rtTaaB !== null) this.rtTaaB.dispose();
		if (this.rtRaysA !== null) this.rtRaysA.dispose();
		if (this.rtRaysB !== null) this.rtRaysB.dispose();
		if (this.rtPost !== null) this.rtPost.dispose();
		this._quad.geometry.dispose();
	}

	dispose() {
		this.detach();
		this._releaseBuffers();
		for (const surface of this._refractionSurfaces) surface.bindPostPipeline(null);
		this._refractionSurfaces.clear();
		this.bloomBrightMat.dispose();
		this.bloomBlurMat.dispose();
		for (const pair of this._tracked) pair[0].layers.disable(TF_VELOCITY_LAYER);
		this._tracked.clear();
		this.aoMat.dispose();
		this.blurMat.dispose();
		this.compositeMat.dispose();
		this.debugMat.dispose();
		this.fxaaMat.dispose();
		this.normalMat.dispose();
		this.velocityMat.dispose();
		this.taaResolveMat.dispose();
		this.raysBrightMat.dispose();
		this.raysBlurMat.dispose();
		this.finalMat.dispose();
	}
};

const TF_DITHER_PARS_GLSL = `
uniform float uDitherFade;
float tfDitherIGN( vec2 position ) {
	return fract( 52.9829189 * fract( dot( position, vec2( 0.06711056, 0.00583715 ) ) ) );
}`;

const TF_DITHER_MAIN_GLSL = `
if ( uDitherFade < 1.0 ) {
	if ( tfDitherIGN( gl_FragCoord.xy ) > uDitherFade ) discard;
}`;

function installDitherLODPatch(material, uniform) {
	if (material === undefined || material === null) return material;
	if (material.__tfDither === uniform) return material;
	if (material.__tfDither !== undefined) {
		console.warn('ThreeForge: installDitherLODPatch — материал уже используется другим LOD-уровнем; дизер для него пропущен (нужен отдельный экземпляр материала на уровень).');
		return material;
	}
	material.__tfDither = uniform;
	tfAddProgramCacheKey(material, 'dither');
	tfRecordPatch(material, { name: 'dither', replay: (copy) => installDitherLODPatch(copy, uniform) });
	tfChainOnBeforeCompile(material, function (shader, renderer) {
		shader.uniforms.uDitherFade = uniform;
		const parsTag = '#include <clipping_planes_pars_fragment>';
		const mainTag = '#include <clipping_planes_fragment>';
		if (shader.fragmentShader.indexOf(parsTag) === -1 || shader.fragmentShader.indexOf(mainTag) === -1) {
			console.warn('ThreeForge: dither-патч — clipping-чанки не найдены, материал без дизера');
			return;
		}
		shader.fragmentShader = shader.fragmentShader
			.replace(parsTag, parsTag + '\n' + TF_DITHER_PARS_GLSL)
			.replace(mainTag, mainTag + '\n' + TF_DITHER_MAIN_GLSL);
	});
	return material;
}

const _lodV1 = new THREE.Vector3();
const _lodV2 = new THREE.Vector3();
const _lodSphere = new THREE.Sphere();

const LODGroup = class extends THREE.Group {
	constructor(options = {}) {
		super();
		this.isLODGroup = true;
		this.camera = options.camera || null;
		this.metric = options.metric === 'screen' ? 'screen' : 'distance';
		this.hysteresis = options.hysteresis !== undefined ? options.hysteresis : 0.08;
		this.dither = options.dither !== false;
		this.ditherTime = options.ditherTime !== undefined ? options.ditherTime : 0.35;
		this.radius = options.radius !== undefined ? options.radius : 1;
		this.levels = [];
		this._current = 0;
		this._shown = 0;
		this._transition = null;
		this._autoPatch = options.autoPatch !== false;
	}

	addLevel(object, threshold = 0) {
		const uniform = { value: 1 };
		const level = { object, threshold, uniform };
		this.levels.push(level);
		this.levels.sort((a, b) => this.metric === 'screen'
			? b.threshold - a.threshold
			: a.threshold - b.threshold);
		this.add(object);
		if (this._autoPatch) this._patchLevel(level);
		for (let i = 0; i < this.levels.length; i++) {
			this.levels[i].object.visible = i === 0;
		}
		this._current = 0;
		this._shown = 0;
		return this;
	}

	_patchLevel(level) {
		level.object.traverse(obj => {
			if (obj.material === undefined) return;
			const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
			const out = [];
			for (const m of mats) out.push(installDitherLODPatch(m, level.uniform));
			if (Array.isArray(obj.material)) obj.material = out;
			else obj.material = out[0];
		});
	}

	_boundary(i) {
		const lv = this.levels[i];
		if (this.metric === 'distance') return lv.threshold;
		const cam = this.camera;
		const ratio = Math.max(1e-6, lv.threshold);
		if (cam?.isOrthographicCamera) return this.radius * cam.zoom / ratio;
		if (cam === null || cam.isPerspectiveCamera !== true) return lv.threshold;
		const tanHalf = Math.tan(cam.fov * 0.5 * Math.PI / 180);
		return this.radius * cam.zoom / (ratio * tanHalf);
	}

	update(dt = 1 / 60) {
		const levels = this.levels;
		const cam = this.camera;
		if (cam === null || levels.length === 0) return this;
		if (!(dt > 0)) dt = 1 / 60;
		this.updateMatrixWorld(true);
		cam.updateMatrixWorld();
		_lodV1.setFromMatrixPosition(this.matrixWorld);
		cam.getWorldPosition(_lodV2);
		// В ортопроекции экранный размер зависит от высоты окна, не от расстояния.
		const dist = this.metric === 'screen' && cam.isOrthographicCamera
			? Math.abs(cam.top - cam.bottom) * 0.5 : _lodV1.distanceTo(_lodV2);

		let idx = this._current;
		const hUp = 1 + this.hysteresis;
		const hDown = 1 - this.hysteresis;
		while (idx < levels.length - 1 && dist > this._boundary(idx + 1) * hUp) idx++;
		while (idx > 0 && dist < this._boundary(idx) * hDown) idx--;
		this._current = idx;

		const dithered = this.dither === true && this.ditherTime > 0;
		const tr = this._transition;

		if (tr !== null && (dithered === false || tr.to !== idx)) {
			levels[tr.to].object.visible = false;
			levels[tr.to].uniform.value = 1;
			if (tr.from !== this._shown) {
				levels[tr.from].object.visible = false;
				levels[tr.from].uniform.value = 1;
			}
			this._transition = null;
		}

		if (dithered === false) {
			if (idx !== this._shown) {
				levels[this._shown].object.visible = false;
				levels[this._shown].uniform.value = 1;
				levels[idx].object.visible = true;
				levels[idx].uniform.value = 1;
				this._shown = idx;
			}
			return this;
		}

		if (this._transition === null) {
			if (idx !== this._shown) {
				this._transition = { from: this._shown, to: idx, t: 0 };
				levels[this._shown].object.visible = true;
				levels[this._shown].uniform.value = 1;
				levels[idx].object.visible = true;
				levels[idx].uniform.value = 0;
			} else {
				levels[idx].object.visible = true;
				levels[idx].uniform.value = 1;
			}
			return this;
		}

		const cur = this._transition;
		cur.t += dt;
		const p = Math.min(1, cur.t / Math.max(1e-4, this.ditherTime));
		levels[cur.from].uniform.value = 1 - p;
		levels[cur.to].uniform.value = p;
		if (p >= 1) {
			levels[cur.from].object.visible = false;
			levels[cur.from].uniform.value = 1;
			levels[cur.to].uniform.value = 1;
			this._shown = cur.to;
			this._transition = null;
		}
		return this;
	}

	forceLevel(i) {
		if (i < 0 || i >= this.levels.length) return this;
		for (let k = 0; k < this.levels.length; k++) {
			this.levels[k].object.visible = k === i;
			this.levels[k].uniform.value = 1;
		}
		this._current = i;
		this._shown = i;
		this._transition = null;
		return this;
	}

	dispose() {
		for (const lv of this.levels) {
			lv.object.visible = true;
			lv.uniform.value = 1;
			this.remove(lv.object);
		}
		this.levels.length = 0;
		this._transition = null;
		this._current = 0;
		this._shown = 0;
		return this;
	}

	/**
	 * Радиус для screen-метрики: наименьшая сфера, накрывающая все уровни.
	 *
	 * ИСПРАВЛЕНО (N7): раньше брался максимум радиусов сфер детей БЕЗ учёта их
	 * смещения от начала группы — для модели, чья геометрия offset'нута
	 * (типичный экспорт из DCC: pivot в углу меша), радиус занижался в разы,
	 * screen-порог срабатывал рано и детальная модель переключалась на LOD0
	 * ещё вблизи. Теперь считается `dist(центр группы → центр сферы) + radius`.
	 *
	 * Мировой масштаб группы не учитывается — задавайте `radius` опцией,
	 * если уровни масштабируются по-разному.
	 *
	 * @returns {number} Новый this.radius.
	 */
	computeRadius() {
		this.updateWorldMatrix(true, true);
		_lodV1.setFromMatrixPosition(this.matrixWorld);
		let r = 0;
		for (const lv of this.levels) {
			lv.object.updateWorldMatrix(true, true);
			lv.object.traverse(obj => {
				const g = obj.geometry;
				if (g === undefined || g === null) return;
				if (g.boundingSphere === null) g.computeBoundingSphere();
				if (g.boundingSphere === null) return;
				_lodSphere.copy(g.boundingSphere).applyMatrix4(obj.matrixWorld);
				r = Math.max(r, _lodV1.distanceTo(_lodSphere.center) + _lodSphere.radius);
			});
		}
		this.radius = r > 0 ? r : 1;
		return this.radius;
	}
};

const _scBox = new THREE.Box3();
const _scFrustum = new THREE.Frustum();
const _scMat = new THREE.Matrix4();

const _scSpherePool = [];
function _scScratch(depth) {
	let s = _scSpherePool[depth];
	if (s === undefined) { s = new THREE.Sphere(); _scSpherePool[depth] = s; }
	return s;
}
const _scBvhSphere = new THREE.Sphere();

/**
 * Мировая bounding-сфера объекта.
 *
 * Приоритет источника: `object.boundingSphere` у InstancedMesh/CullGroup
 * («живая» сфера батчера) → `geometry.boundingSphere` → union сфер детей
 * (рекурсивно, для Group без геометрии) → `Box3.setFromObject()`.
 *
 * @param {THREE.Object3D} object - Объект (мировые матрицы должны быть свежими).
 * @param {THREE.Sphere} out - Куда писать результат.
 * @param {number} [depth=0] - Внутреннее: уровень рекурсии (индекс скретча).
 * @returns {THREE.Sphere|null} `out`, либо `null`, если границ нет вовсе.
 */
function computeWorldSphere(object, out, depth = 0) {
	if (object.boundingSphere !== undefined && object.boundingSphere !== null &&
		(object.isInstancedMesh === true || object.isCullGroup === true)) {
		return out.copy(object.boundingSphere).applyMatrix4(object.matrixWorld);
	}
	if (object.geometry !== undefined && object.geometry !== null) {
		const g = object.geometry;
		if (g.boundingSphere === null) g.computeBoundingSphere();
		if (g.boundingSphere !== null) return out.copy(g.boundingSphere).applyMatrix4(object.matrixWorld);
	}
	const children = object.children;
	if (children.length > 0) {
		const scratch = _scScratch(depth);
		let found = false;
		for (let i = 0; i < children.length; i++) {
			const child = children[i];
			child.updateWorldMatrix(false, true);
			if (computeWorldSphere(child, scratch, depth + 1) !== null) {
				if (!found) { out.copy(scratch); found = true; }
				else out.union(scratch);
			}
		}
		if (found) return out;
	}
	_scBox.setFromObject(object);
	if (_scBox.isEmpty()) return null;
	return _scBox.getBoundingSphere(out);
}

const CullBVH = class {
	constructor() {
		this.items = [];
		this.cx = null; this.cy = null; this.cz = null; this.cr = null;
		this.left = null; this.right = null;
		this.start = null; this.count = null;
		this.nodeCount = 0;
	}

	build(items) {
		this.items = items;
		const n = items.length;
		const cap = Math.max(4, 2 * n + 2);
		this.cx = new Float32Array(cap); this.cy = new Float32Array(cap);
		this.cz = new Float32Array(cap); this.cr = new Float32Array(cap);
		this.left = new Int32Array(cap).fill(-1); this.right = new Int32Array(cap).fill(-1);
		this.start = new Int32Array(cap); this.count = new Int32Array(cap);
		this.nodeCount = 0;
		if (n > 0) this._buildNode(0, n);
		return this;
	}

	_buildNode(from, to) {
		const node = this.nodeCount++;
		if (this.nodeCount >= this.cx.length) return node;
		let minX = Infinity, minY = Infinity, minZ = Infinity;
		let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
		for (let i = from; i < to; i++) {
			const s = this.items[i].sphere;
			const c = s.center, r = s.radius;
			if (c.x - r < minX) minX = c.x - r;
			if (c.y - r < minY) minY = c.y - r;
			if (c.z - r < minZ) minZ = c.z - r;
			if (c.x + r > maxX) maxX = c.x + r;
			if (c.y + r > maxY) maxY = c.y + r;
			if (c.z + r > maxZ) maxZ = c.z + r;
		}
		const x = (minX + maxX) * 0.5, y = (minY + maxY) * 0.5, z = (minZ + maxZ) * 0.5;
		this.cx[node] = x;
		this.cy[node] = y;
		this.cz[node] = z;
		// Float32-центр узла может сдвинуться дальше радиуса маленького объекта.
		// Покрываем и сдвиг, и округление радиуса. В листьях сферы остаются double.
		const drift = Math.abs(x - this.cx[node]) + Math.abs(y - this.cy[node]) + Math.abs(z - this.cz[node]);
		const radius = 0.5 * Math.sqrt((maxX - minX) ** 2 + (maxY - minY) ** 2 + (maxZ - minZ) ** 2);
		this.cr[node] = (radius + drift) * (1 + 2 ** -23);
		const n = to - from;
		if (n <= 2) {
			this.left[node] = -1; this.right[node] = -1;
			this.start[node] = from; this.count[node] = n;
			return node;
		}
		const ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
		let axis, pivot;
		if (ex >= ey && ex >= ez) { axis = 0; pivot = (minX + maxX) * 0.5; }
		else if (ey >= ez) { axis = 1; pivot = (minY + maxY) * 0.5; }
		else { axis = 2; pivot = (minZ + maxZ) * 0.5; }
		let lo = from, hi = to - 1;
		while (lo <= hi) {
			const c = this.items[lo].sphere.center;
			const v = axis === 0 ? c.x : axis === 1 ? c.y : c.z;
			if (v < pivot) { lo++; }
			else {
				const t = this.items[lo]; this.items[lo] = this.items[hi]; this.items[hi] = t;
				hi--;
			}
		}
		if (lo === from || lo === to) {
			this.left[node] = -1; this.right[node] = -1;
			this.start[node] = from; this.count[node] = n;
			return node;
		}
		this.start[node] = from; this.count[node] = n;
		this.left[node] = this._buildNode(from, lo);
		this.right[node] = this._buildNode(lo, to);
		return node;
	}

	_growStack(need) {
		let st = this._stack;
		if (st === undefined) { st = this._stack = new Int32Array(256); }
		if (st.length >= need) return st;
		let n = st.length;
		while (n < need) n *= 2;
		const next = new Int32Array(n);
		next.set(st.subarray(0, Math.min(st.length, need)));
		this._stack = next;
		return next;
	}

	query(frustum, out) {
		if (this.nodeCount === 0) return out;
		let stack = this._growStack(2);
		let sp = 0;
		stack[sp++] = 0;
		const sphere = _scBvhSphere;
		while (sp > 0) {
			const node = stack[--sp];
			sphere.center.set(this.cx[node], this.cy[node], this.cz[node]);
			sphere.radius = this.cr[node];
			if (!frustum.intersectsSphere(sphere)) continue;
			if (this.left[node] === -1) {
				const st = this.start[node], c = this.count[node];
				for (let i = st; i < st + c; i++) {
					const item = this.items[i];
					if (frustum.intersectsSphere(item.sphere)) out.push(item.ref);
				}
			} else {
				if (sp + 2 > stack.length) stack = this._growStack(sp + 2);
				stack[sp++] = this.left[node];
				stack[sp++] = this.right[node];
			}
		}
		return out;
	}

	clear() {
		this.items = [];
		this.cx = null; this.cy = null; this.cz = null; this.cr = null;
		this.left = null; this.right = null;
		this.start = null; this.count = null;
		this.nodeCount = 0;
		return this;
	}
};

const SceneCuller = class extends THREE.EventDispatcher {
	constructor(options = {}) {
		super();
		this.camera = options.camera || null;
		this.enabled = options.enabled !== false;
		this.nodes = [];
		this._dynamic = [];
		this._bvh = new CullBVH();
		this._bvhDirty = true;
		this._visibleBuf = [];
		this._frame = 0;
		this.stats = { total: 0, visible: 0, culled: 0, ms: 0 };
	}

	add(object, options = {}) {
		if (object === undefined || object === null || object.isObject3D !== true) {
			if (object !== undefined && object !== null) {
				console.warn('ThreeForge: SceneCuller.add — ожидался THREE.Object3D, получено: ' + typeof object);
			}
			return null;
		}
		const node = {
			object,
			sphere: new THREE.Sphere(new THREE.Vector3(), 0),
			dynamic: options.dynamic === true,
			culled: false,
			userVisible: true,
			mark: -1
		};
		object.updateWorldMatrix(true, true);
		if (computeWorldSphere(object, node.sphere) === null) node.sphere.radius = Infinity;
		this.nodes.push(node);
		if (node.dynamic) this._dynamic.push(node);
		this._bvhDirty = true;
		return node;
	}

	remove(object) {
		const i = this.nodes.findIndex(n => n.object === object);
		if (i === -1) return this;
		const node = this.nodes[i];
		if (node.culled) { node.object.visible = node.userVisible; node.culled = false; }
		this.nodes.splice(i, 1);
		const d = this._dynamic.indexOf(node);
		if (d !== -1) this._dynamic.splice(d, 1);
		this._bvhDirty = true;
		return this;
	}

	refresh(object = null) {
		const list = object === null ? this.nodes : this.nodes.filter(n => n.object === object);
		for (const n of list) {
			n.object.updateWorldMatrix(true, true);
			if (computeWorldSphere(n.object, n.sphere) === null) n.sphere.radius = Infinity;
		}
		this._bvhDirty = true;
		return this;
	}

	/**
	 * Вернуть видимость всем отсечённым объектам (то, что было скрыто самим
	 * куллером; пользовательские `visible = false` не трогаем — для каждого
	 * узла запомнен `userVisible`).
	 * @returns {this}
	 */
	restoreAll() {
		for (let i = 0; i < this.nodes.length; i++) {
			const n = this.nodes[i];
			if (n.culled) { n.object.visible = n.userVisible; n.culled = false; }
			n.mark = -1;
		}
		this.stats.visible = this.nodes.length;
		this.stats.culled = 0;
		return this;
	}

	update() {
		if (!this.enabled || this.camera === null) return this.restoreAll();
		const t0 = _tfNow();
		const camera = this.camera;
		camera.updateMatrixWorld();
		camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
		_scMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
		_scFrustum.setFromProjectionMatrix(_scMat);

		for (let i = 0; i < this._dynamic.length; i++) {
			const n = this._dynamic[i];
			n.object.updateWorldMatrix(true, false);
			computeWorldSphere(n.object, n.sphere);
		}
		if (this._bvhDirty) {
			const items = [];
			for (let i = 0; i < this.nodes.length; i++) {
				const n = this.nodes[i];
				if (!n.dynamic) items.push({ sphere: n.sphere, ref: n });
			}
			this._bvh.build(items);
			this._bvhDirty = false;
		}

		this._frame++;
		const frame = this._frame;
		const buf = this._visibleBuf;
		buf.length = 0;
		this._bvh.query(_scFrustum, buf);
		for (let i = 0; i < buf.length; i++) buf[i].mark = frame;
		for (let i = 0; i < this._dynamic.length; i++) {
			const n = this._dynamic[i];
			if (n.sphere.radius === Infinity || _scFrustum.intersectsSphere(n.sphere)) n.mark = frame;
		}
		let visible = 0, culled = 0;
		for (let i = 0; i < this.nodes.length; i++) {
			const n = this.nodes[i];
			const vis = n.mark === frame;
			if (vis) {
				visible++;
				if (n.culled) { n.object.visible = n.userVisible; n.culled = false; }
			} else {
				culled++;
				if (!n.culled) { n.userVisible = n.object.visible; n.object.visible = false; n.culled = true; }
			}
		}
		const s = this.stats;
		s.total = this.nodes.length; s.visible = visible; s.culled = culled;
		s.ms = _tfNow() - t0;
		return this;
	}

	dispose() {
		this.restoreAll();
		this.nodes.length = 0;
		this._dynamic.length = 0;
		this._visibleBuf.length = 0;
		this._bvh.clear();
	}
};

const _ocV = new THREE.Vector3();
const _ocFrustum = new THREE.Frustum();
const _ocPV = new THREE.Matrix4();
const _ocCorners = [];
for (let i = 0; i < 8; i++) _ocCorners.push(new THREE.Vector3());

const OcclusionCuller = class extends THREE.EventDispatcher {
	constructor(options = {}) {
		super();
		this.camera = options.camera || null;
		this.gridWidth = options.gridWidth !== undefined ? options.gridWidth : 128;
		this.gridHeight = options.gridHeight !== undefined ? options.gridHeight : 72;
		this.hysteresis = options.hysteresis !== undefined ? options.hysteresis : 3;
		this.bias = options.bias !== undefined ? options.bias : 0.1;
		this.enabled = options.enabled !== false;
		this.depthGrid = new Float32Array(this.gridWidth * this.gridHeight);
		this.occluders = [];
		this.occludees = [];
		this.stats = { occluded: 0, visible: 0, tested: 0, ms: 0, cellsFilled: 0 };
	}

	addOccluder(source, options = {}) {
		if (source === undefined || source === null ||
			(source.isBox3 !== true && source.isObject3D !== true)) {
			if (source !== undefined && source !== null) {
				console.warn('ThreeForge: OcclusionCuller.addOccluder — ожидался Box3 или Object3D, получено: ' + typeof source);
			}
			return null;
		}
		const entry = { source, box: new THREE.Box3(), dynamic: options.dynamic === true };
		this._refreshOccluder(entry);
		this.occluders.push(entry);
		return entry;
	}

	removeOccluder(entry) {
		const i = this.occluders.indexOf(entry);
		if (i !== -1) this.occluders.splice(i, 1);
		return this;
	}

	addOccludee(object, options = {}) {
		if (object === undefined || object === null || object.isObject3D !== true) {
			if (object !== undefined && object !== null) {
				console.warn('ThreeForge: OcclusionCuller.addOccludee — ожидался THREE.Object3D, получено: ' + typeof object);
			}
			return null;
		}
		const node = {
			object,
			sphere: new THREE.Sphere(new THREE.Vector3(), 0),
			dynamic: options.dynamic === true,
			hiddenFrames: 0,
			culled: false,
			userVisible: true
		};
		object.updateWorldMatrix(true, true);
		if (options.sphere !== undefined && options.sphere !== null) {
			node.sphere.copy(options.sphere);
		} else if (computeWorldSphere(object, node.sphere) === null) {
			node.sphere.radius = Infinity;
		}
		this.occludees.push(node);
		return node;
	}

	removeOccludee(object) {
		const i = this.occludees.findIndex(n => n.object === object);
		if (i === -1) return this;
		const node = this.occludees[i];
		if (node.culled) { node.object.visible = node.userVisible; node.culled = false; }
		this.occludees.splice(i, 1);
		return this;
	}

	_refreshOccluder(entry) {
		const src = entry.source;
		if (src.isBox3 === true) entry.box.copy(src);
		else {
			src.updateWorldMatrix(true, true);
			entry.box.setFromObject(src);
		}
	}

	/** Вернуть видимость всем скрытым окклюдии (см. SceneCuller.restoreAll). */
	restoreAll() {
		for (let i = 0; i < this.occludees.length; i++) this._showOccludee(this.occludees[i]);
		this.stats.occluded = 0;
		return this;
	}

	update() {
		if (!this.enabled || this.camera === null) return this.restoreAll();
		const t0 = _tfNow();
		const camera = this.camera;
		camera.updateMatrixWorld();
		camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
		_ocPV.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
		_ocFrustum.setFromProjectionMatrix(_ocPV);
		const view = camera.matrixWorldInverse;
		const proj = camera.projectionMatrix;
		const near = camera.near;
		const W = this.gridWidth, H = this.gridHeight;
		const grid = this.depthGrid;
		grid.fill(Infinity);

		let cellsFilled = 0;
		for (let oi = 0; oi < this.occluders.length; oi++) {
			const occ = this.occluders[oi];
			if (occ.dynamic) this._refreshOccluder(occ);
			const box = occ.box;
			if (box.isEmpty()) continue;
			if (!_ocFrustum.intersectsBox(box)) continue;
			let minVZ = Infinity;
			let nearCross = false;
			let minNX = Infinity, maxNX = -Infinity, minNY = Infinity, maxNY = -Infinity;
			let ci = 0;
			for (let sx = 0; sx < 2; sx++)
				for (let sy = 0; sy < 2; sy++)
					for (let sz = 0; sz < 2; sz++) {
						const c = _ocCorners[ci++];
						c.set(sx ? box.max.x : box.min.x, sy ? box.max.y : box.min.y, sz ? box.max.z : box.min.z);
						c.applyMatrix4(view);
						const vz = -c.z;
						if (vz < near * 0.9) { nearCross = true; }
						if (vz < minVZ) minVZ = vz;
						c.applyMatrix4(proj);
						const nx = c.x, ny = c.y;
						if (nx < minNX) minNX = nx;
						if (nx > maxNX) maxNX = nx;
						if (ny < minNY) minNY = ny;
						if (ny > maxNY) maxNY = ny;
					}
			if (nearCross || minVZ === Infinity || !Number.isFinite(minNX)) continue;
			if (maxNX < -1 || minNX > 1 || maxNY < -1 || minNY > 1) continue;
			let x0 = Math.floor((minNX * 0.5 + 0.5) * W), x1 = Math.floor((maxNX * 0.5 + 0.5) * W);
			let y0 = Math.floor((minNY * 0.5 + 0.5) * H), y1 = Math.floor((maxNY * 0.5 + 0.5) * H);
			if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0;
			if (x1 > W - 1) x1 = W - 1; if (y1 > H - 1) y1 = H - 1;
			for (let gy = y0; gy <= y1; gy++) {
				const row = gy * W;
				for (let gx = x0; gx <= x1; gx++) {
					const idx = row + gx;
					if (minVZ < grid[idx]) { grid[idx] = minVZ; cellsFilled++; }
				}
			}
		}

		let occluded = 0, visible = 0, tested = 0;
		for (let i = 0; i < this.occludees.length; i++) {
			const node = this.occludees[i];
			const obj = node.object;
			if (node.dynamic) {
				obj.updateWorldMatrix(true, true);
				computeWorldSphere(obj, node.sphere);
			}
			const sph = node.sphere;
			if (sph.radius === Infinity) { this._showOccludee(node); visible++; continue; }
			if (!obj.visible && !node.culled) continue;
			if (!_ocFrustum.intersectsSphere(sph)) { this._showOccludee(node); continue; }
			tested++;
			_ocV.copy(sph.center).applyMatrix4(view);
			const cvz = -_ocV.z;
			const zNearObj = cvz - sph.radius;
			let isVisible = true;
			if (cvz - sph.radius < near || cvz <= 1e-4) {
				isVisible = true;
			} else {
				_ocV.copy(sph.center).applyMatrix4(_ocPV);
				const ndcX = _ocV.x, ndcY = _ocV.y;
				if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) {
					isVisible = true;
				} else {
					const e = proj.elements;
					const rNx = sph.radius * e[0] / cvz;
					const rNy = sph.radius * e[5] / cvz;
					let x0 = Math.floor(((ndcX - rNx) * 0.5 + 0.5) * W);
					let x1 = Math.floor(((ndcX + rNx) * 0.5 + 0.5) * W);
					let y0 = Math.floor(((ndcY - rNy) * 0.5 + 0.5) * H);
					let y1 = Math.floor(((ndcY + rNy) * 0.5 + 0.5) * H);
					if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0;
					if (x1 > W - 1) x1 = W - 1; if (y1 > H - 1) y1 = H - 1;
					isVisible = false;
					const zTest = zNearObj + this.bias;
					outer:
					for (let gy = y0; gy <= y1; gy++) {
						const row = gy * W;
						for (let gx = x0; gx <= x1; gx++) {
							if (grid[row + gx] > zTest) { isVisible = true; break outer; }
						}
					}
				}
			}
			if (isVisible) {
				node.hiddenFrames = 0;
				this._showOccludee(node);
				visible++;
			} else {
				node.hiddenFrames++;
				if (node.hiddenFrames >= this.hysteresis && !node.culled) {
					node.userVisible = obj.visible;
					obj.visible = false;
					node.culled = true;
				}
				if (node.culled) occluded++;
			}
		}
		const s = this.stats;
		s.occluded = occluded; s.visible = visible; s.tested = tested;
		s.cellsFilled = cellsFilled;
		s.ms = _tfNow() - t0;
		return this;
	}

	/**
	 * Сменить разрешение сетки глубин (по умолчанию 128×72).
	 * ДОБАВЛЕНО: раньше gridWidth/gridHeight можно было задать только в
	 * конструкторе, а depthGrid оставался старого размера — подстройка
	 * качества под устройство была невозможна без пересоздания culler'а.
	 * @param {number} w
	 * @param {number} h
	 * @returns {this}
	 */
	setGridSize(w, h) {
		w = Math.max(4, w | 0);
		h = Math.max(4, h | 0);
		if (w === this.gridWidth && h === this.gridHeight) return this;
		this.gridWidth = w;
		this.gridHeight = h;
		this.depthGrid = new Float32Array(w * h);
		return this;
	}

	_showOccludee(node) {
		node.hiddenFrames = 0;
		if (node.culled) {
			node.object.visible = node.userVisible;
			node.culled = false;
		}
	}

	getDepthGrid(out = null) {
		const dst = out !== null && out.length === this.depthGrid.length ? out : new Float32Array(this.depthGrid.length);
		const cam = this.camera;
		const far = cam !== null ? cam.far : 1000;
		for (let i = 0; i < dst.length; i++) {
			const d = this.depthGrid[i];
			dst[i] = d === Infinity ? 1 : Math.min(1, d / far);
		}
		return dst;
	}

	dispose() {
		this.restoreAll();
		this.occluders.length = 0;
		this.occludees.length = 0;
	}
};

const _bvhE1 = new THREE.Vector3();
const _bvhE2 = new THREE.Vector3();

const MeshBVH = class {
	constructor(geometry, options = {}) {
		const pos = geometry.attributes !== undefined ? geometry.attributes.position : null;
		if (pos === undefined || pos === null) throw new Error('MeshBVH: geometry без position-атрибута');
		if (pos.isInterleavedBufferAttribute === true) throw new Error('MeshBVH: interleaved position не поддерживается');
		this.geometry = geometry;
		this.indexed = geometry.index !== null;
		this.triCount = Math.floor((this.indexed ? geometry.index.count : pos.count) / 3);
		this.empty = this.triCount <= 0;
		this.leafSize = Math.max(1, options.leafSize !== undefined ? options.leafSize | 0 : 6);
		const n = this.triCount;
		this.order = new Uint32Array(n);
		for (let i = 0; i < n; i++) this.order[i] = i;
		this.centroids = new Float32Array(n * 3);
		const pa = pos.array;
		const ia = this.indexed ? geometry.index.array : null;
		for (let t = 0; t < n; t++) {
			const i0 = ia !== null ? ia[t * 3] : t * 3;
			const i1 = ia !== null ? ia[t * 3 + 1] : t * 3 + 1;
			const i2 = ia !== null ? ia[t * 3 + 2] : t * 3 + 2;
			this.centroids[t * 3] = (pa[i0 * 3] + pa[i1 * 3] + pa[i2 * 3]) / 3;
			this.centroids[t * 3 + 1] = (pa[i0 * 3 + 1] + pa[i1 * 3 + 1] + pa[i2 * 3 + 1]) / 3;
			this.centroids[t * 3 + 2] = (pa[i0 * 3 + 2] + pa[i1 * 3 + 2] + pa[i2 * 3 + 2]) / 3;
		}
		const cap = Math.max(8, 4 * Math.ceil(n / this.leafSize) + 16);
		this.boxMin = new Float32Array(cap * 3);
		this.boxMax = new Float32Array(cap * 3);
		this.left = new Int32Array(cap).fill(-1);
		this.right = new Int32Array(cap).fill(-1);
		this.start = new Int32Array(cap);
		this.count = new Int32Array(cap);
		this.nodeCount = 0;
		this._stack = new Int32Array(128);
		if (n > 0) this._build(0, n);
	}

	_growStack(need) {
		let st = this._stack;
		if (st.length >= need) return st;
		let n = st.length;
		while (n < need) n *= 2;
		const next = new Int32Array(n);
		next.set(st.subarray(0, Math.min(st.length, need)));
		this._stack = next;
		return next;
	}

	_triBox(t, minOut, maxOut) {
		const pos = this.geometry.attributes.position.array;
		const ia = this.indexed ? this.geometry.index.array : null;
		const tri = this.order[t];
		const i0 = (ia !== null ? ia[tri * 3] : tri * 3) * 3;
		const i1 = (ia !== null ? ia[tri * 3 + 1] : tri * 3 + 1) * 3;
		const i2 = (ia !== null ? ia[tri * 3 + 2] : tri * 3 + 2) * 3;
		minOut[0] = Math.min(pos[i0], pos[i1], pos[i2]);
		minOut[1] = Math.min(pos[i0 + 1], pos[i1 + 1], pos[i2 + 1]);
		minOut[2] = Math.min(pos[i0 + 2], pos[i1 + 2], pos[i2 + 2]);
		maxOut[0] = Math.max(pos[i0], pos[i1], pos[i2]);
		maxOut[1] = Math.max(pos[i0 + 1], pos[i1 + 1], pos[i2 + 1]);
		maxOut[2] = Math.max(pos[i0 + 2], pos[i1 + 2], pos[i2 + 2]);
	}

	_build(from, to) {
		const node = this.nodeCount++;
		const n3 = node * 3;
		const mn = this._bmn !== undefined ? this._bmn : (this._bmn = [0, 0, 0]);
		const mx = this._bmx !== undefined ? this._bmx : (this._bmx = [0, 0, 0]);
		this.boxMin[n3] = Infinity; this.boxMin[n3 + 1] = Infinity; this.boxMin[n3 + 2] = Infinity;
		this.boxMax[n3] = -Infinity; this.boxMax[n3 + 1] = -Infinity; this.boxMax[n3 + 2] = -Infinity;
		for (let t = from; t < to; t++) {
			this._triBox(t, mn, mx);
			if (mn[0] < this.boxMin[n3]) this.boxMin[n3] = mn[0];
			if (mn[1] < this.boxMin[n3 + 1]) this.boxMin[n3 + 1] = mn[1];
			if (mn[2] < this.boxMin[n3 + 2]) this.boxMin[n3 + 2] = mn[2];
			if (mx[0] > this.boxMax[n3]) this.boxMax[n3] = mx[0];
			if (mx[1] > this.boxMax[n3 + 1]) this.boxMax[n3 + 1] = mx[1];
			if (mx[2] > this.boxMax[n3 + 2]) this.boxMax[n3 + 2] = mx[2];
		}
		this.start[node] = from;
		this.count[node] = to - from;
		const n = to - from;
		if (n <= this.leafSize || this.nodeCount + 2 >= this.left.length) {
			this.left[node] = -1;
			this.right[node] = -1;
			return node;
		}
		let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
		let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
		const c = this.centroids;
		for (let t = from; t < to; t++) {
			const tri = this.order[t];
			const x = c[tri * 3], y = c[tri * 3 + 1], z = c[tri * 3 + 2];
			if (x < cMinX) cMinX = x; if (x > cMaxX) cMaxX = x;
			if (y < cMinY) cMinY = y; if (y > cMaxY) cMaxY = y;
			if (z < cMinZ) cMinZ = z; if (z > cMaxZ) cMaxZ = z;
		}
		const ex = cMaxX - cMinX, ey = cMaxY - cMinY, ez = cMaxZ - cMinZ;
		let axis, cMin, cMax;
		if (ex >= ey && ex >= ez) { axis = 0; cMin = cMinX; cMax = cMaxX; }
		else if (ey >= ez) { axis = 1; cMin = cMinY; cMax = cMaxY; }
		else { axis = 2; cMin = cMinZ; cMax = cMaxZ; }
		const extent = cMax - cMin;
		if (extent <= 1e-9) {
			this.left[node] = -1;
			this.right[node] = -1;
			return node;
		}
		const NB = 12;
		const bCount = this._bCount !== undefined ? this._bCount : (this._bCount = new Int32Array(NB));
		bCount.fill(0);
		const invExt = NB / extent;
		for (let t = from; t < to; t++) {
			const tri = this.order[t];
			let b = ((c[tri * 3 + axis] - cMin) * invExt) | 0;
			if (b >= NB) b = NB - 1;
			if (b < 0) b = 0;
			bCount[b]++;
		}
		const half = n * 0.5;
		let splitBucket = -1, acc = 0, bestDiff = Infinity;
		for (let b = 0; b < NB - 1; b++) {
			acc += bCount[b];
			if (acc === 0 || acc === n) continue;
			const diff = Math.abs(acc - half);
			if (diff < bestDiff) { bestDiff = diff; splitBucket = b; }
		}
		if (splitBucket === -1) {
			this.left[node] = -1;
			this.right[node] = -1;
			return node;
		}
		let lo = from, hi = to - 1;
		while (lo <= hi) {
			const tri = this.order[lo];
			let b = ((c[tri * 3 + axis] - cMin) * invExt) | 0;
			if (b >= NB) b = NB - 1;
			if (b < 0) b = 0;
			if (b <= splitBucket) lo++;
			else {
				this.order[lo] = this.order[hi];
				this.order[hi] = tri;
				hi--;
			}
		}
		if (lo === from || lo === to) {
			this.left[node] = -1;
			this.right[node] = -1;
			return node;
		}
		this.left[node] = this._build(from, lo);
		this.right[node] = this._build(lo, to);
		return node;
	}

	_rayBox(ox, oy, oz, dx, dy, dz, node, best) {
		const n3 = node * 3;
		let tmin = 0, tmax = best;
		let invD = 1 / dx;
		let t1 = (this.boxMin[n3] - ox) * invD;
		let t2 = (this.boxMax[n3] - ox) * invD;
		if (invD < 0) { const tt = t1; t1 = t2; t2 = tt; }
		if (t1 > tmin) tmin = t1;
		if (t2 < tmax) tmax = t2;
		if (tmin > tmax) return -1;
		invD = 1 / dy;
		t1 = (this.boxMin[n3 + 1] - oy) * invD;
		t2 = (this.boxMax[n3 + 1] - oy) * invD;
		if (invD < 0) { const tt = t1; t1 = t2; t2 = tt; }
		if (t1 > tmin) tmin = t1;
		if (t2 < tmax) tmax = t2;
		if (tmin > tmax) return -1;
		invD = 1 / dz;
		t1 = (this.boxMin[n3 + 2] - oz) * invD;
		t2 = (this.boxMax[n3 + 2] - oz) * invD;
		if (invD < 0) { const tt = t1; t1 = t2; t2 = tt; }
		if (t1 > tmin) tmin = t1;
		if (t2 < tmax) tmax = t2;
		if (tmin > tmax) return -1;
		return tmin;
	}

	raycast(origin, direction, maxDistance = Infinity) {
		const ox = origin.x, oy = origin.y, oz = origin.z;
		const dx = direction.x, dy = direction.y, dz = direction.z;
		if (dx === 0 && dy === 0 && dz === 0) return null;
		if (this.empty === true || this.nodeCount === 0) return null;
		let best = maxDistance;
		let bestFace = -1, bestU = 0, bestV = 0;
		let stack = this._stack;
		let sp = 0;
		stack[sp++] = 0;
		const pos = this.geometry.attributes.position.array;
		const ia = this.indexed ? this.geometry.index.array : null;
		while (sp > 0) {
			const node = stack[--sp];
			const tEntry = this._rayBox(ox, oy, oz, dx, dy, dz, node, best);
			if (tEntry < 0) continue;
			if (this.left[node] === -1) {
				const s = this.start[node], cnt = this.count[node];
				for (let t = s; t < s + cnt; t++) {
					const tri = this.order[t];
					const a = (ia !== null ? ia[tri * 3] : tri * 3) * 3;
					const b = (ia !== null ? ia[tri * 3 + 1] : tri * 3 + 1) * 3;
					const cc = (ia !== null ? ia[tri * 3 + 2] : tri * 3 + 2) * 3;
					const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
					const e2x = pos[cc] - pos[a], e2y = pos[cc + 1] - pos[a + 1], e2z = pos[cc + 2] - pos[a + 2];
					const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
					const det = e1x * px + e1y * py + e1z * pz;
					if (det > -1e-10 && det < 1e-10) continue;
					const invDet = 1 / det;
					const sx = ox - pos[a], sy = oy - pos[a + 1], sz = oz - pos[a + 2];
					const u = (sx * px + sy * py + sz * pz) * invDet;
					if (u < 0 || u > 1) continue;
					const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
					const v = (dx * qx + dy * qy + dz * qz) * invDet;
					if (v < 0 || u + v > 1) continue;
					const tt = (e2x * qx + e2y * qy + e2z * qz) * invDet;
					if (tt > 1e-6 && tt < best) {
						best = tt; bestFace = tri; bestU = u; bestV = v;
					}
				}
			} else {
				const l = this.left[node], r = this.right[node];
				const tl = this._rayBox(ox, oy, oz, dx, dy, dz, l, best);
				const tr = this._rayBox(ox, oy, oz, dx, dy, dz, r, best);
				if (sp + 2 > stack.length) stack = this._growStack(sp + 2);
				if (tl >= 0 && tr >= 0) {
					if (tl <= tr) { stack[sp++] = r; stack[sp++] = l; }
					else { stack[sp++] = l; stack[sp++] = r; }
				} else if (tl >= 0) {
					stack[sp++] = l;
				} else if (tr >= 0) {
					stack[sp++] = r;
				}
			}
		}
		if (bestFace === -1) return null;
		return { distance: best, faceIndex: bestFace, u: bestU, v: bestV, point: null, normal: null };
	}

	resolveHit(hit, wantNormal = true) {
		if (hit === null) return null;
		const pos = this.geometry.attributes.position.array;
		const ia = this.indexed ? this.geometry.index.array : null;
		const tri = hit.faceIndex;
		const a = (ia !== null ? ia[tri * 3] : tri * 3) * 3;
		const b = (ia !== null ? ia[tri * 3 + 1] : tri * 3 + 1) * 3;
		const cc = (ia !== null ? ia[tri * 3 + 2] : tri * 3 + 2) * 3;
		const w0 = 1 - hit.u - hit.v;
		if (hit.point === null) hit.point = new THREE.Vector3();
		hit.point.set(
			pos[a] * w0 + pos[b] * hit.u + pos[cc] * hit.v,
			pos[a + 1] * w0 + pos[b + 1] * hit.u + pos[cc + 1] * hit.v,
			pos[a + 2] * w0 + pos[b + 2] * hit.u + pos[cc + 2] * hit.v
		);
		if (wantNormal) {
			_bvhE1.set(pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
			_bvhE2.set(pos[cc] - pos[a], pos[cc + 1] - pos[a + 1], pos[cc + 2] - pos[a + 2]);
			if (hit.normal === null) hit.normal = new THREE.Vector3();
			hit.normal.crossVectors(_bvhE1, _bvhE2).normalize();
		}
		return hit;
	}
};

const _rmInv = new THREE.Matrix4();
const _rmOrigin = new THREE.Vector3();
const _rmDir = new THREE.Vector3();
const _rmNormalMat = new THREE.Matrix3();

function raycastMesh(mesh, bvh, origin, direction, maxDistance = Infinity) {
	mesh.updateWorldMatrix(true, false);
	_rmInv.copy(mesh.matrixWorld).invert();
	_rmOrigin.copy(origin).applyMatrix4(_rmInv);
	_rmDir.copy(direction).add(origin).applyMatrix4(_rmInv).sub(_rmOrigin);
	const hit = bvh.raycast(_rmOrigin, _rmDir, maxDistance);
	if (hit === null) return null;
	bvh.resolveHit(hit);
	hit.point.applyMatrix4(mesh.matrixWorld);
	_rmNormalMat.getNormalMatrix(mesh.matrixWorld);
	hit.normal.applyMatrix3(_rmNormalMat).normalize();
	return hit;
}

let key_counter = 0;

const _sbV = new THREE.Vector3();
const _sbN = new THREE.Vector3();
const _sbNM = new THREE.Matrix3();
const _sbColor = new THREE.Color();
const _sbIdentity = new THREE.Matrix4();

const StaticBatcher = {
	/**
	 * Слить набор `{geometry, matrix, color?}` в массив `BufferGeometry`.
	 *
	 * Авторазбиение по `maxVertices` (Uint16-индекс), `useUint32: true` — один меш.
	 * Атрибуты: position (трансформирован `matrix`), normal (`normalMatrix` +
	 * ренормализация), uv, color (vertexColor × `item.color`). Смешанные наборы
	 * атрибутов заполняются нейтрально: normal = (0,1,0), uv = (0,0), color = (1,1,1).
	 *
	 * ИСПРАВЛЕНО (P3): прежняя версия писала данные через `Array.push` по одному
	 * числу — на 100k вершин это ~2.4 млн push'ов с ростом ordinary-массива и
	 * последующей конверсией в Float32Array. Теперь два прохода: сначала план
	 * (размеры и разбиение на чанки), затем запись сразу в предвыделенные
	 * типизированные массивы. Порядок вершин и результат идентичны прежним.
	 *
	 * @param {Array<{geometry:THREE.BufferGeometry, matrix:THREE.Matrix4, color?:THREE.ColorRepresentation}>} items
	 * @param {{maxVertices?:number, useUint32?:boolean, vertexColors?:boolean}} [options]
	 * @returns {THREE.BufferGeometry[]}
	 */
	mergeGeometries(items, options = {}) {
		const maxVertices = options.maxVertices !== undefined ? options.maxVertices : 65000;
		const useUint32 = options.useUint32 === true;
		const anyColor = options.vertexColors === true || items.some(it =>
			(it.color !== undefined && it.color !== null) ||
			(it.geometry.attributes !== undefined && it.geometry.attributes.color !== undefined));

		const plan = [];
		let cur = null;
		for (let it = 0; it < items.length; it++) {
			const item = items[it];
			const geo = item.geometry;
			const posAttr = geo.attributes !== undefined ? geo.attributes.position : undefined;
			if (posAttr === undefined || posAttr === null) continue;
			if (posAttr.isInterleavedBufferAttribute === true) {
				console.warn('ThreeForge: StaticBatcher — interleaved geometry пропущена');
				continue;
			}
			const n = posAttr.count;
			const idx = geo.index;
			const ic = idx !== null ? idx.count : n;
			if (cur === null || (!useUint32 && cur.vcount > 0 && cur.vcount + n > maxVertices)) {
				cur = { entries: [], vcount: 0, icount: 0 };
				plan.push(cur);
			}
			const hasTint = item.color !== undefined && item.color !== null;
			const t = hasTint ? _sbColor.set(item.color) : null;
			cur.entries.push({
				n, ic, base: cur.vcount,
				pos: posAttr.array,
				nrm: geo.attributes.normal !== undefined ? geo.attributes.normal.array : null,
				uv: geo.attributes.uv !== undefined ? geo.attributes.uv.array : null,
				uvCount: geo.attributes.uv !== undefined ? geo.attributes.uv.itemSize : 2,
				col: geo.attributes.color !== undefined ? geo.attributes.color.array : null,
				ia: idx !== null ? idx.array : null,
				matrix: (item.matrix !== undefined && item.matrix !== null) ? item.matrix : _sbIdentity,
				tr: hasTint ? t.r : 1, tg: hasTint ? t.g : 1, tb: hasTint ? t.b : 1
			});
			cur.vcount += n;
			cur.icount += ic;
		}

		const out = [];
		for (let c = 0; c < plan.length; c++) {
			const chunk = plan[c];
			if (chunk.vcount === 0) continue;
			const positions = new Float32Array(chunk.vcount * 3);
			const normals = new Float32Array(chunk.vcount * 3);
			const uvs = new Float32Array(chunk.vcount * 2);
			const colors = anyColor ? new Float32Array(chunk.vcount * 3) : null;
			const index = chunk.vcount > 65535 ? new Uint32Array(chunk.icount) : new Uint16Array(chunk.icount);

			let iBase = 0;
			for (let e = 0; e < chunk.entries.length; e++) {
				const en = chunk.entries[e];
				const m = en.matrix;
				const base = en.base;
				const n = en.n;
				const pa = en.pos, na = en.nrm, ua = en.uv, ca = en.col;
				const tr = en.tr, tg = en.tg, tb = en.tb;
				_sbNM.getNormalMatrix(m);
				for (let v = 0; v < n; v++) {
					const src = v * 3;
					const dst = (base + v) * 3;
					_sbV.set(pa[src], pa[src + 1], pa[src + 2]).applyMatrix4(m);
					positions[dst] = _sbV.x;
					positions[dst + 1] = _sbV.y;
					positions[dst + 2] = _sbV.z;
					if (na !== null) {
						_sbN.set(na[src], na[src + 1], na[src + 2]).applyMatrix3(_sbNM).normalize();
					} else {
						_sbN.set(0, 1, 0);
					}
					normals[dst] = _sbN.x;
					normals[dst + 1] = _sbN.y;
					normals[dst + 2] = _sbN.z;
					const dstUv = (base + v) * 2;
					if (ua !== null) {
						uvs[dstUv] = ua[v * 2];
						uvs[dstUv + 1] = ua[v * 2 + 1];
					}
					if (colors !== null) {
						let r = tr, g = tg, b = tb;
						if (ca !== null) { r *= ca[src]; g *= ca[src + 1]; b *= ca[src + 2]; }
						colors[dst] = r; colors[dst + 1] = g; colors[dst + 2] = b;
					}
				}
				const ia = en.ia;
				if (ia === null) {
					for (let i = 0; i < n; i++) index[iBase + i] = base + i;
				} else {
					for (let i = 0; i < en.ic; i++) index[iBase + i] = base + ia[i];
				}
				iBase += en.ic;
			}

			const g = new THREE.BufferGeometry();
			g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
			g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
			g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
			if (colors !== null) g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
			g.setIndex(new THREE.BufferAttribute(index, 1));
			g.computeBoundingSphere();
			g.computeBoundingBox();
			out.push(g);
		}
		return out;
	},

	batchByMaterial(objects, options = {}) {
		const parent = options.parent !== undefined ? options.parent : null;
		const removeOriginals = options.removeOriginals !== false;
		const groups = new Map();
		const batched = [];
		for (const obj of objects) {
			if (obj.geometry === undefined || obj.material === undefined) continue;
			if (obj.isInstancedMesh === true || obj.isSkinnedMesh === true) {
				console.warn('ThreeForge: StaticBatcher — ' + (obj.name || obj.type) +
					' пропущен (InstancedMesh/SkinnedMesh не подлежат статическому батчингу)');
				continue;
			}
			const override = options.materialOverride !== undefined && options.materialOverride !== null
				? options.materialOverride : null;
			if (override === null && Array.isArray(obj.material)) {
				console.warn('ThreeForge: StaticBatcher — ' + (obj.name || obj.type) +
					' пропущен (мульти-материал; передайте materialOverride или разбейте меши по материалам)');
				continue;
			}
			const mat = override !== null ? override : obj.material;
			const key = mat.uuid !== undefined ? mat.uuid : 'mat#' + (key_counter++);
			let g = groups.get(key);
			if (g === undefined) { g = { material: mat, items: [] }; groups.set(key, g); }
			g.items.push({ geometry: obj.geometry, matrix: obj.matrixWorld.clone() });
			batched.push(obj);
		}
		const meshes = [];
		for (const g of groups.values()) {
			const geos = StaticBatcher.mergeGeometries(g.items, options);
			for (const geo of geos) {
				const mesh = new THREE.Mesh(geo, g.material);
				mesh.castShadow = options.castShadow !== false;
				mesh.receiveShadow = options.receiveShadow !== false;
				if (parent !== null) parent.add(mesh);
				meshes.push(mesh);
			}
		}
		if (removeOriginals) {
			for (const obj of batched) {
				if (obj.parent !== null) obj.parent.remove(obj);
			}
		}
		return meshes;
	}
};

function buildTerrainWorkerSource(palette = null) {
	let P = palette !== null && palette !== undefined ? palette : {
		sand: [TERRAIN_SAND.r, TERRAIN_SAND.g, TERRAIN_SAND.b],
		snow: [TERRAIN_SNOW.r, TERRAIN_SNOW.g, TERRAIN_SNOW.b],
		rock: [TERRAIN_ROCK.r, TERRAIN_ROCK.g, TERRAIN_ROCK.b],
		grassA: [TERRAIN_GRASS_A.r, TERRAIN_GRASS_A.g, TERRAIN_GRASS_A.b],
		grassB: [TERRAIN_GRASS_B.r, TERRAIN_GRASS_B.g, TERRAIN_GRASS_B.b]
	};
	const PAL_KEYS = ['sand', 'snow', 'rock', 'grassA', 'grassB'];
	if (palette !== null && palette !== undefined && typeof palette === 'object' && !Array.isArray(palette)) {
		const copy = {};
		for (const k of PAL_KEYS) copy[k] = palette[k];
		P = copy;
	} else if (palette !== null && palette !== undefined) {
		console.warn('ThreeForge: buildTerrainWorkerSource — palette должен быть объектом ' +
			'{sand,snow,rock,grassA,grassB} (например terrain._palRGB); взяты цвета по умолчанию.');
	}
	if (palette !== null && palette !== undefined) {
		for (const k of PAL_KEYS) {
			const v = P[k];
			const okArr = Array.isArray(v) && v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
			const okObj = v !== null && typeof v === 'object' && Number.isFinite(v.r) && Number.isFinite(v.g) && Number.isFinite(v.b);
			if (!okArr && !okObj) {
				console.warn('ThreeForge: buildTerrainWorkerSource — палитра.' + k +
					' не похожа на [r,g,b]/{r,g,b}; взят цвет по умолчанию. Ожидаемый формат: terrain._palRGB.');
				const def = { sand: [TERRAIN_SAND.r, TERRAIN_SAND.g, TERRAIN_SAND.b],
					snow: [TERRAIN_SNOW.r, TERRAIN_SNOW.g, TERRAIN_SNOW.b],
					rock: [TERRAIN_ROCK.r, TERRAIN_ROCK.g, TERRAIN_ROCK.b],
					grassA: [TERRAIN_GRASS_A.r, TERRAIN_GRASS_A.g, TERRAIN_GRASS_A.b],
					grassB: [TERRAIN_GRASS_B.r, TERRAIN_GRASS_B.g, TERRAIN_GRASS_B.b] }[k];
				P[k] = def;
			}
		}
	}
	const palJSON = (c) => Array.isArray(c) ? '{r:' + c[0] + ',g:' + c[1] + ',b:' + c[2] + '}' : '{r:' + c.r + ',g:' + c.g + ',b:' + c.b + '}';
	return [
		'/* ThreeForge terrain worker — сгенерирован из классов движка (toString) */',
		'const SIMPLEX_GRAD3 = new Float32Array(' + JSON.stringify(Array.from(SIMPLEX_GRAD3)) + ');',
		'const SIMPLEX_F2 = ' + SIMPLEX_F2 + ';',
		'const SIMPLEX_G2 = ' + SIMPLEX_G2 + ';',
		'const TERRAIN_SAND = ' + palJSON(P.sand) + ';',
		'const TERRAIN_SNOW = ' + palJSON(P.snow) + ';',
		'const TERRAIN_ROCK = ' + palJSON(P.rock) + ';',
		'const TERRAIN_GRASS_A = ' + palJSON(P.grassA) + ';',
		'const TERRAIN_GRASS_B = ' + palJSON(P.grassB) + ';',
		'const createPRNG = ' + createPRNG.toString() + ';',
		'const SimplexNoise = ' + SimplexNoise.toString() + ';',
		'const fbm = ' + fbm.toString() + ';',
		'const Terrain = ' + Terrain.toString() + ';',
		'let __terrain = null;',
		'self.onmessage = function ( e ) {',
		'	const msg = e.data;',
		'	if ( msg.cmd === "init" ) {',
		'		__terrain = new Terrain( msg.params );',
		'		self.postMessage( { id: msg.id, cmd: "ready" } );',
		'	} else if ( msg.cmd === "build" ) {',
		'		try {',
		'			if ( msg.edits !== undefined ) __terrain._edits = msg.edits;',
		'			const a = __terrain.buildChunkArrays( msg.chunkX, msg.chunkZ, msg.size, msg.segments, { skirt: msg.skirt, stitch: msg.stitch } );',
		'			self.postMessage( {',
		'				id: msg.id, cmd: "built", chunkX: msg.chunkX, chunkZ: msg.chunkZ,',
		'				arrays: { positions: a.positions, normals: a.normals, colors: a.colors, uvs: a.uvs, index: a.index }',
		'			}, [ a.positions.buffer, a.normals.buffer, a.colors.buffer, a.uvs.buffer, a.index.buffer ] );',
		'		} catch ( err ) {',
		'			self.postMessage( { id: msg.id, cmd: "error", error: String( ( err && err.message ) || err ) } );',
		'		}',
		'	}',
		'};'
	].join('\n');
}

const _tsKey = (cx, cz) => cx + ',' + cz;

const TerrainStreamer = class extends THREE.EventDispatcher {
	constructor(options = {}) {
		super();
		this.terrain = options.terrain;
		if (this.terrain === undefined || this.terrain === null) throw new Error('TerrainStreamer: нужен terrain');
		this.parent = options.parent !== null && options.parent !== undefined ? options.parent : null;
		this.material = options.material;
		this.chunkSize = options.chunkSize !== undefined ? options.chunkSize : 64;
		this.viewDistance = options.viewDistance !== undefined ? options.viewDistance : 5;
		this.lodRings = options.lodRings !== undefined ? options.lodRings : [
			{ maxDist: 1, segments: 48 },
			{ maxDist: 3, segments: 24 },
			{ maxDist: 5, segments: 12 }
		];
		this.skirtCells = options.skirtCells !== undefined ? options.skirtCells : 2.5;
		this.budgetMs = options.budgetMs !== undefined ? options.budgetMs : 4;
		this.workers = options.workers !== undefined ? options.workers : 0;
		this.maxInFlight = options.maxInFlight !== undefined ? options.maxInFlight : Math.max(2, this.workers * 2);
		this.workerTimeoutMs = options.workerTimeoutMs !== undefined ? options.workerTimeoutMs : 30000;
		this.focus = options.focus || null;
		this.focusPosition = new THREE.Vector3();
		this.yOffset = options.yOffset !== undefined ? options.yOffset : 0;
		this.onChunkBuilt = options.onChunkBuilt || null;
		this.onChunkRemoved = options.onChunkRemoved || null;

		this.chunks = new Map();
		this._queue = [];
		this._inFlight = new Map();
		this._reqId = 1;
		this._workerPool = [];
		this._workerUrl = null;
		this.stats = { built: 0, removed: 0, queued: 0, inFlight: 0, lastBuildMs: 0, chunks: 0 };
		this._lastCenter = null;
		this._disposed = false;
		this._dirty = new Map();

		if (this.workers > 0) this._initWorkers();
	}

	_segmentsForRing(ring) {
		const rings = this.lodRings;
		for (let i = 0; i < rings.length; i++) {
			if (ring <= rings[i].maxDist) return rings[i].segments | 0;
		}
		return rings[rings.length - 1].segments | 0;
	}

	_initWorkers() {
		if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' ||
			URL.createObjectURL === undefined) {
			console.warn('ThreeForge: TerrainStreamer — Web Worker недоступен, переход на sync-сборку');
			this.workers = 0;
			return;
		}
		const source = buildTerrainWorkerSource(this.terrain._palRGB);
		this._workerUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
		const params = {
			seed: this.terrain.seed,
			scale: this.terrain.scale,
			amplitude: this.terrain.amplitude,
			octaves: this.terrain.octaves,
			ridgeMix: this.terrain.ridgeMix,
			waterLevel: this.terrain.waterLevel,
			palette: this.terrain._palRGB,
			editCellSize: this.terrain._editCellSize
		};
		for (let i = 0; i < this.workers; i++) {
			let w;
			try {
				w = new Worker(this._workerUrl);
			} catch (err) {
				// F2: Chrome на file:// бросает синхронный SecurityError для blob-воркеров
				console.warn('ThreeForge: TerrainStreamer — Worker недоступен (' + ((err && err.message) || err) + '), переход на sync-сборку');
				this.workers = 0;
				break;
			}
			const entry = { worker: w, busy: false, ready: false, failed: false, editRevision: 0 };
			w.onmessage = (e) => this._onWorkerMessage(entry, e.data);
			w.onerror = (e) => {
				console.warn('ThreeForge: TerrainStreamer worker error:', (e && e.message) || e);
				entry.busy = false;
				entry.failed = true;
				for (const [id, req] of this._inFlight) {
					if (req.entry === entry) {
						this._inFlight.delete(id);
						if (req.cmd === 'build') this._lastCenter = null;
					}
				}
			};
			const id = this._reqId++;
			this._inFlight.set(id, { cmd: 'init', entry, t0: _tfNow() });
			w.postMessage({ id, cmd: 'init', params });
			this._workerPool.push(entry);
		}
	}

	_checkWorkerHealth() {
		if (this._workerPool.length === 0) {
			this.workers = 0;
			return false;
		}
		let anyAlive = false;
		for (const w of this._workerPool) {
			if (!w.failed) { anyAlive = true; break; }
		}
		if (!anyAlive) {
			console.warn('ThreeForge: TerrainStreamer — все воркеры недоступны, переход на sync-сборку');
			for (const w of this._workerPool) w.worker.terminate();
			this._workerPool.length = 0;
			this.workers = 0;
			return false;
		}
		return true;
	}

	_freeWorker() {
		for (let i = 0; i < this._workerPool.length; i++) {
			const w = this._workerPool[i];
			if (w.ready && !w.busy && !w.failed) return w;
		}
		return null;
	}

	_dispatchWorker(entry, job) {
		const id = this._reqId++;
		const editRevision = this.terrain._editRevision ?? 0;
		const message = {
			id, cmd: 'build',
			chunkX: job.cx, chunkZ: job.cz,
			size: this.chunkSize, segments: job.seg,
			skirt: job.skirt, stitch: job.stitch
		};
		// Workers keep a snapshot; clone the sparse grid only when it has changed.
		if (entry.editRevision !== editRevision) {
			message.edits = this.terrain._edits;
			entry.editRevision = editRevision;
		}
		entry.busy = true;
		this._inFlight.set(id, { cmd: 'build', entry, job, editRevision, invalidated: false, t0: _tfNow() });
		entry.worker.postMessage(message);
	}

	_expireStaleRequests(now) {
		const timeout = this.workerTimeoutMs;
		if (!(timeout > 0) || this._inFlight.size === 0) return;
		for (const [id, req] of this._inFlight) {
			if (now - req.t0 < timeout) continue;
			this._inFlight.delete(id);
			const entry = req.entry;
			if (entry !== undefined && entry.failed !== true) {
				console.warn('ThreeForge: TerrainStreamer — воркер не ответил за ' +
					timeout + 'мс (' + req.cmd + '), помечен неисправным; задание переставлено в очередь.');
				entry.failed = true;
				entry.busy = false;
				try { entry.worker.terminate(); } catch { }
			}
			if (req.cmd === 'build') this._lastCenter = null;
		}
	}

	_onWorkerMessage(entry, msg) {
		const req = this._inFlight.get(msg.id);
		if (req === undefined) return;
		this._inFlight.delete(msg.id);
		if (req.cmd === 'init') {
			entry.ready = msg.cmd === 'ready';
			entry.busy = false;
			return;
		}
		entry.busy = false;
		const job = req.job;
		// A reply can arrive before update() has seen the latest camera position.
		this._updateFocus();
		const ccx = Math.floor(this.focusPosition.x / this.chunkSize);
		const ccz = Math.floor(this.focusPosition.z / this.chunkSize);
		const ring = Math.max(Math.abs(job.cx - ccx), Math.abs(job.cz - ccz));
		if (req.invalidated || req.editRevision !== (this.terrain._editRevision ?? 0) ||
			ring > this.viewDistance || job.seg !== this._segmentsForRing(ring) ||
			!this._sameStitch(job.stitch, this._stitchFor(job.cx, job.cz, job.seg, ccx, ccz))) {
			this._lastCenter = null;
			return;
		}
		if (!this._jobStillNeeded(job)) return;
		if (msg.cmd === 'built') {
			this._assemble(job, msg.arrays);
		} else {
			console.warn('ThreeForge: TerrainStreamer — воркер не собрал чанк:', msg.error);
			// Retry only current work. A focus/LOD change will rebuild this queue.
			if (job.retried) job.sync = true;
			else job.retried = true;
			this._queue.unshift(job);
		}
	}

	_updateFocus() {
		const f = this.focus;
		if (f === null) return;
		if (f.isObject3D === true) f.getWorldPosition(this.focusPosition);
		else this.focusPosition.copy(f);
	}

	/**
	 * Синхронно подготовить ближайшие кольца перед первым кадром или после телепорта.
	 * @param {number} [radius=1] Радиус в чанках, ограничен viewDistance. Ноль — только центральный чанк.
	 * @returns {this}
	 */
	preload(radius = 1) {
		if (!Number.isSafeInteger(radius) || radius < 0) throw new RangeError('TerrainStreamer.preload: нужен целый радиус ≥ 0');
		return this._stream(radius);
	}

	update() {
		return this._stream(-1);
	}

	_stream(syncRadius) {
		if (this._disposed === true) return this;
		this._expireStaleRequests(_tfNow());
		this._updateFocus();
		const fp = this.focusPosition;
		const size = this.chunkSize;
		const ccx = Math.floor(fp.x / size);
		const ccz = Math.floor(fp.z / size);
		const R = this.viewDistance;
		const preload = syncRadius >= 0;
		if (preload || this._lastCenter === null || this._lastCenter.x !== ccx || this._lastCenter.z !== ccz ||
			this._lastCenter.radius !== R) {
			this._lastCenter = { x: ccx, z: ccz, radius: R };
			this._queue.length = 0;
			for (let dz = -R; dz <= R; dz++) {
				for (let dx = -R; dx <= R; dx++) {
					const cx = ccx + dx, cz = ccz + dz;
					const ring = Math.max(Math.abs(dx), Math.abs(dz));
					const seg = this._segmentsForRing(ring);
					const job = this._makeJob(cx, cz, seg, ccx, ccz);
					// Поздний ответ воркера отсеется по _jobStillNeeded в _onWorkerMessage.
					if (this._jobStillNeeded(job) && (ring <= syncRadius || !this._jobInFlight(job))) {
						job.prio = ring;
						this._queue.push(job);
					}
				}
			}
			this._queue.sort((a, b) => a.prio - b.prio);
			// Keep the one-chunk hysteresis for existing meshes, not for new work.
			for (const [key, chunk] of this.chunks) {
				if (Math.max(Math.abs(chunk.cx - ccx), Math.abs(chunk.cz - ccz)) > R + 1) {
					this._removeChunk(key, chunk);
				}
			}
		}

		const t0 = _tfNow();
		let builtThisFrame = 0;
		while (this._queue.length > 0) {
			const job = this._queue[0];
			if (preload && job.prio > syncRadius) break;
			if (!this._jobStillNeeded(job)) {
				this._queue.shift();
				continue;
			}
			if (!preload && !job.sync && !this._dirty.has(job.key) && this.workers > 0 && this._checkWorkerHealth()) {
				if (this._countBuildsInFlight() >= this.maxInFlight) break;
				const entry = this._freeWorker();
				if (entry === null) break;
				this._queue.shift();
				this._dispatchWorker(entry, job);
				continue;
			}
			if (!preload && builtThisFrame > 0 && _tfNow() - t0 > this.budgetMs) break;
			this._queue.shift();
			this._dirty.delete(job.key);
			this._buildSync(job);
			builtThisFrame++;
		}
		this.stats.inFlight = this._countBuildsInFlight();
		this.stats.chunks = this.chunks.size;
		this.stats.queued = this._queue.length;
		return this;
	}

	_countBuildsInFlight() {
		let n = 0;
		for (const req of this._inFlight.values()) if (req.cmd === 'build') n++;
		return n;
	}

	_jobInFlight(job) {
		const revision = this.terrain._editRevision ?? 0;
		for (const req of this._inFlight.values()) {
			if (req.cmd === 'build' && !req.invalidated && req.editRevision === revision &&
				req.job.key === job.key && req.job.seg === job.seg &&
				this._sameStitch(req.job.stitch, job.stitch)) return true;
		}
		return false;
	}

	_jobStillNeeded(job) {
		const existing = this.chunks.get(job.key);
		return existing === undefined || existing.stale || existing.seg !== job.seg ||
			!this._sameStitch(existing._stitch, job.stitch);
	}

	_makeJob(cx, cz, seg, ccx, ccz) {
		return { cx, cz, seg, key: _tsKey(cx, cz), skirt: this.chunkSize / seg * this.skirtCells,
			stitch: this._stitchFor(cx, cz, seg, ccx, ccz) };
	}

	_stitchFor(cx, cz, seg, ccx, ccz) {
		const dx = cx - ccx, dz = cz - ccz;
		const north = this._segmentsForRing(Math.max(Math.abs(dx), Math.abs(dz + 1)));
		const south = this._segmentsForRing(Math.max(Math.abs(dx), Math.abs(dz - 1)));
		const west = this._segmentsForRing(Math.max(Math.abs(dx - 1), Math.abs(dz)));
		const east = this._segmentsForRing(Math.max(Math.abs(dx + 1), Math.abs(dz)));
		// Only coarser neighbours alter this chunk's geometry.
		return north < seg || south < seg || west < seg || east < seg
			? { north: Math.min(north, seg), south: Math.min(south, seg),
				west: Math.min(west, seg), east: Math.min(east, seg) }
			: null;
	}

	_sameStitch(a, b) {
		return a === b || (a !== null && b !== null &&
			a.north === b.north && a.south === b.south && a.west === b.west && a.east === b.east);
	}

	_buildSync(job) {
		const t0 = _tfNow();
		const arrays = this.terrain.buildChunkArrays(job.cx, job.cz, this.chunkSize, job.seg,
			{ skirt: job.skirt, stitch: job.stitch });
		this._assemble(job, arrays);
		this.stats.lastBuildMs = _tfNow() - t0;
	}

	_assemble(job, arrays) {
		const { cx, cz, seg, key, stitch } = job;
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.BufferAttribute(arrays.positions, 3));
		geo.setAttribute('normal', new THREE.BufferAttribute(arrays.normals, 3));
		geo.setAttribute('color', new THREE.BufferAttribute(arrays.colors, 3));
		geo.setAttribute('uv', new THREE.BufferAttribute(arrays.uvs, 2));
		geo.setIndex(new THREE.BufferAttribute(arrays.index, 1));
		geo.computeBoundingSphere();
		const material = typeof this.material === 'function' ? this.material({ cx, cz, seg }) : this.material;
		const mesh = new THREE.Mesh(geo, material);
		mesh.position.set(cx * this.chunkSize, this.yOffset, cz * this.chunkSize);
		mesh.matrixAutoUpdate = false;
		mesh.updateMatrix();
		mesh.receiveShadow = true;
		mesh.name = 'tfTerrainChunk_' + key;
		const old = this.chunks.get(key);
		const chunk = { cx, cz, seg, mesh, state: 'ready', stale: false, _stitch: stitch };
		this.chunks.set(key, chunk);
		if (old !== undefined && old.mesh !== null) {
			if (old.mesh.parent !== null) old.mesh.parent.remove(old.mesh);
			old.mesh.geometry.dispose();
		}
		if (this.parent !== null) this.parent.add(mesh);
		this.stats.built++;
		if (this.onChunkBuilt !== null) this.onChunkBuilt(chunk);
		this.dispatchEvent({ type: 'chunkbuilt', chunk });
	}

	_removeChunk(key, chunk) {
		this.chunks.delete(key);
		if (chunk.mesh !== null) {
			if (chunk.mesh.parent !== null) chunk.mesh.parent.remove(chunk.mesh);
			chunk.mesh.geometry.dispose();
			this.stats.removed++;
			if (this.onChunkRemoved !== null) this.onChunkRemoved(chunk);
			this.dispatchEvent({ type: 'chunkremoved', chunk });
		}
	}

	height(x, z) {
		return this.terrain.height(x, z);
	}

	/**
	 * Гото́вый чанк, накрывающий мировую точку (x, z), либо undefined.
	 * ДОБАВЛЕНО: типичный геймплейный запрос («на каком чанке стоит игрок»,
	 * «какая LOD-сетка сейчас под ногами») раньше требовал ручного _tsKey.
	 */
	getChunkAt(x, z) {
		return this.chunks.get(_tsKey(Math.floor(x / this.chunkSize), Math.floor(z / this.chunkSize)));
	}

	/** Индексы чанка, накрывающего мировую точку. */
	chunkIndexAt(x, z) {
		return { cx: Math.floor(x / this.chunkSize), cz: Math.floor(z / this.chunkSize) };
	}

	/**
	 * Пометить чанк для синхронной пересборки. Незавершённые задания для него
	 * больше не могут заменить геометрию даже после rebuildEdited().
	 */
	markDirty(cx, cz) {
		if (!Number.isFinite(cx) || !Number.isFinite(cz)) {
			throw new Error('TerrainStreamer.markDirty: нужны числовые индексы чанка');
		}
		cx = Math.floor(cx);
		cz = Math.floor(cz);
		const key = _tsKey(cx, cz);
		this._dirty.set(key, { cx, cz });
		this._lastCenter = null;
		for (const req of this._inFlight.values()) {
			if (req.cmd === 'build' && req.job.key === key) req.invalidated = true;
		}
		const chunk = this.chunks.get(key);
		if (chunk !== undefined) chunk.stale = true;
		return this;
	}

	/** Пересобрать все помеченные чанки синхронно на main-thread (видит _edits). */
	rebuildEdited() {
		if (this._disposed === true || this._dirty.size === 0) return this;
		const entries = Array.from(this._dirty.values());
		this._dirty.clear();
		this._updateFocus();
		const ccx = Math.floor(this.focusPosition.x / this.chunkSize);
		const ccz = Math.floor(this.focusPosition.z / this.chunkSize);
		for (let i = 0; i < entries.length; i++) {
			const cx = entries[i].cx, cz = entries[i].cz;
			const ring = Math.max(Math.abs(cx - ccx), Math.abs(cz - ccz));
			const seg = this.chunks.get(_tsKey(cx, cz))?.seg ?? this._segmentsForRing(ring);
			this._buildSync(this._makeJob(cx, cz, seg, ccx, ccz));
		}
		return this;
	}

	forceRebuildAll() {
		for (const chunk of this.chunks.values()) chunk.stale = true;
		for (const req of this._inFlight.values()) {
			if (req.cmd === 'build') req.invalidated = true;
		}
		this._lastCenter = null;
		return this;
	}

	dispose() {
		this._disposed = true;
		for (const w of this._workerPool) w.worker.terminate();
		this._workerPool.length = 0;
		this.workers = 0;
		if (this._workerUrl !== null && typeof URL !== 'undefined' && URL.revokeObjectURL !== undefined) {
			URL.revokeObjectURL(this._workerUrl);
			this._workerUrl = null;
		}
		for (const [key, chunk] of [...this.chunks]) this._removeChunk(key, chunk);
		this._queue.length = 0;
		this._inFlight.clear();
		this._dirty.clear();
	}
};

const TERRAIN_TEXTURE_KINDS = ['grass', 'rock', 'snow', 'sand', 'dirt', 'gravel'];

const TF_TERRAIN_TEX_STYLE = {
	grass: { amp: 0.20, tint: [0.95, 1.00, 0.90], grain: 0.07, grainMode: 'mix', albedoA: [0.19, 0.31, 0.12], albedoB: [0.41, 0.54, 0.23] },
	rock: { amp: 0.26, tint: [1.00, 0.99, 0.97], grain: 0.05, grainMode: 'mix', albedoA: [0.30, 0.29, 0.27], albedoB: [0.58, 0.56, 0.52] },
	snow: { amp: 0.07, tint: [0.97, 0.99, 1.04], grain: 0.55, grainMode: 'sparkle', albedoA: [0.82, 0.86, 0.94], albedoB: [1.00, 1.00, 1.00] },
	sand: { amp: 0.13, tint: [1.04, 1.00, 0.92], grain: 0.06, grainMode: 'mix', albedoA: [0.70, 0.62, 0.43], albedoB: [0.87, 0.80, 0.61] },
	dirt: { amp: 0.20, tint: [1.03, 0.97, 0.89], grain: 0.06, grainMode: 'mix', albedoA: [0.28, 0.20, 0.13], albedoB: [0.48, 0.37, 0.25] },
	gravel: { amp: 0.24, tint: [1.00, 0.99, 0.95], grain: 0.06, grainMode: 'mix', albedoA: [0.38, 0.37, 0.35], albedoB: [0.64, 0.62, 0.57] }
};

function _tfHash2i(ix, iy, seed) {
	let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
	h = Math.imul(h ^ (h >>> 13), 1274126177);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const _tfSmooth = (a, b, x) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

function _tfTileValue(x, y, period, seed) {
	const xi = Math.floor(x), yi = Math.floor(y);
	const xf = x - xi, yf = y - yi;
	const ux = xf * xf * (3 - 2 * xf);
	const uy = yf * yf * (3 - 2 * yf);
	const wx = ((xi % period) + period) % period;
	const wy = ((yi % period) + period) % period;
	const wx1 = (wx + 1) % period;
	const wy1 = (wy + 1) % period;
	const a = _tfHash2i(wx, wy, seed), b = _tfHash2i(wx1, wy, seed);
	const c = _tfHash2i(wx, wy1, seed), d = _tfHash2i(wx1, wy1, seed);
	const top = a + (b - a) * ux;
	const bot = c + (d - c) * ux;
	return top + (bot - top) * uy;
}

function _tfTileFbm(u, v, cells, octaves, seed, gain = 0.5) {
	let amp = 1, sum = 0, f = cells, norm = 0;
	for (let o = 0; o < octaves; o++) {
		sum += amp * _tfTileValue(u * f, v * f, f, seed + o * 131);
		norm += amp;
		amp *= gain;
		f *= 2;
	}
	return norm > 0 ? sum / norm : 0;
}

function _tfTileRidge(u, v, cells, octaves, seed, gain = 0.5) {
	let amp = 1, sum = 0, f = cells, norm = 0;
	for (let o = 0; o < octaves; o++) {
		const n = _tfTileValue(u * f, v * f, f, seed + o * 131);
		sum += amp * (1 - Math.abs(n * 2 - 1));
		norm += amp;
		amp *= gain;
		f *= 2;
	}
	return norm > 0 ? sum / norm : 0;
}

const _tfVorScratch = { f1: 0, fh: 0, fr: 0 };
function _tfTileVoronoi(u, v, cells, seed) {
	const cx = Math.floor(u * cells), cy = Math.floor(v * cells);
	let f1 = 1e9, fh = 0.5, fr = 0.5;
	for (let oy = -1; oy <= 1; oy++) {
		for (let ox = -1; ox <= 1; ox++) {
			const gx = cx + ox, gy = cy + oy;
			const wx = ((gx % cells) + cells) % cells;
			const wy = ((gy % cells) + cells) % cells;
			const hs = _tfHash2i(wx * 3 + 1, wy * 5 + 2, seed);
			const hr = _tfHash2i(wx * 13 + 7, wy * 17 + 11, seed + 271);
			const px = (wx + 0.15 + 0.7 * hs) / cells;
			const py = (wy + 0.15 + 0.7 * _tfHash2i(wx * 7 + 3, wy * 11 + 5, seed + 77)) / cells;
			let dx = u - px, dy = v - py;
			if (dx > 0.5) dx -= 1; else if (dx < -0.5) dx += 1;
			if (dy > 0.5) dy -= 1; else if (dy < -0.5) dy += 1;
			const d = Math.sqrt(dx * dx + dy * dy);
			if (d < f1) { f1 = d; fh = hs; fr = hr; }
		}
	}
	_tfVorScratch.f1 = f1;
	_tfVorScratch.fh = fh;
	_tfVorScratch.fr = fr;
	return _tfVorScratch;
}

function _tfNormalizeField(field) {
	let min = Infinity, max = -Infinity;
	for (let i = 0; i < field.length; i++) {
		const v = field[i];
		if (v < min) min = v;
		if (v > max) max = v;
	}
	const span = max - min;
	if (span < 1e-9) { field.fill(0.5); return field; }
	const inv = 1 / span;
	for (let i = 0; i < field.length; i++) field[i] = (field[i] - min) * inv;
	return field;
}

function _tfTerrainFields(kind, n, seed) {
	const k = TERRAIN_TEXTURE_KINDS.indexOf(kind) !== -1 ? kind : 'grass';
	const height = new Float32Array(n * n);
	const grain = new Float32Array(n * n);
	const inv = 1 / n;
	for (let y = 0; y < n; y++) {
		const v = (y + 0.5) * inv;
		for (let x = 0; x < n; x++) {
			const u = (x + 0.5) * inv;
			const i = y * n + x;
			let h = 0, g = 0;
			switch (k) {
				case 'grass': {
					const wu = u + (_tfTileFbm(u, v, 4, 2, seed + 11) - 0.5) * 0.14;
					const wv = v + (_tfTileFbm(u, v, 4, 2, seed + 29) - 0.5) * 0.14;
					h = _tfTileFbm(wu, wv, 10, 4, seed) * 0.5
						+ _tfTileFbm(wu, wv * 3, 24, 2, seed + 53) * 0.5;
					g = _tfHash2i(x, y, seed + 911);
					break;
				}
				case 'rock': {
					const r = _tfTileRidge(u, v, 5, 4, seed + 7);
					const c = _tfTileFbm(u, v, 4, 3, seed + 71);
					const crack = 1 - _tfSmooth(0.0, 0.085, Math.abs(c - 0.5));
					h = r * 0.72 + _tfTileFbm(u, v, 22, 3, seed + 17) * 0.2 - crack * 0.45;
					g = _tfHash2i(x, y, seed + 917);
					break;
				}
				case 'snow': {
					h = _tfTileFbm(u, v, 5, 3, seed, 0.42) * 0.75
						+ _tfTileFbm(u, v, 17, 2, seed + 37) * 0.25;
					const s = _tfHash2i(x, y, seed + 997);
					g = s * s * s * s * s * s;
					break;
				}
				case 'sand': {
					const w = _tfTileFbm(u, v, 4, 2, seed + 5);
					const w2 = _tfTileFbm(u, v, 7, 2, seed + 61);
					const TAU = Math.PI * 2;
					const r1 = 0.5 + 0.5 * Math.sin(TAU * (6 * u + 2 * v + 1.1 * (w - 0.5)));
					const r2 = 0.5 + 0.5 * Math.sin(TAU * (9 * u - 3 * v + 0.8 * (w2 - 0.5)));
					h = r1 * 0.55 + r2 * 0.3 + _tfTileFbm(u, v, 34, 2, seed + 83) * 0.15;
					g = _tfHash2i(x, y, seed + 929);
					break;
				}
				case 'dirt': {
					const spots = _tfSmooth(0.52, 0.74, _tfTileFbm(u, v, 5, 2, seed + 3));
					h = _tfTileFbm(u, v, 9, 4, seed) * 0.62
						+ _tfTileFbm(u, v, 28, 2, seed + 43) * 0.28 - spots * 0.35;
					g = _tfHash2i(x, y, seed + 937);
					break;
				}
				case 'gravel':
				default: {
					const vor = _tfTileVoronoi(u, v, 9, seed + 13);
					const d = vor.f1 * 9;
					const rad = 0.30 + 0.55 * vor.fr;
					const pebble = 1 - _tfSmooth(rad * 0.55, rad, d);
					h = pebble * 0.68 + (vor.fh - 0.5) * 0.42 * pebble
						+ _tfTileFbm(u, v, 30, 2, seed + 67) * 0.18;
					g = _tfHash2i(x, y, seed + 941);
					break;
				}
			}
			height[i] = h;
			grain[i] = g;
		}
	}
	_tfNormalizeField(height);
	return { height, grain, kind: k };
}

function tfNormalMapFromHeight(height, size, strength = 2.2) {
	const n = Math.max(2, size | 0);
	const data = new Uint8Array(n * n * 4);
	const s = strength !== undefined ? strength : 2.2;
	for (let y = 0; y < n; y++) {
		const ym = ((y - 1) + n) % n, yp = (y + 1) % n;
		for (let x = 0; x < n; x++) {
			const xm = ((x - 1) + n) % n, xp = (x + 1) % n;
			const hL = height[y * n + xm], hR = height[y * n + xp];
			const hD = height[ym * n + x], hU = height[yp * n + x];
			let nx = (hL - hR) * s, ny = (hD - hU) * s, nz = 1;
			const inv = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
			nx *= inv; ny *= inv; nz *= inv;
			const o = (y * n + x) * 4;
			data[o] = Math.round((nx * 0.5 + 0.5) * 255);
			data[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
			data[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
			data[o + 3] = 255;
		}
	}
	const tex = new DataTexture(data, n, n, RGBAFormat, UnsignedByteType);
	tex.wrapS = tex.wrapT = RepeatWrapping;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.magFilter = LinearFilter;
	tex.generateMipmaps = true;
	tex.needsUpdate = true;
	return tex;
}

function _tfPackRGBA(data, n, srgb, anisotropy) {
	const tex = new DataTexture(data, n, n, RGBAFormat, UnsignedByteType);
	if (srgb === true) tex.colorSpace = SRGBColorSpace;
	tex.wrapS = tex.wrapT = RepeatWrapping;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.magFilter = LinearFilter;
	tex.generateMipmaps = true;
	if (anisotropy > 1) tex.anisotropy = anisotropy;
	tex.needsUpdate = true;
	return tex;
}

/**
 * Процедурная цветовая карта terрейна (тайлящаяся).
 * @param {string} [kind='grass'] Один из TERRAIN_TEXTURE_KINDS.
 * @param {number} [size=256]
 * @param {{seed?:number, mode?:'detail'|'albedo', contrast?:number, anisotropy?:number}} [options]
 *   mode 'detail' (по умолчанию) — яркость вокруг 1.0: карта УМНОЖАЕТСЯ на
 *   vertexColors террейна (палитра Terrain остаётся ведущей);
 *   mode 'albedo' — полноцветная текстура (для материалов без vertexColors).
 * @returns {THREE.DataTexture}
 */
function createTerrainTexture(kind = 'grass', size = 256, options = {}) {
	const n = Math.max(8, size | 0);
	const seed = options.seed !== undefined ? options.seed : 1337;
	const mode = options.mode === 'albedo' ? 'albedo' : 'detail';
	const contrast = options.contrast !== undefined ? options.contrast : 1;
	const anisotropy = options.anisotropy !== undefined ? options.anisotropy : 4;
	const k = TERRAIN_TEXTURE_KINDS.indexOf(kind) !== -1 ? kind : 'grass';
	if (k !== kind) {
		console.warn('ThreeForge: createTerrainTexture — неизвестный вид "' + kind + '", взят "grass". Виды: ' + TERRAIN_TEXTURE_KINDS.join(', '));
	}
	const st = TF_TERRAIN_TEX_STYLE[k];
	const fields = _tfTerrainFields(k, n, seed);
	const data = new Uint8Array(n * n * 4);
	const clamp255 = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
	for (let i = 0; i < n * n; i++) {
		const h = 0.5 + (fields.height[i] - 0.5) * contrast;
		const g = fields.grain[i];
		let r, gr, b;
		if (mode === 'detail') {
			let lum = 1 + (h - 0.5) * 2 * st.amp;
			if (st.grainMode === 'sparkle') lum += g * st.grain;
			else lum += (g - 0.5) * st.grain;
			r = lum * st.tint[0]; gr = lum * st.tint[1]; b = lum * st.tint[2];
		} else {
			const A = st.albedoA, B = st.albedoB;
			r = A[0] + (B[0] - A[0]) * h;
			gr = A[1] + (B[1] - A[1]) * h;
			b = A[2] + (B[2] - A[2]) * h;
			if (st.grainMode === 'sparkle') { r += g * 0.35; gr += g * 0.35; b += g * 0.35; }
			else { const m = 0.94 + 0.12 * g; r *= m; gr *= m; b *= m; }
		}
		const o = i * 4;
		data[o] = clamp255(r); data[o + 1] = clamp255(gr); data[o + 2] = clamp255(b); data[o + 3] = 255;
	}
	return _tfPackRGBA(data, n, true, anisotropy);
}

/**
 * Процедурная normal-карта террейна (из того же поля высот, что и цвет —
 * микрорельеф согласован с яркостью).
 * @returns {THREE.DataTexture}
 */
function createTerrainNormalMap(kind = 'grass', size = 256, options = {}) {
	const n = Math.max(8, size | 0);
	const seed = options.seed !== undefined ? options.seed : 1337;
	const k = TERRAIN_TEXTURE_KINDS.indexOf(kind) !== -1 ? kind : 'grass';
	const fields = _tfTerrainFields(k, n, seed);
	const tex = tfNormalMapFromHeight(fields.height, n, options.normalStrength !== undefined ? options.normalStrength : 2.2);
	if (options.anisotropy !== undefined && options.anisotropy > 1) tex.anisotropy = options.anisotropy;
	return tex;
}

/**
 * Комплект «цвет + нормаль» из ОДНОГО прохода генерации (дешевле пары
 * отдельных вызовов: поля высот/зерна считаются один раз).
 * @returns {{map:THREE.DataTexture, normalMap:THREE.DataTexture, height:Float32Array}}
 */
function createTerrainTextureSet(kind = 'grass', size = 256, options = {}) {
	const n = Math.max(8, size | 0);
	const seed = options.seed !== undefined ? options.seed : 1337;
	const mode = options.mode === 'albedo' ? 'albedo' : 'detail';
	const contrast = options.contrast !== undefined ? options.contrast : 1;
	const anisotropy = options.anisotropy !== undefined ? options.anisotropy : 4;
	const k = TERRAIN_TEXTURE_KINDS.indexOf(kind) !== -1 ? kind : 'grass';
	const st = TF_TERRAIN_TEX_STYLE[k];
	const fields = _tfTerrainFields(k, n, seed);
	const data = new Uint8Array(n * n * 4);
	const clamp255 = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
	for (let i = 0; i < n * n; i++) {
		const h = 0.5 + (fields.height[i] - 0.5) * contrast;
		const g = fields.grain[i];
		let r, gr, b;
		if (mode === 'detail') {
			let lum = 1 + (h - 0.5) * 2 * st.amp;
			if (st.grainMode === 'sparkle') lum += g * st.grain;
			else lum += (g - 0.5) * st.grain;
			r = lum * st.tint[0]; gr = lum * st.tint[1]; b = lum * st.tint[2];
		} else {
			const A = st.albedoA, B = st.albedoB;
			r = A[0] + (B[0] - A[0]) * h;
			gr = A[1] + (B[1] - A[1]) * h;
			b = A[2] + (B[2] - A[2]) * h;
			if (st.grainMode === 'sparkle') { r += g * 0.35; gr += g * 0.35; b += g * 0.35; }
			else { const m = 0.94 + 0.12 * g; r *= m; gr *= m; b *= m; }
		}
		const o = i * 4;
		data[o] = clamp255(r); data[o + 1] = clamp255(gr); data[o + 2] = clamp255(b); data[o + 3] = 255;
	}
	return {
		map: _tfPackRGBA(data, n, true, anisotropy),
		normalMap: tfNormalMapFromHeight(fields.height, n, options.normalStrength !== undefined ? options.normalStrength : 2.2),
		height: fields.height
	};
}

/**
 * Сплат-карта чанка террейна: RGBA-веса покрытий [grass, rock, sand, dirt].
 * Каждый тексель — сумма четырёх весов, нормированная к 1 (8-битные каналы).
 *
 * Раскопки: |terrain.getEditDelta(x,z)| > eps форсирует dirt (голая почва).
 * Распределение по высоте (песок у воды, камень на склонах/высоте) и шуму.
 *
 * @param {Terrain} terrain
 * @param {number} [chunkX=0]
 * @param {number} [chunkZ=0]
 * @param {number} [size=128] сторона текстуры (>= 8)
 * @param {{chunkSize?:number, seed?:number, eps?:number, anisotropy?:number,
 *   sandEdge?:number, slopeRock?:number, waterLevel?:number, amplitude?:number}} [opts]
 * @returns {THREE.DataTexture}
 */
function createTerrainSplatmap(terrain, chunkX = 0, chunkZ = 0, size = 128, opts = {}) {
	if (terrain === undefined || terrain === null || typeof terrain.height !== 'function') {
		throw new Error('createTerrainSplatmap: нужен Terrain с height(x, z)');
	}
	if (!Number.isFinite(chunkX) || !Number.isFinite(chunkZ)) {
		throw new Error('createTerrainSplatmap: chunkX/chunkZ должны быть конечными числами');
	}
	if (opts === null || opts === undefined) opts = {};
	if (typeof opts !== 'object') {
		throw new Error('createTerrainSplatmap: opts должен быть объектом');
	}
	const n = Math.max(8, Number.isFinite(size) ? size | 0 : 128);
	const chunkSize = opts.chunkSize !== undefined ? opts.chunkSize : 64;
	if (!(Number.isFinite(chunkSize) && chunkSize > 0)) {
		throw new Error('createTerrainSplatmap: chunkSize должен быть > 0');
	}
	const eps = opts.eps !== undefined ? opts.eps : 1e-3;
	if (!(Number.isFinite(eps) && eps >= 0)) {
		throw new Error('createTerrainSplatmap: eps должен быть >= 0');
	}
	const seed = opts.seed !== undefined ? opts.seed
		: ((Number.isFinite(terrain.seed) ? terrain.seed : 0) + 7919);
	const waterLevel = opts.waterLevel !== undefined ? opts.waterLevel
		: (Number.isFinite(terrain.waterLevel) ? terrain.waterLevel : -6);
	const amplitude = opts.amplitude !== undefined ? opts.amplitude
		: (Number.isFinite(terrain.amplitude) ? Math.abs(terrain.amplitude) : 40);
	const sandEdge = opts.sandEdge !== undefined ? opts.sandEdge : waterLevel + 1.5;
	const slopeRock = opts.slopeRock !== undefined ? opts.slopeRock : 0.16;

	const noise = new SimplexNoise(seed);
	const noise2 = new SimplexNoise(seed + 1013);
	const noiseFn = (x, y) => noise.noise2D(x, y);
	const noise2Fn = (x, y) => noise2.noise2D(x, y);
	const nrm = new Vector3();
	const data = new Uint8Array(n * n * 4);
	const originX = Math.floor(chunkX) * chunkSize;
	const originZ = Math.floor(chunkZ) * chunkSize;
	const step = chunkSize / n;
	const smoothstep = (edge0, edge1, x) => {
		const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0 || 1e-6)));
		return t * t * (3 - 2 * t);
	};
	const toByte = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
	const highRockStart = amplitude * 0.42;
	const highRockEnd = amplitude * 0.72;

	for (let y = 0; y < n; y++) {
		const wz = originZ + (y + 0.5) * step;
		for (let x = 0; x < n; x++) {
			const wx = originX + (x + 0.5) * step;
			const h = terrain.height(wx, wz);
			if (typeof terrain.normal === 'function') {
				terrain.normal(wx, wz, nrm);
			} else {
				const hL = terrain.height(wx - step, wz), hR = terrain.height(wx + step, wz);
				const hD = terrain.height(wx, wz - step), hU = terrain.height(wx, wz + step);
				nrm.set(hL - hR, 2 * step, hD - hU).normalize();
			}
			const slope = 1 - Math.min(1, Math.max(0, nrm.y));

			const nSand = fbm(noiseFn, wx * 0.035, wz * 0.035, { octaves: 3 });
			const nPatch = fbm(noise2Fn, wx * 0.09 + 19.7, wz * 0.09 - 7.3, { octaves: 4 });

			// Песок: низкая полоса у воды + шумовая граница.
			let sand = 1 - smoothstep(sandEdge - 2, sandEdge + 1.2, h + nSand * 1.5);
			// Камень: крутые склоны и высокие зоны.
			const steep = smoothstep(slopeRock, slopeRock + 0.28, slope);
			const high = smoothstep(highRockStart, highRockEnd, h);
			let rock = Math.max(steep, high * 0.85) * (1 - sand * 0.55);
			// Земля: шумовые пятна на пологих незатопленных участках.
			const patch01 = 0.5 + 0.5 * nPatch;
			let dirt = smoothstep(0.56, 0.78, patch01) * 0.45 *
				smoothstep(sandEdge, sandEdge + 2.5, h) * (1 - rock) * (1 - sand);

			let grass = Math.max(0, 1 - sand - rock - dirt);
			const delta = typeof terrain.getEditDelta === 'function' ? terrain.getEditDelta(wx, wz) : 0;
			if (Math.abs(delta) > eps) {
				// Срезан/поднят дёрн — видна голая почва, прочие веса вытеснены.
				grass = 0; rock = 0; sand = 0; dirt = 1;
			}

			let sum = grass + rock + sand + dirt;
			if (!(sum > 1e-6)) {
				grass = 1; rock = 0; sand = 0; dirt = 0; sum = 1;
			}
			grass /= sum; rock /= sum; sand /= sum; dirt /= sum;

			const o = (y * n + x) * 4;
			data[o] = toByte(grass);
			data[o + 1] = toByte(rock);
			data[o + 2] = toByte(sand);
			data[o + 3] = toByte(dirt);
		}
	}

	const tex = _tfPackRGBA(data, n, false, opts.anisotropy !== undefined ? opts.anisotropy : 4);
	tex.name = 'tfTerrainSplatmap';
	tex.userData = {
		tfTerrainSplatmap: true,
		chunkX: Math.floor(chunkX),
		chunkZ: Math.floor(chunkZ),
		chunkSize,
		size: n,
		eps
	};
	return tex;
}

// До экспорта в Phase 4: генератор доступен как статический хелпер Terrain
// (export-блок по плану этой волны не трогаем).
Terrain.createSplatmap = createTerrainSplatmap;

let _tfWhiteTex1 = null;
let _tfFlatNormalTex4 = null;
function _tfGetWhiteTex() {
	if (_tfWhiteTex1 === null) {
		const d = new Uint8Array([255, 255, 255, 255]);
		_tfWhiteTex1 = new DataTexture(d, 1, 1, RGBAFormat, UnsignedByteType);
		_tfWhiteTex1.colorSpace = SRGBColorSpace;
		_tfWhiteTex1.wrapS = _tfWhiteTex1.wrapT = RepeatWrapping;
		_tfWhiteTex1.needsUpdate = true;
	}
	return _tfWhiteTex1;
}
function _tfGetFlatNormalTex() {
	if (_tfFlatNormalTex4 === null) {
		const d = new Uint8Array(4 * 4);
		for (let i = 0; i < 4; i++) { d[i * 4] = 128; d[i * 4 + 1] = 128; d[i * 4 + 2] = 255; d[i * 4 + 3] = 255; }
		_tfFlatNormalTex4 = new DataTexture(d, 2, 2, RGBAFormat, UnsignedByteType);
		_tfFlatNormalTex4.wrapS = _tfFlatNormalTex4.wrapT = RepeatWrapping;
		_tfFlatNormalTex4.needsUpdate = true;
	}
	return _tfFlatNormalTex4;
}

const TF_TERRAIN_DETAIL_GLSL = `
uniform sampler2D uTfGrassMap;
uniform sampler2D uTfGrassNrm;
uniform sampler2D uTfRockMap;
uniform sampler2D uTfRockNrm;
uniform sampler2D uTfSnowMap;
uniform sampler2D uTfSnowNrm;
uniform sampler2D uTfSandMap;
uniform sampler2D uTfSandNrm;
uniform vec4 uTfTerrainParams;   // (sandEdge, slopeRock, snowStart, snowEnd) — мировой Y
uniform vec4 uTfTerrainParams2;  // (texWorldSize, detail, normalStrength, roughMix)
uniform vec4 uTfTerrainRough;    // roughness слоёв: (grass, rock, snow, sand)
varying vec3 vTfTWorld;
varying vec3 vTfTNrm;

// Веса слоёв — зеркало Terrain._terrainColorRGB с плавными переходами.
// Гарантированно w.x + w.y + w.z + w.w == 1.
vec4 tfTerrainWeights( vec3 wp, vec3 wn ) {
	float h = wp.y;
	float slope = 1.0 - clamp( wn.y, 0.0, 1.0 );
	float sand = 1.0 - smoothstep( uTfTerrainParams.x - 2.5, uTfTerrainParams.x, h );
	float steep = smoothstep( uTfTerrainParams.y - 0.12, uTfTerrainParams.y + 0.12, slope );
	float high = smoothstep( uTfTerrainParams.z - 2.5, uTfTerrainParams.z + 2.5, h );
	float zone = max( steep, high ) * ( 1.0 - sand );
	float tSnow = smoothstep( uTfTerrainParams.z, uTfTerrainParams.w, h );
	float snow = zone * tSnow;
	float rock = zone - snow;
	float grass = max( 0.0, 1.0 - sand - zone );
	return vec4( grass, rock, snow, sand );
}

vec3 tfTerrainDetail( vec3 wp, vec4 w, out vec3 nrmTS ) {
	float s = max( uTfTerrainParams2.x, 0.05 );
	vec2 uvG = wp.xz / s;
	vec2 uvR = wp.xz / ( s * 1.19 ) + 0.37;   // разные масштабы и сдвиги —
	vec2 uvS = wp.xz / ( s * 0.83 ) + 0.71;   // слои не синхронизируются
	vec2 uvA = wp.xz / ( s * 1.07 ) + 0.13;   // в единую сетку
	vec3 cG = texture2D( uTfGrassMap, uvG ).rgb;
	vec3 cR = texture2D( uTfRockMap, uvR ).rgb;
	vec3 cS = texture2D( uTfSnowMap, uvS ).rgb;
	vec3 cA = texture2D( uTfSandMap, uvA ).rgb;
	vec3 nG = texture2D( uTfGrassNrm, uvG ).xyz * 2.0 - 1.0;
	vec3 nR = texture2D( uTfRockNrm, uvR ).xyz * 2.0 - 1.0;
	vec3 nS = texture2D( uTfSnowNrm, uvS ).xyz * 2.0 - 1.0;
	vec3 nA = texture2D( uTfSandNrm, uvA ).xyz * 2.0 - 1.0;
	nrmTS = normalize( nG * w.x + nR * w.y + nS * w.z + nA * w.w + vec3( 0.0, 0.0, 0.3 ) );
	return cG * w.x + cR * w.y + cS * w.z + cA * w.w;
}
`;

// Сплат-слой: RGBA-карта [grass, rock, sand, dirt] в мировых координатах.
// UV = wp.xz / chunkSize (один тайл на чанк); RepeatWrapping + дешёвый
// хеш-сдвиг и второй тап разбивают билинейное «мыло» на чанках 64 м.
const TF_TERRAIN_SPLAT_GLSL = `
uniform sampler2D uTfSplatmap;
uniform vec4 uTfSplatParams;   // (chunkSize, strength, tiling, dirtStrength)
uniform vec4 uTfSplatParams2;  // (soilR, soilG, soilB, jitter)

vec4 tfTerrainSplatWeights( vec3 wp ) {
	float chunkSize = max( uTfSplatParams.x, 1.0 );
	vec2 baseUv = wp.xz / chunkSize;
	vec2 cell = floor( baseUv );
	float hash = fract( sin( dot( cell, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
	vec2 jitter = ( vec2( hash, fract( hash * 7.13 ) ) - 0.5 ) * uTfSplatParams2.w;
	vec4 w = texture2D( uTfSplatmap, baseUv + jitter );
	vec4 w2 = texture2D( uTfSplatmap, baseUv * 1.017 + vec2( 0.37, 0.71 ) );
	w = mix( w, w2, clamp( uTfSplatParams.z, 0.0, 1.0 ) * 0.35 );
	w = max( w, vec4( 0.0 ) );
	float sum = dot( w, vec4( 1.0 ) );
	return sum > 1e-4 ? w / sum : vec4( 1.0, 0.0, 0.0, 0.0 );
}
`;

// Замена TF_TERRAIN_DETAIL_COLOR при включённой splatmap: сплат-веса
// смешиваются с процедурными, dirt-канал даёт голую почву после раскопок.
const TF_TERRAIN_SPLAT_COLOR = `
vec4 tfTWC = tfTerrainWeights( vTfTWorld, normalize( vTfTNrm ) );
vec4 tfTWSplat = tfTerrainSplatWeights( vTfTWorld );
float tfSplatGround = max( tfTWSplat.x + tfTWSplat.y + tfTWSplat.z, 1e-4 );
vec4 tfTWSplatDetail = vec4( tfTWSplat.x, tfTWSplat.y, 0.0, tfTWSplat.z ) / tfSplatGround;
vec4 tfTW = mix( tfTWC, tfTWSplatDetail, clamp( uTfSplatParams.y, 0.0, 1.0 ) );
tfTW = max( tfTW, vec4( 0.0 ) );
tfTW /= max( dot( tfTW, vec4( 1.0 ) ), 1e-4 );
vec3 tfTNormalTS = vec3( 0.0, 0.0, 1.0 );
vec3 tfTDet = tfTerrainDetail( vTfTWorld, tfTW, tfTNormalTS );
vec3 tfSplatTint = tfTWSplat.x * vec3( 1.0 )
	+ tfTWSplat.y * vec3( 0.84, 0.82, 0.78 )
	+ tfTWSplat.z * vec3( 1.06, 1.0, 0.84 )
	+ tfTWSplat.w * mix( vec3( 1.0 ), uTfSplatParams2.rgb, clamp( uTfSplatParams.w, 0.0, 1.0 ) );
tfTDet *= mix( vec3( 1.0 ), tfSplatTint, clamp( uTfSplatParams.y, 0.0, 1.0 ) );
diffuseColor.rgb *= mix( vec3( 1.0 ), tfTDet, uTfTerrainParams2.y );
`;

const TF_TERRAIN_SPLAT_ROUGH = `
roughnessFactor = mix( roughnessFactor,
	dot( vec4( 0.94, 0.8, 0.86, 0.98 ), tfTWSplat ),
	clamp( uTfSplatParams.y, 0.0, 1.0 ) * 0.6 );
`;

const TF_TERRAIN_DETAIL_VERT = `
vec4 tfTW4 = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
	tfTW4 = instanceMatrix * tfTW4;
#endif
vTfTWorld = ( modelMatrix * tfTW4 ).xyz;
vec3 tfTN0 = objectNormal;
#ifdef USE_INSTANCING
	tfTN0 = mat3( instanceMatrix ) * tfTN0;
#endif
vTfTNrm = normalize( mat3( modelMatrix ) * tfTN0 );
`;

const TF_TERRAIN_DETAIL_COLOR = `
vec4 tfTW = tfTerrainWeights( vTfTWorld, normalize( vTfTNrm ) );
vec3 tfTNormalTS = vec3( 0.0, 0.0, 1.0 );
vec3 tfTDet = tfTerrainDetail( vTfTWorld, tfTW, tfTNormalTS );
diffuseColor.rgb *= mix( vec3( 1.0 ), tfTDet, uTfTerrainParams2.y );
`;

const TF_TERRAIN_DETAIL_ROUGH = `
roughnessFactor = mix( roughnessFactor, dot( uTfTerrainRough, tfTW ), uTfTerrainParams2.w );
`;

const TF_TERRAIN_DETAIL_NORMAL = `
{
	vec3 tfN = normalize( vTfTNrm ) * faceDirection;
	vec3 tfBase = abs( tfN.x ) > 0.9 ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 );
	vec3 tfT = normalize( tfBase - tfN * dot( tfN, tfBase ) );
	vec3 tfB = cross( tfN, tfT );
	vec3 tfN2 = normalize( tfN + ( tfT * tfTNormalTS.x + tfB * tfTNormalTS.y ) * uTfTerrainParams2.z );
	normal = normalize( mat3( viewMatrix ) * tfN2 );
}
`;

// Тени облаков на террейне (шаг 4.4): мировая точка земли проецируется на
// облачный лист вдоль направления света и сэмплируется tfCloudDensity из
// TF_CLOUD_DENSITY_GLSL (подключается перед этой чанкой). Мировой масштаб
// листа подобран так, чтобы ячейки были ~90 м; uCloudShadowScale масштабирует
// частоту (больше — мельче тени). Блок активен только при define
// TF_CLOUD_SHADOWS, который ставится вместе с униформами при enabled.
const TF_TERRAIN_CLOUD_SHADOW_GLSL = `#ifdef TF_CLOUD_SHADOWS
uniform vec3 uCloudShadowDir;        // направление К свету (солнце/луна)
uniform float uCloudShadowStrength;  // сила затенения 0..1
uniform float uCloudShadowScale;     // масштаб проекции листа на землю

#define TF_TERRAIN_CLOUD_SHEET 0.011

float tfTerrainCloudShadow( vec3 wp ) {
	vec3 L = uCloudShadowDir;
	float len = length( L );
	L = len > 1e-5 ? L / len : vec3( 0.0, 1.0, 0.0 );
	float up = max( L.y, 0.12 );
	// Луч из точки земли к свету: сдвиг листа по XZ пропорционален высоте.
	// Постоянный сдвиг облачного слоя не важен — поле шума однородно.
	vec2 sheet = ( wp.xz - L.xz * ( wp.y / up ) )
		* TF_TERRAIN_CLOUD_SHEET * max( uCloudShadowScale, 1e-3 );
	if ( uCloudLayer.x > 0.0 ) sheet = ( wp.xz + L.xz * max( 20.0, uCloudLayer.x - wp.y ) / up )
		* 0.001 * uCloudParams2.x * max( uCloudShadowScale, 1e-3 );
	vec2 qw;
	float cov;
	float d = tfCloudDensity( sheet, uWindOff, uCloudParams, uCloudParams2, qw, cov );
	return clamp( d * clamp( uCloudShadowStrength, 0.0, 1.0 ), 0.0, 1.0 );
}
#endif
`;

const TF_TERRAIN_CLOUD_SHADOW_COLOR = `#ifdef TF_CLOUD_SHADOWS
	diffuseColor.rgb *= 1.0 - tfTerrainCloudShadow( vTfTWorld );
#endif
`;

/**
 * Живые униформы теней облаков на террейне. uWindOff/uCloudParams/
 * uCloudParams2 и (если есть) uCloudShadow* по возможности переиспользуются
 * из CloudLayer (общие объекты {value}), чтобы шум/сила теней совпадали с
 * видимыми облаками.
 * @param {{strength?:number, scale?:number, dir?:THREE.Vector3|number[],
 *   uniforms?:object, cloudLayer?:object, cloud?:object}} [options]
 * @returns {object} униформы для installTerrainDetailPatch/createTerrainMaterial.
 */
function createTerrainCloudShadowUniforms(options = {}) {
	if (options === null || options === undefined) options = {};
	const asUniforms = (v) => {
		if (v === undefined || v === null) return null;
		if (typeof v !== 'object') return null;
		return v.uniforms !== undefined && v.uniforms !== null && typeof v.uniforms === 'object'
			? v.uniforms : v;
	};
	let source = asUniforms(options.uniforms);
	if (source === null) source = asUniforms(options.cloudLayer);
	if (source === null) source = asUniforms(options.cloud);
	const pick = (name, make) => {
		const u = source !== null ? source[name] : undefined;
		return u !== undefined && u !== null && typeof u === 'object' && u.value !== undefined
			? u : make();
	};
	const pickFinite = (name, fallback) => {
		const u = source !== null ? source[name] : undefined;
		return u !== undefined && u !== null && typeof u === 'object' && Number.isFinite(u.value)
			? u : { value: fallback };
	};
	let strengthU;
	if (Number.isFinite(options.strength)) {
		strengthU = { value: Math.min(1, Math.max(0, options.strength)) };
	} else {
		strengthU = pickFinite('uCloudShadowStrength', 0.35);
	}
	let scaleU;
	if (Number.isFinite(options.scale) && options.scale > 0) scaleU = { value: options.scale };
	else {
		scaleU = pickFinite('uCloudShadowScale', 1);
		if (!(scaleU.value > 0)) scaleU = { value: 1 };
	}
	const dirIn = options.dir !== undefined ? options.dir : options.direction;
	let dirU;
	if (Array.isArray(dirIn) && dirIn.length >= 3 &&
		Number.isFinite(dirIn[0]) && Number.isFinite(dirIn[1]) && Number.isFinite(dirIn[2])) {
		dirU = { value: new Vector3(dirIn[0], dirIn[1], dirIn[2]) };
	} else if (dirIn !== undefined && dirIn !== null && Number.isFinite(dirIn.x) &&
		Number.isFinite(dirIn.y) && Number.isFinite(dirIn.z)) {
		dirU = { value: new Vector3(dirIn.x, dirIn.y, dirIn.z) };
	} else {
		dirU = pick('uCloudShadowDir', () => ({ value: new Vector3(0, 1, 0) }));
	}
	return {
		uWindOff: pick('uWindOff', () => ({ value: new Vector2(0, 0) })),
		uCloudParams: pick('uCloudParams', () => ({ value: new Vector4(0.42, 0.24, 0.92, 0.9) })),
		uCloudParams2: pick('uCloudParams2', () => ({ value: new Vector4(1, 0.65, 0.4, 0.55) })),
		...(source !== null && source.uCloudStretch !== undefined ? { uCloudStretch: source.uCloudStretch } : {}),
		uCloudStructure: pick('uCloudStructure', () => ({ value: new Vector4(0, 0.25, 0, 0) })),
		uCloudCover: pick('uCloudCover', () => ({ value: new Vector3() })),
		uCloudLayer: pick('uCloudLayer', () => ({ value: new Vector2() })),
		uCloudShadowDir: dirU,
		uCloudShadowStrength: strengthU,
		uCloudShadowScale: scaleU
	};
}

/** Нормализация options.cloudShadows: true | {enabled:true,...} | off → null. */
function _tfResolveCloudShadows(input) {
	if (input === undefined || input === null || input === false) return null;
	if (input === true) return { enabled: true };
	if (typeof input !== 'object') {
		console.warn('ThreeForge: terrain cloudShadows ожидает boolean или объект '
			+ '{ enabled, strength, scale }; тени облаков выключены');
		return null;
	}
	return input.enabled === true ? input : null;
}

/**
 * Живые униформы detail-патча. options.textures = {grass:{map,normalMap}, ...};
 * пропущенные слоты — нейтральные заглушки (белая карта / плоская нормаль).
 * Параметры бленда: из options.terrain (waterLevel/amplitude) ИЛИ options.blend
 * ({sandEdge, slopeRock, snowStart, snowEnd}) + options.yOffset (сдвиг мира).
 */
function createTerrainDetailUniforms(options = {}) {
	const sets = options.textures !== undefined && options.textures !== null ? options.textures : {};
	const slot = (kind) => {
		const s = sets[kind];
		return {
			map: s !== undefined && s !== null && s.map !== undefined && s.map !== null ? s.map : _tfGetWhiteTex(),
			normalMap: s !== undefined && s !== null && s.normalMap !== undefined && s.normalMap !== null ? s.normalMap : _tfGetFlatNormalTex()
		};
	};
	const g = slot('grass'), r = slot('rock'), sn = slot('snow'), sa = slot('sand');
	const terrain = options.terrain !== undefined && options.terrain !== null ? options.terrain : null;
	const yOffset = options.yOffset !== undefined ? options.yOffset : 0;
	const amp = terrain !== null && Number.isFinite(terrain.amplitude) ? terrain.amplitude : 40;
	const wl = terrain !== null && Number.isFinite(terrain.waterLevel) ? terrain.waterLevel : -6;
	const blend = options.blend !== undefined && options.blend !== null ? options.blend : {};
	const sandEdge = (blend.sandEdge !== undefined ? blend.sandEdge : wl + 1.5) + yOffset;
	const slopeRock = blend.slopeRock !== undefined ? blend.slopeRock : 0.35;
	const snowStart = (blend.snowStart !== undefined ? blend.snowStart : amp * 0.72) + yOffset;
	const snowEnd = (blend.snowEnd !== undefined ? blend.snowEnd : amp * 0.92) + yOffset;
	const rough = options.rough !== undefined && options.rough !== null ? options.rough : [0.92, 0.78, 0.5, 0.85];
	return {
		uTfGrassMap: { value: g.map }, uTfGrassNrm: { value: g.normalMap },
		uTfRockMap: { value: r.map }, uTfRockNrm: { value: r.normalMap },
		uTfSnowMap: { value: sn.map }, uTfSnowNrm: { value: sn.normalMap },
		uTfSandMap: { value: sa.map }, uTfSandNrm: { value: sa.normalMap },
		uTfTerrainParams: { value: new Vector4(sandEdge, slopeRock, snowStart, Math.max(snowEnd, snowStart + 1e-3)) },
		uTfTerrainParams2: { value: new Vector4(
			options.texWorldSize !== undefined ? options.texWorldSize : 6,
			options.detail !== undefined ? options.detail : 0.75,
			options.normalStrength !== undefined ? options.normalStrength : 1,
			options.roughMix !== undefined ? options.roughMix : 0.85) },
		uTfTerrainRough: { value: new Vector4(
			rough[0] !== undefined ? rough[0] : 0.92,
			rough[1] !== undefined ? rough[1] : 0.78,
			rough[2] !== undefined ? rough[2] : 0.5,
			rough[3] !== undefined ? rough[3] : 0.85) }
	};
}

/**
 * Живые униформы splat-слоя (RGBA-карта [grass, rock, sand, dirt]).
 * options.texture — готовый DataTexture из createTerrainSplatmap.
 * @param {{texture:THREE.Texture, chunkSize?:number, strength?:number,
 *   tiling?:number, dirtStrength?:number, soilColor?:number[], jitter?:number}} [options]
 * @returns {object} униформы для installTerrainDetailPatch/createTerrainMaterial.
 */
function createTerrainSplatUniforms(options = {}) {
	if (options === null || options === undefined) options = {};
	const tex = options.texture !== undefined && options.texture !== null
		? options.texture
		: (options.splatmap !== undefined && options.splatmap !== null ? options.splatmap : null);
	if (tex === null || tex.isTexture !== true) {
		throw new Error('createTerrainSplatUniforms: нужен texture (DataTexture из createTerrainSplatmap)');
	}
	let soil = options.soilColor !== undefined && options.soilColor !== null
		? options.soilColor : [0.52, 0.36, 0.22];
	if (typeof soil === 'object' && !Array.isArray(soil)) soil = [soil.r, soil.g, soil.b];
	if (!Array.isArray(soil) || soil.length < 3) soil = [0.52, 0.36, 0.22];
	return {
		uTfSplatmap: { value: tex },
		uTfSplatParams: { value: new Vector4(
			options.chunkSize !== undefined ? options.chunkSize : 64,
			options.strength !== undefined ? options.strength : 1,
			options.tiling !== undefined ? options.tiling : 0.35,
			options.dirtStrength !== undefined ? options.dirtStrength : 0.85) },
		uTfSplatParams2: { value: new Vector4(
			Number.isFinite(soil[0]) ? soil[0] : 0.52,
			Number.isFinite(soil[1]) ? soil[1] : 0.36,
			Number.isFinite(soil[2]) ? soil[2] : 0.22,
			options.jitter !== undefined ? options.jitter : 0.08) }
	};
}

/**
 * Патч детализации для MeshStandard/PhysicalMaterial (и других материалов с
 * чанками map/roughness/normal — проверяется наличие тегов, иначе warning).
 * options.splatmap (DataTexture или {texture,...}) добавляет splat-слой:
 * веса [grass, rock, sand, dirt] смешиваются с процедурными, dirt форсируется
 * раскопками (createTerrainSplatmap).
 * @param {THREE.Material} material
 * @param {object} [options] те же поля, что у createTerrainDetailUniforms.
 * @returns {THREE.Material} тот же материал (патчуется на месте).
 */
function installTerrainDetailPatch(material, options = {}) {
	if (material === undefined || material === null) return material;
	if (material.__tfTerrainDetailPatched === true) return material;
	let splatUniforms = options.splatUniforms !== undefined && options.splatUniforms !== null
		? options.splatUniforms : null;
	if (splatUniforms === null) {
		const input = options.splatmap;
		if (input !== undefined && input !== null && input !== false) {
			const s = input.isTexture === true ? { texture: input } : input;
			if (s !== null && typeof s === 'object' && s.texture !== undefined && s.texture !== null) {
				splatUniforms = createTerrainSplatUniforms(s);
			} else {
				console.warn('ThreeForge: terrain splat patch — options.splatmap без texture; splatmap отключён');
			}
		}
	}
	const useSplat = splatUniforms !== null;
	const cloudShadowSettings = _tfResolveCloudShadows(options.cloudShadows);
	const useCloudShadow = cloudShadowSettings !== null;
	let cloudShadowUniforms = null;
	if (useCloudShadow) {
		if (options.cloudShadowUniforms !== undefined && options.cloudShadowUniforms !== null) {
			cloudShadowUniforms = options.cloudShadowUniforms;
		} else {
			const shadowOpts = Object.assign({}, cloudShadowSettings);
			if (shadowOpts.uniforms === undefined || shadowOpts.uniforms === null) {
				if (options.cloudUniforms !== undefined && options.cloudUniforms !== null) {
					shadowOpts.uniforms = options.cloudUniforms;
				} else if (options.cloudLayer !== undefined && options.cloudLayer !== null) {
					shadowOpts.uniforms = options.cloudLayer;
				} else if (options.clouds !== undefined && options.clouds !== null) {
					shadowOpts.uniforms = options.clouds;
				}
			}
			cloudShadowUniforms = createTerrainCloudShadowUniforms(shadowOpts);
		}
	}
	const detailOptions = useSplat && options.detail === false && options.uniforms === undefined
		? Object.assign({}, options, { detail: 1 }) : options;
	const uniforms = options.uniforms !== undefined && options.uniforms !== null
		? options.uniforms
		: createTerrainDetailUniforms(detailOptions);
	material.__tfTerrainDetailPatched = true;
	material.__tfTerrainUniforms = uniforms;
	if (useSplat) material.__tfTerrainSplatUniforms = splatUniforms;
	if (useCloudShadow) material.__tfTerrainCloudShadowUniforms = cloudShadowUniforms;
	tfAddProgramCacheKey(material, 'terrainDetail');
	if (useSplat) tfAddProgramCacheKey(material, 'terrainSplat');
	if (useCloudShadow) {
		tfAddProgramCacheKey(material, 'terrainCloudShadow');
		if (material.defines === undefined || material.defines === null) material.defines = {};
		material.defines.TF_CLOUD_SHADOWS = '1';
		if (cloudShadowUniforms.uCloudStretch !== undefined) material.defines.TF_CLOUD_STREAKS = '1';
	}
	const replayOptions = Object.assign({}, options, { uniforms });
	if (useSplat) replayOptions.splatUniforms = splatUniforms;
	if (useCloudShadow) {
		replayOptions.cloudShadows = Object.assign({}, cloudShadowSettings, { enabled: true });
		replayOptions.cloudShadowUniforms = cloudShadowUniforms;
	}
	tfRecordPatch(material, {
		name: 'terrainDetail',
		replay: (copy) => installTerrainDetailPatch(copy, replayOptions)
	});
	const detailGLSL = TF_TERRAIN_DETAIL_GLSL + (useSplat ? '\n' + TF_TERRAIN_SPLAT_GLSL : '');
	const colorGLSL = useSplat ? TF_TERRAIN_SPLAT_COLOR : TF_TERRAIN_DETAIL_COLOR;
	const roughGLSL = TF_TERRAIN_DETAIL_ROUGH + (useSplat ? '\n' + TF_TERRAIN_SPLAT_ROUGH : '');
	const cloudGLSL = useCloudShadow
		? '\n' + TF_CLOUD_DENSITY_GLSL + '\n' + TF_TERRAIN_CLOUD_SHADOW_GLSL : '';
	const cloudColorGLSL = useCloudShadow ? '\n' + TF_TERRAIN_CLOUD_SHADOW_COLOR : '';
	tfChainOnBeforeCompile(material, function (shader) {
		for (const key in uniforms) shader.uniforms[key] = uniforms[key];
		if (useSplat) {
			for (const key in splatUniforms) shader.uniforms[key] = splatUniforms[key];
		}
		if (useCloudShadow) {
			for (const key in cloudShadowUniforms) shader.uniforms[key] = cloudShadowUniforms[key];
		}
		const vCommon = '#include <common>';
		const vProj = '#include <project_vertex>';
		const fCommon = '#include <common>';
		const fColor = '#include <color_fragment>';
		const fRough = '#include <roughnessmap_fragment>';
		const fNormal = '#include <normal_fragment_maps>';
		if (shader.vertexShader.indexOf(vCommon) === -1 || shader.vertexShader.indexOf(vProj) === -1 ||
			shader.fragmentShader.indexOf(fCommon) === -1 || shader.fragmentShader.indexOf(fColor) === -1 ||
			shader.fragmentShader.indexOf(fRough) === -1 || shader.fragmentShader.indexOf(fNormal) === -1) {
			console.warn('ThreeForge: terrain detail patch — нужные чанки не найдены ' +
				'(ожидается MeshStandard/PhysicalMaterial); материал останется без детализации');
			return;
		}
		shader.vertexShader = shader.vertexShader
			.replace(vCommon, vCommon + '\nvarying vec3 vTfTWorld;\nvarying vec3 vTfTNrm;')
			.replace(vProj, vProj + '\n' + TF_TERRAIN_DETAIL_VERT);
		shader.fragmentShader = shader.fragmentShader
			.replace(fCommon, fCommon + '\n' + detailGLSL + cloudGLSL)
			.replace(fColor, fColor + '\n' + colorGLSL + cloudColorGLSL)
			.replace(fRough, fRough + '\n' + roughGLSL)
			.replace(fNormal, fNormal + '\n' + TF_TERRAIN_DETAIL_NORMAL);
	});
	return material;
}

/**
 * Готовый материал террейна: MeshStandardMaterial (vertexColors) + патч
 * детализации + (опционально) туман и CSM-тени.
 *
 * @param {object} [options]
 * @param {Terrain} [options.terrain] источник параметров бленда (waterLevel, amplitude).
 * @param {number} [options.yOffset=0] вертикальный сдвиг чанков (мировой Y).
 * @param {object|false} [options.textures] {grass,rock,snow,sand} → {map, normalMap};
 *   undefined/true — сгенерировать процедурно; false — материал БЕЗ detail-патча.
 * @param {number|false} [options.detail=0.75] сила детали (0..1); false — без патча.
 * @param {number} [options.normalStrength=1] сила микрорельефа нормали.
 * @param {number} [options.texWorldSize=6] мировых единиц на тайл текстуры.
 * @param {number} [options.roughMix=0.85] доля per-layer roughness.
 * @param {number[]} [options.rough] [grass, rock, snow, sand].
 * @param {number} [options.textureSize=256] размер генерируемых текстур.
 * @param {number} [options.textureSeed=1337] seed генератора текстур.
 * @param {'detail'|'albedo'} [options.textureMode='detail']
 * @param {number} [options.textureNormalStrength=2.2] normalStrength генерируемых текстур (R3).
 * @param {number} [options.textureContrast] контраст генерируемых текстур (R3).
 * @param {number} [options.textureAnisotropy] анизотропия генерируемых текстур (R3).
 * @param {FogManager|null} [options.fog] установить installFogPatch.
 * @param {boolean} [options.sunShadow=true] установить installSunShadowPatch (CSM).
 * @param {object} [options.blend] {sandEdge, slopeRock, snowStart, snowEnd} —
 *   ручные пороги бленда (иначе из terrain).
 * @param {THREE.DataTexture|{texture:THREE.DataTexture, chunkSize?:number,
 *   strength?:number, tiling?:number, dirtStrength?:number}} [options.splatmap]
 *   RGBA-карта [grass, rock, sand, dirt] из createTerrainSplatmap.
 * @param {boolean|{enabled?:boolean, strength?:number, scale?:number,
 *   dir?:THREE.Vector3|number[], uniforms?:object, cloudLayer?:object}} [options.cloudShadows]
 *   тени облаков на террейне (шаг 4.4). true или {enabled:true,...}; при
 *   enabled материал получает define TF_CLOUD_SHADOWS и uniforms
 *   uCloudShadowDir/uCloudShadowStrength/uCloudShadowScale. uWindOff/
 *   uCloudParams/uCloudParams2 переиспользуются из options.cloudLayer
 *   (обычно CloudLayer) — иначе берутся нейтральные дефолты облаков.
 * @param {object} [options.cloudLayer] CloudLayer (или {uniforms}) — источник
 *   живых униформ облаков для теней.
 * Плюс стандартные поля MeshStandardMaterial: color, roughness, metalness,
 * side, flatShading, dithering, vertexColors.
 * @returns {THREE.MeshStandardMaterial} material.tfTerrain — API рантайм-правок.
 */
function createTerrainMaterial(options = {}) {
	const splatInput = options.splatmap;
	const wantSplat = splatInput !== undefined && splatInput !== null && splatInput !== false &&
		(splatInput.isTexture === true ||
			(typeof splatInput === 'object' && splatInput.texture !== undefined && splatInput.texture !== null));
	const wantDetail = options.textures !== false && options.detail !== false;
	const wantCloudShadow = _tfResolveCloudShadows(options.cloudShadows) !== null;
	const wantPatch = wantDetail || wantSplat || wantCloudShadow;
	let sets = null;
	let ownedTextures = null;
	if (wantDetail) {
		if (typeof options.textures === 'object' && options.textures !== null) {
			sets = options.textures;
		} else {
			const size = options.textureSize !== undefined ? options.textureSize : 256;
			const seedBase = options.textureSeed !== undefined ? options.textureSeed : 1337;
			const mode = options.textureMode !== undefined ? options.textureMode : 'detail';
			sets = {};
			ownedTextures = [];
			const kinds = ['grass', 'rock', 'snow', 'sand'];
			for (let i = 0; i < kinds.length; i++) {
				const set = createTerrainTextureSet(kinds[i], size, {
					seed: seedBase + i * 1013, mode,
					normalStrength: options.textureNormalStrength !== undefined ? options.textureNormalStrength : 2.2,
					contrast: options.textureContrast,
					anisotropy: options.textureAnisotropy
				});
				sets[kinds[i]] = set;
				ownedTextures.push(set.map, set.normalMap);
			}
		}
	}
	const material = new MeshStandardMaterial({
		color: options.color !== undefined ? options.color : 0xffffff,
		roughness: options.roughness !== undefined ? options.roughness : 0.95,
		metalness: options.metalness !== undefined ? options.metalness : 0,
		vertexColors: options.vertexColors !== undefined ? options.vertexColors : true,
		flatShading: options.flatShading === true,
		dithering: options.dithering !== undefined ? options.dithering : true,
		side: options.side !== undefined ? options.side : THREE.FrontSide
	});
	material.name = 'tfTerrainMaterial';
	if (wantPatch) {
		const patchOptions = Object.assign({}, options, { textures: sets });
		if (!wantDetail && !wantSplat) patchOptions.detail = false;
		if (wantSplat && patchOptions.detail === false) patchOptions.detail = 1;
		installTerrainDetailPatch(material, patchOptions);
	}
	if (options.fog !== undefined && options.fog !== null) installFogPatch(material, options.fog);
	if (options.sunShadow !== false) installSunShadowPatch(material);

	const uniforms = material.__tfTerrainUniforms !== undefined ? material.__tfTerrainUniforms : null;
	const splatUniforms = material.__tfTerrainSplatUniforms !== undefined ? material.__tfTerrainSplatUniforms : null;
	const cloudShadowUniforms = material.__tfTerrainCloudShadowUniforms !== undefined
		? material.__tfTerrainCloudShadowUniforms : null;
	const setParam2 = (idx, v) => {
		if (uniforms !== null && Number.isFinite(v)) uniforms.uTfTerrainParams2.value.setComponent(idx, v);
		return material.tfTerrain;
	};
	material.tfTerrain = {
		uniforms, sets, ownedTextures,
		setDetail(v) { return setParam2(1, v); },
		setNormalStrength(v) { return setParam2(2, v); },
		setTexWorldSize(v) { return setParam2(0, v); },
		setRoughMix(v) { return setParam2(3, v); },
		/** Ручная правка порогов бленда (мировой Y, yOffset уже учтён). */
		setBlend(b) {
			if (uniforms === null || b === undefined || b === null) return material.tfTerrain;
			const p = uniforms.uTfTerrainParams.value;
			if (b.sandEdge !== undefined) p.x = b.sandEdge;
			if (b.slopeRock !== undefined) p.y = b.slopeRock;
			if (b.snowStart !== undefined) p.z = b.snowStart;
			if (b.snowEnd !== undefined) p.w = Math.max(b.snowEnd, p.z + 1e-3);
			return material.tfTerrain;
		},
		/** Заменить текстуры слоя ('grass'|'rock'|'snow'|'sand') на рантайме. */
		setTexture(kind, set) {
			if (uniforms === null || set === undefined || set === null) return material.tfTerrain;
			const cap = kind.charAt(0).toUpperCase() + kind.slice(1);
			const mapU = uniforms['uTf' + cap + 'Map'];
			const nrmU = uniforms['uTf' + cap + 'Nrm'];
			if (mapU === undefined || nrmU === undefined) {
				console.warn('ThreeForge: tfTerrain.setTexture — неизвестный слой "' + kind + '"');
				return material.tfTerrain;
			}
			if (set.map !== undefined && set.map !== null) mapU.value = set.map;
			if (set.normalMap !== undefined && set.normalMap !== null) nrmU.value = set.normalMap;
			return material.tfTerrain;
		},
		...(cloudShadowUniforms !== null ? {
			cloudShadows: { uniforms: cloudShadowUniforms },
			/** Рантайм-правка теней облаков: {direction|dir, strength, scale}. */
			setCloudShadow(s) {
				if (s === undefined || s === null || typeof s !== 'object') return material.tfTerrain;
				const d = cloudShadowUniforms.uCloudShadowDir.value;
				const src = s.dir !== undefined ? s.dir : s.direction;
				if (src !== undefined && src !== null) {
					if (Array.isArray(src) && src.length >= 3) {
						d.set(src[0], src[1], src[2]);
					} else if (Number.isFinite(src.x) && Number.isFinite(src.y) && Number.isFinite(src.z)) {
						d.set(src.x, src.y, src.z);
					} else {
						console.warn('ThreeForge: tfTerrain.setCloudShadow — dir ожидает Vector3 или [x,y,z]');
					}
				}
				if (Number.isFinite(s.strength)) {
					cloudShadowUniforms.uCloudShadowStrength.value = Math.min(1, Math.max(0, s.strength));
				}
				if (Number.isFinite(s.scale) && s.scale > 0) {
					cloudShadowUniforms.uCloudShadowScale.value = s.scale;
				}
				return material.tfTerrain;
			}
		} : {}),
		...(splatUniforms !== null ? {
			splat: { uniforms: splatUniforms, get texture() { return splatUniforms.uTfSplatmap.value; } },
			/** Заменить splat-карту и/или её параметры на рантайме. */
			setSplatmap(texture, settings) {
				if (texture !== undefined && texture !== null) splatUniforms.uTfSplatmap.value = texture;
				if (settings !== undefined && settings !== null && typeof settings === 'object') {
					const p = splatUniforms.uTfSplatParams.value;
					const p2 = splatUniforms.uTfSplatParams2.value;
					if (Number.isFinite(settings.chunkSize)) p.x = settings.chunkSize;
					if (Number.isFinite(settings.strength)) p.y = settings.strength;
					if (Number.isFinite(settings.tiling)) p.z = settings.tiling;
					if (Number.isFinite(settings.dirtStrength)) p.w = settings.dirtStrength;
					if (Number.isFinite(settings.jitter)) p2.w = settings.jitter;
				}
				return material.tfTerrain;
			}
		} : {})
	};
	return material;
}

const TF_SWAY_TIME = { value: 0 };

const TF_SWAY_GLSL = `
uniform float tfSwayTime;
uniform vec4 tfSwayParams; // (strength, speed, freq, maskHeight)
`;

const TF_SWAY_VERT = `
vec4 tfSwayW4 = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
	tfSwayW4 = instanceMatrix * tfSwayW4;
#endif
tfSwayW4 = modelMatrix * tfSwayW4;
float tfSwayMask = pow( clamp( position.y / max( tfSwayParams.w, 1e-3 ), 0.0, 1.0 ), 1.4 );
float tfSwayPh = tfSwayW4.x * tfSwayParams.z + tfSwayW4.z * tfSwayParams.z * 0.77;
float tfSwayS = sin( tfSwayTime * tfSwayParams.y + tfSwayPh ) * 0.65
	+ sin( tfSwayTime * tfSwayParams.y * 1.93 + tfSwayPh * 1.71 ) * 0.35;
transformed.x += tfSwayS * tfSwayParams.x * tfSwayMask;
transformed.z += tfSwayS * tfSwayParams.x * 0.55 * tfSwayMask;
`;

/**
 * Патч «ветра» для любого материала с #include <begin_vertex>
 * (Lambert/Standard/Physical). timeUniform — общий {value} clock.
 */
function installSwayPatch(material, options = {}) {
	if (material === undefined || material === null) return material;
	if (material.__tfSwayPatched === true) return material;
	const uniforms = options.uniforms !== undefined && options.uniforms !== null ? options.uniforms : {
		tfSwayTime: options.timeUniform !== undefined && options.timeUniform !== null ? options.timeUniform : TF_SWAY_TIME,
		tfSwayParams: { value: new Vector4(
			options.strength !== undefined ? options.strength : 0.1,
			options.speed !== undefined ? options.speed : 1.6,
			options.freq !== undefined ? options.freq : 0.45,
			options.maskHeight !== undefined ? options.maskHeight : 1) }
	};
	material.__tfSwayPatched = true;
	material.__tfSwayUniforms = uniforms;
	tfAddProgramCacheKey(material, 'sway');
	tfRecordPatch(material, { name: 'sway', replay: (copy) => installSwayPatch(copy, Object.assign({}, options, { uniforms })) });
	tfChainOnBeforeCompile(material, function (shader) {
		shader.uniforms.tfSwayTime = uniforms.tfSwayTime;
		shader.uniforms.tfSwayParams = uniforms.tfSwayParams;
		const vCommon = '#include <common>';
		const vBegin = '#include <begin_vertex>';
		if (shader.vertexShader.indexOf(vCommon) === -1 || shader.vertexShader.indexOf(vBegin) === -1) {
			console.warn('ThreeForge: sway patch — чанки <common>/<begin_vertex> не найдены, материал останется без ветра');
			return;
		}
		shader.vertexShader = shader.vertexShader
			.replace(vCommon, vCommon + '\n' + TF_SWAY_GLSL)
			.replace(vBegin, vBegin + '\n' + TF_SWAY_VERT);
	});
	return material;
}

function _tfColorize(geo, color) {
	const c = color.isColor === true ? color : new Color(color);
	const count = geo.attributes.position.count;
	const arr = new Float32Array(count * 3);
	for (let i = 0; i < count; i++) {
		arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
	}
	geo.setAttribute('color', new BufferAttribute(arr, 3));
	return geo;
}

function _tfMergeGeometries(parts) {
	const geos = [];
	let total = 0;
	let allUv = true;
	for (let i = 0; i < parts.length; i++) {
		const g = parts[i].index !== null ? parts[i].toNonIndexed() : parts[i];
		if (g.attributes.normal === undefined) g.computeVertexNormals();
		if (g.attributes.color === undefined) _tfColorize(g, 0xffffff);
		if (g.attributes.uv === undefined) allUv = false;
		total += g.attributes.position.count;
		geos.push(g);
	}
	const pos = new Float32Array(total * 3);
	const nrm = new Float32Array(total * 3);
	const col = new Float32Array(total * 3);
	const uv = allUv ? new Float32Array(total * 2) : null;
	let vo = 0;
	for (let i = 0; i < geos.length; i++) {
		const g = geos[i];
		const c = g.attributes.position.count;
		pos.set(g.attributes.position.array.subarray(0, c * 3), vo * 3);
		nrm.set(g.attributes.normal.array.subarray(0, c * 3), vo * 3);
		col.set(g.attributes.color.array.subarray(0, c * 3), vo * 3);
		if (uv !== null) uv.set(g.attributes.uv.array.subarray(0, c * 2), vo * 2);
		vo += c;
	}
	const merged = new BufferGeometry();
	merged.setAttribute('position', new BufferAttribute(pos, 3));
	merged.setAttribute('normal', new BufferAttribute(nrm, 3));
	merged.setAttribute('color', new BufferAttribute(col, 3));
	if (uv !== null) merged.setAttribute('uv', new BufferAttribute(uv, 2));
	merged.computeBoundingSphere();
	return merged;
}

/** Ёлка: ствол-цилиндр + ярусы конусов (вершинные цвета, ~60 треуг.). */
function createTreeGeometry(options = {}) {
	const h = options.height !== undefined ? options.height : 3.6;
	const tiers = Math.max(1, options.tiers !== undefined ? options.tiers : 3);
	const trunkColor = new Color(options.trunkColor !== undefined ? options.trunkColor : 0x59412c);
	const leafColor = new Color(options.leafColor !== undefined ? options.leafColor : 0x2f5d24);
	const leafTip = new Color(options.leafTipColor !== undefined ? options.leafTipColor : 0x52873c);
	const trunkH = h * 0.38;
	const parts = [];
	const trunk = new THREE.CylinderGeometry(h * 0.032, h * 0.058, trunkH, 6, 1, false);
	trunk.translate(0, trunkH * 0.5, 0);
	_tfColorize(trunk, trunkColor);
	parts.push(trunk);
	const coneH = h * 0.34;
	for (let i = 0; i < tiers; i++) {
		const t = tiers > 1 ? i / (tiers - 1) : 0;
		const r = h * 0.30 * (1 - t * 0.38);
		const ch = coneH * (1 - t * 0.18);
		const yBase = trunkH * 0.62 + i * coneH * 0.52;
		const cone = new THREE.ConeGeometry(r, ch, 8, 1, false);
		cone.translate(0, yBase + ch * 0.5, 0);
		_tfColorize(cone, leafColor.clone().lerp(leafTip, t * 0.55));
		parts.push(cone);
	}
	return _tfMergeGeometries(parts);
}

// Дубли на гранях и UV-швах должны получать одну и ту же деформацию.
function _tfDeformSharedVertices(geo, deform) {
	const pos = geo.attributes.position;
	geo.computeBoundingBox();
	const size = geo.boundingBox.getSize(new Vector3());
	const precision = 1e6 / (Math.max(size.x, size.y, size.z) || 1);
	const shared = new Map();
	for (let i = 0; i < pos.count; i++) {
		const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
		const key = Math.round(x * precision) + ',' + Math.round(y * precision) + ',' + Math.round(z * precision);
		let point = shared.get(key);
		if (point === undefined) {
			point = deform(x, y, z);
			shared.set(key, point);
		}
		pos.setXYZ(i, point[0], point[1], point[2]);
	}
	pos.needsUpdate = true;
	geo.computeVertexNormals();
	geo.computeBoundingBox();
}

/** Валун: замкнутый икосаэдр с шумовым displacement'ом (плоские фасеты). */
function createRockGeometry(options = {}) {
	const r = options.radius !== undefined ? options.radius : 0.5;
	const seed = options.seed !== undefined ? options.seed : 7;
	const base = new THREE.IcosahedronGeometry(r, options.detail !== undefined ? options.detail : 1);
	const g = base.index !== null ? base.toNonIndexed() : base;
	const pos = g.attributes.position;
	const rnd = createPRNG(seed);
	_tfDeformSharedVertices(g, (x, y, z) => {
		const k = 0.82 + rnd() * 0.36;
		return [x * k, y * k * 0.75, z * k];
	});
	const c = new Color(options.color !== undefined ? options.color : 0x6d6a63);
	const col = new Float32Array(pos.count * 3);
	for (let i = 0; i < pos.count; i += 3) {
		const s = 0.82 + rnd() * 0.36;
		for (let j = 0; j < 3; j++) {
			const offset = (i + j) * 3;
			col[offset] = c.r * s; col[offset + 1] = c.g * s; col[offset + 2] = c.b * s * 0.96;
		}
	}
	g.setAttribute('color', new BufferAttribute(col, 3));
	g.computeBoundingSphere();
	return g;
}

/** Куст: несколько смятых икосаэдров-«комков» с вариацией зелени. */
function createBushGeometry(options = {}) {
	const blobs = Math.max(1, options.blobs !== undefined ? options.blobs : 3);
	const r = options.radius !== undefined ? options.radius : 0.34;
	const seed = options.seed !== undefined ? options.seed : 17;
	const base = new Color(options.color !== undefined ? options.color : 0x37592b);
	const lite = new Color(options.colorLight !== undefined ? options.colorLight : 0x4f7c37);
	const rnd = createPRNG(seed);
	const parts = [];
	for (let b = 0; b < blobs; b++) {
		const ico = new THREE.IcosahedronGeometry(r * (0.7 + rnd() * 0.55), 1);
		const g = ico.index !== null ? ico.toNonIndexed() : ico;
		_tfDeformSharedVertices(g, (x, y, z) => {
			const k = 0.85 + rnd() * 0.3;
			return [x * k, y * k * 0.8, z * k];
		});
		g.translate((rnd() - 0.5) * r * 1.7, r * (0.5 + rnd() * 0.35), (rnd() - 0.5) * r * 1.7);
		_tfColorize(g, base.clone().lerp(lite, rnd() * 0.75));
		parts.push(g);
	}
	return _tfMergeGeometries(parts);
}

/** Пучок травы: изогнутые «лезвия» с градиентом корень→кончик (DoubleSide). */
function createGrassGeometry(options = {}) {
	const blades = Math.max(1, options.blades !== undefined ? options.blades : 7);
	const h = options.height !== undefined ? options.height : 0.55;
	const seed = options.seed !== undefined ? options.seed : 3;
	const rnd = createPRNG(seed);
	const base = new Color(options.colorBase !== undefined ? options.colorBase : 0x2b4a1c);
	const tip = new Color(options.colorTip !== undefined ? options.colorTip : 0x5c8a3a);
	const segs = 3;
	const verts = [];
	const cols = [];
	const spread = options.spread !== undefined ? options.spread : 0.16;
	const cScratch = new Color();
	for (let b = 0; b < blades; b++) {
		const bh = h * (0.55 + rnd() * 0.7);
		const ang = rnd() * Math.PI * 2;
		const dirX = Math.cos(ang), dirZ = Math.sin(ang);
		const px = -dirZ, pz = dirX;
		const cx = dirX * spread * (0.25 + rnd() * 0.75);
		const cz = dirZ * spread * (0.25 + rnd() * 0.75);
		const bend = (rnd() - 0.5) * 0.9;
		const w0 = 0.016 + rnd() * 0.016;
		const tint = 0.8 + rnd() * 0.45;
		const row = (s) => {
			const t = s / segs;
			const y = bh * t;
			const lean = bend * t * t * bh * 0.75;
			const w = w0 * (1 - t * 0.92);
			return {
				lx: cx - px * w + dirX * lean, ly: y, lz: cz - pz * w + dirZ * lean,
				rx: cx + px * w + dirX * lean, ry: y, rz: cz + pz * w + dirZ * lean,
				t
			};
		};
		for (let s = 0; s < segs; s++) {
			const a = row(s), bn = row(s + 1);
			cScratch.copy(base).lerp(tip, a.t);
			const c0r = cScratch.r * tint, c0g = cScratch.g * tint, c0b = cScratch.b * tint;
			cScratch.copy(base).lerp(tip, bn.t);
			const c1r = cScratch.r * tint, c1g = cScratch.g * tint, c1b = cScratch.b * tint;
			verts.push(a.lx, a.ly, a.lz, a.rx, a.ry, a.rz, bn.rx, bn.ry, bn.rz);
			cols.push(c0r, c0g, c0b, c0r, c0g, c0b, c1r, c1g, c1b);
			verts.push(a.lx, a.ly, a.lz, bn.rx, bn.ry, bn.rz, bn.lx, bn.ly, bn.lz);
			cols.push(c0r, c0g, c0b, c1r, c1g, c1b, c1r, c1g, c1b);
		}
	}
	const geo = new BufferGeometry();
	geo.setAttribute('position', new BufferAttribute(new Float32Array(verts), 3));
	geo.setAttribute('color', new BufferAttribute(new Float32Array(cols), 3));
	geo.computeVertexNormals();
	geo.computeBoundingSphere();
	return geo;
}

/** Материал растительности по умолчанию: Lambert + vertexColors (+ DoubleSide для травы). */
function createDetailMaterial(type, options = {}) {
	const mat = new THREE.MeshLambertMaterial({
		vertexColors: true,
		side: (type === 'grass' || type === 'flower') ? DoubleSide : THREE.FrontSide
	});
	mat.name = 'tfDetail_' + type;
	// F5: слабый emissive — стилизованный «светящийся» ковёр (цветы/трава) ночью
	if (options.emissive !== undefined && options.emissive !== null) mat.emissive.set(options.emissive);
	if (options.fog !== undefined && options.fog !== null) installFogPatch(mat, options.fog);
	return mat;
}

/* --- GK1: процедурный низполи-меч ----------------------------------- */

/**
 * Стилизованный меч: 4-гранный клинок с остриём, перекрестье, рукоять, навершие.
 * Начало координат — перекрестье (точка хвата); клинок направлен +Y.
 * Для «воткнутых» гигантских мечей в scatterProps используйте baseRotation.
 */
function createSwordGeometry(options = {}) {
	const bladeLength = options.bladeLength !== undefined ? options.bladeLength : 1.05;
	const bladeWidth = options.bladeWidth !== undefined ? options.bladeWidth : 0.085;
	const bladeThickness = options.bladeThickness !== undefined ? options.bladeThickness : 0.022;
	const guardWidth = options.guardWidth !== undefined ? options.guardWidth : 0.34;
	const guardHeight = options.guardHeight !== undefined ? options.guardHeight : 0.045;
	const guardDepth = options.guardDepth !== undefined ? options.guardDepth : 0.035;
	const gripLength = options.gripLength !== undefined ? options.gripLength : 0.24;
	const gripRadius = options.gripRadius !== undefined ? options.gripRadius : 0.019;
	const pommelRadius = options.pommelRadius !== undefined ? options.pommelRadius : 0.045;
	const bladeColor = new Color(options.bladeColor !== undefined ? options.bladeColor : 0xb9c2cf);
	const guardColor = new Color(options.guardColor !== undefined ? options.guardColor : 0x6b5a33);
	const gripColor = new Color(options.gripColor !== undefined ? options.gripColor : 0x3a2b22);
	const parts = [];
	const straight = bladeLength * 0.78;
	const squash = bladeThickness / bladeWidth;
	const blade = new THREE.CylinderGeometry(bladeWidth * 0.72, bladeWidth, straight, 4, 1, false);
	blade.rotateY(Math.PI / 4);
	blade.scale(1, 1, squash);
	blade.translate(0, straight * 0.5, 0);
	_tfColorize(blade, bladeColor);
	parts.push(blade);
	const tipH = bladeLength - straight;
	const tip = new THREE.ConeGeometry(bladeWidth * 0.72, tipH, 4, 1, false);
	tip.rotateY(Math.PI / 4);
	tip.scale(1, 1, squash);
	tip.translate(0, straight + tipH * 0.5, 0);
	_tfColorize(tip, bladeColor);
	parts.push(tip);
	const guard = new THREE.BoxGeometry(guardWidth, guardHeight, guardDepth);
	guard.translate(0, -guardHeight * 0.5, 0);
	_tfColorize(guard, guardColor);
	parts.push(guard);
	const grip = new THREE.CylinderGeometry(gripRadius, gripRadius * 1.12, gripLength, 6, 1, false);
	grip.translate(0, -guardHeight - gripLength * 0.5, 0);
	_tfColorize(grip, gripColor);
	parts.push(grip);
	const pommel = new THREE.IcosahedronGeometry(pommelRadius, 0);
	pommel.translate(0, -guardHeight - gripLength - pommelRadius * 0.6, 0);
	_tfColorize(pommel, guardColor);
	parts.push(pommel);
	const geo = _tfMergeGeometries(parts);
	for (let i = 0; i < parts.length; i++) parts[i].dispose();
	geo.computeBoundingSphere();
	return geo;
}

/* --- GK2: стилизованный кулак для вьюмодели ------------------------- */

/**
 * Низполи-кулак (перчатка): ладонь, блок пальцев, большой палец, манжета.
 * Ориентация: пальцы -Z, тыльная сторона +Z (под хват вертикальной рукояти).
 */
function createFistGeometry(options = {}) {
	const s = options.scale !== undefined ? options.scale : 1;
	const skin = new Color(options.color !== undefined ? options.color : 0xc9a186);
	const cuffColor = new Color(options.cuffColor !== undefined ? options.cuffColor : 0x4a3a2c);
	const parts = [];
	const palm = new THREE.BoxGeometry(0.085, 0.095, 0.105);
	_tfColorize(palm, skin);
	parts.push(palm);
	const fingers = new THREE.BoxGeometry(0.082, 0.052, 0.075);
	fingers.translate(0, 0.028, -0.062);
	_tfColorize(fingers, skin);
	parts.push(fingers);
	const thumb = new THREE.BoxGeometry(0.03, 0.062, 0.036);
	thumb.rotateZ(-0.5);
	thumb.translate(-0.055, 0.012, -0.03);
	_tfColorize(thumb, skin);
	parts.push(thumb);
	const wrist = new THREE.CylinderGeometry(0.036, 0.042, 0.09, 6, 1, false);
	wrist.rotateX(Math.PI / 2);
	wrist.translate(0, -0.01, 0.085);
	_tfColorize(wrist, skin);
	parts.push(wrist);
	const cuff = new THREE.CylinderGeometry(0.05, 0.056, 0.05, 6, 1, false);
	cuff.rotateX(Math.PI / 2);
	cuff.translate(0, -0.012, 0.115);
	_tfColorize(cuff, cuffColor);
	parts.push(cuff);
	const geo = _tfMergeGeometries(parts);
	for (let i = 0; i < parts.length; i++) parts[i].dispose();
	geo.scale(s, s, s);
	geo.computeBoundingSphere();
	return geo;
}

/* --- GK3: цветок для поля деталей ----------------------------------- */

/**
 * Низполи-цветок: стебель (2 перекрещённых квада, как у травы), головка
 * из petal-квадов и сердцевина. Вершинные цвета — под vertexColors деталей;
 * качание совместимо с installSwayPatch (маска по position.y).
 */
function createFlowerGeometry(options = {}) {
	const rnd = tfGameRng(options.seed !== undefined ? options.seed : 11);
	const petals = Math.max(4, options.petals !== undefined ? options.petals | 0 : 5);
	const headR = options.headRadius !== undefined ? options.headRadius : 0.05;
	const stemH = options.stemHeight !== undefined ? options.stemHeight : 0.22;
	const stemColor = new Color(options.stemColor !== undefined ? options.stemColor : 0x4d6b3a);
	const petalColor = new Color(options.petalColor !== undefined ? options.petalColor : 0xe8e4f2);
	const centerColor = new Color(options.centerColor !== undefined ? options.centerColor : 0xe9c86a);
	const parts = [];
	for (let i = 0; i < 2; i++) {
		const q = new THREE.PlaneGeometry(0.016, stemH, 1, 2);
		q.translate(0, stemH * 0.5, 0);
		q.rotateY(i * Math.PI / 2);
		_tfColorize(q, stemColor);
		parts.push(q);
	}
	for (let i = 0; i < petals; i++) {
		const a = (i / petals) * Math.PI * 2 + rnd() * 0.3;
		const p = new THREE.PlaneGeometry(headR * 0.95, headR * 1.25, 1, 1);
		p.translate(0, headR * 0.62, 0);
		p.rotateX(-0.9);
		p.rotateY(a);
		p.translate(0, stemH, 0);
		_tfColorize(p, petalColor);
		parts.push(p);
	}
	const c = new THREE.PlaneGeometry(headR * 0.8, headR * 0.8);
	c.rotateX(-Math.PI / 2);
	c.translate(0, stemH + headR * 0.18, 0);
	_tfColorize(c, centerColor);
	parts.push(c);
	const geo = _tfMergeGeometries(parts);
	for (let i = 0; i < parts.length; i++) parts[i].dispose();
	geo.computeBoundingSphere();
	return geo;
}


function _tfModelNumber(value, fallback, name, min = 0, max = Infinity) {
	const n = value === undefined ? fallback : value;
	if (!Number.isFinite(n) || n < min || n > max) throw new RangeError('createModel: ' + name);
	return n;
}

// Скругление опционально: у обычного box остаются 12 треугольников.
function _tfModelBox(options, path) {
	const nm = (field) => (path !== undefined && path !== '' ? path + ': ' + field : field);
	const w = _tfModelNumber(options.width, 1, nm('width'), 1e-6);
	const h = _tfModelNumber(options.height, 1, nm('height'), 1e-6);
	const d = _tfModelNumber(options.depth, 1, nm('depth'), 1e-6);
	const radius = Math.min(_tfModelNumber(options.bevel, 0, nm('bevel')), Math.min(w, h, d) * 0.4999);
	if (radius === 0) return new THREE.BoxGeometry(w, h, d);
	const segments = Math.floor(_tfModelNumber(options.bevelSegments, 3, nm('bevelSegments'), 1, 12)) * 2 + 1;
	const geo = new THREE.BoxGeometry(1, 1, 1, segments, segments, segments);
	const pos = geo.attributes.position, nrm = geo.attributes.normal, uv = geo.attributes.uv;
	const point = new Vector3(), normal = new Vector3();
	const inset = 0.5 / segments;
	for (let i = 0; i < pos.count; i++) {
		point.fromBufferAttribute(pos, i);
		normal.set(
			Math.sign(point.x) * Math.max(0, Math.abs(point.x) - inset - 1e-8),
			Math.sign(point.y) * Math.max(0, Math.abs(point.y) - inset - 1e-8),
			Math.sign(point.z) * Math.max(0, Math.abs(point.z) - inset - 1e-8)
		).normalize();
		point.set(
			Math.sign(point.x) * (w / 2 - radius) + normal.x * radius,
			Math.sign(point.y) * (h / 2 - radius) + normal.y * radius,
			Math.sign(point.z) * (d / 2 - radius) + normal.z * radius
		);
		// Планарная UV-проекция на каждую грань, согласованная с BoxGeometry.
		if (nrm.getX(i) !== 0) uv.setXY(i, 0.5 - nrm.getX(i) * point.z / d, 0.5 + point.y / h);
		else if (nrm.getY(i) !== 0) uv.setXY(i, 0.5 + point.x / w, 0.5 - nrm.getY(i) * point.z / d);
		else uv.setXY(i, 0.5 + nrm.getZ(i) * point.x / w, 0.5 + point.y / h);
		pos.setXYZ(i, point.x, point.y, point.z);
		nrm.setXYZ(i, normal.x, normal.y, normal.z);
	}
	return geo;
}

function _tfModelFiniteTuple(value, size) {
	if (!Array.isArray(value) || value.length !== size) return false;
	for (let i = 0; i < size; i++) if (!Number.isFinite(value[i])) return false;
	return true;
}

function _tfModelPoints(value, dim, minCount, maxCount, name, nonNegativeX) {
	const label = dim === 2 ? '[x, y]' : '[x, y, z]';
	if (!Array.isArray(value) || value.length < minCount || value.length > maxCount) {
		throw new TypeError('createModel: ' + name + ' — массив ' + minCount + '..' + maxCount + ' точек ' + label);
	}
	for (let i = 0; i < value.length; i++) {
		const p = value[i];
		if (!_tfModelFiniteTuple(p, dim)) {
			throw new TypeError('createModel: ' + name + '[' + i + '] должен быть ' + label);
		}
		if (nonNegativeX === true && p[0] < 0) {
			throw new RangeError('createModel: ' + name + '[' + i + '].x не может быть отрицательным');
		}
	}
	return value;
}

function _tfModelCross2(a, b, c) {
	return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function _tfModelRingSize(points) {
	const last = points[points.length - 1];
	return points[0][0] === last[0] && points[0][1] === last[1] ? points.length - 1 : points.length;
}

function _tfModelRingArea(points, count) {
	let twiceArea = 0;
	for (let i = 1; i < count - 1; i++) twiceArea += _tfModelCross2(points[0], points[i], points[i + 1]);
	return twiceArea;
}

function _tfModelTraceRing(path, points, count, reverse) {
	path.moveTo(points[0][0], points[0][1]);
	for (let i = 1; i < count; i++) {
		const p = points[reverse ? count - i : i];
		path.lineTo(p[0], p[1]);
	}
	path.closePath();
}

function _tfModelCapFaces(rings) {
	const points = [];
	const contours = rings.map(ring => Array.from({ length: _tfModelRingSize(ring) }, (_, i) => {
		const p = ring[i];
		points.push(p);
		return new Vector2(p[0], p[1]);
	}));
	const faces = THREE.ShapeUtils.triangulateShape(contours[0], contours.slice(1));
	const expected = points.length + 2 * rings.length - 4;
	// Earcut может сократить коллинеарные рёбра на перемычке между отверстиями.
	// Возвращаем пропущенные вершины на торец, иначе стык со стенкой имеет T-узлы.
	if (faces.length < expected) {
		let i = 0;
		split: while (i < faces.length) {
			const face = faces[i];
			for (let e = 0; e < 3; e++) {
				const a = face[e], b = face[(e + 1) % 3], c = face[(e + 2) % 3];
				const p = points[a], q = points[b];
				for (let j = 0; j < points.length; j++) {
					if (j === a || j === b || j === c) continue;
					if (_tfModelOnSegment(p, q, points[j]) && _tfModelCross2(p, q, points[j]) === 0) {
						faces[i] = [a, j, c];
						faces.push([j, b, c]);
						continue split;
					}
				}
			}
			i++;
		}
	}
	return { faces, points };
}

function _tfModelRepairExtrudeCaps(geometry, rings, depth, bevel) {
	const lid = geometry.groups[0], sides = geometry.groups[1];
	const count = rings.reduce((sum, ring) => sum + _tfModelRingSize(ring), 0);
	if (lid.count === 6 * (count + 2 * rings.length - 4)) return;
	const { faces, points } = _tfModelCapFaces(rings);
	const capCount = 6 * faces.length;
	const total = capCount + sides.count;
	const positions = new Float32Array(total * 3);
	const normals = new Float32Array(total * 3);
	const uvs = new Float32Array(total * 2);
	let vertex = 0;
	for (const front of [false, true]) {
		const z = front ? depth + bevel : -bevel, normal = front ? 1 : -1;
		for (const face of faces) {
			for (let i = 0; i < 3; i++, vertex++) {
				const [x, y] = points[face[front ? i : 2 - i]];
				positions[vertex * 3] = uvs[vertex * 2] = x;
				positions[vertex * 3 + 1] = uvs[vertex * 2 + 1] = y;
				positions[vertex * 3 + 2] = z;
				normals[vertex * 3 + 2] = normal;
			}
		}
	}
	positions.set(geometry.attributes.position.array.subarray(sides.start * 3), capCount * 3);
	normals.set(geometry.attributes.normal.array.subarray(sides.start * 3), capCount * 3);
	uvs.set(geometry.attributes.uv.array.subarray(sides.start * 2), capCount * 2);
	geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
	geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
	geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
	lid.count = capCount;
	sides.start = capCount;
}

function _tfModelLoft(sections, caps) {
	const count = _tfModelRingSize(sections[0].points);
	const reverse = _tfModelRingArea(sections[0].points, count) < 0;
	const vCount = 2 * count * (sections.length + (caps ? 1 : 0));
	const positions = new Float32Array(vCount * 3);
	const uvs = new Float32Array(vCount * 2);
	const indices = [];
	let vertex = 0;
	const point = (points, i) => points[reverse && i !== 0 ? count - i : i];
	const emit = (p, z, u, v) => {
		positions[vertex * 3] = p[0];
		positions[vertex * 3 + 1] = p[1];
		positions[vertex * 3 + 2] = z;
		uvs[vertex * 2] = u;
		uvs[vertex * 2 + 1] = v;
		vertex++;
	};
	const first = sections[0], last = sections[sections.length - 1];
	const depth = last.z - first.z;
	// Отдельная полоса на каждое ребро: жёсткие углы профиля, общие нормали вдоль полосы.
	for (let i = 0; i < count; i++) {
		const u0 = i / count, u1 = (i + 1) / count;
		for (const { z, points } of sections) {
			const v = (z - first.z) / depth;
			emit(point(points, i), z, u0, v);
			emit(point(points, (i + 1) % count), z, u1, v);
			if (z !== first.z) {
				const a = vertex - 4;
				indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
			}
		}
	}
	if (caps) {
		for (const { z, points } of [first, last]) {
			const start = vertex;
			const cap = _tfModelCapFaces([points]);
			for (const p of cap.points) emit(p, z, p[0], p[1]);
			for (const [a, b, c] of cap.faces) {
				if (z === first.z) indices.push(start + a, start + c, start + b);
				else indices.push(start + a, start + b, start + c);
			}
		}
	}
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
	geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
	geometry.setIndex(indices);
	geometry.computeVertexNormals();
	return geometry;
}

function _tfModelGeometry(type, options, path) {
	const nm = (field) => (path !== undefined && path !== '' ? path + ': ' + field : field);
	const factories = {
		tree: createTreeGeometry, rock: createRockGeometry, bush: createBushGeometry,
		grass: createGrassGeometry, flower: createFlowerGeometry,
		sword: createSwordGeometry, fist: createFistGeometry
	};
	if (Object.hasOwn(factories, type)) return factories[type](options);
	if (type === 'box') return _tfModelBox(options, path);
	// Параметры читаются внутри ветвей: набор полей должен совпадать со
	// спецификацией типа (TF_MODEL_TYPE_SPECS), иначе валидатор и сборщик
	// расходились бы в строгости.
	const segmentsOf = (fallback) => Math.floor(_tfModelNumber(options.segments, fallback, nm('segments'), 3, 128));
	if (type === 'sphere') {
		const segments = segmentsOf(24);
		const radius = _tfModelNumber(options.radius, 0.5, nm('radius'), 1e-6);
		return new THREE.SphereGeometry(radius, segments, Math.max(2, Math.floor(segments / 2)));
	}
	if (type === 'cone') {
		const segments = segmentsOf(24);
		const radius = _tfModelNumber(options.radius, 0.5, nm('radius'), 1e-6);
		const height = _tfModelNumber(options.height, 1, nm('height'), 1e-6);
		return new THREE.ConeGeometry(radius, height, segments);
	}
	if (type === 'cylinder') {
		const segments = segmentsOf(24);
		const radius = _tfModelNumber(options.radius, 0.5, nm('radius'), 1e-6);
		const height = _tfModelNumber(options.height, 1, nm('height'), 1e-6);
		const top = _tfModelNumber(options.radiusTop, radius, nm('radiusTop'));
		const bottom = _tfModelNumber(options.radiusBottom, radius, nm('radiusBottom'));
		if (top === 0 && bottom === 0) throw new RangeError('createModel: ' + nm('cylinder radii'));
		return new THREE.CylinderGeometry(top, bottom, height, segments);
	}
	if (type === 'torus') {
		const radius = _tfModelNumber(options.radius, 0.5, nm('radius'), 1e-6);
		const tube = _tfModelNumber(options.tube, 0.125, nm('tube'), 1e-6);
		const radialSegments = Math.floor(_tfModelNumber(options.radialSegments, 10, nm('radialSegments'), 3, 64));
		const tubularSegments = Math.floor(_tfModelNumber(options.tubularSegments, 24, nm('tubularSegments'), 3, 256));
		const arc = _tfModelNumber(options.arc, Math.PI * 2, nm('arc'), 1e-3, Math.PI * 2);
		return new THREE.TorusGeometry(radius, tube, radialSegments, tubularSegments, arc);
	}
	if (type === 'capsule') {
		const capsuleRadius = _tfModelNumber(options.radius, 0.25, nm('radius'), 1e-6);
		const length = _tfModelNumber(options.length, 0.5, nm('length'), 0);
		const capSegments = Math.floor(_tfModelNumber(options.capSegments, 6, nm('capSegments'), 1, 32));
		const radialSegments = Math.floor(_tfModelNumber(options.radialSegments, 14, nm('radialSegments'), 3, 128));
		return new THREE.CapsuleGeometry(capsuleRadius, length, capSegments, radialSegments);
	}
	if (type === 'plane') {
		const width = _tfModelNumber(options.width, 1, nm('width'), 1e-6);
		const height = _tfModelNumber(options.height, 1, nm('height'), 1e-6);
		const widthSegments = Math.floor(_tfModelNumber(options.widthSegments, 1, nm('widthSegments'), 1, 64));
		const heightSegments = Math.floor(_tfModelNumber(options.heightSegments, 1, nm('heightSegments'), 1, 64));
		return new THREE.PlaneGeometry(width, height, widthSegments, heightSegments);
	}
	if (type === 'lathe') {
		const points = _tfModelPoints(options.points, 2, 2, 128, nm('points'), true);
		const segments = segmentsOf(20);
		const phiStart = _tfModelNumber(options.phiStart, 0, nm('phiStart'), 0, Math.PI * 2);
		const phiLength = _tfModelNumber(options.phiLength, Math.PI * 2, nm('phiLength'), 1e-3, Math.PI * 2);
		return new THREE.LatheGeometry(points.map(p => new Vector2(p[0], p[1])), segments, phiStart, phiLength);
	}
	if (type === 'extrude') {
		const points = _tfModelPoints(options.points, 2, 3, 256, nm('points'));
		const depth = _tfModelNumber(options.depth, 1, nm('depth'), 1e-6);
		const bevel = _tfModelNumber(options.bevel, 0, nm('bevel'), 0);
		const bevelSegments = Math.floor(_tfModelNumber(options.bevelSegments, 2, nm('bevelSegments'), 1, 8));
		const curveSegments = Math.floor(_tfModelNumber(options.curveSegments, 4, nm('curveSegments'), 1, 64));
		const shape = new THREE.Shape();
		const holes = options.holes;
		if (holes?.length) {
			const count = _tfModelRingSize(points);
			_tfModelTraceRing(shape, points, count, _tfModelRingArea(points, count) > 0);
			for (const ring of holes) {
				const hole = new THREE.Path();
				const size = _tfModelRingSize(ring);
				_tfModelTraceRing(hole, ring, size, _tfModelRingArea(ring, size) < 0);
				shape.holes.push(hole);
			}
		} else _tfModelTraceRing(shape, points, points.length, false);
		const geometry = new THREE.ExtrudeGeometry(shape, {
			depth, steps: 1, bevelEnabled: bevel > 0,
			bevelThickness: bevel, bevelSize: bevel, bevelSegments, curveSegments
		});
		if (holes?.length) _tfModelRepairExtrudeCaps(geometry, [points, ...holes], depth, bevel);
		return geometry;
	}
	if (type === 'loft') return _tfModelLoft(options.sections, options.caps ?? true);
	if (type === 'tube') {
		const points = _tfModelPoints(options.points, 3, 2, 256, nm('points'));
		const tubeRadius = _tfModelNumber(options.radius, 0.05, nm('radius'), 1e-6);
		const tubularSegments = Math.floor(_tfModelNumber(options.tubularSegments, 32, nm('tubularSegments'), 1, 512));
		const radialSegments = Math.floor(_tfModelNumber(options.radialSegments, 8, nm('radialSegments'), 3, 64));
		const closed = options.closed === true;
		const curve = new THREE.CatmullRomCurve3(points.map(p => new Vector3(p[0], p[1], p[2])), closed, 'centripetal', 0.5);
		return new THREE.TubeGeometry(curve, tubularSegments, tubeRadius, radialSegments, closed);
	}
	throw new Error('createModel: ' + nm('неизвестный type ' + type));
}

// mirror: ось или массив осей; копия отражается относительно плоскости axis = 0 родителя.
function _tfModelMirrorAxes(value) {
	return Array.isArray(value) ? [...new Set(value)] : [value];
}

// repeat: count копий детали вдоль линии (line) или по кругу/спирали (circle).
function _tfModelRepeat(value) {
	if (value === undefined || value.count === 1) return null;
	return {
		count: value.count ?? 2, mode: value.mode ?? 'line',
		step: value.step ?? null, rotateStep: value.rotateStep ?? null,
		axis: value.axis ?? 'y', center: value.center ?? null,
		arc: value.arc ?? Math.PI * 2, orient: value.orient ?? true
	};
}

function _tfModelTransform(object, options) {
	if (options.position !== undefined) object.position.fromArray(options.position);
	if (options.rotation !== undefined) {
		const [x, y, z] = options.rotation;
		object.rotation.set(x, y, z);
	}
	if (typeof options.scale === 'number') object.scale.setScalar(options.scale);
	else if (options.scale !== undefined) object.scale.fromArray(options.scale);
}

// Спецификации параметров типов: единый источник для схемы (createModelSchema)
// и валидатора (validateModelRecipe). Значения по умолчанию/диапазоны должны
// совпадать с фактическими в _tfModelGeometry и процедурных фабриках.
// num — конечное число (min/max/int опциональны), color — 0xRRGGBB или строка,
// bool — boolean, pts — массив точек [x,y] (pts:2) или [x,y,z] (pts:3).
const TF_MODEL_RING_SPEC = { pts: 2, minCount: 3, maxCount: 256, required: true };
const TF_MODEL_TYPE_SPECS = {
	box: {
		width: { num: true, d: 1, min: 1e-6 }, height: { num: true, d: 1, min: 1e-6 }, depth: { num: true, d: 1, min: 1e-6 },
		bevel: { num: true, d: 0, min: 0 }, bevelSegments: { num: true, d: 3, min: 1, max: 12, int: true }
	},
	sphere: { radius: { num: true, d: 0.5, min: 1e-6 }, segments: { num: true, d: 24, min: 3, max: 128, int: true } },
	cylinder: {
		radius: { num: true, d: 0.5, min: 1e-6 }, radiusTop: { num: true, min: 0 }, radiusBottom: { num: true, min: 0 },
		height: { num: true, d: 1, min: 1e-6 }, segments: { num: true, d: 24, min: 3, max: 128, int: true }
	},
	cone: { radius: { num: true, d: 0.5, min: 1e-6 }, height: { num: true, d: 1, min: 1e-6 }, segments: { num: true, d: 24, min: 3, max: 128, int: true } },
	torus: {
		radius: { num: true, d: 0.5, min: 1e-6 }, tube: { num: true, d: 0.125, min: 1e-6 },
		radialSegments: { num: true, d: 10, min: 3, max: 64, int: true }, tubularSegments: { num: true, d: 24, min: 3, max: 256, int: true },
		arc: { num: true, d: Math.PI * 2, min: 1e-3, max: Math.PI * 2 }
	},
	capsule: {
		radius: { num: true, d: 0.25, min: 1e-6 }, length: { num: true, d: 0.5, min: 0 },
		capSegments: { num: true, d: 6, min: 1, max: 32, int: true }, radialSegments: { num: true, d: 14, min: 3, max: 128, int: true }
	},
	plane: {
		width: { num: true, d: 1, min: 1e-6 }, height: { num: true, d: 1, min: 1e-6 },
		widthSegments: { num: true, d: 1, min: 1, max: 64, int: true }, heightSegments: { num: true, d: 1, min: 1, max: 64, int: true }
	},
	lathe: {
		points: { pts: 2, minCount: 2, maxCount: 128, nonNegativeX: true, required: true },
		segments: { num: true, d: 20, min: 3, max: 128, int: true },
		phiStart: { num: true, d: 0, min: 0, max: Math.PI * 2 }, phiLength: { num: true, d: Math.PI * 2, min: 1e-3, max: Math.PI * 2 }
	},
	extrude: {
		points: TF_MODEL_RING_SPEC, depth: { num: true, d: 1, min: 1e-6 },
		holes: { items: { ...TF_MODEL_RING_SPEC, required: false }, minCount: 0, maxCount: 16 },
		bevel: { num: true, d: 0, min: 0 }, bevelSegments: { num: true, d: 2, min: 1, max: 8, int: true },
		curveSegments: { num: true, d: 4, min: 1, max: 64, int: true }
	},
	loft: {
		sections: { items: { fields: { z: { num: true, required: true }, points: TF_MODEL_RING_SPEC } }, minCount: 2, maxCount: 64, required: true },
		caps: { bool: true, d: true }
	},
	tube: {
		points: { pts: 3, minCount: 2, maxCount: 256, required: true }, radius: { num: true, d: 0.05, min: 1e-6 },
		tubularSegments: { num: true, d: 32, min: 1, max: 512, int: true }, radialSegments: { num: true, d: 8, min: 3, max: 64, int: true },
		closed: { bool: true, d: false }
	},
	tree: { height: { num: true, d: 3.6 }, tiers: { num: true, d: 3, min: 1, max: 64, int: true }, trunkColor: { color: true }, leafColor: { color: true }, leafTipColor: { color: true } },
	rock: { radius: { num: true, d: 0.5 }, detail: { num: true, d: 1, min: 0, max: 16, int: true }, seed: { num: true, d: 7 }, color: { color: true } },
	bush: { blobs: { num: true, d: 3, min: 1, max: 64, int: true }, radius: { num: true, d: 0.34 }, seed: { num: true, d: 17 }, color: { color: true }, colorLight: { color: true } },
	grass: { blades: { num: true, d: 7, min: 1, max: 256, int: true }, height: { num: true, d: 0.55 }, spread: { num: true, d: 0.16 }, seed: { num: true, d: 3 }, colorBase: { color: true }, colorTip: { color: true } },
	flower: { petals: { num: true, d: 5, min: 4, max: 256, int: true }, headRadius: { num: true, d: 0.05 }, stemHeight: { num: true, d: 0.22 }, seed: { num: true, d: 11 }, stemColor: { color: true }, petalColor: { color: true }, centerColor: { color: true } },
	sword: {
		bladeLength: { num: true, d: 1.05 }, bladeWidth: { num: true, d: 0.085 }, bladeThickness: { num: true, d: 0.022 },
		guardWidth: { num: true, d: 0.34 }, guardHeight: { num: true, d: 0.045 }, guardDepth: { num: true, d: 0.035 },
		gripLength: { num: true, d: 0.24 }, gripRadius: { num: true, d: 0.019 }, pommelRadius: { num: true, d: 0.045 },
		bladeColor: { color: true }, guardColor: { color: true }, gripColor: { color: true }
	},
	fist: { scale: { num: true, d: 1 }, color: { color: true }, cuffColor: { color: true } }
};

const TF_MODEL_TYPE_INFO = {
	box: 'Коробка; bevel — скругление рёбер (гладкие нормали, планарные UV, габариты сохраняются).',
	sphere: 'Сфера (центр в начале координат).',
	cylinder: 'Цилиндр/усечённый конус вдоль Y; radiusTop/radiusBottom по умолчанию равны radius (один из них может быть 0).',
	cone: 'Конус вдоль Y (основание центрировано по XZ).',
	torus: 'Тор в плоскости XY (обод колеса, кольцо); arc — неполная дуга.',
	capsule: 'Капсула вдоль Y: общая высота = length + 2·radius.',
	plane: 'Плоскость в XY, нормаль +Z; материал автоматически DoubleSide.',
	lathe: 'Тело вращения профиля [x ≥ 0, y] вокруг оси Y: вазы, башни, кубки; phiLength < 2π — открытый сектор.',
	extrude: 'Экструзия контура XY вдоль +Z на depth. holes — непересекающиеся замкнутые контуры строго внутри points; bevel — фаска.',
	loft: 'Соединяет одноимённые по индексу вершины замкнутых XY-сечений в порядке возрастания z. Число вершин и направление обхода общие; caps закрывает оба торца.',
	tube: 'Труба вдоль сглаженной кривой Catmull-Rom по точкам: верёвки, хвосты, шланги.',
	tree: 'Ёлка: ствол + ярусы конусов (вершинные цвета).',
	rock: 'Валун: икосаэдр с шумовым displacement, плоские фасеты (вершинные цвета).',
	bush: 'Куст из смятых икосаэдров (вершинные цвета).',
	grass: 'Пучок изогнутых травинок с градиентом (вершинные цвета, DoubleSide).',
	flower: 'Цветок: стебель-крест, лепестки, сердцевина (вершинные цвета, DoubleSide).',
	sword: 'Стилизованный меч: клинок с остриём, перекрестье, рукоять, навершие (вершинные цвета).',
	fist: 'Низполи-кулак/перчатка для вьюмодели (вершинные цвета).'
};

function _tfDeepFreeze(value) {
	if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const key of Object.keys(value)) _tfDeepFreeze(value[key]);
	}
	return value;
}

/* --- Пресеты: готовые рецепты сложных моделей (чистые данные) ----------- */

const TF_MODEL_PRESETS = _tfDeepFreeze({
	house: {
		name: 'house', anchor: 'base',
		materials: {
			wall: { color: 0xd9c9a8, roughness: 0.9 },
			roof: { color: 0x8a4a32, roughness: 0.8 },
			wood: { color: 0x6b4a2f, roughness: 0.85 },
			glass: { color: 0xa8d8e8, roughness: 0.15, metalness: 0.1 },
			stone: { color: 0x8f8a80, roughness: 0.95 }
		},
		parts: [
			{ name: 'walls', type: 'box', geometry: { width: 3, height: 2.2, depth: 2.6, bevel: 0.03 }, position: [0, 1.1, 0], material: 'wall' },
			{ name: 'roof', type: 'extrude', geometry: { points: [[-1.75, 0], [1.75, 0], [0, 1.15]], depth: 2.9, bevel: 0.04 }, position: [0, 2.2, -1.45], material: 'roof' },
			{ name: 'door', type: 'box', geometry: { width: 0.7, height: 1.4, depth: 0.08, bevel: 0.03 }, position: [0, 0.7, 1.31], material: 'wood' },
			{ name: 'window', type: 'box', geometry: { width: 0.55, height: 0.55, depth: 0.06, bevel: 0.02 }, position: [0.95, 1.4, 1.31], material: 'glass', mirror: 'x' },
			{ name: 'chimney', type: 'box', geometry: { width: 0.4, height: 1, depth: 0.4 }, position: [0.95, 2.85, -0.7], material: 'stone' }
		]
	},
	windmill: {
		name: 'windmill', anchor: 'base',
		materials: {
			stone: { color: 0x9a938a, roughness: 0.95 },
			roof: { color: 0x6b4a3a, roughness: 0.85 },
			wood: { color: 0x7a5636, roughness: 0.85 },
			sail: { color: 0xe9e1cd, roughness: 0.9 },
			dark: { color: 0x4a3524, roughness: 0.9 }
		},
		parts: [
			{ name: 'tower', type: 'lathe', geometry: { points: [[0.95, 0], [0.9, 0.5], [0.72, 2], [0.6, 3.2], [0.58, 3.5]], segments: 12 }, material: 'stone' },
			{ name: 'cap', type: 'cone', geometry: { radius: 0.72, height: 0.75, segments: 12 }, position: [0, 3.87, 0], material: 'roof' },
			{ name: 'door', type: 'box', geometry: { width: 0.5, height: 1.05, depth: 0.08, bevel: 0.03 }, position: [0, 0.52, 0.9], material: 'dark' },
			{ name: 'hub', type: 'cylinder', geometry: { radius: 0.12, height: 0.34, segments: 10 }, rotation: [Math.PI / 2, 0, 0], position: [0, 3.1, 0.62], material: 'dark' },
			{
				name: 'blades', position: [0, 3.1, 0.85], parts: [
					{
						name: 'blade', repeat: { count: 4, mode: 'circle', axis: 'z' }, parts: [
							{ name: 'arm', type: 'box', geometry: { width: 0.08, height: 2.5, depth: 0.06 }, position: [0, 1.35, 0], material: 'wood' },
							{ name: 'sail', type: 'box', geometry: { width: 0.52, height: 2, depth: 0.025 }, position: [0.3, 1.45, 0.02], material: 'sail' }
						]
					}
				]
			}
		]
	},
	well: {
		name: 'well', anchor: 'base',
		materials: {
			stone: { color: 0x8f8a80, roughness: 0.95 },
			wood: { color: 0x7a5636, roughness: 0.85 },
			dark: { color: 0x4a3524, roughness: 0.9 },
			roof: { color: 0x8a4a32, roughness: 0.8 },
			water: { color: 0x2a4a7a, roughness: 0.1, metalness: 0.2 }
		},
		parts: [
			{ name: 'shaft', type: 'cylinder', geometry: { radiusTop: 0.72, radiusBottom: 0.85, height: 0.95, segments: 10 }, position: [0, 0.475, 0], material: 'stone' },
			{ name: 'rim', type: 'torus', geometry: { radius: 0.75, tube: 0.07, radialSegments: 8, tubularSegments: 20 }, rotation: [Math.PI / 2, 0, 0], position: [0, 0.97, 0], material: 'dark' },
			{ name: 'water', type: 'cylinder', geometry: { radius: 0.66, height: 0.04, segments: 10 }, position: [0, 0.72, 0], material: 'water' },
			{ name: 'post', type: 'box', geometry: { width: 0.1, height: 1.25, depth: 0.1 }, position: [0.62, 1.55, 0], material: 'wood', mirror: 'x' },
			{ name: 'beam', type: 'cylinder', geometry: { radius: 0.055, height: 1.35, segments: 8 }, rotation: [0, 0, Math.PI / 2], position: [0, 2.05, 0], material: 'dark' },
			{ name: 'roof', type: 'cone', geometry: { radius: 1, height: 0.55, segments: 4 }, rotation: [0, Math.PI / 4, 0], position: [0, 2.45, 0], material: 'roof' },
			{ name: 'rope', type: 'cylinder', geometry: { radius: 0.012, height: 0.42, segments: 5 }, position: [0, 1.84, 0], material: 'dark' },
			{ name: 'bucket', type: 'cylinder', geometry: { radiusTop: 0.12, radiusBottom: 0.09, height: 0.18, segments: 8 }, position: [0, 1.55, 0], material: 'wood' }
		]
	},
	cart: {
		name: 'cart', anchor: 'base',
		materials: {
			wood: { color: 0x8a6238, roughness: 0.85 },
			dark: { color: 0x513a24, roughness: 0.9 },
			metal: { color: 0x6e747e, roughness: 0.4, metalness: 0.6 }
		},
		parts: [
			{ name: 'bed', type: 'box', geometry: { width: 1.3, height: 0.1, depth: 2.2, bevel: 0.02 }, position: [0, 0.62, 0], material: 'wood' },
			{ name: 'sideX', type: 'box', geometry: { width: 0.07, height: 0.34, depth: 2.2 }, position: [0.63, 0.84, 0], material: 'dark', mirror: 'x' },
			{ name: 'sideZ', type: 'box', geometry: { width: 1.3, height: 0.34, depth: 0.07 }, position: [0, 0.84, 1.08], material: 'dark', mirror: 'z' },
			{
				name: 'wheel', position: [0.72, 0.42, 0.72], mirror: 'x', repeat: { count: 2, mode: 'line', step: [0, 0, -1.44] }, parts: [
					{ name: 'rim', type: 'torus', geometry: { radius: 0.34, tube: 0.05, radialSegments: 8, tubularSegments: 18 }, rotation: [0, Math.PI / 2, 0], material: 'dark' },
					{ name: 'hub', type: 'cylinder', geometry: { radius: 0.06, height: 0.14, segments: 8 }, rotation: [0, 0, Math.PI / 2], material: 'metal' },
					{ name: 'spoke', type: 'box', geometry: { width: 0.035, height: 0.62, depth: 0.035 }, repeat: { count: 4, mode: 'circle', axis: 'x' }, material: 'wood' }
				]
			},
			{ name: 'axle', type: 'cylinder', geometry: { radius: 0.04, height: 1.6, segments: 6 }, rotation: [0, 0, Math.PI / 2], position: [0, 0.42, 0.72], material: 'metal', mirror: 'z' },
			{ name: 'crate', type: 'box', geometry: { width: 0.55, height: 0.55, depth: 0.55, bevel: 0.04 }, position: [0.1, 0.95, -0.4], rotation: [0, 0.5, 0], material: 'wood' }
		]
	},
	character: {
		name: 'character', anchor: 'base',
		materials: {
			skin: { color: 0xd9a066, roughness: 0.8 },
			shirt: { color: 0x3f6fa8, roughness: 0.85 },
			pants: { color: 0x454a5e, roughness: 0.9 },
			boots: { color: 0x3a2c22, roughness: 0.9 },
			hair: { color: 0x4a3222, roughness: 0.95 },
			eyes: { color: 0x20242c, roughness: 0.4 }
		},
		parts: [
			{ name: 'torso', type: 'box', geometry: { width: 0.44, height: 0.58, depth: 0.24, bevel: 0.03 }, position: [0, 1.06, 0], material: 'shirt' },
			{ name: 'belt', type: 'box', geometry: { width: 0.46, height: 0.07, depth: 0.26 }, position: [0, 0.79, 0], material: 'boots' },
			{ name: 'head', type: 'box', geometry: { width: 0.3, height: 0.3, depth: 0.28, bevel: 0.04 }, position: [0, 1.52, 0], material: 'skin' },
			{ name: 'hair', type: 'box', geometry: { width: 0.32, height: 0.1, depth: 0.3, bevel: 0.03 }, position: [0, 1.68, -0.005], material: 'hair' },
			{ name: 'eye', type: 'box', geometry: { width: 0.045, height: 0.05, depth: 0.02 }, position: [0.07, 1.55, 0.145], material: 'eyes', mirror: 'x' },
			{
				name: 'arm', position: [0.29, 1.3, 0], mirror: 'x', parts: [
					{ name: 'sleeve', type: 'box', geometry: { width: 0.14, height: 0.34, depth: 0.14, bevel: 0.02 }, position: [0, -0.19, 0], material: 'shirt' },
					{ name: 'hand', type: 'box', geometry: { width: 0.12, height: 0.14, depth: 0.12, bevel: 0.03 }, position: [0, -0.43, 0], material: 'skin' }
				]
			},
			{
				name: 'leg', position: [0.12, 0.76, 0], mirror: 'x', parts: [
					{ name: 'pants', type: 'box', geometry: { width: 0.17, height: 0.5, depth: 0.17, bevel: 0.02 }, position: [0, -0.27, 0], material: 'pants' },
					{ name: 'boot', type: 'box', geometry: { width: 0.18, height: 0.14, depth: 0.26, bevel: 0.02 }, position: [0, -0.59, 0.035], material: 'boots' }
				]
			}
		]
	},
	torch: {
		name: 'torch', anchor: 'base',
		materials: {
			wood: { color: 0x6b4a2f, roughness: 0.9 },
			pitch: { color: 0x2e241c, roughness: 1 },
			metal: { color: 0x8a8f98, roughness: 0.35, metalness: 0.65 },
			flame: { color: 0xffa23e, emissive: 0xff6a00, emissiveIntensity: 1.6, roughness: 1 },
			core: { color: 0xffd27a, emissive: 0xffb347, emissiveIntensity: 2.2, roughness: 1 }
		},
		parts: [
			{ name: 'stick', type: 'cylinder', geometry: { radiusTop: 0.028, radiusBottom: 0.042, height: 0.9, segments: 8 }, position: [0, 0.45, 0], material: 'wood' },
			{ name: 'band', type: 'torus', geometry: { radius: 0.045, tube: 0.012, radialSegments: 6, tubularSegments: 14 }, rotation: [Math.PI / 2, 0, 0], position: [0, 0.86, 0], material: 'metal' },
			{ name: 'head', type: 'cylinder', geometry: { radiusTop: 0.065, radiusBottom: 0.045, height: 0.16, segments: 8 }, position: [0, 0.96, 0], material: 'pitch' },
			{ name: 'flame', type: 'cone', geometry: { radius: 0.09, height: 0.3, segments: 8 }, position: [0, 1.16, 0], material: 'flame', castShadow: false },
			{ name: 'flameCore', type: 'cone', geometry: { radius: 0.05, height: 0.2, segments: 6 }, position: [0, 1.12, 0], material: 'core', castShadow: false }
		]
	},
	tower: {
		name: 'tower', anchor: 'base',
		materials: {
			stone: { color: 0x948d82, roughness: 0.95 },
			stoneDark: { color: 0x7d766c, roughness: 0.95 },
			roof: { color: 0x5d4634, roughness: 0.85 },
			wood: { color: 0x4a3524, roughness: 0.9 },
			flag: { color: 0xb33a3a, roughness: 0.85 }
		},
		parts: [
			{ name: 'shaft', type: 'lathe', geometry: { points: [[1.05, 0], [1, 0.5], [0.92, 2.4], [0.88, 3.3]], segments: 12 }, material: 'stone' },
			{ name: 'corbel', type: 'cylinder', geometry: { radiusTop: 1.08, radiusBottom: 0.9, height: 0.28, segments: 12 }, position: [0, 3.42, 0], material: 'stoneDark' },
			{ name: 'walkway', type: 'cylinder', geometry: { radius: 0.95, height: 0.08, segments: 12 }, position: [0, 3.6, 0], material: 'stone' },
			{ name: 'merlon', type: 'box', geometry: { width: 0.34, height: 0.42, depth: 0.24, bevel: 0.02 }, position: [0, 3.77, 0.95], repeat: { count: 8, mode: 'circle', axis: 'y' }, material: 'stoneDark' },
			{ name: 'roof', type: 'cone', geometry: { radius: 1.02, height: 1.15, segments: 12 }, position: [0, 4.56, 0], material: 'roof' },
			{ name: 'door', type: 'box', geometry: { width: 0.6, height: 1.2, depth: 0.1, bevel: 0.04 }, position: [0, 0.6, 1], material: 'wood' },
			{ name: 'window', type: 'box', geometry: { width: 0.16, height: 0.4, depth: 0.12, bevel: 0.03 }, position: [0, 2.3, 0.92], repeat: { count: 3, mode: 'circle', axis: 'y' }, material: 'wood' },
			{ name: 'pole', type: 'cylinder', geometry: { radius: 0.03, height: 1.3, segments: 6 }, position: [0, 5.7, 0], material: 'wood' },
			{ name: 'flag', type: 'plane', geometry: { width: 0.62, height: 0.36 }, position: [0.33, 6.1, 0], material: 'flag' }
		]
	},
	campfire: {
		name: 'campfire', anchor: 'base',
		materials: {
			wood: { color: 0x5d4430, roughness: 0.95 },
			flame: { color: 0xff9a3e, emissive: 0xff5a00, emissiveIntensity: 1.8, roughness: 1 },
			core: { color: 0xffd27a, emissive: 0xffb347, emissiveIntensity: 2.4, roughness: 1 }
		},
		parts: [
			{ name: 'stone', type: 'rock', geometry: { radius: 0.14, detail: 0, seed: 5 }, position: [0, 0.09, 0.78], scale: [1, 0.7, 1], repeat: { count: 9, mode: 'circle', axis: 'y' } },
			{ name: 'log', type: 'cylinder', geometry: { radiusTop: 0.05, radiusBottom: 0.065, height: 0.95, segments: 6 }, rotation: [0, 0, 1.22], position: [0.1, 0.24, 0], repeat: { count: 3, mode: 'circle', axis: 'y' }, material: 'wood' },
			{ name: 'flame', type: 'cone', geometry: { radius: 0.24, height: 0.62, segments: 7 }, position: [0, 0.42, 0], material: 'flame', castShadow: false },
			{ name: 'flameCore', type: 'cone', geometry: { radius: 0.13, height: 0.4, segments: 6 }, position: [0, 0.34, 0], material: 'core', castShadow: false }
		]
	},
	rover: {
		name: 'rover', anchor: 'base',
		materials: { body: { color: 0xc78d39, metalness: 0.35 }, tire: { color: 0x252c35 }, metal: { color: 0x96b5c4, metalness: 0.7 }, lens: { color: 0x55ccff, emissive: 0x116699 } },
		components: {
			wheel: { parts: [
				{ id: 'tire', type: 'torus', geometry: { radius: 0.3, tube: 0.12 }, rotation: [0, Math.PI / 2, 0], material: 'tire' },
				{ id: 'hub', type: 'cylinder', geometry: { radius: 0.2, height: 0.25 }, rotation: [0, 0, Math.PI / 2], material: 'metal' }
			] },
			axle: { parts: [
				{ id: 'shaft', type: 'cylinder', geometry: { radius: 0.07, height: 1.65 }, rotation: [0, 0, Math.PI / 2], material: 'metal' },
				{ id: 'wheel', use: 'wheel', name: 'wheel', position: [0.85, 0, 0], mirror: 'x' }
			] }
		},
		parts: [
			{ id: 'chassis', name: 'chassis', type: 'box', geometry: { width: 1.3, height: 0.45, depth: 2, bevel: 0.09 }, position: [0, 0.7, 0], material: 'body' },
			{ id: 'axle', use: 'axle', name: 'axle', position: [0, 0.42, -0.7], repeat: { count: 3, step: [0, 0, 0.7] } },
			{ id: 'mast', name: 'mast', type: 'cylinder', geometry: { radius: 0.06, height: 0.9 }, position: [0, 1.3, -0.3], material: 'metal' },
			{ id: 'head', name: 'head', position: [0, 1.8, -0.3], parts: [
				{ id: 'housing', type: 'box', geometry: { width: 0.65, height: 0.28, depth: 0.35, bevel: 0.04 }, material: 'body' },
				{ id: 'lens', type: 'sphere', geometry: { radius: 0.09 }, position: [0.18, 0, 0.18], mirror: 'x', material: 'lens' }
			] }
		]
	}
});

const TF_MODEL_PRESET_INFO = _tfDeepFreeze({
	rover: 'Шестиколёсный ровер: компоненты wheel → axle, repeat/mirror, поворотный узел head.',
	house: 'Одноэтажный дом: стены, двускатная крыша (extrude), дверь, окна (mirror), труба.',
	windmill: 'Мельница: башня (lathe), коническая крыша, группа лопастей "blades" (repeat circle) — вращайте blades.rotation.z.',
	well: 'Колодец: каменная шахта, кольцо (torus), стойки (mirror), четырёхскатная крыша, ворот с ведром.',
	cart: 'Телега: кузов, борта (mirror), четыре колеса (torus + спицы, repeat + mirror), оси, ящик.',
	character: 'Блочный персонаж ~1.7 м: торс, голова, глаза (mirror), руки/ноги — группы-суставы arm/leg (+ копии _mirror) для анимации.',
	torch: 'Факел: древко, оголовок, металлическое кольцо (torus), два конуса пламени с emissive.',
	tower: 'Каменная башня: lathe-шахта, зубцы (repeat circle ×8), окна по кругу (×3), конусная крыша, флагшток с флагом.',
	campfire: 'Костёр: кольцо камней (rock + repeat ×9), три бревна (repeat circle), пламя с emissive.'
});

// Пресет + переопределения: materials сливается по именам, остальные поля заменяются.
function _tfModelApplyPreset(recipe) {
	if (recipe === null || typeof recipe !== 'object' || recipe.preset === undefined) return recipe;
	const name = recipe.preset;
	if (typeof name !== 'string' || !Object.hasOwn(TF_MODEL_PRESETS, name)) {
		throw new Error('preset: неизвестный пресет "' + String(name) + '"');
	}
	const base = TF_MODEL_PRESETS[name];
	const { preset, ...overrides } = recipe;
	const merged = { ...base, ...overrides };
	const materials = overrides.materials;
	if (materials !== undefined && materials !== null && typeof materials === 'object' && !Array.isArray(materials)) {
		merged.materials = { __proto__: null, ...base.materials };
		for (const [name, override] of Object.entries(materials)) {
			const entry = merged.materials[name];
			merged.materials[name] = override !== null && typeof override === 'object' && !Array.isArray(override) && override.isMaterial !== true && entry !== undefined
				? { ...entry, ...override } : override;
		}
	}
	return merged;
}

/**
 * Копия рецепта пресета (чистые данные) — для изучения и модификации агентом.
 * @param {string} name Имя из getModelPresets()/TF_MODEL_PRESETS.
 * @returns {object} Рецепт, который можно править и передавать в createModel().
 */
function getModelPreset(name) {
	if (typeof name !== 'string' || !Object.hasOwn(TF_MODEL_PRESETS, name)) {
		throw new Error('getModelPreset: неизвестный preset ' + String(name));
	}
	return structuredClone(TF_MODEL_PRESETS[name]);
}

/**
 * Список доступных пресетов моделей.
 * @returns {{name: string, description: string}[]}
 */
function getModelPresets() {
	return Object.keys(TF_MODEL_PRESETS).map(name => ({ name, description: TF_MODEL_PRESET_INFO[name] }));
}

/* --- Материалы рецепта: палитра, color-шорткат, автосвойства ----------- */

function _tfModelNewMaterial(params, tint, auto, ctx) {
	const material = new MeshStandardMaterial({
		vertexColors: auto.vertexColors, roughness: 0.75, side: auto.side, ...params
	});
	ctx.materials.add(material);
	if (tint !== undefined) material.color.set(tint);
	if (ctx.fog) installFogPatch(material, ctx.fog);
	if (ctx.sunShadow === true) installSunShadowPatch(material);
	return material;
}

// spec: undefined | имя палитры | параметры | THREE.Material; tint — part.color.
// Палитра разделяется между деталями; vertexColors/side учитывают геометрию
// (ключ кэша), поэтому одна палитра корректна и для примитивов, и для
// процедурных типов с вершинными цветами.
function _tfModelMaterial(spec, tint, auto, ctx) {
	if (spec === undefined || spec === null) return _tfModelNewMaterial({}, tint, auto, ctx);
	if (spec.isMaterial === true) return spec;
	if (typeof spec !== 'string') return _tfModelNewMaterial(spec, tint, auto, ctx);
	const entry = ctx.palette[spec];
	if (entry.isMaterial === true) return entry;
	const key = JSON.stringify([spec, auto.vertexColors, auto.side, tint]);
	const cached = ctx.paletteCache.get(key);
	if (cached !== undefined) return cached;
	const material = _tfModelNewMaterial(entry, tint, auto, ctx);
	ctx.paletteCache.set(key, material);
	return material;
}

/* --- Сборка деталей: иерархия, repeat, mirror ---------------------------- */

function _tfModelPartPath(part, index, parentPath) {
	const base = (parentPath !== undefined && parentPath !== '' ? parentPath + '.' : '') + 'parts[' + index + ']';
	return typeof part?.name === 'string' ? base + '(' + part.name + ')' : base;
}

function _tfModelBuildPart(part, path, ctx, inherited, index) {
	const childDefaults = {
		material: part.material !== undefined ? part.material : inherited.material,
		castShadow: part.castShadow !== undefined ? part.castShadow : inherited.castShadow,
		receiveShadow: part.receiveShadow !== undefined ? part.receiveShadow : inherited.receiveShadow
	};
	let object;
	if (part.parts !== undefined) {
		object = new Group();
		object.name = part.name !== undefined ? part.name : 'group_' + index;
		for (let i = 0; i < part.parts.length; i++) {
			const children = _tfModelBuildPart(part.parts[i], _tfModelPartPath(part.parts[i], i, path), ctx, childDefaults, i);
			for (const child of children) object.add(child);
		}
	} else {
		const type = part.type === undefined ? 'box' : part.type;
		const geometry = _tfModelGeometry(type, part.geometry !== undefined && part.geometry !== null ? part.geometry : {}, path);
		ctx.geometries.add(geometry);
		geometry.computeBoundingBox();
		geometry.computeBoundingSphere();
		const auto = {
			vertexColors: geometry.hasAttribute('color'),
			side: (type === 'grass' || type === 'flower' || type === 'plane') ? DoubleSide : THREE.FrontSide
		};
		object = new Mesh(geometry, _tfModelMaterial(childDefaults.material, part.color, auto, ctx));
		object.name = part.name !== undefined ? part.name : type + '_' + index;
		object.castShadow = childDefaults.castShadow !== false;
		object.receiveShadow = childDefaults.receiveShadow !== false;
	}
	if (part.id !== undefined) object.userData.modelPartId = part.id;
	_tfModelTransform(object, part);
	const repeat = _tfModelRepeat(part.repeat);
	const instances = repeat === null ? [object] : _tfModelExpandRepeat(object, repeat);
	if (part.mirror !== undefined) return _tfModelExpandMirror(instances, _tfModelMirrorAxes(part.mirror));
	return instances;
}

// Копии repeat разделяют геометрию и материал с оригиналом (dispose без дублей).
function _tfModelExpandRepeat(object, repeat) {
	const instances = [object];
	if (repeat.mode === 'line') {
		const step = new Vector3(repeat.step[0], repeat.step[1], repeat.step[2]);
		const qStep = repeat.rotateStep !== null
			? new Quaternion().setFromEuler(new THREE.Euler(repeat.rotateStep[0], repeat.rotateStep[1], repeat.rotateStep[2]))
			: null;
		const qAcc = new Quaternion();
		for (let k = 1; k < repeat.count; k++) {
			const copy = object.clone(true);
			copy.name = object.name + '_' + k;
			copy.position.addScaledVector(step, k);
			if (qStep !== null) { qAcc.multiply(qStep); copy.quaternion.premultiply(qAcc); }
			instances.push(copy);
		}
		return instances;
	}
	const axisVec = new Vector3(repeat.axis === 'x' ? 1 : 0, repeat.axis === 'y' ? 1 : 0, repeat.axis === 'z' ? 1 : 0);
	const center = repeat.center !== null ? new Vector3(repeat.center[0], repeat.center[1], repeat.center[2]) : new Vector3();
	const step = repeat.step !== null ? new Vector3(repeat.step[0], repeat.step[1], repeat.step[2]) : null;
	const q = new Quaternion();
	for (let k = 1; k < repeat.count; k++) {
		const copy = object.clone(true);
		copy.name = object.name + '_' + k;
		q.setFromAxisAngle(axisVec, repeat.arc * k / repeat.count);
		copy.position.sub(center).applyQuaternion(q).add(center);
		if (step !== null) copy.position.addScaledVector(step, k);
		if (repeat.orient === true) copy.quaternion.premultiply(q);
		instances.push(copy);
	}
	return instances;
}

// Точное зеркало: position/scale по оси инвертируются, две другие компоненты
// Euler меняют знак; three.js учитывает отрицательный детерминант (winding/нормали).
function _tfModelExpandMirror(instances, axes) {
	const out = [];
	for (const object of instances) {
		out.push(object);
		for (const axis of axes) {
			const copy = object.clone(true);
			copy.name = object.name + (axes.length === 1 ? '_mirror' : '_mirror_' + axis);
			copy.position[axis] *= -1;
			copy.scale[axis] *= -1;
			const rotation = copy.rotation;
			if (axis === 'x') { rotation.y = -rotation.y; rotation.z = -rotation.z; }
			else if (axis === 'y') { rotation.x = -rotation.x; rotation.z = -rotation.z; }
			else { rotation.x = -rotation.x; rotation.y = -rotation.y; }
			out.push(copy);
		}
	}
	return out;
}

/* --- merge: статическое объединение деталей по материалам ---------------- */

// Одни итоговые буферы на пакет, без временных копий исходных геометрий.
function _tfModelBakeBatch(meshes) {
	let vertices = 0, elements = 0, indexed = false;
	for (const { geometry } of meshes) {
		const count = geometry.attributes.position.count;
		vertices += count;
		elements += geometry.index?.count ?? count;
		indexed ||= geometry.index !== null;
	}
	const merged = new BufferGeometry();
	const names = Object.keys(meshes[0].geometry.attributes);
	for (const name of names) {
		const { array, itemSize, normalized, gpuType } = meshes[0].geometry.attributes[name];
		const attribute = new BufferAttribute(new array.constructor(vertices * itemSize), itemSize, normalized);
		attribute.gpuType = gpuType;
		merged.setAttribute(name, attribute);
	}
	// 65535 зарезервирован в Uint16 для primitive restart.
	const indices = indexed ? new (vertices > 65535 ? Uint32Array : Uint16Array)(elements) : null;
	if (indices !== null) merged.setIndex(new BufferAttribute(indices, 1));
	const { position, normal, tangent } = merged.attributes;
	const v = new Vector3(), normalMatrix = new THREE.Matrix3();
	let base = 0, offset = 0;
	for (const { geometry, matrixWorld } of meshes) {
		const count = geometry.attributes.position.count;
		const end = base + count;
		const mirrored = matrixWorld.determinant() < 0;
		for (const name of names) {
			const src = geometry.attributes[name];
			const array = merged.attributes[name].array;
			const size = src.itemSize;
			array.set(src.array, base * size);
			if (indices === null && mirrored) {
				for (let i = (base + 1) * size; i < end * size; i += 3 * size) {
					for (let k = i; k < i + size; k++) {
						const t = array[k];
						array[k] = array[k + size];
						array[k + size] = t;
					}
				}
			}
		}
		normalMatrix.getNormalMatrix(matrixWorld);
		for (let i = base; i < end; i++) {
			v.fromBufferAttribute(position, i).applyMatrix4(matrixWorld);
			position.setXYZ(i, v.x, v.y, v.z);
			if (normal !== undefined) {
				v.fromBufferAttribute(normal, i).applyNormalMatrix(normalMatrix);
				normal.setXYZ(i, v.x, v.y, v.z);
			}
			if (tangent !== undefined) {
				v.fromBufferAttribute(tangent, i).transformDirection(matrixWorld);
				tangent.setXYZ(i, v.x, v.y, v.z);
			}
		}
		if (indices !== null) {
			const source = geometry.index?.array;
			const count = source?.length ?? end - base;
			for (let i = 0; i < count; i += 3) {
				const a = base + (source?.[i] ?? i);
				const b = base + (source?.[i + 1] ?? i + 1);
				const c = base + (source?.[i + 2] ?? i + 2);
				indices[offset++] = a;
				indices[offset++] = mirrored ? c : b;
				indices[offset++] = mirrored ? b : c;
			}
		}
		base = end;
	}
	return merged;
}

function _tfModelGeometryLayout(geometry) {
	return JSON.stringify(Object.keys(geometry.attributes).sort().map(name => {
		const { array, itemSize, normalized, gpuType } = geometry.attributes[name];
		return [name, array.constructor.name, itemSize, normalized, gpuType];
	}));
}

// Вызывается до корневой трансформации: matrixWorld детей = пространство группы.
function _tfModelMergeParts(group, geometries) {
	const byMaterial = new Map(), layouts = new Map();
	const retained = new Set();
	group.traverse(mesh => {
		if (mesh.isMesh !== true) return;
		const { material, geometry } = mesh;
		// Такие меши сортируются относительно друг друга и окружающей сцены.
		if (material.transparent || material.transmission > 0) {
			retained.add(geometry);
			return;
		}
		let buckets = byMaterial.get(material);
		if (buckets === undefined) byMaterial.set(material, buckets = new Map());
		let layout = layouts.get(geometry);
		if (layout === undefined) layouts.set(geometry, layout = _tfModelGeometryLayout(geometry));
		const key = (mesh.castShadow ? '1' : '0') + (mesh.receiveShadow ? '1' : '0') + layout;
		let batch = buckets.get(key);
		if (batch === undefined) buckets.set(key, batch = []);
		batch.push(mesh);
	});

	let updated = false;
	for (const buckets of byMaterial.values()) for (const batch of buckets.values()) {
		const first = batch[0];
		if (batch.length === 1) {
			retained.add(first.geometry);
			continue;
		}
		if (!updated) {
			group.updateMatrixWorld(true);
			updated = true;
		}
		const geometry = _tfModelBakeBatch(batch);
		geometries.add(geometry);
		retained.add(geometry);
		geometry.computeBoundingBox();
		geometry.computeBoundingSphere();
		const merged = new Mesh(geometry, first.material);
		merged.name = first.name;
		merged.castShadow = first.castShadow;
		merged.receiveShadow = first.receiveShadow;
		group.add(merged);
		for (const mesh of batch) {
			let node = mesh;
			do {
				const parent = node.parent;
				parent.remove(node);
				node = parent;
			} while (node !== group && node.children.length === 0);
		}
	}
	for (const geometry of geometries) {
		if (retained.has(geometry)) continue;
		geometries.delete(geometry);
		geometry.dispose();
	}
}

/* --- Схема и валидация рецепта (инструменты агента) ---------------------- */

function _tfModelSchemaParam(s) {
	const p = {};
	if (s.num === true) {
		p.type = 'number';
		if (s.min !== undefined) p.min = s.min;
		if (s.max !== undefined) p.max = s.max;
		if (s.int === true) p.integer = true;
	} else if (s.color === true) {
		p.type = 'color';
	} else if (s.bool === true) {
		p.type = 'boolean';
	} else if (s.pts !== undefined) {
		p.type = s.pts === 2 ? 'points[x,y]' : 'points[x,y,z]';
		if (s.nonNegativeX === true) p.nonNegativeX = true;
	} else if (s.items !== undefined) {
		p.type = 'array';
		p.items = _tfModelSchemaParam(s.items);
	} else if (s.fields !== undefined) {
		p.type = 'object';
		p.fields = _tfModelSchemaParams(s.fields);
	}
	if (s.d !== undefined) p.default = s.d;
	if (s.required === true) p.required = true;
	if (s.minCount !== undefined) p.minCount = s.minCount;
	if (s.maxCount !== undefined) p.maxCount = s.maxCount;
	return p;
}

function _tfModelSchemaParams(specs) {
	return Object.fromEntries(Object.entries(specs).map(([field, spec]) => [field, _tfModelSchemaParam(spec)]));
}

function _tfModelSchemaTypes() {
	return Object.fromEntries(Object.entries(TF_MODEL_TYPE_SPECS).map(([type, spec]) => [
		type, { description: TF_MODEL_TYPE_INFO[type], params: _tfModelSchemaParams(spec) }
	]));
}

const TF_MODEL_MAX_DEPTH = 64;
const TF_MODEL_MAX_NODES = 10000;
const TF_MODEL_MAX_TRIANGLES = 500000;

const TF_MODEL_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const TF_MODEL_OVERRIDE_KEYS = ['position', 'rotation', 'scale', 'geometry', 'material', 'color'];

// Применяем правки только к свежераскрытым деталям. Объекты параметров и
// внешние материалы могут быть общими с исходным рецептом: не меняем их.
function _tfModelApplyOverrides(parts, overrides, path) {
	const at = (path ? path + '.' : '') + 'overrides';
	if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw new Error(at + ': ожидается объект {путь: правка}');
	const indexes = new WeakMap();
	for (const address of Object.keys(overrides)) {
		const ids = address.split('/');
		const where = at + '[' + JSON.stringify(address) + ']';
		if (ids.length > TF_MODEL_MAX_DEPTH || ids.some(id => !TF_MODEL_ID_PATTERN.test(id))) {
			throw new Error(where + ': ожидается путь из ID через "/" (A–Z, a–z, 0–9, "_" или "-")');
		}
		let siblings = parts;
		let target;
		for (const id of ids) {
			if (!Array.isArray(siblings)) throw new Error(where + ': путь не найден');
			let index = indexes.get(siblings);
			if (index === undefined) {
				index = new Map();
				for (const child of siblings) {
					if (child.id !== undefined) index.set(child.id, index.has(child.id) ? null : child);
				}
				indexes.set(siblings, index);
			}
			target = index.get(id);
			if (target === undefined) throw new Error(where + ': путь не найден');
			if (target === null) throw new Error(where + ': неоднозначный ID ' + id);
			siblings = target.parts;
		}
		const patch = overrides[address];
		if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error(where + ': правка должна быть объектом');
		for (const key of Object.keys(patch)) {
			if (!TF_MODEL_OVERRIDE_KEYS.includes(key)) throw new Error(where + '.' + key + ': поле нельзя переопределить');
			const value = patch[key];
			if (key === 'geometry') {
				if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(where + '.geometry: ожидается объект');
				const base = target.geometry;
				if (base != null && (typeof base !== 'object' || Array.isArray(base))) throw new Error(where + '.geometry: исходные параметры должны быть объектом');
				target.geometry = { ...base, ...value };
			} else target[key] = value;
		}
	}
}

// Раскрытие библиотеки деталей до валидации/сборки. Не мутирует рецепт и runtime-материалы.
function _tfModelResolveComponents(recipe) {
	if (recipe.components === undefined && recipe.overrides === undefined) return recipe;
	const library = recipe.components === undefined ? {} : recipe.components;
	if (!library || typeof library !== 'object' || Array.isArray(library)) throw new Error('components: ожидается объект {имя: деталь}');
	let count = 0;
	const expand = (part, path, stack = [], depth = 0) => {
		if (++count > TF_MODEL_MAX_NODES || depth > TF_MODEL_MAX_DEPTH) {
			throw new Error(path + ': превышен лимит раскрытия компонентов (' + TF_MODEL_MAX_NODES + ' узлов / ' + TF_MODEL_MAX_DEPTH + ' уровня)');
		}
		if (!part || typeof part !== 'object' || Array.isArray(part)) throw new Error(path + ': ожидается объект детали');
		let result = { ...part };
		if (part.use !== undefined) {
			const name = part.use;
			if (typeof name !== 'string' || !Object.hasOwn(library, name)) throw new Error(path + '.use: неизвестный компонент "' + String(name) + '"');
			if (stack.includes(name)) throw new Error(path + '.use: цикл компонентов ' + [...stack, name].join(' → '));
			result = { ...expand(library[name], 'components.' + name, [...stack, name], depth + 1), ...part };
			delete result.use;
			// ID принадлежит месту включения, а не определению компонента.
			if (part.id === undefined) delete result.id;
		}
		if (Array.isArray(part.parts)) result.parts = expandParts(part.parts, path, stack, depth + 1);
		if (part.use !== undefined && part.overrides !== undefined) {
			_tfModelApplyOverrides(result.parts, part.overrides, path);
			delete result.overrides;
		}
		return result;
	};
	const expandParts = (parts, path, stack, depth) => {
		if (parts.length > TF_MODEL_MAX_NODES - count) throw new Error((path ? path + '.' : '') + 'parts: превышен лимит раскрытия компонентов');
		return Array.from(parts, (child, i) => expand(child, _tfModelPartPath(child, i, path), stack, depth));
	};
	// Проверяем также неиспользуемые определения: скрытых циклов в библиотеке нет.
	const definitions = Object.fromEntries(Object.keys(library).map(name => [name, expand(library[name], 'components.' + name, [name])]));
	const result = { ...recipe, components: definitions };
	if (Array.isArray(recipe.parts)) result.parts = expandParts(recipe.parts, '', [], 0);
	if (recipe.overrides !== undefined) _tfModelApplyOverrides(result.parts, recipe.overrides, '');
	return result;
}

const TF_MODEL_SCHEMA = _tfDeepFreeze({
	version: 3,
	usage: 'createModel(recipe) → THREE.Group. Рекомендуемый цикл агента: getModelPresets()/createModelSchema() → рецепт → validateModelRecipe(recipe) → createModel(recipe).',
	limits: { depth: TF_MODEL_MAX_DEPTH, nodes: TF_MODEL_MAX_NODES, triangles: TF_MODEL_MAX_TRIANGLES },
	root: {
		components: 'object — библиотека именованных деталей; ссылки use, максимум 64 уровня / 10000 раскрытых узлов',
		overrides: 'object — правки деталей по путям ID от корня, после раскрытия компонентов и до repeat/mirror (см. override)',
		name: 'string — имя группы (по умолчанию "tfModel" или имя пресета)',
		preset: 'string — имя пресета из TF_MODEL_PRESETS; остальные поля переопределяют его, materials сливается по именам',
		type: 'string — тип одиночной модели (недопустим вместе с parts)',
		geometry: 'object — параметры типа (см. types)',
		materials: 'object — палитра: имя → параметры MeshStandardMaterial или экземпляр THREE.Material',
		material: 'string (имя палитры) | object (параметры) | THREE.Material — общий материал деталей без собственного',
		color: 'number|string — быстрый цвет одиночной модели (недопустим вместе с parts)',
		parts: 'array — детали сборки (см. part)',
		anchor: '"origin"|"base"|"center" — pivot группы до корневой трансформации (по умолчанию "origin")',
		position: '[x,y,z] — положение корня',
		rotation: '[x,y,z] — Euler XYZ корня, радианы',
		scale: 'число или [x,y,z] — масштаб корня',
		castShadow: 'boolean (по умолчанию true) — наследуется деталями',
		receiveShadow: 'boolean (по умолчанию true) — наследуется деталями',
		merge: 'boolean (по умолчанию false) — слить совместимые непрозрачные детали по материалу, теням и атрибутам геометрии',
		fog: 'FogManager — патч тумана для создаваемых материалов (runtime-объект, не данные)',
		sunShadow: 'boolean — CSM-патч для создаваемых материалов'
	},
	part: {
		use: 'string — имя из components; поля детали заменяют поля определения целиком, трансформации не складываются',
		id: 'string — стабильный ID среди соседних деталей (A–Z, a–z, 0–9, "_" или "-"); не наследуется корнем use',
		overrides: 'object — только вместе с use; правки по путям ID от дочерних деталей экземпляра (см. override)',
		name: 'string — имя узла для getObjectByName(); копии получают суффиксы _1..N (repeat) и _mirror[_ось] (mirror)',
		type: 'string — тип геометрии (по умолчанию "box"); недопустим вместе с parts',
		geometry: 'object — параметры типа (см. types)',
		parts: 'array — вложенные детали: подгруппа-«сустав»; наследует material/castShadow/receiveShadow',
		material: 'string (имя палитры) | object (параметры MeshStandardMaterial) | THREE.Material',
		color: 'number|string — перекрасить материал детали (не применяется к экземплярам THREE.Material)',
		position: '[x,y,z] — локальное положение',
		rotation: '[x,y,z] — Euler XYZ, радианы',
		scale: 'число или [x,y,z]',
		mirror: '"x"|"y"|"z" или массив осей — зеркальные копии относительно плоскости axis=0 родителя',
		repeat: 'object — копии: {count, mode:"line", step:[x,y,z], rotateStep?} или {count, mode:"circle", axis:"x"|"y"|"z", center?, arc?, orient?, step?}; step в circle добавляет спираль',
		castShadow: 'boolean — переопределяет унаследованное',
		receiveShadow: 'boolean — переопределяет унаследованное'
	},
	override: {
		path: 'ID/ID/... — каждый сегмент находит одну исходную деталь среди соседей; не имя узла и не индекс копии',
		fields: TF_MODEL_OVERRIDE_KEYS,
		geometry: 'Параметры дополняют исходную geometry по ключам. Остальные поля заменяются целиком.'
	},
	materialDefaults: 'Создаваемый материал: MeshStandardMaterial { roughness: 0.75 }; vertexColors включается автоматически при вершинных цветах геометрии; DoubleSide для grass/flower/plane.',
	types: _tfModelSchemaTypes(),
	presets: TF_MODEL_PRESET_INFO
});

/**
 * Машиночитаемая схема рецептов createModel (JSON-безопасный замороженный объект):
 * поля корня/детали, все типы геометрий с параметрами и дефолтами, пресеты.
 * @returns {object}
 */
function createModelSchema() { return TF_MODEL_SCHEMA; }

const TF_MODEL_ROOT_KEYS = ['components', 'overrides', 'name', 'preset', 'type', 'geometry', 'material', 'materials', 'color', 'parts', 'anchor', 'position', 'rotation', 'scale', 'castShadow', 'receiveShadow', 'merge', 'fog', 'sunShadow'];
const TF_MODEL_PART_KEYS = ['use', 'id', 'overrides', 'name', 'type', 'geometry', 'material', 'color', 'parts', 'position', 'rotation', 'scale', 'mirror', 'repeat', 'castShadow', 'receiveShadow'];
const TF_MODEL_REPEAT_KEYS = ['count', 'mode', 'step', 'rotateStep', 'axis', 'center', 'arc', 'orient'];

function _tfValidateValue(spec, value, at, errors) {
	if (spec.num === true) {
		if (typeof value !== 'number' || !Number.isFinite(value)) { errors.push(at + ': ожидается конечное число'); return; }
		if (spec.min !== undefined && value < spec.min) { errors.push(at + ': минимум ' + spec.min); return; }
		if (spec.max !== undefined && value > spec.max) { errors.push(at + ': максимум ' + spec.max); return; }
		if (spec.int === true && !Number.isInteger(value)) errors.push(at + ': ожидается целое число');
	} else if (spec.color === true) {
		if (!((typeof value === 'number' && Number.isFinite(value) && value >= 0) || typeof value === 'string')) {
			errors.push(at + ': ожидается цвет (0xRRGGBB или строка)');
		}
	} else if (spec.bool === true) {
		if (typeof value !== 'boolean') errors.push(at + ': ожидается boolean');
	} else if (spec.pts !== undefined) {
		if (!Array.isArray(value) || value.length < spec.minCount || value.length > spec.maxCount) {
			errors.push(at + ': массив из ' + spec.minCount + '..' + spec.maxCount + ' точек');
			return;
		}
		for (let i = 0; i < value.length; i++) {
			const p = value[i];
			if (!_tfModelFiniteTuple(p, spec.pts)) {
				errors.push(at + '[' + i + ']: точка из ' + spec.pts + ' конечных чисел');
				continue;
			}
			if (spec.nonNegativeX === true && p[0] < 0) errors.push(at + '[' + i + '].x: не может быть отрицательным');
		}
	} else if (spec.items !== undefined) {
		if (!Array.isArray(value) || value.length < spec.minCount || value.length > spec.maxCount) {
			errors.push(at + ': массив из ' + spec.minCount + '..' + spec.maxCount + ' элементов');
			return;
		}
		for (let i = 0; i < value.length; i++) _tfValidateValue(spec.items, value[i], at + '[' + i + ']', errors);
	} else if (spec.fields !== undefined) {
		if (value === null || typeof value !== 'object' || Array.isArray(value)) {
			errors.push(at + ': ожидается объект');
			return;
		}
		_tfValidateModelFields(spec.fields, value, at, errors, '');
	}
}

function _tfValidateModelFields(spec, value, at, errors, type) {
	for (const field of Object.keys(value)) {
		if (!Object.hasOwn(spec, field)) {
			errors.push(at + '.' + field + ': неизвестный параметр' + (type ? ' типа "' + type + '"' : ''));
		} else if (value[field] !== undefined) _tfValidateValue(spec[field], value[field], at + '.' + field, errors);
	}
	for (const field in spec) {
		if (spec[field].required === true && value[field] === undefined) errors.push(at + '.' + field + ': обязательный параметр');
	}
}

function _tfModelOnSegment(a, b, p) {
	return p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0])
		&& p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);
}

function _tfModelEdgesIntersect(a, b, c, d) {
	const abC = _tfModelCross2(a, b, c), abD = _tfModelCross2(a, b, d);
	const cdA = _tfModelCross2(c, d, a), cdB = _tfModelCross2(c, d, b);
	return (abC > 0 && abD < 0 || abC < 0 && abD > 0) && (cdA > 0 && cdB < 0 || cdA < 0 && cdB > 0)
		|| abC === 0 && _tfModelOnSegment(a, b, c) || abD === 0 && _tfModelOnSegment(a, b, d)
		|| cdA === 0 && _tfModelOnSegment(c, d, a) || cdB === 0 && _tfModelOnSegment(c, d, b);
}

function _tfValidateModelRing(points, count, at, errors) {
	if (count < 3) {
		errors.push(at + ': требуется не менее трёх вершин');
		return;
	}
	const area = _tfModelRingArea(points, count);
	for (let i = 0; i < count; i++) {
		const a = points[i], b = points[(i + 1) % count];
		if (_tfModelCross2(points[(i + count - 1) % count], a, b) === 0) {
			errors.push(at + '[' + i + ']: повторяющаяся вершина или коллинеарные соседние рёбра');
			return;
		}
		for (let j = i + 2; j < (i === 0 ? count - 1 : count); j++) {
			if (_tfModelEdgesIntersect(a, b, points[j], points[(j + 1) % count])) {
				errors.push(at + ': контур пересекает или касается самого себя');
				return;
			}
		}
	}
	if (!Number.isFinite(area) || area === 0) {
		errors.push(at + ': контур должен иметь ненулевую конечную площадь');
		return;
	}
	return Math.sign(area);
}

function _tfModelRingsIntersect(a, na, b, nb) {
	for (let i = 0; i < na; i++) {
		for (let j = 0; j < nb; j++) {
			if (_tfModelEdgesIntersect(a[i], a[(i + 1) % na], b[j], b[(j + 1) % nb])) return true;
		}
	}
	return false;
}

// Вызывается после проверки пересечений границ: точка не лежит на ребре.
function _tfModelRingContains(points, count, [x, y]) {
	let inside = false;
	for (let i = 0, j = count - 1; i < count; j = i++) {
		const a = points[j], b = points[i];
		if ((a[1] > y) !== (b[1] > y) && x < a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])) inside = !inside;
	}
	return inside;
}

function _tfValidateModelHoles({ points, holes }, at, errors) {
	const before = errors.length;
	const outer = _tfModelRingSize(points);
	_tfValidateModelRing(points, outer, at + '.points', errors);
	const sizes = holes.map((ring, i) => {
		const size = _tfModelRingSize(ring);
		_tfValidateModelRing(ring, size, at + '.holes[' + i + ']', errors);
		return size;
	});
	if (errors.length !== before) return;
	for (let i = 0; i < holes.length; i++) {
		const ring = holes[i], size = sizes[i];
		const where = at + '.holes[' + i + ']';
		if (_tfModelRingsIntersect(points, outer, ring, size) || !_tfModelRingContains(points, outer, ring[0])) {
			errors.push(where + ': отверстие должно лежать строго внутри внешнего контура');
			continue;
		}
		for (let j = 0; j < i; j++) {
			const other = holes[j], n = sizes[j];
			if (_tfModelRingsIntersect(ring, size, other, n) || _tfModelRingContains(ring, size, other[0]) || _tfModelRingContains(other, n, ring[0])) {
				errors.push(where + ': отверстие пересекается, касается или вложено в holes[' + j + ']');
			}
		}
	}
}

function _tfValidateModelLoft(sections, at, errors) {
	const count = _tfModelRingSize(sections[0].points);
	let winding;
	for (let i = 0; i < sections.length; i++) {
		const { z, points } = sections[i], where = at + '[' + i + ']';
		if (i > 0 && z <= sections[i - 1].z) errors.push(where + '.z: сечения должны идти в порядке возрастания z');
		const size = _tfModelRingSize(points);
		if (size !== count) errors.push(where + '.points: число вершин должно совпадать с первым сечением');
		const sign = _tfValidateModelRing(points, size, where + '.points', errors);
		if (i === 0) winding = sign;
		else if (sign !== undefined && winding !== undefined && sign !== winding) {
			errors.push(where + '.points: направление обхода должно совпадать с первым сечением');
		}
	}
}

function _tfValidateColor(value, at, errors) {
	if (!((typeof value === 'number' && Number.isFinite(value) && value >= 0) || typeof value === 'string')) {
		errors.push(at + ': цвет — число 0xRRGGBB или строка');
	}
}

function _tfValidateTransforms(source, path, errors) {
	const at = (field) => (path !== '' ? path + '.' : '') + field;
	for (const field of ['position', 'rotation']) {
		const value = source[field];
		if (value === undefined) continue;
		if (!_tfModelFiniteTuple(value, 3)) {
			errors.push(at(field) + ': [x, y, z] из конечных чисел');
		}
	}
	const scale = source.scale;
	if (scale !== undefined) {
		const ok = (typeof scale === 'number' && Number.isFinite(scale))
			|| _tfModelFiniteTuple(scale, 3);
		if (!ok) errors.push(at('scale') + ': число или [x, y, z]');
	}
}

function _tfValidateShadowFlags(source, path, errors) {
	const at = (field) => (path !== '' ? path + '.' : '') + field;
	for (const field of ['castShadow', 'receiveShadow']) {
		if (source[field] !== undefined && typeof source[field] !== 'boolean') errors.push(at(field) + ': ожидается boolean');
	}
}

function _tfValidateMaterialSpec(spec, at, palette, errors) {
	if (spec === undefined || spec === null) return;
	if (typeof spec === 'string') {
		if (!Object.hasOwn(palette, spec)) errors.push(at + ': в materials нет палитры "' + spec + '"');
		return;
	}
	if (typeof spec !== 'object' || Array.isArray(spec)) errors.push(at + ': имя палитры, параметры или THREE.Material');
}

function _tfValidateMaterialColor(spec, palette, at, errors) {
	const material = typeof spec === 'string' && Object.hasOwn(palette, spec) ? palette[spec] : spec;
	if (material?.isMaterial === true) errors.push(at + ': color не применяется к материалу-экземпляру');
}

// Верхняя оценка числа треугольников, в том числе для merge.
function _tfModelTriangles(type, geometry, spec) {
	const n = name => geometry[name] ?? spec[name].d;
	switch (type) {
		case 'box': return 12 * (n('bevel') > 0 ? 2 * n('bevelSegments') + 1 : 1) ** 2;
		case 'sphere': return 2 * n('segments') * Math.max(2, Math.floor(n('segments') / 2));
		case 'cylinder':
		case 'cone': return 4 * n('segments');
		case 'torus':
		case 'tube': return 2 * n('radialSegments') * n('tubularSegments');
		case 'capsule': return 2 * n('radialSegments') * (2 * n('capSegments') + 1);
		case 'plane': return 2 * n('widthSegments') * n('heightSegments');
		case 'lathe': return 2 * n('segments') * (geometry.points.length - 1);
		case 'extrude': {
			const holes = geometry.holes;
			const vertices = geometry.points.length + (holes?.reduce((sum, ring) => sum + ring.length, 0) ?? 0);
			return vertices * (4 + (n('bevel') > 0 ? 4 * n('bevelSegments') : 0)) + 4 * (holes?.length ?? 0);
		}
		case 'loft': {
			const count = _tfModelRingSize(geometry.sections[0].points);
			return 2 * count * (geometry.sections.length - 1) + (n('caps') ? 2 * (count - 2) : 0);
		}
		case 'tree': return 24 + 16 * n('tiers');
		case 'rock': return 20 * (n('detail') + 1) ** 2;
		case 'bush': return 80 * n('blobs');
		case 'grass': return 6 * n('blades');
		case 'flower': return 10 + 2 * n('petals');
		case 'sword':
		case 'fist': return 128;
	}
}

function _tfCheckModelTriangles(cost, triangles, copies, path, errors) {
	if (cost.triangles > TF_MODEL_MAX_TRIANGLES) return;
	cost.triangles += triangles * copies;
	if (cost.triangles > TF_MODEL_MAX_TRIANGLES) {
		errors.push(path + ': превышен бюджет треугольников (' + TF_MODEL_MAX_TRIANGLES + ') с учётом repeat/mirror');
	}
}

function _tfValidateTypeGeometry(type, geometry, path, errors) {
	const at = (suffix) => (path !== '' ? path + '.' : '') + suffix;
	const effectiveType = type === undefined ? 'box' : type;
	if (typeof effectiveType !== 'string' || !Object.hasOwn(TF_MODEL_TYPE_SPECS, effectiveType)) {
		errors.push(at('type') + ': неизвестный тип "' + String(effectiveType) + '" (доступны: ' + Object.keys(TF_MODEL_TYPE_SPECS).join(', ') + ')');
		return 0;
	}
	geometry ??= {};
	if (typeof geometry !== 'object' || Array.isArray(geometry)) { errors.push(at('geometry') + ': ожидается объект'); return 0; }
	const spec = TF_MODEL_TYPE_SPECS[effectiveType];
	const previousErrors = errors.length;
	_tfValidateModelFields(spec, geometry, at('geometry'), errors, effectiveType);
	if (errors.length === previousErrors) {
		if (effectiveType === 'extrude' && geometry.holes?.length) _tfValidateModelHoles(geometry, at('geometry'), errors);
		if (effectiveType === 'loft') _tfValidateModelLoft(geometry.sections, at('geometry.sections'), errors);
	}
	if (effectiveType === 'cylinder' && geometry.radiusTop === 0 && geometry.radiusBottom === 0) {
		errors.push(at('geometry') + ': radiusTop и radiusBottom не могут быть одновременно равны 0');
	}
	return errors.length === previousErrors ? _tfModelTriangles(effectiveType, geometry, spec) : 0;
}

function _tfValidateRepeat(repeat, at, errors) {
	if (repeat === null || typeof repeat !== 'object' || Array.isArray(repeat)) { errors.push(at + ': ожидается объект'); return 1; }
	const previousErrors = errors.length;
	for (const key of Object.keys(repeat)) {
		if (!TF_MODEL_REPEAT_KEYS.includes(key)) errors.push(at + '.' + key + ': неизвестное поле');
	}
	const count = repeat.count === undefined ? 2 : repeat.count;
	if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 1024) errors.push(at + '.count: целое 1..1024');
	const mode = repeat.mode === undefined ? 'line' : repeat.mode;
	if (mode !== 'line' && mode !== 'circle') errors.push(at + '.mode: "line" или "circle"');
	for (const field of ['step', 'rotateStep', 'center']) {
		const value = repeat[field];
		if (value === undefined) continue;
		if (!_tfModelFiniteTuple(value, 3)) {
			errors.push(at + '.' + field + ': [x, y, z] из конечных чисел');
		}
	}
	if (mode === 'line' && Number.isInteger(count) && count > 1 && repeat.step === undefined) errors.push(at + '.step: обязателен для mode "line"');
	if (mode === 'circle') {
		if (repeat.axis !== undefined && !['x', 'y', 'z'].includes(repeat.axis)) errors.push(at + '.axis: "x"|"y"|"z"');
		if (repeat.arc !== undefined && (typeof repeat.arc !== 'number' || !Number.isFinite(repeat.arc) || repeat.arc === 0 || Math.abs(repeat.arc) > Math.PI * 8)) {
			errors.push(at + '.arc: конечное ненулевое число, |arc| ≤ 8π');
		}
		if (repeat.orient !== undefined && typeof repeat.orient !== 'boolean') errors.push(at + '.orient: ожидается boolean');
	}
	return errors.length === previousErrors ? count : 1;
}

function _tfValidatePart(part, path, palette, errors, inheritedMaterial, cost, copies = 1, depth = 1) {
	if (depth > TF_MODEL_MAX_DEPTH) { errors.push(path + ': превышен лимит глубины (' + TF_MODEL_MAX_DEPTH + ')'); return; }
	if (part === null || typeof part !== 'object' || Array.isArray(part)) { errors.push(path + ': ожидается объект'); return; }
	for (const key of Object.keys(part)) {
		if (!TF_MODEL_PART_KEYS.includes(key)) errors.push(path + ': неизвестное поле "' + key + '"');
	}
	if (part.use !== undefined) errors.push(path + '.use: требуется библиотека components с определением ' + String(part.use));
	if (part.overrides !== undefined) errors.push(path + '.overrides: требуется use');
	if (part.id !== undefined && (typeof part.id !== 'string' || !TF_MODEL_ID_PATTERN.test(part.id))) {
		errors.push(path + '.id: непустая строка из A–Z, a–z, 0–9, "_" или "-"');
	}
	if (part.name !== undefined && typeof part.name !== 'string') errors.push(path + '.name: ожидается строка');
	_tfValidateTransforms(part, path, errors);
	_tfValidateShadowFlags(part, path, errors);
	if (part.color !== undefined) _tfValidateColor(part.color, path + '.color', errors);
	_tfValidateMaterialSpec(part.material, path + '.material', palette, errors);
	const material = part.material === undefined ? inheritedMaterial : part.material;
	if (part.mirror !== undefined) {
		const axes = _tfModelMirrorAxes(part.mirror);
		if (axes.length === 0 || axes.some(axis => !['x', 'y', 'z'].includes(axis))) {
			errors.push(path + '.mirror: "x"|"y"|"z" или непустой массив осей');
		} else copies *= 1 + axes.length;
	}
	if (part.repeat !== undefined) copies *= _tfValidateRepeat(part.repeat, path + '.repeat', errors);
	if (cost) {
		cost.nodes += copies;
		if (cost.nodes > TF_MODEL_MAX_NODES) {
			errors.push(path + ': превышен бюджет узлов (' + TF_MODEL_MAX_NODES + ') с учётом repeat/mirror');
			return;
		}
	}
	if (part.parts !== undefined) {
		if (part.type !== undefined) errors.push(path + ': type недопустим вместе с parts');
		if (part.geometry !== undefined) errors.push(path + ': geometry недопустимо вместе с parts');
		if (part.color !== undefined) errors.push(path + ': color недопустим вместе с parts');
		if (!Array.isArray(part.parts) || part.parts.length === 0) { errors.push(path + '.parts: непустой массив'); return; }
		_tfValidateParts(part.parts, path, palette, errors, material, cost, copies, depth + 1);
	} else {
		if (part.color !== undefined) _tfValidateMaterialColor(material, palette, path + '.color', errors);
		const triangles = _tfValidateTypeGeometry(part.type, part.geometry, path, errors);
		if (cost) _tfCheckModelTriangles(cost, triangles, copies, path, errors);
	}
}

function _tfValidateParts(parts, path, palette, errors, material, cost, copies, depth) {
	if (parts.length > TF_MODEL_MAX_NODES) {
		errors.push((path ? path + '.' : '') + 'parts: превышен бюджет узлов (' + TF_MODEL_MAX_NODES + ')');
		return;
	}
	let ids;
	for (let i = 0; i < parts.length && (!cost || cost.nodes <= TF_MODEL_MAX_NODES); i++) {
		const part = parts[i];
		const partPath = _tfModelPartPath(part, i, path);
		const id = part?.id;
		if (typeof id === 'string') {
			ids ??= new Set();
			if (ids.has(id)) errors.push(partPath + '.id: повторяющийся ID "' + id + '" среди соседних деталей');
			ids.add(id);
		}
		_tfValidatePart(part, partPath, palette, errors, material, cost, copies, depth);
	}
}

/**
 * Проверить рецепт createModel без создания геометрий по тем же правилам,
 * что и при сборке, включая раскрытие пресета/компонентов и бюджет модели.
 * @param {object} recipe Рецепт модели.
 * @returns {{ok: boolean, errors: string[]}} Результат проверки с путями ошибок.
 */
function validateModelRecipe(recipe) {
	const errors = [];
	_tfPrepareModelRecipe(recipe, errors);
	return { ok: errors.length === 0, errors };
}

function _tfPrepareModelRecipe(recipe, errors) {
	if (recipe === null || typeof recipe !== 'object' || Array.isArray(recipe)) {
		errors.push('recipe: ожидается объект');
		return;
	}
	let effective;
	try { effective = _tfModelResolveComponents(_tfModelApplyPreset(recipe)); }
	catch (error) { errors.push(error.message); return; }
	const palette = (effective.materials !== null && typeof effective.materials === 'object' && !Array.isArray(effective.materials))
		? effective.materials
		: {};
	for (const key of Object.keys(recipe)) {
		if (!TF_MODEL_ROOT_KEYS.includes(key)) errors.push('неизвестное поле "' + key + '"');
	}
	if (effective.components) for (const [name, part] of Object.entries(effective.components)) {
		_tfValidatePart(part, 'components.' + name, palette, errors);
	}
	if (effective.name !== undefined && typeof effective.name !== 'string') errors.push('name: ожидается строка');
	if (effective.anchor !== undefined && !['origin', 'base', 'center'].includes(effective.anchor)) errors.push('anchor: "origin" | "base" | "center"');
	if (effective.merge !== undefined && typeof effective.merge !== 'boolean') errors.push('merge: ожидается boolean');
	if (effective.sunShadow !== undefined && typeof effective.sunShadow !== 'boolean') errors.push('sunShadow: ожидается boolean');
	_tfValidateTransforms(effective, '', errors);
	_tfValidateShadowFlags(effective, '', errors);
	_tfValidateMaterialSpec(effective.material, 'material', palette, errors);
	if (effective.materials !== undefined) {
		if (palette !== effective.materials) errors.push('materials: ожидается объект { имя: параметры }');
		else for (const [name, entry] of Object.entries(palette)) {
			if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
				errors.push('materials.' + name + ': объект параметров или THREE.Material');
			}
		}
	}
	const cost = { nodes: 0, triangles: 0 };
	if (effective.parts !== undefined) {
		if (effective.type !== undefined) errors.push('type: недопустим вместе с parts');
		if (effective.geometry !== undefined) errors.push('geometry: недопустимо вместе с parts');
		if (effective.color !== undefined) errors.push('color: недопустим вместе с parts');
		if (!Array.isArray(effective.parts) || effective.parts.length === 0) errors.push('parts: ожидается непустой массив');
		else _tfValidateParts(effective.parts, '', palette, errors, effective.material, cost, 1, 1);
	} else {
		if (effective.color !== undefined) {
			_tfValidateColor(effective.color, 'color', errors);
			_tfValidateMaterialColor(effective.material, palette, 'color', errors);
		}
		_tfCheckModelTriangles(cost, _tfValidateTypeGeometry(effective.type, effective.geometry, '', errors), 1, 'geometry', errors);
	}
	return effective;
}

/**
 * Создать модель или сборку по рецепту — JSON-данным, без ручного Mesh/Material.
 *
 * Одиночная модель: `{ type, geometry, material, color }`. Сборка: `parts` —
 * детали (примитив/процедурная геометрия либо вложенная подгруппа-«сустав» со
 * своими `parts`). Симметрию задаёт `mirror`, повторяющиеся элементы — `repeat`
 * (лестницы, заборы, спицы, зубцы). Готовые образцы — `preset` (см.
 * `getModelPresets()`); формат целиком описывает `createModelSchema()`,
 * проверка без сборки — `validateModelRecipe(recipe)`.
 * @param {object} [options] Рецепт модели (чистые данные; экземпляры THREE.Material и FogManager допустимы).
 * @param {string} [options.name='tfModel'] Имя группы.
 * @param {string} [options.preset] Имя пресета из `TF_MODEL_PRESETS`; остальные поля переопределяют его (`materials` сливается по именам).
 * @param {string} [options.type='box'] Тип одиночной модели: box/sphere/cylinder/cone/torus/capsule/plane/lathe/extrude/loft/tube или tree/rock/bush/grass/flower/sword/fist.
 * @param {object} [options.geometry] Параметры типа (см. `createModelSchema().types`).
 * @param {object} [options.materials] Палитра: имя → параметры MeshStandardMaterial или экземпляр; детали ссылаются через `material: 'имя'`.
 * @param {THREE.Material|object|string} [options.material] Общий материал деталей без собственного (экземпляр, параметры или имя палитры).
 * @param {number|string} [options.color] Быстрый цвет одиночной модели.
 * @param {object} [options.components] Библиотека деталей {имя: деталь}; parts[].use ссылается на определение. Поля экземпляра заменяют поля определения целиком.
 * @param {object} [options.overrides] Правки деталей по путям стабильных ID (`axle/wheel/tire`), до repeat/mirror.
 * @param {object[]} [options.parts] Детали с опциональными `id`, `name`, геометрией или вложенными `parts`. Деталь с `use` может задать собственные `overrides` для потомков.
 * @param {'origin'|'base'|'center'} [options.anchor='origin'] Локальный pivot до корневой трансформации.
 * @param {number[]} [options.position] [x,y,z]; rotation — Euler XYZ в радианах; scale — число или [x,y,z].
 * @param {boolean} [options.castShadow=true] / receiveShadow — общие настройки; наследуются деталями и переопределяются ими.
 * @param {boolean} [options.merge=false] Слить совместимые непрозрачные детали с одинаковым материалом, теневыми флагами и атрибутами геометрии.
 * @param {FogManager} [options.fog] Патч только для создаваемых материалов.
 * @param {boolean} [options.sunShadow=false] CSM-патч только для создаваемых материалов.
 * @returns {THREE.Group & {dispose: Function}} Именованные узлы доступны через getObjectByName();
 * копии mirror/repeat получают суффиксы `_mirror[_ось]` и `_1..N`.
 * dispose() освобождает собственные геометрии/материалы; переданные материалы и текстуры остаются у вызывающего.
 */
function createModel(options = {}) {
	const errors = [];
	const recipe = _tfPrepareModelRecipe(options, errors);
	if (errors.length !== 0) throw new Error('createModel: ' + errors.join('; '));
	const group = new Group();
	group.name = recipe.name !== undefined ? recipe.name : 'tfModel';
	const geometries = new Set(), materials = new Set();
	let disposed = false;
	group.dispose = () => {
		if (disposed) return;
		disposed = true;
		group.removeFromParent();
		group.clear();
		for (const geometry of geometries) geometry.dispose();
		for (const material of materials) material.dispose();
		geometries.clear(); materials.clear();
	};
	try {
		const anchor = recipe.anchor === undefined ? 'origin' : recipe.anchor;
		const ctx = {
			geometries, materials,
			palette: recipe.materials,
			paletteCache: new Map(),
			fog: recipe.fog,
			sunShadow: recipe.sunShadow
		};
		const rootDefaults = { material: recipe.material, castShadow: recipe.castShadow, receiveShadow: recipe.receiveShadow };
		// У одиночной модели position/rotation/scale относятся только к корневой группе.
		const parts = recipe.parts === undefined
			? [{ type: recipe.type, geometry: recipe.geometry, material: recipe.material, color: recipe.color }]
			: recipe.parts;
		for (let i = 0; i < parts.length; i++) {
			const built = _tfModelBuildPart(parts[i], _tfModelPartPath(parts[i], i, ''), ctx, rootDefaults, i);
			for (const object of built) group.add(object);
		}
		if (anchor !== 'origin') {
			const bounds = new Box3().setFromObject(group, true);
			const offset = bounds.getCenter(new Vector3());
			if (anchor === 'base') offset.y = bounds.min.y;
			for (const child of group.children) child.position.sub(offset);
		}
		if (recipe.merge === true) _tfModelMergeParts(group, geometries);
		_tfModelTransform(group, recipe);
		group.updateMatrixWorld(true);
		return group;
	} catch (error) {
		group.dispose();
		throw error;
	}
}

function _tfGLTFLocalResources(node, resources) {
	if (node.isSkinnedMesh) resources.add(node.skeleton);
	if (node.isInstancedMesh || node.isLight && node.shadow) resources.add(node);
}

function _tfGLTFStableTargets({ json }) {
	return {
		name: 'THREEFORGE_stable_animation_targets',
		beforeRoot() {
			if (!json.animations?.length) return;
			const sanitize = THREE.PropertyBinding.sanitizeNodeName;
			const names = new Set((json.nodes ?? []).map(node => sanitize(node.name ?? '')));
			for (const { channels } of json.animations) {
				for (const { target } of channels) {
					const node = json.nodes?.[target.node];
					if (!node || sanitize(node.name ?? '') !== '') continue;
					// Без имени GLTFLoader привязывает трек к UUID только исходного узла.
					let name = '__tf_node_' + target.node;
					while (names.has(name)) name += '_';
					names.add(name);
					node.name = name;
				}
			}
		}
	};
}

function _tfPrepareGLTF(gltf, clone, ownsBitmaps) {
	const resources = new Set(), bitmaps = new Set();
	const targets = new Set(), bindings = new Map();
	for (const clip of gltf.animations) {
		for (const track of clip.tracks) {
			bindings.set(track, THREE.PropertyBinding.parseTrackName(track.name).nodeName);
		}
	}
	const clips = gltf.scenes.map(scene => {
		targets.clear();
		scene.traverse(node => {
			if (node.name) targets.add(node.name);
			_tfGLTFLocalResources(node, resources);
			if (node.geometry) resources.add(node.geometry);
			if (!node.material) return;
			for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
				if (resources.has(material)) continue;
				resources.add(material);
				for (const texture of Object.values(material)) {
					if (!texture?.isTexture || resources.has(texture)) continue;
					resources.add(texture);
					if (ownsBitmaps && typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) {
						bitmaps.add(texture.image);
					}
				}
			}
		});
		const sceneClips = [];
		for (const clip of gltf.animations) {
			const tracks = clip.tracks.filter(track => targets.has(bindings.get(track)));
			if (tracks.length === clip.tracks.length) sceneClips.push(clip);
			else if (tracks.length) sceneClips.push(new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode));
		}
		return Object.freeze(sceneClips);
	});
	return {
		scenes: gltf.scenes, defaultScene: gltf.scenes.indexOf(gltf.scene), clips, clone,
		dispose() {
			for (const resource of resources) resource.dispose();
			for (const bitmap of bitmaps) bitmap.close();
		}
	};
}

const _tfAnimationBudgetEntries = new WeakMap();
const _tfAnimationActive = Symbol('animationActive');

/** @typedef {{priority?: number, minInterval?: number, enabled?: boolean}} AnimationBudgetPolicy */
/** @typedef {{configure: (policy: AnimationBudgetPolicy) => void, remove: () => void}} AnimationBudgetRegistration */
/** @typedef {{readonly size: number, add: (animator: {update: (dt: number) => void}, policy?: AnimationBudgetPolicy) => AnimationBudgetRegistration, update: (dt: number) => number, dispose: () => void}} AnimationBudget */

/**
 * Ограничить число обновлений анимации за кадр. Пропущенное время передаётся при следующей выборке.
 * @param {object} [options]
 * @param {number} [options.maxUpdatesPerFrame=32] Положительный целочисленный лимит.
 * @returns {AnimationBudget}
 */
function createAnimationBudget({ maxUpdatesPerFrame = 32 } = {}) {
	if (!Number.isSafeInteger(maxUpdatesPerFrame) || maxUpdatesPerFrame < 1) {
		throw new RangeError('createAnimationBudget: maxUpdatesPerFrame должен быть положительным целым числом');
	}
	const entries = new Set(), candidates = [];
	let now = 0, disposed = false, updating = false;
	const compare = (a, b) => a.rank - b.rank;
	function ready(entry, tolerance) {
		const elapsed = now - entry.sampleAt;
		return entry.enabled && elapsed > 0 && elapsed + tolerance >= entry.minInterval
			&& (entry.animator[_tfAnimationActive]?.() ?? true);
	}
	return {
		get size() { return entries.size; },
		add(animator, policy) {
			if (disposed) throw new Error('AnimationBudget: бюджет уже освобождён');
			if (typeof animator?.update !== 'function') throw new TypeError('AnimationBudget: требуется animator.update(dt)');
			if (animator[_tfAnimationActive]?.() === null) throw new Error('AnimationBudget: аниматор уже освобождён');
			if (_tfAnimationBudgetEntries.has(animator)) throw new Error('AnimationBudget: аниматор уже зарегистрирован');
			const entry = { animator, sampleAt: now, priority: 0, minInterval: 0, enabled: true, rank: 0, remove,
				reset() { entry.sampleAt = now; } };
			function configure({ priority = entry.priority, minInterval = entry.minInterval, enabled = entry.enabled } = {}) {
				if (entry.animator === null) throw new Error('AnimationBudget: регистрация уже снята');
				if (!Number.isFinite(priority) || priority < 0 || !Number.isFinite(minInterval) || minInterval < 0) {
					throw new RangeError('AnimationBudget: priority и minInterval должны быть конечными неотрицательными числами');
				}
				if (typeof enabled !== 'boolean') throw new TypeError('AnimationBudget: enabled должен быть boolean');
				entry.priority = priority;
				entry.minInterval = minInterval;
				entry.enabled = enabled;
			}
			function remove() {
				if (entry.animator === null) return;
				_tfAnimationBudgetEntries.delete(entry.animator);
				entries.delete(entry);
				entry.animator = null;
			}
			configure(policy);
			entries.add(entry);
			_tfAnimationBudgetEntries.set(animator, entry);
			return { configure, remove };
		},
		update(dt) {
			if (disposed) return 0;
			if (!Number.isFinite(dt) || dt < 0) throw new RangeError('AnimationBudget: dt должен быть конечным и неотрицательным');
			if (dt === 0) return 0;
			if (updating) throw new Error('AnimationBudget: повторный вызов update из аниматора');
			now += dt;
			const tolerance = now * Number.EPSILON * 4;
			let updated = 0;
			updating = true;
			try {
				for (const entry of entries) if (ready(entry, tolerance)) {
					entry.rank = entry.sampleAt + entry.minInterval - entry.priority;
					candidates.push(entry);
				}
				// Возраст просрочки обгоняет конечную фору приоритета.
				if (candidates.length > maxUpdatesPerFrame) candidates.sort(compare);
				for (const entry of candidates) {
					if (entry.animator === null || !ready(entry, tolerance)) continue;
					const elapsed = now - entry.sampleAt;
					entry.sampleAt = now;
					entry.animator.update(elapsed);
					if (++updated === maxUpdatesPerFrame) break;
				}
				return updated;
			} finally {
				updating = false;
				candidates.length = 0;
			}
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			for (const entry of entries) entry.remove();
		}
	};
}

function _tfCreateGLTFAnimator(scene, clips, states, onDispose) {
	const byName = new Map(), configs = new Map(), usedClips = new Set();
	for (const clip of clips) byName.set(clip.name, byName.has(clip.name) ? null : clip);
	for (const [name, { clip, loop = 'repeat', speed = 1 }] of Object.entries(states)) {
		const source = typeof clip === 'string' ? byName.get(clip) : Number.isInteger(clip) ? clips[clip] : undefined;
		if (!source) throw new RangeError(`glTF animator: неизвестный или неоднозначный клип для ${name}: ${clip}`);
		if (loop !== 'once' && loop !== 'repeat') throw new RangeError(`glTF animator: неизвестный режим цикла для ${name}: ${loop}`);
		if (!Number.isFinite(speed) || speed <= 0) throw new RangeError(`glTF animator: скорость ${name} должна быть положительной`);
		// Mixer caches actions by clip UUID. Aliases need separate actions, not duplicated keyframes.
		const actionClip = usedClips.has(source)
			? new THREE.AnimationClip(source.name, source.duration, source.tracks, source.blendMode)
			: source;
		usedClips.add(source);
		configs.set(name, { clip: actionClip, loop, speed, action: null });
	}
	const mixer = new THREE.AnimationMixer(scene);
	const active = new Map(); // Action → its starting weight in the current fade.
	let state = null, target = null, elapsed = 0, duration = 0, disposed = false;

	function stop() {
		mixer.stopAllAction();
		active.clear();
		state = target = null;
		duration = 0;
	}

	const animator = {
		[_tfAnimationActive]() { return disposed ? null : target !== null && (duration > 0 || !target.paused); },
		get state() { return state; },
		play(name, { fade = 0, restart = false } = {}) {
			if (disposed) throw new Error('glTF animator: контроллер уже освобождён');
			const config = configs.get(name);
			if (!config) throw new RangeError(`glTF animator: неизвестное состояние ${name}`);
			if (!Number.isFinite(fade) || fade < 0) throw new RangeError('glTF animator: длительность перехода должна быть неотрицательной');
			if (state === name && !restart) return;

			if (config.action === null) {
				const once = config.loop === 'once';
				config.action = mixer.clipAction(config.clip)
					.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity)
					.setEffectiveTimeScale(config.speed);
				config.action.clampWhenFinished = once;
			}
			const next = config.action;
			const wasActive = active.has(next);
			duration = active.size > 0 ? fade : 0;
			elapsed = 0;
			for (const action of active.keys()) {
				if (duration > 0) active.set(action, action.getEffectiveWeight());
				else if (action !== next) {
					action.stop();
					active.delete(action);
				}
			}
			if (!wasActive || restart) next.reset();
			if (!wasActive) active.set(next, 0);
			next.setEffectiveWeight(duration > 0 ? active.get(next) : 1).play();
			state = name;
			target = next;
			const entry = _tfAnimationBudgetEntries.get(animator);
			if (entry) entry.reset();
			mixer.update(0);
		},
		update(dt) {
			if (target === null) return;
			if (!Number.isFinite(dt) || dt < 0) throw new RangeError('glTF animator: dt должен быть неотрицательным');
			if (duration > 0) {
				elapsed += dt;
				const t = Math.min(elapsed / duration, 1);
				for (const [action, weight] of active) {
					if (action === target) action.setEffectiveWeight(weight + (1 - weight) * t);
					else if (t < 1) action.setEffectiveWeight(weight * (1 - t));
					else {
						action.stop();
						active.delete(action);
					}
				}
				if (t === 1) duration = 0;
			}
			mixer.update(dt);
		},
		stop,
		dispose() {
			if (disposed) return;
			disposed = true;
			_tfAnimationBudgetEntries.get(animator)?.remove();
			stop();
			mixer.uncacheRoot(scene);
			configs.clear();
			onDispose();
		}
	};
	return animator;
}

/**
 * @typedef {object} GLTFAnimationState
 * @property {string|number} clip Имя или индекс в instance.animations.
 * @property {'repeat'|'once'} [loop='repeat'] Цикл или удержание последнего кадра.
 * @property {number} [speed=1] Множитель скорости.
 */

/**
 * @typedef {object} GLTFAnimator
 * @property {string|null} state Выбранное состояние; null до play или после stop.
 * @property {(name: string, options?: {fade?: number, restart?: boolean}) => void} play
 * @property {(dt: number) => void} update Дельта в секундах.
 * @property {() => void} stop
 * @property {() => void} dispose
 */

/** @typedef {{scene: THREE.Object3D, animations: readonly THREE.AnimationClip[], createAnimator: (states: Record<string, GLTFAnimationState>) => GLTFAnimator, dispose: () => void}} GLTFInstance */

/** @typedef {{instantiate: (sceneIndex?: number) => GLTFInstance, dispose: () => void}} GLTFAsset */

/**
 * Кэш glTF 2.0 / GLB. Addons three загружаются только при первом load.
 * @param {object} [options]
 * @param {string|URL} [options.baseURL] База относительных URL; по умолчанию document.baseURI.
 * @param {Function} [options.configureLoader] Настройка GLTFLoader (в том числе асинхронная) перед первой загрузкой.
 * @returns {{load: (url: string|URL) => Promise<GLTFAsset>}}
 */
function createGLTFCache({ baseURL, configureLoader } = {}) {
	const entries = new Map();
	let loader;
	function getLoader() {
		loader ??= Promise.all([
			import('three/addons/loaders/GLTFLoader.js'),
			import('three/addons/utils/SkeletonUtils.js')
		]).then(async ([{ GLTFLoader }, { clone }]) => {
			const gltfLoader = new GLTFLoader();
			gltfLoader.register(_tfGLTFStableTargets);
			await configureLoader?.(gltfLoader);
			return { gltfLoader, clone };
		}).catch(error => { loader = undefined; throw error; });
		return loader;
	}
	function release(key, entry) {
		if (--entry.refs !== 0) return;
		entries.delete(key);
		const asset = entry.asset;
		entry.asset = entry.pending = null;
		asset.dispose();
	}
	return {
		async load(url) {
			const resolved = new URL(url, baseURL ?? globalThis.document?.baseURI);
			resolved.hash = ''; // Фрагмент не входит в URL сетевого ресурса.
			const key = resolved.href;
			let entry = entries.get(key);
			if (entry === undefined) {
				entry = { refs: 0, asset: null, pending: null };
				entries.set(key, entry);
				entry.pending = getLoader().then(async ({ gltfLoader, clone }) => {
					const ownsBitmaps = !THREE.Cache.enabled;
					const gltf = await gltfLoader.loadAsync(key);
					entry.asset = _tfPrepareGLTF(gltf, clone, ownsBitmaps && !THREE.Cache.enabled);
					entry.pending = null;
				}).catch(error => {
					entries.delete(key);
					throw error;
				});
			}
			entry.refs++;
			if (entry.pending !== null) await entry.pending;
			let disposed = false;
			return {
				instantiate(sceneIndex) {
					if (disposed) throw new Error('createGLTFCache: ссылка на ассет уже освобождена');
					const asset = entry.asset;
					const index = sceneIndex ?? asset.defaultScene;
					if (!Number.isInteger(index) || index < 0 || index >= asset.scenes.length) {
						throw new RangeError('createGLTFCache: нет сцены ' + index + ' в ' + key);
					}
					const scene = asset.clone(asset.scenes[index]);
					const resources = new Set();
					scene.traverse(node => _tfGLTFLocalResources(node, resources));
					entry.refs++;
					let released = false;
					let animator = null;
					return {
						scene, animations: asset.clips[index],
						createAnimator(states) {
							if (released) throw new Error('createGLTFCache: экземпляр уже освобождён');
							if (animator !== null) throw new Error('createGLTFCache: у экземпляра уже есть контроллер анимации');
							animator = _tfCreateGLTFAnimator(scene, asset.clips[index], states, () => { animator = null; });
							return animator;
						},
						dispose() {
							if (released) return;
							released = true;
							animator?.dispose();
							scene.removeFromParent();
							scene.clear();
							for (const resource of resources) resource.dispose();
							resources.clear();
							release(key, entry);
						}
					};
				},
				dispose() {
					if (disposed) return;
					disposed = true;
					release(key, entry);
				}
			};
		}
	};
}

/** @typedef {{kind: 'recipe', recipe: object} | {kind: 'gltf', url: string|URL, scene?: number}} ModelSource */

/**
 * @typedef {object} ModelPrefab
 * @property {Record<string, {position?: number[], rotation?: number[]}>} [sockets] Позы креплений относительно корня.
 * @property {Record<string, {shape: 'aabb'|'sphere', position?: number[], halfExtents?: number[], radius?: number, sensor?: boolean, collisionGroup?: number, collisionMask?: number}>} [colliders] Статические коллайдеры относительно корня.
 * @property {Record<string, GLTFAnimationState>} [animations] Именованные состояния glTF.
 * @property {{distance: number, hysteresis?: number, model: ModelSource}[]} [lod] Упрощённые статические варианты в порядке увеличения дистанции.
 */

/**
 * Проверить JSON-описание prefab; наличие клипов проверяется при создании экземпляра.
 * @param {ModelPrefab} prefab
 * @param {'recipe'|'gltf'} kind Тип модели.
 * @returns {{ok: boolean, errors: string[]}}
 */
function validateModelPrefab(prefab, kind) {
	const errors = [];
	const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
	const positive = value => Number.isFinite(value) && value > 0;
	const tuple = (value, check = Number.isFinite) => Array.isArray(value) && value.length === 3
		&& check(value[0]) && check(value[1]) && check(value[2]);
	const uint32 = value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
	function fields(value, path, allowed) {
		if (!record(value)) { errors.push(`${path}: требуется объект`); return false; }
		for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push(`${path}.${key}: неизвестное поле`);
		return true;
	}
	function entries(key, check) {
		if (!Object.hasOwn(prefab, key)) return;
		const path = `prefab.${key}`;
		if (!record(prefab[key])) { errors.push(`${path}: требуется объект`); return; }
		for (const [name, value] of Object.entries(prefab[key])) {
			const entry = `${path}[${JSON.stringify(name)}]`;
			if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) errors.push(`${entry}: недопустимое имя`);
			check(value, entry);
		}
	}
	function optional(value, path, key, check, message) {
		if (Object.hasOwn(value, key) && !check(value[key])) errors.push(`${path}.${key}: ${message}`);
	}
	if (kind !== 'recipe' && kind !== 'gltf') errors.push('prefab: тип модели должен быть recipe или gltf');
	if (fields(prefab, 'prefab', ['sockets', 'colliders', 'animations', 'lod'])) {
		entries('sockets', (value, path) => {
			if (!fields(value, path, ['position', 'rotation'])) return;
			optional(value, path, 'position', tuple, 'требуются три конечных числа');
			optional(value, path, 'rotation', tuple, 'требуются три угла в радианах');
		});
		entries('colliders', (value, path) => {
			const shape = value?.shape;
			const size = shape === 'aabb' ? 'halfExtents' : 'radius';
			if (!fields(value, path, ['shape', size, 'position', 'sensor', 'collisionGroup', 'collisionMask'])) return;
			if (shape === 'aabb') {
				if (!tuple(value.halfExtents, positive)) errors.push(`${path}.halfExtents: требуются три положительных полуразмера`);
			} else if (shape === 'sphere') {
				if (!positive(value.radius)) errors.push(`${path}.radius: требуется положительный радиус`);
			} else errors.push(`${path}.shape: допустимы aabb и sphere`);
			optional(value, path, 'position', tuple, 'требуются три конечных числа');
			optional(value, path, 'sensor', x => typeof x === 'boolean', 'требуется boolean');
			for (const key of ['collisionGroup', 'collisionMask']) optional(value, path, key, uint32, 'требуется uint32');
		});
		if (kind === 'recipe' && Object.hasOwn(prefab, 'animations')) errors.push('prefab.animations: доступно только для glTF');
		entries('animations', (value, path) => {
			if (!fields(value, path, ['clip', 'loop', 'speed'])) return;
			const { clip } = value;
			if (!(typeof clip === 'string' && clip.trim() !== '') && !(Number.isSafeInteger(clip) && clip >= 0)) {
				errors.push(`${path}.clip: требуется имя или неотрицательный индекс клипа`);
			}
			optional(value, path, 'loop', x => x === 'once' || x === 'repeat', 'допустимы once и repeat');
			optional(value, path, 'speed', positive, 'требуется положительная скорость');
		});
		if (Object.hasOwn(prefab, 'lod')) {
			if (!Array.isArray(prefab.lod) || prefab.lod.length === 0) {
				errors.push('prefab.lod: требуется непустой массив');
			} else {
				let previous = 0;
				for (let i = 0; i < prefab.lod.length; i++) {
					const level = prefab.lod[i], path = `prefab.lod[${i}]`;
					if (!fields(level, path, ['distance', 'hysteresis', 'model'])) continue;
					const { distance, hysteresis, model } = level;
					const validHysteresis = hysteresis === undefined || (Number.isFinite(hysteresis) && hysteresis >= 0 && hysteresis < 1);
					if (!validHysteresis) errors.push(`${path}.hysteresis: требуется число в [0, 1)`);
					if (!Number.isFinite(distance) || distance <= previous) {
						errors.push(`${path}.distance: требуется конечная дистанция больше предыдущей (${previous})`);
					} else {
						if (validHysteresis && distance * (1 - (hysteresis ?? 0)) <= previous) {
							errors.push(`${path}.hysteresis: граница возврата должна быть выше предыдущей дистанции`);
						}
						previous = distance;
					}
					if (model?.kind === 'recipe') {
						if (fields(model, `${path}.model`, ['kind', 'recipe'])) {
							const check = validateModelRecipe(model.recipe);
							for (const error of check.errors) errors.push(`${path}.model: ${error}`);
						}
					} else if (model?.kind === 'gltf') {
						if (fields(model, `${path}.model`, ['kind', 'url', 'scene'])) {
							if (!(model.url instanceof URL) && !(typeof model.url === 'string' && model.url.trim())) {
								errors.push(`${path}.model.url: требуется URL`);
							}
							optional(model, `${path}.model`, 'scene', x => x === undefined || (Number.isSafeInteger(x) && x >= 0), 'требуется целый неотрицательный индекс');
						}
					} else errors.push(`${path}.model: требуется источник recipe или gltf`);
				}
			}
		}
	}
	return { ok: errors.length === 0, errors };
}

let _tfPrefabGLTFCache;

async function _tfLoadModelVisual(source, cache) {
	if (source.kind === 'recipe') {
		const scene = createModel(source.recipe);
		return { scene, dispose: scene.dispose };
	}
	const asset = await (cache ?? (_tfPrefabGLTFCache ??= createGLTFCache())).load(source.url);
	try { return asset.instantiate(source.scene); }
	finally { asset.dispose(); }
}

function _tfPrefabSphereScale(e) {
	// Верхняя граница максимального растяжения, в том числе при shear от родителя.
	const xx = e[0] ** 2 + e[1] ** 2 + e[2] ** 2;
	const yy = e[4] ** 2 + e[5] ** 2 + e[6] ** 2;
	const zz = e[8] ** 2 + e[9] ** 2 + e[10] ** 2;
	const xy = Math.abs(e[0] * e[4] + e[1] * e[5] + e[2] * e[6]);
	const xz = Math.abs(e[0] * e[8] + e[1] * e[9] + e[2] * e[10]);
	const yz = Math.abs(e[4] * e[8] + e[5] * e[9] + e[6] * e[10]);
	return Math.sqrt(Math.max(xx + xy + xz, yy + xy + yz, zz + xz + yz));
}

/**
 * Создать независимый игровой экземпляр из prefab (в том числе из `model:catalog export-prefab`).
 * @param {ModelSource & {prefab: ModelPrefab}} input
 * @param {object} [options]
 * @param {PhysicsWorld} [options.physics] Если не задан, тела не создаются.
 * @param {THREE.Object3D} [options.parent] Родитель корня.
 * @param {number[]} [options.position] Локальный XYZ корня.
 * @param {number[]} [options.rotation] Локальный Euler XYZ в радианах.
 * @param {ReturnType<typeof createGLTFCache>} [options.cache] Кэш glTF; по умолчанию общий.
 * @returns {Promise<{root: THREE.Group, model: THREE.Object3D, sockets: Record<string, THREE.Object3D>, colliders: Record<string, RigidBody>, animator: GLTFAnimator|null, updateLOD: (camera: THREE.Camera) => number, syncColliders: () => void, dispose: () => void}>}
 */
async function createModelPrefab(input, { physics, parent, position, rotation, cache } = {}) {
	const { kind, prefab } = input;
	const { ok, errors } = validateModelPrefab(prefab, kind);
	if (!ok) throw new Error('createModelPrefab: ' + errors.join('; '));

	let model, lod, animator = null;
	const visuals = [];
	const root = new Group();
	const sockets = Object.create(null), colliders = Object.create(null);
	const bodies = [];
	let disposed = false;
	function updateLOD(camera) {
		if (!lod || disposed) return 0;
		lod.updateWorldMatrix(true, false);
		camera.updateWorldMatrix(true, false);
		lod.update(camera);
		return lod.getCurrentLevel();
	}
	function dispose() {
		if (disposed) return;
		disposed = true;
		for (const { body } of bodies) physics.removeBody(body);
		bodies.length = 0;
		for (const socket of Object.values(sockets)) socket.clear();
		root.removeFromParent();
		root.clear();
		for (const visual of visuals) visual.dispose();
		visuals.length = 0;
		if (lod) {
			lod.clear();
			lod.levels.length = 0;
		}
	}
	function syncColliders() {
		if (bodies.length === 0) return;
		root.updateWorldMatrix(true, false);
		const matrix = root.matrixWorld, e = matrix.elements;
		let sphereScale;
		for (const { body, center, half, radius } of bodies) {
			body.position.copy(center).applyMatrix4(matrix);
			body.prevPosition.copy(body.position);
			if (half) {
				const { x, y, z } = half;
				body.halfExtents.set(
					Math.abs(e[0]) * x + Math.abs(e[4]) * y + Math.abs(e[8]) * z,
					Math.abs(e[1]) * x + Math.abs(e[5]) * y + Math.abs(e[9]) * z,
					Math.abs(e[2]) * x + Math.abs(e[6]) * y + Math.abs(e[10]) * z);
			} else body.radius = radius * (sphereScale ??= _tfPrefabSphereScale(e));
		}
	}
	try {
		const primary = await _tfLoadModelVisual(input, cache);
		visuals.push(primary);
		model = primary.scene;
		if (prefab.animations) animator = primary.createAnimator(prefab.animations);
		root.name = model.name;
		if (position) root.position.fromArray(position);
		if (rotation) root.rotation.set(...rotation);
		if (prefab.lod) {
			lod = new THREE.LOD();
			lod.autoUpdate = false; // Камеры отражений и других проходов не должны менять выбранную детализацию.
			lod.addLevel(model, 0);
			for (const { distance, hysteresis, model: source } of prefab.lod) {
				const visual = await _tfLoadModelVisual(source, cache);
				visuals.push(visual);
				const { scene } = visual;
				lod.addLevel(scene, distance, hysteresis);
				scene.visible = false;
			}
			root.add(lod);
		} else root.add(model);
		for (const [name, pose] of Object.entries(prefab.sockets ?? {})) {
			const socket = sockets[name] = new THREE.Object3D();
			socket.name = name;
			if (pose.position) socket.position.fromArray(pose.position);
			if (pose.rotation) socket.rotation.set(...pose.rotation);
			root.add(socket);
		}
		if (physics) for (const [name, config] of Object.entries(prefab.colliders ?? {})) {
			const { position: local, halfExtents, radius, ...options } = config;
			const center = new Vector3();
			if (local) center.fromArray(local);
			const half = halfExtents ? new Vector3().fromArray(halfExtents) : null;
			const body = colliders[name] = physics.addBody({ ...options, halfExtents: half ?? undefined, radius, type: 'static', mass: 0 });
			bodies.push({ body, center, half, radius });
		}
		parent?.add(root);
		syncColliders();
		return { root, model, sockets, colliders, animator, updateLOD, syncColliders, dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}

/** @typedef {{position?: number[], rotation?: number[], scale?: number}} ModelBatchPlacement */
/** @typedef {{root: THREE.Group, updateLOD: (camera: THREE.Camera) => number, dispose: () => void}} ModelPrefabBatch */

function _tfBatchPlacement(placement, i, position, euler, rotation, scale) {
	const error = field => new Error(`createModelPrefabBatch: placements[${i}]${field}: ожидается статическая поза XYZ и положительный равномерный масштаб`);
	if (!placement || typeof placement !== 'object' || Array.isArray(placement)) throw error('');
	const tuple = v => Array.isArray(v) && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
	const { position: p, rotation: r, scale: s = 1 } = placement;
	if (p !== undefined && !tuple(p)) throw error('.position');
	if (r !== undefined && !tuple(r)) throw error('.rotation');
	if (!Number.isFinite(s) || s <= 0) throw error('.scale');
	if (p) position.fromArray(p);
	else position.set(0, 0, 0);
	if (r) rotation.setFromEuler(euler.fromArray(r));
	else rotation.identity();
	return new Matrix4().compose(position, rotation, scale.setScalar(s));
}

function _tfReadBatchParts(scene, index) {
	const parts = [];
	const x = new Vector3(), y = new Vector3(), z = new Vector3();
	scene.updateMatrixWorld(true);
	scene.traverseVisible(node => {
		const fail = reason => { throw new Error(`createModelPrefabBatch: LOD ${index}, ${node.name || node.type}: ${reason}`); };
		if (!node.isMesh) {
			if (node.isLight || node.isCamera || node.isLine || node.isPoints || node.isSprite || node.isLOD) {
				fail('поддерживаются только статические меши');
			}
			return;
		}
		if (node.isSkinnedMesh || node.isInstancedMesh || node.isBatchedMesh || node.morphTargetInfluences !== undefined) {
			fail('не поддерживаются skin, morph и вложенные батчи');
		}
		const unsupported = material => material.transparent || material.transmission > 0;
		if (Array.isArray(node.material) ? node.material.some(unsupported) : unsupported(node.material)) {
			fail('не поддерживаются прозрачные и пропускающие свет материалы');
		}
		const matrix = node.matrixWorld;
		x.setFromMatrixColumn(matrix, 0).normalize();
		y.setFromMatrixColumn(matrix, 1).normalize();
		z.setFromMatrixColumn(matrix, 2).normalize();
		const determinant = matrix.determinant();
		if (!Number.isFinite(determinant) || determinant === 0 || Math.abs(x.dot(y)) > 1e-6 ||
			Math.abs(x.dot(z)) > 1e-6 || Math.abs(y.dot(z)) > 1e-6) {
			fail('трансформ меша содержит shear или вырожденный масштаб');
		}
		parts.push({ node, mirror: determinant < 0, mesh: null });
	});
	if (parts.length === 0) throw new Error(`createModelPrefabBatch: LOD ${index}: нет видимых мешей`);
	return parts;
}

/**
 * Инстансинг статических копий одной модели каталога. Уровень LOD выбирается для каждой позы.
 * @param {ModelSource & {prefab: ModelPrefab}} input
 * @param {object} options
 * @param {ModelBatchPlacement[]} options.placements Локальные позы (XYZ, Euler XYZ, равномерный масштаб).
 * @param {THREE.Object3D} [options.parent] Родитель всей группы.
 * @param {ReturnType<typeof createGLTFCache>} [options.cache] Кэш glTF; по умолчанию общий.
 * @returns {Promise<ModelPrefabBatch>}
 */
async function createModelPrefabBatch(input, { placements, parent, cache } = {}) {
	const { prefab, kind } = input;
	const { ok, errors } = validateModelPrefab(prefab, kind);
	if (!ok) throw new Error('createModelPrefabBatch: ' + errors.join('; '));
	if (prefab.animations && Object.keys(prefab.animations).length !== 0) {
		throw new Error('createModelPrefabBatch: именованные состояния анимации несовместимы со статическим батчем');
	}
	if (!Array.isArray(placements) || placements.length === 0) {
		throw new Error('createModelPrefabBatch: placements должен быть непустым массивом');
	}
	const position = new Vector3(), euler = new THREE.Euler(), quaternion = new Quaternion(), scale = new Vector3();
	const matrices = Array.from(placements, (pose, i) => _tfBatchPlacement(pose, i, position, euler, quaternion, scale));
	const lod = prefab.lod;
	const root = new Group();
	const levels = [];
	const active = new Uint32Array(matrices.length);
	const members = [];
	const matrix = new Matrix4();
	const reflection = new Matrix4().makeScale(-1, 1, 1);
	const cameraPosition = new Vector3();
	let disposed = false;
	function rebuild(level, index) {
		members.length = 0;
		for (let i = 0; i < active.length; i++) if (active[i] === index) members.push(i);
		const count = members.length;
		for (const part of level.parts) {
			const { node, mirror } = part;
			let mesh = part.mesh;
			if (!mesh && count > 0) {
				mesh = part.mesh = new InstancedMesh(node.geometry, node.material, matrices.length);
				mesh.name = node.name;
				mesh.layers.mask = node.layers.mask;
				mesh.renderOrder = node.renderOrder;
				mesh.castShadow = node.castShadow;
				mesh.receiveShadow = node.receiveShadow;
				mesh.frustumCulled = node.frustumCulled;
				mesh.customDepthMaterial = node.customDepthMaterial;
				mesh.customDistanceMaterial = node.customDistanceMaterial;
				// Отрицательный знак остаётся на самом меше: three выбирает winding по matrixWorld.
				if (mirror) {
					mesh.matrixAutoUpdate = false;
					mesh.matrix.copy(reflection);
				}
				if (lod) mesh.instanceMatrix.setUsage(DYNAMIC_DRAW);
				root.add(mesh);
			}
			if (!mesh) continue;
			mesh.count = count;
			mesh.visible = count > 0;
			if (count === 0) {
				mesh.boundingBox?.makeEmpty();
				mesh.boundingSphere.makeEmpty();
				continue;
			}
			for (let slot = 0; slot < count; slot++) {
				matrix.multiplyMatrices(matrices[members[slot]], node.matrixWorld);
				if (mirror) matrix.premultiply(reflection);
				mesh.setMatrixAt(slot, matrix);
			}
			mesh.instanceMatrix.clearUpdateRanges();
			mesh.instanceMatrix.addUpdateRange(0, count * 16);
			mesh.instanceMatrix.needsUpdate = true;
			if (mesh.boundingBox) mesh.computeBoundingBox();
			mesh.computeBoundingSphere();
		}
		level.dirty = false;
	}
	function updateLOD(camera) {
		if (!lod || disposed) return 0;
		root.updateWorldMatrix(true, false);
		camera.updateWorldMatrix(true, false);
		cameraPosition.setFromMatrixPosition(camera.matrixWorld);
		const zoomSquared = camera.zoom ** 2;
		let changed = 0;
		for (let i = 0; i < matrices.length; i++) {
			position.setFromMatrixPosition(matrices[i]).applyMatrix4(root.matrixWorld);
			const squared = position.distanceToSquared(cameraPosition);
			const previous = active[i];
			let next = 0;
			while (next < lod.length) {
				const level = levels[next + 1];
				const threshold = previous === next + 1 ? level.leaveSquared : level.enterSquared;
				if (squared < threshold * zoomSquared) break;
				next++;
			}
			if (next === previous) continue;
			active[i] = next;
			levels[previous].dirty = levels[next].dirty = true;
			changed++;
		}
		if (changed > 0) for (let i = 0; i < levels.length; i++) if (levels[i].dirty) rebuild(levels[i], i);
		return changed;
	}
	function dispose() {
		if (disposed) return;
		disposed = true;
		root.removeFromParent();
		root.clear();
		for (const level of levels) {
			for (const { mesh } of level.parts) mesh?.dispose();
			level.visual.dispose();
		}
		levels.length = matrices.length = members.length = 0;
	}
	try {
		for (let i = 0; i <= (lod?.length ?? 0); i++) {
			const config = i === 0 ? null : lod[i - 1];
			const visual = await _tfLoadModelVisual(config ? config.model : input, cache);
			const level = { visual, parts: [], dirty: false, enterSquared: 0, leaveSquared: 0 };
			levels.push(level);
			level.parts = _tfReadBatchParts(visual.scene, i);
			if (config) {
				level.enterSquared = config.distance ** 2;
				level.leaveSquared = (config.distance * (1 - (config.hysteresis ?? 0))) ** 2;
			} else root.name = visual.scene.name;
		}
		rebuild(levels[0], 0);
		parent?.add(root);
		return { root, updateLOD, dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}

const TF_DETAIL_DEFAULTS = {
	tree: { enabled: true, maxRing: 4, density: 1, castShadow: true, pageSize: 1024, budget: 12000, scale: 1, sway: { strength: 0.06, speed: 1.05, freq: 0.22, maskHeight: 3.6 } },
	rock: { enabled: true, maxRing: 5, density: 1, castShadow: true, pageSize: 1024, budget: 8000, scale: 1, sway: null },
	bush: { enabled: true, maxRing: 2, density: 1, castShadow: true, pageSize: 2048, budget: 16000, scale: 0.9, sway: { strength: 0.08, speed: 1.7, freq: 0.5, maskHeight: 0.9 } },
	grass: { enabled: true, maxRing: 1, density: 1, castShadow: false, pageSize: 4096, budget: 40000, scale: 1, sway: { strength: 0.11, speed: 2.4, freq: 0.85, maskHeight: 0.6 } },
	flower: { enabled: true, maxRing: 2, density: 1, castShadow: false, pageSize: 4096, budget: 30000, scale: 1, sway: { strength: 0.09, speed: 2.0, freq: 0.7, maskHeight: 0.35 } }
};
const TF_DETAIL_TYPES = ['tree', 'rock', 'bush', 'grass', 'flower'];

const _tdMat4 = new Matrix4();
const _tdQuat = new Quaternion();
const _tdPos = new Vector3();
const _tdScale = new Vector3(1, 1, 1);
const _tdColor = new Color();
const _tdEuler = new THREE.Euler();
const _tdFocus = new Vector3();

function _tdBoundsPadding(material) {
	// У чувствительных к порядку материалов сохраняем исходные страницы и ключ сортировки.
	if (material.transparent || material.transmission > 0 || !material.depthTest || !material.depthWrite) return null;
	// GPU-смещение может вывести вершины за CPU-сферу; не сужаем её.
	if (material.displacementMap) return null;
	// TF_SWAY_VERT двигает вершины в локальных XZ до преобразования инстанса.
	return Math.hypot(1, 0.55) * Math.abs(material.__tfSwayUniforms?.tfSwayParams.value.x ?? 0);
}

const TerrainDetailManager = class extends EventDispatcher {
	/**
	 * @param {object} options
	 * @param {Terrain} [options.terrain] (иначе берётся из streamer.terrain)
	 * @param {TerrainStreamer} [options.streamer] источник событий чанков.
	 * @param {THREE.Object3D} [options.parent] куда вешать страницы инстансов.
	 * @param {number} [options.scatterCount=420] сэмплов scatter() на чанк.
	 * @param {number} [options.chunkSize] размер чанка (дефолт — streamer.chunkSize, иначе 64) (R3).
	 * @param {number} [options.seed] seed PRNG заселения (дефолт — terrain.seed) (R3).
	 * @param {object} [options.focus] камера/Object3D/Vector3 — фокус LOD-колец
	 *   (дефолт — streamer.focus) (R3).
	 * @param {FogManager|null} [options.fog] туман движка для создаваемых
	 *   материалов растительности (R3).
	 * @param {object} [options.types] частичный оверрайд TF_DETAIL_DEFAULTS
	 *   ({tree: {maxRing, density, enabled, scale, budget, castShadow, sway}, ...}).
	 * @param {object} [options.geometries] {tree, rock, bush, grass} — свои меши.
	 * @param {object} [options.materials] {tree, ...} — свои материалы.
	 * @param {object|false} [options.sway] {tree:{...}, ...} — оверрайд ветра;
	 *   false — ветер выключен везде.
	 * @param {'global'|'spatial'} [options.pageGrouping='global'] Пространственные
	 *   страницы по участкам 2×2 чанка.
	 * @param {boolean} [options.rebuildPageBounds=false] Пересчитать границы затронутых
	 *   страниц после удаления инстансов, перед рендером. Обе опции оставляют
	 *   глобальные растущие страницы для прозрачности, transmission, отключённого
	 *   теста/записи глубины и displacementMap.
	 * @param {number} [options.budgetMs=3] бюджет заселения на кадр.
	 * @param {Function} [options.scatter] своя функция рассеивания
	 *   (chunkX, chunkZ, size, count) → items (формат Terrain.scatter).
	 * @param {number} [options.yOffset] вертикальный сдвиг мира (из streamer).
	 */
	constructor(options = {}) {
		super();
		this.name = 'TerrainDetailManager';
		this.streamer = options.streamer !== undefined && options.streamer !== null ? options.streamer : null;
		this.terrain = options.terrain !== undefined && options.terrain !== null
			? options.terrain
			: (this.streamer !== null ? this.streamer.terrain : null);
		if (this.terrain === null) throw new Error('TerrainDetailManager: нужен terrain или streamer');
		this.parent = options.parent !== undefined && options.parent !== null
			? options.parent
			: (this.streamer !== null && this.streamer.parent !== null ? this.streamer.parent : null);
		this.chunkSize = options.chunkSize !== undefined ? options.chunkSize
			: (this.streamer !== null ? this.streamer.chunkSize : 64);
		this.yOffset = options.yOffset !== undefined ? options.yOffset
			: (this.streamer !== null ? this.streamer.yOffset : 0);
		this.scatterCount = options.scatterCount !== undefined ? options.scatterCount : 420;
		this.seed = options.seed !== undefined ? options.seed : (this.terrain.seed !== undefined ? this.terrain.seed : 0);
		this.budgetMs = options.budgetMs !== undefined ? options.budgetMs : 3;
		this._spatialPages = options.pageGrouping === 'spatial';
		this._rebuildPageBounds = options.rebuildPageBounds === true;
		this.scatterFn = options.scatter !== undefined && options.scatter !== null
			? options.scatter
			: (cx, cz, size, count) => this.terrain.scatter(cx, cz, size, count);
		this.focus = options.focus !== undefined ? options.focus : null;

		this._timeUniform = { value: 0 };
		this._owned = [];

		const tOver = options.types !== undefined && options.types !== null ? options.types : {};
		const sOver = options.sway;
		this.types = {};
		this.batchers = {};
		const geos = options.geometries !== undefined && options.geometries !== null ? options.geometries : {};
		const mats = options.materials !== undefined && options.materials !== null ? options.materials : {};
		for (let i = 0; i < TF_DETAIL_TYPES.length; i++) {
			const type = TF_DETAIL_TYPES[i];
			const def = TF_DETAIL_DEFAULTS[type];
			const over = tOver[type] !== undefined && tOver[type] !== null ? tOver[type] : {};
			const cfg = Object.assign({}, def, over);
			if (sOver === false) cfg.sway = null;
			else if (sOver !== undefined && sOver !== null && sOver[type] !== undefined) {
				cfg.sway = sOver[type] === null ? null : Object.assign({}, cfg.sway, sOver[type]);
			}
			cfg._swayMaskExplicit =
				(over.sway !== undefined && over.sway !== null && over.sway.maskHeight !== undefined) ||
				(sOver !== undefined && sOver !== null && sOver !== false &&
					sOver[type] !== undefined && sOver[type] !== null && sOver[type].maskHeight !== undefined);
			this.types[type] = cfg;
			if (cfg.enabled === false) continue;
			let geometry = geos[type] !== undefined && geos[type] !== null ? geos[type] : null;
			if (geometry === null) {
				geometry = type === 'tree' ? createTreeGeometry()
					: type === 'rock' ? createRockGeometry({ seed: this.seed + 7 })
						: type === 'bush' ? createBushGeometry({ seed: this.seed + 17 })
							: type === 'flower' ? createFlowerGeometry({ seed: this.seed + 29 })
								: createGrassGeometry({ seed: this.seed + 3 });
				this._owned.push(geometry);
			}
			let material = mats[type] !== undefined && mats[type] !== null ? mats[type] : null;
			if (material === null) {
				material = createDetailMaterial(type, { fog: options.fog !== undefined ? options.fog : null, emissive: cfg.emissive });
				this._owned.push(material);
				if (cfg.sway !== null) {
					const sway = Object.assign({}, cfg.sway);
					if (cfg._swayMaskExplicit !== true && geometry.boundingSphere !== null) {
						sway.maskHeight = Math.max(0.1, geometry.boundingSphere.radius * 2);
					}
					installSwayPatch(material, Object.assign({ timeUniform: this._timeUniform }, sway));
				}
			}
			let boundsPadding;
			if (this._spatialPages || this._rebuildPageBounds) {
				if (Array.isArray(material)) {
					boundsPadding = 0;
					for (const mat of material) {
						const padding = _tdBoundsPadding(mat);
						if (padding === null) { boundsPadding = null; break; }
						boundsPadding = Math.max(boundsPadding, padding);
					}
				} else boundsPadding = _tdBoundsPadding(material);
			}
			this.batchers[type] = new InstancedBatcher({
				geometry, material,
				pageSize: cfg.pageSize,
				parent: this.parent,
				useColor: true,
				castShadow: cfg.castShadow === true,
				receiveShadow: false,
				bounds: 'grow',
				groupPages: this._spatialPages && boundsPadding !== null,
				rebuildPageBounds: this._rebuildPageBounds && boundsPadding !== null,
				boundsPadding: boundsPadding ?? undefined,
				frustumCulled: true
			});
		}

		this._items = new Map();
		this._popQueue = [];
		this._queuedKeys = new Set();
		this._dirty = false;
		this.stats = { chunks: 0, queued: 0 };
		for (let i = 0; i < TF_DETAIL_TYPES.length; i++) this.stats[TF_DETAIL_TYPES[i]] = 0;

		this._boundBuilt = (e) => this._onChunkBuilt(e.chunk);
		this._boundRemoved = (e) => this._onChunkRemoved(e.chunk);
		if (this.streamer !== null) {
			this.streamer.addEventListener('chunkbuilt', this._boundBuilt);
			this.streamer.addEventListener('chunkremoved', this._boundRemoved);
			for (const chunk of this.streamer.chunks.values()) this._onChunkBuilt(chunk);
		}
	}

	get pageGrouping() { return this._spatialPages ? 'spatial' : 'global'; }
	get rebuildPageBounds() { return this._rebuildPageBounds; }

	_onChunkBuilt(chunk) {
		const key = chunk.cx + ',' + chunk.cz;
		const ring = this.ringOf(chunk.cx, chunk.cz);
		const existing = this._items.get(key);
		if (existing === undefined) {
			if (this._queuedKeys.has(key)) return;
			this._popQueue.push({ cx: chunk.cx, cz: chunk.cz, key, mode: 'populate' });
			this._queuedKeys.add(key);
			this.stats.queued = this._popQueue.length;
			return;
		}
		if (existing.ring === ring || !this._eligChanged(existing.ring, ring)) return;
		this._enqueueSync(chunk.cx, chunk.cz, key);
	}

	_enqueueSync(cx, cz, key) {
		for (let i = 0; i < this._popQueue.length; i++) {
			const j = this._popQueue[i];
			if (j.key === key) {
				if (j.mode !== 'full') j.mode = 'sync';
				return;
			}
		}
		this._popQueue.push({ cx, cz, key, mode: 'sync' });
		this._queuedKeys.add(key);
		this.stats.queued = this._popQueue.length;
	}

	_eligChanged(ring0, ring1) {
		for (let i = 0; i < TF_DETAIL_TYPES.length; i++) {
			const cfg = this.types[TF_DETAIL_TYPES[i]];
			if (cfg === undefined || cfg.enabled === false) continue;
			if ((ring0 <= cfg.maxRing) !== (ring1 <= cfg.maxRing)) return true;
		}
		return false;
	}

	_onChunkRemoved(chunk) {
		const key = chunk.cx + ',' + chunk.cz;
		if (this._queuedKeys.has(key)) {
			const i = this._popQueue.findIndex((j) => j.key === key);
			if (i !== -1) this._popQueue.splice(i, 1);
			this._queuedKeys.delete(key);
			this.stats.queued = this._popQueue.length;
		}
		this.removeChunk(chunk.cx, chunk.cz);
	}

	_focusPosition(out) {
		if (this.streamer !== null) return out.copy(this.streamer.focusPosition);
		const f = this.focus;
		if (f !== null && f !== undefined) {
			if (f.isObject3D === true) return f.getWorldPosition(out);
			if (f.x !== undefined) return out.copy(f);
		}
		return out.set(0, 0, 0);
	}

	/** Кольцо LOD (Чебышёв) чанка от текущего фокуса. */
	ringOf(cx, cz) {
		const fp = this._focusPosition(_tdFocus);
		const ccx = Math.floor(fp.x / this.chunkSize);
		const ccz = Math.floor(fp.z / this.chunkSize);
		return Math.max(Math.abs(cx - ccx), Math.abs(cz - ccz));
	}

	/** Немедленно заселить чанк (вне очереди). Повторный вызов пересоздаёт инстансы. */
	populateChunk(cx, cz) {
		const key = cx + ',' + cz;
		if (this._items.has(key)) this.removeChunk(cx, cz);
		const qi = this._popQueue.findIndex((j) => j.key === key);
		if (qi !== -1) { this._popQueue.splice(qi, 1); this._queuedKeys.delete(key); this.stats.queued = this._popQueue.length; }
		this._populateNow(cx, cz, key);
		return this;
	}

	_itemRand(cx, cz, i) {
		const h = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663) ^
			Math.imul(this.seed + 1, 83492791) ^ Math.imul(i + 1, 2654435761)) >>> 0;
		return createPRNG(h);
	}

	_populateNow(cx, cz, key) {
		const ring = this.ringOf(cx, cz);
		const rec = { ring };
		for (let i = 0; i < TF_DETAIL_TYPES.length; i++) rec[TF_DETAIL_TYPES[i]] = null;
		this._items.set(key, rec);
		const items = this.scatterFn(cx, cz, this.chunkSize, this.scatterCount);
		const added = this._addTypes(cx, cz, rec, ring, items, null);
		this.stats.chunks = this._items.size;
		if (added > 0) this._dirty = true;
		this.dispatchEvent({ type: 'chunkpopulated', cx, cz, ring, added });
	}

	/**
	 * Добавить инстансы типов из addSet (null — все проходящие по кольцу).
	 * Возвращает число добавленных. Элементы, не попавшие в addSet, не
	 * затрагиваются вовсе (их PRNG независим).
	 */
	_addTypes(cx, cz, rec, ring, items, addSet) {
		let added = 0;
		const group = this._spatialPages ? Math.floor(cx / 2) + ',' + Math.floor(cz / 2) : null;
		for (let i = 0; i < items.length; i++) {
			const it = items[i];
			const type = it.type;
			if (addSet !== null && addSet[type] !== true) continue;
			const cfg = this.types[type];
			const batcher = this.batchers[type];
			if (cfg === undefined || cfg.enabled === false || batcher === undefined) continue;
			if (ring > cfg.maxRing) continue;
			const rnd = this._itemRand(cx, cz, i);
			const r = rnd();
			if (cfg.density < 1 && r > cfg.density) continue;
			if (this.stats[type] >= cfg.budget) continue;
			const s = it.scale * (cfg.scale !== undefined ? cfg.scale : 1) * (0.85 + 0.3 * rnd());
			_tdPos.set(it.position.x, it.position.y + this.yOffset, it.position.z);
			if (type === 'rock') {
				_tdEuler.set((rnd() - 0.5) * 0.6, it.rotationY, (rnd() - 0.5) * 0.6);
			} else {
				_tdEuler.set(0, it.rotationY, 0);
			}
			_tdQuat.setFromEuler(_tdEuler);
			const sy = type === 'rock' ? s * (0.7 + rnd() * 0.5) : s;
			_tdScale.set(s, sy, s);
			_tdMat4.compose(_tdPos, _tdQuat, _tdScale);
			const v = 0.82 + 0.36 * rnd();
			if (type === 'rock') _tdColor.setRGB(v * 1.02, v, v * 0.94);
			else if (type === 'tree') _tdColor.setRGB(v * 0.92, v * 1.05, v * 0.86);
			else if (type === 'bush') _tdColor.setRGB(v * 0.9, v * 1.07, v * 0.84);
			else _tdColor.setRGB(v * (0.85 + 0.3 * rnd()), v * 1.08, v * 0.8);
			const handle = batcher.add(_tdMat4, _tdColor, group);
			if (rec[type] === null) rec[type] = [];
			rec[type].push(handle);
			this.stats[type]++;
			added++;
		}
		return added;
	}

	_syncChunk(cx, cz, key, ring) {
		const rec = this._items.get(key);
		if (rec === undefined) return;
		const addSet = {};
		let needScatter = false;
		let removed = 0;
		for (let i = 0; i < TF_DETAIL_TYPES.length; i++) {
			const type = TF_DETAIL_TYPES[i];
			const cfg = this.types[type];
			if (cfg === undefined || cfg.enabled === false) continue;
			const want = ring <= cfg.maxRing;
			const have = rec[type] !== null;
			if (want && !have) { addSet[type] = true; needScatter = true; }
			else if (!want && have) {
				const batcher = this.batchers[type];
				const handles = rec[type];
				if (batcher !== undefined) {
					for (let j = 0; j < handles.length; j++) batcher.remove(handles[j]);
				}
				removed += handles.length;
				this.stats[type] -= handles.length;
				rec[type] = null;
			}
		}
		let added = 0;
		if (needScatter) {
			const items = this.scatterFn(cx, cz, this.chunkSize, this.scatterCount);
			added = this._addTypes(cx, cz, rec, ring, items, addSet);
		}
		rec.ring = ring;
		if (added > 0 || removed > 0) this._dirty = true;
		this.dispatchEvent({ type: 'chunksynced', cx, cz, ring, added, removed });
	}

	/** Снять всю растительность чанка. */
	removeChunk(cx, cz) {
		const key = cx + ',' + cz;
		const rec = this._items.get(key);
		if (rec === undefined) return this;
		let removed = 0;
		for (let i = 0; i < TF_DETAIL_TYPES.length; i++) {
			const type = TF_DETAIL_TYPES[i];
			const handles = rec[type];
			if (handles === null) continue;
			const batcher = this.batchers[type];
			if (batcher !== undefined) {
				for (let j = 0; j < handles.length; j++) {
					batcher.remove(handles[j]);
					removed++;
				}
			}
			this.stats[type] -= handles.length;
		}
		this._items.delete(key);
		this.stats.chunks = this._items.size;
		if (removed > 0) this._dirty = true;
		this.dispatchEvent({ type: 'chunkcleared', cx, cz, removed });
		return this;
	}

	/**
	 * Перезаселить чанки (после смены density/maxRing/после clear()): все
	 * занятые + все готовые чанки стримера ставятся в очередь full-заданиями
	 * и обрабатываются в пределах budgetMs (без фриза на больших мирах).
	 */
	refresh() {
		const keys = new Set(this._items.keys());
		if (this.streamer !== null) {
			for (const key of this.streamer.chunks.keys()) keys.add(key);
		}
		for (const key of keys) {
			if (this._queuedKeys.has(key)) {
				const job = this._popQueue.find((j) => j.key === key);
				if (job !== undefined) job.mode = 'full';
				continue;
			}
			const p = key.split(',');
			this._popQueue.push({ cx: +p[0], cz: +p[1], key, mode: 'full' });
			this._queuedKeys.add(key);
		}
		this.stats.queued = this._popQueue.length;
		return this;
	}

	/** Мгновенно снять всё. */
	clear() {
		for (const key of [...this._items.keys()]) {
			const p = key.split(',');
			this.removeChunk(+p[0], +p[1]);
		}
		this._popQueue.length = 0;
		this._queuedKeys.clear();
		this._flush();
		return this;
	}

	_flush() {
		for (let i = 0; i < TF_DETAIL_TYPES.length; i++) {
			const b = this.batchers[TF_DETAIL_TYPES[i]];
			if (b !== undefined) b.flush();
		}
		this._dirty = false;
	}

	/** Кадровый тик: ветер + очередь заселения/синхронизации в пределах budgetMs. */
	update(dt) {
		if (dt > 0 && Number.isFinite(dt)) this._timeUniform.value += dt;
		if (this._popQueue.length > 0) {
			const t0 = _tfNow();
			while (this._popQueue.length > 0) {
				const job = this._popQueue.shift();
				this._queuedKeys.delete(job.key);
				if (this.streamer !== null && !this.streamer.chunks.has(job.key)) continue;
				const ring = this.ringOf(job.cx, job.cz);
				const rec = this._items.get(job.key);
				if (job.mode === 'full') {
					if (rec !== undefined) this.removeChunk(job.cx, job.cz);
					this._populateNow(job.cx, job.cz, job.key);
				} else if (job.mode === 'sync') {
					if (rec === undefined) continue;
					this._syncChunk(job.cx, job.cz, job.key, ring);
				} else {
					if (rec !== undefined) continue;
					this._populateNow(job.cx, job.cz, job.key);
				}
				if (_tfNow() - t0 > this.budgetMs) break;
			}
			this.stats.queued = this._popQueue.length;
		}
		if (this._dirty) this._flush();
		return this;
	}

	dispose() {
		if (this.streamer !== null) {
			this.streamer.removeEventListener('chunkbuilt', this._boundBuilt);
			this.streamer.removeEventListener('chunkremoved', this._boundRemoved);
		}
		this.clear();
		for (let i = 0; i < TF_DETAIL_TYPES.length; i++) {
			const b = this.batchers[TF_DETAIL_TYPES[i]];
			if (b !== undefined) b.dispose();
		}
		for (let i = 0; i < this._owned.length; i++) {
			const res = this._owned[i];
			if (res !== null && typeof res.dispose === 'function') res.dispose();
		}
		this._owned.length = 0;
		this.batchers = {};
	}
};

const TF_WATER_WAVES_GLSL = `
uniform float uTime;
uniform vec4 uWaves[ 4 ];    // (kx, ky, amplitude, |k|)
uniform vec4 uWaveSpeeds;    // фазовая скорость каждой волны

float tfWaterH( vec2 p ) {
	float h = 0.0;
	for ( int i = 0; i < 4; i ++ ) {
		h += sin( dot( p, uWaves[ i ].xy ) + uTime * uWaveSpeeds[ i ] ) * uWaves[ i ].z;
	}
	return h;
}

// Нормаль — производные той же суммы (gloss-блик не «рвётся» на стыках).
// crest — нормированная «гребёнчатость» для пены.
vec3 tfWaterNormal( vec2 p, float nrmScale, out float crest ) {
	vec2 d = vec2( 0.0 );
	crest = 0.0;
	float ampK = 0.0;
	for ( int i = 0; i < 4; i ++ ) {
		float ph = dot( p, uWaves[ i ].xy ) + uTime * uWaveSpeeds[ i ];
		d += uWaves[ i ].xy * ( cos( ph ) * uWaves[ i ].z );
		crest += max( sin( ph ), 0.0 ) * uWaves[ i ].z * uWaves[ i ].w;
		ampK += uWaves[ i ].z * uWaves[ i ].w;
	}
	crest = ampK > 0.0 ? crest / ampK : 0.0;
	return normalize( vec3( - d.x * nrmScale, 1.0, - d.y * nrmScale ) );
}
`;

const TF_WATER_VERT = `
uniform float uVertWaveAmp;
varying vec3 vWPos;
varying float vViewDepth;
${TF_WATER_WAVES_GLSL}
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	if ( uVertWaveAmp > 0.0 ) {
		// вершинные волны у камеры; у краёв плоскости гасятся — нет шва
		// с берегом и «кипения» сетки вдали (там хватит нормалей фрагмента)
		float fade = 1.0 - smoothstep( 20.0, 150.0, length( cameraPosition.xz - wp.xz ) );
		wp.y += tfWaterH( wp.xz ) * uVertWaveAmp * fade;
	}
	vWPos = wp.xyz;
	vec4 mv = viewMatrix * wp;
	vViewDepth = - mv.z;
	gl_Position = projectionMatrix * mv;
}
`;

const TF_WATER_FRAG = `
varying vec3 vWPos;
varying float vViewDepth;
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
uniform vec3 uFoamColor;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uTint;
uniform float uShadowFade;
uniform vec4 uParams;      // (normalStrength, foamScale, opacity, specStrength)
uniform vec4 uParams2;     // (gloss, skyGlow, foamThreshold, shoreRange)
uniform vec4 uShoreParams; // (worldSize>0 — включено, centerX, centerZ, reserved)
uniform sampler2D uShoreMap;
${TF_WATER_WAVES_GLSL}
${TF_FOG_GLSL}

void main() {
	vec3 V = normalize( cameraPosition - vWPos );
	float crest = 0.0;
	vec3 N = tfWaterNormal( vWPos.xz, uParams.x, crest );
	float fres = pow( clamp( 1.0 - max( dot( N, V ), 0.0 ), 0.0, 1.0 ), 5.0 );
	fres = 0.02 + 0.98 * fres;
	vec3 sunDir = normalize( uSunDir + vec3( 0.0, 1e-4, 0.0 ) );
	float sunUp = smoothstep( -0.06, 0.10, sunDir.y );

	// отражённое небо: процедурный градиент + ореол солнца
	vec3 R = reflect( - V, N );
	vec3 sky = mix( uHorizon, uZenith, smoothstep( -0.08, 0.55, R.y ) );
	sky += uSunColor * ( pow( max( dot( R, sunDir ), 0.0 ), 24.0 ) * uParams2.y * uSunIntensity * sunUp );

	// толща: у камеры мель (прозрачнее), вдали глубина
	float dist = length( cameraPosition - vWPos );
	vec3 body = mix( uShallowColor, uDeepColor, smoothstep( 6.0, 130.0, dist ) );

	// солнечный блик («дорожка»): узкий Phong по полусфере волн
	vec3 H = normalize( V + sunDir );
	float spec = pow( max( dot( N, H ), 0.0 ), uParams2.x );
	spec *= uParams.w * uSunIntensity * sunUp * ( 0.75 + 0.25 * uShadowFade );

	// пена: гребни волн + береговая полоса по shore-карте высот (если есть).
	// Ветвление заменено на step-маски: texture2D вне однородного потока
	// дала бы производные-артефакты на границе ветви.
	float foamC = smoothstep( uParams2.z, min( uParams2.z + 0.24, 1.0 ), crest ) * uParams.y;
	vec2 suv = ( vWPos.xz - uShoreParams.yz ) / max( uShoreParams.x, 1e-4 ) + 0.5;
	float inShore = step( 0.0, suv.x ) * step( suv.x, 1.0 ) * step( 0.0, suv.y ) * step( suv.y, 1.0 ) * step( 0.5, uShoreParams.x );
	float dh = ( texture2D( uShoreMap, clamp( suv, 0.0, 1.0 ) ).r * 2.0 - 1.0 ) * uParams2.w;
	float foamS = smoothstep( -0.9, -0.2, dh ) * ( 1.0 - smoothstep( 0.25, 1.0, dh ) ) * inShore * uParams.y * 1.1;
	float foam = clamp( foamC + foamS, 0.0, 1.0 );

	vec3 col = mix( body, sky, fres ) * uTint;
	col += uSunColor * spec;
	col = mix( col, uFoamColor * uTint, foam );
	float alpha = clamp( uParams.z + fres * 0.55 + foam * 0.5, 0.0, 1.0 );
	if ( ! gl_FrontFacing ) {
		// взгляд из-под воды: мутный «потолок» (FogManager.submerge доработает)
		col = mix( uDeepColor * 0.4, uShallowColor * 0.55, 0.4 ) * uTint;
		alpha = max( alpha, 0.86 );
	}
	gl_FragColor = vec4( col, alpha );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	// туман движка — ПОСЛЕ тонмаппинга/sRGB (конвенция FogManager 'srgb';
	// с PostPipeline ('linear') чанки выше — no-op, и микс остаётся линейным)
	gl_FragColor.rgb = tfApplyFog( gl_FragColor.rgb, vWPos, vViewDepth );
}
`;

/**
 * Planar-reflection/refraction для воды (Phase 2).
 * Подключается в TF_WATER_FRAG ТОЛЬКО когда reflection/refraction включены
 * (иначе исходник воды остаётся байт-в-байт прежним).
 */
const TF_WATER_REFLECTION_GLSL = `
#ifdef TF_WATER_REFLECTION
uniform sampler2D uReflectionMap;
uniform mat4 uReflectionMatrix;   // world -> projective UV отражённой камеры
#endif

#ifdef TF_WATER_REFRACTION
uniform sampler2D uWaterDepthMap;
uniform vec2 uWaterResolution;
uniform float uWaterNear;
uniform float uWaterFar;
uniform float uRefractionStrength;
uniform vec3 uUnderwaterTint;
uniform float uRefractionDepthOn; // 0 — depthTexture ещё не привязан
#endif

vec3 tfWaterApplyReflectionRefraction( vec3 col, vec3 N, float fres, float viewDepth ) {
#ifdef TF_WATER_REFLECTION
	vec4 rp = uReflectionMatrix * vec4( vWPos, 1.0 );
	vec2 ruv = rp.xy / max( rp.w, 1e-4 );
	float rin = step( 0.0, ruv.x ) * step( ruv.x, 1.0 ) *
		step( 0.0, ruv.y ) * step( ruv.y, 1.0 ) * step( 1e-4, rp.w );
	vec3 refl = texture2D( uReflectionMap, clamp( ruv, 0.0, 1.0 ) ).rgb;
	col = mix( col, refl, clamp( fres, 0.0, 1.0 ) * rin );
#endif
#ifdef TF_WATER_REFRACTION
	// depth-based поглощение: вода «съедает» красный/зелёный сильнее, чем синий.
	vec2 suv = gl_FragCoord.xy / max( uWaterResolution, vec2( 1.0 ) );
	suv += N.xz * uRefractionStrength;
	float depthSample = texture2D( uWaterDepthMap, clamp( suv, 0.0, 1.0 ) ).x;
	float z = depthSample * 2.0 - 1.0;
	float linearDepth = ( 2.0 * uWaterNear * uWaterFar ) /
		max( uWaterFar + uWaterNear - z * ( uWaterFar - uWaterNear ), 1e-4 );
	float thickness = max( linearDepth - viewDepth, 0.0 );
	float absorb = ( 1.0 - exp( - thickness * max( uRefractionStrength, 0.0 ) * 10.0 ) ) * uRefractionDepthOn;
	col = mix( col, col * uUnderwaterTint, clamp( absorb, 0.0, 1.0 ) );
#endif
	return col;
}
`;

const TF_WATER_DEFAULT_WAVES = [
	{ direction: 0.35, length: 38, amplitude: 0.16, speed: 1.1 },
	{ direction: 1.31, length: 17, amplitude: 0.09, speed: 1.5 },
	{ direction: 2.53, length: 9, amplitude: 0.045, speed: 2.0 },
	{ direction: 4.02, length: 4.6, amplitude: 0.02, speed: 2.7 }
];

const _wsCamPos = new Vector3();
const _wsSize = new Vector2();

/**
 * Shore-карта высот для береговой пены: R = (height - level)/range*0.5 + 0.5.
 * Печётся из Terrain один раз (или периодически) вокруг центра мира/игрока.
 * @param {Terrain} terrain
 * @param {{centerX?:number, centerZ?:number, worldSize?:number, size?:number, range?:number, level?:number, yOffset?:number}} [options]
 * @returns {THREE.DataTexture}
 */
function createShoreHeightTexture(terrain, options = {}) {
	if (terrain === undefined || terrain === null || typeof terrain.height !== 'function') {
		console.warn('ThreeForge: createShoreHeightTexture — нужен Terrain (или объект с height(x,z))');
		return _tfGetWhiteTex();
	}
	const n = Math.max(8, options.size !== undefined ? options.size : 256);
	const worldSize = options.worldSize !== undefined ? options.worldSize : 512;
	const cx = options.centerX !== undefined ? options.centerX : 0;
	const cz = options.centerZ !== undefined ? options.centerZ : 0;
	const level = options.level !== undefined ? options.level : terrain.waterLevel;
	const range = options.range !== undefined ? options.range : 10;
	const yOffset = options.yOffset !== undefined ? options.yOffset : 0;
	const data = new Uint8Array(n * n * 4);
	const half = worldSize * 0.5;
	const invRange = 1 / (range > 1e-6 ? range : 1e-6);
	for (let y = 0; y < n; y++) {
		const wz = cz - half + (y + 0.5) / n * worldSize;
		for (let x = 0; x < n; x++) {
			const wx = cx - half + (x + 0.5) / n * worldSize;
			const h = terrain.height(wx, wz) + yOffset - level;
			const r = Math.min(1, Math.max(0, h * invRange * 0.5 + 0.5));
			const o = (y * n + x) * 4;
			data[o] = Math.round(r * 255);
			data[o + 1] = data[o]; data[o + 2] = data[o]; data[o + 3] = 255;
		}
	}
	const tex = new DataTexture(data, n, n, RGBAFormat, UnsignedByteType);
	tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
	tex.minFilter = LinearFilter;
	tex.magFilter = LinearFilter;
	tex.generateMipmaps = false;
	tex.needsUpdate = true;
	return tex;
}

/**
 * PlanarReflection — зеркальная камера + выделенный WebGLRenderTarget.
 * Семантика three.js Reflector, но внутри движка (без addons).
 *
 *   const refl = new PlanarReflection({ resolutionScale: 0.5 });
 *   refl.attach(water, scene, renderer);   // вешает water.onBeforeRender
 *   refl.render(camera, time);             // обычно вызывает сам onBeforeRender
 *   refl.texture                           // отражение для uReflectionMap
 *   refl.dispose();
 */
const _tfReflectBias = new Matrix4().set(
	0.5, 0.0, 0.0, 0.5,
	0.0, 0.5, 0.0, 0.5,
	0.0, 0.0, 0.5, 0.5,
	0.0, 0.0, 0.0, 1.0
);

const PlanarReflection = class {
	constructor(options = {}) {
		const resolutionScale = options.resolutionScale !== undefined ? options.resolutionScale : 0.5;
		const clipBias = options.clipBias !== undefined ? options.clipBias : 0.0;
		if (!(Number.isFinite(resolutionScale) && resolutionScale > 0)) {
			throw new Error('PlanarReflection: resolutionScale должен быть > 0');
		}
		if (!Number.isFinite(clipBias)) {
			throw new Error('PlanarReflection: clipBias должен быть числом');
		}
		const nearDistance = options.nearDistance ?? 64;
		const farUpdateEvery = options.farUpdateEvery ?? 1;
		if (!Number.isFinite(nearDistance) || nearDistance <= 0 ||
			!Number.isInteger(farUpdateEvery) || farUpdateEvery < 1) {
			throw new Error('PlanarReflection: nearDistance должен быть > 0, farUpdateEvery — целым ≥ 1');
		}
		this.resolutionScale = Math.min(1, resolutionScale);
		this.clipBias = clipBias;
		this.nearDistance = nearDistance;
		this.farUpdateEvery = farUpdateEvery;
		this._enabled = true;
		this._far = null;
		this.renderTarget = null;
		this.texture = null;
		this.textureMatrix = new Matrix4();
		this._water = null;
		this._scene = null;
		this._renderer = null;
		this._hooked = false;
		this._onBeforeRender = null;
		this._prevOnBeforeRender = null;
		this._warned = false;
		this._onContextLost = () => {
			this._far = null;
			this.renderTarget?.dispose();
			const map = this._water.uniforms?.uReflectionMap;
			if (map) map.value = null;
		};
		this._mirrorCamera = new PerspectiveCamera();
		this._normal = new Vector3();
		this._reflectorWorldPosition = new Vector3();
		this._cameraWorldPosition = new Vector3();
		this._rotationMatrix = new Matrix4();
		this._lookAtPosition = new Vector3();
		this._target = new Vector3();
		this._view = new Vector3();
		this._reflectorPlane = new THREE.Plane();
		this._clipPlane = new Vector4();
		this._q = new Vector4();
		this._size = new Vector2();
	}

	get enabled() { return this._enabled; }
	set enabled(value) {
		this._enabled = value;
		if (value === false && this._far !== null) this._far.camera = null;
	}

	attach(water, scene, renderer) {
		if (water === undefined || water === null || water.isMesh !== true) {
			throw new Error('PlanarReflection.attach — нужен WaterSurface (Mesh)');
		}
		if (scene === undefined || scene === null || typeof scene.traverse !== 'function') {
			throw new Error('PlanarReflection.attach — нужен scene (Object3D)');
		}
		this._far = null;
		if (this._water !== null) this._unhook();
		if (renderer === undefined || renderer === null || typeof renderer.getSize !== 'function') {
			console.warn('ThreeForge: PlanarReflection.attach — renderer не передан/не WebGLRenderer; ' +
				'отражение не отрисуется (нужен renderer, затем повторный attach)');
			this._water = water;
			this._scene = scene;
			this._renderer = null;
			return this;
		}
		this._water = water;
		this._scene = scene;
		this._renderer = renderer;
		this._allocateTarget();
		this._syncUniforms();
		this._hook();
		return this;
	}

	_hook() {
		const self = this;
		const water = this._water;
		this._prevOnBeforeRender = water.onBeforeRender;
		this._onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
			if (typeof self._prevOnBeforeRender === 'function') {
				self._prevOnBeforeRender.call(this, renderer, scene, camera, geometry, material, group);
			}
			self.render(camera, self._water !== null ? self._water.time : 0);
		};
		water.onBeforeRender = this._onBeforeRender;
		this._renderer.domElement?.addEventListener?.('webglcontextlost', this._onContextLost);
		this._hooked = true;
	}

	_unhook() {
		this._renderer?.domElement?.removeEventListener?.('webglcontextlost', this._onContextLost);
		if (this._hooked && this._water !== null && this._water !== undefined &&
			this._water.onBeforeRender === this._onBeforeRender) {
			this._water.onBeforeRender = this._prevOnBeforeRender;
		}
		this._hooked = false;
		this._onBeforeRender = null;
		this._prevOnBeforeRender = null;
	}

	_syncUniforms() {
		const u = this._water !== null && this._water.uniforms !== undefined ? this._water.uniforms : null;
		if (u === null) return;
		if (u.uReflectionMap !== undefined) u.uReflectionMap.value = this.texture;
		if (u.uReflectionMatrix !== undefined) u.uReflectionMatrix.value = this.textureMatrix;
	}

	_allocateTarget() {
		const renderer = this._renderer;
		this._size.set(1, 1);
		if (renderer !== null && typeof renderer.getSize === 'function') renderer.getSize(this._size);
		let pixelRatio = 1;
		if (renderer !== null && typeof renderer.getPixelRatio === 'function') {
			const pr = renderer.getPixelRatio();
			if (Number.isFinite(pr) && pr > 0) pixelRatio = pr;
		}
		const width = Math.max(1, Math.round(this._size.x * pixelRatio * this.resolutionScale));
		const height = Math.max(1, Math.round(this._size.y * pixelRatio * this.resolutionScale));
		if (this.renderTarget === null) {
			this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
				type: THREE.HalfFloatType,
				depthBuffer: true,
				stencilBuffer: false
			});
			this.renderTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;
			this.renderTarget.texture.generateMipmaps = false;
			this.renderTarget.texture.minFilter = LinearFilter;
			this.renderTarget.texture.magFilter = LinearFilter;
			this.texture = this.renderTarget.texture;
			return true;
		} else if (this.renderTarget.width !== width || this.renderTarget.height !== height) {
			this.renderTarget.setSize(width, height);
			return true;
		}
		return false;
	}

	_canReuseFar(cache, camera, every, nearDistanceSq) {
		if (cache.remaining === 0 || cache.every !== every || cache.camera !== camera ||
			cache.position.distanceToSquared(this._cameraWorldPosition) > nearDistanceSq / 16 ||
			Math.abs(cache.rotation.dot(cache.nextRotation)) < Math.cos(Math.PI / 24) ||
			!cache.surface.equals(this._water.matrixWorld)) return false;
		const previous = cache.projection.elements;
		const current = camera.projectionMatrix.elements;
		for (let i = 0; i < 16; i++) {
			// TAA moves these projection offsets on every frame.
			if (i !== 8 && i !== 9 && previous[i] !== current[i]) return false;
		}
		return true;
	}

	render(camera, time) {
		void time;
		if (this.enabled === false) return false;
		const water = this._water;
		const scene = this._scene;
		const renderer = this._renderer;
		if (water === null || scene === null) return false;
		if (renderer === null) {
			if (!this._warned) {
				console.warn('ThreeForge: PlanarReflection.render — нет renderer; отражение пропущено');
				this._warned = true;
			}
			return false;
		}
		if (camera === undefined || camera === null || camera.isCamera !== true) {
			throw new Error('PlanarReflection.render — нужна камера (THREE.Camera)');
		}
		if (typeof renderer.setRenderTarget !== 'function' || typeof renderer.render !== 'function') {
			console.warn('ThreeForge: PlanarReflection.render — renderer не поддерживает setRenderTarget/render');
			return false;
		}
		if (camera.parent === null) camera.updateMatrixWorld();
		if (typeof camera.matrixWorldInverse === 'undefined') {
			throw new Error('PlanarReflection.render — у камеры нет matrixWorldInverse');
		}

		water.updateWorldMatrix(true, false);
		this._reflectorWorldPosition.setFromMatrixPosition(water.matrixWorld);
		this._cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld);
		this._rotationMatrix.extractRotation(water.matrixWorld);
		this._normal.set(0, 1, 0).applyMatrix4(this._rotationMatrix).normalize();
		this._view.subVectors(this._reflectorWorldPosition, this._cameraWorldPosition);
		if (this._view.dot(this._normal) > 0) {
			if (this._far !== null) this._far.camera = null;
			return false;
		}

		const resized = this._allocateTarget();
		this._rotationMatrix.extractRotation(camera.matrixWorld);
		const every = this.farUpdateEvery;
		const nearDistanceSq = this.nearDistance * this.nearDistance;
		let far = null;
		if (every > 1 && this._view.lengthSq() > nearDistanceSq) {
			far = this._far ??= {
				camera: null, every: 0, remaining: 0, position: new Vector3(),
				rotation: new Quaternion(), nextRotation: new Quaternion(),
				projection: new Matrix4(), surface: new Matrix4()
			};
			far.nextRotation.setFromRotationMatrix(this._rotationMatrix);
			// Reuse the texture and its projection matrix as a pair.
			if (!resized && this._canReuseFar(far, camera, every, nearDistanceSq)) {
				far.remaining--;
				return false;
			}
		}
		if (this._far !== null) this._far.camera = null;

		this._view.reflect(this._normal).negate().add(this._reflectorWorldPosition);
		this._lookAtPosition.set(0, 0, -1).applyMatrix4(this._rotationMatrix).add(this._cameraWorldPosition);
		this._target.subVectors(this._reflectorWorldPosition, this._lookAtPosition);
		this._target.reflect(this._normal).negate().add(this._reflectorWorldPosition);

		const mirror = this._mirrorCamera;
		mirror.position.copy(this._view);
		mirror.up.set(0, 1, 0).applyMatrix4(this._rotationMatrix).reflect(this._normal);
		mirror.lookAt(this._target);
		mirror.near = camera.near;
		mirror.far = camera.far;
		mirror.updateMatrixWorld();
		mirror.projectionMatrix.copy(camera.projectionMatrix);

		this.textureMatrix.copy(_tfReflectBias);
		this.textureMatrix.multiply(mirror.projectionMatrix);
		this.textureMatrix.multiply(mirror.matrixWorldInverse);

		// Oblique near-plane: отсекаем всё под плоскостью воды (артефакты отражения).
		// Формула выведена для перспективы; у ортокамеры e[14] = 0 — пропускаем,
		// иначе clipPlane.multiplyScalar() даёт Infinity/NaN.
		const projectionMatrix = mirror.projectionMatrix;
		if (camera.isPerspectiveCamera === true && Math.abs(projectionMatrix.elements[14]) > 1e-8) {
			this._reflectorPlane.setFromNormalAndCoplanarPoint(this._normal, this._reflectorWorldPosition);
			this._reflectorPlane.applyMatrix4(mirror.matrixWorldInverse);
			this._clipPlane.set(
				this._reflectorPlane.normal.x,
				this._reflectorPlane.normal.y,
				this._reflectorPlane.normal.z,
				this._reflectorPlane.constant);
			const q = this._q;
			q.x = (Math.sign(this._clipPlane.x) + projectionMatrix.elements[8]) / projectionMatrix.elements[0];
			q.y = (Math.sign(this._clipPlane.y) + projectionMatrix.elements[9]) / projectionMatrix.elements[5];
			q.z = -1.0;
			q.w = (1.0 + projectionMatrix.elements[10]) / projectionMatrix.elements[14];
			this._clipPlane.multiplyScalar(2.0 / this._clipPlane.dot(q));
			projectionMatrix.elements[2] = this._clipPlane.x;
			projectionMatrix.elements[6] = this._clipPlane.y;
			projectionMatrix.elements[10] = this._clipPlane.z + 1.0 - this.clipBias;
			projectionMatrix.elements[14] = this._clipPlane.w;
		}

		this._syncUniforms();

		const currentRenderTarget = renderer.getRenderTarget();
		const currentXrEnabled = renderer.xr !== undefined && renderer.xr !== null ? renderer.xr.enabled : false;
		const currentShadowAutoUpdate = renderer.shadowMap !== undefined && renderer.shadowMap !== null
			? renderer.shadowMap.autoUpdate : true;
		const wasVisible = water.visible;
		water.visible = false;
		try {
			if (renderer.xr !== undefined && renderer.xr !== null) renderer.xr.enabled = false;
			if (renderer.shadowMap !== undefined && renderer.shadowMap !== null) renderer.shadowMap.autoUpdate = false;
			if (renderer.state !== undefined && renderer.state !== null && renderer.state.buffers !== undefined) {
				renderer.state.buffers.depth.setMask(true);
			}
			renderer.setRenderTarget(this.renderTarget);
			if (renderer.autoClear === false && typeof renderer.clear === 'function') renderer.clear();
			renderer.render(scene, mirror);
		} finally {
			water.visible = wasVisible;
			if (renderer.shadowMap !== undefined && renderer.shadowMap !== null) {
				renderer.shadowMap.autoUpdate = currentShadowAutoUpdate;
			}
			if (renderer.xr !== undefined && renderer.xr !== null) renderer.xr.enabled = currentXrEnabled;
			renderer.setRenderTarget(currentRenderTarget);
		}
		if (far !== null) {
			far.camera = camera;
			far.every = every;
			far.position.copy(this._cameraWorldPosition);
			far.rotation.copy(far.nextRotation);
			far.projection.copy(camera.projectionMatrix);
			far.surface.copy(water.matrixWorld);
			far.remaining = every - 1;
		}
		return true;
	}

	dispose() {
		this._unhook();
		if (this.renderTarget !== null) {
			this.renderTarget.dispose();
			this.renderTarget = null;
		}
		if (this._water !== null && this._water.uniforms !== undefined &&
			this._water.uniforms.uReflectionMap !== undefined) {
			this._water.uniforms.uReflectionMap.value = null;
		}
		this.texture = null;
		this._far = null;
		this._water = null;
		this._scene = null;
		this._renderer = null;
	}
};

const WaterSurface = class extends Mesh {
	/**
	 * @param {object} [options]
	 * @param {number} [options.level=0] уровень воды (waterLevel террейна).
	 * @param {number} [options.size=1400] размер плоскости (мировые единицы).
	 * @param {number} [options.segments=96] сегменты сетки (для вершинных волн).
	 * @param {object|null} [options.follow] камера/Object3D/Vector3/{position:Vector3} —
	 *   плоскость следует за ним со снапом на ячейку (волны мировые — фаза не плывёт).
	 * @param {Array} [options.waves] 4 волны: {direction (рад) ИЛИ dir {x,y},
	 *   length (длина волны), amplitude, speed}. Меньше 4 — дополнятся дефолтом.
	 * @param {boolean} [options.vertexWaves=true] вершинное смещение у камеры.
	 * @param {number} [options.vertexWaveAmp=1] амплитуда вершинных волн
	 *   (vertexWaves=false → 0) (R3).
	 * @param {FogManager|null} [options.fog] общие униформы тумана движка.
	 * @param {SunCycle|null} [options.sunCycle] bindSunCycle сразу.
	 * @param {THREE.Vector3} [options.sunDir] направление солнца (или живой объект).
	 * @param {object|boolean} [options.reflection] { enabled=false, resolutionScale=0.5,
	 *   clipBias=0.0, scene?, renderer? } — PlanarReflection (по умолчанию off).
	 * @param {object|boolean} [options.refraction] { enabled=false, strength=0.02,
	 *   underwaterTint=0x1a4a55, depthTexture?, post? } — depth-based поглощение
	 *   из отдельного depth-prepass PostPipeline (refractionDepthRT). Внешняя
	 *   depthTexture не должна принадлежать текущему framebuffer рендера воды.
	 * Цвета: colorDeep, colorShallow, colorFoam, zenith, horizon.
	 * Параметры: normalStrength, foamScale, opacity, specStrength, gloss,
	 * skyGlow, foamThreshold, shoreRange, depthWrite, renderOrder, timeScale.
	 */
	constructor(options = {}) {
		const size = options.size !== undefined ? options.size : 1400;
		const segments = Math.max(1, options.segments !== undefined ? options.segments : 96);
		const geometry = new THREE.PlaneGeometry(size, size, segments, segments);
		geometry.rotateX(-Math.PI / 2);

		const fog = options.fog !== undefined && options.fog !== null ? options.fog : null;
		if (fog !== null && fog.uniforms === undefined) {
			console.warn('ThreeForge: WaterSurface — options.fog без .uniforms (нужен FogManager); вода останется без тумана');
		}
		const fogU = fog !== null && fog.uniforms !== undefined ? fog.uniforms : _tfDefaultFogUniforms();

		// --- reflection/refraction (Phase 2): оба по умолчанию OFF ---
		const reflectionInput = options.reflection;
		const reflectionOn = reflectionInput === true ||
			(typeof reflectionInput === 'object' && reflectionInput !== null && reflectionInput.enabled === true);
		const reflectionOpts = reflectionOn && typeof reflectionInput === 'object' && reflectionInput !== null
			? reflectionInput : {};
		const resolutionScale = reflectionOpts.resolutionScale !== undefined ? reflectionOpts.resolutionScale : 0.5;
		const clipBias = reflectionOpts.clipBias !== undefined ? reflectionOpts.clipBias : 0.0;
		if (reflectionOn && !(Number.isFinite(resolutionScale) && resolutionScale > 0)) {
			throw new Error('WaterSurface: reflection.resolutionScale должен быть > 0');
		}
		if (reflectionOn && !Number.isFinite(clipBias)) {
			throw new Error('WaterSurface: reflection.clipBias должен быть числом');
		}
		const planarReflection = reflectionOn ? new PlanarReflection(reflectionOpts) : null;
		if (reflectionInput !== undefined && reflectionInput !== null && reflectionInput !== false &&
			reflectionInput !== true && typeof reflectionInput !== 'object') {
			console.warn('ThreeForge: WaterSurface — reflection ожидает bool/объект, получено "' + reflectionInput + '"');
		}

		const refractionInput = options.refraction;
		const refractionOn = refractionInput === true ||
			(typeof refractionInput === 'object' && refractionInput !== null && refractionInput.enabled === true);
		const refractionOpts = refractionOn && typeof refractionInput === 'object' && refractionInput !== null
			? refractionInput : {};
		const refractionStrength = refractionOpts.strength !== undefined ? refractionOpts.strength : 0.02;
		if (refractionOn && !(Number.isFinite(refractionStrength) && refractionStrength >= 0)) {
			throw new Error('WaterSurface: refraction.strength должен быть >= 0');
		}
		const refractionTint = new Color(0x1a4a55);
		if (refractionOn && refractionOpts.underwaterTint !== undefined && refractionOpts.underwaterTint !== null) {
			if (refractionOpts.underwaterTint.isColor === true) refractionTint.copy(refractionOpts.underwaterTint);
			else refractionTint.set(refractionOpts.underwaterTint);
		}
		if (refractionInput !== undefined && refractionInput !== null && refractionInput !== false &&
			refractionInput !== true && typeof refractionInput !== 'object') {
			console.warn('ThreeForge: WaterSurface — refraction ожидает bool/объект, получено "' + refractionInput + '"');
		}
		const depthTextureInput = refractionOn
			? (refractionOpts.depthTexture !== undefined ? refractionOpts.depthTexture
				: (refractionOpts.post !== undefined && refractionOpts.post !== null &&
					refractionOpts.post.sceneRT !== undefined && refractionOpts.post.sceneRT !== null
					? refractionOpts.post.sceneRT.depthTexture : null))
			: null;

		const uniforms = {
			uTime: { value: 0 },
			uWaves: { value: [new Vector4(), new Vector4(), new Vector4(), new Vector4()] },
			uWaveSpeeds: { value: new Vector4(1, 1, 1, 1) },
			uVertWaveAmp: { value: 1 },
			uDeepColor: { value: new Color(options.colorDeep !== undefined ? options.colorDeep : 0x0d3244) },
			uShallowColor: { value: new Color(options.colorShallow !== undefined ? options.colorShallow : 0x2f7f92) },
			uFoamColor: { value: new Color(options.colorFoam !== undefined ? options.colorFoam : 0xe8f2f4) },
			uZenith: { value: new Color(options.zenith !== undefined ? options.zenith : 0x3f6fb5) },
			uHorizon: { value: new Color(options.horizon !== undefined ? options.horizon : 0x9fc0dd) },
			uSunDir: { value: options.sunDir !== undefined && options.sunDir !== null ? options.sunDir : new Vector3(0.4, 0.6, 0.2).normalize() },
			uSunColor: { value: new Color(0xfff4e2) },
			uSunIntensity: { value: options.sunIntensity !== undefined ? options.sunIntensity : 3.0 },
			uTint: { value: new Color(1, 1, 1) },
			uShadowFade: { value: 1 },
			uParams: { value: new Vector4(
				options.normalStrength !== undefined ? options.normalStrength : 1.0,
				options.foamScale !== undefined ? options.foamScale : 0.8,
				options.opacity !== undefined ? options.opacity : 0.42,
				options.specStrength !== undefined ? options.specStrength : 0.55) },
			uParams2: { value: new Vector4(
				options.gloss !== undefined ? options.gloss : 380,
				options.skyGlow !== undefined ? options.skyGlow : 0.35,
				options.foamThreshold !== undefined ? options.foamThreshold : 0.62,
				options.shoreRange !== undefined ? options.shoreRange : 10) },
			uShoreParams: { value: new Vector4(0, 0, 0, 0) },
			uShoreMap: { value: _tfGetWhiteTex() },
			tfFogColor: fogU.tfFogColor,
			tfFogParams: fogU.tfFogParams,
			tfFogHeight: fogU.tfFogHeight,
			tfFogInscatter: fogU.tfFogInscatter,
			tfFogSunDir: fogU.tfFogSunDir
		};

		// Униформы/GLSL добавляются ТОЛЬКО при включённых опциях: при обоих OFF
		// набор униформ и строка TF_WATER_FRAG остаются прежними (bit-for-bit).
		if (reflectionOn) {
			uniforms.uReflectionMap = { value: null };
			// Нулевая матрица до attach: rp.w = 0 → rin = 0, отражение не подмешивается.
			uniforms.uReflectionMatrix = { value: new Matrix4().set(
				0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) };
		}
		if (refractionOn) {
			uniforms.uWaterDepthMap = {
				value: depthTextureInput !== undefined && depthTextureInput !== null
					? depthTextureInput : _tfGetWhiteTex()
			};
			uniforms.uWaterResolution = { value: new Vector2(1, 1) };
			uniforms.uWaterNear = { value: 0.1 };
			uniforms.uWaterFar = { value: 1000 };
			uniforms.uRefractionStrength = { value: refractionStrength };
			uniforms.uUnderwaterTint = { value: refractionTint };
			uniforms.uRefractionDepthOn = {
				value: depthTextureInput !== undefined && depthTextureInput !== null ? 1 : 0
			};
		}
		let fragmentShader = TF_WATER_FRAG;
		let defines;
		if (reflectionOn || refractionOn) {
			defines = {};
			if (reflectionOn) defines.TF_WATER_REFLECTION = '';
			if (refractionOn) defines.TF_WATER_REFRACTION = '';
			fragmentShader = TF_WATER_FRAG
				.replace('void main() {', TF_WATER_REFLECTION_GLSL + '\nvoid main() {')
				.replace('vec3 col = mix( body, sky, fres ) * uTint;',
					'vec3 col = mix( body, sky, fres ) * uTint;\n' +
					'\tcol = tfWaterApplyReflectionRefraction( col, N, fres, vViewDepth );');
		}
		const material = new ShaderMaterial({
			uniforms,
			vertexShader: TF_WATER_VERT,
			fragmentShader,
			transparent: true,
			side: DoubleSide,
			depthWrite: options.depthWrite !== undefined ? options.depthWrite : true,
			fog: false
		});
		if (defines !== undefined) material.defines = defines;
		material.name = 'tfWaterMaterial';
		super(geometry, material);
		this.name = 'tfWaterSurface';
		this.renderOrder = options.renderOrder !== undefined ? options.renderOrder : -1;

		this.uniforms = uniforms;
		this.size = size;
		this.segments = segments;
		this.cellSize = size / segments;
		this.level = options.level !== undefined ? options.level : 0;
		this.time = 0;
		this.timeScale = options.timeScale !== undefined ? options.timeScale : 1;
		this.follow = options.follow !== undefined ? options.follow : null;
		this._waves = [];
		this.setWaves(options.waves);
		this.uniforms.uVertWaveAmp.value = options.vertexWaves === false
			? 0
			: (options.vertexWaveAmp !== undefined ? options.vertexWaveAmp : 1);
		this.position.y = this.level;
		this.reflectionOptions = {
			enabled: reflectionOn,
			resolutionScale: resolutionScale,
			clipBias: clipBias
		};
		this.refractionOptions = {
			enabled: refractionOn,
			strength: refractionStrength,
			underwaterTint: refractionTint
		};
		this.planarReflection = planarReflection;
		this._refractionEnabled = refractionOn;
		this._postPipeline = null;
		this._refractionOnBeforeRender = null;
		this._refractionPrevOnBeforeRender = null;
		if (refractionOn) {
			if (depthTextureInput === undefined || depthTextureInput === null) {
				console.warn('ThreeForge: WaterSurface — refraction включён без depthTexture ' +
					'(передайте refraction.depthTexture / refraction.post или вызовите bindPostPipeline); ' +
					'тинт ждёт sceneRT.depthTexture');
			}
			this._installRefractionHook();
			if (refractionOpts.post !== undefined && refractionOpts.post !== null) {
				this.bindPostPipeline(refractionOpts.post);
			}
		}
		if (this.planarReflection !== null &&
			reflectionOpts.scene !== undefined && reflectionOpts.scene !== null &&
			reflectionOpts.renderer !== undefined && reflectionOpts.renderer !== null) {
			this.attachReflection(reflectionOpts.scene, reflectionOpts.renderer);
		}
		if (options.sunCycle !== undefined && options.sunCycle !== null) this.bindSunCycle(options.sunCycle);
	}

	/** Включить planar-отражение: вешает onBeforeRender и обновляет uReflectionMap. */
	attachReflection(scene, renderer) {
		if (this.planarReflection === null || this.planarReflection === undefined) {
			console.warn('ThreeForge: WaterSurface.attachReflection — reflection выключен (options.reflection.enabled)');
			return this;
		}
		this.planarReflection.attach(this, scene, renderer);
		if (this.planarReflection.texture !== null) this.uniforms.uReflectionMap.value = this.planarReflection.texture;
		return this;
	}

	/** Привязать безопасную глубину суши PostPipeline (отдельный depth-prepass). */
	bindPostPipeline(post) {
		if (this._refractionEnabled !== true) {
			console.warn('ThreeForge: WaterSurface.bindPostPipeline — refraction выключен (options.refraction.enabled)');
			return this;
		}
		if (this._postPipeline && this._postPipeline._refractionSurfaces) this._postPipeline._refractionSurfaces.delete(this);
		this._postPipeline = post;
		if (post && post._refractionSurfaces) {
			post._refractionSurfaces.add(this);
			this.setDepthTexture(post.refractionDepthRT ? post.refractionDepthRT.depthTexture : null);
			return this;
		}
		if (post === null || post === undefined) { this.setDepthTexture(null); return this; }
		if (post === undefined || post === null || post.sceneRT === undefined || post.sceneRT === null ||
			post.sceneRT.depthTexture === undefined || post.sceneRT.depthTexture === null) {
			console.warn('ThreeForge: WaterSurface.bindPostPipeline — у PostPipeline ещё нет sceneRT.depthTexture ' +
				'(привяжется автоматически на первом кадре)');
			return this;
		}
		this.setDepthTexture(post.sceneRT.depthTexture);
		return this;
	}

	/** Глубина отдельного прохода; не texture текущего framebuffer. null отключает глубину. */
	setDepthTexture(texture) {
		if (this._refractionEnabled !== true) {
			console.warn('ThreeForge: WaterSurface.setDepthTexture — refraction выключен');
			return this;
		}
		if (texture === undefined || texture === null) {
			this.uniforms.uWaterDepthMap.value = null;
			this.uniforms.uRefractionDepthOn.value = 0;
			return this;
		}
		this.uniforms.uWaterDepthMap.value = texture;
		this.uniforms.uRefractionDepthOn.value = 1;
		return this;
	}

	_installRefractionHook() {
		if (this._refractionOnBeforeRender !== null) return this;
		const self = this;
		this._refractionPrevOnBeforeRender = this.onBeforeRender;
		this._refractionOnBeforeRender = function (renderer, scene, camera, geometry, material, group) {
			if (typeof self._refractionPrevOnBeforeRender === 'function') {
				self._refractionPrevOnBeforeRender.call(this, renderer, scene, camera, geometry, material, group);
			}
			self._refreshRefractionUniforms(camera, renderer);
		};
		this.onBeforeRender = this._refractionOnBeforeRender;
		return this;
	}

	/** near/far и размер drawing-buffer — для линеаризации входной depth-текстуры. */
	_refreshRefractionUniforms(camera, renderer) {
		if (this._refractionEnabled !== true) return this;
		const u = this.uniforms;
		if (this._postPipeline !== null && this._postPipeline !== undefined) {
			const rt = this._postPipeline.refractionDepthRT;
			const tex = rt !== undefined && rt !== null ? rt.depthTexture : null;
			if (tex !== undefined && tex !== null && u.uWaterDepthMap.value !== tex) this.setDepthTexture(tex);
		}
		if (camera !== undefined && camera !== null) {
			if (Number.isFinite(camera.near)) u.uWaterNear.value = camera.near;
			if (Number.isFinite(camera.far)) u.uWaterFar.value = camera.far;
		}
		if (renderer === undefined || renderer === null) return this;
		if (typeof renderer.getDrawingBufferSize === 'function') {
			renderer.getDrawingBufferSize(_wsSize);
		} else if (typeof renderer.getSize === 'function') {
			renderer.getSize(_wsSize);
			const pr = typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;
			if (Number.isFinite(pr) && pr > 0) _wsSize.multiplyScalar(pr);
		} else {
			return this;
		}
		if (_wsSize.x > 0 && _wsSize.y > 0) u.uWaterResolution.value.set(_wsSize.x, _wsSize.y);
		return this;
	}

	/**
	 * Волны: [{direction (радианы) | dir: {x,y}, length, amplitude, speed}] —
	 * до 4 штук (недостающие — из TF_WATER_DEFAULT_WAVES).
	 */
	setWaves(list) {
		const src = list !== undefined && list !== null ? list : [];
		const waves = [];
		const uW = this.uniforms.uWaves.value;
		const uS = this.uniforms.uWaveSpeeds.value;
		for (let i = 0; i < 4; i++) {
			const w = src[i] !== undefined && src[i] !== null ? src[i] : TF_WATER_DEFAULT_WAVES[i];
			let dx, dy;
			if (w.dir !== undefined && w.dir !== null) {
				dx = w.dir.x !== undefined ? w.dir.x : w.dir[0];
				dy = w.dir.y !== undefined ? w.dir.y : w.dir[1];
			} else {
				const a = w.direction !== undefined ? w.direction : TF_WATER_DEFAULT_WAVES[i].direction;
				dx = Math.cos(a); dy = Math.sin(a);
			}
			if (!(Number.isFinite(dx) && Number.isFinite(dy))) { dx = 1; dy = 0; }
			const l = Math.sqrt(dx * dx + dy * dy);
			if (l > 1e-6) { dx /= l; dy /= l; } else { dx = 1; dy = 0; }
			const len = Math.max(0.5, w.length !== undefined ? w.length : TF_WATER_DEFAULT_WAVES[i].length);
			const k = Math.PI * 2 / len;
			const amp = Math.max(0, w.amplitude !== undefined ? w.amplitude : TF_WATER_DEFAULT_WAVES[i].amplitude);
			const speed = w.speed !== undefined ? w.speed : TF_WATER_DEFAULT_WAVES[i].speed;
			waves.push({ kx: dx * k, ky: dy * k, amp, speed });
			uW[i].set(dx * k, dy * k, amp, k);
			uS.setComponent(i, Number.isFinite(speed) ? speed : 1);
		}
		this._waves = waves;
		return this;
	}

	setLevel(y) {
		if (Number.isFinite(y)) {
			this.level = y;
			this.position.y = y;
		}
		return this;
	}

	/**
	 * Подключить SunCycle: контракт waterUniforms (uSunColor/uSunIntensity/
	 * uTint/uShadowFade пишет сам цикл) + живые sunDirection/zenith/horizon.
	 */
	bindSunCycle(cycle) {
		if (cycle === undefined || cycle === null) return this;
		if (cycle.sunDirection !== undefined && cycle.sunDirection !== null) this.uniforms.uSunDir.value = cycle.sunDirection;
		if (cycle.zenithColor !== undefined && cycle.zenithColor !== null) this.uniforms.uZenith.value = cycle.zenithColor;
		if (cycle.horizonColor !== undefined && cycle.horizonColor !== null) this.uniforms.uHorizon.value = cycle.horizonColor;
		cycle.waterUniforms = this.uniforms;
		this._sunCycle = cycle;
		return this;
	}

	unbindSunCycle() {
		if (this._sunCycle !== undefined && this._sunCycle !== null && this._sunCycle.waterUniforms === this.uniforms) {
			this._sunCycle.waterUniforms = null;
		}
		this._sunCycle = null;
		return this;
	}

	/** Береговая пена: shore-карта высот (createShoreHeightTexture) +.rect мира. */
	setShoreHeightTexture(texture, rect) {
		if (texture === undefined || texture === null || rect === undefined || rect === null) return this;
		this.uniforms.uShoreMap.value = texture;
		this.uniforms.uShoreParams.value.set(
			rect.worldSize !== undefined ? rect.worldSize : 512,
			rect.centerX !== undefined ? rect.centerX : 0,
			rect.centerZ !== undefined ? rect.centerZ : 0,
			0);
		if (rect.range !== undefined) this.uniforms.uParams2.value.w = rect.range;
		return this;
	}

	/** Высота волн в мировой точке — JS-зеркало tfWaterH (тот же порядок ops). */
	heightAt(x, z, t) {
		const time = t !== undefined ? t : this.time;
		const w = this._waves;
		let h = 0;
		for (let i = 0; i < w.length; i++) {
			h += Math.sin(x * w[i].kx + z * w[i].ky + time * w[i].speed) * w[i].amp;
		}
		return this.level + h;
	}

	isUnderwater(cameraOrY) {
		const y = cameraOrY !== undefined && cameraOrY !== null
			? (cameraOrY.position !== undefined ? cameraOrY.position.y : cameraOrY)
			: this.level + 1;
		return y < this.level;
	}

	/** Кадровый тик (система Engine): время волн + follow за камерой. */
	update(dt) {
		if (!(dt > 0) || !Number.isFinite(dt)) dt = 0;
		this.time += dt * this.timeScale;
		this.uniforms.uTime.value = this.time;
		const f = this.follow;
		if (f !== null && f !== undefined) {
			if (f.isObject3D === true) f.getWorldPosition(_wsCamPos);
			else if (f.position !== undefined && f.position !== null && f.position.isVector3 === true) _wsCamPos.copy(f.position);
			else _wsCamPos.copy(f);
			if (!Number.isFinite(_wsCamPos.x) || !Number.isFinite(_wsCamPos.z)) return this;
			const cell = this.cellSize;
			this.position.x = Math.round(_wsCamPos.x / cell) * cell;
			this.position.z = Math.round(_wsCamPos.z / cell) * cell;
			this.position.y = this.level;
		}
		return this;
	}

	dispose() {
		this.unbindSunCycle();
		if (this.planarReflection !== null && this.planarReflection !== undefined) {
			this.planarReflection.dispose();
			this.planarReflection = null;
		}
		if (this._refractionOnBeforeRender !== null && this.onBeforeRender === this._refractionOnBeforeRender) {
			this.onBeforeRender = this._refractionPrevOnBeforeRender;
		}
		this._refractionOnBeforeRender = null;
		this._refractionPrevOnBeforeRender = null;
		if (this._postPipeline && this._postPipeline._refractionSurfaces) this._postPipeline._refractionSurfaces.delete(this);
		this._postPipeline = null;
		if (this.parent !== null && this.parent !== undefined) this.parent.remove(this);
		this.geometry.dispose();
		this.material.dispose();
	}
};

/**
 * @param {object} [options]
 * Сцена/ядро: scene, camera, engine, physics (PhysicsWorld), fog (FogManager),
 *   sunCycle (или lights — риг createLightRig: возьмётся lights.cycle),
 *   group (своя группа; иначе создаётся и добавляется в scene), yOffset.
 * Рельеф: terrain — Terrain-инстанс ИЛИ объект параметров Terrain
 *   (seed/scale/amplitude/octaves/ridgeMix/waterLevel/palette — читаются и из
 *   плоских options).
 * Стример: streamer — объект опций TerrainStreamer (chunkSize/viewDistance/
 *   lodRings/workers/budgetMs/skirtCells/maxInFlight/workerTimeoutMs) ИЛИ
 *   плоские поля того же имени; focus по умолчанию — camera.
 * Материал: material — Material-инстанс | false (чистый vertexColors) |
 *   объект опций createTerrainMaterial; textures — false | объект опций
 *   генерации {size, seed, mode, contrast} | готовые наборы {grass, rock, ...}.
 * Детали: details — false | объект опций TerrainDetailManager, включая
 *   pageGrouping ('global'/'spatial') и rebuildPageBounds (по умолчанию false).
 * Вода: water — false | объект опций WaterSurface (follow по умолчанию camera).
 * autoPhysics — false отключает автопривязку heightfield (default true).
 * Правки: edits — true | {enabled, cellSize}; включает system.editHeight/clearEdits.
 * Коллизия: collision — 'heightfield' | {enabled, cellSize}; строит
 *   TerrainHeightfield и цепляет PhysicsWorld.setHeightfieldGrid (если physics есть).
 * Сплат: splatmap — true | {enabled, textureSize}; создаёт RGBA-карту покрытий
 *   [grass, rock, sand, dirt] и подмешивает её в материал террейна.
 * Приоритеты систем Engine: priorityStreamer/priorityDetails/priorityWater.
 * @returns {object} system — фасад (поля + методы, см. реализацию).
 */
function createTerrainSystem(options = {}) {
	const scene = options.scene !== undefined && options.scene !== null ? options.scene : null;
	const camera = options.camera !== undefined && options.camera !== null ? options.camera : null;
	const engine = options.engine !== undefined && options.engine !== null ? options.engine : null;
	const physics = options.physics !== undefined && options.physics !== null ? options.physics : null;
	const fog = options.fog !== undefined && options.fog !== null ? options.fog : null;
	const sunCycle = options.sunCycle !== undefined && options.sunCycle !== null
		? options.sunCycle
		: (options.lights !== undefined && options.lights !== null && options.lights.cycle !== undefined && options.lights.cycle !== null
			? options.lights.cycle : null);
	const ownsGroup = options.group === undefined || options.group === null;
	const group = ownsGroup ? new Group() : options.group;
	if (group.name === '' || group.name === undefined) group.name = 'tfTerrainSystem';
	if (ownsGroup && scene !== null) scene.add(group);
	const yOffset = options.yOffset !== undefined ? options.yOffset : 0;

	const tIsInstance = options.terrain !== undefined && options.terrain !== null &&
		typeof options.terrain === 'object' && typeof options.terrain.height === 'function';
	const tOpts = !tIsInstance && typeof options.terrain === 'object' && options.terrain !== null ? options.terrain : {};
	const terrain = tIsInstance ? options.terrain : new Terrain({
		seed: tOpts.seed !== undefined ? tOpts.seed : options.seed,
		scale: tOpts.scale !== undefined ? tOpts.scale : options.scale,
		amplitude: tOpts.amplitude !== undefined ? tOpts.amplitude : options.amplitude,
		octaves: tOpts.octaves !== undefined ? tOpts.octaves : options.octaves,
		ridgeMix: tOpts.ridgeMix !== undefined ? tOpts.ridgeMix : options.ridgeMix,
		waterLevel: tOpts.waterLevel !== undefined ? tOpts.waterLevel : options.waterLevel,
		palette: tOpts.palette !== undefined ? tOpts.palette : options.palette,
		scatterWeights: tOpts.scatterWeights !== undefined ? tOpts.scatterWeights : options.scatterWeights
	});

	const sOpts = options.streamer !== undefined && options.streamer !== null ? options.streamer : {};
	const chunkSize = sOpts.chunkSize !== undefined ? sOpts.chunkSize
		: (options.chunkSize !== undefined ? options.chunkSize : 64);
	if (!(Number.isFinite(chunkSize) && chunkSize > 0)) {
		throw new Error('createTerrainSystem: chunkSize должен быть > 0');
	}

	// --- 1.4/2.1: рантайм-правки, heightfield-коллизия, splatmap (все OFF) ---
	const editsInput = options.edits;
	let editsEnabled = false;
	if (editsInput === true) {
		editsEnabled = true;
	} else if (editsInput !== undefined && editsInput !== null && editsInput !== false &&
		typeof editsInput === 'object') {
		editsEnabled = editsInput.enabled !== false;
		if (editsEnabled && editsInput.cellSize !== undefined && editsInput.cellSize !== null) {
			const ecs = editsInput.cellSize;
			if (!(Number.isFinite(ecs) && ecs > 0)) {
				throw new Error('createTerrainSystem: edits.cellSize должен быть > 0');
			}
			if (tIsInstance && terrain._edits !== null && terrain._edits !== undefined) {
				console.warn('ThreeForge: createTerrainSystem — edits.cellSize не применён: у Terrain уже есть правки');
			} else {
				terrain._editCellSize = ecs;
			}
		}
	} else if (editsInput !== undefined && editsInput !== null && editsInput !== false && editsInput !== true) {
		console.warn('ThreeForge: createTerrainSystem — edits ожидает bool/объект, получено "' + editsInput + '"');
	}

	const collisionInput = options.collision;
	let collisionEnabled = false;
	let collisionCellSize = 8;
	if (collisionInput === 'heightfield') {
		collisionEnabled = true;
	} else if (collisionInput !== undefined && collisionInput !== null && collisionInput !== false &&
		typeof collisionInput === 'object') {
		collisionEnabled = collisionInput.enabled !== false;
		if (collisionInput.cellSize !== undefined && collisionInput.cellSize !== null) {
			if (!(Number.isFinite(collisionInput.cellSize) && collisionInput.cellSize > 0)) {
				throw new Error('createTerrainSystem: collision.cellSize должен быть > 0');
			}
			collisionCellSize = collisionInput.cellSize;
		}
	} else if (collisionInput !== undefined && collisionInput !== null && collisionInput !== false) {
		console.warn('ThreeForge: createTerrainSystem — неизвестный collision "' + collisionInput +
			'", ожидается "heightfield" или { cellSize }');
	}

	const splatInput = options.splatmap;
	let splatEnabled = false;
	let splatConfig = null;
	if (splatInput === true) {
		splatEnabled = true;
		splatConfig = {};
	} else if (splatInput !== undefined && splatInput !== null && splatInput !== false &&
		typeof splatInput === 'object') {
		splatEnabled = splatInput.enabled !== false;
		splatConfig = splatInput;
	} else if (splatInput !== undefined && splatInput !== null && splatInput !== false) {
		console.warn('ThreeForge: createTerrainSystem — splatmap ожидает bool/объект, получено "' + splatInput + '"');
	}
	let splatTextureSize = 128;
	if (splatEnabled) {
		splatTextureSize = splatConfig.textureSize !== undefined ? splatConfig.textureSize : 128;
		if (!(Number.isFinite(splatTextureSize) && splatTextureSize >= 8)) {
			throw new Error('createTerrainSystem: splatmap.textureSize должен быть >= 8');
		}
		splatTextureSize = splatTextureSize | 0;
	}

	const focusDefault = options.focus !== undefined && options.focus !== null ? options.focus : camera;
	const focusPos = focusDefault !== null && focusDefault !== undefined ? focusDefault.position : null;
	let splatChunkX = focusPos !== null && focusPos !== undefined && Number.isFinite(focusPos.x)
		? Math.floor(focusPos.x / chunkSize) : 0;
	let splatChunkZ = focusPos !== null && focusPos !== undefined && Number.isFinite(focusPos.z)
		? Math.floor(focusPos.z / chunkSize) : 0;
	let splatTexture = null;
	let splatPatch = null;
	if (splatEnabled) {
		splatTexture = createTerrainSplatmap(terrain, splatChunkX, splatChunkZ, splatTextureSize, {
			chunkSize,
			seed: splatConfig.seed,
			eps: splatConfig.eps,
			sandEdge: splatConfig.sandEdge,
			slopeRock: splatConfig.slopeRock,
			waterLevel: splatConfig.waterLevel,
			amplitude: splatConfig.amplitude,
			anisotropy: splatConfig.anisotropy
		});
		splatPatch = {
			texture: splatTexture,
			chunkSize,
			strength: splatConfig.strength,
			tiling: splatConfig.tiling,
			dirtStrength: splatConfig.dirtStrength,
			jitter: splatConfig.jitter,
			soilColor: splatConfig.soilColor
		};
	}

	const matOptsIn = typeof options.material === 'object' && options.material !== null ? options.material : {};
	let material = null;
	let materialOwned = false;
	let ownedTextures = null;
	let textureSets = null;
	if (options.material !== undefined && options.material !== null && options.material.isMaterial === true) {
		material = options.material;
		if (splatPatch !== null) {
			if (material.__tfTerrainDetailPatched === true) {
				if (material.__tfTerrainSplatUniforms === null || material.__tfTerrainSplatUniforms === undefined) {
					console.warn('ThreeForge: createTerrainSystem — material уже пропатчен без splatmap; splatmap не подмешан');
				}
			} else {
				installTerrainDetailPatch(material, { terrain, yOffset, splatmap: splatPatch });
			}
		}
	} else if (options.material === false) {
		material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, dithering: true });
		material.name = 'tfTerrainFlat';
		if (fog !== null) installFogPatch(material, fog);
		if (splatPatch !== null) installTerrainDetailPatch(material, { terrain, yOffset, splatmap: splatPatch });
		materialOwned = true;
	} else {
		const matOpts = Object.assign({}, matOptsIn);
		const t = options.textures;
		if (t === false) {
			matOpts.textures = false;
		} else if (t !== undefined && t !== null && t !== true && typeof t === 'object' &&
			(t.grass !== undefined || t.rock !== undefined || t.snow !== undefined || t.sand !== undefined)) {
			matOpts.textures = t;
		} else if (t !== undefined && t !== null && typeof t === 'object') {
			if (t.size !== undefined) matOpts.textureSize = t.size;
			if (t.seed !== undefined) matOpts.textureSeed = t.seed;
			if (t.mode !== undefined) matOpts.textureMode = t.mode;
			if (t.contrast !== undefined) matOpts.textureContrast = t.contrast;
			if (t.normalStrength !== undefined) matOpts.textureNormalStrength = t.normalStrength;
			if (t.anisotropy !== undefined) matOpts.textureAnisotropy = t.anisotropy;
		}
		if (matOpts.terrain === undefined) matOpts.terrain = terrain;
		if (matOpts.yOffset === undefined) matOpts.yOffset = yOffset;
		if (matOpts.fog === undefined) matOpts.fog = fog;
		if (matOpts.sunShadow === undefined && options.sunShadow !== undefined) matOpts.sunShadow = options.sunShadow;
		if (matOpts.textureSize === undefined && options.textureSize !== undefined) matOpts.textureSize = options.textureSize;
		if (matOpts.textureSeed === undefined && options.textureSeed !== undefined) matOpts.textureSeed = options.textureSeed;
		if (splatPatch !== null) matOpts.splatmap = splatPatch;
		material = createTerrainMaterial(matOpts);
		materialOwned = true;
		if (material.tfTerrain !== undefined && material.tfTerrain !== null) {
			textureSets = material.tfTerrain.sets;
			ownedTextures = material.tfTerrain.ownedTextures;
		}
	}

	const streamer = new TerrainStreamer({
		terrain,
		parent: group,
		material,
		chunkSize,
		viewDistance: sOpts.viewDistance !== undefined ? sOpts.viewDistance : options.viewDistance,
		lodRings: sOpts.lodRings !== undefined ? sOpts.lodRings : options.lodRings,
		skirtCells: sOpts.skirtCells !== undefined ? sOpts.skirtCells : options.skirtCells,
		budgetMs: sOpts.budgetMs !== undefined ? sOpts.budgetMs : options.budgetMs,
		workers: sOpts.workers !== undefined ? sOpts.workers : (options.workers !== undefined ? options.workers : 2),
		maxInFlight: sOpts.maxInFlight !== undefined ? sOpts.maxInFlight : options.maxInFlight,
		workerTimeoutMs: sOpts.workerTimeoutMs !== undefined ? sOpts.workerTimeoutMs : options.workerTimeoutMs,
		focus: sOpts.focus !== undefined && sOpts.focus !== null ? sOpts.focus : focusDefault,
		yOffset
	});

	let details = null;
	if (options.details !== false) {
		const dOpts = typeof options.details === 'object' && options.details !== null ? options.details : {};
		details = new TerrainDetailManager(Object.assign({
			terrain, streamer, parent: group, yOffset,
			fog: dOpts.fog !== undefined ? dOpts.fog : fog
		}, dOpts));
	}

	let water = null;
	if (options.water !== false && terrain.waterLevel !== undefined) {
		const wOpts = typeof options.water === 'object' && options.water !== null ? options.water : {};
		water = new WaterSurface(Object.assign({
			level: terrain.waterLevel + yOffset,
			follow: wOpts.follow !== undefined ? wOpts.follow : camera,
			fog,
			size: wOpts.size !== undefined ? wOpts.size : Math.max(800, streamer.chunkSize * (streamer.viewDistance * 2 + 4))
		}, wOpts));
		group.add(water);
		if (sunCycle !== null) water.bindSunCycle(sunCycle);
		if (water.planarReflection !== null && water.planarReflection !== undefined) {
			if (engine !== null && engine.renderer !== undefined && engine.renderer !== null && scene !== null) {
				water.attachReflection(scene, engine.renderer);
			} else {
				console.warn('ThreeForge: createTerrainSystem — reflection включён, но engine.renderer/scene ' +
					'недоступны; вызовите water.attachReflection(scene, renderer) вручную');
			}
		}
		if (water.refractionOptions !== undefined && water.refractionOptions.enabled === true &&
			engine !== null && engine.postPipeline !== undefined && engine.postPipeline !== null) {
			water.bindPostPipeline(engine.postPipeline);
		}
	}

	if (fog !== null) {
		fog.waterLevel = terrain.waterLevel + yOffset;
		if (scene !== null && (scene.fog === undefined || scene.fog === null)) {
			scene.fog = new THREE.Fog(0x9fc0dd, 60, 448);
		}
	}
	let physicsBound = null;
	const heightFn = (x, z) => terrain.height(x, z) + yOffset;
	const heightfield = collisionEnabled
		? new TerrainHeightfield({ cellSize: collisionCellSize, source: heightFn })
		: null;
	if (physics !== null && options.autoPhysics !== false) {
		physics.setHeightfield(heightFn);
		physicsBound = physics;
	}
	if (heightfield !== null) {
		if (physics !== null) {
			physics.setHeightfieldGrid(heightfield);
			physicsBound = physics;
		} else {
			console.warn('ThreeForge: createTerrainSystem — collision heightfield включён, но physics не передан');
		}
	}
	if (engine !== null) {
		engine.addSystem(streamer, options.priorityStreamer !== undefined ? options.priorityStreamer : 10);
		if (details !== null) engine.addSystem(details, options.priorityDetails !== undefined ? options.priorityDetails : 20);
		if (water !== null) engine.addSystem(water, options.priorityWater !== undefined ? options.priorityWater : 30);
	}

	const _snapV3 = new Vector3();

	const _setSplatTexture = (tex) => {
		splatTexture = tex;
		if (material !== null && material.__tfTerrainSplatUniforms !== undefined &&
			material.__tfTerrainSplatUniforms !== null) {
			material.__tfTerrainSplatUniforms.uTfSplatmap.value = tex;
		}
	};
	const _createSplatmap = (cx, cz, size) => {
		const nx = cx === undefined || cx === null ? splatChunkX : Math.floor(cx);
		const nz = cz === undefined || cz === null ? splatChunkZ : Math.floor(cz);
		const ns = size === undefined || size === null ? splatTextureSize : Math.max(8, size | 0);
		const tex = createTerrainSplatmap(terrain, nx, nz, ns, {
			chunkSize,
			seed: splatConfig.seed,
			eps: splatConfig.eps,
			sandEdge: splatConfig.sandEdge,
			slopeRock: splatConfig.slopeRock,
			waterLevel: splatConfig.waterLevel,
			amplitude: splatConfig.amplitude,
			anisotropy: splatConfig.anisotropy
		});
		splatChunkX = nx;
		splatChunkZ = nz;
		splatTextureSize = ns;
		_setSplatTexture(tex);
		return tex;
	};
	const splatApi = splatTexture !== null ? {
		get texture() { return splatTexture; },
		get chunkX() { return splatChunkX; },
		get chunkZ() { return splatChunkZ; },
		get textureSize() { return splatTextureSize; },
		chunkSize,
		create: _createSplatmap,
		refresh(cx, cz) { return _createSplatmap(cx, cz); },
		setTexture(tex) {
			if (tex !== undefined && tex !== null && tex.isTexture === true) _setSplatTexture(tex);
			return splatApi;
		}
	} : null;

	const _markChunksAround = (x, z, radius) => {
		const cs = streamer.chunkSize;
		const minCX = Math.floor((x - radius) / cs);
		const maxCX = Math.floor((x + radius) / cs);
		const minCZ = Math.floor((z - radius) / cs);
		const maxCZ = Math.floor((z + radius) / cs);
		for (let cz = minCZ; cz <= maxCZ; cz++) {
			for (let cx = minCX; cx <= maxCX; cx++) {
				if (streamer.chunks.has(cx + ',' + cz)) streamer.markDirty(cx, cz);
			}
		}
		streamer.rebuildEdited();
	};
	const _markAllChunks = () => {
		for (const chunk of streamer.chunks.values()) streamer.markDirty(chunk.cx, chunk.cz);
		streamer.rebuildEdited();
	};
	const _editHeight = (x, z, radius, amount, mode) => {
		terrain.editHeight(x, z, radius, amount, mode);
		if (heightfield !== null) heightfield.refreshRegion(x - radius, z - radius, x + radius, z + radius);
		if (physicsBound !== null && typeof physicsBound.wakeRegion === 'function') physicsBound.wakeRegion(x, z, radius);
		if (splatApi !== null) splatApi.refresh(Math.floor(x / streamer.chunkSize), Math.floor(z / streamer.chunkSize));
		_markChunksAround(x, z, radius);
		return system;
	};
	const _clearEdits = () => {
		terrain.clearEdits();
		if (heightfield !== null) heightfield.clear();
		if (physicsBound !== null && Array.isArray(physicsBound.bodies)) {
			for (const body of physicsBound.bodies) {
				if (body.type === 'dynamic') { body.sleeping = false; body._still = 0; }
			}
		}
		if (splatApi !== null) splatApi.refresh(splatApi.chunkX, splatApi.chunkZ);
		_markAllChunks();
		return system;
	};

	const system = {
		group, terrain, streamer, material, details, water,
		textures: textureSets,
		engine, scene, camera,
		focus: streamer.focus,

		...(editsEnabled ? {
			/** Кисть правки высот: меняет Terrain, heightfield и splatmap. */
			editHeight(x, z, radius, amount, mode) { return _editHeight(x, z, radius, amount, mode); },
			/** Сброс всех правок высот (базовый рельеф bit-for-bit). */
			clearEdits() { return _clearEdits(); }
		} : {}),
		...(heightfield !== null ? { heightfield, collision: heightfield } : {}),
		...(splatApi !== null ? {
			get splatmap() { return splatApi; },
			get splatmapTexture() { return splatTexture; },
			refreshSplatmap(cx, cz) { return splatApi.refresh(cx, cz); }
		} : {}),

		get waterLevel() { return terrain.waterLevel + yOffset; },
		get yOffset() { return yOffset; },

		/** Аналитическая высота рельефа (без yOffset). */
		height(x, z) { return terrain.height(x, z); },
		/** Высота ВИДИМОЙ поверхности (с yOffset). */
		groundHeight(x, z) { return terrain.height(x, z) + yOffset; },
		normal(x, z, out, eps) { return terrain.normal(x, z, out !== undefined ? out : _snapV3, eps); },
		/** Высота воды с волнами (или уровень, если воды нет). */
		waterHeightAt(x, z, t) { return water !== null ? water.heightAt(x, z, t) : terrain.waterLevel + yOffset; },
		/** Поставить Object3D/Vector3 на рельеф. clearance — зазор вверх. */
		snapToGround(target, clearance = 0) {
			if (target === undefined || target === null) return target;
			if (target.isObject3D === true) {
				target.position.y = terrain.height(target.position.x, target.position.z) + yOffset + clearance;
			} else if (target.y !== undefined) {
				target.y = terrain.height(target.x, target.z) + yOffset + clearance;
			}
			return target;
		},
		/** Сменить фокус стримера (и колец LOD растительности). */
		setFocus(f) {
			streamer.focus = f;
			this.focus = f;
			return this;
		},
		bindPhysics(p) {
			const world = p !== undefined && p !== null ? p : physics;
			if (world !== null && typeof world.setHeightfield === 'function') {
				world.setHeightfield(heightFn);
				physicsBound = world;
			}
			if (world !== null && heightfield !== null && typeof world.setHeightfieldGrid === 'function') {
				world.setHeightfieldGrid(heightfield);
				physicsBound = world;
			}
			return this;
		},
		unbindPhysics() {
			if (physicsBound !== null) {
				if (typeof physicsBound.setHeightfield === 'function' && physicsBound.heightfield === heightFn) {
					physicsBound.setHeightfield(null);
				}
				if (heightfield !== null && typeof physicsBound.setHeightfieldGrid === 'function' &&
					physicsBound.heightfieldGrid === heightfield) {
					physicsBound.setHeightfieldGrid(null);
				}
				physicsBound = null;
			}
			return this;
		},
		/** Ручной тик (когда Engine не передан — системы не зарегистрированы). */
		update(dt) {
			if (engine !== null) return this;
			streamer.update();
			if (details !== null) details.update(dt);
			if (water !== null) water.update(dt);
			return this;
		},
		dispose() {
			if (engine !== null) {
				engine.removeSystem(streamer);
				if (details !== null) engine.removeSystem(details);
				if (water !== null) engine.removeSystem(water);
			}
			if (details !== null) details.dispose();
			streamer.dispose();
			if (water !== null) water.dispose();
			this.unbindPhysics();
			if (materialOwned && material !== null) material.dispose();
			if (ownedTextures !== null) {
				for (let i = 0; i < ownedTextures.length; i++) {
					if (ownedTextures[i] !== null && typeof ownedTextures[i].dispose === 'function') ownedTextures[i].dispose();
				}
			}
			if (splatTexture !== null && typeof splatTexture.dispose === 'function') splatTexture.dispose();
			if (ownsGroup && group.parent !== null && group.parent !== undefined) group.parent.remove(group);
		}
	};
	return system;
}

const TF_SKY_VERT = `
varying vec3 vTfSkyDir;
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vTfSkyDir = wp.xyz - cameraPosition;
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const TF_SKY_FRAG = `
varying vec3 vTfSkyDir;

// --- контракт SunCycle (часть 1.5, _apply) ---
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform float uNightFactor;
uniform float uNightDarkness;
// --- контракт FogManager (часть 1.75, _commit): количество + общий цвет ---
uniform float uSkyFogAmt;
uniform vec3 tfFogColor;
// --- H1 (v2.9): горизонтальная вуаль: полоса у горизонта сходится к tfFogColor
// --- независимо от uSkyFogAmt (см. секцию 7) ---
uniform float uHorizonVeil;
uniform float uVeilHeight;
// --- контракт WeatherManager (часть 1.9, _updateLightning) ---
uniform float uFlash;
uniform vec3 uFlashColor;
// --- живые векторы SunCycle (bindSunCycle) ---
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
// --- вид ---
uniform float uTime;
uniform vec4 uSunParams;    // (угловой радиус диска [рад], power ореола, сила ореола, HDR диска)
uniform vec4 uMoonParams;   // (угловой радиус [рад], широкий ореол, яркость, «моря»)
uniform vec4 uStarParams;   // (плотность, яркость, скорость мерцания, глубина мерцания)
uniform vec4 uStarParams2;  // (масштаб слоя A, масштаб слоя B, яркость B, цветовая температура)
uniform float uStarRotationSpeed; // радиан в секунду
uniform vec4 uSkyParams;    // (gradStart, gradEnd, закатное свечение, затемнение под горизонтом)

// Хеш Dave Hoskins (13/12): дешёвый, без видимой решётки.
float tfSkyHash13( vec3 p3 ) {
	p3 = fract( p3 * 0.1031 );
	p3 += dot( p3, p3.zyx + 31.32 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
float tfSkyHash12( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
float tfSkyNoise2( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	float a = tfSkyHash12( i );
	float b = tfSkyHash12( i + vec2( 1.0, 0.0 ) );
	float c = tfSkyHash12( i + vec2( 0.0, 1.0 ) );
	float d = tfSkyHash12( i + vec2( 1.0, 1.0 ) );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}

// Слой звёзд: хеш-ячейки на решётке направлений; звезда всегда внутри своей
// ячейки (центр 0.3..0.7, радиус ядра ≤ 0.26) — соседние ячейки не нужны, швов нет.
vec3 tfStarsLayer( vec3 dir, float scale, float thresh, float bright ) {
	vec3 q = dir * scale;
	vec3 cell = floor( q );
	vec3 f = q - cell;
	if ( tfSkyHash13( cell ) < thresh ) return vec3( 0.0 );   // когерентная ветвь: ячейка пуста
	vec3 pt = 0.3 + 0.4 * vec3(
		tfSkyHash13( cell + 1.7 ),
		tfSkyHash13( cell + 3.1 ),
		tfSkyHash13( cell + 5.3 ) );
	float d = length( f - pt );
	float core = 1.0 - smoothstep( 0.0, 0.26, d );
	core *= core;
	// мерцание: фаза и «характер» — из хеша ячейки (детерминированно)
	float ph = tfSkyHash13( cell + 7.9 ) * 6.2831853;
	float tw = 1.0 - uStarParams.w * ( 0.5 - 0.5 * sin( uTime * uStarParams.z + ph ) );
	float b = mix( 0.3, 1.0, pow( tfSkyHash13( cell + 9.2 ), 1.6 ) ) * bright * tw;
	// температура: часть звёзд тёплые/холодные (uStarParams2.w — доля цветных)
	vec3 tint = mix( vec3( 1.0 ), mix( vec3( 1.0, 0.85, 0.7 ), vec3( 0.72, 0.83, 1.0 ),
		tfSkyHash13( cell + 11.4 ) ), uStarParams2.w );
	return tint * ( core * b );
}

void main() {
	vec3 dir = normalize( vTfSkyDir );
	float up = dir.y;
	vec3 sunDir = normalize( uSunDir );
	vec3 moonDir = normalize( uMoonDir );
	float amt = clamp( uSkyFogAmt, 0.0, 1.0 );
	// S1: светила — прямой свет, в мгле гаснут раньше рассеянного градиента
	float celFade = pow( 1.0 - amt, 1.6 );

	// --- 1. градиент зенит → горизонт ---
	float g = smoothstep( uSkyParams.x, uSkyParams.y, up );
	vec3 col = mix( uHorizon, uZenith, g );
	col *= mix( 1.0, uSkyParams.w, smoothstep( -0.01, -0.35, up ) );

	// --- 2. закатное свечение (sunsetFactor 1:1 с SunCycle._compute) ---
	float se = sunDir.y;
	float ss = ( se - 0.03 ) / 0.11;
	float sunset = exp( - ss * ss );
	vec3 sunFlat = normalize( vec3( sunDir.x, 0.0, sunDir.z ) + vec3( 1e-5 ) );
	vec3 dirFlat = normalize( vec3( dir.x, 0.0, dir.z ) + vec3( 1e-5 ) );
	float azim = max( dot( dirFlat, sunFlat ), 0.0 );
	float bandUp = up / ( 0.09 + 0.13 * sunset );
	float band = exp( - bandUp * bandUp );
	col += uSunColor * ( sunset * azim * azim * azim * band * uSkyParams.z * ( 1.0 - amt * 0.85 ) );

	// --- 3. солнце: диск + ореол (HDR) ---
	float sunVis = smoothstep( -0.14, -0.03, se );
	float cosSun = max( dot( dir, sunDir ), 0.0 );
	float angSun = length( cross( dir, sunDir ) );   // ≈ sin(угла) — точнее у нуля, чем acos
	float sR = uSunParams.x;
	float disk = 1.0 - smoothstep( sR * 0.82, sR, angSun );
	// яркость диска НЕ гаснет синхронно uSunIntensity: на закате диск остаётся
	// ярким пятном (mix 0.45..1.5), пока не сядет за горизонт (sunVis)
	float diskAmp = uSunParams.w * mix( 0.45, 1.5, clamp( uSunIntensity / 3.3, 0.0, 1.0 ) ) * sunVis * celFade;
	col += uSunColor * ( disk * diskAmp );
	float haloAmp = uSunParams.z * sunVis *
		( 0.4 + 0.6 * clamp( uSunIntensity * 0.45, 0.0, 1.0 ) ) * celFade;
	col += uSunColor * ( pow( cosSun, uSunParams.y ) * haloAmp );

	// --- 4. луна: диск + «моря» + ореолы ---
	float night = clamp( uNightFactor, 0.0, 1.0 );
	float mVis = smoothstep( -0.06, 0.02, moonDir.y ) * night;
	if ( mVis > 0.002 ) {
		float cosM = max( dot( dir, moonDir ), 0.0 );
		float angM = length( cross( dir, moonDir ) );
		float mR = uMoonParams.x;
		float mDisk = 1.0 - smoothstep( mR * 0.9, mR, angM );
		// касательный базис луны → UV диска для «морей»
		vec3 mUp3 = abs( moonDir.y ) < 0.9 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 );
		vec3 mt = normalize( cross( mUp3, moonDir ) );
		vec3 mb = cross( moonDir, mt );
		vec2 muv = vec2( dot( dir, mt ), dot( dir, mb ) ) / max( mR, 1e-4 );
		float mare = tfSkyNoise2( muv * 5.5 ) * 0.65 + tfSkyNoise2( muv * 13.5 ) * 0.35;
		vec3 moonCol = vec3( 0.84, 0.89, 1.0 );
		col += moonCol * ( mDisk * ( 1.0 - uMoonParams.w * ( 1.0 - mare ) ) * uMoonParams.z * mVis * celFade );
		col += vec3( 0.55, 0.65, 0.95 ) * ( pow( cosM, 260.0 ) * 0.5 + pow( cosM, 26.0 ) * uMoonParams.y ) * mVis * celFade;
	}

	// --- 5. звёзды (ночь, выше горизонта, не в закатной полосе) ---
	float starVis = night * smoothstep( -0.03, 0.22, up ) * celFade *
		( 1.0 - 0.8 * sunset * band * azim );
	if ( starVis > 0.002 ) {
		float dens = clamp( uStarParams.x, 0.0, 1.0 );
		float angle = uTime * uStarRotationSpeed;
		float cs = cos( angle ), sn = sin( angle );
		// Обратное вращение выборки: видимые звёзды восходят на -Z и заходят на +Z, как солнце.
		vec3 starDir = vec3( dir.x, cs * dir.y + sn * dir.z, -sn * dir.y + cs * dir.z );
		vec3 sA = tfStarsLayer( starDir, uStarParams2.x, 1.0 - dens * 0.021, 1.0 );
		vec3 sB = tfStarsLayer( starDir, uStarParams2.y, 1.0 - dens * 0.012, uStarParams2.z );
		col += ( sA + sB ) * ( uStarParams.y * starVis );
	}

	// --- 6. молния (линейный аддитив — тонмаппинг сожмёт до «белой» вспышки) ---
	float fl = uFlash * ( 1.0 - amt * 0.55 );
	if ( fl > 0.001 ) {
		float hz = 1.0 - smoothstep( -0.05, 0.6, up );
		col += uFlashColor * ( fl * ( 1.6 + 1.4 * hz ) );
	}

	// --- 7. вывод: линейный → тонмаппинг → sRGB → скай-туман (конвенция воды) ---
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	// S1: нелинейная маска — горизонт затягивает первым (×1.25 у горизонта,
	// ×0.35 у зенита), но pow(amt,4) догоняет зенит: dense (0.85) → зенит ≈0.82,
	// под водой (0.92) → 1.0. В густом тумане небо — сплошной цвет тумана:
	// ни горизонта, ни светил (celFade) не прорисовывается.
	float hMask = 1.0 - smoothstep( -0.06, 0.5, up );
	float fogMask = clamp( amt * ( hMask * 1.25 + 0.35 ) + pow( amt, 4.0 ), 0.0, 1.0 );
	// H1 (v2.9): горизонтальная вуаль. Террейн у горизонта затуманен ДО КОНЦА
	// (linear/exp2-фог на бесконечности = 1) и равен tfFogColor в sRGB-конвенции;
	// без вуали его силуэт жёстко обрезается о цвет неба (ночью skyFog ≈ 0 —
	// разрыв максимален). Вуаль = 1 чуть ниже горизонта и плавно (квадратично)
	// сходит к 0 к uVeilHeight: непрерывность C0 на линии силуэта при любом
	// uSkyFogAmt. Звёзды/закат в полосе вуали приглушаются — физично (экстинкция).
	float veil = uHorizonVeil * ( 1.0 - smoothstep( -0.02, uVeilHeight, up ) );
	veil *= veil;
	fogMask = clamp( max( fogMask, veil ), 0.0, 1.0 );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, tfFogColor, fogMask );
}
`;

/**
 * Preetham et al. (1999), аналитическая модель дневного света: Rayleigh + Mie
 * фазовые функции и оптическая толщина с воздушной массой (зависит от высоты
 * солнца). Чанка композируется ПОВЕРХ художественного градиента TF_SKY_FRAG:
 * tfAtmosScatter возвращает хроматический множитель единичной яркости, поэтому
 * солнечный диск/ореол/закат остаются на месте как фоллбэк. Ночью — vec3(1.0).
 * Униформы объявляет сама: включайте чанку только в варианте TF_ATMOSPHERE.
 */
const TF_ATMOSPHERE_GLSL = `
uniform float uTurbidity;        // мутность атмосферы (Preetham, default 3.0)
uniform vec3 uGroundAlbedo;      // альбедо земли: слабая подсветка нижней полусферы
uniform float uScatterIntensity; // сила подмешивания рассеяния (default 1.0)
uniform vec3 uSunDirAtmos;       // живое направление солнца (SunCycle.sunDirection)

vec3 tfAtmosPow( vec3 v, float p ) {
	return vec3( pow( max( v.x, 0.0 ), p ), pow( max( v.y, 0.0 ), p ), pow( max( v.z, 0.0 ), p ) );
}

// Rayleigh: 3/16π (1 + cos²θ)
float tfAtmosRayleigh( float cosTheta ) {
	return 0.05968310365946075 * ( 1.0 + cosTheta * cosTheta );
}

// Mie (Henyey–Greenstein): (1 - g²) / (4π (1 + g² - 2g·cosθ)^1.5)
float tfAtmosMie( float cosTheta, float g ) {
	float g2 = g * g;
	return ( 1.0 - g2 ) / ( 12.566370614359172 * pow( max( 1.0 + g2 - 2.0 * g * cosTheta, 1e-4 ), 1.5 ) );
}

vec3 tfAtmosScatter( vec3 dir, vec3 sunDir ) {
	const vec3 betaR = vec3( 5.8e-6, 13.5e-6, 33.1e-6 ); // Rayleigh
	const vec3 betaM = vec3( 21e-6 );                     // Mie
	const float zenithR = 8.4e3;                          // оптическая глубина зенита
	const float zenithM = 1.25e3;

	vec3 d = normalize( dir );
	vec3 s = normalize( sunDir );
	float turb = max( uTurbidity, 1.0 );
	float cosTheta = clamp( dot( d, s ), -1.0, 1.0 );

	// Воздушная масса: у горизонта путь длиннее — синий канал выедается первым,
	// поэтому закат теплеет. Высота солнца входит и в sunE (cutoff Preetham).
	float airMass = clamp( 1.0 / max( s.y, 0.02 ), 1.0, 40.0 );
	vec3 fex = exp( -( ( betaR * zenithR + betaM * turb * zenithM ) * airMass ) );

	vec3 betaRTheta = betaR * tfAtmosRayleigh( cosTheta );
	vec3 betaMTheta = betaM * ( tfAtmosMie( cosTheta, 0.76 ) * turb );
	float sunE = 1000.0 * max( 0.0, 1.0 - exp( -( ( 1.6110731556870734 - acos( clamp( s.y, -1.0, 1.0 ) ) ) / 1.5 ) ) );

	vec3 lin = tfAtmosPow( sunE * ( ( betaRTheta + betaMTheta ) / ( betaR + betaM ) ) * ( 1.0 - fex ), 1.5 );
	// Нижняя полусфера подмешивает альбедо земли — эффект намеренно слабый.
	lin += uGroundAlbedo * ( max( 1.0 - s.y, 0.0 ) * 0.04 * ( 1.0 - max( d.y, 0.0 ) ) );

	vec3 tint = lin / max( dot( lin, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-5 );
	// Держим множитель умеренным: рассеяние красит градиент, но не «съедает» его.
	tint = clamp( tint, vec3( 0.35 ), vec3( 1.85 ) );
	return mix( vec3( 1.0 ), tint, smoothstep( -0.12, 0.08, s.y ) );
}
`;

/**
 * Фаза луны (шаг 4.2): терминатор как проекция освещённой полусферы на диск.
 * diskUV — координаты диска в [-1, 1]; phaseAngle 0 = новолуние, π = полнолуние
 * (SunCycle.moonPhaseAngle). Включается только в варианте TF_MOON_PHASE.
 */
const TF_MOON_PHASE_GLSL = `
uniform float uMoonPhaseAngle;

float tfMoonPhaseLit( vec2 diskUV, float phaseAngle ) {
	float z = sqrt( max( 0.0, 1.0 - dot( diskUV, diskUV ) ) );
	float lit = diskUV.x * sin( phaseAngle ) - z * cos( phaseAngle );
	return smoothstep( -0.04, 0.04, lit );
}
`;

// Строка диска луны в TF_SKY_FRAG (якорь для варианта с фазой).
const TF_MOON_DISK_LINE = '\t\tcol += moonCol * ( mDisk * ( 1.0 - uMoonParams.w * ( 1.0 - mare ) ) * uMoonParams.z * mVis * celFade );';
const TF_MOON_DISK_PHASED = '#ifdef TF_MOON_PHASE\n'
	+ '\t\tfloat tfMoonLit = tfMoonPhaseLit( muv, uMoonPhaseAngle );\n'
	+ '\t\tfloat tfMoonShade = mix( 0.04, 1.0, tfMoonLit );\n'
	+ '\t\tcol += moonCol * ( mDisk * ( 1.0 - uMoonParams.w * ( 1.0 - mare ) ) * uMoonParams.z * mVis * celFade * tfMoonShade );\n'
	+ '#else\n'
	+ TF_MOON_DISK_LINE + '\n'
	+ '#endif';

// Опциональная художественная сумеречная палитра. Общая для неба и облаков;
// цвета линейные, интенсивность не связана с яркостью прямого света на земле.
const TF_SUNSET_GLSL = `
uniform vec3 uSunsetHorizon;
uniform vec3 uSunsetBand;
uniform vec3 uSunsetZenith;
uniform vec4 uSunsetShape; // width, bandHeight, strength, azimuthPower
uniform vec2 uSunsetRange; // центр и ширина окна по sin(elevation)
uniform float uSunsetDirectionality; // 0 — весь небосвод, 1 — к солнцу
uniform vec2 uSunsetCloudLight; // яркость плотного ядра и тонкой кромки
vec3 tfSunsetColor( float up ) {
	float h = max( up, 0.0 );
	vec3 color = mix( uSunsetHorizon, uSunsetBand, smoothstep( 0.0, uSunsetShape.x, h ) );
	return mix( color, uSunsetZenith, smoothstep( uSunsetShape.x, uSunsetShape.y, h ) );
}
float tfSunsetWeight( vec3 dir ) {
	float t = ( uSunDir.y - uSunsetRange.x ) / uSunsetRange.y;
	vec2 sunFlat = normalize( uSunDir.xz + vec2( 1e-5 ) );
	vec2 viewFlat = normalize( dir.xz + vec2( 1e-5 ) );
	float facing = pow( max( dot( sunFlat, viewFlat ), 0.0 ), uSunsetShape.w );
	return clamp( exp( -t * t ) * mix( 1.0, facing, uSunsetDirectionality ) * uSunsetShape.z * ( 1.0 - uNightDarkness ), 0.0, 1.0 );
}
`;

function tfSkyNumber(value, fallback, min, max = Infinity) {
	return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function createSunsetUniforms(options) {
	if (options === undefined || options === null || options.enabled !== true) return null;
	const width = tfSkyNumber(options.width, 0.035, 0.001, 1);
	return {
		uSunsetDirectionality: { value: tfSkyNumber(options.directionality, 1, 0, 1) },
		uSunsetCloudLight: { value: new Vector2(tfSkyNumber(options.cloudAmbient, 0.24, 0, 4), tfSkyNumber(options.cloudLight, 1, 0, 4)) },
		uSunsetHorizon: { value: new Color(options.horizonColor !== undefined ? options.horizonColor : 0xffdf32)
			.multiplyScalar(tfSkyNumber(options.horizonIntensity, 3, 0)) },
		uSunsetBand: { value: new Color(options.bandColor !== undefined ? options.bandColor : 0xff160b)
			.multiplyScalar(tfSkyNumber(options.bandIntensity, 1.4, 0)) },
		uSunsetZenith: { value: new Color(options.zenithColor !== undefined ? options.zenithColor : 0x343b62) },
		uSunsetShape: { value: new Vector4(width,
			Math.max(width + 0.001, tfSkyNumber(options.bandHeight, 0.22, 0.002, 1)),
			tfSkyNumber(options.strength, 1, 0, 1), tfSkyNumber(options.azimuthPower, 1, 0.01, 16)) },
		uSunsetRange: { value: new Vector2(tfSkyNumber(options.elevation, -0.02, -1, 1),
			tfSkyNumber(options.range, 0.12, 0.001, 1)) }
	};
}

function buildSunsetFragment(src, clouds) {
	src = src.replace('void main() {', TF_SUNSET_GLSL + '\nvoid main() {');
	// В дымке преобладает горизонтальная оптическая толщина; плотный туман
	// и подводный режим по-прежнему полностью закрывают также зенит.
	const fogAngular = '( 1.0 - smoothstep( 0.0, 0.45, up ) * ( 1.0 - smoothstep( 0.55, 0.85, amt ) ) * tfSunsetWeight( dir ) )';
	if (clouds) {
		return src.replace('float cFog = clamp( amt * 1.15 + pow( amt, 4.0 ), 0.0, 1.0 );',
			'float cFog = clamp( amt * 1.15 + pow( amt, 4.0 ), 0.0, 1.0 ) * ' + fogAngular + ';')
			.replace('\t// --- молния: ядро/низ',
			'\tcCol = mix( cCol, tfSunsetColor( up ) * mix( uSunsetCloudLight.x, uSunsetCloudLight.y, thin ), tfSunsetWeight( dir ) );\n'
			+ '\t// --- молния: ядро/низ');
	}
	// Базовый ореол не должен размывать новую узкую полосу жёлтого горизонта.
	return src.replace('fogMask = clamp( max( fogMask, veil ), 0.0, 1.0 );',
		'fogMask = clamp( max( fogMask, veil ), 0.0, 1.0 ) * ' + fogAngular + ';')
		.replace('col += uSunColor * ( sunset * azim * azim * azim * band * uSkyParams.z * ( 1.0 - amt * 0.85 ) );',
		'$&\n\tcol = mix( col, tfSunsetColor( up ), tfSunsetWeight( dir ) );');
}

/**
 * Собрать фрагмент неба под опции атмосферы/фазы/заката. Все off → ровно
 * TF_SKY_FRAG (байт-в-байт, без лишних униформ). Возвращает фактически
 * включённые слои и define'ы для material.defines; если якорь чанки не
 * найден, слой остаётся выключенным.
 */
function buildSkyFragment(atmosEnabled, moonPhaseEnabled, sunsetEnabled = false) {
	const off = { shader: TF_SKY_FRAG, atmosphere: false, moonPhase: false, defines: {} };
	if (!atmosEnabled && !moonPhaseEnabled && !sunsetEnabled) return off;
	let src = TF_SKY_FRAG;
	const defines = {};
	let atmos = false;
	let moon = false;

	if (atmosEnabled) {
		if (src.indexOf('\t// --- 2. закатное свечение') === -1) {
			console.warn('ThreeForge: SkyDome — не найден якорь градиента в TF_SKY_FRAG; атмосфера отключена');
		} else {
			src = src.replace('void main() {', '#ifdef TF_ATMOSPHERE\n' + TF_ATMOSPHERE_GLSL + '#endif\nvoid main() {');
			src = src.replace(
				'\t// --- 2. закатное свечение',
				'#ifdef TF_ATMOSPHERE\n'
				+ '\t// --- 1b. Preetham: рассеяние поверх художественного градиента ---\n'
				+ '\tcol *= mix( vec3( 1.0 ), tfAtmosScatter( dir, uSunDirAtmos ), clamp( uScatterIntensity, 0.0, 1.0 ) );\n'
				+ '#endif\n\n'
				+ '\t// --- 2. закатное свечение');
			defines.TF_ATMOSPHERE = '1';
			atmos = true;
		}
	}

	if (moonPhaseEnabled) {
		if (src.indexOf(TF_MOON_DISK_LINE) === -1) {
			console.warn('ThreeForge: SkyDome — не найден диск луны в TF_SKY_FRAG; moonPhase отключена');
		} else {
			src = src.replace('void main() {', '#ifdef TF_MOON_PHASE\n' + TF_MOON_PHASE_GLSL + '#endif\nvoid main() {');
			src = src.replace(TF_MOON_DISK_LINE, TF_MOON_DISK_PHASED);
			defines.TF_MOON_PHASE = '1';
			moon = true;
		}
	}

	if (sunsetEnabled) {
		src = buildSunsetFragment(src, false);
		defines.TF_SUNSET = '1';
	}
	return { shader: src, atmosphere: atmos, moonPhase: moon, defines };
}

const _sdCamPos = new Vector3();

const SkyDome = class extends Mesh {
	/**
	 * @param {object} [options]
	 * @param {number} [options.radius=2400] радиус купола (мировые единицы;
	 *   реальный размер = 0.98·camera.far — scale ставит follow/FogManager).
	 * @param {number} [options.segments=32] тесселяция сферы (всё считает
	 *   фрагментный шейдер по направлению — сетка нужна только гладкая).
	 * @param {THREE.PerspectiveCamera|object|null} [options.follow] камера —
	 *   купол следует за ней (позиция) и масштабируется под 0.98·far (autoScale).
	 * @param {boolean} [options.autoScale=true] масштабировать под camera.far.
	 * @param {SunCycle|null} [options.sunCycle] bindSunCycle сразу.
	 * @param {FogManager|null} [options.fog] bindFog сразу (общий tfFogColor).
	 * @param {WeatherManager|null} [options.weather] bindWeather сразу (uFlash).
	 * @param {number} [options.timeScale=1] множитель времени (мерцание звёзд).
	 * @param {number} [options.renderOrder=10] порядок в opaque-очереди: после
	 *   геометрии — купол дорисовывает только «пустые» пиксели (без overdraw).
	 * Солнце: sunSizeDeg (0.9), sunHaloPower (18), sunHalo (0.42), sunHDR (2.6).
	 * Луна: moonSizeDeg (1.15), moonHalo (0.09), moonBrightness (1.35), moonMare (0.22).
	 * Звёзды: starDensity (0.7), starBrightness (1.35), starTwinkleSpeed (2.2),
	 *   starTwinkle (0.35), starScaleA (90), starScaleB (175), starBrightB (0.38),
	 *   starColorMix (0.55), starRotationSpeed (0, радиан/с; положительная скорость — от -Z к +Z через зенит).
	 * Небо: gradientStart (-0.05), gradientEnd (0.55), sunsetGlow (0.9),
	 *   belowDarken (0.32), flashColor (0xdfe9ff).
	 * Вуаль горизонта (H1, v2.9): horizonVeil (1) — сила сведения неба к цвету
	 *   тумана у горизонта (применяется bindFog), veilHeight (0.3) — высота
	 *   полосы по dir.y; непрерывность затуманенного террейна на силуэте.
	 * Атмосфера (шаг 4.2): atmosphere { enabled=false, turbidity=3.0,
	 *   groundAlbedo=0x4d4b45, scatterIntensity=1.0 } — Preetham-рассеяние
	 *   поверх градиента (при off шейдер/униформы не меняются).
	 * Фаза луны (шаг 4.2): moonPhase { enabled=false } — терминатор по
	 *   SunCycle.moonPhaseAngle (при off луна как раньше).
	 * Закат: sunset { enabled=false, width=0.035, bandHeight=0.22,
	 *   horizonColor=0xffdf32, horizonIntensity=3, bandColor=0xff160b,
	 *   bandIntensity=1.4, zenithColor=0x343b62, strength=1,
	 *   elevation=-0.02, range=0.12, azimuthPower=1 }. Width/bandHeight —
	 *   sin угловой высоты над горизонтом; elevation/range — окно солнца.
	 *   Цвета линейные после Color; HDR применяется до tone mapping.
	 *   directionality=1: 0 окрашивает весь небосвод, 1 только к солнцу;
	 *   cloudAmbient=0.24 / cloudLight=1: яркость ядра / кромок облаков.
	 */
	constructor(options = {}) {
		const radius = options.radius !== undefined ? options.radius : 2400;
		const segments = Math.max(8, options.segments !== undefined ? options.segments : 32);
		const geometry = new THREE.SphereGeometry(radius, segments, Math.max(6, segments >> 1));
		const deg = Math.PI / 180;

		// Оба слоя OFF по умолчанию: базовый шейдер и набор униформ — прежние.
		let atmosphereEnabled = false;
		let atmosTurbidity = 3.0;
		let atmosGroundAlbedo = 0x4d4b45;
		let atmosScatterIntensity = 1.0;
		if (options.atmosphere !== undefined && options.atmosphere !== null) {
			if (typeof options.atmosphere !== 'object') {
				console.warn('ThreeForge: SkyDome — atmosphere должен быть объектом; опция игнорируется');
			} else {
				const a = options.atmosphere;
				atmosphereEnabled = a.enabled === true;
				if (a.turbidity !== undefined) {
					if (Number.isFinite(a.turbidity) && a.turbidity > 0) atmosTurbidity = a.turbidity;
					else console.warn('ThreeForge: SkyDome — atmosphere.turbidity должен быть > 0; используется 3.0');
				}
				if (a.groundAlbedo !== undefined && a.groundAlbedo !== null) atmosGroundAlbedo = a.groundAlbedo;
				if (a.scatterIntensity !== undefined) {
					if (Number.isFinite(a.scatterIntensity) && a.scatterIntensity >= 0) atmosScatterIntensity = a.scatterIntensity;
					else console.warn('ThreeForge: SkyDome — atmosphere.scatterIntensity должен быть >= 0; используется 1.0');
				}
			}
		}
		let moonPhaseEnabled = false;
		if (options.moonPhase !== undefined && options.moonPhase !== null) {
			if (typeof options.moonPhase !== 'object') {
				console.warn('ThreeForge: SkyDome — moonPhase должен быть объектом { enabled }; опция игнорируется');
			} else {
				moonPhaseEnabled = options.moonPhase.enabled === true;
			}
		}
		const sunsetUniforms = createSunsetUniforms(options.sunset);
		const skyVariant = buildSkyFragment(atmosphereEnabled, moonPhaseEnabled, sunsetUniforms !== null);
		atmosphereEnabled = skyVariant.atmosphere;
		moonPhaseEnabled = skyVariant.moonPhase;

		const uniforms = {
			uTime: { value: 0 },
			uZenith: { value: new Color(0x3f6fb5) },
			uHorizon: { value: new Color(0x9fc0dd) },
			uSunColor: { value: new Color(0xfff4e2) },
			uSunIntensity: { value: 3.3 },
			uNightFactor: { value: 0 },
			uNightDarkness: { value: 0 },
			uSkyFogAmt: { value: 0 },
			// H1 (v2.9): горизонтальная вуаль (0, пока не привязан FogManager)
			uHorizonVeil: { value: 0 },
			uVeilHeight: { value: options.veilHeight !== undefined ? options.veilHeight : 0.3 },
			tfFogColor: { value: new Color(0.62, 0.75, 0.87) },
			uFlash: { value: 0 },
			uFlashColor: { value: new Color(options.flashColor !== undefined ? options.flashColor : 0xdfe9ff) },
			uSunDir: { value: new Vector3(0, 1, 0) },
			uMoonDir: { value: new Vector3(0, -1, 0) },
			uSunParams: { value: new Vector4(
				(options.sunSizeDeg !== undefined ? options.sunSizeDeg : 0.9) * deg,
				options.sunHaloPower !== undefined ? options.sunHaloPower : 18,
				options.sunHalo !== undefined ? options.sunHalo : 0.42,
				options.sunHDR !== undefined ? options.sunHDR : 2.6) },
			uMoonParams: { value: new Vector4(
				(options.moonSizeDeg !== undefined ? options.moonSizeDeg : 1.15) * deg,
				options.moonHalo !== undefined ? options.moonHalo : 0.09,
				options.moonBrightness !== undefined ? options.moonBrightness : 1.35,
				options.moonMare !== undefined ? options.moonMare : 0.22) },
			uStarParams: { value: new Vector4(
				options.starDensity !== undefined ? options.starDensity : 0.7,
				options.starBrightness !== undefined ? options.starBrightness : 1.35,
				options.starTwinkleSpeed !== undefined ? options.starTwinkleSpeed : 2.2,
				options.starTwinkle !== undefined ? options.starTwinkle : 0.35) },
			uStarRotationSpeed: { value: Number.isFinite(options.starRotationSpeed) ? options.starRotationSpeed : 0 },
			uStarParams2: { value: new Vector4(
				options.starScaleA !== undefined ? options.starScaleA : 90,
				options.starScaleB !== undefined ? options.starScaleB : 175,
				options.starBrightB !== undefined ? options.starBrightB : 0.38,
				options.starColorMix !== undefined ? options.starColorMix : 0.55) },
			uSkyParams: { value: new Vector4(
				options.gradientStart !== undefined ? options.gradientStart : -0.05,
				options.gradientEnd !== undefined ? options.gradientEnd : 0.55,
				options.sunsetGlow !== undefined ? options.sunsetGlow : 0.9,
				options.belowDarken !== undefined ? options.belowDarken : 0.32) }
		};
		if (sunsetUniforms !== null) Object.assign(uniforms, sunsetUniforms);
		if (atmosphereEnabled) {
			uniforms.uTurbidity = { value: atmosTurbidity };
			uniforms.uGroundAlbedo = { value: new Color(atmosGroundAlbedo) };
			uniforms.uScatterIntensity = { value: atmosScatterIntensity };
			uniforms.uSunDirAtmos = { value: new Vector3(0, 1, 0) };
		}
		if (moonPhaseEnabled) {
			// π (полнолуние) — нейтральный вид, пока SunCycle не привязан.
			uniforms.uMoonPhaseAngle = { value: Math.PI };
		}
		const material = new ShaderMaterial({
			defines: skyVariant.defines,
			uniforms,
			vertexShader: TF_SKY_VERT,
			fragmentShader: skyVariant.shader,
			side: THREE.BackSide,
			depthWrite: false,
			depthTest: true,
			transparent: false,
			fog: false
		});
		material.name = 'tfSkyMaterial';
		super(geometry, material);
		this.name = 'tfSkyDome';
		this.renderOrder = options.renderOrder !== undefined ? options.renderOrder : 10;
		this.frustumCulled = false;

		this.radius = radius;
		this.uniforms = uniforms;
		this.time = 0;
		this.timeScale = options.timeScale !== undefined ? options.timeScale : 1;
		this.follow = options.follow !== undefined ? options.follow : null;
		this.autoScale = options.autoScale !== false;
		// H1 (v2.9): сила горизонтальной вуали (применяется bindFog)
		this.horizonVeil = options.horizonVeil !== undefined ? options.horizonVeil : 1;
		// Шаг 4.2: фактические флаги слоёв (false → базовый шейдер без изменений).
		this.atmosphereEnabled = atmosphereEnabled;
		this.moonPhaseEnabled = moonPhaseEnabled;
		this.sunsetEnabled = sunsetUniforms !== null;

		this._sunCycle = null;
		this._fog = null;
		this._fogPrev = null;
		this._weather = null;
		this._weatherPrev = null;
		this._neutralFogColor = uniforms.tfFogColor.value;

		if (options.sunCycle !== undefined && options.sunCycle !== null) this.bindSunCycle(options.sunCycle);
		if (options.fog !== undefined && options.fog !== null) this.bindFog(options.fog);
		if (options.weather !== undefined && options.weather !== null) this.bindWeather(options.weather);
	}

	/** Живая палитра заката; повторная настройка не перекомпилирует шейдер. */
	setSunset(options = {}) {
		const next = createSunsetUniforms(options);
		const enabled = next !== null;
		if (enabled) {
			for (const key of Object.keys(next)) {
				if (this.uniforms[key] && typeof next[key].value === 'number') this.uniforms[key].value = next[key].value;
				else if (this.uniforms[key]) this.uniforms[key].value.copy(next[key].value);
				else this.uniforms[key] = next[key];
			}
		}
		if (enabled !== this.sunsetEnabled) {
			const variant = buildSkyFragment(this.atmosphereEnabled, this.moonPhaseEnabled, enabled);
			this.material.fragmentShader = variant.shader;
			this.material.defines = variant.defines;
			this.material.needsUpdate = true;
			this.sunsetEnabled = enabled;
		}
		if (!enabled) for (const key of ['uSunsetHorizon', 'uSunsetBand', 'uSunsetZenith', 'uSunsetShape', 'uSunsetRange', 'uSunsetDirectionality', 'uSunsetCloudLight']) delete this.uniforms[key];
		return this;
	}

	/**
	 * Привязать SunCycle: контракт skyUniforms (uZenith/uHorizon/uSunColor/
	 * uSunIntensity/uNightFactor пишет _apply) + ЖИВЫЕ sunDirection/moonDirection/
	 * zenithColor/horizonColor/sunColor в .value униформ (без копий).
	 */
	bindSunCycle(cycle) {
		if (cycle === undefined || cycle === null) return this;
		cycle.skyUniforms = this.uniforms;
		const U = this.uniforms;
		if (cycle.sunDirection !== undefined && cycle.sunDirection !== null) {
			U.uSunDir.value = cycle.sunDirection;
			// Шаг 4.2: атмосфера читает то же живое направление (если слой включён).
			if (U.uSunDirAtmos !== undefined) U.uSunDirAtmos.value = cycle.sunDirection;
		}
		if (cycle.moonDirection !== undefined && cycle.moonDirection !== null) U.uMoonDir.value = cycle.moonDirection;
		if (cycle.zenithColor !== undefined && cycle.zenithColor !== null) U.uZenith.value = cycle.zenithColor;
		if (cycle.horizonColor !== undefined && cycle.horizonColor !== null) U.uHorizon.value = cycle.horizonColor;
		if (cycle.sunColor !== undefined && cycle.sunColor !== null) U.uSunColor.value = cycle.sunColor;
		U.uSunIntensity.value = Number.isFinite(cycle.sunIntensity) ? cycle.sunIntensity : 0;
		U.uNightFactor.value = Number.isFinite(cycle.nightFactor) ? cycle.nightFactor : 0;
		U.uNightDarkness.value = cycle.nightDarkness || 0;
		this._sunCycle = cycle;
		this._syncMoonPhase();
		return this;
	}

	unbindSunCycle() {
		const c = this._sunCycle;
		if (c !== null && c !== undefined && c.skyUniforms === this.uniforms) c.skyUniforms = null;
		this._sunCycle = null;
		// Без цикла — полнолуние (нейтральный вид, как до включения слоя).
		if (this.moonPhaseEnabled) this.uniforms.uMoonPhaseAngle.value = Math.PI;
		return this;
	}

	/** Синхронизировать uMoonPhaseAngle с уже привязанным SunCycle (шаг 4.2). */
	_syncMoonPhase() {
		if (!this.moonPhaseEnabled) return this;
		const c = this._sunCycle;
		if (c === null || c === undefined) return this;
		const angle = Number.isFinite(c.moonPhaseAngle) ? c.moonPhaseAngle : Math.PI;
		this.uniforms.uMoonPhaseAngle.value = angle;
		return this;
	}

	/**
	 * Привязать FogManager: fog.sky (follow + scale 0.98·far из _commit),
	 * fog.skyRadius, fog.skyUniforms (uSkyFogAmt) и общий цвет тумана —
	 * .value подменяется на живой Color менеджера (FogManager мутирует его
	 * на месте, обёртка общая с CloudLayer — одна запись видна всем).
	 */
	bindFog(fog) {
		if (fog === undefined || fog === null) return this;
		if (fog.uniforms === undefined) {
			console.warn('ThreeForge: SkyDome.bindFog — нужен FogManager (или объект с .uniforms); небо останется без скай-тумана');
			return this;
		}
		if (this._fog === null) {
			this._fogPrev = { sky: fog.sky, skyRadius: fog.skyRadius, skyUniforms: fog.skyUniforms };
		}
		this._fog = fog;
		fog.sky = this;
		fog.skyRadius = this.radius;
		fog.skyUniforms = this.uniforms;
		this.uniforms.tfFogColor.value = fog.uniforms.tfFogColor.value;
		// H1 (v2.9): включаем горизонтальную вуаль — непрерывность тумана на силуэте
		this.uniforms.uHorizonVeil.value = fog.enabled !== false ? this.horizonVeil : 0;
		return this;
	}

	unbindFog() {
		const fog = this._fog;
		if (fog === null) return this;
		if (fog.sky === this && this._fogPrev !== null) {
			fog.sky = this._fogPrev.sky;
			fog.skyRadius = this._fogPrev.skyRadius;
			if (fog.skyUniforms === this.uniforms) fog.skyUniforms = this._fogPrev.skyUniforms;
		} else if (fog.skyUniforms === this.uniforms) {
			fog.skyUniforms = this._fogPrev !== null ? this._fogPrev.skyUniforms : null;
		}
		this._fog = null;
		this._fogPrev = null;
		this.uniforms.tfFogColor.value = this._neutralFogColor;
		this.uniforms.uHorizonVeil.value = 0;   // H1: без FogManager вуали нет
		return this;
	}

	/** Привязать WeatherManager: weather.skyUniforms = uniforms (контракт uFlash). */
	bindWeather(weather) {
		if (weather === undefined || weather === null) return this;
		if (this._weather === null) {
			this._weatherPrev = weather.skyUniforms !== undefined ? weather.skyUniforms : null;
		}
		this._weather = weather;
		weather.skyUniforms = this.uniforms;
		return this;
	}

	unbindWeather() {
		const w = this._weather;
		if (w !== null && w !== undefined) {
			if (w.skyUniforms === this.uniforms) w.skyUniforms = this._weatherPrev;
		}
		this._weather = null;
		this._weatherPrev = null;
		return this;
	}

	/** Кадровый тик (система Engine): время (мерцание) + follow за камерой. */
	update(dt) {
		if (!(dt > 0) || !Number.isFinite(dt)) dt = 0;
		if (dt > 0.25) dt = 0.25;
		this.time += dt * this.timeScale;
		this.uniforms.uTime.value = this.time;
		this._syncMoonPhase();
		const fog = this._fog;
		if (fog !== null && fog.sky === this && fog.camera !== null && fog.camera !== undefined) return this;
		const f = this.follow;
		if (f === null || f === undefined) return this;
		if (f.isObject3D === true) f.getWorldPosition(_sdCamPos);
		else if (f.position !== undefined && f.position !== null && f.position.isVector3 === true) _sdCamPos.copy(f.position);
		else if (f.isVector3 === true) _sdCamPos.copy(f);
		else return this;
		if (!Number.isFinite(_sdCamPos.x) || !Number.isFinite(_sdCamPos.y) || !Number.isFinite(_sdCamPos.z)) return this;
		this.position.copy(_sdCamPos);
		if (this.autoScale === true && f.far !== undefined && Number.isFinite(f.far) && f.far > 0) {
			this.scale.setScalar(Math.max(1e-4, f.far * 0.98 / this.radius));
		}
		return this;
	}

	getState() {
		const U = this.uniforms;
		return {
			time: +this.time.toFixed(1),
			nightFactor: +U.uNightFactor.value.toFixed(3),
			sunIntensity: +U.uSunIntensity.value.toFixed(3),
			skyFog: +U.uSkyFogAmt.value.toFixed(3),
			flash: +U.uFlash.value.toFixed(3),
			sunset: this.sunsetEnabled,
			bound: {
				sunCycle: this._sunCycle !== null,
				fog: this._fog !== null,
				weather: this._weather !== null
			}
		};
	}

	/**
	 * Освобождение: отвязка всех контрактов + геометрия/материал.
	 * ВНИМАНИЕ: детей (CloudLayer) не уничтожает — dispose() облаков отдельный
	 * (или через createSkySystem.dispose(), который разбирает всё сам).
	 */
	dispose() {
		this.unbindSunCycle();
		this.unbindFog();
		this.unbindWeather();
		if (this.parent !== null && this.parent !== undefined) this.parent.remove(this);
		this.geometry.dispose();
		this.material.dispose();
	}
};

const TF_CLOUD_WRAP = 128;

const TF_CLOUD_VERT = `
varying vec3 vTfCloudDir;
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vTfCloudDir = wp.xyz - cameraPosition;
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/**
 * Общая чанка плотности облаков: периодный шум + FBM + доменное искажение +
 * покрытие → маска. Объявляет свои униформы (uWindOff/uCloudParams/
 * uCloudParams2) — включайте чанку один раз на шейдер и НЕ дублируйте их.
 * Террейн (шаг 4.4) переиспользует tfCloudDensity для теней облаков.
 */
const TF_CLOUD_DENSITY_GLSL = `
uniform vec2 uWindOff;        // дрейф ветра (шумовое пространство, wrap TF_CLOUD_WRAP)
uniform vec4 uCloudParams;    // (покрытие 0..1, мягкость, непрозрачность, масштаб шума)
uniform vec4 uCloudParams2;   // (высота листа, доменное искажение, шаг к солнцу, кайма)
uniform vec4 uCloudStructure; // variation, massScale, detail, horizonBlur (0 = прежний вид)
uniform vec3 uCloudCover;     // сплошной слой, грозовое затемнение, снег
uniform vec2 uCloudLayer;     // высота в метрах (0 = прежняя проекция), толщина
#ifdef TF_CLOUD_STREAKS
uniform vec4 uCloudStretch;   // (1/stretch, detail, cos(angle), sin(angle))
vec2 tfCloudDomain( vec2 p ) {
	return vec2( dot( p, uCloudStretch.zw ), dot( p, vec2( -uCloudStretch.w, uCloudStretch.z ) ) ) * uCloudStretch.xy;
}
#endif

#ifndef TF_CLOUD_OCTAVES
#define TF_CLOUD_OCTAVES 5
#endif
#define TF_CLOUD_WRAP_F 128.0

// Периодный хеш: mod решётки делает шум TF_CLOUD_WRAP-периодичным — дрейф
// ветра заворачивается без шва, а координаты хеша остаются малыми (точность fp32).
float tfClHash21( vec2 p ) {
	p = mod( p, TF_CLOUD_WRAP_F );
	p = fract( p * vec2( 123.34, 456.21 ) );
	p += dot( p, p + 34.56 );
	return fract( p.x * p.y );
}
float tfClNoise( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	float a = tfClHash21( i );
	float b = tfClHash21( i + vec2( 1.0, 0.0 ) );
	float c = tfClHash21( i + vec2( 0.0, 1.0 ) );
	float d = tfClHash21( i + vec2( 1.0, 1.0 ) );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
// 2 октавы — поле искажения и «освещённый» сэмпл (дешёвые проходы)
float tfClFbm2( vec2 p ) {
	return tfClNoise( p ) * 0.65 + tfClNoise( p * 2.0 + vec2( 13.7, 7.3 ) ) * 0.35;
}
// 5 октав (define) — основная плотность. Множитель частоты ЦЕЛЫЙ (×2):
// период суммы остаётся TF_CLOUD_WRAP_F.
float tfClFbm( vec2 p ) {
	float s = 0.0, a = 0.5, n = 0.0;
	for ( int i = 0; i < TF_CLOUD_OCTAVES; i ++ ) {
		s += a * tfClNoise( p );
		n += a;
		p = p * 2.0 + vec2( 17.1, 9.2 );
		a *= 0.5;
	}
	return s / n;
}

// Маска плотности листа в точке sheet (проекция dir.xz/max(up,..)·height).
// cloudParams = (coverage, softness, opacity, scale),
// cloudParams2 = (height, warp, lightStep, rim). qwOut/tOut — искажённая
// точка поля и порог покрытия: нужны вызывающему для сэмпла толщины к солнцу.
float tfCloudDensity( vec2 sheet, vec2 windOff, vec4 cloudParams, vec4 cloudParams2,
	out vec2 qwOut, out float tOut ) {
	vec2 q = sheet * cloudParams.w;
#ifdef TF_CLOUD_STREAKS
	// Изгиб в исходных координатах разбивает прямые полосы. Ветер добавляется
	// ПОСЛЕ анизотропии: wrap 128 сохраняет периодичность при любом stretch.
	float bend = ( tfClFbm2( q * 0.35 + windOff ) - 0.5 ) * cloudParams2.y;
	q += vec2( -uCloudStretch.w, uCloudStretch.z ) * bend;
	q = tfCloudDomain( q );
#endif
	q += windOff;
	vec2 wvec = vec2( tfClFbm2( q ), tfClFbm2( q + vec2( 5.2, 1.3 ) ) ) - 0.5;
	vec2 qw = q + wvec * cloudParams2.y;
	float base = tfClFbm( qw );
	// Низкочастотные массы создают большие облака и совершенно чистые окна.
	// Ветер прибавляется после масштаба: wrap=128 остаётся бесшовным.
	float blur = uCloudStructure.w * smoothstep( 2.0, 14.0, length( sheet ) );
	if ( uCloudStructure.x > 0.0 ) {
		float mass = tfClFbm2( ( q - windOff ) * uCloudStructure.y + windOff + vec2( 28.3, 9.1 ) );
		base = mix( base, base * 0.4 + mass * 0.6, uCloudStructure.x );
		base += ( mass - 0.5 ) * uCloudStructure.x * 0.35;
	}
	base += ( tfClFbm2( qw * 4.0 ) - 0.5 ) * uCloudStructure.z * 0.12 * ( 1.0 - blur );
	base = mix( base, tfClFbm2( qw ), blur * 0.8 );
	// покрытие → порог: cov=0 → t=0.86 (почти нет облаков), cov=1 → t=0.14 (сплошняк)
	float cov = clamp( cloudParams.x, 0.0, 1.0 );
	float t = mix( 0.86, 0.14, cov );
	float mask = smoothstep( t, t + max( cloudParams.y + blur * 0.25, 0.02 ), base );
	mask *= smoothstep( 0.0, 0.08, cov );
	mask = mix( mask, 1.0, max( uCloudCover.x, smoothstep( 0.94, 1.0, cov ) ) );
	qwOut = qw;
	tOut = t;
	return mask;
}
`;

const TF_CLOUD_FRAG = `
varying vec3 vTfCloudDir;

uniform float uTime;
uniform vec4 uCloudFade;      // (дист-fade start, end, горизонт-soft, усиление молнии)
uniform vec3 uCloudBright;
uniform vec3 uCloudDark;
uniform float uDarken;        // затемнение в осадки (погода)
// --- контракт SunCycle (обычно общие {value}-объекты с SkyDome) ---
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform float uNightFactor;
uniform float uNightDarkness;
// --- контракт FogManager ---
uniform float uSkyFogAmt;
uniform vec3 tfFogColor;
// --- контракт WeatherManager ---
uniform float uFlash;
uniform vec3 uFlashColor;
// --- живое направление солнца ---
uniform vec3 uSunDir;

${TF_CLOUD_DENSITY_GLSL}

void main() {
	vec3 dir = normalize( vTfCloudDir );
	float up = dir.y;
	// Полоса гашения у горизонта начинается ТОЧНО с clamp знаменателя проекции:
	// в «мёртвой» зоне (up < uCloudFade.z) лист перестаёт отвечать на up —
	// зона отбрасывается целиком, вертикальных «размазов» у горизонта нет
	float hFade = smoothstep( uCloudFade.z, uCloudFade.z * 3.0 + 0.02, up );
	hFade = mix( hFade, smoothstep( -0.04, 0.025, up ), uCloudCover.x );
	if ( hFade <= 0.003 ) discard;
	vec2 sheet = dir.xz / max( up, uCloudFade.z ) * uCloudParams2.x;
	if ( uCloudLayer.x > 0.0 ) {
		// Пересечение луча камеры с горизонтальным слоем в мировых координатах.
		// Следование сферы за камерой больше не убирает параллакс облаков.
		float altitude = max( 20.0, uCloudLayer.x - cameraPosition.y );
		sheet = ( cameraPosition.xz + dir.xz / max( up, uCloudFade.z ) * altitude ) * 0.001 * uCloudParams2.x;
	}
	float pd = length( sheet );
	float dFade = 1.0 - smoothstep( uCloudFade.x, uCloudFade.y, pd );
	dFade = mix( dFade, 1.0, uCloudCover.x );
	if ( dFade <= 0.003 ) discard;

	// --- плотность: 5-октавный FBM с доменным искажением (TF_CLOUD_DENSITY_GLSL) ---
	vec2 qw;
	float t;
	float mask = tfCloudDensity( sheet, uWindOff, uCloudParams, uCloudParams2, qw, t );
	// Оптическая толщина делает плотные низкие слои объёмнее тонких верхних.
	mask = mix( mask, 1.0 - exp( -mask * 5.0 ), uCloudLayer.y );
	mask = mix( mask, 1.0, uCloudCover.x );
	if ( mask <= 0.004 ) discard;

	// --- освещение ---
	vec3 sunDir = normalize( uSunDir );
	float sunUp = smoothstep( -0.1, 0.14, sunDir.y );
	float sunAmt = max( dot( dir, sunDir ), 0.0 );
	// сэмпл плотности со сдвигом к солнцу → толщина (низкое солнце = длиннее путь)
	// сэмпл ТОГО ЖЕ поля плотности со сдвигом к солнцу → толщина: если по
	// лучу к солнцу облако ещё плотное (lit выше порога) — мы в толще (темно);
	// на освещённой кромке lit падает ниже порога — край просвечивает
	// («серебряная кайма»), на теневой кромке — темно (физично).
	// Длина шага ОГРАНИЧЕНА (×1.5): у низкого солнца неограниченный шаг
	// ушёл бы за длину корреляции поля — толщина выродилась бы в шум
	float sunLen = min( 1.5, 1.0 / max( abs( sunDir.y ), 0.25 ) );
	vec2 sunOff = normalize( sunDir.xz + vec2( 1e-5 ) ) * ( uCloudParams2.z * sunLen );
#ifdef TF_CLOUD_STREAKS
	sunOff = tfCloudDomain( sunOff );
#endif
	float lit = tfClFbm( qw + sunOff );
	// ×0.8 — толщина не достигает 1: множественное рассеяние оставляет
	// свету путь даже в ядре (иначе полдень давал бы «синие пятна»)
	float thick = smoothstep( t, t + max( uCloudParams.y, 0.02 ), lit ) * 0.8;
	thick = max( thick, mask * uCloudLayer.y * 0.9 );
	float thin = 1.0 - thick;                       // 1 = тонкий освещённый край
	// ambient из живой палитры неба; skyLight — свет НЕБА: в сумерках его много
	// (горизонт сияет закатом), ночью — минимум; день/ночь — автоматически
	float skyLight = 0.12 + 0.88 * smoothstep( -0.18, 0.3, sunDir.y );
	vec3 ambient = mix( uHorizon * 0.55 + uZenith * 0.22, uHorizon * 0.9 + uZenith * 0.55, thin );
	ambient *= skyLight * uDarken;
	ambient += vec3( 0.045 ) * skyLight * uDarken;   // низ: тени не «в чёрное»
	// ночь: облака холоднеют и ловят слабый лунный ambient зенита
	ambient = mix( ambient, ambient * vec3( 0.75, 0.82, 1.0 ) + uZenith * 0.02,
		clamp( uNightFactor, 0.0, 1.0 ) * 0.6 );
	// прямое солнце: просвет тонких краёв + «серебряная кайма» против солнца
	float iSun = clamp( uSunIntensity, 0.0, 4.0 );
	// 0.25 — пол множественного рассеяния: ядро не проваливается в черноту;
	// uDarken — в осадки свет НЕ доходит до вершин: direct и кайма гаснут тоже
	vec3 direct = uSunColor * ( iSun * 0.34 ) * ( 0.25 + 0.75 * pow( thin, 1.35 ) ) * ( 0.3 + 0.7 * sunUp ) * uDarken;
	float silver = pow( sunAmt, 7.0 ) * uCloudParams2.w * thin * sunUp *
		clamp( iSun * 0.4, 0.0, 1.2 ) * ( 0.35 + 0.65 * uDarken );
	vec3 cCol = mix( uCloudDark * ambient, uCloudBright * ( ambient + direct ), smoothstep( 0.1, 0.75, thin ) );
	cCol += uSunColor * silver;
	// сумеречная кайма: низкое солнце красит тонкие края тёплым
	// (sunsetFactor — та же формула, что в SunCycle._compute и SkyDome)
	float ssC = ( sunDir.y - 0.03 ) / 0.11;
	float sunsetC = exp( - ssC * ssC );
	cCol += uSunColor * ( sunsetC * pow( sunAmt, 3.0 ) * 0.4 * thin );
	// воздушная перспектива: дальние облака растворяются в небе — иначе
	// спрессованная у горизонта полоса читается чёрными «обрывками»
	vec3 bg = mix( uHorizon, uZenith, smoothstep( -0.05, 0.55, up ) );
	float aerial = smoothstep( uCloudFade.x * 0.45, uCloudFade.y, pd ) * 0.9;
	cCol = mix( cCol, bg * ( 0.55 + 0.45 * skyLight ), aerial );

	// --- молния: ядро/низ вспыхивает сильнее краёв (общий uFlash с куполом) ---
	cCol *= mix( vec3( 1.0 ), vec3( 0.08, 0.12, 0.2 ), uNightDarkness );
	vec3 canopyColor = mix( vec3( 0.23, 0.27, 0.32 ), vec3( 0.46, 0.49, 0.53 ), uCloudCover.z );
	float billow = tfClFbm2( ( qw - uWindOff ) * 0.35 + uWindOff );
	float layerShade = mix( 0.35, 1.2, smoothstep( 0.28, 0.72, billow ) );
	canopyColor *= layerShade;
	canopyColor = mix( canopyColor, vec3( 0.035, 0.045, 0.06 ) * layerShade, uCloudCover.y );
	canopyColor *= mix( 1.0, 0.04, uNightDarkness );
	cCol = mix( cCol, canopyColor, uCloudCover.x );
	float horizonMist = uCloudStructure.w * ( 1.0 - smoothstep( 0.015, 0.25, up ) );
	cCol = mix( cCol, bg, horizonMist * 0.8 );
	float amt = clamp( uSkyFogAmt, 0.0, 1.0 );
	float fl = uFlash * ( 1.0 - amt * 0.4 ) * uCloudFade.w;
	if ( fl > 0.001 ) cCol += uFlashColor * ( fl * ( 0.9 + 0.7 * thick ) );

	// --- вывод: та же конвенция, что SkyDome/WaterSurface ---
	float alpha = clamp( mask * mix( uCloudParams.z, 1.0, uCloudCover.x ) * hFade * dFade, 0.0, 1.0 );
	gl_FragColor = vec4( cCol, alpha );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	// S1: скай-туман растворяет облака (dense → цвет = цвет тумана = цвет неба)
	float cFog = clamp( amt * 1.15 + pow( amt, 4.0 ), 0.0, 1.0 );
	cFog *= mix( 1.0, 0.25 + 0.75 * ( 1.0 - smoothstep( 0.0, 0.2, up ) ), uCloudCover.y );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, tfFogColor, cFog );
}
`;

/**
 * Блок uniforms теней облаков (шаг 4.4 читает их на террейне). Подключается
 * в фрагмент только при castShadows.enabled — при off шейдер не меняется.
 */
const TF_CLOUD_SHADOW_GLSL = `#ifdef TF_CLOUD_SHADOWS
uniform vec3 uCloudShadowDir;       // направление света для теней облаков
uniform float uCloudShadowStrength; // сила затенения (0..1)
uniform float uCloudShadowScale;    // масштаб проекции листа на землю
#endif

`;

// Вариант фрагмента для enabled: тот же TF_CLOUD_FRAG + блок перед main().
const TF_CLOUD_FRAG_SHADOWS = TF_CLOUD_FRAG.replace(
	'void main() {', TF_CLOUD_SHADOW_GLSL + 'void main() {');

const _clCamPos = new Vector3();

// Один mesh из гранёных эллипсоидов; центры и ранг покрытия общие для всех
// вершин облака. Ветер переносит целые облака, не деформируя их грани.
function createLowPolyCloudGeometry(radius, options) {
	const count = Math.floor(tfSkyNumber(options.count, 48, 0, 512));
	const size = tfSkyNumber(options.size, 0.055, 0.005, 0.15) * radius;
	const altitude = tfSkyNumber(options.altitude, 0.22, 0.08, 0.5) * radius;
	const random = createPRNG(tfSkyNumber(options.seed, 1, 0, 0xffffffff));
	const base = new THREE.IcosahedronGeometry(1, 1);
	const vertices = base.attributes.position;
	const positions = [], centers = [], ranks = [];
	for (let i = 0; i < count; i++) {
		const cx = (random() * 2 - 1) * radius * 0.62;
		const cz = (random() * 2 - 1) * radius * 0.62;
		const cy = altitude * (0.85 + random() * 0.3);
		const scale = size * (0.65 + random() * 0.7);
		const rank = (i + 0.5) / Math.max(1, count);
		const angle = random() * Math.PI * 2, cos = Math.cos(angle), sin = Math.sin(angle);
		const lobes = 8 + Math.floor(random() * 7);
		const width = 0.85 + random() * 0.75;
		const depth = 0.7 + random() * 0.65;
		const height = 0.75 + random() * 0.6;
		for (let lobe = 0; lobe < lobes; lobe++) {
			// Плотное ядро и комки вокруг него образуют объём, а не цепочку.
			const phi = random() * Math.PI * 2;
			const dist = lobe === 0 ? 0 : Math.sqrt(random()) * 0.8;
			const x = Math.cos(phi) * dist * scale * width;
			const z = Math.sin(phi) * dist * scale * depth;
			const y = ((random() - 0.35) * 0.65 + (lobe === 0 ? 0.18 : 0)) * scale * height;
			const s = (lobe === 0 ? 0.68 : 0.35 + random() * 0.32) * scale;
			const sy = 0.8 + random() * 0.55;
			for (let j = 0; j < vertices.count; j++) {
				const px = x + vertices.getX(j) * s;
				const pz = z + vertices.getZ(j) * s;
				positions.push(px * cos - pz * sin, y + vertices.getY(j) * s * sy, px * sin + pz * cos);
				centers.push(cx, cy, cz);
				ranks.push(rank);
			}
		}
	}
	base.dispose();
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
	geometry.setAttribute('tfCloudCenter', new BufferAttribute(new Float32Array(centers), 3));
	geometry.setAttribute('tfCloudRank', new BufferAttribute(new Float32Array(ranks), 1));
	geometry.computeVertexNormals();
	return geometry;
}

const TF_LOW_POLY_CLOUD_VERT = `
attribute vec3 tfCloudCenter;
attribute float tfCloudRank;
uniform vec2 uWindOff;
uniform vec4 uCloudParams;
uniform float uLowPolyRadius;
varying vec3 vTfCloudDir;
varying vec3 vTfCloudNormal;
varying float vTfCloudFade;
void main() {
	float span = uLowPolyRadius * 1.24;
	vec3 center = tfCloudCenter;
	center.xz = mod( center.xz + uWindOff / 128.0 * span + span * 0.5, span ) - span * 0.5;
	float growth = smoothstep( tfCloudRank * 0.9, tfCloudRank * 0.9 + 0.1, uCloudParams.x );
	vec4 wp = modelMatrix * vec4( center + position * growth, 1.0 );
	vTfCloudDir = wp.xyz - cameraPosition;
	vTfCloudNormal = normalize( mat3( modelMatrix ) * normal );
	// Исчезновение до края периодической области скрывает перенос облака.
	vTfCloudFade = ( 1.0 - smoothstep( 0.48, 0.6, length( center.xz ) / uLowPolyRadius ) ) * growth;
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const TF_LOW_POLY_CLOUD_FRAG = `
varying vec3 vTfCloudDir;
varying vec3 vTfCloudNormal;
varying float vTfCloudFade;
uniform vec4 uCloudParams;
uniform vec3 uCloudCover;
uniform vec4 uCloudFade;
uniform vec3 uCloudBright;
uniform vec3 uCloudDark;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform float uNightFactor;
uniform float uNightDarkness;
uniform float uDarken;
uniform float uSkyFogAmt;
uniform vec3 tfFogColor;
uniform float uFlash;
uniform vec3 uFlashColor;
void main() {
	vec3 dir = normalize( vTfCloudDir );
	float up = dir.y;
	float alpha = clamp( uCloudParams.z * vTfCloudFade * ( 1.0 - uCloudCover.x ), 0.0, 1.0 );
	float dither = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
	if ( alpha <= dither ) discard;
	vec3 cloudNormal = normalize( vTfCloudNormal );
	float thin = max( dot( cloudNormal, normalize( uSunDir ) ), 0.0 );
	float fill = 0.65 + 0.55 * max( dot( cloudNormal, normalize( vec3( -0.45, -0.35, 0.82 ) ) ), 0.0 );
	float daylight = 1.0 - clamp( uNightFactor, 0.0, 1.0 );
	vec3 ambient = ( uHorizon * 0.55 + uZenith * 0.25 + vec3( 0.12 ) ) * ( 0.15 + 0.85 * daylight );
	vec3 direct = uSunColor * clamp( uSunIntensity, 0.0, 4.0 ) * thin * 0.35;
	vec3 cCol = mix( uCloudDark, uCloudBright, 0.35 + thin * 0.65 ) * ( ambient * fill + direct ) * uDarken;
	cCol *= mix( vec3( 1.0 ), vec3( 0.08, 0.12, 0.2 ), uNightDarkness );
	float amt = clamp( uSkyFogAmt, 0.0, 1.0 );
	// --- молния: ядро/низ
	cCol += uFlashColor * uFlash * uCloudFade.w;
	gl_FragColor = vec4( cCol, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	float cFog = clamp( amt * 1.15 + pow( amt, 4.0 ), 0.0, 1.0 );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, tfFogColor, cFog );
}
`;

const CloudLayer = class extends Mesh {
	/**
	 * @param {object} [options]
	 * @param {'procedural'|'lowpoly'} [options.style='procedural'] вид облаков.
	 * @param {object} [options.lowpoly] `{count=48, seed=1, size=0.055,
	 *   altitude=0.22}` — число облаков, seed, размер и высота в долях radius.
	 *   Lowpoly использует coverage/opacity/ветер/палитру/погоду; шумовые
	 *   параметры, streaks и процедурные тени castShadows не применяются.
	 * @param {number} [options.radius=2364] радиус сферы (≈ 0.985·радиус купола).
	 * @param {number} [options.segments=32] тесселяция.
	 * @param {number} [options.coverage=0.42] базовое покрытие 0..1 (погода
	 *   добавляет сверху: дождь +0.42, гроза +0.64, снег +0.30).
	 * @param {number} [options.softness=0.24] мягкость края (порог smoothstep).
	 * @param {number} [options.opacity=0.92] общая непрозрачность (lowpoly: 1).
	 * @param {number} [options.scale=0.9] пространственная частота шума
	 *   (больше = мельче облака).
	 * @param {number} [options.height=1] высота «облачного листа» (угловая
	 *   проекция: меньше = облака «выше» и мельче у зенита).
	 * @param {number} [options.warp=0.65] сила доменного искажения.
	 * @param {number} [options.lightStep=0.4] шаг сэмпла к солнцу (толщина).
	 * @param {number} [options.silver=0.55] сила «серебряной каймы».
	 * @param {number} [options.fadeStart=7] дистанционный fade листа (начало).
	 * @param {number} [options.fadeEnd=18] дистанционный fade листа (конец).
	 * @param {number} [options.horizonSoft=0.05] начало полосы гашения у
	 *   горизонта; оно же — clamp знаменателя проекции листа (полоса тянется
	 *   до horizonSoft·3 + 0.02).
	 * @param {number} [options.flashBoost=1.7] усиление подсветки молнией.
	 * @param {number} [options.brightness=1.3] HDR-яркость освещённых облаков
	 *   (>1 — bloom/god-rays подхватывают яркие кромки).
	 * @param {THREE.ColorRepresentation} [options.colorBright=0xf4f7fb]
	 * @param {THREE.ColorRepresentation} [options.colorDark=0x8b98ac]
	 * @param {number} [options.windSpeed=2.4] дрейф без погоды (м/с).
	 * @param {number} [options.windAngle=0.6] направление дрейфа без погоды (рад).
	 * @param {number} [options.windFactor=0.02] шумовых единиц/с на м/с ветра.
	 * @param {number} [options.altitude=0] высота облачного слоя, м; 0 — прежняя угловая проекция.
	 * @param {number} [options.thickness=0] оптическая толщина слоя 0..1.
	 * @param {number} [options.windMultiplier=1] множитель ветра, включая погоду.
	 * @param {number} [options.windDirectionOffset=0] отклонение ветра слоя, радианы.
	 * @param {number} [options.seed] независимый начальный сдвиг облачного поля.
	 * @param {number} [options.coverageResponse=4.5] время сглаживания покрытия (с).
	 * @param {number} [options.octaves=5] октавы основного FBM (define —
	 *   смена значения вызывает рекомпиляцию программы).
	 * @param {object} [options.streaks] `{enabled=false, stretch=8, detail=3,
	 *   angle=0}` — анизотропия облаков (угол в радианах). Тени террейна
	 *   через cloudLayer используют тот же домен и живые uniforms.
	 * @param {object} [options.sunset] независимая сумеречная палитра — как
	 *   SkyDome.sunset. attachTo(sky) наследует палитру активного заката неба.
	 * @param {object|boolean} [options.castShadows] тени облаков (по умолчанию
	 *   выключены). Объект: `{ enabled=false, strength=0.35, scale=1 }` —
	 *   сила затенения и масштаб проекции листа. При enabled материал получает
	 *   define TF_CLOUD_SHADOWS и uniforms uCloudShadowDir /
	 *   uCloudShadowStrength / uCloudShadowScale (направление света, сила,
	 *   масштаб); сэмплирование теней на террейне выполняет шаг 4.4 — сами
	 *   облака рисуются как раньше.
	 * @param {number} [options.renderOrder=-5] порядок в transparent-очереди:
	 *   облака ДО воды (-1) и погодных полей (0) — дождь/снег видны на их фоне.
	 * @param {object|null} [options.follow] камера (автономный режим).
	 * @param {boolean} [options.autoScale=true] масштабировать под camera.far.
	 * @param {SunCycle|null} [options.sunCycle] bindSunCycle сразу (автономно).
	 * @param {WeatherManager|null} [options.weather] bindWeather сразу.
	 */
	constructor(options = {}) {
		const radius = options.radius !== undefined ? options.radius : 2364;
		const lowpoly = options.style === 'lowpoly';
		const segments = Math.max(8, options.segments !== undefined ? options.segments : 32);
		const geometry = lowpoly ? createLowPolyCloudGeometry(radius, options.lowpoly || {})
			: new THREE.SphereGeometry(radius, segments, Math.max(6, segments >> 1));
		const octaves = Math.min(8, Math.max(1, options.octaves !== undefined ? options.octaves | 0 : 5));
		const streaks = !lowpoly && options.streaks !== undefined && options.streaks !== null && options.streaks.enabled === true
			? options.streaks : null;
		const sunsetUniforms = createSunsetUniforms(options.sunset);
		const shadowOpts = options.castShadows;
		let castShadows = shadowOpts === true;
		let shadowStrength = 0.35;
		let shadowScale = 1;
		if (shadowOpts !== undefined && shadowOpts !== null && shadowOpts !== false && shadowOpts !== true) {
			if (typeof shadowOpts !== 'object') {
				console.warn('ThreeForge: CloudLayer — options.castShadows ожидает объект '
					+ '{ enabled, strength, scale } или boolean; тени выключены');
			} else {
				castShadows = shadowOpts.enabled === true;
				if (Number.isFinite(shadowOpts.strength)) shadowStrength = shadowOpts.strength;
				if (Number.isFinite(shadowOpts.scale) && shadowOpts.scale > 0) shadowScale = shadowOpts.scale;
			}
		}
		if (lowpoly) castShadows = false;
		const uniforms = {
			uTime: { value: 0 },
			uWindOff: { value: new Vector2(0, 0) },
			uCloudStructure: { value: new Vector4(0, 0.25, 0, 0) },
			uCloudCover: { value: new Vector3() },
			uCloudLayer: { value: new Vector2() },
			uCloudParams: { value: new Vector4(
				options.coverage !== undefined ? options.coverage : 0.42,
				options.softness !== undefined ? options.softness : 0.24,
				options.opacity !== undefined ? options.opacity : lowpoly ? 1 : 0.92,
				options.scale !== undefined ? options.scale : 0.9) },
			uCloudParams2: { value: new Vector4(
				options.height !== undefined ? options.height : 1,
				options.warp !== undefined ? options.warp : 0.65,
				options.lightStep !== undefined ? options.lightStep : 0.4,
				options.silver !== undefined ? options.silver : 0.55) },
			uCloudFade: { value: new Vector4(
				options.fadeStart !== undefined ? options.fadeStart : 7,
				options.fadeEnd !== undefined ? options.fadeEnd : 18,
				options.horizonSoft !== undefined ? options.horizonSoft : 0.05,
				options.flashBoost !== undefined ? options.flashBoost : 1.7) },
			uCloudBright: { value: new Color(options.colorBright !== undefined ? options.colorBright : 0xf4f7fb)
				.multiplyScalar(options.brightness !== undefined ? options.brightness : 1.3) },
			uCloudDark: { value: new Color(options.colorDark !== undefined ? options.colorDark : 0x8b98ac) },
			uDarken: { value: 1 },
			uZenith: { value: new Color(0x3f6fb5) },
			uHorizon: { value: new Color(0x9fc0dd) },
			uSunColor: { value: new Color(0xfff4e2) },
			uSunIntensity: { value: 3.3 },
			uNightFactor: { value: 0 },
			uNightDarkness: { value: 0 },
			uSkyFogAmt: { value: 0 },
			tfFogColor: { value: new Color(0.62, 0.75, 0.87) },
			uFlash: { value: 0 },
			uFlashColor: { value: new Color(options.flashColor !== undefined ? options.flashColor : 0xdfe9ff) },
			uSunDir: { value: new Vector3(0, 1, 0) }
		};
		const defines = { TF_CLOUD_OCTAVES: String(octaves) };
		if (lowpoly) uniforms.uLowPolyRadius = { value: radius };
		if (streaks !== null) {
			const angle = tfSkyNumber(streaks.angle, 0, -Math.PI * 2, Math.PI * 2);
			uniforms.uCloudStretch = { value: new Vector4(
				1 / tfSkyNumber(streaks.stretch, 8, 1, 100), tfSkyNumber(streaks.detail, 3, 0.1, 32),
				Math.cos(angle), Math.sin(angle)) };
			defines.TF_CLOUD_STREAKS = '1';
		}
		if (sunsetUniforms !== null) {
			Object.assign(uniforms, sunsetUniforms);
			defines.TF_SUNSET = '1';
		}
		if (castShadows === true) {
			// Uniforms только при enabled: при off шейдер/набор uniforms нейтральны.
			uniforms.uCloudShadowDir = { value: new Vector3(0, 1, 0) };
			uniforms.uCloudShadowStrength = { value: shadowStrength };
			uniforms.uCloudShadowScale = { value: shadowScale };
			defines.TF_CLOUD_SHADOWS = '1';
		}
		const cloudBaseFragment = lowpoly ? TF_LOW_POLY_CLOUD_FRAG
			: castShadows === true ? TF_CLOUD_FRAG_SHADOWS : TF_CLOUD_FRAG;
		let fragmentShader = cloudBaseFragment;
		if (sunsetUniforms !== null) fragmentShader = buildSunsetFragment(fragmentShader, true);
		const material = new ShaderMaterial({
			defines,
			uniforms,
			vertexShader: lowpoly ? TF_LOW_POLY_CLOUD_VERT : TF_CLOUD_VERT,
			fragmentShader,
			side: lowpoly ? THREE.FrontSide : THREE.BackSide,
			transparent: true,
			depthWrite: lowpoly,
			depthTest: true,
			fog: false
		});
		material.name = 'tfCloudMaterial';
		super(geometry, material);
		this.name = 'tfCloudLayer';
		this.renderOrder = options.renderOrder !== undefined ? options.renderOrder : -5;
		this.frustumCulled = false;

		this.radius = radius;
		this.style = lowpoly ? 'lowpoly' : 'procedural';
		this.uniforms = uniforms;
		this.octaves = octaves;
		this.sunsetEnabled = sunsetUniforms !== null;
		this.castShadows = castShadows;
		this._ownSunsetUniforms = sunsetUniforms;
		this._cloudBaseFragment = cloudBaseFragment;
		this.shadowStrength = shadowStrength;
		this.shadowScale = shadowScale;
		this.baseCoverage = Math.min(1, Math.max(0, options.coverage !== undefined ? options.coverage : 0.42));
		this.coverage = this.baseCoverage;
		this.windSpeed = options.windSpeed !== undefined ? options.windSpeed : 2.4;
		this.windAngle = options.windAngle !== undefined ? options.windAngle : 0.6;
		this.windFactor = options.windFactor !== undefined ? options.windFactor : 0.02;
		this.coverageResponse = options.coverageResponse !== undefined ? options.coverageResponse : 4.5;
		this.brightness = options.brightness !== undefined ? options.brightness : 1.3;
		this._brightColor = new Color(options.colorBright !== undefined ? options.colorBright : 0xf4f7fb);
		this.weatherInfluence = 1;
		this.windMultiplier = 1;
		this.windDirectionOffset = 0;
		this.overcast = 0;
		this._storm = 0;
		this._snowCover = 0;
		this._weatherCanopy = null;
		this._canopySunset = false;
		this.configure(options);
		this.timeScale = options.timeScale !== undefined ? options.timeScale : 1;
		this.follow = options.follow !== undefined ? options.follow : null;
		this.autoScale = options.autoScale !== false;

		this.time = 0;
		const cloudRandom = Number.isFinite(options.seed) ? createPRNG(options.seed) : null;
		this._windX = cloudRandom !== null ? cloudRandom() * TF_CLOUD_WRAP : 0;
		this._windY = cloudRandom !== null ? cloudRandom() * TF_CLOUD_WRAP : 0;
		this.uniforms.uWindOff.value.set(this._windX, this._windY);
		this._darken = 1;
		this._weather = null;
		this._sunCycle = null;
		this._fog = null;
		this._fogPrev = null;
		this._weatherU = null;
		this._weatherUPrev = null;
		this._attached = null;
		this._ownsTime = true;
		this._neutralFogColor = uniforms.tfFogColor.value;

		if (options.sunCycle !== undefined && options.sunCycle !== null) this.bindSunCycle(options.sunCycle);
		if (options.fog !== undefined && options.fog !== null) this.bindFog(options.fog);
		if (options.weather !== undefined && options.weather !== null) this.bindWeather(options.weather);
	}

	/**
	 * Разделить униформы с куполом: ОБЪЕКТЫ {value} из sky.uniforms подставляются
	 * в материал облаков — одна запись SunCycle/FogManager/WeatherManager видна
	 * обоим материалам (тот же приём, что у FogManager/частиц). uTime — общий:
	 * облака перестают тикать сами (иначе двойной ход времени).
	 */
	shareSkyUniforms(sky) {
		if (sky === undefined || sky === null || sky.uniforms === undefined) {
			console.warn('ThreeForge: CloudLayer.shareSkyUniforms — нужен SkyDome (или объект с .uniforms)');
			return this;
		}
		const S = sky.uniforms, U = this.uniforms;
		const keys = [
			'uZenith', 'uHorizon', 'uSunColor', 'uSunIntensity', 'uNightFactor', 'uNightDarkness',
			'uSunDir', 'uSkyFogAmt', 'tfFogColor', 'uFlash', 'uFlashColor', 'uTime'
		];
		for (let i = 0; i < keys.length; i++) {
			const k = keys[i];
			if (S[k] !== undefined && U[k] !== undefined) U[k] = S[k];
		}
		if (sky.sunsetEnabled === true) {
			if (!this.sunsetEnabled) {
				this.material.fragmentShader = buildSunsetFragment(this.material.fragmentShader, true);
				this.material.defines.TF_SUNSET = '1';
				this.material.needsUpdate = true;
				this.sunsetEnabled = true;
			}
			for (const key of ['uSunsetHorizon', 'uSunsetBand', 'uSunsetZenith', 'uSunsetShape', 'uSunsetRange', 'uSunsetDirectionality', 'uSunsetCloudLight']) U[key] = S[key];
		} else if (this._ownSunsetUniforms !== null) {
			Object.assign(U, this._ownSunsetUniforms);
		} else if (this.sunsetEnabled) {
			this.material.fragmentShader = this._cloudBaseFragment;
			delete this.material.defines.TF_SUNSET;
			for (const key of ['uSunsetHorizon', 'uSunsetBand', 'uSunsetZenith', 'uSunsetShape', 'uSunsetRange', 'uSunsetDirectionality', 'uSunsetCloudLight']) delete U[key];
			this.sunsetEnabled = false;
			this.material.needsUpdate = true;
		}
		this._ownsTime = false;
		if (this._weatherCanopy !== null) this._syncWeatherCanopy();
		return this;
	}

	/**
	 * Присоединить к куполу (делает createSkySystem): shareSkyUniforms +
	 * sky.add(this) — follow/scale наследуются от купола (FogManager двигает
	 * и масштабирует обоих одной записью).
	 */
	attachTo(skyDome) {
		if (skyDome === undefined || skyDome === null) return this;
		this.shareSkyUniforms(skyDome);
		skyDome.add(this);
		this._attached = skyDome;
		this.follow = null;
		return this;
	}

	/**
	 * Автономная привязка SunCycle (когда купола нет): те же ЖИВЫЕ объекты,
	 * что у SkyDome.bindSunCycle. cycle.skyUniforms занимается ТОЛЬКО если
	 * свободен (иначе фасад уже привязал купол — конфликт записей не нужен).
	 */
	bindSunCycle(cycle) {
		if (cycle === undefined || cycle === null) return this;
		const U = this.uniforms;
		if (cycle.sunDirection !== undefined && cycle.sunDirection !== null) U.uSunDir.value = cycle.sunDirection;
		if (cycle.zenithColor !== undefined && cycle.zenithColor !== null) U.uZenith.value = cycle.zenithColor;
		if (cycle.horizonColor !== undefined && cycle.horizonColor !== null) U.uHorizon.value = cycle.horizonColor;
		if (cycle.sunColor !== undefined && cycle.sunColor !== null) U.uSunColor.value = cycle.sunColor;
		U.uSunIntensity.value = Number.isFinite(cycle.sunIntensity) ? cycle.sunIntensity : 0;
		U.uNightFactor.value = Number.isFinite(cycle.nightFactor) ? cycle.nightFactor : 0;
		U.uNightDarkness.value = cycle.nightDarkness || 0;
		if (cycle.skyUniforms === null || cycle.skyUniforms === undefined) cycle.skyUniforms = this.uniforms;
		this._sunCycle = cycle;
		return this;
	}

	unbindSunCycle() {
		const c = this._sunCycle;
		if (c !== null && c !== undefined && c.skyUniforms === this.uniforms) c.skyUniforms = null;
		this._sunCycle = null;
		return this;
	}

	/**
	 * Автономная привязка FogManager (когда купола нет): fog.sky = облака
	 * (follow + scale 0.98·far из _commit), fog.skyRadius, fog.skyUniforms
	 * (uSkyFogAmt), tfFogColor.value → живой Color менеджера.
	 */
	bindFog(fog) {
		if (fog === undefined || fog === null) return this;
		if (fog.uniforms === undefined) {
			console.warn('ThreeForge: CloudLayer.bindFog — нужен FogManager (или объект с .uniforms); облака останутся без скай-тумана');
			return this;
		}
		if (this._fog === null) {
			this._fogPrev = { sky: fog.sky, skyRadius: fog.skyRadius, skyUniforms: fog.skyUniforms };
		}
		this._fog = fog;
		fog.sky = this;
		fog.skyRadius = this.radius;
		fog.skyUniforms = this.uniforms;
		this.uniforms.tfFogColor.value = fog.uniforms.tfFogColor.value;
		return this;
	}

	unbindFog() {
		const fog = this._fog;
		if (fog === null) return this;
		if (fog.sky === this && this._fogPrev !== null) {
			fog.sky = this._fogPrev.sky;
			fog.skyRadius = this._fogPrev.skyRadius;
			if (fog.skyUniforms === this.uniforms) fog.skyUniforms = this._fogPrev.skyUniforms;
		} else if (fog.skyUniforms === this.uniforms) {
			fog.skyUniforms = this._fogPrev !== null ? this._fogPrev.skyUniforms : null;
		}
		this._fog = null;
		this._fogPrev = null;
		this.uniforms.tfFogColor.value = this._neutralFogColor;
		return this;
	}

	/**
	 * Автономный контракт uFlash (когда купола нет): weather.skyUniforms =
	 * uniforms облаков — WeatherManager._updateLightning пишет молнии сюда.
	 */
	bindWeatherUniforms(weather) {
		if (weather === undefined || weather === null) return this;
		if (this._weatherU === null) {
			this._weatherUPrev = weather.skyUniforms !== undefined ? weather.skyUniforms : null;
		}
		this._weatherU = weather;
		weather.skyUniforms = this.uniforms;
		return this;
	}

	unbindWeatherUniforms() {
		const w = this._weatherU;
		if (w !== null && w !== undefined && w.skyUniforms === this.uniforms) {
			w.skyUniforms = this._weatherUPrev;
		}
		this._weatherU = null;
		this._weatherUPrev = null;
		return this;
	}

	/**
	 * Привязать WeatherManager: coverage/darken/ветер следуют погоде.
	 * (Контракт uFlash — НЕ здесь: weather.skyUniforms привязывает SkyDome/фасад.)
	 */
	bindWeather(weather) {
		this._weather = weather !== undefined && weather !== null ? weather : null;
		return this;
	}

	unbindWeather() {
		this._weather = null;
		return this;
	}

	/** Живая форма облаков; числовые параметры не перекомпилируют материал. */
	configure(options = {}) {
		const U = this.uniforms;
		const set = (vector, index, name, min, max) => {
			if (options[name] !== undefined) vector.setComponent(index, tfSkyNumber(options[name], vector.getComponent(index), min, max));
		};
		if (options.coverage !== undefined) this.setCoverage(options.coverage);
		for (const [index, name, min, max] of [[1, 'softness', 0.02, 1], [2, 'opacity', 0, 1], [3, 'scale', 0.01, 100]]) set(U.uCloudParams.value, index, name, min, max);
		for (const [index, name, min, max] of [[0, 'height', 0.01, 10], [1, 'warp', 0, 10], [2, 'lightStep', 0, 3], [3, 'silver', 0, 3]]) set(U.uCloudParams2.value, index, name, min, max);
		for (const [index, name, min, max] of [[0, 'variation', 0, 1], [1, 'massScale', 0.03, 3], [2, 'detail', 0, 2], [3, 'horizonBlur', 0, 1]]) set(U.uCloudStructure.value, index, name, min, max);
		for (const [index, name, min, max] of [[0, 'fadeStart', 0, 100], [1, 'fadeEnd', 0.01, 200], [2, 'horizonSoft', 0.001, 0.3]]) set(U.uCloudFade.value, index, name, min, max);
		U.uCloudFade.value.y = Math.max(U.uCloudFade.value.x + 0.01, U.uCloudFade.value.y);
		this.brightness = tfSkyNumber(options.brightness, this.brightness, 0, 10);
		if (options.colorBright !== undefined) this._brightColor.set(options.colorBright);
		if (options.colorDark !== undefined) U.uCloudDark.value.set(options.colorDark);
		U.uCloudBright.value.copy(this._brightColor).multiplyScalar(this.brightness);
		this.weatherInfluence = tfSkyNumber(options.weatherInfluence, this.weatherInfluence, 0, 1);
		this.windMultiplier = tfSkyNumber(options.windMultiplier, this.windMultiplier, 0, 5);
		this.windDirectionOffset = tfSkyNumber(options.windDirectionOffset, this.windDirectionOffset, -Math.PI * 2, Math.PI * 2);
		set(U.uCloudLayer.value, 0, 'altitude', 0, 12000);
		set(U.uCloudLayer.value, 1, 'thickness', 0, 1);
		return this;
	}

	/** Low-poly во время осадков получает сплошной процедурный подслой. */
	_syncWeatherCanopy() {
		if (this._weatherCanopy === null) {
			const material = new ShaderMaterial({ uniforms: this.uniforms,
				defines: { TF_CLOUD_OCTAVES: String(this.octaves) }, vertexShader: TF_CLOUD_VERT,
				fragmentShader: TF_CLOUD_FRAG, side: THREE.BackSide, transparent: true, depthWrite: false });
			this._weatherCanopy = new Mesh(new THREE.SphereGeometry(this.radius * 0.999, 32, 16), material);
			this._weatherCanopy.frustumCulled = false;
			this._weatherCanopy.renderOrder = this.renderOrder;
			this.add(this._weatherCanopy);
		}
		if (this._canopySunset !== this.sunsetEnabled) {
			this._weatherCanopy.material.fragmentShader = this.sunsetEnabled ? buildSunsetFragment(TF_CLOUD_FRAG, true) : TF_CLOUD_FRAG;
			this._weatherCanopy.material.needsUpdate = true;
			this._canopySunset = this.sunsetEnabled;
		}
		this._weatherCanopy.visible = this.overcast > 0.001;
	}

	/** Ручное покрытие 0..1; осадки закрывают просветы независимо от базы. */
	setCoverage(v) {
		this.baseCoverage = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
		return this;
	}

	/** Кадровый тик (система Engine): время, ветер, покрытие, follow (автономно). */
	update(dt) {
		if (!(dt > 0) || !Number.isFinite(dt)) dt = 0;
		if (dt > 0.25) dt = 0.25;
		if (this._ownsTime === true) {
			this.time += dt * this.timeScale;
			this.uniforms.uTime.value = this.time;
		}
		if (this._sunCycle !== null) this.uniforms.uNightDarkness.value = this._sunCycle.nightDarkness || 0;
		const w = this._weather;
		let tCov = this.baseCoverage;
		let tDark = 1;
		let tOvercast = 0, tStorm = 0, tSnow = 0;
		let ws = this.windSpeed;
		let wa = this.windAngle;
		if (w !== null && w !== undefined) {
			const rain = Number.isFinite(w.rain) && w.rain > 0 ? w.rain : 0;
			const snow = Number.isFinite(w.snow) && w.snow > 0 ? w.snow : 0;
			const storm = w.mode === 'storm' ? 1 : 0;
			const wet = Math.min(1, Math.max(rain / 0.85, snow)) * this.weatherInfluence;
			tOvercast = _scSmooth(0, 0.65, wet);
			tStorm = storm * this.weatherInfluence;
			tSnow = snow * this.weatherInfluence;
			tCov = this.baseCoverage + (1 - this.baseCoverage) * tOvercast;
			tDark = 1 - 0.45 * wet - 0.35 * tStorm;
			if (Number.isFinite(w.windSpeed)) ws = Math.max(0.35, w.windSpeed);
			if (Number.isFinite(w.windAngle)) wa = w.windAngle;
		}
		const k = 1 - Math.exp(-dt / Math.max(0.25, this.coverageResponse));
		this.coverage += (tCov - this.coverage) * k;
		this._darken += (tDark - this._darken) * k;
		this.overcast += (tOvercast - this.overcast) * k;
		this._storm += (tStorm - this._storm) * k;
		this._snowCover += (tSnow - this._snowCover) * k;
		if (Math.abs(this.overcast - tOvercast) < 0.001) this.overcast = tOvercast;
		this.uniforms.uCloudCover.value.set(this.overcast, this._storm, this._snowCover);
		if (this.style === 'lowpoly' && (this.overcast > 0.001 || this._weatherCanopy !== null)) this._syncWeatherCanopy();
		this.uniforms.uCloudParams.value.x = this.coverage;
		this.uniforms.uDarken.value = this._darken;
		wa += this.windDirectionOffset;
		const wf = this.windFactor * ws * this.windMultiplier * dt;
		if (Number.isFinite(wf)) {
			const W = TF_CLOUD_WRAP;
			this._windX = ((this._windX + Math.cos(wa) * wf) % W + W) % W;
			this._windY = ((this._windY + Math.sin(wa) * wf) % W + W) % W;
			this.uniforms.uWindOff.value.set(this._windX, this._windY);
		}
		const fogDrv = this._fog !== null && this._fog.sky === this &&
			this._fog.camera !== null && this._fog.camera !== undefined;
		if (this._attached === null && !fogDrv) {
			const f = this.follow;
			if (f !== null && f !== undefined) {
				if (f.isObject3D === true) f.getWorldPosition(_clCamPos);
				else if (f.position !== undefined && f.position !== null && f.position.isVector3 === true) _clCamPos.copy(f.position);
				else if (f.isVector3 === true) _clCamPos.copy(f);
				else return this;
				if (!Number.isFinite(_clCamPos.x) || !Number.isFinite(_clCamPos.y) || !Number.isFinite(_clCamPos.z)) return this;
				this.position.copy(_clCamPos);
				if (this.autoScale === true && f.far !== undefined && Number.isFinite(f.far) && f.far > 0) {
					this.scale.setScalar(Math.max(1e-4, f.far * 0.98 / this.radius));
				}
			}
		}
		return this;
	}

	getState() {
		return {
			style: this.style,
			altitude: this.uniforms.uCloudLayer.value.x,
			thickness: this.uniforms.uCloudLayer.value.y,
			coverage: +this.coverage.toFixed(3),
			baseCoverage: +this.baseCoverage.toFixed(3),
			overcast: this.overcast,
			storm: this._storm,
			darken: +this._darken.toFixed(3),
			windSpeed: +this.windSpeed.toFixed(2),
			windOff: [+this._windX.toFixed(2), +this._windY.toFixed(2)],
			octaves: this.octaves,
			attached: this._attached !== null,
			sunset: this.sunsetEnabled,
			streaks: this.uniforms.uCloudStretch !== undefined
		};
	}

	dispose() {
		this.unbindSunCycle();
		this.unbindWeather();
		this.unbindFog();
		this.unbindWeatherUniforms();
		if (this._weatherCanopy !== null) {
			this._weatherCanopy.geometry.dispose(); this._weatherCanopy.material.dispose();
			this.remove(this._weatherCanopy); this._weatherCanopy = null;
		}
		if (this.parent !== null && this.parent !== undefined) this.parent.remove(this);
		this._attached = null;
		this.geometry.dispose();
		this.material.dispose();
	}
};

/**
 * @param {object} [options]
 * Ядро: scene, camera, engine, fog (FogManager), sunCycle (или lights — риг
 *   createLightRig: возьмётся lights.cycle), weather (WeatherManager),
 *   post (PostPipeline), water (WaterSurface — привязать к sunCycle, если ещё
 *   не привязана), group (своя группа; иначе создаётся и добавляется в scene;
 *   группа ДОЛЖНА оставаться в начале координат — купол позиционируется
 *   мировой позицией камеры).
 * Небо: sky — false (без купола) | объект опций SkyDome (radius/segments/
 *   sunSizeDeg/starDensity/... — см. JSDoc SkyDome; follow по умолчанию camera).
 * Облака: clouds — false (без облаков) | объект опций CloudLayer (coverage/
 *   softness/warp/octaves/... — см. JSDoc CloudLayer; radius по умолчанию
 *   0.985·radius купола).
 * priority — приоритет системы Engine (по умолчанию 5).
	 * look — ключ SKY_LOOK_PRESETS; setLook(name, overrides) применяет время,
	 * палитру связанного SunCycle, облака и FogManager. Без look всё нейтрально.
 * autoBind — false отключает автопривязку SunCycle/Fog/Weather/Post/Water
 *   (default true; объекты, явно переданные в sky/clouds-опциях, привязываются
 *   их конструкторами как обычно).
 * @returns {object} фасад {group, sky, clouds, uniforms, update, setTime,
 *   setCloudCoverage, getState, dispose}.
 */
/** Художественные опорные состояния: цвета неба, облаков, света и дымки. */
const SKY_LOOK_PRESETS = {
	'winter-day': {
		time: 11, hemiIntensityScale: 1.1,
		palette: { zenithDay: 0x2565a0, horizonDay: 0xb1cee0, hemiSkyDay: 0xc8e3ff, groundDay: 0x91a5b4, sunWhite: 0xe9f3ff },
		sunset: { enabled: false },
		clouds: { coverage: 0.58, softness: 0.12, scale: 4.5, warp: 1.1, height: 1, brightness: 1.4, colorBright: 0xf2f8ff, colorDark: 0x7a9dbb, horizonSoft: 0.012 },
		fog: { color: 0xa6c3d9, distanceScale: 4, preset: 'haze' }
	},
	'rose-dusk': {
		time: 18.55, hemiIntensityScale: 5,
		palette: { zenithDay: 0x816786, zenithNight: 0x755273, horizonDay: 0xf88d9c, horizonNight: 0xdb698e,
			hemiSkyDay: 0xffbbc9, hemiSkyNight: 0xdc8eaf, groundNight: 0x765b79, sunset: 0xff5d81, moon: 0xdbb7e5 },
		sunset: { enabled: true, horizonColor: 0xff8498, horizonIntensity: 1.1, bandColor: 0xf65a91, bandIntensity: 1.05,
			zenithColor: 0x594057, width: 0.07, bandHeight: 0.45, directionality: 0.08, elevation: -0.15, range: 0.22, cloudAmbient: 1.1, cloudLight: 1.9 },
		clouds: { coverage: 0.61, softness: 0.16, scale: 3.4, warp: 1.3, height: 0.8, brightness: 1.25, colorBright: 0xffb0c7, colorDark: 0x945880, horizonSoft: 0.008 },
		fog: { color: 0xc07698, distanceScale: 3.6, preset: 'haze' }
	},
	'coral-sunset': {
		time: 18.05, hemiIntensityScale: 3,
		palette: { zenithDay: 0xa27587, zenithNight: 0x664a70, horizonDay: 0xffb095, horizonNight: 0xe7798d,
			hemiSkyDay: 0xffc7c3, hemiSkyNight: 0xbe88a5, groundDay: 0x977d8b, groundNight: 0x66516d, sunset: 0xff716e, sunDeep: 0xff9d8e },
		sunset: { enabled: true, horizonColor: 0xffac84, horizonIntensity: 1.25, bandColor: 0xff727e, bandIntensity: 1.1,
			zenithColor: 0x896780, width: 0.12, bandHeight: 0.85, directionality: 0.2, elevation: -0.015, range: 0.2, cloudAmbient: 0.85, cloudLight: 1.5 },
		clouds: { coverage: 0.54, softness: 0.18, scale: 3, warp: 1.15, height: 0.85, brightness: 1.3, colorBright: 0xffc2ae, colorDark: 0x956a8a, horizonSoft: 0.008 },
		fog: { color: 0xd994a2, distanceScale: 3.5, preset: 'haze' }
	}
};
Object.assign(SKY_LOOK_PRESETS, {
	'golden-dawn': {
		time: 6.35, hemiIntensityScale: 1.8,
		palette: { zenithDay: 0x789fc3, horizonDay: 0xffd2a1, sunset: 0xffad73, hemiSkyDay: 0xffe0bd, groundDay: 0xb4a18e },
		sunset: { enabled: true, horizonColor: 0xffd092, bandColor: 0xf5a184, zenithColor: 0x8ba2c7, horizonIntensity: 1.3, bandIntensity: 1.1, width: 0.08, bandHeight: 0.65, directionality: 0.4, elevation: 0.1, range: 0.23, cloudAmbient: 0.85, cloudLight: 1.5 },
		clouds: { coverage: 0.4, softness: 0.16, scale: 2, warp: 1.3, height: 0.8, brightness: 1.25, colorBright: 0xffe0be, colorDark: 0x9c91aa, horizonSoft: 0.015, variation: 0.8, massScale: 0.22, detail: 0.5, horizonBlur: 0.8 },
		fog: { color: 0xd4b7a4, distanceScale: 4, preset: 'haze' }
	},
	'clear-noon': {
		time: 12.5, hemiIntensityScale: 1,
		palette: { zenithDay: 0x185696, horizonDay: 0xaccde8, sunWhite: 0xfffaef, hemiSkyDay: 0xd9edff, groundDay: 0xa1aaa3 },
		sunset: { enabled: false },
		clouds: { coverage: 0.25, softness: 0.12, scale: 2.8, warp: 1.5, height: 1, brightness: 1.2, colorBright: 0xffffff, colorDark: 0x839bb3, horizonSoft: 0.015, variation: 0.9, massScale: 0.2, detail: 0.65, horizonBlur: 0.9 },
		fog: { color: 0xb3cbdf, distanceScale: 7, preset: 'haze' }
	},
	'blue-hour': {
		time: 19.1, hemiIntensityScale: 3,
		palette: { zenithNight: 0x172a53, horizonNight: 0x7e7ba2, hemiSkyNight: 0x9ba8d6, groundNight: 0x525e83, moon: 0xc5d9ff },
		sunset: { enabled: true, horizonColor: 0xd6a8b5, bandColor: 0x8b80ac, zenithColor: 0x283d68, horizonIntensity: 0.9, bandIntensity: 0.8, width: 0.04, bandHeight: 0.4, directionality: 0.2, elevation: -0.3, range: 0.2, cloudAmbient: 0.6, cloudLight: 0.9 },
		clouds: { coverage: 0.42, softness: 0.18, scale: 2.5, warp: 1.4, height: 1, brightness: 0.8, colorBright: 0xb6bbdc, colorDark: 0x454c70, horizonSoft: 0.02, variation: 0.8, massScale: 0.2, detail: 0.3, horizonBlur: 0.9 },
		fog: { color: 0x737e9e, distanceScale: 4, preset: 'haze' }
	},
	'starry-night': {
		time: 23, hemiIntensityScale: 2.2,
		palette: { zenithNight: 0x050c23, horizonNight: 0x1b3052, hemiSkyNight: 0x667ba9, groundNight: 0x283a5c, moon: 0xd7e6ff },
		sunset: { enabled: false },
		clouds: { coverage: 0.17, softness: 0.18, scale: 1.8, warp: 1.3, height: 1, brightness: 0.8, colorBright: 0x9baac7, colorDark: 0x24354e, horizonSoft: 0.02, variation: 0.9, massScale: 0.18, detail: 0.3, horizonBlur: 1 },
		fog: { color: 0x263c5c, distanceScale: 5, preset: 'haze' }
	}
});

// Colors интерполируются в linear RGB, время — по короткой дуге через полночь.
function tfAtmosphereMix(a, b, t) {
	if (a && a.isColor) return a.clone().lerp(b, t);
	if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
	if (a && typeof a === 'object') return Object.fromEntries(Object.keys(a).map(key => [key, tfAtmosphereMix(a[key], b[key], t)]));
	return t < 1 ? a : b;
}
function tfAtmosphereMerge(base, patch = {}) {
	const result = {};
	for (const key of Object.keys(base)) {
		const value = patch[key] !== undefined ? patch[key] : base[key];
		if (base[key] && base[key].isColor) result[key] = new Color(value);
		else if (base[key] && typeof base[key] === 'object') result[key] = tfAtmosphereMerge(base[key], value);
		else if (typeof base[key] === 'number') result[key] = Number.isFinite(value) ? value : base[key];
		else result[key] = value;
	}
	return result;
}

for (const preset of Object.values(SKY_LOOK_PRESETS)) {
	for (const value of Object.values(preset)) if (value && typeof value === 'object') Object.freeze(value);
	Object.freeze(preset);
}
Object.freeze(SKY_LOOK_PRESETS);

function createSkySystem(options = {}) {
	const scene = options.scene !== undefined && options.scene !== null ? options.scene : null;
	const camera = options.camera !== undefined && options.camera !== null ? options.camera : null;
	const engine = options.engine !== undefined && options.engine !== null ? options.engine : null;
	const fog = options.fog !== undefined && options.fog !== null ? options.fog : null;
	const weather = options.weather !== undefined && options.weather !== null ? options.weather : null;
	const post = options.post !== undefined && options.post !== null ? options.post : null;
	const water = options.water !== undefined && options.water !== null ? options.water : null;
	const sunCycle = options.sunCycle !== undefined && options.sunCycle !== null
		? options.sunCycle
		: (options.lights !== undefined && options.lights !== null && options.lights.cycle !== undefined && options.lights.cycle !== null
			? options.lights.cycle : null);
	const autoBind = options.autoBind !== false;
	if (options.look !== undefined && sunCycle === null) throw new Error('createSkySystem: look требует lights или sunCycle');
	if (options.night && sunCycle !== null) sunCycle.setNight(options.night);
	const originalPalette = sunCycle !== null
		? Object.fromEntries(Object.entries(sunCycle.palette).map(([key, color]) => [key, color.clone()])) : {};

	const ownsGroup = options.group === undefined || options.group === null;
	const group = ownsGroup ? new Group() : options.group;
	if (group.name === '' || group.name === undefined) group.name = 'tfSkySystem';
	if (ownsGroup && scene !== null) scene.add(group);

	const skyOptsIn = typeof options.sky === 'object' && options.sky !== null ? options.sky : {};
	let sky = null;
	if (options.sky !== false) {
		sky = new SkyDome(Object.assign({ follow: camera }, skyOptsIn));
		group.add(sky);
	}

	const cloudOptsIn = typeof options.clouds === 'object' && options.clouds !== null ? options.clouds : {};
	let clouds = null;
	const cloudLayers = [];
	const layerSpecs = Array.isArray(cloudOptsIn.layers) && cloudOptsIn.layers.length > 0
		? cloudOptsIn.layers.slice(0, 4).map(value => value || {}) : [{}];
	let layerSpread = tfSkyNumber(cloudOptsIn.layerSpread, 1, 0, 3);
	if (options.clouds !== false) {
		for (let i = 0; i < layerSpecs.length; i++) {
			const layer = new CloudLayer(Object.assign({
				radius: sky !== null ? sky.radius * 0.985 : 2364,
				follow: sky === null ? camera : null,
				renderOrder: -5 - i
			}, cloudOptsIn, layerSpecs[i]));
			layer.renderOrder = Number.isFinite(layerSpecs[i].renderOrder) ? layerSpecs[i].renderOrder
				: (Number.isFinite(cloudOptsIn.renderOrder) ? cloudOptsIn.renderOrder : -5) - i;
			if (i > 0) {
				const first = cloudLayers[0], spec = layerSpecs[i], baseAltitude = first.uniforms.uCloudLayer.value.x;
				layer.configure({ coverage: first.baseCoverage * tfSkyNumber(spec.coverageMultiplier, 0.65, 0, 2),
					opacity: first.uniforms.uCloudParams.value.z * tfSkyNumber(spec.opacityMultiplier, 0.65, 0, 1),
					scale: first.uniforms.uCloudParams.value.w * tfSkyNumber(spec.scaleMultiplier, 1, 0.1, 5),
					altitude: baseAltitude + (tfSkyNumber(spec.altitude, baseAltitude + 1000 * i, 0, 12000) - baseAltitude) * layerSpread });
			}
			layer.name = 'tfCloudLayer' + i;
			cloudLayers.push(layer);
			if (sky !== null) layer.attachTo(sky);
			else group.add(layer);
		}
		clouds = cloudLayers[0];
	}
	const initialAltitude = clouds !== null ? clouds.uniforms.uCloudLayer.value.x : 0;

	const primary = sky !== null ? sky : clouds;
	let cycleBound = false, fogBound = false, weatherBound = false, waterBound = false;
	if (primary !== null && autoBind) {
		if (sunCycle !== null && primary._sunCycle === null) {
			primary.bindSunCycle(sunCycle);
			cycleBound = primary._sunCycle === sunCycle;
		}
		if (fog !== null && primary._fog === null) {
			primary.bindFog(fog);
			fogBound = primary._fog === fog;
		}
		if (weather !== null && sky !== null && sky._weather === null) {
			sky.bindWeather(weather);
			weatherBound = weather.skyUniforms === sky.uniforms;
		} else if (weather !== null && sky === null && clouds !== null &&
			(weather.skyUniforms === null || weather.skyUniforms === undefined)) {
			clouds.bindWeatherUniforms(weather);
			weatherBound = weather.skyUniforms === clouds.uniforms;
		}
		if (weather !== null) for (const layer of cloudLayers) layer.bindWeather(weather);
		if (water !== null && sunCycle !== null &&
			(water._sunCycle === null || water._sunCycle === undefined) &&
			typeof water.bindSunCycle === 'function') {
			water.bindSunCycle(sunCycle);
			waterBound = true;
		}
	}
	let postBound = false;
	if (post !== null && autoBind) {
		if (Array.isArray(post.prepassExclude)) {
			if (sky !== null && post.prepassExclude.indexOf(sky) === -1) post.prepassExclude.push(sky);
			for (const layer of cloudLayers) if (post.prepassExclude.indexOf(layer) === -1) post.prepassExclude.push(layer);
			postBound = true;
		}
		if ((post.sunDirection === null || post.sunDirection === undefined) && sunCycle !== null) {
			post.sunDirection = sunCycle.sunDirection;
		}
	}

	let atmosphereTransition = null;
	function captureAtmosphere() {
		const U = clouds !== null ? clouds.uniforms : null;
		const S = sky !== null ? sky.uniforms : null;
		const defaults = createSunsetUniforms({ enabled: true });
		const read = key => S && S[key] ? S[key].value : defaults[key].value;
		return {
			time: sunCycle !== null ? sunCycle.time : 12,
			hemiIntensityScale: sunCycle !== null ? sunCycle.hemiIntensityScale : 1,
			night: sunCycle !== null ? tfAtmosphereMerge(sunCycle.nightOptions) : { enabled: false, strength: 0 },
			palette: sunCycle !== null ? Object.fromEntries(Object.entries(sunCycle.palette).map(([k, c]) => [k, c.clone()])) : {},
			sunset: { enabled: sky !== null && sky.sunsetEnabled,
				horizonColor: read('uSunsetHorizon').clone(), horizonIntensity: 1,
				bandColor: read('uSunsetBand').clone(), bandIntensity: 1, zenithColor: read('uSunsetZenith').clone(),
				width: read('uSunsetShape').x, bandHeight: read('uSunsetShape').y,
				strength: sky !== null && sky.sunsetEnabled ? read('uSunsetShape').z : 0,
				azimuthPower: read('uSunsetShape').w, elevation: read('uSunsetRange').x, range: read('uSunsetRange').y,
				directionality: read('uSunsetDirectionality'), cloudAmbient: read('uSunsetCloudLight').x, cloudLight: read('uSunsetCloudLight').y },
			clouds: { coverage: clouds !== null ? clouds.baseCoverage : 0,
				softness: U ? U.uCloudParams.value.y : 0.24, opacity: U ? U.uCloudParams.value.z : 0.92,
				scale: U ? U.uCloudParams.value.w : 0.9, height: U ? U.uCloudParams2.value.x : 1,
				warp: U ? U.uCloudParams2.value.y : 0.65, lightStep: U ? U.uCloudParams2.value.z : 0.4, silver: U ? U.uCloudParams2.value.w : 0.55,
				brightness: clouds !== null ? clouds.brightness : 1.3,
				colorBright: clouds !== null ? clouds._brightColor.clone() : new Color(0xffffff), colorDark: U ? U.uCloudDark.value.clone() : new Color(0x8b98ac),
				variation: U ? U.uCloudStructure.value.x : 0, massScale: U ? U.uCloudStructure.value.y : 0.25,
				detail: U ? U.uCloudStructure.value.z : 0, horizonBlur: U ? U.uCloudStructure.value.w : 0,
				fadeStart: U ? U.uCloudFade.value.x : 7, fadeEnd: U ? U.uCloudFade.value.y : 18, horizonSoft: U ? U.uCloudFade.value.z : 0.05,
				weatherInfluence: clouds !== null ? clouds.weatherInfluence : 1,
				altitude: U ? U.uCloudLayer.value.x : 0, thickness: U ? U.uCloudLayer.value.y : 0, layerSpread },
			fog: { color: new Color(fog !== null && fog.baseColor !== null ? fog.baseColor : 0xa6c3d9),
				distanceScale: fog !== null ? fog.distanceScale : 1, preset: fog !== null ? fog.preset : 'haze' }
		};
	}
	const defaultAtmosphere = captureAtmosphere();
	function lookAtmosphere(name, overrides = {}) {
		const base = SKY_LOOK_PRESETS[name];
		if (base === undefined) throw new Error('createSkySystem.setLook: неизвестный пресет "' + name + '"');
		const settings = Object.assign({}, base, overrides);
		for (const key of ['palette', 'sunset', 'clouds', 'fog']) settings[key] = Object.assign({}, base[key], overrides[key]);
		settings.palette = Object.assign({}, originalPalette, settings.palette);
		// Погашенный закат не переносит нулевую силу на следующую опорную точку.
		settings.sunset.strength = settings.sunset.enabled ? tfSkyNumber(settings.sunset.strength, 1, 0, 1) : 0;
		const state = tfAtmosphereMerge(defaultAtmosphere, settings);
		if (!state.sunset.enabled) {
			// Неактивная полоса берёт цвета своего неба, а не последнего заката.
			const se = Math.sin(Math.sin((state.time - 6) / 12 * Math.PI) * (sunCycle !== null ? sunCycle.maxElevation : 1.08));
			const day = _scSmooth(-0.05, 0.22, se), P = state.palette;
			state.sunset.zenithColor.copy(P.zenithNight).lerp(P.zenithDay, day);
			state.sunset.horizonColor.copy(P.horizonNight).lerp(P.horizonDay, Math.pow(day, 0.8));
			state.sunset.bandColor.copy(state.sunset.horizonColor);
			state.sunset.horizonIntensity = state.sunset.bandIntensity = 1;
		}
		return state;
	}
	function applyAtmosphere(state) {
		if (sunCycle !== null) {
			for (const [key, color] of Object.entries(state.palette)) sunCycle.palette[key].copy(color);
			sunCycle.hemiIntensityScale = tfSkyNumber(state.hemiIntensityScale, 1, 0, 10);
			sunCycle.setNight(state.night);
			sunCycle.setTime(state.time);
		}
		if (sky !== null) {
			sky.setSunset(state.sunset);
			if (clouds !== null) clouds.shareSkyUniforms(sky);
		}
		if (clouds !== null) {
			layerSpread = tfSkyNumber(state.clouds.layerSpread, 1, 0, 3);
			clouds.configure(state.clouds);
			for (let i = 1; i < cloudLayers.length; i++) {
				const spec = layerSpecs[i];
				cloudLayers[i].configure(Object.assign({}, state.clouds, spec, {
					coverage: state.clouds.coverage * tfSkyNumber(spec.coverageMultiplier, 0.65, 0, 2),
					opacity: state.clouds.opacity * tfSkyNumber(spec.opacityMultiplier, 0.65, 0, 1),
					scale: state.clouds.scale * tfSkyNumber(spec.scaleMultiplier, 1, 0.1, 5),
					altitude: state.clouds.altitude + (tfSkyNumber(spec.altitude, initialAltitude + 1000 * i, 0, 12000) - initialAltitude) * layerSpread
				}));
				if (sky !== null) cloudLayers[i].shareSkyUniforms(sky);
			}
		}
		if (fog !== null) {
			if (fog.baseColor && fog.baseColor.isColor) fog.baseColor.copy(state.fog.color);
			else fog.baseColor = state.fog.color.clone();
			fog.setDistanceScale(tfSkyNumber(state.fog.distanceScale, 1, 0.1, 100));
			if (fog.preset !== state.fog.preset) fog.setPreset(state.fog.preset);
		}
	}

	const tick = {
		name: 'tfSkySystem',
		update(dt) {
			if (atmosphereTransition !== null) {
				const tr = atmosphereTransition;
				tr.elapsed = Math.min(tr.duration, tr.elapsed + Math.max(0, Number.isFinite(dt) ? dt : 0));
				const t = tr.elapsed / tr.duration, eased = t * t * (3 - 2 * t);
				const state = tfAtmosphereMix(tr.from, tr.to, eased);
				state.time = ((tr.from.time + (((tr.to.time - tr.from.time + 36) % 24) - 12) * eased) % 24 + 24) % 24;
				state.sunset.enabled = t < 1 ? tr.from.sunset.enabled || tr.to.sunset.enabled : tr.to.sunset.enabled;
				state.night.enabled = t < 1 ? tr.from.night.enabled || tr.to.night.enabled : tr.to.night.enabled;
				applyAtmosphere(state);
				if (t === 1) atmosphereTransition = null;
			}

			if (sky !== null) sky.update(dt);
			for (const layer of cloudLayers) layer.update(dt);
		}
	};
	if (engine !== null) engine.addSystem(tick, options.priority !== undefined ? options.priority : 5);

	const system = {
		group, sky, clouds, cloudLayers,
		look: null,
		uniforms: primary !== null ? primary.uniforms : null,
		engine, scene, camera, fog, sunCycle, weather, post,

		/** Ручной тик (когда Engine не передан — система не зарегистрирована). */
		update(dt) {
			if (engine !== null) return this;
			tick.update(dt);
			return this;
		},
		/** Время суток — транзит в SunCycle.setTime (без цикла — no-op). */
		setTime(hours) {
			if (sunCycle !== null) sunCycle.setTime(hours);
			return this;
		},
		/** Базовое покрытие облаков 0..1 (погода добавляет сверху). */
		setCloudCoverage(v) {
			for (let i = 0; i < cloudLayers.length; i++) cloudLayers[i].setCoverage(v * (i === 0 ? 1 : tfSkyNumber(layerSpecs[i].coverageMultiplier, 0.65, 0, 2)));
			return this;
		},
		/** Частичная настройка и переход из текущего видимого состояния. */
		setAtmosphere(settings = {}, transitionOptions = {}) {
			if (sunCycle === null) throw new Error('setAtmosphere: передайте lights или sunCycle');
			const from = captureAtmosphere();
			const to = tfAtmosphereMerge(from, settings);
			from.night.strength = from.night.enabled ? from.night.strength : 0;
			to.night.strength = to.night.enabled ? to.night.strength : 0;
			to.sunset.strength = to.sunset.enabled ? to.sunset.strength : 0;
			const duration = tfSkyNumber(transitionOptions.duration, 0, 0, 3600);
			atmosphereTransition = duration > 0 ? { from, to, duration, elapsed: 0 } : null;
			if (duration === 0) applyAtmosphere(to);
			this.look = 'custom';
			if (post !== null) post.resetHistory();
			return this;
		},
		/** Библиотека — только отправные точки для произвольной настройки. */
		setLook(name, overrides = {}, transitionOptions = {}) {
			this.setAtmosphere(lookAtmosphere(name, overrides), transitionOptions);
			this.look = name;
			return this;
		},
		/** Смешать две опорные атмосферы, amount в [0,1]. */
		blendLooks(a, b, amount, transitionOptions = {}) {
			const from = lookAtmosphere(a), to = lookAtmosphere(b);
			const t = tfSkyNumber(amount, 0, 0, 1);
			const mix = tfAtmosphereMix(from, to, t);
			mix.time = ((from.time + (((to.time - from.time + 36) % 24) - 12) * t) % 24 + 24) % 24;
			mix.sunset.enabled = mix.sunset.strength > 0.00001;
			this.setAtmosphere(mix, transitionOptions);
			this.look = a + ' / ' + b;
			return this;
		},
		/** Копия конфигурации; цвета — независимые THREE.Color. */
		getAtmosphere() { return captureAtmosphere(); },

		getState() {
			return {
				look: this.look,
				transition: atmosphereTransition !== null ? atmosphereTransition.elapsed / atmosphereTransition.duration : 1,
				sky: sky !== null ? sky.getState() : null,
				clouds: clouds !== null ? clouds.getState() : null,
				cloudLayers: cloudLayers.map(layer => layer.getState())
			};
		},
		dispose() {
			if (engine !== null) engine.removeSystem(tick);
			if (postBound && Array.isArray(post.prepassExclude)) {
				if (sky !== null) {
					const ix = post.prepassExclude.indexOf(sky);
					if (ix !== -1) post.prepassExclude.splice(ix, 1);
				}
				for (const layer of cloudLayers) {
					const iy = post.prepassExclude.indexOf(layer);
					if (iy !== -1) post.prepassExclude.splice(iy, 1);
				}
			}
			if (waterBound && water !== null && typeof water.unbindSunCycle === 'function') water.unbindSunCycle();
			if (weatherBound) {
				if (sky !== null) sky.unbindWeather();
				else if (clouds !== null) clouds.unbindWeatherUniforms();
			}
			if (fogBound && primary !== null) primary.unbindFog();
			if (cycleBound && primary !== null) primary.unbindSunCycle();
			for (const layer of cloudLayers) layer.dispose();
			if (sky !== null) sky.dispose();
			if (ownsGroup && group.parent !== null && group.parent !== undefined) group.parent.remove(group);
		}
	};
	if (options.look !== undefined) system.setLook(options.look, options.lookOptions || {});
	return system;
}

const tfEnvironmentOwners = new WeakSet();

/**
 * Опциональный PMREM для PBR-материалов: готовая панорама/cubemap или SkyDome.
 * @param {object} options
 * @param {THREE.WebGLRenderer} [options.renderer=options.engine.renderer]
 * @param {THREE.Scene} [options.scene=options.engine.scene]
 * @param {THREE.Texture} [options.texture] Загруженная equirectangular-текстура или cubemap.
 * @param {SkyDome} [options.sky] Альтернатива texture, например createSkySystem(...).sky.
 * @param {number} [options.intensity=1] Множитель scene.environmentIntensity.
 * @param {number} [options.size=128] Размер грани при захвате неба.
 * @param {number} [options.updateInterval=0] Период захвата неба в секундах; 0 — только refresh().
 * @param {Engine} [options.engine] Регистрирует периодическое обновление.
 * @param {number} [options.priority=10] После обновления SunCycle и SkyDome.
 */
function createEnvironmentLighting(options = {}) {
	const { engine = null, scene = engine?.scene, renderer = engine?.renderer,
		texture = null, sky = null, priority = 10 } = options;
	if (!scene?.isScene || !renderer?.isWebGLRenderer) {
		throw new TypeError('createEnvironmentLighting: передайте Scene и WebGLRenderer');
	}
	if ((texture === null) === (sky === null) || (sky !== null && !(sky instanceof SkyDome))) {
		throw new TypeError('createEnvironmentLighting: передайте одну texture или SkyDome');
	}
	const cube = texture?.mapping === THREE.CubeReflectionMapping || texture?.mapping === THREE.CubeRefractionMapping;
	if (texture !== null && (!texture.isTexture || (!cube &&
		texture.mapping !== THREE.EquirectangularReflectionMapping &&
		texture.mapping !== THREE.EquirectangularRefractionMapping))) {
		throw new TypeError('createEnvironmentLighting: texture должна быть equirectangular или cubemap');
	}
	if (tfEnvironmentOwners.has(scene)) throw new Error('createEnvironmentLighting: сцена уже управляет окружением');

	const previousEnvironment = scene.environment, previousIntensity = scene.environmentIntensity;
	const intensity = tfSkyNumber(options.intensity, 1, 0);
	const interval = sky === null ? 0 : tfSkyNumber(options.updateInterval, 0, 0);
	const captureOptions = { size: tfSkyNumber(options.size, 128, 16, 1024) };
	const pmrem = new THREE.PMREMGenerator(renderer);
	let captureScene = null, material = null, target = null, elapsed = 0, disposed = false;
	let captureOverrides = null;
	if (sky !== null) {
		captureScene = new THREE.Scene();
		captureScene.background = new Color(0);
		// Локальный туман, молнии и прямой солнечный диск не входят в дальнее освещение.
		captureOverrides = { uSunParams: { value: new Vector4() }, uTime: { value: 0 },
			uSkyFogAmt: { value: 0 }, uHorizonVeil: { value: 0 }, uFlash: { value: 0 } };
		material = new ShaderMaterial({
			vertexShader: TF_SKY_VERT, side: THREE.BackSide, depthTest: false, depthWrite: false, toneMapped: false
		});
		const dome = new Mesh(sky.geometry, material);
		dome.scale.setScalar(1 / sky.radius);
		dome.renderOrder = 1;
		captureScene.add(dome);
	}

	const system = {
		name: 'tfEnvironmentLighting',
		/** Пересчитать PMREM сейчас; перезапускает интервал автоматического обновления. */
		refresh() {
			if (disposed || (target !== null && scene.environment !== target.texture)) return this;
			let next;
			if (sky !== null) {
				const source = sky.material;
				if (material.fragmentShader !== source.fragmentShader) {
					material.fragmentShader = source.fragmentShader;
					material.defines = source.defines;
					material.needsUpdate = true;
				}
				captureOverrides.uSunParams.value.copy(source.uniforms.uSunParams.value).w = 0;
				Object.assign(material.uniforms, source.uniforms, captureOverrides);
				next = pmrem.fromScene(captureScene, 0, 0.1, 2, captureOptions);
			} else {
				next = cube ? pmrem.fromCubemap(texture) : pmrem.fromEquirectangular(texture);
			}
			const old = target;
			target = next;
			scene.environment = next.texture;
			if (old === null) scene.environmentIntensity = intensity;
			else old.dispose();
			elapsed = 0;
			return this;
		},
		/** Ручной тик без Engine: dt в секундах. */
		update(dt) {
			if (!disposed && interval > 0 && scene.environment === target?.texture && dt > 0 && Number.isFinite(dt)) {
				elapsed += dt;
				if (elapsed >= interval) this.refresh();
			}
			return this;
		},
		/** Снять систему, восстановить прежнее окружение и освободить только собственные ресурсы. */
		dispose() {
			if (disposed) return;
			disposed = true;
			if (engine !== null && interval > 0) engine.removeSystem(this);
			if (target !== null && scene.environment === target.texture) {
				scene.environment = previousEnvironment;
				if (scene.environmentIntensity === intensity) scene.environmentIntensity = previousIntensity;
			}
			tfEnvironmentOwners.delete(scene);
			target?.dispose();
			material?.dispose();
			pmrem.dispose();
		}
	};
	tfEnvironmentOwners.add(scene);
	try {
		system.refresh();
		if (engine !== null && interval > 0) engine.addSystem(system, priority);
	} catch (error) {
		system.dispose();
		throw error;
	}
	return system;
}

/* --- Фиксированные шаги и одновременные команды ---------------------- */

function tfSimCount(value, min = 0) {
	if (!Number.isSafeInteger(value) || value < min) throw new RangeError('Simulation: неверное число шагов');
	return value;
}

function tfSimCopy(value) {
	tfCheckSaveData(value);
	return JSON.parse(JSON.stringify(value));
}

// Последний вызов постоянной системы, зарегистрированной на тике 0.
function tfSimLastTick(tick, { every, offset }) {
	const delta = tick % every - offset;
	return Math.max(0, tick - (delta < 0 ? delta + every : delta));
}

function tfSimFreeze(value) {
	if (value && typeof value === 'object') {
		for (const item of Object.values(value)) tfSimFreeze(item);
		Object.freeze(value);
	}
	return value;
}

/**
 * Независимая от рендера симуляция. Источник времени один — advance(dt), step(n)
 * либо fixedUpdate(h) от Engine. Время в секундах, команды привязаны к тикам.
 * @param {object} [options]
 * @param {object} [options.state] Живые данные JSON, без ресурсов сцены.
 * @param {number} [options.seed=1] Начальное состояние createPRNG.
 * @param {number} [options.fixedTimeStep=1/60] Длительность тика.
 * @param {number} [options.maxSubSteps=60] Бюджет advance, остаток сохраняется.
 * @param {Function} [options.resolve] (снимок, команда, {tick,random}) → результат.
 * @param {Function} [options.commit] (state, результаты, sim) применяет всю группу.
 * @param {Function} [options.update] (state, h, sim) после команд на каждом тике.
 */
const Simulation = class extends EventDispatcher {
	constructor({ state = {}, seed = 1, fixedTimeStep = 1 / 60, maxSubSteps = 60,
		resolve = null, commit = null, update = null } = {}) {
		super();
		if (!(fixedTimeStep > 0) || !Number.isFinite(fixedTimeStep)) throw new RangeError('Simulation: неверный шаг');
		if ((resolve !== null || commit !== null) && (typeof resolve !== 'function' || typeof commit !== 'function')) {
			throw new TypeError('Simulation: нужны обе функции resolve и commit');
		}
		tfCheckSaveData(state);
		this.state = state;
		this.fixedTimeStep = fixedTimeStep;
		this.maxSubSteps = tfSimCount(maxSubSteps, 1);
		this.tick = 0;
		this.paused = false;
		this.timeScale = 1;
		this.phase = 'realtime';
		this.remaining = 0;
		this.pending = 0;
		this._due = 0;
		this._active = false;
		this._resolve = resolve;
		this._commit = commit;
		this._rng = createPRNG(seed);
		this._queue = new Map();
		this._systems = [];
		this._removed = new WeakMap();
		if (update !== null) this.addSystem(update);
	}

	/** Время завершённых шагов в секундах. */
	get time() { return this.tick * this.fixedTimeStep; }
	/** Остаток времени advance в секундах, включая долг при перегрузке. */
	get backlog() { return this._due * this.fixedTimeStep; }
	/** Доля для визуальной интерполяции, не выше 1 даже при накопленном долге. */
	get alpha() { return Math.min(this._due, 1); }
	/** Следующее число в [0,1). Состояние входит в snapshot. */
	random() { return this._rng(); }

	/** Добавить обработчик (state, elapsedSeconds, sim) на тики tick % every === offset. */
	addSystem(fn, { every = 1, offset = 0 } = {}) {
		if (typeof fn !== 'function' || tfSimCount(offset) >= tfSimCount(every, 1)) {
			throw new TypeError('Simulation: неверная система или смещение');
		}
		if (!this._systems.some(s => s.fn === fn)) {
			// При смене периода в том же тике переносим ещё не учтённое время.
			const previous = this._removed.get(fn);
			const clock = previous?.at === this.tick ? previous.clock : { last: this.tick };
			this._systems = [...this._systems, { fn, every, offset, clock }];
			this._removed.delete(fn);
		}
		return this;
	}

	/** Удаление действует со следующего тика. */
	removeSystem(fn) {
		const system = this._systems.find(s => s.fn === fn);
		if (system) this._removed.set(fn, { at: this.tick, clock: system.clock });
		this._systems = this._systems.filter(s => s.fn !== fn);
		return this;
	}

	_guard() {
		if (this._active) throw new Error('Simulation: операция внутри шага');
	}

	_phase(phase, remaining = 0) {
		const previous = this.phase;
		this.phase = phase;
		this.remaining = remaining;
		if (phase === 'planning') this._due = 0;
		if (phase !== previous) this.dispatchEvent({ type: 'phasechange', previous, phase });
		return this;
	}

	/** Остановить время и собирать команды. Неисполненная очередь сохраняется. */
	plan() { this._guard(); return this._phase('planning'); }
	/** Выполнить ровно ticks шагов при дальнейшей подаче времени, затем перейти к планированию. */
	execute(ticks = 1) { this._guard(); return this._phase('executing', tfSimCount(ticks, 1)); }
	/** Возобновить непрерывное исполнение. */
	realtime() { this._guard(); return this._phase('realtime'); }
	/** Остановить автоматические шаги без изменения фазы. */
	pause() { this.paused = true; return this; }
	/** Возобновить автоматические шаги. */
	resume() { this.paused = false; return this; }

	/** Скопировать команду в очередь на следующий тик плюс delayTicks. Для одного тика порядок FIFO. */
	enqueue(command, delayTicks = 0) {
		if (!this._resolve) throw new Error('Simulation: не заданы resolve/commit');
		const at = tfSimCount(this.tick + 1 + tfSimCount(delayTicks));
		const copy = tfSimFreeze(tfSimCopy(command));
		if (!this._queue.has(at)) this._queue.set(at, []);
		this._queue.get(at).push(copy);
		this.pending++;
		return this;
	}

	/** Снять все будущие команды. */
	clear() {
		this._queue.clear();
		this.pending = 0;
		return this;
	}

	_step() {
		const tick = tfSimCount(this.tick + 1);
		const commands = this._queue.get(tick);
		const systems = this._systems;
		if (commands) {
			// Общий снимок делаем только на тиках с командами.
			const before = tfSimFreeze(tfSimCopy(this.state));
			const rng = createPRNG(this._rng.getState());
			const context = Object.freeze({ tick, random: rng });
			const resolve = this._resolve;
			const results = commands.map(command => resolve(before, command, context));
			this._rng = rng;
			this._queue.delete(tick);
			this.pending -= commands.length;
			this.tick = tick;
			this._commit(this.state, results, this);
		} else this.tick = tick;
		for (const { fn, every, offset, clock } of systems) {
			if (tick % every !== offset) continue;
			const elapsed = tick - clock.last;
			clock.last = tick;
			fn(this.state, elapsed * this.fixedTimeStep, this);
		}
		if (this.phase === 'executing' && --this.remaining === 0) this._phase('planning');
		this.dispatchEvent({ type: 'tick', tick });
	}

	_run(count, automatic) {
		this._guard();
		this._active = true;
		let done = 0;
		try {
			while (done < count && this.phase !== 'planning' && !(automatic && this.paused)) {
				this._step();
				done++;
			}
			return done;
		} finally {
			this._active = false;
		}
	}

	/** Явные шаги даже на паузе, до начала планирования. Возвращает число выполненных шагов. */
	step(count = 1) { return this._run(tfSimCount(count), false); }

	/** Продвинуть собственные часы на dt секунд. При долге advance(0) продолжает расчёт. */
	advance(dt) {
		this._guard();
		if (this.phase === 'planning' || this.paused || this.timeScale === 0) return 0;
		const due = this._due + dt * this.timeScale / this.fixedTimeStep;
		if (!Number.isFinite(dt) || dt < 0 || !Number.isFinite(this.timeScale) || this.timeScale < 0 ||
			!Number.isFinite(due) || due > Number.MAX_SAFE_INTEGER) throw new RangeError('Simulation: неверное время');
		// В дробных тиках длинный долг погашается вычитанием целых чисел.
		this._due = due;
		const before = this.tick;
		try {
			return this._run(Math.min(Math.floor(due + 1e-12), this.maxSubSteps), true);
		} finally {
			// Если resolve отклонит позднюю команду, уже завершённые шаги не повторятся.
			this._due = Math.max(0, this._due - (this.tick - before));
		}
	}

	/** Адаптер Engine.addSystem. Engine управляет входной дельтой и своим ограничением перегрузки. */
	fixedUpdate(h) { return this.advance(h); }

	/** Независимый JSON-снимок между шагами. Функции и подписки остаются у приложения. */
	snapshot() {
		this._guard();
		// Только исключения из обычного расписания. Старые снимки v1 не меняются.
		const systemTimes = [];
		this._systems.forEach((system, i) => {
			if (system.clock.last !== tfSimLastTick(this.tick, system)) {
				systemTimes.push([i, system.every, system.offset, system.clock.last]);
			}
		});
		return tfSimCopy({
			...(systemTimes.length ? { systemTimes } : {}),
			version: 1, tick: this.tick, fixedTimeStep: this.fixedTimeStep, due: this._due,
			phase: this.phase, remaining: this.remaining, paused: this.paused, timeScale: this.timeScale,
			randomState: this._rng.getState(), state: this.state, queue: [...this._queue]
		});
	}

	/** Проверить формат и восстановить снимок без замены кода систем. */
	restore(data) {
		this._guard();
		const saved = tfSimCopy(data);
		if (saved?.version !== 1 || saved.fixedTimeStep !== this.fixedTimeStep || !('state' in saved) ||
			!['realtime', 'planning', 'executing'].includes(saved.phase) ||
			(saved.phase === 'executing') !== (saved.remaining > 0) ||
			typeof saved.paused !== 'boolean' || !(typeof saved.timeScale === 'number' && saved.timeScale >= 0) ||
			!(typeof saved.due === 'number' && saved.due >= 0 && saved.due <= Number.MAX_SAFE_INTEGER) ||
			!Array.isArray(saved.queue) || (saved.queue.length && !this._resolve) ||
			saved.randomState !== (saved.randomState >>> 0)) throw new Error('Simulation: неверный снимок');
		tfSimCount(saved.tick);
		tfSimCount(saved.remaining);
		const queue = new Map();
		let pending = 0;
		for (const entry of saved.queue) {
			if (!Array.isArray(entry) || entry.length !== 2 || tfSimCount(entry[0]) <= saved.tick ||
				queue.has(entry[0]) || !Array.isArray(entry[1]) || !entry[1].length) {
				throw new Error('Simulation: неверная очередь');
			}
			queue.set(entry[0], entry[1].map(tfSimFreeze));
			pending += entry[1].length;
		}
		const last = this._systems.map(system => tfSimLastTick(saved.tick, system));
		if (saved.systemTimes !== undefined) {
			if (!Array.isArray(saved.systemTimes)) throw new Error('Simulation: неверное расписание');
			let previous = -1;
			for (const entry of saved.systemTimes) {
				if (!Array.isArray(entry) || entry.length !== 4) throw new Error('Simulation: неверное расписание');
				const [index, every, offset, time] = entry;
				const system = this._systems[tfSimCount(index)];
				if (!system || index <= previous || every !== system.every || offset !== system.offset ||
					tfSimCount(time) > saved.tick) throw new Error('Simulation: несовместимое расписание');
				last[index] = time;
				previous = index;
			}
		}
		this._systems.forEach((system, i) => { system.clock.last = last[i]; });
		this._removed = new WeakMap();
		this._queue = queue;
		this.pending = pending;
		this._due = saved.due;
		this._rng = createPRNG(saved.randomState);
		this.state = saved.state;
		this.tick = saved.tick;
		this.paused = saved.paused;
		this.timeScale = saved.timeScale;
		this.phase = saved.phase;
		this.remaining = saved.remaining;
		return this;
	}

	/** Снять обработчики и освободить ссылки. Предварительно снять систему с Engine. */
	dispose() {
		this._guard();
		this.clear();
		this._systems = [];
		this._listeners = {};
		this._resolve = this._commit = this.state = null;
		this.paused = true;
	}
};

/**
 * Независимый расчёт до абсолютного тика. В полёте одно сообщение, при
 * перегрузке запоминается только последняя цель. Ответы не изменяют Simulation.
 * @param {object} options
 * @param {URL|string} options.url URL модульного Worker. Запрос {tick, init?}, ответ {tick, value, ms}.
 * @param {*} [options.init] Параметры первого запроса (structured clone).
 * @param {Function} options.fallback Синхронная фабрика init → (tick → value), умеющая догнать с нуля.
 * @param {number} [options.timeoutMs=10000] Тайм-аут одного запроса до перехода на основной поток.
 */
const SimulationWorker = class {
	constructor({ url, init = null, fallback, timeoutMs = 10000 }) {
		if (typeof fallback !== 'function' || !(timeoutMs > 0) || !Number.isFinite(timeoutMs)) {
			throw new TypeError('SimulationWorker: нужны fallback и положительный timeoutMs');
		}
		this.stats = { status: 'worker', tick: 0, pending: 0, value: null, ms: 0, error: null };
		this._target = this._sent = 0;
		this._init = structuredClone(init);
		this._fallback = fallback;
		this._timeoutMs = timeoutMs;
		this._worker = null;
		this._timer = null;
		try {
			const worker = new Worker(url, { type: 'module' });
			this._worker = worker;
			worker.onmessage = event => {
				const result = event.data;
				if (result?.tick !== this._sent || !Number.isFinite(result.ms) || result.ms < 0) {
					this._fail('Неверный ответ Worker');
					return;
				}
				clearTimeout(this._timer);
				this.stats.ms = result.ms;
				this.stats.tick = result.tick;
				this.stats.value = result.value;
				this._pump();
			};
			worker.onerror = event => {
				event.preventDefault();
				this._fail(event.message || 'Ошибка Worker');
			};
			worker.onmessageerror = () => this._fail('Ошибка чтения Worker');
		} catch (error) {
			this._fail(error.message);
		}
	}

	_stop() {
		clearTimeout(this._timer);
		if (this._worker) {
			this._worker.onmessage = this._worker.onerror = this._worker.onmessageerror = null;
			this._worker.terminate();
			this._worker = null;
		}
	}

	_fail(message) {
		this._stop();
		this.stats.status = 'fallback';
		this.stats.error = message;
		this._run = this._fallback(this._init);
		this._pump();
	}

	_pump() {
		const stats = this.stats;
		stats.pending = this._target - stats.tick;
		if (!stats.pending) return;
		if (this._worker === null) {
			const start = _tfNow();
			stats.value = this._run(this._target);
			stats.ms = _tfNow() - start;
			stats.tick = this._target;
			stats.pending = 0;
		} else if (this._sent === stats.tick) {
			this._sent = this._target;
			this._timer = setTimeout(() => this._fail('Тайм-аут Worker'), this._timeoutMs);
			try {
				const message = { tick: this._target };
				if (stats.tick === 0) message.init = this._init;
				this._worker.postMessage(message);
			} catch (error) {
				this._fail(error.message);
			}
		}
	}

	/** Запросить целевой тик без блокировки Worker. Цель не может убывать. */
	advanceTo(tick) {
		if (this.stats.status === 'disposed') throw new Error('SimulationWorker: завершён');
		this._target = tfSimCount(tick, this._target);
		this._pump();
		return this;
	}

	/** Прекратить вычисления, снять таймер и освободить ссылки. */
	dispose() {
		this._stop();
		this._init = this._run = this._fallback = this.stats.value = null;
		this.stats.status = 'disposed';
		this.stats.pending = 0;
	}
};

/* --- Gameplay Kit: версионированные сохранения ----------------------- */

function tfSaveName(value, field) {
	if (typeof value !== 'string' || !value.trim()) throw new TypeError('SaveStore: укажите ' + field);
	return value;
}

// JSON.stringify молча теряет undefined, превращает NaN в null и вызывает
// toJSON у объектов сцены. Принимаем только дерево обычных данных.
function tfCheckSaveData(value, parents = new Set()) {
	if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
	if (typeof value !== 'object' || parents.has(value) || typeof value.toJSON === 'function') {
		throw new TypeError('SaveStore: ожидаются данные JSON без циклов');
	}
	parents.add(value);
	if (Array.isArray(value)) {
		if (Object.keys(value).length !== value.length) throw new TypeError('SaveStore: неверный массив');
		for (const item of value) tfCheckSaveData(item, parents);
	} else {
		const proto = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) throw new TypeError('SaveStore: ожидается обычный объект');
		for (const key of Object.keys(value)) tfCheckSaveData(value[key], parents);
	}
	parents.delete(value);
}

/**
 * Слоты одной игры в IndexedDB и независимый от браузера обмен JSON.
 * @param {object} options
 * @param {string} options.game Стабильный идентификатор игры.
 * @param {number} [options.version=1] Версия формата данных игры.
 * @param {(state:object)=>boolean} [options.validate] Синхронная проверка правил игры.
 */
const SaveStore = class {
	constructor({ game, version = 1, validate = null }) {
		this.game = tfSaveName(game, 'идентификатор игры');
		if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('SaveStore: неверная версия');
		if (validate !== null && typeof validate !== 'function') throw new TypeError('SaveStore: ожидается функция validate');
		this.version = version;
		this.validate = validate;
	}

	_check(state) {
		if (!state || typeof state !== 'object' || Array.isArray(state)) throw new TypeError('SaveStore: ожидается объект состояния');
		tfCheckSaveData(state);
		if (this.validate && this.validate(state) !== true) throw new Error('SaveStore: неверное состояние игры');
	}

	/** Проверить состояние и вернуть переносимую строку JSON. */
	encode(state) {
		this._check(state);
		return JSON.stringify({ game: this.game, version: this.version, state });
	}

	/** Проверить игру, версию и данные без изменения слотов. */
	decode(json) {
		if (typeof json !== 'string') throw new TypeError('SaveStore: ожидается строка JSON');
		const data = JSON.parse(json);
		if (data?.game !== this.game) throw new Error('SaveStore: сохранение другой игры');
		if (data.version !== this.version) throw new Error('SaveStore: несовместимая версия');
		this._check(data.state);
		return data.state;
	}

	_request(mode, operation) {
		return new Promise((resolve, reject) => {
			if (!globalThis.indexedDB) throw new Error('SaveStore: IndexedDB недоступна');
			const open = globalThis.indexedDB.open('threeforge:saves:' + this.game, 1);
			let blocked = false;
			open.onblocked = () => {
				blocked = true;
				reject(new Error('SaveStore: IndexedDB заблокирована другой вкладкой'));
			};
			open.onerror = () => reject(open.error);
			open.onupgradeneeded = () => open.result.createObjectStore('slots');
			open.onsuccess = () => {
				const db = open.result;
				try {
					if (blocked) { db.close(); return; }
					const tx = db.transaction('slots', mode);
					const request = operation(tx.objectStore('slots'));
					// Успешный put ещё не означает, что транзакция записана на диск.
					tx.oncomplete = () => resolve(request.result);
					tx.onabort = () => reject(tx.error ?? new Error('SaveStore: транзакция отменена'));
				} catch (error) {
					reject(error);
				} finally {
					// close ждёт завершения уже запущенной транзакции.
					db.close();
				}
			};
		});
	}

	/** Снимок делается сразу. С overwrite:false занятый слот отклоняется самой транзакцией. */
	async save(slot, state, { overwrite = true } = {}) {
		tfSaveName(slot, 'слот');
		const json = this.encode(state);
		await this._request('readwrite', store => overwrite ? store.put(json, slot) : store.add(json, slot));
	}

	/** Вернуть проверенную копию состояния или null для пустого слота. */
	async load(slot) {
		tfSaveName(slot, 'слот');
		const json = await this._request('readonly', store => store.get(slot));
		return json === undefined ? null : this.decode(json);
	}

	/** Имена занятых слотов, включая слоты других версий игры. */
	async list() {
		return this._request('readonly', store => store.getAllKeys());
	}

	/** Удалить один слот, в том числе повреждённый или устаревший. */
	async remove(slot) {
		tfSaveName(slot, 'слот');
		await this._request('readwrite', store => store.delete(slot));
	}
};

/**
 * Перенос начала локальных координат по сетке без изменения данных симуляции.
 * @param {object} [options]
 * @param {number} [options.cellSize=1024] Максимальное смещение фокуса вдоль оси.
 */
const FloatingOrigin = class {
	constructor({ cellSize = 1024 } = {}) {
		if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError('FloatingOrigin: cellSize');
		this.cellSize = cellSize;
		this.offset = new Vector3();
		this.delta = new Vector3();
	}

	/** Фокус в глобальных единицах. При смене начала возвращает true и записывает сдвиг в delta. */
	update(point) {
		const s = this.cellSize;
		this.delta.subVectors(point, this.offset);
		if (Math.max(Math.abs(this.delta.x), Math.abs(this.delta.y), Math.abs(this.delta.z)) < s) {
			this.delta.setScalar(0);
			return false;
		}
		this.delta.set(Math.round(point.x / s) * s, Math.round(point.y / s) * s, Math.round(point.z / s) * s);
		this.delta.sub(this.offset);
		this.offset.add(this.delta);
		return true;
	}

	/** Глобальная точка → локальная позиция для отрисовки. */
	toLocal(point, out = new Vector3()) { return out.subVectors(point, this.offset); }

	/** Локальная позиция → глобальная точка симуляции. */
	toWorld(point, out = new Vector3()) { return out.addVectors(point, this.offset); }
};

/**
 * Плавная камера над XZ. Координаты указателя и HUD даны в CSS-пикселях от угла области вывода.
 * @param {object} [options]
 * @param {THREE.PerspectiveCamera|THREE.OrthographicCamera} [options.camera] Камера под управлением контроллера.
 * @param {THREE.Vector3} [options.target] Начальный центр.
 * @param {number} [options.elevation] Угол над плоскостью, в радианах.
 * @param {number} [options.azimuth] Азимут, в радианах от +Z к +X.
 * @param {number} [options.fov] Вертикальный угол в градусах, общий масштаб обеих проекций.
 * @param {number} [options.damping=8] Скорость сглаживания, 1/с. 0 отключает сглаживание.
 */
const PlanarCamera = class {
	constructor({ camera = null, target = new Vector3(), distance = 100, minDistance = 2, maxDistance = 5000,
		elevation = Math.PI / 3, azimuth = 0, damping = 8, width = 1, height = 1,
		fov = camera?.isPerspectiveCamera ? camera.getEffectiveFOV() : 45 } = {}) {
		if (!(minDistance > 0 && maxDistance >= minDistance && fov > 0 && fov < 180 && damping >= 0) ||
			![distance, minDistance, maxDistance, elevation, azimuth, damping].every(Number.isFinite)) {
			throw new RangeError('PlanarCamera: неверные параметры камеры');
		}
		this.elevation = elevation;
		this.azimuth = azimuth;
		this.damping = damping;
		this.fov = fov;
		this.minDistance = minDistance;
		this.maxDistance = maxDistance;
		this.goal = target.clone();
		this.target = target.clone();
		this.distance = this.goalDistance = THREE.MathUtils.clamp(distance, minDistance, maxDistance);
		this._follow = null;
		this._raycaster = new THREE.Raycaster();
		this._ndc = new Vector2();
		this._plane = new THREE.Plane(new Vector3(0, 1, 0), 0);
		this.width = width;
		this.height = height;
		this.setCamera(camera ?? new PerspectiveCamera(fov, 1, 0.1, 2 * maxDistance));
	}

	/** Переключить проекцию, сохранив экранный масштаб в центре. */
	setCamera(camera) {
		if (!(camera?.isPerspectiveCamera || camera?.isOrthographicCamera)) throw new TypeError('PlanarCamera: camera');
		this.camera = camera;
		camera.zoom = 1;
		return this.resize(this.width, this.height);
	}

	/** Установить размеры области вывода в CSS-пикселях. */
	resize(width, height) {
		if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) {
			throw new RangeError('PlanarCamera: width/height');
		}
		this.width = width;
		this.height = height;
		return this._apply();
	}

	/** Перейти к новой цели и отключить слежение. immediate меняет позу сразу. */
	moveTo(point, distance = this.goalDistance, immediate = false) {
		if (!Number.isFinite(distance)) throw new RangeError('PlanarCamera: distance');
		this._follow = null;
		this.goal.copy(point);
		this.goalDistance = THREE.MathUtils.clamp(distance, this.minDistance, this.maxDistance);
		if (immediate) {
			this.distance = this.goalDistance;
			this.target.copy(this.goal);
			this._apply();
		}
		return this;
	}

	/** Сдвинуть цель в единицах мира. */
	pan(dx, dz) {
		this._follow = null;
		this.goal.x += dx;
		this.goal.z += dz;
		return this;
	}

	/** Множитель целевой дистанции. Значение меньше 1 приближает. */
	zoomBy(factor) {
		if (!(Number.isFinite(factor) && factor > 0)) throw new RangeError('PlanarCamera: factor');
		this.goalDistance = THREE.MathUtils.clamp(this.goalDistance * factor, this.minDistance, this.maxDistance);
		return this;
	}

	/** Следить за Object3D или Vector3 по ссылке. null завершает слежение. */
	follow(subject) {
		this._follow = subject;
		return this;
	}

	/** Продвинуть движение камеры на dt секунд. Можно подключить как систему Engine. */
	update(dt) {
		if (this._follow?.isObject3D) this._follow.getWorldPosition(this.goal);
		else if (this._follow) this.goal.copy(this._follow);
		const t = this.damping === 0 ? 1 : -Math.expm1(-this.damping * Math.max(0, dt));
		this.target.lerp(this.goal, t);
		if (this.target.distanceToSquared(this.goal) < 1e-18) this.target.copy(this.goal);
		// В логарифмическом масштабе одинаково плавны переходы между разными порядками дистанций.
		this.distance *= Math.pow(this.goalDistance / this.distance, t);
		if (Math.abs(this.goalDistance - this.distance) < 1e-10 * this.distance) this.distance = this.goalDistance;
		return this._apply();
	}

	_apply() {
		const c = this.camera;
		const sin = Math.sin(this.azimuth), cos = Math.cos(this.azimuth);
		const rise = Math.sin(this.elevation), run = Math.cos(this.elevation);
		c.position.set(run * sin, rise, run * cos).multiplyScalar(this.distance).add(this.target);
		if (c.parent) c.parent.worldToLocal(c.position);
		c.up.set(-rise * sin, run, -rise * cos);
		c.lookAt(this.target);
		const aspect = this.width / this.height;
		if (c.isPerspectiveCamera) {
			c.aspect = aspect;
			c.fov = this.fov;
		} else {
			c.top = this.distance * Math.tan(this.fov * Math.PI / 360);
			c.bottom = -c.top;
			c.right = c.top * aspect;
			c.left = -c.right;
		}
		c.updateProjectionMatrix();
		c.updateMatrixWorld();
		return this;
	}

	/** Проекция Vector3 в HUD. x,y в CSS-пикселях, z в NDC (для WebGL от -1 до +1). */
	project(point, out = new Vector3()) {
		out.copy(point).project(this.camera);
		out.x = (out.x + 1) * this.width * 0.5;
		out.y = (1 - out.y) * this.height * 0.5;
		return out;
	}

	_pointer(x, y) {
		this._ndc.set(x * 2 / this.width - 1, 1 - y * 2 / this.height);
		this._raycaster.setFromCamera(this._ndc, this.camera);
		return this._raycaster;
	}

	/** Точка пересечения луча с горизонтальной плоскостью или null. */
	unproject(x, y, planeY = 0, out = new Vector3()) {
		this._plane.constant = -planeY;
		return this._pointer(x, y).ray.intersectPlane(this._plane, out);
	}

	/** Ближайшее видимое пересечение THREE.Raycaster с массивом объектов и их потомками или null. */
	pick(x, y, objects) {
		if (x < 0 || y < 0 || x > this.width || y > this.height) return null;
		const raycaster = this._pointer(x, y);
		raycaster.layers.mask = this.camera.layers.mask;
		for (const object of objects) object.updateWorldMatrix(true, true);
		for (const hit of raycaster.intersectObjects(objects)) {
			let ancestor = hit.object;
			while (ancestor?.visible) ancestor = ancestor.parent;
			if (ancestor || hit.object.material?.visible === false) continue;
			const z = hit.point.clone().project(this.camera).z;
			const min = this.camera.coordinateSystem === WebGPUCoordinateSystem || this.camera.reversedDepth ? 0 : -1;
			if (z >= min && z <= 1) return hit;
		}
		return null;
	}
};

/**
 * Бюджет загрузки и выгрузки квадратных областей XZ. Координаты глобальные.
 * load(x,z) синхронно создаёт ресурс, unload(data,x,z) освобождает его.
 * При смене цели очередь пересчитывается, устаревшие области уходят первыми.
 */
const RegionStreamer = class {
	constructor({ size = 512, radius = 1, budget = 2, load, unload } = {}) {
		if (!Number.isFinite(size) || size <= 0 || !Number.isSafeInteger(radius) || radius < 0 ||
			!Number.isSafeInteger(budget) || budget <= 0 || typeof load !== 'function' || typeof unload !== 'function') {
			throw new TypeError('RegionStreamer: неверные параметры');
		}
		this.size = size;
		this.radius = radius;
		this.budget = budget;
		this._load = load;
		this._unload = unload;
		this._active = new Map();
		this._queue = [];
		this._disposed = false;
	}

	get count() { return this._active.size; }
	get pending() { return this._queue.length; }

	/** Один вызов выполняет до budget операций. Возвращает число оставшихся. */
	update(point) {
		if (this._disposed) return 0;
		const x = Math.floor(point.x / this.size), z = Math.floor(point.z / this.size), r = this.radius;
		if (this._x !== x || this._z !== z || this._radius !== r) {
			if (![x - r, x + r, z - r, z + r].every(Number.isSafeInteger)) throw new RangeError('RegionStreamer: координаты');
			this._x = x; this._z = z; this._radius = r;
			const queue = this._queue;
			queue.length = 0;
			for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
				const key = (x + i) + ',' + (z + j);
				if (!this._active.has(key)) queue.push({ key, x: x + i, z: z + j, distance: i*i + j*j });
			}
			queue.sort((a, b) => b.distance - a.distance);
			for (const entry of this._active.values()) {
				if (Math.abs(entry.x - x) > r || Math.abs(entry.z - z) > r) queue.push(entry);
			}
		}
		for (let i = 0; i < this.budget && this.pending; i++) {
			const entry = this._queue[this.pending - 1];
			if (this._active.has(entry.key)) {
				this._unload(entry.data, entry.x, entry.z);
				this._active.delete(entry.key);
			} else {
				entry.data = this._load(entry.x, entry.z);
				this._active.set(entry.key, entry);
			}
			this._queue.pop();
		}
		return this.pending;
	}

	dispose() {
		this._disposed = true;
		this._queue.length = 0;
		for (const entry of this._active.values()) {
			this._unload(entry.data, entry.x, entry.z);
			this._active.delete(entry.key);
		}
	}
};

/**
 * Устойчивые ссылки на объекты над страницами InstancedBatcher. levels заданы
 * от ближнего к дальнему, minPixels — порог диаметра, последний уровень запасной.
 * Матрицы в координатах parent. Геометрии и материалы принадлежат вызывающему.
 */
const InstancedLOD = class {
	constructor({ parent = null, levels, pageSize = 2048, useColor = false, culling = true, lod = true } = {}) {
		if (!levels?.length || !Number.isSafeInteger(pageSize) || pageSize <= 0) throw new RangeError('InstancedLOD: levels/pageSize');
		this.culling = culling;
		this.lod = lod;
		this.parent = parent;
		this.boundingSphere = new Sphere();
		this._objects = new Set();
		this._clip = new Matrix4();
		this._view = new Matrix4();
		this._projection = new Matrix4();
		this._parentWorld = new Matrix4();
		this._dirty = true;
		this._frustum = new Frustum();
		this._sphere = new Sphere();
		this._matrix = new Matrix4();
		this._offset = new Vector3();
		this._zero = new Vector3();
		this.visibleCount = 0;
		let previous = Infinity;
		this.levels = levels.map(({ geometry, material, minPixels = 0 }) => {
			if (!Number.isFinite(minPixels) || minPixels < 0 || minPixels > previous) throw new RangeError('InstancedLOD: minPixels');
			previous = minPixels;
			const batch = new InstancedBatcher({ parent, geometry, material, pageSize, useColor, bounds: 'none' });
			this.boundingSphere.union(geometry.boundingSphere);
			return { batch, minPixels };
		});
	}

	get count() { return this._objects.size; }

	add(matrix, color = null) {
		const handle = { matrix: matrix.clone(), color: new Color(color ?? 0xffffff), slot: null, dirty: true };
		this._objects.add(handle);
		this._dirty = true;
		return handle;
	}

	setMatrix(handle, matrix) {
		if (this._objects.has(handle) && !handle.matrix.equals(matrix)) {
			this._dirty = true;
			handle.matrix.copy(matrix);
			handle.dirty = true;
		}
		return this;
	}

	setColor(handle, color) {
		if (this._objects.has(handle)) {
			this._dirty = true;
			handle.color.set(color);
			if (handle.slot) handle.slot.pool.setColor(handle.slot, handle.color);
		}
		return this;
	}

	_release(handle) {
		if (handle.slot) {
			handle.slot.pool.remove(handle.slot);
			handle.slot = null;
			this.visibleCount--;
		}
	}

	remove(handle) {
		if (this._objects.delete(handle)) {
			this._release(handle);
			this._dirty = true;
		}
	}

	/** Восстановить ссылку по пересечению THREE.Raycaster текущего кадра. */
	getHandle(hit) {
		for (const { batch } of this.levels) {
			for (const page of batch.pages) {
				if (page.mesh === hit?.object) return page.handles[hit.instanceId]?.owner ?? null;
			}
		}
		return null;
	}

	/** Обновить видимость и передать изменения на GPU. offset вычитается до округления в Float32. */
	update(camera, viewportHeight, offset = this._zero) {
		if (!(viewportHeight > 0) || !Number.isFinite(viewportHeight)) throw new RangeError('InstancedLOD: viewportHeight');
		camera.updateWorldMatrix(true, false);
		this.parent?.updateWorldMatrix(true, false);
		// При неподвижной камере статические группы не должны заново обходить все экземпляры.
		if (!this._dirty && this._height === viewportHeight && this._lod === this.lod && this._culling === this.culling &&
			this._offset.equals(offset) && this._view.equals(camera.matrixWorldInverse) &&
			this._projection.equals(camera.projectionMatrix) && this._coordinate === camera.coordinateSystem &&
			this._reversed === camera.reversedDepth && (!this.parent || this._parentWorld.equals(this.parent.matrixWorld))) {
			return this.visibleCount;
		}
		this._view.copy(camera.matrixWorldInverse);
		this._projection.copy(camera.projectionMatrix);
		this._height = viewportHeight;
		this._lod = this.lod;
		this._culling = this.culling;
		this._coordinate = camera.coordinateSystem;
		this._reversed = camera.reversedDepth;
		if (this.parent) this._parentWorld.copy(this.parent.matrixWorld);
		this._clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
		this._frustum.setFromProjectionMatrix(this._clip, camera.coordinateSystem, camera.reversedDepth);
		const changed = !this._offset.equals(offset);
		this._offset.copy(offset);
		const view = camera.matrixWorldInverse.elements;
		const scale = Math.abs(camera.projectionMatrix.elements[5]) * viewportHeight;
		for (const handle of this._objects) {
			const matrix = this._matrix.copy(handle.matrix);
			matrix.elements[12] -= offset.x;
			matrix.elements[13] -= offset.y;
			matrix.elements[14] -= offset.z;
			const sphere = this._sphere.copy(this.boundingSphere).applyMatrix4(matrix);
			if (this.parent) sphere.applyMatrix4(this.parent.matrixWorld);
			if (this.culling && !this._frustum.intersectsSphere(sphere)) {
				this._release(handle);
				continue;
			}
			let index = 0;
			if (this.lod && this.levels.length > 1) {
				const p = sphere.center;
				const depth = camera.isOrthographicCamera ? 1 :
					Math.max(camera.near, -(view[2]*p.x + view[6]*p.y + view[10]*p.z + view[14]));
				const pixels = sphere.radius * scale / depth;
				while (index + 1 < this.levels.length && pixels < this.levels[index].minPixels) index++;
			}
			const batch = this.levels[index].batch;
			if (handle.slot?.pool !== batch) {
				this._release(handle);
				handle.slot = batch.add(matrix, handle.color);
				handle.slot.owner = handle;
				this.visibleCount++;
			} else if (handle.dirty || changed) batch.setMatrix(handle.slot, matrix);
			handle.dirty = false;
		}
		for (const { batch } of this.levels) {
			for (const page of batch.pages) {
				page.mesh.visible = page.used > 0;
				// Raycaster вычислит границу страницы только при выборе мышью.
				if (page.dirtyMax >= page.dirtyMin) page.mesh.boundingSphere = null;
			}
			batch.flush();
		}
		this._dirty = false;
		return this.visibleCount;
	}

	dispose() {
		for (const handle of this._objects) handle.slot = null;
		this._objects.clear();
		this.visibleCount = 0;
		for (const { batch } of this.levels) batch.dispose();
	}
};

export {
	FrameProfiler, RegionStreamer, InstancedLOD,
	Engine, InstancedBatcher, CullGroup,
	FloatingOrigin, PlanarCamera,
	SunLight, SunLightShadow, PointLight, SunCycle,
	SUN_CASCADE_COUNT, SUN_CASCADE_FADE,
	getSunCascadeCount, setSunCascadeCount,
	getShadowQuality, setShadowQuality,
	SHADOW_QUALITY_PRESETS, SHADOW_QUALITY_ORDER, applyShadowQuality,
	SunShadowHelper,
	FirstPersonController, ViewModel, FloatingProps, Hud,
	InteractionSystem, TriggerVolume, Inventory, ObjectiveManager,
	ObjectPool, TweenManager, TF_EASING, CameraShake, WaypointPath, NpcController,
	installStylizedPatch, createStylizedMaterial, createGradientMap,
	installSunShadowPatch, TF_SUN_SHADOW_FN, TF_SHADOW_UNIFORMS,
	tfAddProgramCacheKey, tfRecordPatch, tfChainOnBeforeCompile, cloneMaterialPatched,
	DirectionalLight, SpotLight, LightManager, LIGHT_FLICKER, tfFlickerValue,
	createLightRig, installEmissivePatch, applyEmissiveOptions, EmissiveManager,
	TF_EMISSIVE_GLSL, TF_EMISSIVE_TIME, createEmissiveTexture, createEmissiveMaterial,
	EMISSIVE_TEXTURE_KINDS,
	FogManager, installFogPatch, TF_FOG_GLSL, FOG_PRESETS, FOG_PRESET_ORDER,
	ParticleManager, ParticleField, ParticleSystem, WeatherManager,
	EffectBatch, createAtmosphereMaterial, createStarfield,
	createParticleAtlas, createParticleMaterial, TFInstancedBufferGeometry,
	TF_TILE_PAD, TF_TILE_SCALE, TF_TILE_PAD_UV,
	TF_PARTICLES_GLSL_COMMON_VERT, TF_PARTICLES_SPRITE_VERT, TF_PARTICLES_STREAK_VERT,
	TF_PARTICLES_CPU_VERT, TF_PARTICLES_FRAG,
	TF_PSTRIDE, TF_P_POS, TF_P_VEL, TF_P_AGE, TF_P_INVLIFE, TF_P_SIZE0, TF_P_SIZE1,
	TF_P_ROT0, TF_P_ROTV, TF_P_C0, TF_P_C1, TF_P_ALPHA, TF_P_FADEIN, TF_P_DRAG,
	TF_P_GSCALE, TF_P_TILE, TF_P_STRETCH, TF_P_WINDF, TF_P_TURBA, TF_P_TURBF,
	TF_QUALITY_MUL, TF_QUALITY_ORDER, TF_QUALITY_TIERS,
	WEATHER_MODES, WEATHER_ORDER, defaultFogUniforms,
	createPRNG, SimplexNoise, fbm, SIMPLEX_GRAD3, SIMPLEX_F2, SIMPLEX_G2,
	Terrain, TerrainHeightfield, TERRAIN_SAND, TERRAIN_SNOW, TERRAIN_ROCK, TERRAIN_GRASS_A, TERRAIN_GRASS_B,
	RigidBody, SpatialHashGrid, PhysicsWorld,
	InputManager, AudioManager, AudioBus, SaveStore, Simulation, SimulationWorker,
	TF_FS_VERT, TF_AO_FRAG, TF_AO_BLUR_FRAG, TF_COMPOSITE_FRAG, TF_DEBUG_FRAG,
	TF_FXAA_FRAG, TF_NORMAL_VERT, TF_NORMAL_FRAG, PostPipeline,
	TF_VELOCITY_VERT, TF_VELOCITY_FRAG, TF_TAA_RESOLVE_FRAG, TF_TAA_BLIT_FRAG,
	TF_VELOCITY_LAYER, tfHalton,
	TF_RAYS_BRIGHT_FRAG, TF_RAYS_BLUR_FRAG, TF_FINAL_FRAG,
	TF_BLOOM_BRIGHT_FRAG, TF_BLOOM_BLUR_FRAG,
	TF_DITHER_PARS_GLSL, TF_DITHER_MAIN_GLSL, installDitherLODPatch, LODGroup,
	computeWorldSphere, CullBVH, SceneCuller,
	OcclusionCuller,
	MeshBVH, raycastMesh,
	StaticBatcher,
	buildTerrainWorkerSource, TerrainStreamer,
	TERRAIN_TEXTURE_KINDS, TF_TERRAIN_TEX_STYLE,
	createTerrainTexture, createTerrainNormalMap, createTerrainTextureSet, createTerrainSplatmap,
	tfNormalMapFromHeight,
	TF_TERRAIN_DETAIL_GLSL, TF_TERRAIN_DETAIL_VERT, TF_TERRAIN_SPLAT_GLSL,
	TF_TERRAIN_DETAIL_COLOR, TF_TERRAIN_DETAIL_ROUGH, TF_TERRAIN_DETAIL_NORMAL,
	createTerrainDetailUniforms, installTerrainDetailPatch, createTerrainMaterial,
	TF_SWAY_TIME, TF_SWAY_GLSL, TF_SWAY_VERT, installSwayPatch,
	createTreeGeometry, createRockGeometry, createBushGeometry, createGrassGeometry,
	createSwordGeometry, createFistGeometry, createFlowerGeometry, scatterProps, createModel,
	createModelSchema, validateModelRecipe, getModelPresets, getModelPreset, TF_MODEL_PRESETS,
	createGLTFCache, createAnimationBudget, createModelPrefab, createModelPrefabBatch, validateModelPrefab,
	createDetailMaterial, TF_DETAIL_DEFAULTS, TF_DETAIL_TYPES, TerrainDetailManager,
	TF_WATER_WAVES_GLSL, TF_WATER_REFLECTION_GLSL, TF_WATER_VERT, TF_WATER_FRAG, TF_WATER_DEFAULT_WAVES,
	createShoreHeightTexture, WaterSurface, PlanarReflection,
	createTerrainSystem,
	TF_SKY_VERT, TF_SKY_FRAG, TF_ATMOSPHERE_GLSL, SkyDome,
	TF_CLOUD_WRAP, TF_CLOUD_VERT, TF_CLOUD_FRAG, TF_CLOUD_DENSITY_GLSL, CloudLayer,
	createSkySystem, SKY_LOOK_PRESETS, createEnvironmentLighting
};
