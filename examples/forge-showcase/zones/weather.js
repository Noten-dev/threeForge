import * as THREE from 'three';
import { WeatherManager, WEATHER_MODES, ParticleManager, ParticleField, ParticleSystem } from 'threeforge';

export { WeatherManager, WEATHER_MODES, ParticleManager, ParticleField, ParticleSystem };

export const meta = {
	id: 'weather',
	label: 'Погода и частицы',
	spawn: [0, 260],
	description: 'Дождь/снег/гроза, GPU-поля и CPU-частицы'
};

const MODE_LABELS = {
	clear: 'Ясно',
	rain: 'Дождь',
	snow: 'Снег',
	storm: 'Гроза'
};

// Слайдер зоны: строка-подпись + range + текущее значение.
function createSlider(scope, body, labelText, min, max, step, value, format, onInput) {
	const caption = document.createElement('div');
	caption.className = 'ui-slider-label';

	const text = document.createElement('span');
	text.textContent = labelText;

	const out = document.createElement('span');
	out.className = 'ui-value';
	out.textContent = format(value);

	caption.appendChild(text);
	caption.appendChild(out);
	body.appendChild(caption);

	const input = document.createElement('input');
	input.type = 'range';
	input.className = 'ui-slider';
	input.min = String(min);
	input.max = String(max);
	input.step = String(step);
	input.value = String(value);
	input.setAttribute('aria-label', labelText);
	body.appendChild(input);

	scope.listen(input, 'input', () => {
		const v = Number(input.value);
		out.textContent = format(v);
		onInput(v);
	});

	return {
		set(v) {
			input.value = String(v);
			out.textContent = format(v);
		}
	};
}

export function build(ctx) {
	const scope = ctx.scope;
	const weather = ctx.weather;
	const particles = ctx.particles;
	const post = ctx.post;
	const spawnX = meta.spawn[0];
	const spawnZ = meta.spawn[1];
	const baseY = ctx.ground(spawnX, spawnZ);

	// ---------------------------------------------------------------- разметка
	const weatherBody = ctx.addSection('weather-zone', 'Зона: погода и частицы');

	const modeRow = document.createElement('div');
	modeRow.className = 'ui-btn-row';
	weatherBody.appendChild(modeRow);

	const modeButtons = new Map();
	const setModeActive = (mode) => {
		for (const [id, button] of modeButtons) {
			const on = id === mode;
			button.classList.toggle('active', on);
			button.setAttribute('aria-pressed', on ? 'true' : 'false');
		}
	};

	for (const mode of Object.keys(WEATHER_MODES)) {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'ui-btn';
		button.textContent = MODE_LABELS[mode] !== undefined ? MODE_LABELS[mode] : WEATHER_MODES[mode].label;
		button.title = 'WeatherManager.setMode(\'' + mode + '\')';
		ctx.registerButton(button, () => {
			weather.setMode(mode);
			setModeActive(mode);
		});
		modeButtons.set(mode, button);
		modeRow.appendChild(button);
	}
	setModeActive(weather.mode);

	scope.listen(weather, 'mode', (event) => {
		if (event !== null && event !== undefined && typeof event.mode === 'string') {
			setModeActive(event.mode);
		}
	});

	const settings = weather.getSettings();
	const weatherTitle = document.createElement('div');
	weatherTitle.className = 'ui-section-title';
	weatherTitle.textContent = 'Настройки осадков';
	weatherBody.appendChild(weatherTitle);
	createSlider(scope, weatherBody, 'Сила осадков', 0, 1, 0.01, settings.intensity,
		v => Math.round(v * 100) + '%', v => weather.configure({ intensity: v }));
	const windSpeedSlider = createSlider(scope, weatherBody, 'Скорость ветра', 0, 25, 0.1, settings.wind.speed ?? weather.windSpeed,
		v => v.toFixed(1) + ' м/с', v => weather.configure({ wind: { speed: v } }));
	const windDirectionSlider = createSlider(scope, weatherBody, 'Направление ветра', 0, 360, 1, ((weather.windAngle * 180 / Math.PI) % 360 + 360) % 360,
		v => v.toFixed(0) + '°', v => weather.configure({ wind: { direction: v } }));
	const autoWind = document.createElement('button');
	autoWind.type = 'button'; autoWind.className = 'ui-btn'; autoWind.textContent = 'Автоветер';
	ctx.registerButton(autoWind, () => {
		weather.configure({ wind: { speed: null, direction: null } });
		weather.update(0);
		windSpeedSlider.set(weather.windSpeed);
		windDirectionSlider.set(((weather.windAngle * 180 / Math.PI) % 360 + 360) % 360);
	});
	weatherBody.appendChild(autoWind);
	createSlider(scope, weatherBody, 'Порывы ветра', 0, 1, 0.01, settings.wind.gusts,
		v => Math.round(v * 100) + '%', v => weather.configure({ wind: { gusts: v } }));
	createSlider(scope, weatherBody, 'Скорость дождя', 0, 40, 0.5, settings.rain.speed,
		v => v.toFixed(1) + ' м/с', v => weather.configure({ rain: { speed: v } }));
	createSlider(scope, weatherBody, 'Длина капель', 0.05, 2, 0.05, settings.rain.length,
		v => v.toFixed(2) + ' м', v => weather.configure({ rain: { length: v } }));
	createSlider(scope, weatherBody, 'Размер снежинок', 0.02, 0.6, 0.01, settings.snow.size[1],
		v => v.toFixed(2) + ' м', v => weather.configure({ snow: { size: [v / 3, v] } }));
	createSlider(scope, weatherBody, 'Скорость снега', 0, 5, 0.05, settings.snow.speed,
		v => v.toFixed(2) + ' м/с', v => weather.configure({ snow: { speed: v } }));
	createSlider(scope, weatherBody, 'Кружение снега', 0, 3, 0.05, settings.snow.sway,
		v => v.toFixed(2) + ' м', v => weather.configure({ snow: { sway: v } }));
	createSlider(scope, weatherBody, 'Брызги дождя', 0, 500, 10, settings.splashRate,
		v => v.toFixed(0) + '/с', v => weather.configure({ splashRate: v }));

	// ---------------------------------------------------------------- GPU-поле
	const field = particles.createField({
		mode: 'sprite',
		additive: false,
		color: new THREE.Color(0xcfe0ff),
		opacity: 0.55,
		size: [0.24, 0.34],
		fall: 9,
		sway: [0.6, 0.9],
		edgeFade: 0.55,
		tile: 0,
		box: [80, 60, 80],
		capacity: 24000,
		budget: 18000,
		seed: 4177
	});
	scope.defer(() => particles.destroyField(field));
	field.setIntensity(0);

	const fieldTitle = document.createElement('div');
	fieldTitle.className = 'ui-section-title';
	fieldTitle.textContent = 'GPU-поле (ParticleField)';
	weatherBody.appendChild(fieldTitle);

	createSlider(
		scope, weatherBody, 'Интенсивность', 0, 1, 0.01, 0,
		v => Math.round(v * 100) + '%',
		v => field.setIntensity(v)
	);

	createSlider(
		scope, weatherBody, 'Бюджет', 0, 24000, 500, 18000,
		v => String(Math.round(v)),
		v => field.setBudget(v)
	);

	createSlider(
		scope, weatherBody, 'Бокс', 20, 200, 5, 80,
		v => v.toFixed(0) + ' м',
		v => field.setBox(v, v * 0.75, v)
	);

	// ---------------------------------------------------------------- CPU-система
	const sys = particles.createSystem({ capacity: 512, additive: true });
	scope.defer(() => particles.destroySystem(sys));

	const sparksPosition = new THREE.Vector3(spawnX, baseY + 4, spawnZ);
	const emitter = sys.addEmitter({
		position: sparksPosition,
		rate: 40,
		maxPerStep: 16,
		life: { min: 0.6, max: 1.6 },
		size0: 0.16,
		size1: 0.0,
		speed: { min: 2, max: 5 },
		spreadRadius: 0.6,
		color0: new THREE.Color(0.9, 0.7, 0.3),
		color1: new THREE.Color(0.5, 0.1, 0.0),
		drag: 1.1,
		gravityScale: 0.4
	});
	emitter.enabled = true;

	const systemTitle = document.createElement('div');
	systemTitle.className = 'ui-section-title';
	systemTitle.textContent = 'CPU-частицы (ParticleSystem)';
	weatherBody.appendChild(systemTitle);

	const burstConfig = {
		position: new THREE.Vector3(spawnX, baseY + 3, spawnZ),
		life: 1,
		speed: 8,
		color0: new THREE.Color(1, 1, 0.6),
		size0: 0.2
	};

	const actionRow = document.createElement('div');
	actionRow.className = 'ui-btn-row';
	weatherBody.appendChild(actionRow);

	const burstButton = document.createElement('button');
	burstButton.type = 'button';
	burstButton.className = 'ui-btn';
	burstButton.textContent = 'Burst';
	burstButton.title = 'Залп CPU-частиц (120 шт.)';
	ctx.registerButton(burstButton, () => sys.burst(burstConfig, 120));
	actionRow.appendChild(burstButton);

	const jumpButton = document.createElement('button');
	jumpButton.type = 'button';
	jumpButton.className = 'ui-btn';
	jumpButton.textContent = 'К частицам';
	jumpButton.title = 'Телепорт к демо-точке зоны';
	ctx.registerButton(jumpButton, () => ctx.teleport(spawnX, spawnZ));
	actionRow.appendChild(jumpButton);

	const emitterLabel = document.createElement('label');
	emitterLabel.className = 'ui-check';
	const emitterCheckbox = document.createElement('input');
	emitterCheckbox.type = 'checkbox';
	const emitterText = document.createElement('span');
	emitterText.textContent = 'Непрерывный эмиттер';
	emitterLabel.appendChild(emitterCheckbox);
	emitterLabel.appendChild(emitterText);
	weatherBody.appendChild(emitterLabel);
	ctx.registerToggle(emitterCheckbox, () => emitter.enabled === true, on => { emitter.enabled = on; });

	// ---------------------------------------------------------------- маркер
	const marker = new THREE.Group();
	marker.position.set(spawnX, baseY, spawnZ);

	const pedestalGeo = scope.own(new THREE.CylinderGeometry(1.6, 2.0, 0.5, 12));
	const pedestalMat = scope.own(new THREE.MeshStandardMaterial({
		color: 0x2a2f3a,
		roughness: 0.9,
		metalness: 0.1
	}));
	const pedestal = new THREE.Mesh(pedestalGeo, pedestalMat);
	pedestal.position.y = 0.25;
	pedestal.receiveShadow = true;
	marker.add(pedestal);

	const ringGeo = scope.own(new THREE.TorusGeometry(1.45, 0.06, 8, 36));
	const ringMat = scope.own(new THREE.MeshBasicMaterial({ color: 0xffa040 }));
	const ring = new THREE.Mesh(ringGeo, ringMat);
	ring.rotation.x = Math.PI * 0.5;
	ring.position.y = 0.62;
	marker.add(ring);

	scope.add(ctx.scene, marker);
	scope.defer(() => post.untrackObject(marker));
	post.trackObject(marker);

	let markerTime = 0;
	const markerSystem = {
		update(dt) {
			markerTime += dt;
			ring.rotation.z = markerTime * 0.7;
			ring.position.y = 0.62 + Math.sin(markerTime * 1.8) * 0.08;
		}
	};
	scope.system(markerSystem, 45);

	// ---------------------------------------------------------------- статистика
	ctx.registerStat(() => 'Погода: ' + weather.mode);
	ctx.registerStat(() => 'Ветер: ' + weather.windSpeed.toFixed(1) + ' м/с');
	ctx.registerStat(() => 'GPU-поле: ' + Math.round(field.intensity * 100) + '% / ' + field.geometry.instanceCount);
	ctx.registerStat(() => 'CPU-частицы: ' + sys.live + ' / ' + sys.capacity);
}
