import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera, Object3D, Mesh, BoxGeometry } from 'three';
import {
	Engine, InputManager, InteractionSystem, TriggerVolume, Inventory, ObjectiveManager
} from '../../threeForge.js';

test('InteractionSystem: proximity focus, prompt, priority and remove', () => {
	const camera = new PerspectiveCamera(60, 1, 0.1, 100);
	camera.position.set(0, 0, 0);
	const near = new Object3D();
	near.position.set(0, 0, -2);
	const other = new Object3D();
	other.position.set(0, 1, -2);
	const far = new Object3D();
	far.position.set(0, 0, -4);
	const system = new InteractionSystem({ camera, range: 3 });
	const focus = [];
	system.addEventListener('focuschange', event => focus.push(event.focus));
	const calls = [];
	const nearItem = system.add(near, { label: 'Дверь', onInteract: item => calls.push(item) });
	system.add(far, { label: 'Дальний' });
	const otherItem = system.add(other, { label: 'Сундук', priority: 5 });
	system.update();
	assert.equal(system.current, otherItem, 'приоритет побеждает ближайший объект');
	assert.equal(system.getPrompt(), 'Сундук');
	assert.equal(system.interact(), true);
	assert.equal(calls.length, 0, 'у приоритетного нет обработчика');
	otherItem.enabled = false;
	system.update();
	assert.equal(system.current, nearItem);
	assert.equal(system.getPrompt(), 'Дверь');
	assert.equal(system.interact(), true);
	assert.equal(calls.length, 1);
	assert.equal(calls[0], nearItem);
	assert.equal(focus.at(-1), nearItem);
	system.remove(nearItem);
	system.update();
	assert.equal(system.current, null, 'дальний объект за пределами range');
	assert.equal(system.interact(), false);
	system.setEnabled(false);
	assert.equal(system.current, null);
});

test('InteractionSystem: raycast mode maps a child mesh to its registered group', () => {
	const camera = new PerspectiveCamera(60, 1, 0.1, 100);
	camera.position.set(0, 0, 0);
	camera.lookAt(0, 0, -1);
	const group = new Object3D();
	group.position.set(0, 0, -2);
	const child = new Mesh(new BoxGeometry(1, 1, 1));
	group.add(child);
	const behind = new Mesh(new BoxGeometry(1, 1, 1));
	behind.position.set(0, 0, -4);
	const system = new InteractionSystem({ camera, mode: 'raycast', range: 10 });
	const groupItem = system.add(group, { label: 'Группа' });
	system.add(behind, { label: 'Сзади' });
	system.update();
	assert.equal(system.current, groupItem);
	assert.equal(system.getPrompt(), 'Группа');
});

test('InteractionSystem: input action and Engine attachment', () => {
	const camera = new PerspectiveCamera(60, 1, 0.1, 100);
	const input = new InputManager();
	input.bind('interact', 'KeyE');
	const target = new Object3D();
	target.position.set(0, 0, -1);
	const system = new InteractionSystem({ camera, input, range: 3 });
	let count = 0;
	system.add(target, { label: 'Рычаг', onInteract: () => count++ });
	const engine = new Engine({});
	system.attach(engine, 5);
	assert.equal(engine.systems.length, 1);
	input._onKeyDown({ code: 'KeyE' });
	engine.step(1 / 60);
	assert.equal(count, 1);
	input.endFrame();
	engine.step(1 / 60);
	assert.equal(count, 1, 'нажатие обрабатывается один раз');
	system.detach();
	assert.equal(engine.systems.length, 0);
});

test('TriggerVolume: box enter/exit, sphere, once and Engine attachment', () => {
	const target = new Object3D();
	target.position.set(0, 0, 0);
	const trigger = new TriggerVolume({ shape: 'box', size: [2, 2, 2], targets: [target] });
	const events = [];
	trigger.addEventListener('enter', event => events.push('enter:' + (event.object === target)));
	trigger.addEventListener('exit', event => events.push('exit:' + (event.object === target)));
	trigger.update();
	assert.deepEqual(events, ['enter:true']);
	target.position.set(3, 0, 0);
	trigger.update();
	assert.deepEqual(events, ['enter:true', 'exit:true']);
	target.position.set(0, 0, 0);
	trigger.update();
	assert.equal(events.at(-1), 'enter:true');

	const once = new TriggerVolume({ shape: 'box', size: [1, 1, 1], targets: [target], once: true });
	const onceEvents = [];
	once.addEventListener('enter', () => onceEvents.push('enter'));
	once.update();
	once.update();
	assert.deepEqual(onceEvents, ['enter']);
	assert.equal(once.enabled, false);

	const sphere = new TriggerVolume({ shape: 'sphere', radius: 1 });
	const point = new Object3D();
	point.position.set(0.5, 0, 0);
	assert.equal(sphere.contains(point), true);
	point.position.set(2, 0, 0);
	assert.equal(sphere.contains(point), false);
	assert.throws(() => new TriggerVolume({ shape: 'sphere', radius: 0 }), /radius/);

	const engine = new Engine({});
	trigger.attach(engine, 30);
	assert.equal(engine.systems.length, 1);
	engine.step(1 / 60);
	trigger.detach();
	assert.equal(engine.systems.length, 0);
});

test('Inventory: stacks, capacity, events and JSON roundtrip', () => {
	const inventory = new Inventory({ capacity: 2, maxStack: 5 });
	const events = [];
	for (const type of ['add', 'remove', 'full', 'change', 'clear']) {
		inventory.addEventListener(type, event => events.push(type + ':' + event.item));
	}
	assert.equal(inventory.add('stone', 3), 3);
	assert.equal(inventory.add('stone', 4), 2, 'maxStack ограничивает добавление');
	assert.equal(inventory.count('stone'), 5);
	assert.equal(inventory.add('wood', 1), 1);
	assert.equal(inventory.add('iron', 1), 0, 'capacity ограничивает число предметов');
	assert.equal(inventory.has('stone', 5), true);
	assert.equal(inventory.has('stone', 6), false);
	assert.equal(inventory.remove('stone', 2), 2);
	assert.equal(inventory.remove('stone', 9), 3);
	assert.equal(inventory.count('stone'), 0);
	assert.equal(inventory.remove('stone', 1), 0);
	const json = JSON.parse(JSON.stringify(inventory.toJSON()));
	assert.deepEqual(json, { items: [{ item: 'wood', count: 1 }] });
	const restored = Inventory.fromJSON(json, { capacity: 2, maxStack: 5 });
	assert.equal(restored.count('wood'), 1);
	assert.throws(() => inventory.add('', 1), /имя предмета/);
	assert.throws(() => inventory.add('x', 0), /количество/);
	assert.throws(() => Inventory.fromJSON({ items: [{ item: 'x', count: 1 }, { item: 'x', count: 2 }] }), /повтор/);
	assert.throws(() => Inventory.fromJSON({ items: [{ item: 'x', count: 99 }] }, { maxStack: 5 }), /maxStack/);
	events.length = 0;
	inventory.clear();
	assert.ok(events.includes('clear:null'));
});

test('ObjectiveManager: progress, completion, optional goals and JSON', () => {
	const manager = new ObjectiveManager();
	const events = [];
	for (const type of ['progress', 'complete', 'allcomplete']) manager.addEventListener(type, event => events.push(type));
	const main = manager.add('find', { title: 'Найти', target: 3 });
	const bonus = manager.add('bonus', { title: 'Бонус', target: 1, optional: true });
	assert.equal(manager.isComplete('find'), false);
	manager.progress('find', 2);
	assert.equal(main.count, 2);
	assert.equal(manager.isComplete('find'), false);
	manager.progress('find', 5);
	assert.equal(main.count, 3);
	assert.equal(manager.isComplete('find'), true);
	assert.equal(events.filter(event => event === 'complete').length, 1);
	assert.equal(manager.allComplete(), true, 'необязательная цель не блокирует завершение');
	assert.ok(events.includes('allcomplete'));
	manager.progress('find', 1);
	assert.equal(events.filter(event => event === 'complete').length, 1, 'завершение не дублируется');
	manager.progress('bonus', 1);
	assert.equal(bonus.completed, true);
	const json = JSON.parse(JSON.stringify(manager.toJSON()));
	assert.equal(json.objectives.length, 2);
	const restored = ObjectiveManager.fromJSON(json);
	assert.equal(restored.isComplete('find'), true);
	assert.equal(restored.get('bonus').optional, true);
	manager.reset();
	assert.equal(manager.isComplete('find'), false);
	assert.equal(manager.get('find').count, 0);
	assert.throws(() => manager.add('find', {}), /уже существует/);
	assert.throws(() => manager.progress('missing', 1), /неизвестная/);
	assert.throws(() => manager.add('bad', { target: 0 }), /target/);
});

test('gameplay loop: сундук даёт ключ, триггер ворот завершает цель', () => {
	const camera = new PerspectiveCamera(60, 1, 0.1, 100);
	const input = new InputManager();
	input.bind('interact', 'KeyE');
	const engine = new Engine({});
	const inventory = new Inventory();
	const objectives = new ObjectiveManager();
	objectives.add('find-key', { title: 'Найти ключ', target: 1 });
	objectives.add('open-gate', { title: 'Открыть ворота', target: 1 });

	const chest = new Object3D();
	chest.position.set(0, 0, -2);
	const gate = new Object3D();
	gate.position.set(0, 0, 5);
	let opened = false;

	const interactions = new InteractionSystem({ camera, input, range: 3 });
	interactions.add(chest, {
		label: 'Сундук',
		onInteract: () => {
			inventory.add('key', 1);
			objectives.progress('find-key', 1);
		}
	});
	interactions.attach(engine, 20);

	const trigger = new TriggerVolume({
		shape: 'box', position: [0, 0, 0], size: [2, 2, 2], targets: [gate]
	});
	trigger.addEventListener('enter', () => {
		if (inventory.has('key')) {
			opened = true;
			objectives.progress('open-gate', 1);
		}
	});
	trigger.attach(engine, 30);

	engine.step(1 / 60);
	assert.equal(opened, false, 'без ключа ворота не открываются');
	input._onKeyDown({ code: 'KeyE' });
	engine.step(1 / 60);
	assert.equal(inventory.count('key'), 1);
	assert.equal(objectives.isComplete('find-key'), true);
	input.endFrame();

	gate.position.set(0, 0, 0);
	engine.step(1 / 60);
	assert.equal(opened, true);
	assert.equal(objectives.isComplete('open-gate'), true);
	assert.equal(objectives.allComplete(), true);
	interactions.detach();
	trigger.detach();
});
