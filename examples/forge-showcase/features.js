/** Навигатор общей сцены. Контракты групп дополняют точные сигнатуры API.json. */
export const features = [
	{ id: 'engine', title: 'Цикл и системы', zone: 'hub', source: 'examples/forge-showcase.js',
		purpose: 'Согласует фиксированную симуляцию, обновление кадра и рендер.',
		inputs: 'Engine({renderer: WebGLRenderer, scene: Scene, camera: Camera}); addSystem({fixedUpdate?, update?}, priority:number). Время в секундах.',
		result: 'Engine; stats и getProfile() дают диагностику. Системы выполняются по возрастанию priority.',
		lifecycle: 'start() после сборки. removeSystem(system) не вызывает dispose(); остановите Engine и освободите системы отдельно.' },
	{ id: 'core', title: 'Батчинг, LOD, отсечение, BVH', zone: 'core', source: 'examples/forge-showcase/zones/core.js',
		purpose: 'Уменьшает число draw calls и видимых объектов; ускоряет поиск пересечения луча с мешем.',
		inputs: 'InstancedBatcher: geometry + material обязательны, parent — Object3D. add(Matrix4, color) → handle. Куллерам нужна camera; MeshBVH строится по BufferGeometry.',
		result: 'Пул инстансов, уровни детализации, статистика куллеров; raycastMesh возвращает попадание или null.',
		lifecycle: 'После изменений инстансов flush(). Обновляйте куллеры после камеры. Снимайте системы; dispose() батчера не освобождает переданные geometry/material.' },
	{ id: 'lighting', title: 'Свет, CSM, emissive, патчи', zone: 'lighting', source: 'examples/forge-showcase/zones/lighting.js',
		purpose: 'Дневной цикл, солнце/луна, локальные источники, бюджет теней и анимированное свечение.',
		inputs: 'createLightRig({scene, camera}); LightManager({scene, camera}); renderer.shadowMap.enabled=true. applyShadowQuality(name,{rig,lights}); installSunShadowPatch добавляет фильтрацию ThreeForge.',
		result: 'rig.sun/hemi/moon/cycle; менеджер отбирает локальные источники. Emissive повышает яркость материала, bloom даёт ореол.',
		lifecycle: 'addSystem(rig/LightManager/EmissiveManager). Для копии патченного материала cloneMaterialPatched(). Освободите менеджеры и риг при выходе.' },
	{ id: 'weather', title: 'Туман, погода, GPU/CPU частицы', zone: 'weather', source: 'examples/forge-showcase/zones/weather.js',
		purpose: 'Меняет видимость, осадки, ветер и молнии; GPU-поле для массовых частиц, CPU-система для эмиттеров/залпов.',
		inputs: 'ParticleManager({scene,camera,fog}); WeatherManager({particles,fog,camera,waterLevel}); setGround((x,z)=>world.groundHeight(x,z)). setMode: clear/rain/snow/storm.',
		result: 'createField(options) → ParticleField; createSystem(options) → ParticleSystem; configure() меняет форму осадков без пересоздания.',
		lifecycle: 'Менеджеры регистрируются один раз в Engine. Поля/системы менеджера отдельно не тикают. destroyField/destroySystem; weather.dispose() раньше particles.dispose().' },
	{ id: 'physics', title: 'Физика тел и рельефа', zone: 'physics', source: 'examples/forge-showcase/zones/physics.js',
		purpose: 'Симулирует сферы и AABB-боксы, контакты с землёй, импульсы, взрыв и raycast.',
		inputs: 'addBody({shape:"sphere",radius,mass,position:Vector3}) или {shape:"box",halfExtents:Vector3,...}. mass:0 — статика. gravity:Vector3.',
		result: 'RigidBody с position/velocity; меш синхронизирует вызывающий. raycast(origin, direction, maxDistance) → hit|null; direction нормализован.',
		lifecycle: 'engine.addSystem({fixedUpdate:h=>physics.step(h)},-10). Это не вращательная rigid-body физика: боксы остаются AABB. removeBody()/clear() не удаляют меши.' },
	{ id: 'terrain', title: 'Террейн, покрытия, растительность', zone: 'lab', source: 'examples/forge-showcase/zones/lab.js',
		purpose: 'Строит потоковый мир из шума, детали и текстуры; кисть меняет рельеф, коллайдер и splat-карту.',
		inputs: 'createTerrainSystem({scene,camera,engine,physics,fog,lights,terrain:{seed,...},streamer:{...},edits:true,collision:{cellSize:2},splatmap:true}).',
		result: 'Фасад world: terrain/streamer/material/details/water; groundHeight(x,z) учитывает yOffset. editHeight(x,z,radius,amount,mode) доступен только при edits.',
		lifecycle: 'Фасад сам регистрирует подсистемы. Меняйте высоты через world.editHeight, а не только Terrain. world.dispose() снимает Workers, системы и собственные ресурсы.' },
	{ id: 'water', title: 'Волны, берег, отражение, глубина', zone: 'lab', source: 'examples/forge-showcase/zones/lab.js',
		purpose: 'Рисует воду с аналитическими волнами, береговой пеной, planar-отражением и поглощением по глубине.',
		inputs: 'WaterSurface({level,size,reflection:{enabled:true},refraction:{enabled:true}}); attachReflection(scene,renderer); bindPostPipeline(post). Нужны перспективная камера и WebGL.',
		result: 'WaterSurface — Mesh; heightAt(x,z,time) возвращает поверхность волн. createShoreHeightTexture(terrain,{...}) → DataTexture.',
		lifecycle: 'scene.add(water), engine.addSystem(water). Отражение рендерится автоматически; не вызывайте render повторно. water.dispose(); внешнюю shore texture освободите отдельно.' },
	{ id: 'sky', title: 'Небо, атмосфера, облака', zone: 'lab', source: 'examples/forge-showcase/zones/lab.js',
		purpose: 'Солнце, фазы луны, звёзды, атмосферное рассеяние, слои облаков и плавная смена настроения.',
		inputs: 'createSkySystem({scene,camera,engine,lights,fog,weather,post,water,sky:{atmosphere:{enabled:true},moonPhase:{enabled:true}},clouds:{layers:[...]}}).',
		result: 'sky.sky:SkyDome, sky.clouds:CloudLayer, cloudLayers; setLook(name,overrides,{duration}) / blendLooks(a,b,0..1). Имена из SKY_LOOK_PRESETS.',
		lifecycle: 'Фасад регистрирует свой tick. Для света нужен lights/sunCycle. Для теней облаков материал террейна создавайте с cloudShadows:{cloudLayer:sky.clouds}. sky.dispose() до world/rig.' },
	{ id: 'render', title: 'Постобработка', zone: 'hub', source: 'examples/forge-showcase.js',
		purpose: 'SSAO, TAA, FXAA, bloom, god-rays и цветокоррекция на общей сцене.',
		inputs: 'PostPipeline({renderer,scene,camera,fog,ao:{lights:{hemi,sun,moon}}}); затем post.attach(engine). setAO/setTAA принимают объекты настроек.',
		result: 'Pipeline подключается к автоматическому рендеру Engine. trackObject(mesh) регистрирует движущиеся объекты для motion vectors TAA.',
		lifecycle: 'Не addSystem(post). После телепорта resetHistory(). Порядок подключения PostPipeline и ViewModel не важен. На выходе untrackObject, detach/dispose.' },
	{ id: 'models', title: 'Модели, материалы и рассеивание', zone: 'props', source: 'examples/forge-showcase/zones/props.js',
		purpose: 'Создаёт геометрии и составные модели из JSON-рецептов, стилизует материалы, расставляет и анимирует пропсы.',
		inputs: 'createModel(recipe); type/geometry или parts/materials, position:[x,y,z], rotation:[rx,ry,rz] в радианах, scale:number|[x,y,z]. Сначала validateModelRecipe(recipe).',
		result: 'createModel → THREE.Group с dispose(); getModelPreset(name) → независимая копия рецепта. scatterProps → {group,...}; геометрии → BufferGeometry.',
		lifecycle: 'scene.add(model); вращаемые детали доступны по getObjectByName. model.dispose() освобождает своё; внешние материалы остаются у владельца. FloatingProps нужно обновлять/отцеплять.' },
	{ id: 'scale', title: 'Большие миры и отбор экземпляров', demo: 'examples/space-benchmark.html', source: 'examples/space-benchmark/fleet.js',
		purpose: 'Переводит глобальные координаты в локальные, дозирует смену областей и выбирает LOD каждого экземпляра.',
		inputs: 'InstancedLOD({parent,levels:[{geometry,material,minPixels},…]}). Передайте матрицы add и setMatrix. Для смены областей нужны синхронные load и unload.',
		result: 'update(camera,height,offset) возвращает число отобранных экземпляров. getHandle связывает пересечение с объектом.',
		lifecycle: 'Сначала обновите камеру. Передавайте offset до округления координат. После dispose освободите внешние геометрии и материалы.' },
	{ id: 'planar', title: 'Камера 2.5D и профилирование', demo: 'examples/space-benchmark.html', source: 'examples/space-benchmark/main.js',
		purpose: 'Перемещает камеру над XZ и собирает скользящий профиль кадров.',
		inputs: 'PlanarCamera({camera,width,height,distance}). Размеры в CSS-пикселях. FrameProfiler({renderer,capacity}) собирает миллисекунды.',
		result: 'project и unproject связывают координаты сцены и указателя. snapshot возвращает среднее, p50, p95, p99 и максимум каждой серии.',
		lifecycle: 'Обновляйте камеру до выбора LOD. beginGPU/endGPU окружают отрисовку, dispose удаляет запросы.' },
	{ id: 'sim', title: 'Независимые часы и команды', demo: 'examples/space-benchmark.html', source: 'examples/space-benchmark/battle.js',
		purpose: 'Исполняет команды одного тика на общем снимке, поддерживает фазы и очередь.',
		inputs: 'Simulation({state,seed,resolve,commit,update}). Состояние и команды должны переноситься в JSON.',
		result: 'step и advance возвращают число шагов. snapshot сохраняет данные, часы, очередь и генератор случайных чисел.',
		lifecycle: 'Один источник времени. Код обработчиков восстанавливает приложение. dispose снимает подписки.' },
	{ id: 'background', title: 'Фоновые расчёты', demo: 'examples/space-benchmark.html', source: 'examples/space-benchmark/background.js',
		purpose: 'Объединяет запросы к модульному Worker и при ошибке переключает расчёт на основной поток.',
		inputs: 'SimulationWorker({url,init,fallback}). Обе реализации принимают возрастающий абсолютный номер тика.',
		result: 'stats содержит статус, отставание, значение и время последнего расчёта.',
		lifecycle: 'advanceTo(tick) обновляет цель. После перемотки пересоздайте Worker. dispose завершает поток.' },
	{ id: 'effects', title: 'Составные эффекты и окружение', demo: 'examples/space-benchmark.html', source: 'examples/space-benchmark/environment.js',
		purpose: 'Строит фон без горизонта, атмосферную оболочку и ограниченные по количеству эффекты.',
		inputs: 'createStarfield({count,seed}), createAtmosphereMaterial({color,lightDirection}), EffectBatch({parent,capacity}).',
		result: 'Группа, материал и пакет эффектов. Методы пакета копируют координаты, возвращают сам пакет и допускают цепочки.',
		lifecycle: 'Вызовите update(dt) после эмиссии и перед рендером. У каждого результата свой dispose.' },
	{ id: 'saves', title: 'Сохранения', demo: 'examples/last-signal.html', source: 'examples/last-signal/saves.js',
		purpose: 'Сохраняет прогресс игры в слотах браузера и проверяет переносимые файлы JSON.',
		inputs: 'new SaveStore({game, version, validate}). Задайте постоянное имя игры, версию данных и функцию проверки.',
		result: 'save/load работают с IndexedDB. encode/decode переносят состояние через JSON. В «Последнем сигнале» нажмите Esc и выберите «Сохранения».',
		lifecycle: 'Дождитесь сохранения перед выходом. Соединения закрываются автоматически. При ошибке загрузки оставьте текущую игру без изменений.' },
	{ id: 'gameplay', title: 'Ввод, камера, игровые системы, звук', zone: 'lab', source: 'examples/forge-showcase/zones/lab.js',
		purpose: 'Первое лицо, захват мыши, ходьба по рельефу, взаимодействие, триггеры, инвентарь, цели, вьюмодель, HUD, пул объектов, твины, тряска камеры и позиционный звук.',
		inputs: 'InputManager(canvas).connect(); FirstPersonController({camera,input,groundFn}); ViewModel({camera}); AudioManager().setListener(camera). InteractionSystem({camera,input}); TriggerVolume({shape,size,position,targets}); new Inventory(); new ObjectiveManager().',
		result: 'Контроллер двигает камеру; ViewModel рисует предмет поверх мира; Hud меняет DOM. InteractionSystem выбирает объект и вызывает interact(); TriggerVolume шлёт enter/exit; Inventory/ObjectiveManager сериализуются в JSON. ObjectPool переиспользует объекты, TweenManager анимирует числа/свойства, CameraShake добавляет травму. audio.createBus("sfx").',
		lifecycle: 'Pointer lock и audio.unlock() — из жеста пользователя. input.endFrame() после всех читателей ввода. InteractionSystem/TriggerVolume можно attach(engine) и detach(). ctl/vm.detach(), input/audio/hud.dispose().' }
];

/** Группы экспортов; вспомогательные GLSL/константы относятся к использующей их системе. */
export function featureFor(name) {
	if (/^(Engine)$/.test(name)) return 'engine';
	if (/^(InstancedLOD|RegionStreamer|FloatingOrigin)$/.test(name)) return 'scale';
	if (/^(PlanarCamera|FrameProfiler)$/.test(name)) return 'planar';
	if (name === 'Simulation') return 'sim';
	if (name === 'SimulationWorker') return 'background';
	if (/^(createStarfield|EffectBatch|createAtmosphereMaterial)$/.test(name)) return 'effects';
	if (name === 'SaveStore') return 'saves';
	if (/^(InstancedBatcher|CullGroup|StaticBatcher|LODGroup|CullBVH|SceneCuller|OcclusionCuller|MeshBVH|raycastMesh|computeWorldSphere|installDither|TF_DITHER)/.test(name)) return 'core';
	if (/^(FirstPersonController|ViewModel|Hud|InputManager|AudioManager|AudioBus|InteractionSystem|TriggerVolume|Inventory|ObjectiveManager|ObjectPool|TweenManager|TF_EASING|CameraShake|WaypointPath|NpcController)$/.test(name)) return 'gameplay';
	if (/^(RigidBody|SpatialHashGrid|PhysicsWorld)$/.test(name)) return 'physics';
	if (/^(createGLTFCache|createAnimationBudget|createModel|validateModel|getModel|TF_MODEL|createGradient|installStylized|createStylized|createSword|createFist|createFlower|createTree|createRock|createBush|createGrass|scatterProps|FloatingProps)/.test(name)) return 'models';
	if (/^(WaterSurface|PlanarReflection|createShore|TF_WATER)/.test(name)) return 'water';
	if (/^(SkyDome|CloudLayer|createSky|SKY_|TF_SKY|TF_CLOUD|TF_ATMOSPHERE)/.test(name)) return 'sky';
	if (/^(Terrain|createTerrain|buildTerrain|tfNormalMap|installTerrain|createDetail|installSway|TF_TERRAIN|TERRAIN_|TF_DETAIL|TF_SWAY|createPRNG|SimplexNoise|fbm|SIMPLEX)/.test(name)) return 'terrain';
	if (/^(FogManager|installFog|FOG_|TF_FOG|Particle|Weather|createParticle|WEATHER_|defaultFog|TFInstanced|TF_TILE|TF_PARTICLES|TF_PSTRIDE|TF_P_|TF_QUALITY)/.test(name)) return 'weather';
	if (/^(PostPipeline|tfHalton|TF_FS_|TF_AO_|TF_COMPOSITE|TF_DEBUG|TF_FXAA|TF_NORMAL|TF_VELOCITY|TF_TAA|TF_RAYS|TF_FINAL|TF_BLOOM)/.test(name)) return 'render';
	if (name === 'createEnvironmentLighting') return 'lighting';
	if (/^(Sun|PointLight|DirectionalLight|SpotLight|LightManager|EmissiveManager|createLight|createEmissive|installEmissive|applyEmissive|EMISSIVE_|LIGHT_|tfFlicker|SUN_|getSun|setSun|getShadow|setShadow|applyShadow|SHADOW_|installSun|TF_SUN|TF_SHADOW|TF_EMISSIVE|tfAdd|tfRecord|tfChain|cloneMaterial)/.test(name)) return 'lighting';
	throw new Error('Нет группы API: ' + name);
}
