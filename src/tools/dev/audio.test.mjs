import assert from 'node:assert/strict';
import test from 'node:test';
import { Object3D } from 'three';
import { AudioBus, AudioManager } from '../../threeForge.js';

function makeParam(value = 1) {
	return {
		value,
		setTargetAtTime(next) { this.value = next; },
		setValueAtTime(next) { this.value = next; },
		exponentialRampToValueAtTime(next) { this.value = next; }
	};
}

function makeContext() {
	const gain = () => ({ gain: makeParam(1), connect() { }, disconnect() { } });
	const source = () => ({
		buffer: null, loop: false, playbackRate: { value: 1 },
		connect() { }, disconnect() { }, start() { }, stop() { }, onended: null
	});
	const oscillator = () => ({
		type: 'sine',
		frequency: { setValueAtTime() { }, exponentialRampToValueAtTime() { } },
		connect() { }, disconnect() { }, start() { }, stop() { }, onended: null
	});
	return {
		currentTime: 0, state: 'running', sampleRate: 48000, destination: {},
		createGain: gain,
		createBufferSource: source,
		createOscillator: oscillator,
		createPanner: () => ({
			panningModel: '', distanceModel: '', refDistance: 1,
			positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 },
			setPosition() { }, connect() { }, disconnect() { }
		}),
		createBuffer: (channels, length) => ({ getChannelData: () => new Float32Array(length) }),
		decodeAudioData: async () => ({}),
		resume() { }, close() { },
		listener: {
			positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 },
			forwardX: { value: 0 }, forwardY: { value: 0 }, forwardZ: { value: 0 },
			setPosition() { }, setOrientation() { }
		}
	};
}

test('AudioBus: громкость, mute и подключение', () => {
	const context = makeContext();
	const destination = {};
	const bus = new AudioBus(context, destination, { volume: 0.5 });
	assert.equal(bus.volume, 0.5);
	assert.equal(bus.gain.gain.value, 0.5);
	bus.setMuted(true);
	assert.equal(bus.gain.gain.value, 0);
	bus.setMuted(false);
	assert.equal(bus.gain.gain.value, 0.5);
	bus.setVolume(1.5);
	assert.equal(bus.gain.gain.value, 1.5);
	assert.throws(() => bus.setVolume(-1), /громкость/);
	assert.throws(() => bus.setVolume(Number.NaN), /громкость/);
	bus.dispose();
	assert.equal(bus.gain, null);
});

test('AudioManager: шины, маршрутизация и подсчёт голосов', t => {
	const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: { AudioContext: function() { return makeContext(); } }
	});
	t.after(() => {
		if (original) Object.defineProperty(globalThis, 'window', original);
		else delete globalThis.window;
	});

	const audio = new AudioManager({ masterVolume: 0.8 });
	audio.unlock();
	assert.ok(audio.ctx !== null);
	assert.equal(audio.master.gain.value, 0.8);

	const sfx = audio.createBus('sfx', { volume: 0.25 });
	assert.ok(sfx !== null);
	assert.equal(audio.bus('sfx'), sfx);
	assert.equal(sfx.volume, 0.25);
	assert.equal(audio.createBus('sfx', { volume: 0.5 }).volume, 0.5, 'повторное создание обновляет шину');
	assert.throws(() => audio.createBus(''), /имя шины/);
	assert.throws(() => audio.createBus(42), /имя шины/);
	audio.setVolume(0.9);
	assert.equal(audio.master.gain.value, 0.9);
	assert.throws(() => audio.setVolume(-1), /громкость/);

	audio.registerBuffer('noise', {});
	const ambient = audio.playAmbient('noise', { gain: 0.2, bus: 'sfx' });
	assert.ok(ambient !== null);
	assert.equal(audio._voices, 1);
	ambient.stop();
	assert.equal(audio._voices, 0);

	audio.playTone({ freq: 440, duration: 0.01, bus: 'sfx' });
	assert.equal(audio._voices, 1);
	const cleanup = [...audio._active][0];
	assert.equal(typeof cleanup, 'function');
	cleanup();
	assert.equal(audio._voices, 0);

	audio.removeBus('sfx');
	assert.equal(audio.bus('sfx'), null);
	audio.dispose();
	assert.equal(audio.ctx, null);
	assert.equal(audio._buses.size, 0);
	assert.equal(audio._voices, 0);
});

test('AudioManager: позиционные звуки следуют за объектом и останавливаются', t => {
	const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: { AudioContext: function() { return makeContext(); } }
	});
	t.after(() => {
		if (original) Object.defineProperty(globalThis, 'window', original);
		else delete globalThis.window;
	});

	const audio = new AudioManager();
	audio.unlock();
	audio.registerBuffer('noise', {});

	const emitter = new Object3D();
	emitter.position.set(1, 2, 3);
	const ambient = audio.playAmbient('noise', { position: emitter, gain: 0.2 });
	assert.ok(ambient !== null);
	assert.ok(ambient.panner !== null);
	assert.equal(ambient.panner.positionX.value, 1);
	assert.equal(audio._spatial.size, 1);
	emitter.position.set(4, 5, 6);
	audio.update();
	assert.equal(ambient.panner.positionX.value, 4, 'panner follows the object');
	assert.equal(audio.stopObject(emitter), 1);
	assert.equal(audio._voices, 0);
	assert.equal(audio._spatial.size, 0);

	const sampleEmitter = new Object3D();
	sampleEmitter.position.set(1, 1, 1);
	const sample = audio.play('noise', { position: sampleEmitter });
	assert.ok(sample !== null);
	assert.equal(audio._spatial.size, 1);
	assert.equal(audio.stopObject(sampleEmitter), 1);

	const toneEmitter = new Object3D();
	toneEmitter.position.set(2, 0, 0);
	audio.playTone({ duration: 1, position: toneEmitter });
	assert.equal(audio._spatial.size, 1);
	toneEmitter.position.set(7, 0, 0);
	audio.update();
	assert.equal([...audio._spatial][0].panner.positionX.value, 7);
	assert.equal(audio.stopObject(toneEmitter), 1);
	assert.equal(audio._spatial.size, 0);

	audio.dispose();
});
