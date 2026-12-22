import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera } from 'three';
import { FirstPersonController, InputManager, PhysicsWorld } from '../../threeForge.js';

function press(input, code) {
	let prevented = false;
	input._onKeyDown({ code, preventDefault() { prevented = true; } });
	return prevented;
}

test('телепорт останавливает движение и сбрасывает остаточное покачивание камеры', () => {
	for (const capsule of [null, { world: new PhysicsWorld() }]) {
		const input = new InputManager();
		const player = new FirstPersonController({ input, camera: new PerspectiveCamera(), capsule, groundFn: () => 0 });
		press(input, 'KeyW');
		player.teleport(0, 0, 0).update(.05);
		assert.ok(player.speedRatio > 0 && player.bobOffset !== 0);
		player.teleport(2, 0, 4);
		assert.deepEqual(player.feet.toArray(), [2, 0, 4]);
		assert.equal(player.velocity.length(), 0);
		assert.equal(player.moveAxis.length(), 0);
		assert.equal(player.speedRatio, 0);
		assert.equal(player.bobOffset, 0);
		assert.equal(player.bobPhase, 0);
	}
});

test('замена осей освобождает старые клавиши, сохраняя общие привязки', () => {
	const input = new InputManager();
	input.pointerLocked = true;
	input.bindAxis('move', 'KeyA', 'KeyD').bind('use', 'KeyA');
	input.bindAxis('move', 'ArrowLeft', 'ArrowRight');
	assert.equal(press(input, 'KeyD'), false);
	assert.equal(press(input, 'KeyA'), true);
	assert.equal(press(input, 'ArrowRight'), true);
	assert.equal(input.axis('move'), 1);
	input.rebind('use', 'KeyF', 'Mouse0');
	assert.equal(input.isDown('use'), false);
	assert.equal(press(input, 'KeyA'), false);
	assert.equal(press(input, 'KeyF'), true);
	assert.equal(input.isPressed('use'), true);
	input.unbindAxis('move').unbind('use');
	assert.equal(press(input, 'ArrowRight'), false);
	assert.equal(input.axis('move'), 0);
	assert.equal(press(input, 'KeyF'), false);
});

test('игра → меню → игра: раздельные действия, оси, мышь и переходы кнопок', () => {
	const input = new InputManager();
	input.bind('use', 'KeyE', 'Mouse0').bindAxis('move', 'KeyA', 'KeyD');
	press(input, 'KeyE');
	press(input, 'KeyD');
	input._onMouseDown({ button: 0 });
	input._onMouseMove({ movementX: 16, movementY: 3 });
	input._onWheel({ deltaY: 5 });
	input.setContext('menu').bind('ok', 'KeyE', 'Mouse0').bindAxis('move', 'KeyW', 'KeyS');
	assert.equal(input.isKeyDown('KeyD'), false);
	assert.equal(input.isPressed('ok'), false);
	assert.equal(input.isDown('ok'), false);
	assert.equal(input.mouse.wheel, 0);
	assert.equal(input.consumeMouseDelta().length(), 0);
	input._onKeyUp({ code: 'KeyE' });
	input._onMouseUp({ button: 0 });
	assert.equal(input.isReleased('ok'), false);
	press(input, 'KeyW');
	press(input, 'KeyE');
	input.setContext('menu');
	assert.equal(input.axis('move'), -1);
	assert.equal(input.isPressed('ok'), true);
	assert.equal(input.isDown('use'), false);
	input.setContext('default');
	assert.equal(input.isDown('use'), false);
	assert.equal(input.isKeyDown('KeyW'), false);
	press(input, 'KeyD');
	assert.equal(input.axis('move'), 1);
	input.dispose();
	input.setContext('menu');
	press(input, 'KeyE');
	assert.equal(input.isDown('ok'), false);
});

test('удержание кнопки геймпада через смену контекста не активирует новое действие', t => {
	const button = { pressed: true };
	const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
	Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
		getGamepads: () => [{ connected: true, buttons: [button], axes: [] }],
	} });
	t.after(() => {
		if (original) Object.defineProperty(globalThis, 'navigator', original);
		else delete globalThis.navigator;
	});
	const input = new InputManager();
	input.bind('pause', 'Gamepad0');
	assert.equal(input.isPressed('pause'), true);
	input.setContext('menu').bind('ok', 'Gamepad0');
	assert.equal(input.isPressed('ok'), false);
	assert.equal(input.isDown('ok'), false);
	input.endFrame();
	button.pressed = false;
	assert.equal(input.isReleased('ok'), false);
	input.endFrame();
	button.pressed = true;
	assert.equal(input.isPressed('ok'), true);
	assert.equal(input.isDown('ok'), true);
	input.endFrame();
	navigator.getGamepads = () => { throw new DOMException('Gamepad unavailable', 'SecurityError'); };
	assert.equal(input.gamepad(), null);
	assert.equal(input.isReleased('ok'), true);
	input.setContext('default');
	press(input, 'KeyW');
	assert.equal(input.isKeyDown('KeyW'), true);
});
