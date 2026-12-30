# ThreeForge: вход для агента

Текущая версия движка — в [VERSION](VERSION) и `API.json.engineVersion`. Для сложных сборок:
`components` + `parts[].use`, пресет `rover`, `npm run model:inspect -- --preset rover`.
Для готовых мешей: `npm run model:catalog -- search gltf`; затем `model:inspect`
и `model:preview` с `--catalog <id>@<версия>`.
Подробности — [MODELS.md](MODELS.md).

Этот документ отвечает на вопросы «что выбрать», «что передать», «что получить»
и «кто обновляет/освобождает объект». Точные сигнатуры, поля опций и методы:
[API.md](API.md), машиночитаемый индекс экспортов: [API.json](API.json).
Исполняемый пример интеграции: [Forge Showcase](../examples/forge-showcase.html).
Движок остаётся единым ESM-модулем; изменение документации не меняет публичные экспорты.

## 1. Маршрут работы

1. Найдите задачу в таблице ниже или экспорт в `API.json.exports`.
2. Прочитайте `features.inputs/result/lifecycle` и `exports.reference/jsdoc`.
   `parameters[].hasDefault` показывает наличие default в объявлении,
   **не** определяет обязательность аргумента или полей `options`. Например,
   параметр без default может принимать undefined. Обязательные поля описаны
   в контракте класса.
3. Откройте `exports.example.file` и строку `example.line`. `example.code` —
   реальный участок этого файла, а не отдельно поддерживаемая копия рецепта.
   Он исполняется в контексте сцены; нужные зависимости определены в entry или `ctx`.
4. Запустите `npm run serve`; откройте `/examples/forge-showcase.html?api=ИмяЭкспорта`.
   Кнопка «Показать в сцене» переводит камеру к демонстрации системы.
   Для `SaveStore` у группы есть `demo` вместо `zone`. Ссылка открывает «Последний сигнал».
5. Скопируйте нужный фрагмент вместе с зависимостями и teardown. Проверьте
   console, действие и внешний вид. Node-import не доказывает корректность WebGL.

`API.json` создаётся командой `npm run docs:build` из AST текущего модуля,
ручного API.md и файлов общей сцены. `npm run docs:check` обнаруживает рассинхронизацию.
Генератор не переписывает API.md и не угадывает типы/дефолты по именам параметров.
Старые номера строк в API.md исторические; `API.json.source/line` привязаны к текущему исходнику.

## 2. Общие типы и соглашения

| Данные | Формат и единицы |
|---|---|
| Время симуляции | `dt`, `h`, `duration` — секунды; `SunCycle.setTime(hours)` — часы 0..24 |
| Координаты | Y вверх; X/Z плоскость земли. Мировую единицу в примерах считаем метром |
| Углы | Радианы, кроме явно обозначенных градусов (`sunSizeDeg`, `WeatherManager.configure({wind:{direction}})`) |
| Физика / матрицы | Настоящие `THREE.Vector3`, `Quaternion`, `Matrix4`, `Box3`; массив не заменяет Vector3 с методами |
| Рецепт модели | JSON: `position:[x,y,z]`, `rotation:[rx,ry,rz]`, `scale:number` или `[sx,sy,sz]` |
| Цвет | Там, где принимается ColorRepresentation: число `0xff8844`, CSS-строка или `THREE.Color`. CPU-частицам передавайте `THREE.Color` |
| Высота земли | `world.groundHeight(x,z)` для видимой поверхности; `Terrain.height(x,z)` не учитывает `yOffset` фасада |
| Callback высоты | `(x:number,z:number)=>number`; передавайте функцию, а не результат вызова |
| `false` у подсистем | Фасады поддерживают `water:false`, `details:false`, `sky:false`, `clouds:false`. Пустой объект `{}` включает подсистему с дефолтами |
| Опциональные расширения | Кисть, grid collider, splatmap, reflection, refraction, atmosphere, moonPhase и cloud shadows включаются явно |

## 3. Выбор API по задаче

| Задача | API / обязательная связь | Где смотреть в общей сцене |
|---|---|---|
| Одновременная обработка команд | `Simulation({state,resolve,commit,update})`, `SaveStore` и `SimulationWorker` | [Модель стенда](../examples/space-benchmark/battle.js) и [порядок тика](SIMULATION.md) |
| Перемещение в XZ, орто, HUD | `PlanarCamera` в CSS-пикселях, `FloatingOrigin` до Float32 | [Большие миры](LARGE_WORLDS.md) |
| Выгрузка и инстансы | `RegionStreamer` и `InstancedLOD.update(camera,height,offset)` | [Модели сцены](../examples/space-benchmark/fleet.js) |
| Лучи, волны, частицы и фон | `EffectBatch`, `ParticleField`, `createStarfield`, `createAtmosphereMaterial` | [Рецепты эффектов](EFFECTS.md) |
| Профиль GPU и p99 | `FrameProfiler` с асинхронными запросами | [Space Benchmark](../examples/space-benchmark/README.md) |
| Цикл и профилирование | `Engine({renderer,scene,camera,profile:true})`; системы по priority | [entry](../examples/forge-showcase.js), `engine` |
| Инстансы, статическое слияние | `InstancedBatcher({geometry,material,parent})`, `StaticBatcher` | [core](../examples/forge-showcase/zones/core.js) |
| LOD и отсечение | `LODGroup`, `SceneCuller`, `OcclusionCuller`, `CullGroup`, `CullBVH`; нужна camera | core |
| Точный луч по мешу | `new MeshBVH(geometry)`, `raycastMesh(mesh,bvh,origin,direction,maxDistance)` | core |
| Солнце, луна, CSM | `createLightRig({scene,camera})`, `SunCycle`, `applyShadowQuality(name,{rig,lights})` | entry + [lighting](../examples/forge-showcase/zones/lighting.js) |
| Локальные источники / мерцание | `PointLight`, `SpotLight`, `DirectionalLight`, `LightManager` | lighting |
| Свечение / shader-патчи | `createEmissiveMaterial`, `EmissiveManager`, `cloneMaterialPatched`, `tfChainOnBeforeCompile` | lighting; цепочка патчей в API.md |
| Туман и осадки | `FogManager`, `WeatherManager({particles,fog,camera})`; ground + waterLevel | [weather](../examples/forge-showcase/zones/weather.js) |
| GPU и CPU частицы | `ParticleManager.createField/createSystem`; `ParticleSystem.addEmitter/burst` | weather |
| Процедурный мир | `createTerrainSystem({scene,camera,engine,...})`; `Terrain` + `TerrainStreamer` внутри | entry |
| Правка земли и grid collider | `edits:true`, `collision:{cellSize:2}`, `world.editHeight(...)` | [lab](../examples/forge-showcase/zones/lab.js), зелёная кисть |
| Покрытия / splat / текстуры | `splatmap:true`, `createTerrainMaterial`, `createTerrainTextureSet` | entry + образец материала в lab |
| Вода / отражение / глубина | `WaterSurface`, `PlanarReflection`, `createShoreHeightTexture`; renderer + post | бассейн в lab |
| Атмосфера / фаза луны | `createSkySystem`, `SkyDome`, `SKY_LOOK_PRESETS`; lights обязателен для настроений | entry + lab |
| Облака / слои / lowpoly / тени | `CloudLayer`, `clouds.layers`, `cloudShadows:{cloudLayer}` в материале | entry + lab |
| Физика / raycast / взрыв | `PhysicsWorld`, `RigidBody`, `SpatialHashGrid`; `fixedUpdate:h=>physics.step(h)` | [physics](../examples/forge-showcase/zones/physics.js) |
| Модели / примитивы / пресеты | `createModel`, `createModelSchema`, `validateModelRecipe`, `getModelPresets` | [props](../examples/forge-showcase/zones/props.js) + селектор всех пресетов в lab |
| Рассеивание / парение / toon | `scatterProps`, `FloatingProps`, `createStylizedMaterial`, геометрии растений/оружия | props |
| Первое лицо / HUD / вьюмодель | `InputManager`, `FirstPersonController`, `ViewModel`, `Hud` | entry + кнопка взмаха в lab |
| Взаимодействие / триггеры / инвентарь / цели / утилиты | `InteractionSystem`, `TriggerVolume`, `Inventory`, `ObjectiveManager`, `ObjectPool`, `TweenManager`, `CameraShake`, `WaypointPath`, `NpcController` | поддерживающий API; пример в QUICKSTART, проверка — `npm run test:gameplay` |
| Сохранения и перенос JSON | `SaveStore({game,version,validate})` через `new`. Проверить снимок до изменения сцены | [слоты](../examples/last-signal/saves.js) и [сюжет](../examples/last-signal/state.js) |
| Звук | `AudioManager.unlock/playTone/registerBuffer/loadBuffer/play` | кнопка пространственного тона в lab; загрузка файлов — API.md |
| Постобработка | `PostPipeline.attach(engine)`: SSAO/TAA/FXAA/bloom/rays/grade | переключатели общего UI |
| Шум и низкоуровневые данные | `createPRNG`, `SimplexNoise`, `fbm`; GLSL, константы, палитры | индекс API; используются соответствующими системами |

Покрытие намеренно различает **direct-call** (есть исполняемый вызов в сцене) и
**supporting-api** (вспомогательный экспорт, внутренний строительный блок или
ручной путь интеграции). Все подсистемы собраны в одном мире; это не заявление,
что каждая комбинация аргументов и каждый низкоуровневый метод имеют отдельный стенд.
Константы/GLSL не следует вызывать как функции. Загрузка внешнего аудиофайла требует
вашего URL; демонстрация тона работает без сети и ассетов.

## 4. Порядок сборки и обновления

```js
import * as THREE from 'three';
import * as TF from './threeForge.js';
// renderer, scene, camera созданы как в QUICKSTART.md.
const engine = new TF.Engine({ renderer, scene, camera });
const rig = TF.createLightRig({ scene, camera });
const fog = new TF.FogManager({ scene, camera, sunCycle: rig.cycle });
engine.addSystem(rig, -20);
engine.addSystem(fog, -15);

const physics = new TF.PhysicsWorld();
const physicsSystem = { fixedUpdate: h => physics.step(h) };
engine.addSystem(physicsSystem, -10);
const particles = new TF.ParticleManager({ scene, camera, fog });
engine.addSystem(particles);
const weather = new TF.WeatherManager({ particles, fog, camera });
engine.addSystem(weather, -1);
const post = new TF.PostPipeline({ renderer, scene, camera, fog });
post.attach(engine);

const world = TF.createTerrainSystem({
  scene, camera, engine, physics, fog, lights: rig,
  terrain: { seed: 7, waterLevel: -6 },
  streamer: { chunkSize: 64, viewDistance: 3, workers: 2 },
  edits: true, collision: { cellSize: 2 }, splatmap: true,
});
weather.waterLevel = world.waterLevel;
weather.setGround((x, z) => world.groundHeight(x, z));
const sky = TF.createSkySystem({
  scene, camera, engine, fog, lights: rig, weather, post, water: world.water,
});
engine.start();
```

- `Engine.addSystem` возвращает **engine**, не system. Храните регистрацию отдельно.
- `PhysicsWorld` не имеет `update`; передача его напрямую в `addSystem` не запустит физику.
- Фасады уже регистрируют свои подсистемы. Не добавляйте их второй раз.
- `PostPipeline.attach(engine)` подключает постобработку, `ViewModel.attach(engine)` — проход вьюмодели. Порядок вызовов не важен.
- Для IBL вызовите `TF.createEnvironmentLighting({ engine, sky: sky.sky, intensity: 0.35, updateInterval: 2 })` либо передайте загруженную `texture` вместо неба. Без интервала обновляйте через `refresh()` после смены атмосферы. Освободите IBL раньше источника и рендера. Свет складывается с ambient/hemi; [как настроить AO](API.md#createenvironmentlighting).
- `ParticleManager` обслуживает и fixedUpdate, и update. Не тикайте управляемые поля повторно.
- `InputManager.endFrame()` — после всех потребителей `pressed/released`.
- `input.setContext(name)` меняет набор действий и осей, `rebind` заменяет кнопки действия. При паузе отключите также контроллер.
- Куллеры запускайте после изменения камеры; motion vectors требуют `post.trackObject(mesh)`.
- После телепорта `post.resetHistory()`, иначе TAA смешает несвязанные кадры.
- Для загрузки сохранения сначала восстановите рельеф, коллайдеры, позицию и камеру. Затем `world.streamer.preload(1)` подготовит 3×3 чанка у фокуса синхронно. В кадровом цикле оставьте обычный `update`.

## 5. Контракты частых операций

### Модель

```js
const presets = TF.getModelPresets(); // [{name, description}, ...], не string[]
const recipe = TF.getModelPreset(presets[0].name); // независимая копия
const validation = TF.validateModelRecipe(recipe); // {ok:boolean, errors:...[]}
if (!validation.ok) throw new Error(JSON.stringify(validation.errors));
const model = TF.createModel({ ...recipe, anchor: 'base', position: [0, 0, 0] });
world.snapToGround(model);
scene.add(model);
// Позднее: scene.remove(model); model.dispose();
```

Полная схема каждого типа геометрии — `TF.createModelSchema().types`;
рецепты, mirror/repeat и владение материалами — [MODELS.md](MODELS.md).
Для готовых glTF/GLB используйте `TF.createGLTFCache()`:
`await cache.load(url)` → `asset.instantiate()` → `scene.add(instance.scene)`.
Для анимации: `instance.createAnimator({ walk: { clip: 'Walk' } })` →
`animator.play('walk')` → `animator.update(dt)` перед рендером (`dt` в секундах).
Ссылку `asset` и каждый экземпляр освобождайте отдельно. См. [контракт импорта](API.md#creategltfcacheoptions).
Для готового игрового объекта найдите `model:catalog -- search prefab`,
выгрузите `model:catalog -- export-prefab <id@версия>` и передайте JSON в
`await TF.createModelPrefab(input, { parent: scene, physics })`.
Для LOD задайте `prefab.lod`, проверьте число треугольников через `model:inspect`
и вызывайте `instance.updateLOD(camera)` перед рендером с основной камерой.
Для повторяющегося декора используйте `TF.createModelPrefabBatch(input, { placements, parent: scene })`:
один батч на модель и пространственный чанк. См. [статический батч](MODELS.md#батч-статических-копий).
Для множества анимированных экземпляров регистрируйте контроллеры в одном
`TF.createAnimationBudget({ maxUpdatesPerFrame })` на сцену вместо отдельных
систем `Engine`. См. [бюджет анимации](MODELS.md#бюджет-визуальной-анимации).
Пример и правила владения — [prefab из каталога](MODELS.md#prefab-игровой-объект-из-каталога).


### Правка террейна

```js
// Требуется edits:true в createTerrainSystem.
world.editHeight(128, 142, 9, 2, 'raise');
// x,z — центр; radius>0; raise/lower: |amount| в метрах;
// flatten/smooth: |amount| ограничивается 0..1 как сила смешивания.
world.clearEdits();
```

Вызов через фасад обновляет чанки, grid collider и splatmap, если они включены.
Один вызов `world.terrain.editHeight()` меняет только аналитический рельеф.
`TerrainHeightfield.height` интерполирует сетку: вне узлов она может отличаться
от аналитической высоты; выбирайте `cellSize` по требуемой точности.

### Физическое тело

```js
const body = physics.addBody({ shape: 'sphere', radius: 0.6, mass: 1,
  position: new THREE.Vector3(0, world.groundHeight(0, 0) + 8, 0) });
// В update вашей системы: mesh.position.copy(body.position).
const hit = physics.raycast(camera.position,
  camera.getWorldDirection(new THREE.Vector3()), 100);
if (hit) console.log(hit.point, hit.distance);
// Позднее: physics.removeBody(body); scene.remove(mesh); освободить geometry/material.
```

Физика не управляет Mesh и не симулирует поворот боксов: shape:'box' означает AABB.
Сенсоры (`sensor: true`) не толкают тела; включите `contactEvents: true` при создании
мира и подпишитесь на `contactenter`/`contactstay`/`contactexit`.
Для фильтрации используйте `collisionGroup`/`collisionMask`; запросы
`raycast` и `overlapBox` по умолчанию пропускают сенсоры. См. [контракт физики](API.md#physicsworld).

Чтобы игрок скользил вдоль стен и мог взбираться на ступени, передайте
`capsule: { world: physics }` в `FirstPersonController`. Обновляйте платформы
до шага контроллера. См. [настройки капсулы](API.md#firstpersoncontroller).

### Вода и атмосфера

```js
// До первого кадра выделите targets через post.setSize(widthPx, heightPx).
const water = new TF.WaterSurface({ level: 3, size: 16,
  reflection: { enabled: true, resolutionScale: 0.5 },
  refraction: { enabled: true, strength: 0.02, post } });
water.attachReflection(scene, renderer);
water.bindPostPipeline(post);
scene.add(water);
engine.addSystem(water, 30);
sky.setLook('coral-sunset', {}, { duration: 2 });
sky.blendLooks('clear-noon', 'coral-sunset', 0.5, { duration: 2 });
```

`refraction` здесь означает поглощение по depth texture, не полноценную трассировку
преломлённых лучей. `streaks`, `atmosphere`, `moonPhase` определяют вариант шейдера
при создании; произвольное поле в `configure()` не добавляет новый shader define.
Конкретные поддерживаемые параметры смотрите в сигнатуре/JSDoc и API.md.

### Звук и пользовательский жест

```js
button.addEventListener('click', () => {
  audio.unlock();
  audio.playTone({ freq: 440, duration: 0.3, gain: 0.15,
    position: new THREE.Vector3(0, 2, 0) });
});
// После unlock: await audio.loadBuffer('bell', '/assets/bell.ogg');
// const voice = audio.play('bell', {loop:true}); voice?.stop();
```

`ViewModel` имеет add/remove/update/renderPass/attach/detach, но не `swing()`.
Анимация взмаха в lab — обычная система Engine, меняющая rotation предмета.
У `ViewModel` собственная сцена: для освещаемых материалов добавьте свет в
`vm.scene`. Общий свет мира в эту сцену не переносится.

## 6. Автоматический доступ к сцене

После `window.__ready === true`:

```js
const app = window.__showcase;
app.find('WaterSurface');          // записи каталога, включая параметры/методы
app.show('WaterSurface', true);    // открыть контракт и показать зону
app.catalog.exports;              // все экспорты
app.zones;                        // id/label/spawn/description
app.errors;                       // [] при успешной сборке всех зон
app.context.world.groundHeight(0, 0);
app.lab.actions['terrain-raise']();
app.lab.actions['terrain-reset']();
app.lab.actions.model('windmill');
window.__dispose();               // идемпотентное завершение сцены
const { mountShowcase } = await import('/examples/forge-showcase.js');
await mountShowcase();            // повторная сборка в том же документе
```

Это диагностический интерфейс **демо**, а не дополнительные экспорты движка.
Не используйте ссылки на прежнюю сцену после завершения. При ошибке сборки
снимаются ресурсы только неудачной зоны; остальные доступны через `app.zones`,
а причина остаётся в `app.errors`.
Кнопки звука и захвата указателя требуют реального жеста пользователя.
`?zone=lab&shot=1&cam=wide` выбирает повторяемую обзорную камеру;
`?api=WaterSurface` выбирает запись справочника. В shot-режиме физика камеры
отключается, а мир продолжает симуляцию; это не замороженный снимок всех систем.

### Space Benchmark

Откройте `/examples/space-benchmark.html?manual&preset=high`. Дождитесь `window.__space`.
Выполните `__space.render(1/60)`, прочитайте `__space.stats()`. Для проверки хода
используйте `__space.sim`. Меняйте профиль через `configure`, и перечитывайте ссылки
на view и sim после каждой смены. Для замеров используйте `perf:space`, ручной
render с постоянной дельтой сам по себе не измеряет частоту реальных кадров.
После изменений запустите `npm run test:space` и `npm run test:space:webgl`.
Сверьте статус Worker, pending и аппаратную строку в [протоколе](../benchmarks/REPORT.md).
Для смены частоты системы см. [регистрацию и сохранение часов](SIMULATION.md#смена-частоты-обновлений).
В `?manual&preset=stress&regions&intense` проверьте `stats().regions`, `fire` и
`effects.dropped`. Координаты модели переводятся в кадр добавлением `view.shift`.
Отдельная сверка сети с перезапуском Worker запускается через `npm run perf:space:background`.

## 7. Владение ресурсами и проверки

Остановите Engine, снимите пользовательские системы и DOM-обработчики.
Освободите объекты зон, затем ViewModel/controller/input/audio/HUD,
sky, world, weather, particles, post, rig, Engine и renderer согласно зависимостям.
`removeSystem` не вызывает `dispose`. `ViewModel.clear()` не освобождает материалы
и геометрии предметов. Материал three.js не освобождает свои текстуры автоматически.
Внешние geometry/material/texture могут использоваться несколькими объектами:
освобождайте их один раз, после последнего потребителя.

Перед PR запустите быстрый набор, а для изменений рендера — GLSL и WebGL:

```sh
npm test
npm run shaders
npm run test:showcase:webgl
```

Последняя команда поднимает свой локальный сервер, собирает **все шесть зон**,
проверяет изменение рельефа и коллайдера, сброс, все пресеты моделей,
атмосферу, переключатели воды/облаков, переходы между зонами, поиск, сочетание
TAA/лучей/погоды/качества теней, звук по клику, мобильную ширину, обычный вход
и повторный dispose. Ошибки/предупреждения браузера приводят к провалу.
Кадры сохраняются в `/tmp/threeforge-showcase`; визуально проверьте их после теста.
