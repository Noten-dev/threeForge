# ThreeForge Engine — справочник API

Единый **ESM-модуль** для **three.js r186** (единственный импорт — `three`, других зависимостей нет).
Файл: `threeForge.js`. Все системы **опциональны**: подключайте только то, что нужно.

Актуальные сигнатуры всех экспортов и публичных методов — в [API.json](API.json). Команда `npm run docs:check` проверяет синхронизацию. Начните с [AGENT_GUIDE.md](AGENT_GUIDE.md), где описаны входы, выходы и жизненный цикл систем.

> **v2.7 Shadow Overhaul**: каскады 1–4 (`setSunCascadeCount`), тиры PCF и soft-режим
> (`setShadowQuality`), пресеты (`applyShadowQuality`), лунные тени, бюджет обновлений
> `LightManager`, отладочный `SunShadowHelper`. Дефолты совпадают с v2.6 — см. [CHANGELOG.md](CHANGELOG.md).

> **v3.0 Terrain, Water, Sky**: рантайм-правки высот (`Terrain.editHeight`), сеточный
> heightfield-коллайдер (`TerrainHeightfield`, `PhysicsWorld.setHeightfieldGrid`),
> splat-карты покрытий (`createTerrainSplatmap`, `TF_TERRAIN_SPLAT_GLSL`), planar-отражение
> (`PlanarReflection`, `TF_WATER_REFLECTION_GLSL`) и depth-based преломление воды,
> Preetham-атмосфера (`TF_ATMOSPHERE_GLSL`), фазы луны и тени облаков
> (`TF_CLOUD_DENSITY_GLSL`). Все фичи **нейтральны по умолчанию (off)** — см. [CHANGELOG.md](CHANGELOG.md).

> **v2.8 Gameplay Kit**: стилизованный toon-материал с rim (`createStylizedMaterial`),
> FP-контроллер (`FirstPersonController`), вьюмодель (`ViewModel`), рассеивание пропсов
> (`scatterProps`), процедурные меч/кулак/цветок, тип детали `flower`, парящие объекты
> (`FloatingProps`), DOM-`Hud`, кино-грейд `PostPipeline` (виньетка/насыщенность/тон).
> Дефолты нейтральны — см. [CHANGELOG.md](CHANGELOG.md). Демо: `examples/sword-field.html`.

> Сопутствующие документы: [QUICKSTART.md](QUICKSTART.md) — рабочие примеры интеграции;
> [CHANGELOG.md](CHANGELOG.md) — история исправлений (метки T/L/R/S/N/M в комментариях кода).

## Оглавление

- [Интеграция](#интеграция)
- [Большие миры и симуляция](#большие-миры-и-симуляция)
- [Обзор экспортов](#обзор-экспортов)
- [Часть 1: ядро](#часть-1-ядро)
- [Часть 1.5: свет и тени](#часть-15-свет-и-тени)
- [Часть 1.55: гигиена шейдерных патчей](#часть-155-гигиена-шейдерных-патчей)
- [Часть 1.58: Gameplay Kit (v2.8)](#часть-158-gameplay-kit-v28)
- [Часть 1.6: источники света, LightManager, emissive](#часть-16-источники-света-lightmanager-emissive)
- [Часть 1.75: туман](#часть-175-туман)
- [Часть 1.9: частицы и погода](#часть-19-частицы-и-погода)
- [Часть 2: шум, террейн, физика, ввод, звук](#часть-2-шум-террейн-физика-ввод-звук)
- [Часть 3: продвинутый рендеринг](#часть-3-продвинутый-рендеринг)
- [Часть 4: игровой террейн](#часть-4-игровой-террейн)
- [Часть 5: небо](#часть-5-небо)

## Интеграция

### Подключение

Модуль импортирует `three` как bare-specifier — в браузере нужна import map (или сборщик: Vite/webpack/Rollup — достаточно положить файл в проект и импортировать):

```html
<script type="importmap">
{
  "imports": {
    "three": "https://unpkg.com/three@0.186.0/build/three.module.js",
    "threeforge": "./threeForge.js"
  }
}
</script>
<script type="module">
import * as THREE from 'three';
import { Engine, createLightRig, PhysicsWorld } from 'threeforge';
</script>
```

### Контракт систем Engine

`engine.addSystem(system, priority)` принимает любой объект с опциональными методами:

```js
{
  fixedUpdate(h, engine) {},      // строгий фиксированный шаг (физика)
  update(dt, alpha, engine) {}    // каждый кадр; alpha ∈ [0,1) — интерполяция
}
```

Системы вызываются в порядке `priority` (меньше — раньше). Большинство менеджеров движка
(`FogManager`, `WeatherManager`, `ParticleManager`, `SunCycle`, фасады `createTerrainSystem`/`createSkySystem`)
уже соответствуют контракту или имеют совместимый `update(dt)` — подключайте их через `addSystem`.
`InputManager.attach(engine)` автоматически вызывает `endFrame()` после обновления систем; `detach()` отменяет регистрацию. При ручном управлении продолжайте вызывать `endFrame()` самостоятельно. Событие `pointerlockerror` сообщает об ошибке захвата указателя.

Для геймпада привяжите оси через `input.bindAxis`: `moveX` (вправо положительно), `moveZ` (назад положительно), `lookX` и `lookY` (вправо и вниз положительно). `FirstPersonController` с `dragToLook: true` позволяет смотреть перетаскиванием с зажатой левой кнопкой внутри элемента ввода, если указатель не захвачен. Он сохраняет аналоговую величину и использует `lookSpeed` в радианах в секунду (по умолчанию 2).

`AudioManager` можно зарегистрировать через `engine.addSystem(audio)` после `audio.setListener(camera)`: его `update()` синхронизирует слушателя каждый кадр.

`PhysicsWorld` — исключение: у него `step(dt)`, оборачивайте: `engine.addSystem({ fixedUpdate: h => physics.step(h) })`.

### Типовая иерархия систем (приоритеты)

| Система | Роль | Куда |
|---|---|---|
| `SunCycle` / риг `createLightRig` | время суток, свет | `update(dt)` |
| `PhysicsWorld` | симуляция тел | `fixedUpdate(h)` |
| `TerrainStreamer` | чанки террейна | `update(dt)` (внутренний бюджет) |
| `FogManager` | туман (пресеты, авто, погода) | `update(dt)` |
| `WeatherManager` | погода: осадки, ветер, молнии | `update(dt)` |
| `ParticleManager` | частицы (GPU/CPU) | `fixedUpdate(h)` + `update(dt, alpha, engine)` |
| `SceneCuller` / `OcclusionCuller` | отсечение невидимого | `update(dt)` |
| `PostPipeline` | постобработка | `attach(engine)` — подключает основной пайплайн |

Фасады `createTerrainSystem` и `createSkySystem` связывают всё автоматически (см. их описания и QUICKSTART).

## Обзор экспортов

- **Большие миры и симуляция** (10) — `Simulation`, `SimulationWorker`, `PlanarCamera`, `FloatingOrigin`, `RegionStreamer`, `InstancedLOD`, `FrameProfiler`, `EffectBatch`, `createStarfield`, `createAtmosphereMaterial`
- **часть 1: ядро** (3): `Engine`, `InstancedBatcher`, `CullGroup`
- **часть 1.5: свет и тени** (17): `SunLight`, `SunLightShadow`, `PointLight`, `SunCycle`, `SUN_CASCADE_COUNT`, `SUN_CASCADE_FADE`, `getSunCascadeCount`, `setSunCascadeCount`, `getShadowQuality`, `setShadowQuality`, `SHADOW_QUALITY_PRESETS`, `SHADOW_QUALITY_ORDER`, `applyShadowQuality`, `SunShadowHelper`, `installSunShadowPatch`, `TF_SUN_SHADOW_FN`, `TF_SHADOW_UNIFORMS`
- **часть 1.55: гигиена шейдерных патчей** (4): `tfAddProgramCacheKey`, `tfRecordPatch`, `tfChainOnBeforeCompile`, `cloneMaterialPatched`
- **часть 1.58: Gameplay Kit** (22): `FirstPersonController`, `ViewModel`, `scatterProps`, `FloatingProps`, `createGradientMap`, `installStylizedPatch`, `createStylizedMaterial`, `createSwordGeometry`, `createFistGeometry`, `createFlowerGeometry`, `Hud`, `createModel`, `InteractionSystem`, `TriggerVolume`, `Inventory`, `ObjectiveManager`, `ObjectPool`, `TweenManager`, `TF_EASING`, `CameraShake`, `WaypointPath`, `NpcController`
- **модели v2: рецепты и инструменты агента** (5): `createModelSchema`, `validateModelRecipe`, `getModelPresets`, `getModelPreset`, `TF_MODEL_PRESETS`
- **импорт моделей и prefab** (5): `createGLTFCache`, `createAnimationBudget`, `createModelPrefab`, `createModelPrefabBatch`, `validateModelPrefab`
- **часть 1.6: источники света, LightManager, emissive** (14): `DirectionalLight`, `SpotLight`, `LightManager`, `LIGHT_FLICKER`, `tfFlickerValue`, `createLightRig`, `installEmissivePatch`, `applyEmissiveOptions`, `EmissiveManager`, `TF_EMISSIVE_GLSL`, `TF_EMISSIVE_TIME`, `createEmissiveTexture`, `createEmissiveMaterial`, `EMISSIVE_TEXTURE_KINDS`
- **часть 1.75: туман** (5): `FogManager`, `installFogPatch`, `TF_FOG_GLSL`, `FOG_PRESETS`, `FOG_PRESET_ORDER`
- **часть 1.9: частицы и погода** (41): `ParticleManager`, `ParticleField`, `ParticleSystem`, `WeatherManager`, `createParticleAtlas`, `createParticleMaterial`, `TFInstancedBufferGeometry`, `TF_TILE_PAD`, `TF_TILE_SCALE`, `TF_TILE_PAD_UV`, `TF_PARTICLES_GLSL_COMMON_VERT`, `TF_PARTICLES_SPRITE_VERT`, `TF_PARTICLES_STREAK_VERT`, `TF_PARTICLES_CPU_VERT`, `TF_PARTICLES_FRAG`, `TF_PSTRIDE`, `TF_P_POS`, `TF_P_VEL`, `TF_P_AGE`, `TF_P_INVLIFE`, `TF_P_SIZE0`, `TF_P_SIZE1`, `TF_P_ROT0`, `TF_P_ROTV`, `TF_P_C0`, `TF_P_C1`, `TF_P_ALPHA`, `TF_P_FADEIN`, `TF_P_DRAG`, `TF_P_GSCALE`, `TF_P_TILE`, `TF_P_STRETCH`, `TF_P_WINDF`, `TF_P_TURBA`, `TF_P_TURBF`, `TF_QUALITY_MUL`, `TF_QUALITY_ORDER`, `TF_QUALITY_TIERS`, `WEATHER_MODES`, `WEATHER_ORDER`, `defaultFogUniforms`
- **часть 2: шум, террейн, физика, ввод, звук, сохранения** (20): `createPRNG`, `SimplexNoise`, `fbm`, `SIMPLEX_GRAD3`, `SIMPLEX_F2`, `SIMPLEX_G2`, `Terrain`, `TerrainHeightfield`, `TERRAIN_SAND`, `TERRAIN_SNOW`, `TERRAIN_ROCK`, `TERRAIN_GRASS_A`, `TERRAIN_GRASS_B`, `RigidBody`, `SpatialHashGrid`, `PhysicsWorld`, `InputManager`, `AudioManager`, `AudioBus`, `SaveStore`
- **часть 3: продвинутый рендеринг** (33): `TF_FS_VERT`, `TF_AO_FRAG`, `TF_AO_BLUR_FRAG`, `TF_COMPOSITE_FRAG`, `TF_DEBUG_FRAG`, `TF_FXAA_FRAG`, `TF_NORMAL_VERT`, `TF_NORMAL_FRAG`, `PostPipeline`, `TF_VELOCITY_VERT`, `TF_VELOCITY_FRAG`, `TF_TAA_RESOLVE_FRAG`, `TF_TAA_BLIT_FRAG`, `TF_VELOCITY_LAYER`, `tfHalton`, `TF_RAYS_BRIGHT_FRAG`, `TF_RAYS_BLUR_FRAG`, `TF_FINAL_FRAG`, `TF_BLOOM_BRIGHT_FRAG`, `TF_BLOOM_BLUR_FRAG`, `TF_DITHER_PARS_GLSL`, `TF_DITHER_MAIN_GLSL`, `installDitherLODPatch`, `LODGroup`, `computeWorldSphere`, `CullBVH`, `SceneCuller`, `OcclusionCuller`, `MeshBVH`, `raycastMesh`, `StaticBatcher`, `buildTerrainWorkerSource`, `TerrainStreamer`
- **часть 4: игровой террейн** (37): `TERRAIN_TEXTURE_KINDS`, `TF_TERRAIN_TEX_STYLE`, `createTerrainTexture`, `createTerrainNormalMap`, `createTerrainTextureSet`, `createTerrainSplatmap`, `tfNormalMapFromHeight`, `TF_TERRAIN_DETAIL_GLSL`, `TF_TERRAIN_DETAIL_VERT`, `TF_TERRAIN_SPLAT_GLSL`, `TF_TERRAIN_DETAIL_COLOR`, `TF_TERRAIN_DETAIL_ROUGH`, `TF_TERRAIN_DETAIL_NORMAL`, `createTerrainDetailUniforms`, `installTerrainDetailPatch`, `createTerrainMaterial`, `TF_SWAY_TIME`, `TF_SWAY_GLSL`, `TF_SWAY_VERT`, `installSwayPatch`, `createTreeGeometry`, `createRockGeometry`, `createBushGeometry`, `createGrassGeometry`, `createDetailMaterial`, `TF_DETAIL_DEFAULTS`, `TF_DETAIL_TYPES`, `TerrainDetailManager`, `TF_WATER_WAVES_GLSL`, `TF_WATER_REFLECTION_GLSL`, `TF_WATER_VERT`, `TF_WATER_FRAG`, `TF_WATER_DEFAULT_WAVES`, `createShoreHeightTexture`, `WaterSurface`, `PlanarReflection`, `createTerrainSystem`
- **часть 5: небо** (11): `TF_SKY_VERT`, `TF_SKY_FRAG`, `TF_ATMOSPHERE_GLSL`, `SkyDome`, `TF_CLOUD_WRAP`, `TF_CLOUD_VERT`, `TF_CLOUD_FRAG`, `TF_CLOUD_DENSITY_GLSL`, `CloudLayer`, `createSkySystem`, `SKY_LOOK_PRESETS`
- **освещение окружением** (1): `createEnvironmentLighting`

## Часть 1: ядро

> ThreeForge Engine — часть 1: ядро (Engine + InstancedBatcher) Восстановлено из минифицированного бандла в читаемый вид + исправлены баги. Код находится внутри общей IIFE бандла three.js r186, поэтому используем читаемые алиасы для минифицированных классов библиотеки.

### Engine

*extends `EventDispatcher`; строка 36*

Игровой цикл с фиксированным шагом физики: `fixedUpdate(h)` систем вызывается с шагом `fixedTimeStep` секунд (аккумулятор, защита от «спирали смерти» — `maxSubSteps`, `maxFrameDelta`), `update(dt, alpha)` — каждый кадр; `alpha` — доля аккумулятора для интерполяции рендера. Работает через `renderer.setAnimationLoop` (если renderer задан) или rAF.

**`new Engine(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `fixedTimeStep` | `1 / 60` | фиксированный шаг симуляции, с |
| `maxSubSteps` | `5` | потолок fixed-шагов за один кадр (защита от «спирали смерти») |
| `maxFrameDelta` | `0.25` | Максимальная дельта одного кадра, с. Всё, что сверху, отбрасывается: после возврата на вкладку или долгой сборки чанков кадр не должен «проталкивать»… |
| `interpolation` | `true` | считать alpha — долю накопленного шага для интерполяции рендера |
| `renderer` | `null` | WebGLRenderer: цикл через renderer.setAnimationLoop + авто-рендер scene/camera (иначе rAF без рендера) |
| `scene` | `null` | THREE.Scene для авто-рендера |
| `camera` | `null` | камера для авто-рендера |
| `renderOverride` | `null` | функция `(engine, dt, alpha)`, заменяющая весь автоматический рендер кадра, включая PostPipeline и ViewModel |
| `profile` | `false` | per-system тайминги (EMA мс) в this._profile |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `addSystem(system, priority = 0)` | Регистрирует объект с fixedUpdate(h, engine) и/или update(dt, alpha, engine); priority — число, меньшие выполняются раньше. Повторная регистрация того же объекта игнорируется. Возвращает engine (this). |
| `removeSystem(system)` | Удаляет регистрацию переданного system по идентичности; dispose у системы не вызывает. |
| `start()` | Запускает цикл renderer.setAnimationLoop/rAF; повторный запуск безопасен. |
| `stop()` | Останавливает автоматические кадры, сохраняя системы и ресурсы. |
| `pause()` | Приостанавливает симуляцию. Кадры и `update` продолжаются, с `stats.simSteps === 0`. |
| `resume()` | Возобновляет симуляцию и обновляет таймер. |
| `step(h = this.fixedTimeStep)` | Один `fixedUpdate(h)` и один кадр, в том числе на паузе. Не расходует накопленное время `frame()`. Неположительный или неконечный шаг игнорируется. |
| `frame(dt)` | Один кадр с ЯВНОЙ дельтой времени. |
| `getProfile()` | снимок профиля систем, отсортированный по суммарной стоимости. |
| `resetProfile()` | Очищает накопленные per-system тайминги (для profile: true). |
| `dispose()` | Остановка цикла + освобождение всех ссылок. |

*Приватные (`_…`, не часть публичного контракта): 4 — `_tick`, `_simulate`, `_frame`, `_profRun`*

**События** (`EventDispatcher`): `start`, `stop`, `pause`, `resume`, `update`, `postrender`, `dispose`

### InstancedBatcher

*строка 306*

InstancedBatcher — пул инстансов поверх THREE.InstancedMesh со «страницами». - add(matrix, color) -> handle; remove(handle) — swap-remove (O(1), плотный массив инстансов, без «дыр»). - Частичная загрузка на GPU: батчер помечает только изменённый диапазон слотов (dirtyMin..dirtyMax) и загружает его через updateRanges — вместо полного bufferSubData на весь pageSize каждый кадр. - frustum culling: собственная растущая boundingSphere на страницу (обновляется из AABB всех инстансов; периодический computeBounds() сжимает её обратно). ИСПРАВЛЕНО (критические баги оригинала в remove()/add()): 1)…

**`new InstancedBatcher(options)`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `pageSize` | `16384` | number: положительное целое, максимум инстансов в одной GPU-странице. |
| `parent` | `null` | THREE.Object3D или null: куда автоматически добавлять созданные меши. |
| `bounds` | `'grow'` |'grow' расширяет bounds при добавлении/движении; 'none' отключает frustum culling страниц. |
| `useColor` | `false` | boolean: выделять instanceColor и разрешить индивидуальные цвета инстансов. |
| `castShadow` | `false` | 'grow' \| 'none' |
| `receiveShadow` | `false` | boolean: меши принимают тени источников. |
| `frustumCulled` | `true` | boolean: разрешить отсечение мешей страниц камерой. |
| `geometry` | — | THREE.BufferGeometry, обязательная геометрия инстансов; владелец — вызывающий. |
| `material` | — | THREE.Material, материал рендера; должен соответствовать геометрии и её атрибутам. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `add(matrix, color = null)` | matrix: THREE.Matrix4 локально относительно parent; color: ColorRepresentation или null. Возвращает стабильный handle; после изменений вызовите flush(). |
| `setMatrix(handle, matrix, growBounds = true)` | handle от add(), matrix: Matrix4; growBounds=true расширяет bounds страницы. Возвращает this; нужен flush(). |
| `setTransform(handle, position, quaternion = null, scale = null)` | handle от add(); position/scale: Vector3, quaternion: Quaternion. null означает единичные поворот/масштаб. Нужен flush(). |
| `setColor(handle, color)` | Задаёт ColorRepresentation для handle; работает при useColor: true. После изменений нужен flush(). |
| `getMatrix(handle, out)` | Записывает матрицу инстанса в переданный THREE.Matrix4 out и возвращает out; невалидный handle даёт identity. |
| `remove(handle)` | Занятые слоты остаются плотными [0, used) — free-list не нужен. |
| `flush()` | Загружает на GPU только изменённые диапазоны матриц/цвета. |
| `computeBounds()` | Вызывать периодически, если инстансы двигаются (grow-only границы только растут). |
| `clear()` | Мгновенно удалить все инстансы (страницы и GPU-буферы сохраняются). |
| `get capacity()` | Суммарная выделенная вместимость страниц, число слотов (не число живых инстансов). |
| `get pageCount()` | Число выделенных InstancedMesh-страниц. |
| `forEachInstance(callback)` | Для каждого инстанса вызывает callback(matrix: Matrix4, pageIndex: number, slot: number). matrix — переиспользуемый scratch; для хранения клонируйте. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

*Приватные (`_…`, не часть публичного контракта): 5 — `_allocatePage`, `_validHandle`, `_markDirty`, `_markColorDirty`, `_growBounds`*

### CullGroup

*extends `Group`; строка 5802*

P5: скретч вместо matrixWorld.clone()

**Конструктор:** `new CullGroup()`

**Методы:**

| Сигнатура | Описание |
|---|---|
| `computeBoundingSphere()` | Пересчитывает boundingSphere по геометрии потомков; вызовите после изменений трансформаций. Возвращает this. |
| `setBoundingSphereFromWorldBox(box)` | box: THREE.Box3 в мировых координатах; обновляет сферу группы. Возвращает this. |
| `intersectsFrustum(frustum)` | frustum: THREE.Frustum; возвращает boolean пересечения с мировой сферой группы (без сферы — true). |
| `copy(source, recursive)` | Копирует настройки из экземпляра того же класса; recursive управляет копированием дочерних Object3D. Возвращает this. |

---

## Часть 1.5: свет и тени

> ThreeForge Engine — часть 1.5: свет и тени (SunLight + CSM, SunCycle) three.js r186 содержит ПОЛНУЮ поддержку каскадных теней SunLight на уровне рендерера (WebGLShadowMap: атлас вьюпортов и getCamera(i)/getFrustum(i); WebGLLights: sunShadowMatrix/sunShadowCascade; шейдеры: getSunShadow с выбором каскада по view-глубине и fade-блендингом), но сами классы источника в бандл не вошли. Ниже — порт эталонных SunLight/SunLightShadow из three@0.186.0 (examples/jsm/lights) на минифицированные алиасы бандла + минимальный PointLight + SunCycle (директор времени суток). Контракты рендерера (проверены по коду бандла): - WebGLShadowMap.render(shadows, scene, camera): shadow.getFrameExtents() -> Vector2…

### SunLight

*extends `Light`; строка 716*

SunLight — солнечный источник с направлением от `position` к началу координат. Число каскадов и параметры атласа принадлежат `sun.shadow`; каскады автоматически подгоняются под камеру. В одном `WebGLRenderer` можно чередовать сцены с разным числом каскадов, в том числе с обычными материалами three.js.

**Конструктор:** `new SunLight(color, intensity, shadowOptions)` — `shadowOptions` передаётся в `SunLightShadow` (`cascades`, `splitLambda`, `cascadeFade`, `cascadeTiles`).

**Методы:**

| Сигнатура | Описание |
|---|---|
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |
| `copy(source, recursive)` | Копирует настройки из экземпляра того же класса; recursive управляет копированием дочерних Object3D. Возвращает this. |
| `toJSON(meta)` | Сериализует объект в JSON-структуру three.js; meta — необязательный кэш ресурсов сериализации. |

### SunLightShadow

*extends `LightShadow`*

Каскадные тени солнца (CSM) поверх атласа: N фрустумов-срезов view-камеры упакованы в одну карту (`mapSize` = размер ОДНОГО каскада; атлас = mapSize × сумма тайлов). v2.7: число каскадов, схема сплитов, фейд и веса тайлов настраиваются; дефолты покадрово эквивалентны эталону three (examples/jsm/lights/SunLightShadow).

**Конструктор:** `new SunLightShadow(options)`

| Опция | По умолчанию | Описание |
|---|---|---|
| `cascades` | `getSunCascadeCount()` | Число каскадов 1..4. |
| `splitLambda` | `0.5` | Схема сплитов: 0 = логарифмическая, 1 = равномерная, 0.5 = среднее (эталон). |
| `cascadeFade` | `0.1` | Доля глубины каскада, растворяющаяся в следующем (0.02..0.9). |
| `cascadeTiles` | `null` | Веса каскадов в атласе: `[2,1,1,1]` — ближний вдвое детальнее; null = по 1. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `setCascadeCount(n)` | Число каскадов 1..4 (пересоздаёт камеры/атлас; карта будет пересобрана). |
| `getCascadeCount()` | Возвращает число каскадов этой тени (1..4). |
| `setSplitLambda(x)` | Схема сплитов: 0 = логарифмическая, 1 = равномерная (дефолт 0.5). |
| `setCascadeFade(f)` | Доля глубины каскада, растворяющаяся в следующем (0.02..0.9). |
| `setCascadeTiles(tiles)` | Веса каскадов в атласе ([2,1,1,1] — ближний вдвое детальнее); null = по 1. |
| `getCamera(cascadeIndex = 0)` | Возвращает камеру каскада по целому индексу от 0; используйте индекс меньше getCascadeCount(). |
| `getMatrix(cascadeIndex = 0)` | Возвращает матрицу тени каскада по индексу от 0; это живой объект Matrix4. |
| `getFrustum(cascadeIndex = 0)` | Возвращает frustum каскада по индексу от 0; используется рендерером для отсечения. |
| `updateMatrices(light, viewCamera)` | viewCamera — камера, которой рендерится сцена (срезы её frustum'а). |
| `copy(source, recursive)` | Переносит в т.ч. splitLambda/cascadeFade/cascadeTiles/число каскадов. |
| `toJSON()` | + cascades, splitLambda, cascadeFade, cascadeTiles. |
| `dispose()` | Освобождает карты теней. |

### PointLight

*extends `Light`; строка 1172*

PointLight — точечный источник. ИСПРАВЛЕНО/ДОРАБОТАНО (L2): прежняя версия была заглушкой без shadow, без power и без copy/toJSON/dispose, а комментарий запрещал castShadow («PointLightShadow в бандл не вошёл»). В реальном three r186 (import из 'three') PointLightShadow ЕСТЬ, а WebGLShadowMap.render() для light.isPointLight рендерит куб-карту (6 граней, WebGLCubeRenderTarget) и сам выставляет camera.far = light.distance || camera.far. Поэтому тени точечных источников доступны «из коробки»; по-прежнему opt-in (castShadow = false по умолчанию — куб-тени дороги). Контракт WebGLLights для…

**`new PointLight(color, intensity, distance = 0, decay = 2, options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `shadowMapSize` | `512` | number: размер стороны shadow map в пикселях; для point — размер грани. |
| `shadowBias` | `0.005` | number: смещение сравнения глубины для борьбы с shadow acne; подбирается под масштаб сцены. |
| `shadowNormalBias` | `0.02` | number: смещение точки вдоль нормали, мировые единицы. |
| `shadowRadius` | `2` | number: радиус фильтрации тени; эффект зависит от режима теней. |
| `priority` | `1` | number: приоритет источника при отборе LightManager; напрямую на рендерер не влияет. |
| `castShadow` | `false` | Куб-тени: 6 граней |
| `shadowNear` | — | number > 0: ближняя плоскость теневой камеры. |
| `shadowFar` | — | number > shadowNear: дальняя плоскость теневой камеры. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `get power()` | Световой поток в люменах: power = 4π × intensity (intensity в канделах). |
| `power(p)` | Setter: p — световой поток; пересчитывает intensity = p / (4π). |
| `enableShadow(mapSize = 512, o = {})` | Включить куб-тени и настроить качество. |
| `disableShadow()` | Выключает castShadow. Возвращает this. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |
| `copy(source, recursive)` | Копирует настройки из экземпляра того же класса; recursive управляет копированием дочерних Object3D. Возвращает this. |
| `toJSON(meta)` | Сериализует объект в JSON-структуру three.js; meta — необязательный кэш ресурсов сериализации. |

### SunCycle

*extends `EventDispatcher`; строка 939*

SunCycle — директор времени суток. Считает положение/палитру солнца, луны и неба для часа time ∈ [0..24) и записывает результат в связанные цели (всё опционально, null = не трогать): sun (SunLight), hemi (HemisphereLight), moon (DirectionalLight; v2.7 — опционально с тенями), fogColor (общий Color тумана/фона/горизонта), skyUniforms, waterUniforms. v2.7: вместо булева порога — ПЛАВНЫЕ shadow.intensity солнца и луны по высоте светила (поля shadowFactor/moonShadowFactor): ночью застывшая карта заката больше не сэмплируется (интенсивность 0), рассвет/закат без щелчка; shadow-проход по-прежнему выключается (экономия без рекомпиляции программ). sunDirection/moonDirection/sunColor — ЖИВЫЕ объекты: можно отдавать их напрямую в value униформ (uSunDir.value =…

**`new SunCycle(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `time` | `10.0` | number: начальное время суток в часах [0,24). |
| `hoursPerSecond` | `0.1` | часы [0..24) |
| `autoAdvance` | `true` | сутки = 240 с |
| `maxElevationDeg` | `62` | number: максимальная высота солнца, градусы. |
| `sunDistance` | `1000` | number: расстояние виртуального солнца от центра сцены, мировые единицы. |
| `sunIntensityMax` | `3.3` | number: пиковая дневная intensity солнца. |
| `moonIntensityMax` | `0.25` | number: пиковая ночная intensity луны. |
| `sun` | `null` | SunLight или совместимый направленный источник: солнце, чьи положение/цвет/intensity обновляются. |
| `hemi` | `null` | THREE.HemisphereLight: заполняющий свет неба/земли. |
| `moon` | `null` | направленный источник: луна; может быть null. |
| `fogColor` | `null` | THREE.Color или null: цвет, который цикл обновляет по времени суток. |
| `skyUniforms` | `null` | object или null: общие uniforms неба; предпочтительно связывать через createSkySystem. |
| `waterUniforms` | `null` | object или null: uniforms воды; предпочтительно water.bindSunCycle(cycle). |
| `moonPhase` | `null` | Фиксированная фаза луны `0..1` (`0`/`1` — новолуние, `0.5` — полнолуние). `null` — фаза считается из `moonPeriod`. |
| `moonPeriod` | `29.53` | Период смены фаз луны, сутки (> 0). |
| `lights` | — | часть 1.6: LightManager (или любой объект с setDayFactor) |

**Поля состояния (читаются после update):** `dayFactor`, `nightFactor`, `sunsetFactor`, `sunIntensity`, `hemiIntensity`, `moonIntensity`, `elevation`, **v2.7:** `shadowFactor` (0 ночь → 1 день; пишется в `sun.shadow.intensity`), `moonShadowFactor` (наоборот), **v3.0:** `moonPhase` (0..1), `moonPhaseAngle` (та же фаза в радианах, `moonPhase * 2π` — для терминатора луны в `SkyDome`).

**Методы:**

| Сигнатура | Описание |
|---|---|
| `setTime(hours)` | hours: число часов; нормализует в [0,24) и немедленно применяет свет/небо. Возвращает this. |
| `get timeString()` | Строка текущего времени HH:MM. |
| `update(dt)` | dt: секунды; продвигает часы при autoAdvance и обновляет связанные свет/небо. |
| `bindLightManager(lights)` | lights: LightManager; синхронизирует его dayFactor со временем суток. |

*Приватные (`_…`, не часть публичного контракта): 2 — `_compute`, `_apply`*

**События** (`EventDispatcher`): `update`

### installSunShadowPatch(material)

Добавляет Vogel-PCF с управляемым числом тапов и мягкостью, вращение паттерна при TAA и плавное растворение теней по глубине. Совместим с патчами тумана, дизеринга и emissive. В Basic/VSM используется встроенный `getShadow()`. Для обычного CSM не обязателен: материалы three.js без патча сохраняют штатную фильтрацию.

### getSunCascadeCount() / setSunCascadeCount(n)

Число каскадов по умолчанию для **новых** `SunLightShadow` без явной опции `cascades` (1–4, изначально 2). `setSunCascadeCount(n)` возвращает установленное значение и не меняет живые источники. Для существующей сцены используйте `sun.shadow.setCascadeCount(n)` или `applyShadowQuality(preset, { rig })`.

### getShadowQuality() / setShadowQuality(q)

Настройки фильтрации по умолчанию для материалов с патчем, если в сцене не задан целевой пресет:

| Поле | По умолчанию | Описание |
|---|---|---|
| `taps` | `12` | Vogel-тапов PCF на кольцо (1..64; 12 = прежнее поведение v2.6). |
| `soft` | `false` | Второе «широкое» кольцо (×2 стоимость сэмплинга, только SHADOWMAP_TYPE_PCF). |
| `softMix` | `0.55` | Базовая доля широкого кольца (униформа, без рекомпиляции). |
| `softDepthGrowth` | `0.45` | Прирост доли на view-глубину (÷ tfShadowFade.y) — дальние тени мягче (contact hardening-аппроксимация). |
| `softRadius` | `3.0` | Радиус широкого кольца в радиусах узкого (1..12). |
| `fadeAllLights` | `true` | Растворять в дымке тени directional/spot/point (v2.6: только солнце). |

Смена `taps`/`soft`/`fadeAllLights` перегенерирует GLSL и помечает пропатченные материалы на рекомпиляцию (one-time фриз); `softMix`/`softDepthGrowth`/`softRadius` — униформы (мгновенно). `soft` принимает также объект: `{ enabled, mix, depthGrowth, radius }`.

### applyShadowQuality(preset, targets)

Применяет пресет к указанным целям: каскады и атлас солнца, карты луны/directional, размеры и бюджеты слотов `LightManager`. Фильтрация для материалов с патчем выбирается по первому видимому `SunLight` с заданным пресетом в текущей сцене. Другие сцены и дефолты не меняются. Вызов без целей задаёт дефолты. Возвращает копию пресета или null.

**`targets`:** `{ rig, sun, lights, directional }` (всё опционально; rig возьмёт sun/moon сам).

| Пресет | cascades | taps | soft | sun map | atlas | budget/rate |
|---|---|---|---|---|---|---|
| `low` | 2 | 4 | — | 1024 | 2048×1024 (~8 МБ) | 1 / 12 Гц |
| `medium` | 2 | 8 | — | 1024 | 2048×1024 (~8 МБ) | 2 / 24 Гц |
| `high` | 2 | 12 | — | 1024 | 2048×1024 (~8 МБ) | без лимита (= v2.6) |
| `ultra` | 4 | 16 | mix 0.55 | 1536, tiles [2,1,1,1] | 7680×1536 (~47 МБ) | без лимита |

### SunShadowHelper(sun, options)

*extends `Group`*

Отладочная визуализация CSM: wireframe-боксы орто-фрустумов каскадов (свой цвет на каскад) + линия направления света. `update(camera)` пересчитывает матрицы каскадов сам — работает и когда теневой проход выключен (ночь/autoUpdate=false). Добавляйте в сцену, зовите `update(camera)` каждый кадр (или системой Engine), `dispose()` по окончании.

**Опции:** `colors` (массив hex по каскадам, дефолт зелёный→жёлтый→оранжевый→красный), `showDirection` (true), `depthTest` (false — рисовать поверх геометрии).

**Методы:** `update(camera)`, `dispose()`.

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `SUN_CASCADE_COUNT` | `2` | Дефолтное число каскадов (экспорт для совместимости; фактическое — getSunCascadeCount()). |
| `SUN_CASCADE_FADE` | `0.1` | Дефолтная доля фейда каскада. |
| `SHADOW_QUALITY_PRESETS` | ключи: `low`, `medium`, `high`, `ultra` | Данные пресетов (см. applyShadowQuality). |
| `SHADOW_QUALITY_ORDER` | `['low','medium','high','ultra']` | Порядок пресетов (для UI «качество теней»). |
| `TF_SHADOW_UNIFORMS` | ключи: `tfShadowRot`, `tfShadowFade`, `tfShadowSoft` | Общие униформы: rot/fade пишет PostPipeline, soft — setShadowQuality; без пайплайна дефолты = статичные тени без фейда. |

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_SUN_SHADOW_FN` | GLSL, генерируется | Текущая сгенерированная функция теней (live-binding: обновляется setShadowQuality). |

---

| Сигнатура | Входы, результат и поведение |
|---|---|
| `dispose()` | Освобождает геометрию и материалы вспомогательной визуализации каскадов. |

## Часть 1.55: гигиена шейдерных патчей

> ThreeForge Engine — часть 1.55: гигиена шейдерных патчей (onBeforeCompile) Все патчи движка (тени, туман, дизер LOD, emissive) вшиваются через material.onBeforeCompile и КОМПОНИРУЮТСЯ в цепочку. Проблема: three.js берёт ключ кэша программ из `material.customProgramCacheKey()`, а по умолчанию это `onBeforeCompile.toString()` — текст ВНЕШНЕЙ функции цепочки. Он одинаков для всех материалов с одним и тем же последним патчем, независимо от того, что внутри цепочки: материал A: fog → dither key = text(ditherWrapper) материал B: sunShadow → dither key = text(ditherWrapper) ← ТОТ ЖЕ КЛЮЧ three переиспользует программу A для материала B — у B молча пропадают каскадные тени (или у A — туман). Ошибка…

### tfAddProgramCacheKey(material, key)

*строка 744*

Стабильный ключ кэша программ: base(three) + метки патчей ThreeForge.

### tfRecordPatch(material, entry)

*строка 763*

Журнал патчей — для корректного clone() (см. cloneMaterialPatched).

### tfChainOnBeforeCompile(material, apply)

*строка 770*

Композиция onBeforeCompile: предыдущий патч вызывается ПЕРЕД новым.

### cloneMaterialPatched(material)

*строка 789*

```
Клонировать материал, СОХРАНИВ патчи ThreeForge (туман/тени/дизер/emissive).
`material.clone()` в three r186 не переносит onBeforeCompile — копия
возвращается «голой». Этот метод клонирует материал и повторяет на копии
все зарегистрированные патчи в исходном порядке.
@param {THREE.Material} material
@returns {THREE.Material} Клон с теми же патчами.
```

---

## Часть 1.58: Gameplay Kit (v2.8)

Набор для игр «от первого лица» в стилизованной графике (референс — ночное поле мечей).
Все системы независимы и ничего не меняют по умолчанию.

### FirstPersonController

Walker от первого лица: pointer-lock обзор, WASD, спринт, прыжок, гравитация,
head-bob. По умолчанию опора на `groundFn`/`terrain.height`; опционально — вертикальная
кинематическая капсула. Без `document`/`input` — чистая кинематика.

```js
const input = new InputManager(renderer.domElement);
const ctl = new FirstPersonController({
  camera, input,
  groundFn: (x, z) => world.groundHeight(x, z), // или terrain: <Terrain>
  speed: 4.4, sprintSpeed: 8.2, eyeHeight: 1.65,
  gravity: 14, jumpSpeed: 4.6, accel: 12,
  mouseSensitivity: 0.0022, maxPitch: 1.52,
  headBobAmp: 0.045, headBobFreq: 1.9,
  keys: { forward: 'KeyW', /* back/left/right/sprint/jump */ }
});
ctl.attach(engine);              // система с priority -10
canvas.onclick = () => ctl.lock();
```

Поля состояния: `feet`, `velocity`, `onGround`, `yaw/pitch`, `speedRatio`, `moveAxis`,
`bobPhase`, `bobOffset` (их читает вьюмодель). Методы: `teleport(x, y?, z)`, `lock()/unlock()`,
`groundHeightAt(x, z)`, `attach(engine)/detach()`, `update(dt)`.

| Сигнатура | Входы, результат и поведение |
|---|---|
| `attach(engine, priority)` | По высоте: `update`, приоритет `-10`. Для капсулы: движение в `fixedUpdate` с приоритетом `10`, интерполяция камеры в `update`. Возвращает this. |
| `detach(engine)` | Снимает свою систему с переданного/сохранённого Engine; не освобождает input/camera. |
| `lock()` | Вызывает input.lockPointer(); нужен жест пользователя. Возвращает this. |
| `unlock()` | Освобождает pointer lock через InputManager. |
| `groundHeightAt(x, z)` | Высота `groundFn`/`terrain.height` или, для капсулы, активного heightfield из `PhysicsWorld`. Возвращает `0` без подходящего источника. Не ищет поверхность платформ. |
| `teleport(x, y, z)` | Задаёт feet в мировых координатах. При y=null/undefined берёт groundHeightAt(x,z). Обнуляет velocity, moveAxis, speedRatio, bobPhase и bobOffset. В режиме капсулы новая опора определяется на следующем шаге. |
| `update(dt)` | dt: секунды; читает input, двигает feet/velocity и камеру. Не дублируйте после attach(). |

**Капсульный режим.** Передайте `capsule: { world: physics }` в конструктор.
Нижняя точка капсулы — `feet`, камера находится на `eyeHeight` выше.
Назначьте `groundFn` для видимого рельефа или используйте уже настроенный
heightfield мира; без них опорой служат только тела. Приоритеты по умолчанию:
обновление платформ и `physics.step(h)` до капсулы. Без `attach()` вызывайте
`update(h)` на фиксированном шаге самостоятельно.

| Опция `capsule` | По умолчанию | Поведение |
|---|---|---|
| `world` | обязательно | `PhysicsWorld`, из которого берутся сферы, AABB и heightfield. |
| `radius`, `height` | `0.35`, `1.8` | Радиус и полная высота в метрах; `height >= 2 * radius`. |
| `stepHeight` | `0.3` | Максимальный подъём на ступень с опоры; `0` отключает шаг на уступ. Над капсулой должно остаться место. |
| `maxSlopeAngle` | `50` | Максимальный проходимый уклон в градусах, `[0, 90)`. |
| `groundSnap` | `0.15` | Максимальная дополнительная дистанция вниз для сохранения опоры при спуске. Не применяется при прыжке. |
| `collisionGroup`, `collisionMask`, `exclude` | `1`, `0xffffffff`, `null` | Двусторонняя фильтрация мира и рельефа, как у физических тел. Сенсоры и `exclude` не блокируют движение. |

Капсула скользит вдоль стен, останавливается под потолком и переносится
за линейным смещением текущей опоры. Она не регистрируется как тело, не толкает
предметы и сама не генерирует события контактов мира. Проверка движения против
AABB и сфер учитывает всю траекторию шага; рельеф проверяется по сэмплам `height(x, z)`,
поэтому очень узкие выступы между сэмплами могут быть пропущены.

### ViewModel

Оружие/руки от первого лица: отдельная сцена, рисуется ПОСЛЕ основной **в тот же render
target без clearDepth** — корректная окклюзия миром, нулевой клиппинг дальних объектов.
С активным `PostPipeline` вьюмодель рисуется в `sceneRT` до постэффектов;
без постобработки — сразу после мира в текущий буфер. Порядок подключения не важен.

```js
const vm = new ViewModel({ camera, swayAmp: 0.02, bobAmp: 0.014 });
const fist = new THREE.Mesh(createFistGeometry(), skinMat);
fist.add(new THREE.Mesh(createSwordGeometry({ bladeLength: 0.92 }), bladeMat));
vm.add(fist, { offset: { x: 0.3, y: -0.33, z: -0.62 }, rotation: { x: 0.22, y: -0.42, z: 0.12 } });
vm.attach(engine);
engine.addSystem({ update: dt => vm.update(dt, ctl) }, 50); // sway/bob от контроллера
```

Методы: `add(object, {offset, rotation, sway, bob}) → holder`, `remove(obj)`, `clear()`,
`attach/detach`, `update(dt, source?)`, `renderPass(renderer, camera)` (вручную не нужен).

| Сигнатура | Входы, результат и поведение |
|---|---|
| `add(object, options = {})` | object: Object3D; options.offset/rotation: {x,y,z}, sway/bob: множители. Возвращает holder: Group или null. |
| `remove(object)` | Принимает исходный предмет или holder; возвращает boolean удаления. GPU-ресурсы остаются у владельца. |
| `clear()` | Убирает все holder из сцены вьюмодели; не освобождает геометрии/материалы. Возвращает this. |
| `attach(engine)` | Регистрирует проход вьюмодели независимо от `PostPipeline`. `update` по-прежнему регистрирует вызывающий. |
| `detach()` | Снимает только собственный проход; возвращает this. |
| `renderPass(renderer, camera)` | Рендерит предметы в текущий render target. При attach вызывается автоматически. |

### scatterProps(options)

Детерминированный (по `seed`) инстанс-разброс пропсов с чанками для frustum culling:

```js
const swords = scatterProps({
  geometry: createSwordGeometry(), material: giantMat,
  count: 52, seed: 5, radius: 150, chunkSize: 64,   // или bounds: {minX..maxZ}, center
  heightFn: (x, z, scale) => ground(x, z) + scale * 0.62, // 3-й аргумент — масштаб инстанса (F3)
  // или terrain: <Terrain>
  scale: [7, 15], tiltMax: 0.24, sink: 1.4,
  baseRotation: [Math.PI, 0, 0],                     // «остриём в землю»
  densityFn: (x, z) => nearSpawn(x, z) ? 0 : 1,      // маска плотности 0..1
  castShadow: true, receiveShadow: true
});
scene.add(swords.group);
// → { group, meshes: InstancedMesh[], count, dispose() }
```

### FloatingProps

Парящие острова/камни: `add(object, {amp, freq, phase, rotSpeed, tilt})`, `remove`, `clear`,
`update(dt)`; `attach(engine)` (priority -5). Bob по sin, медленное вращение и наклон.

| Сигнатура | Входы, результат и поведение |
|---|---|
| `add(object, options = {})` | object: Object3D; amp: мировые единицы (0.5), freq: Гц (0.06), phase: радианы, rotSpeed: рад/с, tilt: радианы. Возвращает запись с исходной позицией/вращением. |
| `remove(object)` | Исключает объект из анимации; boolean. Не удаляет Object3D из сцены. |
| `clear()` | Забывает все записи анимации без удаления объектов сцены. Возвращает this. |
| `update(dt)` | dt: секунды; вычисляет высоту, поворот Y и наклон относительно сохранённых base/baseRot. |
| `attach(engine, priority)` | Регистрирует update, priority по умолчанию -5. Не вызывайте addSystem дополнительно. |
| `detach()` | Снимает свою update-систему; объекты сцены остаются. |

### Stylized-материалы

- `createGradientMap(stepsOrLevels, {floor})` — ступени toon-освещения (NearestFilter).
- `installStylizedPatch(material, {rim, rimPower, rimColor})` — rim-френель для любого
  материала с `<opaque_fragment>` (toon/standard/physical); совместим с fog/shadow/sway
  и `cloneMaterialPatched` (uniforms разделяются оригиналом и клоном).
- `createStylizedMaterial({color, steps: 3, rim, rimColor, rimPower, flatShading, side,
  emissive, gradientMap})` — MeshToonMaterial + gradientMap + rim. «rim: false» — без патча.

### Процедурные геометрии (низполи)

| Функция | Что делает | Начало координат |
|---|---|---|
| `createSwordGeometry({bladeLength: 1.05, bladeWidth, bladeThickness, guardWidth, gripLength, pommelRadius, *Color})` | меч: 4-гранный клинок с остриём, перекрестье, рукоять, навершие | перекрестье; клинок +Y |
| `createFistGeometry({scale, color, cuffColor})` | кулак-перчатка для вьюмодели | центр ладони |
| `createFlowerGeometry({petals: 5, headRadius, stemHeight, seed, *Color})` | цветок: стебель-крест, лепестки, сердцевина | основание стебля |

### createModel(options = {})

Создаёт `THREE.Group` по рецепту — чистым данным, без ручного `Mesh`/`Material`.
Один объект задаётся через `type` и `geometry`; составная модель — через непустой
`parts`; готовые сложные модели — через `preset`. Именованный узел доступен через
`model.getObjectByName(name)`. Формат целиком описывает `createModelSchema()`,
проверка без сборки — `validateModelRecipe(recipe)`; подробное руководство для
агента — [MODELS.md](MODELS.md), витрина — `examples/models-gallery.html`.

| Опция | Поведение |
|---|---|
| `preset` | Имя из `TF_MODEL_PRESETS` (`house`, `windmill`, `well`, `cart`, `character`, `torch`, `tower`, `campfire`, `rover`); остальные поля переопределяют пресет, `materials` сливается по именам |
| `type` | Одиночная модель: `box` (по умолчанию), `sphere`, `cylinder`, `cone`, `torus`, `capsule`, `plane`, `lathe`, `extrude`, `tube`, `sword`, `fist`, `tree`, `rock`, `bush`, `grass`, `flower`. Недопустим вместе с `parts` |
| `geometry` | Параметры типа (см. ниже и `createModelSchema().types`) |
| `materials` | Палитра: имя → параметры `MeshStandardMaterial` или экземпляр; детали ссылаются через `material: 'имя'`. Одно имя — один экземпляр на модель |
| `material` | Общий материал деталей без собственного: имя палитры, параметры или экземпляр |
| `color` | Быстрый цвет одиночной модели (шорткат материала) |
| `components` | Библиотека деталей; `parts[].use` ссылается на определение |
| `overrides` | Правки по путям стабильных `id`, например `axle/wheel/tire`, до `repeat` и `mirror`. При `use` пути считаются от дочерних деталей экземпляра. [Правила и пример](MODELS.md#12-адресные-правки) |
| `parts` | Детали: `{id, name, use, overrides, type, geometry, material, color, parts, position, rotation, scale, mirror, repeat, castShadow, receiveShadow}`. Деталь с `parts` — подгруппа-«сустав» (без собственной геометрии); `material`/тени наследуются потомками |
| `mirror` | В детали: `'x' | 'y' | 'z'` или массив осей — зеркальные копии относительно плоскости axis=0 родителя; имена `_mirror[_ось]` |
| `repeat` | В детали: `{count, mode: 'line', step, rotateStep?}` или `{count, mode: 'circle', axis?, center?, arc?, orient?, step?}`; имена копий `_1..N`; `step` в `circle` даёт спираль |
| `anchor` | `origin` (исходные pivot), `base` (центр XZ, низ Y=0), `center` (центр bounds). Вычисляется после трансформаций деталей, **до** трансформации корня |
| `position`, `rotation`, `scale` | `[x,y,z]`; вращение Euler XYZ в радианах; масштаб также принимает число. На корне преобразуется вся сборка |
| `castShadow`, `receiveShadow` | `true`; наследуются деталями и переопределяются ими |
| `merge` | `false`; при `true` совместимые непрозрачные детали с одинаковым материалом, теневыми флагами и атрибутами геометрии сливаются в один меш. Прозрачные и преломляющие детали остаются отдельными |
| `fog`, `sunShadow` | Опциональные патчи тумана и CSM (`sunShadow: true`) для создаваемых материалов |

Материал по умолчанию: белый, `roughness: 0.75`, автоматические `vertexColors`
при вершинных цветах геометрии, `DoubleSide` для травы, цветка и `plane`.
Переданный экземпляр материала используется без изменений и автоматических
патчей; `color` детали к экземпляру не применяется (ошибка). Палитра учитывает
геометрию: одно имя даёт отдельные экземпляры для пар «vertexColors/side»,
поэтому корректно работает и с примитивами, и с процедурными типами.

Примитивы (значения по умолчанию):

- `box`: `width/height/depth` (1), `bevel` (0), `bevelSegments` (3, диапазон 1–12).
  Скругление сохраняет внешние размеры, гладкие нормали и планарные UV;
  радиус ограничен чуть меньше половины минимального размера.
- `sphere`: `radius` (0.5), `segments` (24, диапазон 3–128).
- `cylinder`: `radius` (0.5), `radiusTop/radiusBottom` (наследуют radius; один может быть 0), `height` (1), `segments` (24).
- `cone`: `radius` (0.5), `height` (1), `segments` (24).
- `torus`: `radius` (0.5), `tube` (0.125), `radialSegments` (10), `tubularSegments` (24), `arc` (2π). Кольцо в плоскости XY.
- `capsule`: `radius` (0.25), `length` (0.5) — высота цилиндрической части; итог `length + 2·radius`, ось Y.
- `plane`: `width/height` (1), `widthSegments/heightSegments` (1). Плоскость XY, нормаль +Z, материал автоматически `DoubleSide`.
- `lathe`: `points` — профиль `[[x ≥ 0, y], …]` (2–128 точек), `segments` (20), `phiStart` (0), `phiLength` (2π). Тело вращения вокруг Y: вазы, башни, кубки.
- `extrude`: `points` — внешний контур XY, `holes` — до 16 сквозных вырезов внутри него; `depth` (1) вдоль +Z, `bevel` (0), `bevelSegments` (2), `curveSegments` (4). Контуры замыкаются автоматически.
- `loft`: `sections` — 2–64 объекта `{ z, points }` со строго возрастающим `z`, одинаковым числом вершин и направлением обхода; боковые стенки соединяют вершины по индексу. `caps` (true) закрывает оба торца. Ограничения контуров и примеры — [MODELS.md](MODELS.md#контуры-extrude-и-loft).
- `tube`: `points` — `[[x, y, z], …]` (2–256), `radius` (0.05), `tubularSegments` (32), `radialSegments` (8), `closed` (false). Труба вдоль сглаженной кривой Catmull-Rom.

Ошибки рецепта бросаются с путём детали (`createModel: parts[2](lid): …`) до
создания геометрии. Если сборка прерывается, уже созданные ресурсы освобождаются.
`model.dispose()` удаляет группу из родителя
и однократно освобождает созданные геометрии/материалы; внешние материалы и
текстуры остаются у вызывающего. Копии `repeat`/`mirror` разделяют геометрию и
материал с оригиналом. При `merge: true` объединённые детали теряют раздельную
анимацию; несовместимые меши остаются в исходной иерархии. Неиспользуемые
исходные геометрии освобождаются сразу. Для массового размещения одной
геометрии используйте `scatterProps`.

**Компоненты (3.0):** корневое `components: {имя: деталь}` задаёт библиотеку,
`parts[].use: 'имя'` включает её элемент, в том числе вложенный. Поля экземпляра
заменяют поля определения целиком. Циклы/неизвестные ссылки и некорректные
неиспользуемые определения отклоняются. Лимит раскрытия: 64 уровня / 10000
посещённых узлов. Схема рецепта v2, старые рецепты совместимы.
Пример — `getModelPreset('rover')`; подробности и CLI `model:inspect` — [MODELS.md](MODELS.md).

### Инструменты рецепта (агентский цикл)

| Экспорт | Назначение |
|---|---|
| `createModelSchema()` | Замороженный JSON-безопасный объект: поля корня/детали, типы и параметры геометрий, `limits` (глубина, узлы, верхняя оценка треугольников), описания пресетов |
| `validateModelRecipe(recipe)` | `{ ok, errors: string[] }` без создания геометрий; те же правила, что у `createModel`, включая пресеты, компоненты и бюджет итоговой модели с копиями |
| `getModelPresets()` | `[{ name, description }]` — список пресетов |
| `getModelPreset(name)` | Копия рецепта пресета (чистые данные) для изучения и модификации |
| `TF_MODEL_PRESETS` | Замороженная таблица рецептов пресетов |

Рекомендуемый цикл: `createModelSchema()`/`getModelPresets()` → рецепт →
`validateModelRecipe(recipe)` → `createModel(recipe)` → анимация узлов по именам
→ `model.dispose()`.

### createGLTFCache(options)

Опциональный импорт glTF 2.0 и GLB, отдельный от синхронных рецептов `createModel`.
Модули `three/addons/` загружаются только при первом `load()`.

| Метод | Контракт |
|---|---|
| `cache.load(url)` | `Promise<asset>`. Принимает URL или путь относительно `baseURL` (по умолчанию `document.baseURI`). Запросы к одному URL в одном кэше объединяются; после ошибки можно повторить загрузку. |
| `asset.instantiate(sceneIndex?)` | `{ scene, animations, createAnimator, dispose }`. Индекс сцены начинается с 0; без аргумента — сцена по умолчанию из файла. `animations` содержит клипы с треками выбранной сцены. |
| `asset.dispose()` | Освобождает ссылку, полученную `load()`, не удаляя созданные экземпляры. Вызов повторно безопасен. |
| `instance.createAnimator(states)` | Создаёт один контроллер на экземпляр. `states` — словарь `имя: { clip, loop?, speed? }`. `clip` — уникальное имя или индекс в `instance.animations`; `loop` — `'repeat'` (по умолчанию) или `'once'` с удержанием последней позы; `speed` — положительный множитель (по умолчанию `1`). |
| `instance.dispose()` | Освобождает контроллер, снимает экземпляр со сцены, освобождает его скелеты и снимает ссылку с ассета. Повторный вызов безопасен. |

| Контроллер | Поведение |
|---|---|
| `animator.play(name, { fade = 0, restart = false } = {})` | Переключает состояние. `fade` в секундах; без уже активного клипа переход мгновенный. Плавный переход можно прервать: новый стартует из текущей смеси. Повторный `play` текущего состояния без `restart` не сбрасывает время; если целевой клип уже входит в смесь, он продолжает проигрывание. Неизвестное состояние вызывает ошибку. |
| `animator.state` | Выбранное состояние (цель перехода) или `null` до запуска и после остановки. |
| `animator.update(dt)` | Обновляет позу и переход; `dt` в секундах. Вызывайте до рендера, зарегистрируйте контроллер через `engine.addSystem(animator)` или передайте его в `createAnimationBudget`. Используйте только один из этих способов. |
| `animator.stop()` | Останавливает клипы и восстанавливает исходную позу. |
| `animator.dispose()` | Останавливает клипы, освобождает привязки и позволяет создать новый контроллер. Если контроллер зарегистрирован в `Engine`, вызовите `engine.removeSystem(animator)`. |

`configureLoader(loader)` — опциональная настройка `GLTFLoader` перед первым
запросом; поддерживает `async` (например, для подключения декодеров). Декодерами
владеет вызывающий. Геометрии, материалы, текстуры и клипы общие, не меняйте их
на месте. Трансформы, кости и веса morph targets независимы. Можно использовать
собственный `AnimationMixer` вместо контроллера; остановите и освободите его
до освобождения экземпляра. Общие GPU-ресурсы освобождаются
после последней ссылки; `ImageBitmap` в глобальном `THREE.Cache` не закрывается
этим API. Пример и import map — [MODELS.md](MODELS.md#15-импорт-gltf-и-glb).

### createAnimationBudget(options)

`createAnimationBudget({ maxUpdatesPerFrame = 32 })` ограничивает число выборок
поз за вызов `update`; это лимит обновлений, а не времени CPU. `engine.addSystem(budget)`
вызывает его один раз за кадр. Прямые `play()` и `stop()` glTF работают сразу,
вне лимита. Бюджет предназначен для визуальной анимации, не для событий или физики.

| Метод | Контракт |
|---|---|
| `budget.add(animator, policy?)` | Регистрирует `GLTFAnimator` или другой объект с `update(dt)`. Контроллер одновременно может состоять только в одном бюджете. |
| `registration.configure(policy)` | Меняет только переданные поля: `minInterval` — минимальное время между выборками в секундах (по умолчанию `0`), `priority` — фора в секундах (по умолчанию `0`), `enabled` — разрешение выборки (по умолчанию `true`). Дольше ожидающий аниматор со временем обгоняет более приоритетные. |
| `budget.update(dt)` | Возвращает число обновлений, не больше лимита. Пропущенное время передаётся при следующей выборке; выключенная запись удерживает позу до включения. У glTF смена состояния и `restart` отбрасывают пропущенное время предыдущей позы. Остановка и завершённый `once` не занимают слоты. |
| `budget.size`, `registration.remove()` | Число регистраций и снятие одной записи без остановки аниматора. При освобождении glTF-контроллера запись снимается автоматически. |
| `budget.dispose()` | Снимает все записи, не освобождая аниматоры. Если бюджет установлен в `Engine`, вызовите `engine.removeSystem(budget)`. |

Пример с prefab и LOD — [MODELS.md](MODELS.md#бюджет-визуальной-анимации).

### createModelPrefab(input, options)

`await createModelPrefab(input, { parent, physics, position, rotation, cache })`
создаёт экземпляр из описания `model:catalog export-prefab`. Все опции
необязательны: `parent` принимает корень, `physics` — статические тела;
`position` и `rotation` задают локальные XYZ и Euler XYZ в радианах;
без `cache` используется общий кэш glTF.

| Поле экземпляра | Контракт |
|---|---|
| `root`, `model` | Размещайте `root`; `model` — визуальная модель уровня `0` с исходными трансформами. При наличии LOD она вложена в группу уровней. |
| `updateLOD(camera)` | После перемещения основной камеры и prefab, перед всеми проходами кадра, выбирает один видимый уровень и возвращает его индекс (`0` без LOD). Расстояние от камеры до мирового начала `root` делится на `camera.zoom`. Вспомогательные камеры не пересчитывают уровень. |
| `sockets` | Именованные дочерние `Object3D` для креплений; их позы заданы относительно `root`. |
| `colliders` | Именованные статические тела. Без `physics` словарь пуст. |
| `syncColliders()` | Вызовите перед шагом физики после изменения корня или его родителей. Поворот бокса пересчитывает мировой AABB, сфера при неравномерном масштабе охватывает исходную форму. Физика не меняет `root`. |
| `animator` | Независимый `GLTFAnimator` модели уровня `0` или `null`. Вызывающий запускает состояния и обновляет контроллер; LOD не ставит его на паузу. |
| `dispose()` | Снимает тела и корень, освобождает все визуальные уровни и контроллер. Отсоединяет прикреплённые к сокетам объекты, не освобождая их ресурсы. Повторный вызов безопасен. |

### createModelPrefabBatch(input, options)

`await createModelPrefabBatch(input, { placements, parent?, cache? })` рендерит
статические копии одного prefab с общей геометрией и материалами. `input` — тот же
дескриптор, что у `createModelPrefab`. `placements` — непустой массив локальных
поз `{ position?, rotation?, scale? }` (XYZ, Euler XYZ в радианах, положительный
равномерный масштаб). Позы читаются при создании и не меняются по отдельности.

| Поле батча | Контракт |
|---|---|
| `root` | Общий корень. Каждый занятый LOD отправляет один instanced draw call на меш или группу материала в каждом применимом проходе. |
| `updateLOD(camera)` | Перед рендером выбирает LOD отдельно для каждой копии по положению её начала в мире и возвращает число переключений. Уровни без копий не рисуются. |
| `dispose()` | Отсоединяет корень и освобождает буферы экземпляров и ссылки на модели. Повторный вызов безопасен. |

Батч не создаёт физические тела, сокеты или контроллеры анимации. Поддерживаются
статические меши без skin/morph, shear и сортируемой прозрачности. Подробности и
пример — [MODELS.md](MODELS.md#батч-статических-копий).

### validateModelPrefab(prefab, kind)

Проверяет JSON-поля prefab (`kind`: `'recipe'` или `'gltf'`), возвращает
`{ ok, errors }` без загрузки модели. Наличие клипов для выбранной сцены
проверяется при создании экземпляра. Формат и пример — [MODELS.md](MODELS.md#prefab-игровой-объект-из-каталога).


### Тип детали `flower`

`TF_DETAIL_TYPES` теперь `['tree', 'rock', 'bush', 'grass', 'flower']`. В
`TerrainDetailManager`/`createTerrainSystem` цветы настраиваются как прочие типы:
`details: { types: { flower: { density: 1.6, budget: 26000, emissive: 0x39325a } } }`
(sway maskHeight 0.35, emissive — F5). Чтобы цветы вообще сеялись, задайте веса типов
террейна (F4): `terrain: { scatterWeights: { tree: 0.02, rock: 0.06, bush: 0.06, grass: 0.44, flower: 0.42 } }`
— дефолт без `scatterWeights` = палитра v2.7 (tree/rock/bush/grass).

### Hud (DOM)

```js
const hud = new Hud({ title: 'ИГРА', hints: ['Tab — вернуться в конструктор', 'Esc — меню игры'], crosshair: false });
hud.setPrompt('Клик — захват мыши'); // центральная плашка
hud.setCrosshair(true); hud.dispose();
```

В headless-среде (`document === undefined`) `hud.available === false`, все методы безопасны.

| Сигнатура | Входы, результат и поведение |
|---|---|
| `setHints(hints, title)` | hints: string[], title: строка (по умолчанию ИГРА); заменяет нижнюю строку подсказок. |
| `setPrompt(text)` | text: строка; пустая строка/null/undefined скрывает центральную подсказку. |
| `setCrosshair(on)` | on: boolean; true показывает прицел. |
| `dispose()` | Удаляет созданный DOM; не очищает контейнер пользователя. |

### InteractionSystem

Выбирает интерактивный объект перед камерой и отправляет событие взаимодействия.
Режим `proximity` берёт ближайший объект в радиусе (учитывает `priority`), режим
`raycast` — ближайшее пересечение луча из центра экрана; дочерний меш относится
к зарегистрированному корню. `input` необязателен: без него вызывайте `interact()` вручную.

**`new InteractionSystem({ camera, input, range = 3, mode = 'proximity', action = 'interact', enabled = true })`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `add(object, { label?, range?, priority = 0, enabled = true, onInteract? })` | Регистрирует Object3D; возвращает handle с `object`, `label`, `range`, `priority`, `enabled`, `onInteract`, `remove()`. |
| `remove(handleOrObject)` | Удаляет регистрацию; при потере фокуса отправляет `focuschange`. |
| `clear()` | Удаляет все регистрации. |
| `update()` | Обновляет `current`; отправляет `focuschange` при смене. Если `input.isPressed(action)`, вызывает `interact()`. |
| `interact()` | Вызывает `onInteract(current, system)`, отправляет `interact` и возвращает true; иначе false. |
| `getPrompt()` | Текст `label` текущего объекта (функция label получает `(item, system)`) или пустую строку. |
| `setEnabled(on)` | При `false` сбрасывает фокус. |
| `attach(engine, priority = 20)` / `detach(engine)` | Регистрирует `update()` в Engine или снимает регистрацию. |
| `dispose()` | Снимает регистрацию, очищает объекты и слушателей. |

События: `focuschange` (`{focus, previous}`), `interact` (`{focus, object}`).
В режиме `raycast` корни зарегистрированных объектов обновляют мировые матрицы перед проверкой.

### TriggerVolume

Объёмная зона-триггер: AABB или сфера, события входа/выхода для списка целей.
Может следовать за `object`, тогда берётся его мировая матрица (позиция, поворот и масштаб).

**`new TriggerVolume({ shape = 'box', position, size, radius, rotation, quaternion, object, targets, once = false, enabled = true })`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `add(target)` / `remove(target)` / `clearTargets()` | Цель — Object3D или `{x,y,z}`; хранится в Set. |
| `contains(target)` | Проверяет точку цели в локальных координатах зоны. |
| `update()` | Отправляет `enter`/`exit` для изменившихся целей; `once` отключает триггер после первого входа. |
| `setEnabled(on)` | При `false` отправляет `exit` всем находящимся внутри. |
| `reset()` | Снова включает триггер и очищает состояние. |
| `configure(options)` | Меняет позицию, размер, радиус, поворот или кватернион. |
| `attach(engine, priority = 30)` / `detach(engine)` | Регистрирует `update()` в Engine или снимает регистрацию. |
| `dispose()` | Снимает регистрацию и очищает цели. |

События: `enter`/`exit` с полями `{ object, trigger }` (не `target`: его заполняет EventDispatcher).
Позиция и `size` — массивы `[x,y,z]`; `rotation` — Euler XYZ в радианах, либо `quaternion` `[x,y,z,w]`.

### Inventory

Стековый инвентарь без DOM: `capacity` ограничивает число разных предметов,
`maxStack` — количество одного предмета. Данные сериализуются в JSON.

**`new Inventory({ capacity = Infinity, maxStack = 99 })`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `add(item, count = 1)` | Возвращает фактически добавленное количество; `0` при заполненном стеке или слоте. |
| `remove(item, count = 1)` | Возвращает фактически удалённое количество; удаляет запись при нуле. |
| `count(item)` / `has(item, count = 1)` | Количество и проверка наличия. |
| `list()` | Массив `{ item, count }`. |
| `clear()` | Очищает инвентарь и отправляет `change` + `clear`. |
| `toJSON()` / `load(data)` / `Inventory.fromJSON(data, options)` | Формат `{ items: [{ item, count }] }`; повторы и превышение лимитов отклоняются. |
| `dispose()` | Очищает данные и слушателей. |

События: `add`, `remove`, `change`, `full`, `clear`, `load`.
Имя предмета — непустая строка, количество — положительное целое.

### ObjectiveManager

Цели с прогрессом и завершением; необязательные цели не блокируют `allcomplete`.

**`new ObjectiveManager({ objectives })`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `add(id, { title, description, target = 1, count = 0, optional = false, active = true })` | Добавляет цель; повторный id — ошибка. |
| `progress(id, amount = 1)` | Увеличивает прогресс до `target`; отправляет `progress`, затем `complete` и `allcomplete`. |
| `complete(id)` | Доводит цель до конца теми же событиями. |
| `setActive(id, on)` | Включает/выключает участие цели в прогрессе. |
| `get(id)` / `list()` | Внутренний объект цели или снимок без служебного поля `manager`. |
| `isComplete(id)` / `allComplete()` | Проверки завершения. |
| `reset()` | Обнуляет прогресс всех целей и снова включает их. |
| `toJSON()` / `load(data)` / `ObjectiveManager.fromJSON(data, options)` | Формат `{ objectives: [...] }`. |
| `dispose()` | Очищает цели и слушателей. |

События: `add`, `progress`, `complete`, `allcomplete`, `reset`, `load`.
`target` и `count` — целые; `count` не превышает `target`.

### ObjectPool

Пул повторно используемых объектов (пули, эффекты, временные меши). `maxSize`
ограничивает число одновременно живых объектов; `initialSize` прогревает кэш.
`reset` вызывается при выдаче, `dispose` — при переполнении и очистке.

**`new ObjectPool({ create, reset?, dispose?, maxSize = Infinity, initialSize = 0 })`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `acquire()` | Возвращает объект из кэша или новый; `null`, если `active` достигло `maxSize`. |
| `release(item)` | Возвращает объект в кэш; `false` для чужого или уже освобождённого объекта. |
| `releaseAll()` | Освобождает все активные объекты; излишки выше `maxSize` отправляются в `dispose`. |
| `stats()` | `{ available, active, created, reused }`. |
| `clear()` / `dispose()` | Вызывает `dispose` для кэша и активных объектов; `dispose` также сбрасывает фабрику. |

### TweenManager

Простой менеджер твинов: числа и свойства объектов, задержка, easing,
повтор/yoyo, пауза и подключение к Engine. `easing` — функция или строка из
`TF_EASING`; `from` по умолчанию берётся из `object[property]` при старте.

**`new TweenManager()`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `add({ from?, to?, object?, property?, duration = 1, delay = 0, easing = 'linear', repeat = 0, yoyo = false, onUpdate?, onComplete?, onRepeat? })` | Создаёт и возвращает Tween. Нужно `to` либо пара `object` + `property`. |
| `update(dt)` | Продвигает все твины; завершённые удаляются. |
| `kill(tween)` / `clear()` | Останавливает один твин или все. |
| `length` | Число активных твинов. |
| `attach(engine, priority = 500)` / `detach(engine)` | Регистрирует `update(dt)` в Engine или снимает регистрацию. |
| `dispose()` | Отключается от Engine и очищает список. |

Методы Tween: `pause()`, `resume()`, `kill()`, поля `value`, `progress`, `finished`.
События: `onUpdate(value, tween)`, `onComplete(tween)`, `onRepeat(tween)`.

### TF_EASING

Набор функций сглаживания для `TweenManager.add({ easing })` и собственных
анимаций. Каждая функция принимает `t ∈ [0,1]` и возвращает число.

| Имя | Форма |
|---|---|
| `linear` | без сглаживания |
| `inQuad`, `outQuad`, `inOutQuad` | квадратичное ускорение/торможение |
| `inCubic`, `outCubic`, `inOutCubic` | кубическое |
| `inSine`, `outSine`, `inOutSine` | синусоидальное |
| `outBack` | с лёгким перелётом за конечную точку |
| `outElastic` | упругое затухание |

### CameraShake

Тряска камеры по «травме»: `addTrauma()`/`setTrauma()`, затухание в `update(dt)`,
смещение и поворот добавляются через `apply(camera)`. `apply` вызывается после
базовой установки позы контроллером — иначе смещение накапливается.

**`new CameraShake({ maxTrauma = 1, decay = 1.5, frequency = 25, positionAmplitude = 0.15, rotationAmplitude = 0.02 })`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `addTrauma(amount)` / `setTrauma(value)` | Добавляет/устанавливает травму в диапазоне `0..maxTrauma`; отрицательные значения и NaN отклоняются. |
| `update(dt)` | Затухает травму (`decay` в секунду) и обновляет смещение/поворот. |
| `apply(camera)` | Прибавляет смещение к `camera.position` и углам `camera.rotation`. |
| `reset()` / `dispose()` | Обнуляет травму и смещения. |

Смещение квадратично зависит от травмы (`trauma²`), что даёт мягкое затухание.
Для повторяющегося эффекта вызывайте `addTrauma` в момент события (удар, выстрел).

### WaypointPath

Движение `Object3D` по ломаной: платформы, NPC, камеры-облёты. Точки задаются
массивом `[x,y,z]`, `Vector3` или `Object3D` (на момент добавления берётся мировая
позиция). Запись идёт в `object.position`, поэтому точки считаются в системе
координат родителя объекта.

**`new WaypointPath({ object, waypoints = [], speed = 2, mode = 'loop', onArrive?, onComplete? })`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `add(point)` | Добавляет точку; пересчитывает длину и текущую позицию. |
| `update(dt)` | Продвигает объект по пути со скоростью `speed`. |
| `reset()` | Возвращает в начало и снимает `finished`. |
| `length` / `progress` / `finished` | Длина пути, доля пройденного (0..1, запись тоже) и завершённость режима `once`. |
| `attach(engine, priority = 10)` / `detach(engine)` | Регистрирует `update(dt)` в Engine или снимает регистрацию. |
| `dispose()` | Отключается от Engine и очищает точки. |

Режимы: `loop` (по кругу), `pingpong` (туда-обратно), `once` (остановка в конце).
`onArrive` и `onComplete` вызываются при достижении конца в режиме `once`.

### NpcController

Патруль по `WaypointPath`, обнаружение цели по дистанции, углу обзора и
необязательному `lineOfSight`, преследование и возврат к текущей точке маршрута.
Движение прямое, без обхода препятствий; объект и цель должны быть в одной
системе координат.

**`new NpcController({ object, path, target, detectionRange = 8, detectionAngle = 360, loseRange = detectionRange * 1.5, chaseSpeed = 3, returnSpeed = 2, arriveDistance = 0.2, lineOfSight?, onStateChange? })`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `update(dt)` | Патрулирует `path`; при обнаружении переходит в `chase`, при потере цели — в `return`. |
| `setTarget(target)` | Меняет цель; `null` отключает обнаружение. |
| `reset()` | Возвращает в `patrol` и сбрасывает маршрут. |
| `state` | `patrol`, `chase` или `return`. |
| `attach(engine, priority = 15)` / `detach(engine)` | Регистрирует `update(dt)` в Engine или снимает регистрацию. |
| `dispose()` | Отключается от Engine и очищает ссылки и слушателей. |

`detectionAngle` — полный угол конуса в градусах; вперёд для `Object3D` считается
его локальная ось `+Z`. `lineOfSight(from, to)` возвращает `false`, чтобы запретить
обнаружение. Событие `statechange` содержит `{ state, previous }`.
Обход препятствий и navmesh не встроены — используйте собственный контроллер
движения или расширьте `_moveToward`.

### PostPipeline grade (GK9)

Финальный пасс: `grade: { vignette: 0..1, saturation, tint }` (конструктор или
`post.setGrade({...})`); по умолчанию нейтрален (0/1/белый). Плюс хук
`post.scenePassHook(renderer, scene, camera)` — пользовательский коллбэк. Вызывается
в текущем render target после мира и перед зарегистрированными вьюмоделями.

---

## Часть 1.6: источники света, LightManager, emissive

> ThreeForge Engine — часть 1.6: источники света, LightManager, emissive Что добавлено к части 1.5 (SunLight + CSM, SunCycle): PointLight — точечный источник С поддержкой куб-теней (three r186 рендерит 6 граней для isPointLight; PointLightShadow есть в ядре библиотеки — прежнее ограничение «castShadow всегда false» снято); DirectionalLight— направленный свет с target, автоподгонкой теневого орто-фрустума и снапом на тексельную сетку; SpotLight — конус + penumbra + подгонка near/far теневой камеры; createLightRig — готовый риг «солнце + небо + луна» с SunCycle; LightManager — пул источников фиксированного размера (КУЛЛИНГ по расстоянию/фраструму, бюджет источников, кроссфейд, мерцание, теневой…

### DirectionalLight

*extends `ThreeDirectionalLight`; строка 1259*

DirectionalLight — направленный свет (солнце вне CSM, луна, прожекторы «из бесконечности», вспышки молний). Направление = position → target. Надстройка над THREE.DirectionalLight: - разумные дефолты теней (bias/normalBias/radius/mapSize); - fitShadowCamera(target) — подгонка орто-фрустума под объект/Box3 (+ снап на тексельную сетку: тени не «кипят» при движении света); - followCamera(camera) — свет «едет» вместе с камерой (бесконечные миры: теневая карта покрывает только окрестность игрока). ВАЖНО: three читает light.target.matrixWorld (WebGLLights.setupView и LightShadow.updateMatrices).…

**`new DirectionalLight(color, intensity, options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `shadowMapSize` | `1024` | number: размер стороны shadow map в пикселях; для point — размер грани. |
| `shadowBias` | `-0.0005` | number: смещение сравнения глубины для борьбы с shadow acne; подбирается под масштаб сцены. |
| `shadowNormalBias` | `0.02` | number: смещение точки вдоль нормали, мировые единицы. |
| `shadowRadius` | `1.5` | number: радиус фильтрации тени; эффект зависит от режима теней. |
| `castShadow` | `false` | boolean: объект участвует в рендере shadow map. |
| `range` | — | number > 0: область/дальность источника в мировых единицах. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `setShadowRange(near, far)` | near/far теневой орто-камеры (диапазон кастеров вдоль направления). |
| `fitShadowCamera(target, o = {})` | Подогнать теневой орто-фрустум под объект (или Box3) и обновить матрицы. |
| `followCamera(camera, o = {})` | Держать свет и его цель привязанными к камере (бесконечный мир) и накрывать тенями сферу радиуса range вокруг точки интереса. |
| `aimAt(target)` | Направить свет на объект/точку (position остаётся, крутится target). |
| `copy(source, recursive)` | Копирует настройки из экземпляра того же класса; recursive управляет копированием дочерних Object3D. Возвращает this. |

### SpotLight

*extends `ThreeSpotLight`; строка 1424*

SpotLight — конус. Надстройка над THREE.SpotLight: дефолты теней, setCone()/aimAt(), подгонка near/far теневой камеры под конус.

**`new SpotLight(color, intensity, distance = 0, angle = Math.PI / 6, penumbra = 0, decay = 2, options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `shadowMapSize` | `1024` | number: размер стороны shadow map в пикселях; для point — размер грани. |
| `shadowBias` | `-0.0005` | number: смещение сравнения глубины для борьбы с shadow acne; подбирается под масштаб сцены. |
| `shadowNormalBias` | `0.02` | number: смещение точки вдоль нормали, мировые единицы. |
| `shadowRadius` | `1.5` | number: радиус фильтрации тени; эффект зависит от режима теней. |
| `shadowFocus` | `1` | number: коэффициент фокусировки теневой камеры прожектора. |
| `priority` | `1` | number: относительный приоритет источника при отборе менеджером. |
| `castShadow` | `false` | boolean: объект участвует в рендере shadow map. |
| `target` | — | THREE.Object3D: цель, на которую смотрит источник; обновляйте её matrixWorld. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `get power()` | Getter: текущая мощность intensity × π. |
| `power(p)` | Setter: p — мощность; пересчитывает intensity = p / π. |
| `setCone(angleDeg, penumbra)` | Угол конуса в ГРАДУСАХ + penumbra [0..1] (мягкость кромки). |
| `aimAt(target)` | target: Vector3 или Object3D; направляет прожектор на цель, возвращает this. |
| `fitShadowCamera(near = 0.5, far)` | Настроить near/far теневой камеры под текущий конус. |
| `copy(source, recursive)` | Копирует настройки из экземпляра того же класса; recursive управляет копированием дочерних Object3D. Возвращает this. |

### LightManager

Управляет пулом точечных источников и прожекторов: отбирает видимые по приоритету,
плавно меняет интенсивность, добавляет мерцание и планирует обновление теней.

`pointShadowSlots` и `spotShadowSlots` задают число карт. Среди активных источников
с `shadow: true` первыми получают карты закреплённые (`pin`), затем — источники
с большим текущим весом. Угасающий свет уступает теневой слот активному.
`pointShadowMapSize` / `spotShadowMapSize` задают размер карт пула. Без явного
размера используется `light.shadow.mapSize`; после `applyShadowQuality(preset, { lights })`
действуют размеры пресета, настройки исходных источников не меняются.

`shadowRate` задаёт периодическое обновление **неподвижной** сцены. Смена слота,
смещение света, изменение дальности, ближней плоскости, цели или конуса прожектора,
движение, добавление, удаление и скрытие объектов с `castShadow` не ждут таймера.
Обновляйте объекты **до** `lights.update(dt, camera)`, затем рендерьте сцену.
Для движения учитываются и старая, и новая области объекта, включая трансформацию
родителей. Включайте `castShadow` до добавления меша в сцену либо вызовите
`lights.invalidateShadows(mesh)` после включения. Для процедурной деформации,
скелетной анимации, изменения маски прозрачности или шейдера вызовите
`lights.invalidateShadows()`; при изменении геометрии или инстансов поддерживайте
актуальную `boundingSphere`, как и для отсечения в three.js.

`shadowBudget` общий для точечных источников и прожекторов. Одна куб-карта
считается одним обновлением (шесть граней). Первичная инициализация всех слотов,
включая пустые, после создания пула, смены профиля с переразмериванием или
потери карт идёт вне бюджета: three r186 требует корректную текстуру shadow sampler.
Остальные запросы обслуживаются в порядке ожидания слотов. Новое движение не
сбрасывает очередь; при `N` теневых слотах и бюджете `B > 0` непрерывно ожидающий
слот пропустит не более `ceil(N / B) − 1` кадров. Пока новая проекция ждёт, свет
остаётся видимым **без** устаревшей тени. Валидная карта при фоновом обновлении
остаётся видимой.

В `stats` за текущий кадр: `shadowUpdates` — все запрошенные у рендерера карты,
`shadowInitializations` — сколько из них вне бюджета, `shadowPending` — остаток
очереди, `shadowWaitFrames` — наибольшее число пропущенных кадров среди заявок,
включая обслуженные в этом кадре (0 — без задержки).

*extends `EventDispatcher`; строка 1558*

LightManager — бюджет источников света. ЗАЧЕМ. three компилирует шейдерную программу под КОНКРЕТНОЕ число источников (NUM_POINT_LIGHTS, NUM_SPOT_LIGHTS, NUM_*_SHADOWS — дефайны). Любой источник, который появился/исчез из traverseVisible (visible = false, слои, добавление в сцену), меняет эти числа → рекомпиляция программ → фриз. Поэтому «включать и выключать» свет через visible — антипаттерн. LightManager держит в сцене ПОСТОЯННЫЙ пул «слотов» (реальных источников с intensity = 0) и каждый кадр распределяет по ним логические источники: 1. куллинг — сфера (позиция, range) против фрустума…

**`new LightManager(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `maxPointLights` | `6` | number: целочисленный бюджет активных PointLight. |
| `maxSpotLights` | `3` | number: целочисленный бюджет активных SpotLight. |
| `pointShadowSlots` | `1` | number: бюджет точечных источников с тенями. |
| `spotShadowSlots` | `1` | number: бюджет прожекторов с тенями. |
| `fadeReserve` | `2` | резерв слотов под угасающие источники (кроссфейд не вытесняет активные) |
| `fadeTime` | `0.25` | number: время плавного появления/исчезновения источника, секунды. |
| `hysteresis` | `0.2` | number: относительный запас при выборе источников, снижает переключения на границе бюджета. |
| `defaultRange` | `24` | number: дальность влияния для записей без явного range, мировые единицы. |
| `globalIntensity` | `1` | number: общий множитель интенсивности управляемых источников. |
| `shadowBudget` | `0` | Повторных обновлений карт за кадр (0 = без лимита). |
| `shadowRate` | `0` | Частота фонового обновления, Гц (0 = каждый кадр). |
| `profile` | `false` | boolean: собирать измерения времени для диагностики. |
| `enabled` | `true` | boolean: включить работу системы. |
| `scene` | — | THREE.Scene: сцена, с которой работает менеджер; null отключает автоматическое добавление объектов. |
| `camera` | — | THREE.Camera: камера наблюдателя для расстояний, следования и отсечения. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `setBudget(maxPoint, maxSpot, o = {})` | Изменить бюджет источников «на лету» (смена уровня графики, настройка). v2.7: `o.shadowBudget`, `o.shadowRate` — без пересоздания слотов. |
| `setScene(scene)` | Привязать сцену (пул слотов создаётся один раз). |
| `add(light, options = {})` | Зарегистрировать источник. |
| `remove(light)` | Снять источник с регистрации (слот освобождается на следующем кадре). |
| `find(light)` | light: зарегистрированный источник; возвращает запись менеджера либо null. |
| `setEnabled(light, on)` | light: зарегистрированный источник, on: boolean; включает/выключает запись. |
| `setIntensity(light, v)` | light: источник, v: числовая базовая intensity до мерцания. |
| `setRange(light, range)` | light: источник, range: дальность влияния в мировых единицах. |
| `setPriority(light, p)` | light: источник, p: числовой приоритет при отборе в бюджет. |
| `setShadowRate(light, hz)` | v2.7: частота обновления теневой карты источника (Гц; 0 = каждый кадр). Опция `shadowRate` есть и у `add(light, options)`. |
| `invalidateShadows(caster)` | Запросить обновление через общую очередь. Необязательный `caster` — меш текущей сцены для отслеживания после включения `castShadow`. |
| `setFlicker(light, preset)` | light: зарегистрированный источник; preset: имя LIGHT_FLICKER, конфиг или null для ровного света. |
| `setGroupEnabled(group, on)` | Массовое включение/выключение группы (например, 'torches'). |
| `setDayFactor(f)` | 0 = ночь, 1 = день. |
| `update(dt, camera)` | dt: секунды, camera: камера; выполняет отбор источников, бюджет теней, переходы и запись в реальные слоты света. |
| `getStats()` | Возвращает статистику менеджера (числа объектов/активных ресурсов) для UI и профилирования. |
| `getActive(out = [])` | Список активных источников (для отладки/HUD). |
| `restoreAll()` | Сбросить все слоты и бленды (смена сцены/уровня, телепорт камеры). |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

*Приватные (`_…`, не часть публичного контракта): 9 — `_buildSlots`, `_addSlot`, `_resolveFlicker`, `_entry`, `_assignSlots`, `_grantShadowUpdates`, `_clearSlots`, `_disposeSlots`, `_removeLights`*

### EmissiveManager

*extends `EventDispatcher`; строка 2369*

EmissiveManager — время и транзиенты свечения. Держит общее время (TF_EMISSIVE_TIME) и список материалов; умеет вспышки (flash) и плавную смену силы (setIntensity с tween). Регистрируется как система Engine (update(dt)).

**`new EmissiveManager(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `time` | `0` | number: начальное время анимации, секунды. |
| `autoTime` | `true` | boolean: продвигать время анимации в update(dt); false — время задаётся вручную. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `register(material)` | material: материал с installEmissivePatch; регистрирует анимацию emissive. |
| `unregister(material)` | Удаляет регистрацию материала; сам материал не освобождает. |
| `setIntensity(material, v)` | Мгновенная сила свечения (без анимации). |
| `fadeIntensity(material, to, time = 0.4, easing = 'smooth')` | Плавная смена силы свечения. |
| `flash(material, power = 4, duration = 0.3)` | material: материал; power: добавка к интенсивности, duration: секунды. Вспышка с экспоненциальным спадом; совместима с fadeIntensity. |
| `setTime(t)` | t: абсолютное время в секундах для общих emissive uniforms. |
| `update(dt)` | dt: секунды; продвигает время анимации зарегистрированных материалов. |
| `getStats()` | Возвращает статистику менеджера (числа объектов/активных ресурсов) для UI и профилирования. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

### tfFlickerValue(f, t, phase = 0)

*строка 1135*

Значение мерцания (множитель интенсивности) для конфига f в момент t.

### createLightRig(options = {})

*строка 1484*

```
createLightRig — готовый риг дневного цикла.
Собирает SunLight (CSM-тени) + HemisphereLight (небо/земля) + DirectionalLight
(луна; v2.7 — опционально С тенями) и SunCycle, который ими управляет. Всё
кладётся в Group, чтобы игра добавляла в сцену один объект. Group ДОЛЖНА
стоять в начале координат: SunLight вычисляет направление из МИРОВОЙ позиции.
@param {THREE.Scene} [options.scene] Куда добавить group (иначе — вручную).
@param {THREE.Camera} [options.camera] Камера для лунных теней (или rig.bindShadowCamera позже).
@param {boolean| object} [options.moonShadow] v2.7: лунные тени — true или
  { mapSize=1024, range=60, distance, bias, normalBias, radius }.
  castShadow включается СРАЗУ (NUM_DIR_LIGHT_SHADOWS стабилен → без
  рекомпиляций в рантайме); ночью SunCycle включает autoUpdate и
  followCamera(range) вокруг камеры, днём проход теней не рендерится.
  v2.9 (D2): при включённом moonShadow риг ставит `moon.shadow.needsUpdate =
  true` — карта луны рендерится один раз на первом кадре при любом времени
  суток; без неё днём `shadow.map === null`, и sampler2DShadow в PCF/PCFSoft
  получал плейсхолдер без COMPARE_MODE (GL INVALID_OPERATION 1282 → все draw
  освещаемых материалов отбрасывались, кадр = одно небо).
@returns {{group, sun, hemi, moon, cycle, setTime, update, bindShadowCamera, dispose}}
```

### installEmissivePatch(material, options = {})

*строка 2272*

```
Включить на материале «живое» свечение (светящуюся текстуру).
Патч компонуется с туманом/тенями/дизером и добавляет стабильный ключ кэша
программ (tfAddProgramCacheKey), поэтому материалы с разными опциями
свечения НЕ сливаются в одну шейдерную программу.
@param {THREE.Material} material MeshStandard/Physical/Lambert/Phong/Toon.
@param {object} [options]
@param {THREE.Texture} [options.map] Текстура свечения (свой сэмплер,
НЕ material.emissiveMap — штатная карта three продолжает работать).
@param {THREE.ColorRepresentation} [options.color=0xffffff] Цвет свечения.
@param {number} [options.intensity=1] HDR-сила; > 1 → попадает в bloom.
@param {[number,number]} [options.uvScale] / [options.uvOffset] Тайлинг.
@param {[number,number]} [options.scroll] Скорость UV-скролла (uv/с).
@param {number} [options.pulseSpeed] Гц пульсации (0 = нет).
@param {number} [options.pulseAmount] Глубина пульсации (0..1+).
@param {number} [options.flicker] Глубина мерцания (0..1).
@param {number} [options.phase] Фаза (для рассинхронизации экземпляров).
@param {'none'|'alpha'|'luma'} [options.mask] Канал маски свечения.
@param {object| false} [options.fresnel] { power, amount, color } — ободок.
@param {boolean} [options.instancePhase] Разная фаза на экземпляр InstancedMesh.
@returns {THREE.Material} Тот же материал (патчится на месте).
```

### applyEmissiveOptions(material, options = {})

*строка 2338*

Обновить параметры уже пропатченного материала (без рекомпиляции, если не меняются define'ы: map/fresnel/instancePhase задаются один раз).

### createEmissiveTexture(kind = 'glow', size = 256, options = {})

*строка 2488*

```
@param {string} [kind='glow'] Один из EMISSIVE_TEXTURE_KINDS.
@param {number} [size=256]
@param {{color?:THREE.ColorRepresentation, seed?:number, scale?:number,
alphaMask?:boolean}} [options]
@returns {THREE.DataTexture}
```

### createEmissiveMaterial(options = {})

*строка 2600*

```
Удобный конструктор «светящегося» материала: MeshStandardMaterial с
установленным emissive-патчем.
@param {object} [options] См. installEmissivePatch + { roughness, metalness,
color, emissive, emissiveIntensity, side, transparent }.
@returns {THREE.MeshStandardMaterial}
```

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `LIGHT_FLICKER` | ключи: `none`, `pulse`, `breath`, `candle`, `torch`, `fire`, `tv`, `fluorescent`, `broken`, `strobe`, `beacon` | ------------------------------- мерцание ---------------------------------- Пресеты для LightManager.setFlicker(). Все функции детерминированы по (время, фаза)… |
| `TF_EMISSIVE_TIME` | ключи: `value` | Общее время для всех emissive-материалов (живой uniform-объект). |
| `EMISSIVE_TEXTURE_KINDS` | `['glow', 'stripes', 'cells', 'grid', 'runes', 'noise', 'windows', 'scanline']` | Массив допустимых строковых имён для соответствующей фабрики/типа деталей. |

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_EMISSIVE_GLSL` | GLSL, ~1 КБ | Строка GLSL для TF_EMISSIVE_GLSL. Используется соответствующим материалом/проходом; не функция JavaScript. |

---

## Часть 1.75: туман

> ThreeForge Engine — часть 1.75: туман (единая модель, FogManager, оптимизации) Единая система тумана движкового уровня: 1. TF_FOG_GLSL — один шейдерный чанк-источник правды для ВСЕХ материалов: - линейный туман smoothstep(near, far, viewDepth) — формула 1:1 со встроенным fog_fragment three.js r186 (стык «террейн/кастомный шейдер» бесшовный); - экспоненциальный exp2 туман 1-exp(-ρ²d²) — физичнее для воды/дымки; - режимы смешиваются униформой modeBlend → переключение linear↔exp2 БЕЗ рекомпиляции шейдерных программ (define FOG_EXP2 больше не решает); - аналитический HEIGHT-FOG: плотность ρ(y)=h·exp(-k(y-y0)), точный интеграл вдоль луча камера→фрагмент (2 exp, без реймарша) — туман скапливается…

### FogManager

*extends `EventDispatcher`; строка 2768*

FogManager — система Engine (update(dt)). Связи (всё опционально, null = не трогать): scene.fog — near/far/color (совместимость + fallback непропатченных) camera — адаптивный far (adaptiveFar) sunCycle — автопогода (время/закат) + живой sunDirection baseColor — «горизонт» от SunCycle (база финального цвета) sky / skyRadius — follow+scale купола под camera.far skyUniforms — uSkyFogAmt (скай-туман; цвет — общий tfFogColor) waterLevel — подводный оверлей (камера ниже → exp2 муть) Поток кадра: погода-цель (пресет ИЛИ auto по SunCycle) → экспоненциальное сглаживание → подводный бленд → commit…

**`new FogManager(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `skyRadius` | `2400` | number: опорный радиус неба, мировые единицы. |
| `waterLevel` | `0` | number: плоский уровень воды, мировая координата Y. |
| `heightBase` | `0` | number: базовая высота слоя высотного тумана, мировая Y. |
| `baseFar` | `3000` | y0 height-слоя |
| `responseTime` | `0.9` | предел camera.far |
| `adaptiveFar` | `true` | boolean: адаптировать дальнюю плоскость камеры к видимости в тумане. |
| `inscatterBoost` | `1` | художественный множитель инсаттеринга солнца в тумане (золотая дымка против солнца «как в жизни» на закате/рассвете, но сильнее) |
| `enabled` | `true` | Общий туман материалов, неба и облаков. Менять через `setEnabled()`. |
| `distanceScale` | `1` | Масштаб near/far и обратный масштаб density/heightDensity; конечное число >0. Подводные расстояния сохраняются. |
| `scene` | `null` | THREE.Scene: сцена, с которой работает менеджер; null отключает автоматическое добавление объектов. |
| `camera` | `null` | THREE.Camera: камера наблюдателя для расстояний, следования и отсечения. |
| `sunCycle` | `null` | SunCycle или null: связь с дневным освещением. |
| `baseColor` | `null` | ColorRepresentation или null: переопределение базового цвета тумана. |
| `sky` | `null` | живой Color горизонта (SunCycle) |
| `skyUniforms` | `null` | object или null: общие uniforms неба; предпочтительно связывать через createSkySystem. |
| `preset` | `'auto', true` | камера стартует с far=3000 |
| `shaderColorSpace` | — | пространство цвета шейдерных униформ тумана |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `get presetLabel()` | Человекочитаемая подпись текущего пресета. |
| `get isUnderwater()` | boolean: камера ниже waterLevel с учётом настроек подводного режима. |
| `setShaderColorSpace(mode)` | (униформы перезаписываются каждый _commit). |
| `setEnabled(value)` | Включить/выключить туман и вуаль горизонта без изменения пресета. Возвращает `this`. |
| `setDistanceScale(value)` | Масштаб атмосферы под размеры мира; применяет сразу, возвращает `this`. Некорректное значение — `RangeError`. |
| `setPreset(name, immediate = false)` | name: ключ FOG_PRESETS; immediate=true применяет сразу, false — плавно в update(dt). |
| `cyclePreset()` | Переключает на следующий пресет из FOG_PRESET_ORDER. |
| `update(dt)` | dt: секунды; рассчитывает переход, высотный/подводный туман и связанные uniforms. |
| `getState()` | Возвращает снимок текущего состояния для UI/отладки; изменение снимка не является API настройки. |

*Приватные (`_…`, не часть публичного контракта): 4 — `_computeTarget`, `_applyWeatherInfluence`, `_readBaseColor`, `_commit`*

**События** (`EventDispatcher`): `preset`, `farchange`

### installFogPatch(material, fog)

*строка 2684*

installFogPatch — единый туман в стандартных материалах three.js. Ставится ПОСЛЕ installSunShadowPatch (или до — порядок не важен: патчи компонируются, участки шейдера не пересекаются). material.fog должен быть true (define USE_FOG ставит рендерер при scene.fog !== null && material.fog). Кэш программ: базовый customProgramCacheKey() = onBeforeCompile.toString(), поэтому пропатченные и…

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `FOG_PRESETS` | ключи: `clear`, `haze`, `fog`, `dense` | Пресеты погоды. Значения — цели сглаживания FogManager (responseTime), height.falloff — скорость оседания слоя (0.05 ≈ e-сложение на 20 м). near/far пресетов… |
| `FOG_PRESET_ORDER` | `['auto', 'clear', 'haze', 'fog', 'dense']` | Массив строк: порядок режимов при cyclePreset/cycleMode/cycleQuality или доступные уровни качества. |

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_FOG_GLSL` | GLSL, ~2 КБ | TF_FOG_GLSL — общие униформы и функции тумана. Униформы (объекты {value} ОДНИ на сцену — FogManager пишет раз в кадр, все материалы видят обновление без… |

---

## Часть 1.9: частицы и погода

> GPU-поля используют статические seed-атрибуты и интегралы перемещения в uniforms: изменение ветра/скорости не переносит частицы скачком. CPU-пул обслуживает эмиттеры и брызги. Карта поверхности опциональна.

### ParticleManager

*extends `EventDispatcher`; строка 3811*

ParticleManager — система Engine (fixedUpdate: симуляция CPU-пулов; update: время/центр/качество/упаковка). Владеет атласом, общими униформами (uTime/uCenter/uWind — одни объекты на все поля), гравитацией и ветром (ветер пишет WeatherManager — влияет и на GPU-поля, и на CPU-частицы). Адаптивное качество: FPS-EMA от engine.stats; тиры low/medium/high переключаются с гистерезисом (< 34 вниз, > 56 вверх) и кулдауном 3 с — бюджеты GPU-полей масштабируются множителем, буферы НЕ пересоздаются. Режим 'auto' или фиксированный (клавиша B в игре).

**`new ParticleManager(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `atlasSize` | `256` | number: сторона процедурного атласа частиц в пикселях. |
| `scene` | `null` | THREE.Scene: сцена, с которой работает менеджер; null отключает автоматическое добавление объектов. |
| `camera` | `null` | THREE.Camera: камера наблюдателя для расстояний, следования и отсечения. |
| `quality` | `'auto'` | string: 'auto', 'low', 'medium', 'high'; масштабирует бюджет частиц. |
| `gravity` | — | THREE.Vector3: ускорение частиц, мировые единицы/с². |
| `fog` | — | FogManager или null: общие uniforms тумана. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `createField(options)` | options: настройки ParticleField; автоматически передаёт atlas, shared uniforms, fog и parent. Возвращает управляемое GPU-поле. |
| `createSystem(options)` | options: настройки ParticleSystem; возвращает управляемую CPU-систему с общей физикой частиц и материалом. |
| `destroyField(field)` | Уничтожить поле и снять его с регистрации в менеджере. |
| `destroySystem(system)` | Уничтожить CPU-систему и снять её с регистрации. |
| `setQuality(mode)` | mode: ключ TF_QUALITY_TIERS (см. TF_QUALITY_ORDER); меняет множитель бюджета частиц. |
| `cycleQuality()` | Выбирает следующий режим качества из TF_QUALITY_ORDER. |
| `fixedUpdate(h)` | h: фиксированный шаг в секундах; симулирует CPU-частицы. Engine вызывает автоматически при addSystem(manager). |
| `update(dt, alpha, engine)` | dt: секунды; обновляет время, центр GPU-полей, камеру и отображение. alpha/engine — стандартный контракт Engine. |
| `getStats()` | Возвращает статистику менеджера (числа объектов/активных ресурсов) для UI и профилирования. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

*Приватные (`_…`, не часть публичного контракта): 2 — `_applyQualityMode`, `_autoQuality`*

**События** (`EventDispatcher`): `quality`

### ParticleField

*строка 3399*

ParticleField — GPU-поле со статическими seed-атрибутами. Менеджер обновляет время, мировую позицию камеры и интегралы перемещения; standalone-поле делает это через `update(dt, camera)`. `configure`, `setIntensity`, `setBudget`, `setBox` сохраняют материал и буферы. Изменение размера бокса перераспределяет частицы; погода использует фиксированный объём.

**`new ParticleField(options)`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `budget` | `this.capacity` | number: используемая часть capacity, ограничивается вместимостью. |
| `seed` | `9176` | number: seed детерминированного PRNG/шума. |
| `renderOrder` | `5` | бокс всегда вокруг камеры |
| `additive` | `false` | boolean: аддитивное смешивание (свечение) вместо обычного alpha blending. |
| `manager` | — | ParticleManager: владелец поля/системы; обычно передаётся createField/createSystem автоматически. |
| `capacity` | — | number: положительное целое, максимальное количество частиц; задаёт размер буферов. |
| `mode` | — | `sprite` (по умолчанию), `streak` или `points`. Последний рисует мелкие симметричные частицы одной вершиной, без flutter и rotation. Размер ограничен WebGL. |
| `atlas` | — | THREE.Texture: атлас спрайтов; ParticleManager передаёт общий атлас. |
| `shared` | — | object: общие uniform-объекты времени/камеры/ветра; обычно создаёт ParticleManager. |
| `fogUniforms` | — | object: набор FogManager.uniforms; менеджер передаёт автоматически. |
| `tile` | — | number: индекс тайла в процедурном атласе (целое). |
| `color` | — | ColorRepresentation: цвет GPU-поля частиц. |
| `opacity` | — | number: непрозрачность, обычно 0..1. |
| `size` | — | [number,number]: минимальный и максимальный размер спрайта в мировых единицах. |
| `fall` | — | number: скорость падения GPU-частиц, мировые единицы/с. |
| `sway` | — | [number,number]: амплитуда и частота бокового колебания частиц. |
| `edgeFade` | — | number: ширина мягкого исчезновения у границы wrap-бокса. |
| `box` | — | [number,number,number]: положительные размеры wrap-бокса X/Y/Z. |
| `parent` | — | THREE.Object3D или null: куда автоматически добавлять созданные меши. |
| `flutter` | `0` | Покачивание плоскости снежинки, 0..1. |
| `rotation` | `1` | Множитель вращения спрайта. |
| `nearFade` | `0` | Радиус затухания у камеры, м; 0 отключает. |
| `exposure` | `0` | Добавка к длине streak: скорость × экспозиция (с). |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `configure(options)` | Частичные `fall`, `opacity`, `color`, `size`, `sway`, `flutter`, `rotation`, `nearFade`, `exposure`. |
| `setIntensity(v)` | v: конечное число >=0, обычно 0..1; 0 скрывает поле после прогрева, 1 — полная видимость. |
| `setBudget(n)` | Бюджет до множителя качества, ограниченный capacity. |
| `setBox(x, y, z)` | x,y,z: положительные размеры wrap-бокса частиц в мировых единицах; возвращает this. |
| `update(dt, camera = null)` | dt: секунды, camera: центр wrap-объёма. Для самостоятельного поля обновляет время, прогрев и видимость; при подключённом ParticleManager ничего не делает. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

*Приватные (`_…`, не часть публичного контракта): 1 — `_refresh`*

### ParticleSystem

*extends `EventDispatcher`; строка 3526*

ParticleSystem — CPU-пул частиц (один draw call на систему). Память: один Float32Array со stride TF_PSTRIDE (27 float на частицу) — SoA- доступ в симуляции, swap-remove при смерти (copyWithin 108 байт), живой префикс [0, live) всегда плотный. Атрибуты упакованы в три vec4 на инстанс (позиция+размер / цвет+альфа / поворот+тайл+растяжение) и загружаются updateRanges ТОЛЬКО на длину живого префикса. Эмиттеры: непрерывные (rate + аккумулятор в fixedUpdate, с защитой от «пулемёта» после лагов) и разовые burst(cfg, count). Конфиг спавна — обычный объект (создаётся один раз на эмиттер/пресет, НЕ в…

**`new ParticleSystem(options)`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `renderOrder` | `5` | позиции частиц |
| `additive` | `false` | boolean: аддитивное смешивание (свечение) вместо обычного alpha blending. |
| `manager` | — | ParticleManager: владелец поля/системы; обычно передаётся createField/createSystem автоматически. |
| `capacity` | — | number: положительное целое, максимальное количество частиц; задаёт размер буферов. |
| `random` | — | источник случайности |
| `atlas` | — | THREE.Texture: атлас спрайтов; ParticleManager передаёт общий атлас. |
| `shared` | — | object: общие uniform-объекты времени/камеры/ветра; обычно создаёт ParticleManager. |
| `fogUniforms` | — | object: набор FogManager.uniforms; менеджер передаёт автоматически. |
| `parent` | — | THREE.Object3D или null: куда автоматически добавлять созданные меши. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `addEmitter(config)` | ------------------------------- эмиттеры -------------------------------- |
| `removeEmitter(emitter)` | emitter: объект от addEmitter(); прекращает последующую эмиссию. |
| `burst(config, count)` | age*NaN >= 1 всегда false — пул необратимо забивался). |
| `clear()` | Обнуляет количество живых частиц; буферы остаются для повторного использования. |
| `fixedUpdate(h)` | ------------------------------ симуляция -------------------------------- |
| `update()` | ------------------------- упаковка и аплоад ------------------------------ |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

*Приватные (`_…`, не часть публичного контракта): 2 — `_spawnOne`, `_kill`*

### WeatherManager

*extends `EventDispatcher`; строка 3992*

WeatherManager — режимы clear/rain/snow/storm, плавные переходы, общий ветер для GPU- и CPU-частиц. Интенсивность управляет плотностью осадков; прозрачность настраивается отдельно. Дождь — ориентированные по скорости тонкие следы, снег — спрайты с разбросом размера, скорости, вращением и дрейфом. Под водой осадки и эмиттер брызг отключаются. Регистрируйте погоду перед ParticleManager: `engine.addSystem(weather, -1)`.

**`new WeatherManager(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `waterLevel` | `0` | number: плоский уровень воды, мировая координата Y. |
| `camera` | `null` | THREE.Camera: камера наблюдателя для расстояний, следования и отсечения. |
| `particles` | `null` | ParticleManager: создаёт и обновляет осадки; без него частицы погоды не создаются. |
| `fog` | `null` | FogManager или null: общие uniforms тумана. |
| `audio` | `null` | AudioManager или null: процедурный звук погоды/грома; требуется unlock(). |
| `terrain` | `null` | Terrain: источник аналитических высот; для смещённого мира передавайте groundFn. |
| `skyUniforms` | `null` | object или null: общие uniforms неба; предпочтительно связывать через createSkySystem. |
| `lightning` | `null` | объект с intensity: источник вспышки молнии, обычно Light; опционален. |
| `splashSystem` | `null` | Внешний ParticleSystem для брызг; погода не уничтожает его. |
| `mode` | `'clear'` | Начальный режим. |
| `groundFn` | `null` | Высота видимой поверхности; при отсутствии используется `terrain.height`. |
| `splashes` | `false` | Создать собственный CPU-пул брызг (512 частиц), если нет `splashSystem`. |

Конструктор также принимает все параметры `configure(options)`:

| Параметр | По умолчанию | Диапазон / единицы |
|---|---|---|
| `intensity` | `1` | 0..1; rain дополнительно ×0.85, storm/snow ×1 |
| `transition` | `1.1` | 0..60 с, постоянная экспоненциального перехода; 0 — сразу |
| `wind.speed` | `null` | 0..60 м/с; null — по погоде |
| `wind.direction` | `null` | Градусы: 0 — +X, 90 — +Z; null — автоматический дрейф |
| `wind.gusts` | `0.35` | 0..1, амплитуда порывов; 0 — постоянная скорость |
| `rain.density`, `snow.density` | `0.028`, `0.045` | 0..1 частиц/м³, ограничено capacity и качеством |
| `rain.speed`, `snow.speed` | `18`, `1.15` | 0..80 м/с, индивидуальный разброс ±25% |
| `rain.opacity`, `snow.opacity` | `0.55`, `0.9` | 0..1 |
| `rain.radius`, `snow.radius` | `45`, `35` | 5..100 м, половина ширины/глубины бокса |
| `rain.height`, `snow.height` | `40`, `32` | 5..100 м, полная высота бокса |
| `rain.width` | `0.045` | 0.001..1 м |
| `rain.length` | `0.55` | 0..10 м, базовая длина следа |
| `rain.exposure` | `0.018` | 0..0.1 с, добавка к длине от скорости |
| `snow.size` | `[0.08, 0.24]` | Два размера, 0.005..2 м |
| `snow.sway`, `snow.frequency` | `0.65`, `0.9` | 0..5 м и 0..10 рад/с |
| `snow.flutter` | `0.75` | 0..1, покачивание плоскости |
| `splashRate` | `150` | 0..1000 частиц/с при rain=1; требует пул и groundFn/terrain |

`configure` меняет только переданные параметры, ограничивает числа допустимым диапазоном,
игнорирует NaN/Infinity. `getSettings()` возвращает независимую копию.
Брызги рассеяны около камеры по поверхности суши; это статистический эффект, не
индивидуальные столкновения GPU-капель. Опциональная карта высот 64×64 обновляется
раз в 0.25 с или при перемещении камеры на 2 м и отсекает дождь/снег ниже земли/воды.
Это приближение высотной поверхности, без накопления снега и геометрии навесов.
Для фасада мира передавайте `(x,z) => world.groundHeight(x,z)`; `setGround(null)`
отключает отсечение и появление новых брызг. Размеры бокса/плотность меняют бюджет
без пересоздания буферов. Экспорты и CPU-пул совместимы с прежними вызовами.

**Методы:**

| Сигнатура | Описание |
|---|---|
| `configure(options)` | Частично настроить осадки и ветер; возвращает this. |
| `getSettings()` | Копия текущей конфигурации. |
| `setGround(groundFn)` | Заменить функцию поверхности или отключить через null. |
| `get modeLabel()` | Человекочитаемое название режима погоды. |
| `setMode(name, immediate = false)` | name: clear/rain/snow/storm; immediate=true применяет параметры сразу, иначе переход идёт в update(dt). |
| `cycleMode()` | Следующий режим из WEATHER_ORDER. |
| `update(dt)` | dt: секунды; обновляет переход погоды, ветер, осадки, брызги и молнии. |
| `getState()` | Возвращает снимок текущего состояния для UI/отладки; изменение снимка не является API настройки. |
| `dispose()` | Останавливает гром и фоновые звуки, удаляет поля и эмиттеры из менеджера частиц, разрывает связи с туманом. |

*Приватные (`_…`, не часть публичного контракта): 3 — `_strike`, `_updateLightning`, `_updateAudio`*

**События** (`EventDispatcher`): `mode`, `lightning`

### TFInstancedBufferGeometry

*extends `BufferGeometry`; строка 3068*

InstancedBufferGeometry — в бандл класс не вошёл, но WebGLRenderer и WebGLBindingStates работают с ним по контракту: - geometry.isInstancedBufferGeometry → renderInstances(start, count, min(instanceCount, _maxInstanceCount)); - _maxInstanceCount рендерер сам выставляет из первого инстанс-атрибута (meshPerAttribute * count) и удаляет при dispose геометрии.

**Конструктор:** `new TFInstancedBufferGeometry()`

**Методы:**

| Сигнатура | Описание |
|---|---|
| `copy(source)` | source: совместимая BufferGeometry; копирует геометрию/instanceCount и возвращает this. |

### createParticleAtlas(size = 256)

*строка 3087*

Генерирует процедурный атлас спрайтов частиц 2×2 (`DataTexture`, RGBA): мягкие круги, вспышки/кольца, звезда с гало, снежинка — для `createParticleMaterial` и `ParticleSystem`.

### createParticleMaterial(options)

*строка 3331*

createParticleMaterial — фабрика материалов частиц. mode: 'gpu-sprite' | 'gpu-streak' | 'gpu-points' | 'cpu'; additive — аддитивный блендинг. fogUniforms — ССЫЛКИ на uniform-объекты FogManager (live, без копий). shared — общие униформы ParticleManager (uTime/uCenter/uWind): одна запись на кадр видна всем полям сразу.

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_TILE_PAD` | `0.02` | Атлас спрайтов: 2×2 тайла по 128 px (всего 256×256, RGBA8, sRGB, mipmaps). Тайл 0 — мягкая точка (снег, брызги), 1 — glow (искры, аддитив), 2 — полоса дождя… |
| `TF_TILE_SCALE` | `0.46` | number: UV-размер тайла атласа с учётом padding. |
| `TF_TILE_PAD_UV` | `TF_TILE_PAD * 2` | генератором атласа, чтобы альфа гарантированно уходила в 0 на кромке тайла (N10). |
| `TF_PARTICLES_SPRITE_VERT` | `TF_PARTICLES_GLSL_COMMON_VERT + ` void main() { 	vec3 vel = …` | Строка GLSL для TF_PARTICLES_SPRITE_VERT. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_PARTICLES_STREAK_VERT` | `TF_PARTICLES_GLSL_COMMON_VERT + ` void main() { 	vec3 vel = …` | Строка GLSL для TF_PARTICLES_STREAK_VERT. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_PSTRIDE` | `27` | ParticleSystem — CPU-пул частиц (один draw call на систему). Память: один Float32Array со stride TF_PSTRIDE (27 float на частицу) — SoA- доступ в симуляции… |
| `TF_P_POS` | `0` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): позиция XYZ. Не опция конструктора. |
| `TF_P_VEL` | `3` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): скорость XYZ. Не опция конструктора. |
| `TF_P_AGE` | `6` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): возраст. Не опция конструктора. |
| `TF_P_INVLIFE` | `7` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): обратная длительность жизни. Не опция конструктора. |
| `TF_P_SIZE0` | `8` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): начальный размер. Не опция конструктора. |
| `TF_P_SIZE1` | `9` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): конечный размер. Не опция конструктора. |
| `TF_P_ROT0` | `10` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): начальное вращение. Не опция конструктора. |
| `TF_P_ROTV` | `11` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): угловая скорость. Не опция конструктора. |
| `TF_P_C0` | `12` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): начальный RGB. Не опция конструктора. |
| `TF_P_C1` | `15` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): конечный RGB. Не опция конструктора. |
| `TF_P_ALPHA` | `18` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): непрозрачность. Не опция конструктора. |
| `TF_P_FADEIN` | `19` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): время появления. Не опция конструктора. |
| `TF_P_DRAG` | `20` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): сопротивление. Не опция конструктора. |
| `TF_P_GSCALE` | `21` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): множитель гравитации. Не опция конструктора. |
| `TF_P_TILE` | `22` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): тайл атласа. Не опция конструктора. |
| `TF_P_STRETCH` | `23` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): растяжение спрайта. Не опция конструктора. |
| `TF_P_WINDF` | `24` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): влияние ветра. Не опция конструктора. |
| `TF_P_TURBA` | `25` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): амплитуда турбулентности. Не опция конструктора. |
| `TF_P_TURBF` | `26` | Числовое смещение в packed-массиве CPU-частицы (stride TF_PSTRIDE): частота турбулентности. Не опция конструктора. |
| `TF_QUALITY_MUL` | ключи: `low`, `medium`, `high` | ParticleManager — система Engine (fixedUpdate: симуляция CPU-пулов; update: время/центр/качество/упаковка). Владеет атласом, общими униформами… |
| `TF_QUALITY_ORDER` | `['auto', 'low', 'medium', 'high']` | Массив строк: порядок режимов при cyclePreset/cycleMode/cycleQuality или доступные уровни качества. |
| `TF_QUALITY_TIERS` | `['low', 'medium', 'high']` | Массив строк: порядок режимов при cyclePreset/cycleMode/cycleQuality или доступные уровни качества. |
| `WEATHER_MODES` | ключи: `clear`, `rain`, `snow`, `storm` | WeatherManager — погода как игровая система (часть 1.9). Режимы: clear/rain/snow/storm (цикл — клавиша R в игре). Интенсивности сглаживаются экспоненциально… |
| `WEATHER_ORDER` | `['clear', 'rain', 'snow', 'storm']` | Массив строк: порядок режимов при cyclePreset/cycleMode/cycleQuality или доступные уровни качества. |
| `defaultFogUniforms` | `_tfDefaultFogUniforms` | FogManager не нужен (прежнее приватное имя _tfDefaultFogUniforms). |

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_PARTICLES_GLSL_COMMON_VERT` | GLSL, ~2 КБ | Шейдеры частиц (GLSL1-синтаксис, как у неба/воды: бандл r186 сам конвертирует attribute/varying/gl_FragColor/texture2D для WebGL2). Вершинный GPU-режим (поля)… |
| `TF_PARTICLES_CPU_VERT` | GLSL, ~1 КБ | Строка GLSL для TF_PARTICLES_CPU_VERT. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_PARTICLES_FRAG` | GLSL, ~1 КБ | Строка GLSL для TF_PARTICLES_FRAG. Используется соответствующим материалом/проходом; не функция JavaScript. |

---

## Часть 2: шум, террейн, физика, ввод, звук

> ThreeForge Engine — часть 2: шум, террейн, физика, ввод, звук (читаемая версия + исправления; математика генерации сохранена 1:1, чтобы мир с тем же seed выглядел идентично)

### SimplexNoise

*строка 4335*

SimplexNoise — 2D симплекс-шум (таблица перестановок из seed).

**Конструктор:** `new SimplexNoise(seed = 0)`

**Методы:**

| Сигнатура | Описание |
|---|---|
| `noise2D(x, y)` | x,y: числовые координаты шума; возвращает детерминированное значение около [-1,1] для seed экземпляра. |

### Terrain

*строка 4409*

Terrain — процедурный высотный ландшафт: height(x,z), normal(), buildChunkGeometry(), scatter() (деревья/камни/трава). ИСПРАВЛЕНО/УЛУЧШЕНО: - height() больше НЕ создаёт замыкания и объекты-опции на каждый вызов (это горячий путь: физика дёргает его 5 раз на тело на шаг) — меньше GC; - buildChunkGeometry() теперь пишет АНАЛИТИЧЕСКИЕ нормали в атрибут normal (раньше они считались и выбрасывались, а затем computeVertexNormals() пересчитывал худшие — были швы на стыках чанков и двойная работа); - индекс чанка Uint16, когда вершин < 65536 (экономия памяти/пропускной способности), Uint32 — только…

**`new Terrain(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `scale` | `0.004` | ВНИМАНИЕ: scale |
| `amplitude` | `40` | number: вертикальный масштаб шума рельефа, мировые единицы. |
| `octaves` | `5` | number: количество слоёв FBM; целое, влияет на детализацию и стоимость. |
| `ridgeMix` | `0.35` | number 0..1: доля гребневого шума в рельефе. |
| `waterLevel` | `-6` | number: плоский уровень воды, мировая координата Y. |
| `seed` | `0` | number: seed детерминированного PRNG/шума. |
| `palette` | — | переопределение палитры числами [r,g,b] (линейные): { sand, snow, rock, grassA, grassB } |
| `editCellSize` | `1` | v3.0 (T1): размер ячейки sparse-сетки рантайм-правок высот (мировые единицы, > 0). |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `height(x, z)` | Базовый fbm + примесь «хребтов» (ridge noise). При наличии правок возвращает базовую высоту + `getEditDelta(x, z)`. |
| `normal(x, z, out, eps = 0.5)` | Нормаль поверхности центральными разностями (eps — шаг выборки). |
| `editHeight(x, z, radius, amount, mode = 'raise')` | v3.0 (T1): радиальная кисть правки высот. `mode` — `'raise'` \| `'lower'` \| `'flatten'` \| `'smooth'`; для raise/lower `amount` — величина, для flatten/smooth — сила `0..1`. Правки хранятся sparse-сеткой `editCellSize` и плавно интерполируются. Возвращает `this`. |
| `getEditDelta(x, z)` | v3.0 (T1): билинейная дельта высоты из sparse-сетки правок (`0`, если правок нет). |
| `clearEdits()` | v3.0 (T1): очистить все рантайм-правки — возврат к bit-for-bit базовому рельефу. Возвращает `this`. |
| `buildChunkArrays(chunkX, chunkZ, size, segments = 24, options = null)` | buildChunkGeometry (тот же порядок float-операций). |
| `buildChunkGeometry(chunkX, chunkZ, size, segments = 24, options = null)` | options.skirt добавляет юбку для LOD-стыков). |
| `scatter(chunkX, chunkZ, size, count = 512)` | Индексы чанка, размер в мировых единицах и число попыток. Возвращает массив {type, position: Vector3, scale, rotationY}; пропускает воду и крутые склоны, поэтому результат может быть короче count. |

*Приватные (`_…`, не часть публичного контракта): 2 — `_terrainColorRGB`, `_terrainColor`*

### TerrainHeightfield

*строка 6492*

Сеточный кэш высот для физики (v3.0, T2). Источник — функция `height(x, z)`; значения сэмплируются лениво в узлах сетки `cellSize` и интерполируются билинейно. `refreshRegion()` перечитывает кэш в мировом прямоугольнике после правок террейна, `clear()` сбрасывает кэш целиком. Используется как коллайдер: `PhysicsWorld.setHeightfieldGrid(collider)`.

**`new TerrainHeightfield(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `cellSize` | `8` | шаг кэш-сетки, мировые единицы (> 0) |
| `source` | `null` | функция `height(x, z)`; при передаче сразу вызывает `setSource(source, options)` |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `setSource(fn, options = {})` | Задать функцию высот (и опционально `cellSize`); сбрасывает кэш. Возвращает `this`. |
| `height(x, z)` | Билинейная высота из кэш-сетки; пропуски досэмплируются лениво. Без источника — `0` (однократный warning). |
| `refreshRegion(minX, minZ, maxX, maxZ)` | Перечитать кэш в мировом прямоугольнике (после правок). Возвращает `this`. |
| `clear()` | Полный сброс кэша; следующий `height()` снова сэмплирует источник. Возвращает `this`. |

**Поля:** `cellSize`, `source`, `bounds` (последний прямоугольник `refreshRegion` или `null`).

*Приватные (`_…`, не часть публичного контракта): 1 — `_sample`*

### RigidBody

*строка 4701*

Тело для `PhysicsWorld`: форма `sphere` | `box` (AABB), масса, линейная/угловая скорость, restitution/friction, режим сна. Обычно создаётся через `physics.addBody(options)`.

**`new RigidBody(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `radius` | `0.5` | number > 0: радиус сферы тела, мировые единицы. |
| `mass` | `1` | number >= 0: масса; 0 создаёт неподвижное тело. |
| `restitution` | `0.35` | number: коэффициент отскока; обычно 0..1. |
| `friction` | `0.2` | number >= 0: коэффициент трения контактов. |
| `linearDamping` | `0.02` | number >= 0: затухание линейной скорости. |
| `userData` | `null` | любое значение: пользовательские данные тела; движок не интерпретирует. |
| `sleepThreshold` | `0.04` | number: порог скорости для перехода в сон. |
| `shape` | `'sphere'` |'sphere' или 'box'; box — осевой AABB, без симуляции вращения. |
| `type` | `mass > 0 ? 'dynamic' : 'static'` |'dynamic' или 'static'; по умолчанию определяется массой. |
| `position` | — | 'sphere' \| 'box' (AABB) |
| `velocity` | — | для интерполяции рендера |
| `halfExtents` | — | THREE.Vector3: половины размеров AABB по X/Y/Z, для shape:box. |
| `collisionGroup` | `1` | 32-битное поле групп тела. |
| `collisionMask` | `0xffffffff` | 32-битное поле групп, с которыми тело взаимодействует. |
| `sensor` | `false` | Обнаруживает пересечения, но не создаёт импульсов, коррекции положения или опоры. Динамические сенсоры по-прежнему интегрируют скорость и гравитацию. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `getBounds(out)` | out: THREE.Box3; записывает мировой AABB тела и возвращает out. |
| `applyImpulse(impulse)` | impulse: Vector3 (масса × скорость); меняет velocity с учётом invMass, будит динамическое тело. |

### SpatialHashGrid

*строка 4745*

Пространственный хеш (равномерная сетка) для broadphase.

**Конструктор:** `new SpatialHashGrid(cellSize = 8)`

**Методы:**

| Сигнатура | Описание |
|---|---|
| `clear()` | Очистка перед новым шагом broadphase. |
| `insert(body)` | body: RigidBody; добавляет тело во все ячейки, пересекаемые его AABB; перед новым проходом вызывайте clear(). |
| `queryBox(box, out)` | Добавляет уникальные тела, попавшие в бокс, в out[]. |

*Приватные (`_…`, не часть публичного контракта): 1 — `_key`*

### PhysicsWorld

*extends `EventDispatcher`*

Лёгкий физический мир без внешних зависимостей: интеграция, коллизии sphere/box, broadphase (перебор → пространственный хеш при hashThreshold), итеративный импульсный решатель, сны тел, heightfield-рельеф, raycast. Шаг — `step(dt)` (подключайте к `Engine` как систему: `engine.addSystem({ fixedUpdate: h => physics.step(h) })`).

**Фиксированный шаг.** `Engine.fixedTimeStep` и `PhysicsWorld.maxStep` задавайте
конечными положительными числами в секундах, `fixedTimeStep <= maxStep`. Начните
с `1/60`. Передавайте физике `h` из `fixedUpdate`, а команды симуляции применяйте
на тех же физических тиках. В `update(dt, alpha)` можно интерполировать отображение
между `prevPosition` и `position`, не записывая интерполяцию обратно в тело.
При одинаковых шагах и командах частота кадров не меняет траекторию. Длинные
кадры могут потерять часть времени из-за `maxFrameDelta` и `maxSubSteps` в `Engine`:
равное время на часах тогда не означает равное число шагов. Для прямого `step(dt)`
неположительный или неконечный `dt` игнорируется; `dt > maxStep` уменьшается до
`maxStep` без подшагов и без накопления остатка.

Используйте конечные координаты, размеры тел и `cellSize` больше нуля,
`iterations` — положительное целое, restitution в `[0, 1]`, friction и damping
неотрицательные. Боксы не вращаются, контакты дискретные: ограничение шага
не гарантирует остановку быстрого тела перед тонкой стеной. Для heightfield опора
берётся в центре тела по XZ: радиус сферы или вертикальная полуось AABB над
высотой поверхности. Покой на пологом склоне зависит от трения.

**`new PhysicsWorld(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `maxSpeed` | `200` | потолок скорости тел, м/с |
| `maxStep` | `0.1` | максимальная длительность одного `step()`, с; излишек отбрасывается |
| `iterations` | `12` | итерации импульсного решателя; стопки тел сходятся до ~12 контактных уровней |
| `hashThreshold` | `512` | число тел, с которого допускается хеш-broadphase |
| `hashAwakeMin` | `24` | минимум бодрствующих тел для включения хеш-broadphase |
| `sleepDelay` | `0.25` | время покоя тела до перехода в сон, с |
| `cellSize` | `8` | размер ячейки SpatialHashGrid (broadphase) |
| `recordContacts` | `false` | собирать контакты в `world.contacts` на каждом шаге |
| `contactEvents` | `false` | Отслеживать пары и отправлять `contactenter`, `contactstay`, `contactexit` после физического шага. |
| `heightfieldGroup`, `heightfieldMask` | `1`, `0xffffffff` | Группа и маска рельефа; одинаково действуют для сеточного и аналитического heightfield. |
| `nanGuard` | `true` | карантин тел с NaN (отравленное тело не заражает мир) |
| `gravity` | — | Vector3 гравитации (клонируется); дефолт (0, −25, 0) |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `addBody(options)` | options: RigidBody либо настройки {shape, mass, position: Vector3, radius/halfExtents}. Возвращает зарегистрированный RigidBody. |
| `removeBody(body)` | body: экземпляр из addBody; удаляет его из симуляции. |
| `setHeightfield(fn)` | fn: (x:number,z:number)=>number, высота видимой поверхности; null отключает аналитический рельеф. |
| `setHeightfieldGrid(collider)` | v3.0 (T2): сеточный heightfield-коллайдер — `TerrainHeightfield` или объект с `height(x, z)` (можно передать и функцию). При наличии grid имеет приоритет над `setHeightfield`; `null` — вернуться к heightfield-функции. Возвращает `this`. |
| `step(dt)` | dt: секунды, обычно фиксированные 1/60; интегрирует скорости/позиции и решает контакты. Используйте fixedUpdate, не update. |
| `raycast(origin, direction, maxDistance = Infinity, out = null, filter?)` | Ближайшее попадание луча по телам; дистанция в мировых единицах. |
| `overlapBox(box, out = [], filter?)` | Добавляет тела, касающиеся или пересекающие мировой `THREE.Box3`, в `out` и возвращает его. Сферы проверяются по форме, не по их AABB. |
| `explode(position, radius, strength)` | position: Vector3 центра, radius: мировые единицы, strength: сила импульса. Воздействует на динамические тела с линейным затуханием к краю радиуса; возвращает this. |
| `clear()` | Удаляет тела и контакты, сбрасывает историю событий без `exit` и очищает пространственный хеш; меши сцены остаются у вызывающего. |

**Фильтрация.** Пара допустима, когда группа каждого участника пересекает маску
другого: `(a.collisionGroup & b.collisionMask) !== 0` и наоборот. Маска `0`
запрещает все контакты. `raycast` и `overlapBox` проверяют только тела, не
heightfield. Их `filter` задаёт `collisionGroup` и `collisionMask` виртуального
тела запроса (оба по умолчанию `0xffffffff`), `includeSensors` (по умолчанию
`false`) и `exclude` (тело, например источник луча). После ручной смены масок
или переноса опоры разбудите затронутые спящие тела через `wakeRegion`.

**События.** Создайте мир с `contactEvents: true` и подпишитесь через
`world.addEventListener('contactenter', handler)`. Payload: `{ type, a, b, sensor }`.
Для пары тел `a` имеет меньший `id`; для рельефа `a` — тело, `b === null`.
`sensor` означает, что хотя бы один участник — сенсор. После решения контактов
каждая касающаяся/пересекающаяся пара даёт один `contactenter` при появлении,
`contactstay` на каждом следующем шаге или `contactexit` при исчезновении.
Спящие пары сохраняются; статические пары учитываются, если есть сенсор.
Для опоры на рельефе используется `groundSlop`, для сенсора — касание или
пересечение поверхности. Это снимок на конец шага, не CCD. Список `world.contacts`
из `recordContacts` остаётся диагностикой решателя, а не списком событий.

Обработчики могут удалять тела: это не меняет уже сформированные события текущего
шага; `contactexit` придёт на следующем успешном `step`. Рекурсивный `step`
из обработчика запрещён.

### InputManager

*extends `EventDispatcher`; строка 5255*

Клавиатура, мышь и геймпад с общими привязками действий.

**Конструктор:** `new InputManager(domElement = null)`

**Методы:**

| Сигнатура | Описание |
|---|---|
| `connect()` | Подписывается на события DOM. Конструктор вызывает этот метод автоматически, повторный вызов безопасен. |
| `disconnect()` | Удаляет DOM-обработчики ввода. |
| `setContext(name)` | Переключает набор привязок действий и осей. Начальное имя — `default`. Новый набор пуст. |
| `bind(action, ...codes)` | Добавить к действию коды клавиш, `MouseN` или `GamepadN` (индекс кнопки с нуля). |
| `rebind(action, ...codes)` | Заменяет все кнопки действия в активном контексте. |
| `unbind(action)` | Убирает действие из активного контекста. |
| `bindAxis(axis, negativeCode, positiveCode, gamepadAxis = null)` | axis: имя, negativeCode/positiveCode: KeyboardEvent.code, gamepadAxis: индекс оси или null. Возвращает this. |
| `unbindAxis(axis)` | Убирает ось из активного контекста. |
| `isDown(action)` | Удерживается хотя бы одна из привязанных кнопок. |
| `isPressed(action)` | Есть нажатие привязанной кнопки в текущем кадре. |
| `isReleased(action)` | Есть отпускание привязанной кнопки в текущем кадре. |
| `axis(name)` | name: имя из bindAxis; возвращает сумму клавиатуры и геймпада в диапазоне −1..1 с deadzone. Неизвестная ось даёт 0. |
| `isKeyDown(code)` | code: KeyboardEvent.code (например KeyW); возвращает boolean. |
| `setEnabled(value)` | Включить/выключить обработку ввода. |
| `consumeMouseDelta(out = _inputMouseDelta)` | Возвращает `Vector2` с накопленным движением мыши в `x` и `y`, затем обнуляет счётчики. |
| `gamepad()` | Выбранный подключённый контроллер или `null`; один опрос Gamepad API за кадр. |
| `lockPointer()` | Запрашивает pointer lock для domElement; вызывать из жеста пользователя. |
| `unlockPointer()` | Освобождает захват указателя браузера. |
| `endFrame()` | Вызывать после чтения ввода каждый кадр: очищает pressed/released, движение мыши, колесо и кэш опроса геймпада. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

При смене контекста сбрасываются клавиши, кнопки мыши, дельты и переходы кадра.
Удерживаемые кнопки геймпада игнорируются до отпускания. Стики читаются по текущему
положению. Повторный выбор того же контекста сохраняет ввод. После смены привязок
при захваченном указателе `preventDefault` действует только для оставшихся клавиш.
Контекст управляет привязками. Для паузы также отключайте контроллер, который
может читать физические клавиши через `isKeyDown`.

**События** (`EventDispatcher`): `keydown`, `keyup`, `click`, `pointerlockchange`, `blur`

`gamepadIndex = null` (по умолчанию) выбирает первый подключённый контроллер.
Число задаёт слот в `navigator.getGamepads()`; если выбранный контроллер отключён,
возвращается `null`, его кнопки отпускаются. Выбор применяется при следующем опросе.
Кнопки читаются по `GamepadButton.pressed`, оси сохраняют `gamepadDeadzone = 0.18`.
`setEnabled(false)`, blur и `disconnect()` очищают состояние геймпада;
при выключенном вводе кнопки и оси не активны.

```js
input.bind('jump', 'Space', 'Gamepad0');
input.bind('fire', 'Mouse0', 'Gamepad7');
// Каждый кадр, после чтения действий:
if (input.isPressed('jump')) player.jump();
input.endFrame();
```

До `endFrame()` повторные чтения переходов кнопок геймпада стабильны. Вызывайте
`endFrame()` каждый кадр, даже когда действия не читались. Для кнопок геймпада
используется опрос; DOM-события `keydown`/`keyup`/`click` не генерируются.
`isPressed`/`isReleased` описывают переходы отдельных привязок: отпускание кнопки
геймпада видно, даже если другая привязанная клавиша ещё удерживается.

### SaveStore

Сохраняет прогресс одной игры в именованных слотах IndexedDB и переносит его через JSON.
Сериализация и проверка работают без DOM, в том числе в Node.js.

**`new SaveStore({ game, version = 1, validate = null })`**

`game` и имена слотов — непустые строки. `version` — положительное безопасное целое,
которое задаёт игра независимо от версии движка. Необязательный синхронный предикат
`validate(state)` должен вернуть `true` для допустимого состояния. Он должен только
проверять данные, без изменений сцены или самого снимка.

| Сигнатура | Описание |
|---|---|
| `encode(state)` | Проверяет снимок и возвращает строку JSON с полями `game`, `version` и `state`. |
| `decode(json)` | Проверяет JSON, имя игры, версию и состояние. Возвращает новый объект, слоты не меняются. |
| `save(slot, state, { overwrite = true } = {})` | Делает снимок сразу. Promise завершается после фиксации транзакции. С `overwrite: false` запись в занятый слот отклоняется с `ConstraintError`, даже если его заняли в другой вкладке. |
| `load(slot)` | Возвращает Promise с проверенной копией состояния или `null` для пустого слота. |
| `list()` | Возвращает Promise с массивом имён занятых слотов, включая повреждённые или устаревшие. |
| `remove(slot)` | Удаляет запись из слота и возвращает Promise. Пустой слот допустим. |

Передавайте в `state` обычный объект с данными JSON. Допустимы вложенные объекты,
массивы, строки, конечные числа, логические значения и `null`. Для объектов сцены
храните постоянные ID и числовые координаты. Циклы, `undefined`, экземпляры классов
и нечисловые координаты вроде `NaN` отклоняются.

Ошибки формата вызывают исключение у `encode/decode` и отклоняют Promise у `save/load`.
Слоты изолированы по origin и `game`, версии используют общие имена слотов.
Ошибки доступа к IndexedDB или отмена транзакции отклоняют Promise. Соединения
закрываются автоматически. Меняйте живой мир только после успешной проверки.
См. [запись и загрузку в игре](../examples/last-signal/saves.js) и [проверку сюжета](../examples/last-signal/state.js).

### AudioManager

*строка 5520*

AudioManager — WebAudio: процедурные тоны (playTone) и сэмплы (play). ИСПРАВЛЕНО/УЛУЧШЕНО: - supported-флаг вместо мёртвого выражения в конструкторе; - loadBuffer/play больше не падают, если AudioContext недоступен; - узлы (osc/gain/panner) отключаются по onended — не копятся в графе.

**`new AudioManager(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `masterVolume` | `0.7` | number: общий gain аудио, обычно 0..1. |
| `maxVoices` | `24` | number: максимум одновременно звучащих голосов. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `unlock()` | Вызывать из пользовательского жеста (клик) — иначе браузер не даст звук. |
| `setVolume(v)` | v: master gain, обычно 0..1; применяет и к уже созданному AudioContext. |
| `setListener(object3d)` | object3d: камера/Object3D; позиция и направление для пространственного звука. |
| `playTone(options = {})` | options: {type: тип осциллятора, freq: Гц, freqEnd?: Гц, duration: секунды, gain: громкость, position?: Vector3\|Object3D, bus?: string}. После unlock() проигрывает затухающий тон; возвращает this. |
| `registerBuffer(name, buffer)` | name: строковый ключ, buffer: AudioBuffer; регистрирует для play(name). |
| `loadBuffer(name, url)` | Загружает и регистрирует сэмпл. Возвращает Promise с AudioBuffer либо null при ошибке или закрытии сеанса через `dispose()`. Запоздалые результаты и завершения старых источников не влияют на новый сеанс после `unlock()`. |
| `play(name, options = {})` | name: ключ registerBuffer/loadBuffer; options: {loop?, rate?, gain?, position?: Vector3\|Object3D, bus?: string}. Возвращает {stop(), source, gain, panner} или null при недоступном аудио/лимите голосов; loop остановить через stop(). |
| `makeNoiseBuffer(options = {})` | «естественный» спектр дождя и низкочастотный рокот грома. |
| `playAmbient(name, options = {})` | Зацикленный сэмпл с отдельным gain; options: {loop = true, rate?, gain = 0, position?: Vector3\|Object3D, bus?: string}. Возвращает {source, gain, panner, setGain(v), stop()} или null; учитывает `maxVoices`. |
| `update()` | Обновляет слушателя и позиционные панеры привязанных объектов; вызывайте каждый кадр. |
| `stopObject(object3d)` | Останавливает все позиционные звуки, привязанные к `object3d`; возвращает число остановленных голосов. |
| `createBus(name, { volume = 1, muted = false })` | Создаёт или обновляет шину громкости, подключённую к master. Повторный вызов с тем же именем обновляет громкость/mute. |
| `bus(name)` | Возвращает `AudioBus` или null. |
| `removeBus(name)` | Отключает и удаляет шину. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

`position` может быть `Vector3` (фиксированная точка) или `Object3D` (звук следует за объектом;
для этого вызывайте `update()` каждый кадр). При удалении объекта вызывайте `stopObject(object)`,
чтобы остановить его позиционные звуки.

*Приватные (`_…`, не часть публичного контракта): 3 — `_updateListener`, `_pannerPosition`, `_updateSpatial`*

### AudioBus

Группа громкости для музыки, эффектов и интерфейса. Создаётся через
`AudioManager.createBus(name, {volume, muted})` и подключается к master;
`play`, `playTone` и `playAmbient` принимают имя шины в `options.bus`.
Без указания `bus` звук идёт в master.

**`new AudioBus(context, destination, { volume = 1, muted = false })`**

| Сигнатура | Входы, результат и поведение |
|---|---|
| `connect(destination)` / `disconnect()` | Подключает gain к master/другой шине или отключает. |
| `setVolume(value)` | Конечное число >= 0; применяется к gain. |
| `setMuted(on)` | Временно поднимает громкость до 0 без потери значения. |
| `dispose()` | Отключает шину и освобождает ссылки. |

`volume` может быть больше 1 для усиления; `muted` сохраняет прежнюю громкость.
Шина не создаётся до `unlock()` без AudioContext; `createBus()` в этом случае вернёт null.

### createPRNG(seed)

*строка 4316*

Результат остаётся функцией. Вызов `rng.getState()` возвращает uint32 для продолжения через `createPRNG(state)`.

createPRNG — детерминированный 32-битный генератор (mulberry32-подобный). Тот же алгоритм, что был в оригинале — seed-миры воспроизводимы.

### fbm(noiseFn, x, y, options = {})

*строка 4389*

fbm — фрактальный шум (сумма октав с нормировкой).

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `SIMPLEX_GRAD3` | `new Float32Array([ 	1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, …` | SimplexNoise — 2D симплекс-шум (таблица перестановок из seed). |
| `SIMPLEX_F2` | `0.5 * (Math.sqrt(3) - 1)` | number: коэффициент преобразования координат 2D simplex noise; служебная математическая константа. |
| `SIMPLEX_G2` | `(3 - Math.sqrt(3)) / 6` | number: коэффициент преобразования координат 2D simplex noise; служебная математическая константа. |
| `TERRAIN_SAND` | `new Color(0.76, 0.70, 0.50)` | TERRAIN_SNOW/ROCK/GRASS_*, и сериализуется в воркер наравне с ними. |
| `TERRAIN_SNOW` | `new Color(0.95, 0.96, 0.98)` | THREE.Color: базовая палитра указанного покрытия рельефа; при модификации делайте clone(). |
| `TERRAIN_ROCK` | `new Color(0.42, 0.40, 0.38)` | THREE.Color: базовая палитра указанного покрытия рельефа; при модификации делайте clone(). |
| `TERRAIN_GRASS_A` | `new Color(0.24, 0.45, 0.18)` | THREE.Color: базовая палитра указанного покрытия рельефа; при модификации делайте clone(). |
| `TERRAIN_GRASS_B` | `new Color(0.36, 0.42, 0.22)` | THREE.Color: базовая палитра указанного покрытия рельефа; при модификации делайте clone(). |

---

## Часть 3: продвинутый рендеринг

> ThreeForge Engine — часть 3: продвинутый рендеринг и оптимизация сложных сцен (объединено из threeforge-advanced.js; все системы ОПЦИОНАЛЬНЫ — без них движок работает как раньше; интеграция через `PostPipeline.attach(engine)`) 3.1 PostPipeline + SSAO — конвейер постобработки: HDR-таргет + DepthTexture → SSAO (16 cosine-семплов, IGN, range-check) → билатеральный блюр → композит (AO × HDR → тонмаппинг → sRGB) + опциональный FXAA; quality='high' — normal-prepass (override-материал, instancing). 3.1b TAA + motion vectors — Halton(2,3)-джиттер, velocity-проход, репроекция истории, анти-гостинг 3×3-AABB-кламп. TAA заменяет FXAA. 3.1c God-rays — radial blur от солнца. 3.1d Bloom — HDR bright-pass…

*3.1 постобработка / SSAO*

### PostPipeline

*extends `THREE.EventDispatcher`; строка 6395*

Постпроцессинг поверх `renderer`: SSAO, TAA + motion vectors, god-rays, bloom, FXAA, финальный composite. `post.attach(engine)` выбирает пайплайн для автоматического рендера, переводит туман в `linear` и устанавливает `renderer.info.autoReset = false`. Пользовательский `engine.renderOverride` имеет приоритет и не меняется при подключении или отключении пайплайна.

Цветовой тракт, единицы света, ограничения HDR/LDR и эталонная сцена:
[LIGHTING.md](LIGHTING.md). `grade` применяется также без FXAA/TAA/god-rays;
нейтральный grade сохраняет короткий маршрут без дополнительного прохода.

**`new PostPipeline(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `fog` | `null` | FogManager или null: общие uniforms тумана. |
| `samples` | `0` | MSAA scene-таргета (WebGL2) |
| `fxaa` | `'auto'` | FXAA: 'auto' = когда samples === 0; true/false |
| `sunDirection` | `null` | God rays (v2.3, opt-in): экранное объёмное свечение сквозь просветы. |
| `taa` | `{}` | motion vectors для trackObject() |
| `godRays` | `{}` | object: настройки лучей {enabled, strength, decay, density, weight, exposure, samples}; подробности ниже. |
| `bloom` | `{}` | 1\|2 прохода блюра (2 |
| `ao` | `{}` | SSAO: `{enabled, samples, resolutionScale, radius, bias, rangeCheck, intensity, power, fadeEnd, strength, blurSharpness, ambientShare, lights}`. v2.9: дефолты контактные (`radius 0.5, bias 0.03, rangeCheck 1.0, intensity 1.15, power 1.6`); `lights = {hemi, sun, moon}` — живые источники для доли ambient (см. ниже); `ambientShare` (0.6) — доля без привязки. |
| `debug` | `'none'` | 'none' \| 'ao' \| 'depth' \| 'normals' |
| `profile` | `false` | boolean: собирать измерения времени для диагностики. |
| `hdr` | автоматически | Float-RT при доступности; `false` — LDR с потерей значений выше 1 до tone mapping. |
| `enabled` | `true` | FogManager (для linear-режима) |
| `renderer` | — | THREE.WebGLRenderer, обязательный для рендеринга PostPipeline. |
| `scene` | — | options.scene/camera без значения давали undefined, а все guards ниже проверяют `!== null`/`=== null` |
| `camera` | — | THREE.Camera: камера наблюдателя для расстояний, следования и отсечения. |
| `quality` | — | качество AO: 'fast' (нормали из глубины, dFdx/dFdy |
| `prepassExclude` | — | объекты, исключаемые из normal-prepass (купол неба и т.п.) |
| `width` | — | number: ширина render target в пикселях; при рендере сверяется с drawing buffer. |
| `height` | — | number: высота render target в пикселях; при рендере сверяется с drawing buffer. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `attach(engine)` | Подключает пайплайн вместо предыдущего. Статистика draw calls аккумулируется за все проходы кадра. |
| `detach()` | Снимает пайплайн, восстанавливает настройки тумана и `renderer.info.autoReset`. Не снимает вьюмодели. |
| `setSize(width, height)` | ------------------------------- ресурсы ------------------------------- |
| `setDistortion(x=.5,y=.5,radius=0,strength=0)` | Кольцевое смещение в финальном проходе. Центр UV от нижнего левого угла, радиус и амплитуда в долях высоты. Без аргументов выключено. |
| `setAO(params)` | через setAOSamples()/setSize (рекомпиляция/ресайз). |
| `setBloomEnabled(on)` | on: boolean; включает/выключает HDR bloom, возвращает this. |
| `setQuality(quality)` | quality: 'fast' (нормали из глубины) или 'high' (отдельный normal-prepass). Пересоздаёт необходимые ресурсы AO; возвращает this. |
| `setGodRays(on)` | Включение/выключение god-rays (v2.3). |
| `setGodRaysParams(params)` | params: частичный объект {density, decay, weight, threshold, tint: Color, strength}; обновляет параметры god rays, возвращает this. |
| `setAOSamples(n)` | n: количество AO-сэмплов; округляет/ограничивает до поддерживаемого диапазона и пересоздаёт вариант шейдера. |
| `setDebug(mode)` | mode: режим диагностического вывода (см. список под конструктором). Возвращает this. |
| `setTAA(params)` | velocityPass}. |
| `trackObject(object)` | автоматически в конце каждого кадра пайплайна. |
| `untrackObject(object)` | object: Object3D из trackObject(); снимает velocity tracking для TAA. |
| `resetHistory()` | один кадр без накопления, без гостинга. |
| `render()` | Рендер кадра. Если проход или `scenePassHook` выбрасывает исключение, пайплайн отменяет свои временные изменения сцены, камеры и рендера, сбрасывает историю TAA и передаёт ошибку вызывающему коду. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

*Приватные (`_…`, не часть публичного контракта): 7 — `_ensureLdr`, `_fxaaActive`, `_finalBlit`, `_ensurePost`, `_updateCameraUniforms`, `_hideForPrepass`, `_restoreAfterPrepass`*

**AO v2.9 (S1–S3).** SSAO — подсветка контактных стыков, а не замена теней:
вклад сэмпла гаснет квадратично по дистанции до окклюдера (метровые ореолы вокруг
силуэтов устранены), а в композите AO умножается только на ambient-составляющую
освещения (`uAOAmbient`): при `ao.lights = {hemi, sun, moon}` доля считается каждый
кадр как `hemi/(hemi+sun+moon)` (кламп 0.15..0.85) — прямой свет светила и его
теневая карта не гасятся AO. Без привязки источников действует константа
`aoOptions.ambientShare` (0.6). `setAO({…, ambientShare, lights})`; `lights: false`
снимает привязку.

**События** (`EventDispatcher`): `quality`, `godrays`

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_FS_VERT` | GLSL, ~1 КБ | --------------------------- fullscreen-шейдеры --------------------------- |
| `TF_AO_FRAG` | GLSL, ~3 КБ | world-space радиус. Выход: R = видимость (1 = не затенён). |
| `TF_AO_BLUR_FRAG` | GLSL, ~1 КБ | Билатеральный блюр AO 4×4: вес = 1 - \|ΔviewZ\|·sharpness (грани не размываются). |
| `TF_COMPOSITE_FRAG` | GLSL, ~1 КБ | ldrRT (FXAA-цепочка) — идентичность (аппаратная sRGB-запись в SRGB8-текстуру). |
| `TF_DEBUG_FRAG` | GLSL, ~1 КБ | Отладочные визуализации: 1 = AO, 2 = линейная глубина, 3 = view-нормали. |
| `TF_FXAA_FRAG` | GLSL, ~1 КБ | FXAA (console-вариант): работает ПОСЛЕ тонмаппинга/sRGB на LDR-изображении. |
| `TF_NORMAL_VERT` | GLSL, ~1 КБ | gl_FrontFacing — листва/трава дают корректные нормали с обеих сторон. |
| `TF_NORMAL_FRAG` | GLSL, ~1 КБ | Строка GLSL для TF_NORMAL_FRAG. Используется соответствующим материалом/проходом; не функция JavaScript. |

*3.1b TAA + motion vectors*

### tfHalton(index, base)

*строка 6347*

Halton(i, base) — низко-дискрепансная последовательность для джиттера.

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_VELOCITY_LAYER` | `1` | camera.layers ТОЛЬКО на слой 1). |

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_VELOCITY_VERT` | GLSL, ~1 КБ | --------------------------- TAA + motion vectors -------------------------- Temporal Antialiasing (Unreal-подобная схема): 1) субпиксельный джиттер проекции… |
| `TF_VELOCITY_FRAG` | GLSL, ~1 КБ | Строка GLSL для TF_VELOCITY_FRAG. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_TAA_RESOLVE_FRAG` | GLSL, ~2 КБ | Строка GLSL для TF_TAA_RESOLVE_FRAG. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_TAA_BLIT_FRAG` | GLSL, ~1 КБ | попадает НЕрезкий результат — обратная связь не усиливает ringing). |

*3.1c god-rays*

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_RAYS_BRIGHT_FRAG` | GLSL, ~1 КБ | --------------------------- God rays (v2.3) ------------------------------ Экранная имитация объёмного света сквозь просветы крон (референс-арт: «светящийся»… |
| `TF_RAYS_BLUR_FRAG` | GLSL, ~1 КБ | Строка GLSL для TF_RAYS_BLUR_FRAG. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_FINAL_FRAG` | GLSL, ~1 КБ | Финальный проход: цвет (+unsharp) + god-rays + dither + кодирование sRGB. |

*3.1d bloom*

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_BLOOM_BRIGHT_FRAG` | GLSL, ~1 КБ | 3.1d Bloom — HDR bright-pass с мягким коленом + separable Gauss в ¼ рез. Аддитивно подмешивается В КОМПОЗИТЕ ДО тонмаппинга (поэтому корректно «распускает»… |
| `TF_BLOOM_BLUR_FRAG` | GLSL, ~1 КБ | Линейный Gauss: 5 выборок с билинейными офсетами = 9-тап ядро (1,4,6,4,1)/16. |

*3.2 LOD*

### LODGroup

*extends `THREE.Group`; строка 7510*

`Group` с LOD-уровнями и dither-переключением: уровни добавляются с диапазонами дистанций, cross-fade между ними через `installDitherLODPatch`.

**`new LODGroup(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `hysteresis` | `0.08` | number: относительный запас порога LOD; обычно 0..1. |
| `ditherTime` | `0.35` | number: длительность плавной смены LOD, секунды. |
| `radius` | `1` | number: радиус объекта для вычисления экранного размера, мировые единицы. |
| `camera` | `null` | THREE.Camera: камера наблюдателя для расстояний, следования и отсечения. |
| `dither` | `true` | boolean: переход LOD через dither вместо резкого переключения. |
| `autoPatch` | `true` | { from, to, t } |
| `metric` | — | `distance` в мировых единицах или `screen` по отношению диаметра к высоте кадра с учётом zoom. В орто размер не зависит от расстояния. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `addLevel(object, threshold = 0)` | Граница между i−1 и i. Сортировка по возрастанию distance или убыванию screen. Первый порог после сортировки не участвует в переключении. |
| `update(dt = 1 / 60)` | dt: секунды; выбирает уровень по расстоянию до camera и обновляет dither-переход. |
| `forceLevel(i)` | i: индекс уровня от 0; принудительно выбирает этот уровень сейчас, последующие update снова выбирают по камере. |
| `dispose()` | (уровни часто шарят ресурсы). |
| `computeRadius()` | Вычисляет охватывающий уровни радиус с учётом смещений детей; возвращает number и сохраняет this.radius. Мировой масштаб группы не учитывается. |

*Приватные (`_…`, не часть публичного контракта): 2 — `_patchLevel`, `_boundary`*

### installDitherLODPatch(material, uniform)

*строка 7481*

Патчит материал dither-LOD: униформа `uDitherFade` + IGN-шум по `gl_FragCoord` — пиксели отбрасываются при fade < 1 (плавное растворение между уровнями `LODGroup` без щелчков геометрии).

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_DITHER_PARS_GLSL` | GLSL, ~1 КБ | 3.2 LODGroup + dithered cross-fade Unity-подобный LOD: уровни переключаются по дистанции ИЛИ экранному размеру (bounding-сфера группы / проекция), гистерезис… |
| `TF_DITHER_MAIN_GLSL` | GLSL, ~1 КБ | Строка GLSL для TF_DITHER_MAIN_GLSL. Используется соответствующим материалом/проходом; не функция JavaScript. |

*3.3 frustum-куллинг*

### CullBVH

*строка 7748*

BVH по сферам: медианные сплиты по длинной оси центроидов, плоские массивы.

**Конструктор:** `new CullBVH()`

**Методы:**

| Сигнатура | Описание |
|---|---|
| `build(items)` | items: записи со sphere: THREE.Sphere; строит BVH сфер. После перемещения статических объектов дерево нужно перестроить. |
| `query(frustum, out)` | frustum: THREE.Frustum, out: массив; дописывает ref пересекающихся элементов и возвращает out. Для нового запроса предварительно очистите out. |
| `clear()` | оставался жив после dispose (утечка ~2 КБ/объект). |

*Приватные (`_…`, не часть публичного контракта): 2 — `_buildNode`, `_growStack`*

### SceneCuller

*extends `THREE.EventDispatcher`; строка 7869*

Frustum-куллинг объектов сцены через `CullBVH`: у добавленных объектов считаются мировые bounding-сферы, невидимые отключаются до рендера. Работает батчами за кадр.

**`new SceneCuller(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `camera` | `null` | THREE.Camera: камера наблюдателя для расстояний, следования и отсечения. |
| `enabled` | `true` | boolean: включить работу системы. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `add(object, options = {})` | object: Object3D, options.dynamic=true для движущихся; возвращает запись с мировой sphere или null. |
| `remove(object)` | object: ранее зарегистрированный Object3D; восстанавливает его видимость и удаляет из куллера. |
| `refresh(object = null)` | Пересчитать сферы (после перемещения статичных объектов/перестройки чанков). |
| `restoreAll()` | Восстанавливает видимость объектов, скрытых этим куллером; сохраняет пользовательские visible=false. Возвращает this. |
| `update()` | Пересчитывает frustum камеры, динамические bounds и visible объектов; вызывать после перемещений камеры/объектов. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

### computeWorldSphere(object, out, depth = 0)

*строка 7719*

```
Мировая bounding-сфера объекта.
Приоритет источника: `object.boundingSphere` у InstancedMesh/CullGroup
(«живая» сфера батчера) → `geometry.boundingSphere` → union сфер детей
(рекурсивно, для Group без геометрии) → `Box3.setFromObject()`.
@param {THREE.Object3D} object - Объект (мировые матрицы должны быть свежими).
@param {THREE.Sphere} out - Куда писать результат.
@param {number} [depth=0] - Внутреннее: уровень рекурсии (индекс скретча).
@returns {THREE.Sphere| null} `out`, либо `null`, если границ нет вовсе.
```

*3.4 окклюзионный куллинг*

### OcclusionCuller

*extends `THREE.EventDispatcher`; строка 8012*

Софтверный Hi-Z окклюзионный куллинг (CPU, без GPU-запросов, классика GPU Gems ch.29): сетка глубин ~128×72; окклюдеры (крупные непрозрачные AABB) консервативно растеризуются в сетку, окклюды (bounding-сферы) отбрасываются, если полностью перекрыты.

**`new OcclusionCuller(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `gridWidth` | `128` | number: ширина CPU depth-grid в ячейках. |
| `gridHeight` | `72` | number: высота CPU depth-grid в ячейках. |
| `hysteresis` | `3` | number: число последовательных кадров окклюзии до скрытия. |
| `bias` | `0.1` | number: запас по глубине при тесте окклюзии; увеличьте для более консервативного отсечения. |
| `camera` | `null` | THREE.Camera: камера наблюдателя для расстояний, следования и отсечения. |
| `enabled` | `true` | boolean: включить работу системы. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `addOccluder(source, options = {})` | source: Object3D или Box3; регистрирует непрозрачный заслон, возвращает запись для removeOccluder. |
| `removeOccluder(entry)` | entry: запись из addOccluder; удаляет заслон. |
| `addOccludee(object, options = {})` | object: Object3D; регистрирует проверяемый объект с options (см. конструктор/refresh). |
| `removeOccludee(object)` | object: зарегистрированный Object3D; удаляет проверку и восстанавливает его видимость. |
| `restoreAll()` | Восстанавливает видимость объектов, скрытых проверкой окклюзии; возвращает this. |
| `update()` | Обновляет CPU depth-grid и скрывает объекты за зарегистрированными заслонами; вызывайте после SceneCuller. |
| `setGridSize(w, h)` | Сменить разрешение сетки глубин (по умолчанию 128×72). |
| `getDepthGrid(out = null)` | Копия сетки глубин для отладочной визуализации (демо рисует её в 2D canvas). |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

*Приватные (`_…`, не часть публичного контракта): 2 — `_refreshOccluder`, `_showOccludee`*

*3.5 BVH-рейкасты*

### MeshBVH

*строка 8268*

BVH по треугольникам BufferGeometry для быстрых локальных raycast. Геометрия обязательна; position не должен быть interleaved. raycastMesh переводит мировой луч в локальную систему меша и результат обратно.

**`new MeshBVH(geometry, options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `leafSize` | `6` | number: максимум треугольников в листе MeshBVH; по умолчанию 6. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `raycast(origin, direction, maxDistance = Infinity)` | Возвращает null или {distance(t), faceIndex(исходный номер), u, v}. |
| `resolveHit(hit, wantNormal = true)` | Точка/нормаль хита в локальных координатах (заполняет hit.point/normal). |

*Приватные (`_…`, не часть публичного контракта): 4 — `_growStack`, `_triBox`, `_build`, `_rayBox`*

### raycastMesh(mesh, bvh, origin, direction, maxDistance = Infinity)

*строка 8538*

Возвращает hit {distance, point(мир), normal(мир), faceIndex, u, v} или null.

*3.6 static batching*

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `StaticBatcher` | ключи: `mergeGeometries`, `batchByMaterial` | Объект функций статического слияния BufferGeometry и группировки Mesh по материалу; не конструктор. |

*3.7 потоковый террейн*

### StaticBatcher

Объект функций для **неподвижных** мешей. Исходные matrixWorld должны быть
обновлены до вызова; вершины результата находятся в мировых координатах,
поэтому parent должен иметь единичную трансформацию. Внешние материалы
переиспользуются, исходные geometry не освобождаются автоматически.

| Сигнатура | Входы, результат и поведение |
|---|---|
| `mergeGeometries(items, options = {})` | items: массив {geometry:BufferGeometry,matrix:Matrix4,color?:ColorRepresentation}; options: {maxVertices:65000,useUint32:false,vertexColors:false}. Возвращает BufferGeometry[]; каждую геометрию освобождает вызывающий. |
| `batchByMaterial(objects, options = {})` | objects: Mesh[] с одним материалом; options: {parent?,removeOriginals:true,materialOverride?,maxVertices?,useUint32?}. Возвращает Mesh[], группируя по материалу. InstancedMesh/SkinnedMesh пропускает; original mesh удаляется из parent, но его ресурсы не освобождаются. |

### TerrainStreamer

*extends `THREE.EventDispatcher`; строка 8806*

Потоковая подгрузка чанков террейна вокруг камеры (focus): пул Web Worker’ов собирает геометрию (`buildTerrainWorkerSource`), LOD-кольца, бюджет времени на кадр, таймаут зависшего воркера с деградацией в синхронный режим.

Если воркер сообщает об ошибке сборки, ещё нужный чанк отправляется повторно
при следующем обновлении. После второй ошибки чанк собирается на основном потоке
в рамках `budgetMs`. Другие чанки продолжают использовать пул. Устаревшие ответы
после перемещения камеры или правки высот отбрасываются.

**`new TerrainStreamer(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `parent` | `null` | THREE.Object3D или null: куда автоматически добавлять созданные меши. |
| `chunkSize` | `64` | Длина стороны чанка в мировых единицах. |
| `viewDistance` | `5` | number: радиус загрузки в чанках вокруг focus. |
| `lodRings` | `[` | в чанках (Chebyshev) LOD-кольца: [{maxDist, segments}] по возрастанию maxDist; последнее |
| `skirtCells` | `2.5` | number: глубина юбки чанка в единицах шага сетки; закрывает швы LOD. |
| `budgetMs` | `4` | Бюджет синхронной сборки на кадр в мс. Первый чанк собирается даже при нулевом бюджете. |
| `workers` | `0` | number: количество Web Workers; 0 — генерация на основном потоке. |
| `maxInFlight` | `Math.max(2, workers * 2)` | number: лимит одновременно выполняемых заданий чанков. |
| `workerTimeoutMs` | `30000` | number: тайм-аут задания Worker, миллисекунды. |
| `yOffset` | `0` | number: вертикальное смещение видимого мира, добавляется к Terrain.height. |
| `focus` | `null` | Object3D/Vector3: центр стриминга и LOD; обычно camera. |
| `onChunkBuilt` | `null` | function(chunk): callback после готовности чанка; см. также событие chunkBuilt. |
| `onChunkRemoved` | `null` | callback(chunk) |
| `terrain` | — | Terrain: источник аналитических высот; для смещённого мира передавайте groundFn. |
| `material` | — | THREE.Material, материал рендера; должен соответствовать геометрии и её атрибутам. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `update()` | Обновляет очередь чанков вокруг focus, принимает Worker-результаты и укладывает сборку в budgetMs. |
| `preload(radius = 1)` | Синхронно готовит квадрат чанков вокруг текущего focus с нужными LOD и стыками. Возвращает `this`. |
| `height(x, z)` | для физики/спавна. |
| `getChunkAt(x, z)` | Гото́вый чанк, накрывающий мировую точку (x, z), либо undefined. |
| `chunkIndexAt(x, z)` | Индексы чанка, накрывающего мировую точку. |
| `markDirty(cx, cz)` | Помечает чанк для синхронной пересборки. Незавершённые задания для него больше не заменят геометрию. Возвращает `this`. |
| `rebuildEdited()` | v3.0 (T1): синхронно пересобрать все помеченные `markDirty` чанки на main-thread. Возвращает `this`. |
| `forceRebuildAll()` | Сбрасывает построенные чанки/очередь для полной перестройки при следующих update(). |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

Вызывайте `preload` после переноса фокуса, до первого видимого кадра. Радиус —
неотрицательное целое в чанках, ограниченное `viewDistance`. Ноль готовит только
центральный чанк, единица — квадрат 3×3. Готовая геометрия переиспользуется.
Сборка идёт в основном потоке без `budgetMs`, поэтому оставляйте радиус небольшим.
Дальние кольца обрабатываются при обычных `update()`. Растительность и другие
подсистемы обновляются отдельно.

**События** (`EventDispatcher`): `chunkbuilt`, `chunkremoved`

### buildTerrainWorkerSource(palette = null)

*строка 8734*

без аргумента — модульные константы TERRAIN_* (прежнее поведение).

---

## Часть 4: игровой террейн

> ThreeForge Engine — часть 4: игровой террейн Ядро террейна (часть 2: Terrain; часть 3.7: TerrainStreamer) даёт геометрию и vertexColors. Часть 4 достраивает его до «игрового» ландшафта: 4.1 Процедурные текстуры — createTerrainTexture / createTerrainTextureSet / createTerrainNormalMap: БЕСКОНЕЧНО тайлящиеся карты (трава/камень/ снег/песок/земля/гравий) на периодическом value-noise. Два режима: 'detail' (яркость вокруг 1.0 — умножается на vertexColors) и 'albedo' (полноцветная карта). Парная normalMap генерируется из того же поля высот — рельеф и микрорельеф согласованы. 4.2 Материал террейна — createTerrainMaterial + installTerrainDetailPatch: патч MeshStandardMaterial с 4-слойным блендом…

*4.1 процедурные текстуры*

### createTerrainTexture(kind = 'grass', size = 256, options = {})

*строка 9431*

```
Процедурная цветовая карта terрейна (тайлящаяся).
@param {string} [kind='grass'] Один из TERRAIN_TEXTURE_KINDS.
@param {number} [size=256]
@param {{seed?:number, mode?:'detail'|'albedo', contrast?:number, anisotropy?:number}} [options]
mode 'detail' (по умолчанию) — яркость вокруг 1.0: карта УМНОЖАЕТСЯ на
vertexColors террейна (палитра Terrain остаётся ведущей);
mode 'albedo' — полноцветная текстура (для материалов без vertexColors).
@returns {THREE.DataTexture}
```

### createTerrainNormalMap(kind = 'grass', size = 256, options = {})

*строка 9473*

Процедурная normal-карта террейна (из того же поля высот, что и цвет — микрорельеф согласован с яркостью). @returns {THREE.DataTexture}

### createTerrainTextureSet(kind = 'grass', size = 256, options = {})

*строка 9488*

Комплект «цвет + нормаль» из ОДНОГО прохода генерации (дешевле пары отдельных вызовов: поля высот/зерна считаются один раз). @returns {{map:THREE.DataTexture, normalMap:THREE.DataTexture, height:Float32Array}}

### tfNormalMapFromHeight(height, size, strength = 2.2)

*строка 9380*

height: Float32Array size*size в [0,1]; strength — глубина микрорельефа.

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `TERRAIN_TEXTURE_KINDS` | `['grass', 'rock', 'snow', 'sand', 'dirt', 'gravel']` | Массив допустимых строковых имён для соответствующей фабрики/типа деталей. |
| `TF_TERRAIN_TEX_STYLE` | ключи: `grass`, `rock`, `snow`, `sand`, `dirt`, `gravel` | albedoA/albedoB — градиент полноцветного режима (sRGB, как у palette Terrain). |

### createTerrainSplatmap(terrain, chunkX = 0, chunkZ = 0, size = 128, opts = {})

*строка 11493*

Сплат-карта чанка террейна (v3.0, T3): `DataTexture` RGBA с весами покрытий `[grass, rock, sand, dirt]` (сумма нормирована к 1). Распределение — по высоте и наклону (песок у воды, камень на склонах/высоте) с шумовыми пятнами земли. Раскопки: `| terrain.getEditDelta(x,z)| > eps` форсирует `dirt` (голая почва). Используется в `createTerrainMaterial({ splatmap })` / `installTerrainDetailPatch(material, { splatmap })`.

| Аргумент / опция | По умолчанию | Описание |
|---|---|---|
| `terrain` | — | `Terrain` с методом `height(x, z)` (обязателен) |
| `chunkX`, `chunkZ` | `0`, `0` | индекс чанка (конечные числа) |
| `size` | `128` | сторона текстуры, ≥ 8 |
| `opts.chunkSize` | `64` | размер чанка в мировых единицах (> 0) |
| `opts.seed` | `terrain.seed + 7919` | seed шума распределения |
| `opts.eps` | `1e-3` | порог `abs(getEditDelta)`, выше которого форсируется dirt |
| `opts.anisotropy` | `4` | анизотропия текстуры |
| `opts.sandEdge` | `waterLevel + 1.5` | граница песка по высоте |
| `opts.slopeRock` | `0.16` | наклон, с которого начинается камень |
| `opts.waterLevel` | `terrain.waterLevel` | уровень воды для полосы песка |
| `opts.amplitude` | `abs(terrain.amplitude)` | амплитуда для высотных зон камня |

Возвращает `THREE.DataTexture` (`name = 'tfTerrainSplatmap'`, `userData.tfTerrainSplatmap = true`, `chunkX/chunkZ/chunkSize/size/eps`).

*4.2 материал террейна с детализацией*

### createTerrainDetailUniforms(options = {})

*строка 9640*

Живые униформы detail-патча. options.textures = {grass:{map,normalMap}, ...}; пропущенные слоты — нейтральные заглушки (белая карта / плоская нормаль). Параметры бленда: из options.terrain (waterLevel/amplitude) ИЛИ options.blend ({sandEdge, slopeRock, snowStart, snowEnd}) + options.yOffset (сдвиг мира).

### installTerrainDetailPatch(material, options = {})

*строка 9686*

```
Патч детализации для MeshStandard/PhysicalMaterial (и других материалов с
чанками map/roughness/normal — проверяется наличие тегов, иначе warning).
options.splatmap вставляет splat-слой [grass, rock, sand, dirt] поверх
процедурных весов; options.cloudShadows добавляет тени облаков на террейне.
@param {THREE.Material} material
@param {object} [options] те же поля, что у createTerrainDetailUniforms, плюс:
@param {THREE.DataTexture|{texture:THREE.DataTexture, chunkSize?:number,
  strength?:number, tiling?:number, dirtStrength?:number, soilColor?:number[],
  jitter?:number}} [options.splatmap] сплат-карта покрытий (v3.0, T3).
@param {boolean|{enabled?:boolean, strength?:number, scale?:number,
  dir?:THREE.Vector3| number[], uniforms?:object, cloudLayer?:object}}
  [options.cloudShadows] тени облаков на террейне (v3.0, S3; по умолчанию off).
@returns {THREE.Material} тот же материал (патчуется на месте).
```

### createTerrainMaterial(options = {})

*строка 9751*

```
Готовый материал террейна: MeshStandardMaterial (vertexColors) + патч
детализации + (опционально) туман и CSM-тени.
@param {object} [options]
@param {Terrain} [options.terrain] источник параметров бленда (waterLevel, amplitude).
@param {number} [options.yOffset=0] вертикальный сдвиг чанков (мировой Y).
@param {object| false} [options.textures] {grass,rock,snow,sand} → {map, normalMap};
undefined/true — сгенерировать процедурно; false — материал БЕЗ detail-патча.
@param {number| false} [options.detail=0.75] сила детали (0..1); false — без патча.
@param {number} [options.normalStrength=1] сила микрорельефа нормали.
@param {number} [options.texWorldSize=6] мировых единиц на тайл текстуры.
@param {number} [options.roughMix=0.85] доля per-layer roughness.
@param {number[]} [options.rough] [grass, rock, snow, sand].
@param {number} [options.textureSize=256] размер генерируемых текстур.
@param {number} [options.textureSeed=1337] seed генератора текстур.
@param {'detail'|'albedo'} [options.textureMode='detail']
@param {number} [options.textureNormalStrength=2.2] normalStrength генерируемых текстур (R3).
@param {number} [options.textureContrast] контраст генерируемых текстур (R3).
@param {number} [options.textureAnisotropy] анизотропия генерируемых текстур (R3).
@param {FogManager| null} [options.fog] установить installFogPatch.
@param {boolean} [options.sunShadow=true] установить installSunShadowPatch (CSM).
@param {object} [options.blend] {sandEdge, slopeRock, snowStart, snowEnd} —
ручные пороги бленда (иначе из terrain).
@param {THREE.DataTexture|{texture:THREE.DataTexture, chunkSize?:number,
  strength?:number, tiling?:number, dirtStrength?:number}} [options.splatmap]
RGBA-карта [grass, rock, sand, dirt] из createTerrainSplatmap (v3.0, T3).
@param {boolean|{enabled?:boolean, strength?:number, scale?:number,
  dir?:THREE.Vector3| number[], uniforms?:object, cloudLayer?:object}}
  [options.cloudShadows] тени облаков на террейне (v3.0, S3; по умолчанию off).
@param {object} [options.cloudLayer] CloudLayer (или {uniforms}) — источник
живых униформ облаков для теней (uWindOff/uCloudParams/uCloudParams2).
Плюс стандартные поля MeshStandardMaterial: color, roughness, metalness,
side, flatShading, dithering, vertexColors.
@returns {THREE.MeshStandardMaterial} material.tfTerrain — API рантайм-правок
(включая cloudShadows.uniforms/setCloudShadow при включённых тенях).
```

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_TERRAIN_DETAIL_GLSL` | GLSL, ~2 КБ | 4.2 — Материал террейна с детализацией. installTerrainDetailPatch патчует MeshStandard/PhysicalMaterial: - вершинный шейдер отдаёт мировую позицию и мировую… |
| `TF_TERRAIN_DETAIL_VERT` | GLSL, ~1 КБ | террейна — только трансляция). |
| `TF_TERRAIN_SPLAT_GLSL` | GLSL | v3.0 (T3): splat-слой — выборка RGBA-карты `[grass, rock, sand, dirt]` и её смешивание с процедурными весами (dirt форсируется раскопками). |
| `TF_TERRAIN_DETAIL_COLOR` | GLSL, ~1 КБ | последующие точки вставки (roughness, normal). |
| `TF_TERRAIN_DETAIL_ROUGH` | GLSL, ~1 КБ | Точка 2 (после <roughnessmap_fragment>). |
| `TF_TERRAIN_DETAIL_NORMAL` | GLSL, ~1 КБ | нужен); вырождение базы исключено выбором опорной оси по большей компоненте. |

*4.3 растительность и камни*

### TerrainDetailManager

*extends `EventDispatcher`; строка 10102*

Растительность и камни террейна: instanced-размещение detail-типов (деревья/кусты/трава/камни — `TF_DETAIL_TYPES`) по чанкам с шумовой плотностью, culling по дистанции/фрустуму, ветер через sway-шейдер.

**`new TerrainDetailManager(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `chunkSize` | `streamer ? streamer.chunkSize : 64` | number: размер чанка (дефолт — streamer.chunkSize, иначе 64) (R3). |
| `yOffset` | `streamer ? streamer.yOffset : 0` | number: вертикальный сдвиг мира (из streamer). |
| `scatterCount` | `420` | number: сэмплов scatter() на чанк. |
| `seed` | `terrain.seed ?? 0` | number: seed PRNG заселения (дефолт — terrain.seed) (R3). |
| `budgetMs` | `3` | number: бюджет заселения на кадр. |
| `pageGrouping` | `'global'` | `'spatial'` группирует непрозрачные детали в страницы по участкам 2×2 чанка. Состав и плотность не меняются. |
| `rebuildPageBounds` | `false` | Пересчитывать границы затронутых страниц после выгрузки инстансов. Независимо от способа группировки. |
| `focus` | `null` | object: камера/Object3D/Vector3 — фокус LOD-колец (дефолт — streamer.focus) (R3). |
| `fog` | `null` | FogManager\| null: туман движка для создаваемых материалов растительности (R3). |
| `streamer` | — | TerrainStreamer: источник событий чанков. |
| `terrain` | — | Terrain: (иначе берётся из streamer.terrain) |
| `parent` | — | THREE.Object3D: куда вешать страницы инстансов. |
| `scatter` | — | Function: своя функция рассеивания (chunkX, chunkZ, size, count) → items (формат Terrain.scatter). |
| `types` | — | геометрии/материалы, созданные менеджером (dispose) |
| `sway` | — | геометрии/материалы, созданные менеджером (dispose) |
| `geometries` | — | object: {tree, rock, bush, grass} — свои меши. |
| `materials` | — | object: {tree, ...} — свои материалы. |

Для прозрачности, `transmission`, отключённого теста или записи глубины и
`displacementMap` обе опции сохраняют глобальные страницы с растущими границами.

**Методы:**

| Сигнатура | Описание |
|---|---|
| `ringOf(cx, cz)` | Кольцо LOD (Чебышёв) чанка от текущего фокуса. |
| `populateChunk(cx, cz)` | Немедленно заселить чанк (вне очереди). |
| `removeChunk(cx, cz)` | Снять всю растительность чанка. |
| `refresh()` | Ставит занятые и готовые чанки в очередь полного перезаселения после смены density/maxRing или clear(); обработка ограничена budgetMs. |
| `clear()` | Мгновенно снять всё. |
| `update(dt)` | dt: секунды; обновляет ветер и очередь заселения/синхронизации в пределах budgetMs. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

*Приватные (`_…`, не часть публичного контракта): 10 — `_onChunkBuilt`, `_enqueueSync`, `_eligChanged`, `_onChunkRemoved`, `_focusPosition`, `_itemRand`, `_populateNow`, `_addTypes`, `_syncChunk`, `_flush`*

**События** (`EventDispatcher`): `chunkpopulated`, `chunksynced`, `chunkcleared`

### installSwayPatch(material, options = {})

*строка 9857*

Патч «ветра» для любого материала с #include <begin_vertex> (Lambert/Standard/Physical). timeUniform — общий {value} clock.

### createTreeGeometry(options = {})

*строка 9935*

Ёлка: ствол-цилиндр + ярусы конусов (вершинные цвета, ~60 треуг.).

### createRockGeometry(options = {})

*строка 9962*

Валун: икосаэдр с гранёным шумовым displacement'ом (плоские фасеты).

### createBushGeometry(options = {})

*строка 9993*

Куст: несколько смятых икосаэдров-«комков» с вариацией зелени.

### createGrassGeometry(options = {})

*строка 10022*

Пучок травы: изогнутые «лезвия» с градиентом корень→кончик (DoubleSide).

### createDetailMaterial(type, options = {})

*строка 10076*

Материал растительности по умолчанию: Lambert + vertexColors (+ DoubleSide для травы).

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_SWAY_TIME` | ключи: `value` | Общий clock ветра для standalone-материалов (менеджеры ведут свой). |
| `TF_DETAIL_DEFAULTS` | ключи: `tree`, `rock`, `bush`, `grass` | budget — потолок инстансов, sway — параметры ветра (null — без ветра). |
| `TF_DETAIL_TYPES` | `['tree', 'rock', 'bush', 'grass', 'flower']` | Массив допустимых строковых имён для соответствующей фабрики/типа деталей. |

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_SWAY_GLSL` | GLSL, ~1 КБ | Строка GLSL для TF_SWAY_GLSL. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_SWAY_VERT` | GLSL, ~1 КБ | одного типа качаются не в ногу), маска от ЛОКАЛЬНОЙ Y (низ закреплён). |

*4.4 вода*

### WaterSurface

*extends `Mesh`; строка 10681*

Поверхность воды (`Mesh`): сумма четырёх синусоидальных волн в вершинном шейдере, береговая пена по shore-height текстуре (`createShoreHeightTexture`), привязка к SunCycle/FogManager; follow за камерой.

**`new WaterSurface(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `size` | `1400` | number: размер плоскости (мировые единицы). |
| `segments` | `96` | number: сегменты сетки (для вершинных волн). |
| `colorDeep` | `0x0d3244` | ColorRepresentation: цвет глубокой воды. |
| `colorShallow` | `0x2f7f92` | ColorRepresentation: цвет мелководья. |
| `colorFoam` | `0xe8f2f4` | ColorRepresentation: цвет пены. |
| `zenith` | `0x3f6fb5` | ColorRepresentation: цвет неба у зенита в приближённом отражении. |
| `horizon` | `0x9fc0dd` | ColorRepresentation: цвет горизонта в приближённом отражении. |
| `sunIntensity` | `3.0` | number: интенсивность солнечного блика до привязки SunCycle. |
| `normalStrength` | `1.0` | number: сила возмущения нормали воды. |
| `foamScale` | `0.8` | number: пространственная частота рисунка пены. |
| `opacity` | `0.42` | number: непрозрачность, обычно 0..1. |
| `specStrength` | `0.55` | number: интенсивность зеркального блика. |
| `gloss` | `380` | number: степень блеска; больше — уже блик. |
| `skyGlow` | `0.35` | number: вклад отражённого неба. |
| `foamThreshold` | `0.62` | number: порог образования пены на волнах. |
| `shoreRange` | `10` | number: диапазон высот shore-карты для береговой пены, мировые единицы. |
| `depthWrite` | `true` | boolean: записывать глубину поверхности. |
| `renderOrder` | `-1` | renderOrder < 0: вода рисуется РАНЬШЕ прочих прозрачных (частицы/дождь поверх воды), depthWrite=true отсекает то, что под водой. |
| `level` | `0` | number: уровень воды (waterLevel террейна). |
| `timeScale` | `1` | number: множитель скорости внутреннего времени анимации. |
| `follow` | `null` | object\| null: камера/Object3D/Vector3/{position:Vector3} — плоскость следует за ним со снапом на ячейку (волны мировые — фаза не плывёт). |
| `vertexWaveAmp` | `1` | number: амплитуда вершинных волн (vertexWaves=false → 0) (R3). |
| `vertexWaves` | `true` | boolean: вершинное смещение у камеры. |
| `fog` | — | FogManager\| null: общие униформы тумана движка. |
| `sunDir` | — | THREE.Vector3: направление солнца (или живой объект). |
| `waves` | — | Array: 4 волны: {direction (рад) ИЛИ dir {x,y}, length (длина волны), amplitude, speed}. Меньше 4 — дополнятся дефолтом. |
| `sunCycle` | — | SunCycle\| null: bindSunCycle сразу. |
| `reflection` | `false` | Планарное отражение. `true` или опции `PlanarReflection` с `enabled: true`; `scene` и `renderer` включают автопривязку. |
| `refraction` | `false` | v3.0 (W2): depth-based преломление/поглощение. `true` \| `{ enabled=false, strength=0.02, underwaterTint=0x1a4a55, depthTexture?, post? }` — при привязке PostPipeline создаётся отдельный depth-prepass суши (без feedback loop framebuffer). |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `setWaves(list)` | list: до 4 объектов {direction: радианы либо dir: {x,y}, length, amplitude, speed}. Недостающие волны берутся из TF_WATER_DEFAULT_WAVES; возвращает this. |
| `setLevel(y)` | y: абсолютная высота воды в мировых единицах; меняет position.y, возвращает this. |
| `bindSunCycle(cycle)` | cycle: SunCycle; связывает waterUniforms и живые направления/цвета солнца и неба. Один waterUniforms-слот на цикл; возвращает this. |
| `unbindSunCycle()` | Снимает связь с SunCycle и восстанавливает прежние привязки, если ими ещё владеет этот объект. Возвращает this. |
| `attachReflection(scene, renderer)` | v3.0 (W1): включить planar-отражение — вешает `onBeforeRender` на воду и обновляет `uReflectionMap`. Без `reflection.enabled` — warning. Возвращает `this`. |
| `bindPostPipeline(post)` | v3.0 (W2): зарегистрировать поверхность для отдельной глубины суши `post.refractionDepthRT.depthTexture`. Дополнительный проход существует только при привязанных refraction-поверхностях. Возвращает `this`. |
| `setDepthTexture(texture)` | v3.0 (W2): прямая привязка depth-текстуры для преломления; `null` — выключить depth-based поглощение. Возвращает `this`. |
| `setShoreHeightTexture(texture, rect)` | texture: карта из createShoreHeightTexture; rect: {worldSize, centerX, centerZ, range?} в мировых единицах. Подключает береговую пену; возвращает this. |
| `heightAt(x, z, t)` | Высота волн в мировой точке — JS-зеркало tfWaterH (тот же порядок ops). |
| `isUnderwater(cameraOrY)` | cameraOrY: камера/Object3D с position.y либо числовая высота; возвращает boolean сравнения с уровнем воды. |
| `update(dt)` | dt: секунды; обновляет время волн и следование за камерой. Для самостоятельного объекта зарегистрируйте в Engine один раз. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

### PlanarReflection

*строка 13296*

Зеркальная камера + выделенный `WebGLRenderTarget` (v3.0, W1) — семантика three.js Reflector, но внутри движка, без addons. `attach(water, scene, renderer)` вешает `water.onBeforeRender` и обновляет `uReflectionMap`/`uReflectionMatrix`; `render()` обычно вызывает сам хук. Используется через `WaterSurface({ reflection: { enabled: true } })` или напрямую.

**`new PlanarReflection(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `resolutionScale` | `0.5` | масштаб RT относительно drawing-buffer (> 0; клампится к ≤ 1) |
| `clipBias` | `0.0` | сдвиг плоскости отсечения (число) |
| `nearDistance` | `64` | Расстояние от камеры до центра поверхности в мировых единицах. Вблизи отражение обновляется на каждом вызове. |
| `farUpdateEvery` | `1` | Целое ≥ 1. Вдали обновлять отражение раз в N вызовов, сохраняя текстуру вместе с её матрицей. При `1` кеширование выключено. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `attach(water, scene, renderer)` | Привязать к `WaterSurface` (Mesh), сцене и рендереру: создаёт RT, синхронизирует униформы, вешает `onBeforeRender`. Возвращает `this`. |
| `render(camera, time)` | Возвращает `true`, если RT перерисован. Возвращает `false` при переиспользовании отражения или пропуске прохода. |
| `dispose()` | Освободить RT и снять хук. |

**Поля:** `enabled`, `renderTarget`, `texture`, `textureMatrix`, `resolutionScale`, `clipBias`, `nearDistance`, `farUpdateEvery`.

Первый дальний кадр, смена камеры, заметное перемещение или поворот, изменение масштаба проекции, resize и повторное включение обходят кеш. Обычный TAA-джиттер обновление не форсирует.

*Приватные (`_…`, не часть публичного контракта): `_hook`, `_unhook`, `_syncUniforms`, `_allocateTarget`*

### createShoreHeightTexture(terrain, options = {})

*строка 10646*

```
Shore-карта высот для береговой пены: R = (height - level)/range*0.5 + 0.5.
Печётся из Terrain один раз (или периодически) вокруг центра мира/игрока.
@param {Terrain} terrain
@param {{centerX?:number, centerZ?:number, worldSize?:number, size?:number, range?:number, level?:number, yOffset?:number}} [options]
@returns {THREE.DataTexture}
```

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_WATER_DEFAULT_WAVES` | `[{ direction: 0.35, lengt…, { direction: 1.31, lengt…, { direction: 2.53, lengt…, { direction: 4.02, lengt…]` | Массив четырёх волн {direction,length,amplitude,speed}; direction в радианах, длина/амплитуда в мировых единицах. |

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_WATER_WAVES_GLSL` | GLSL, ~1 КБ | Общая часть вершинного и фрагментного шейдеров: волны + аналитическая нормаль. |
| `TF_WATER_REFLECTION_GLSL` | GLSL | v3.0 (W1/W2): planar-отражение (`uReflectionMap`/`uReflectionMatrix`, френель) и depth-based преломление с `underwaterTint`; подключается только при `reflection`/`refraction`. |
| `TF_WATER_VERT` | GLSL, ~1 КБ | Строка GLSL для TF_WATER_VERT. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_WATER_FRAG` | GLSL, ~3 КБ | Строка GLSL для TF_WATER_FRAG. Используется соответствующим материалом/проходом; не функция JavaScript. |

*4.5 фасад*

### createTerrainSystem(options = {})

*строка 10919*

```
@param {object} [options]
Сцена/ядро: scene, camera, engine, physics (PhysicsWorld), fog (FogManager),
sunCycle (или lights — риг createLightRig: возьмётся lights.cycle),
group (своя группа; иначе создаётся и добавляется в scene), yOffset.
Рельеф: terrain — Terrain-инстанс ИЛИ объект параметров Terrain
(seed/scale/amplitude/octaves/ridgeMix/waterLevel/palette — читаются и из
плоских options).
Стример: streamer — объект опций TerrainStreamer (chunkSize/viewDistance/
lodRings/workers/budgetMs/skirtCells/maxInFlight/workerTimeoutMs) ИЛИ
плоские поля того же имени; focus по умолчанию — camera.
Материал: material — Material-инстанс | false (чистый vertexColors) |
объект опций createTerrainMaterial; textures — false | объект опций
генерации {size, seed, mode, contrast} | готовые наборы {grass, rock, ...}.
Детали: details — false | объект опций TerrainDetailManager.
Вода: water — false | объект опций WaterSurface (follow по умолчанию camera).
autoPhysics — false отключает автопривязку heightfield (default true).
Правки (v3.0, T1): edits — true | {enabled, cellSize}; включает
system.editHeight/clearEdits (правки меняют Terrain, heightfield и splatmap).
Коллизия (v3.0, T2): collision — 'heightfield' | {enabled, cellSize};
строит TerrainHeightfield и цепляет PhysicsWorld.setHeightfieldGrid.
Сплат (v3.0, T3): splatmap — true | {enabled, textureSize, seed, eps,
sandEdge, slopeRock, waterLevel, amplitude, anisotropy, strength, tiling,
dirtStrength, jitter, soilColor}; создаёт RGBA-карту [grass, rock, sand, dirt]
и подмешивает её в материал террейна.
Приоритеты систем Engine: priorityStreamer/priorityDetails/priorityWater.
@returns {object} system — фасад: group, terrain, streamer, material, details,
water, textures, height(x,z)/groundHeight/normal/waterHeightAt, snapToGround,
setFocus, bindPhysics/unbindPhysics, update, dispose.
Доп. поля и методы при включённых опциях: editHeight/clearEdits (edits),
heightfield/collision (collision), splatmap/splatmapTexture/refreshSplatmap (splatmap).
```

---

| Сигнатура | Входы, результат и поведение |
|---|---|
| `refreshSplatmap(cx, cz)` | При splatmap:true пересоздаёт карту чанка (индексы, не мировые координаты). Возвращает DataTexture; предыдущая внешне удерживаемая карта остаётся ответственностью владельца. |
| `normal(x, z, out, eps)` | x/z: мировые координаты; out: Vector3 (необязателен), eps: шаг производной. Возвращает нормаль; без out это переиспользуемый scratch. |
| `bindPhysics(p)` | p: PhysicsWorld (по умолчанию исходный physics). Привязывает groundHeight и опциональный grid collider; возвращает фасад. |
| `unbindPhysics()` | Снимает только принадлежащие фасаду heightfield-привязки. Возвращает фасад. |
| `dispose()` | Снимает системы/Workers/привязки physics и освобождает собственные материалы, текстуры, воду и детали. |

## Часть 5: небо

> ThreeForge Engine — часть 5: небо (SkyDome + CloudLayer + createSkySystem) До этой части вся математика неба в движке была, а самого неба не было: SunCycle (1.5) считал uZenith/uHorizon/uSunColor/uSunIntensity/ uNightFactor и писал их в skyUniforms — но skyUniforms по умолчанию null: писать было некуда; FogManager (1.75) двигал sky за камерой (follow + scale 0.98·far) и писал uSkyFogAmt — но sky = null; WeatherManager (1.9) писал uFlash (молнии) в skyUniforms — null; WaterSurface (4.4) отражала процедурное небо (uZenith/uHorizon) — отражать было нечего; PostPipeline (3.1c) god-rays используют пиксели неба (depth ≥ 0.9995) как источник лучей — неба не было → лучам не откуда бить. Состав…

*5.1 купол неба*

### SkyDome

*extends `Mesh`; строка 11297*

SkyDome — купол неба (система Engine: update(dt); меш для сцены). Связи (всё опционально, как у WaterSurface): bindSunCycle(cycle) — контракт skyUniforms: SunCycle._apply() пишет uZenith/uHorizon/uSunColor/uSunIntensity/uNightFactor; uSunDir/uMoonDir/uZenith/uHorizon/uSunColor получают ЖИВЫЕ объекты цикла (без копий — что насчитал _compute, сразу видно); cycle.skyUniforms = uniforms; bindFog(fog) — fog.sky = купол (follow + scale 0.98·far), fog.skyRadius = radius, fog.skyUniforms = uniforms (uSkyFogAmt), tfFogColor.value → живой Color тумана; bindWeather(weather) — weather.skyUniforms =…

**`new SkyDome(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `radius` | `2400` | number: радиус купола (мировые единицы; реальный размер = 0.98·camera.far — scale ставит follow/FogManager). |
| `segments` | `32` | number: тесселяция сферы (всё считает фрагментный шейдер по направлению — сетка нужна только гладкая). |
| `flashColor` | `0xdfe9ff` | ColorRepresentation: цвет вспышки молнии. |
| `sunSizeDeg` | `0.9` | number: угловой размер диска солнца, градусы. |
| `sunHaloPower` | `18` | number: степень затухания ореола солнца. |
| `sunHalo` | `0.42` | number: интенсивность ореола солнца. |
| `sunHDR` | `2.6` | number: HDR-яркость солнечного диска. |
| `moonSizeDeg` | `1.15` | number: угловой размер лунного диска, градусы. |
| `moonHalo` | `0.09` | number: интенсивность ореола луны. |
| `moonBrightness` | `1.35` | number: яркость диска луны. |
| `moonMare` | `0.22` | number: контраст пятен лунных морей. |
| `starDensity` | `0.7` | number: плотность процедурных звёзд. |
| `starBrightness` | `1.35` | number: общая яркость звёзд. |
| `starTwinkleSpeed` | `2.2` | number: скорость мерцания звёзд. |
| `starTwinkle` | `0.35` | number: сила мерцания звёзд. |
| `starRotationSpeed` | `0` | number: вращение звёзд вокруг оси X, радиан/с. Положительное значение ведёт от востока (−Z) к западу (+Z) через зенит, как SunCycle; отрицательное — обратно. Учитывает `timeScale`. |
| `starScaleA` | `90` | number: частота основного звёздного поля. |
| `starScaleB` | `175` | number: частота второго звёздного поля. |
| `starBrightB` | `0.38` | number: яркость второго звёздного поля. |
| `starColorMix` | `0.55` | number: сила цветового разнообразия звёзд. |
| `gradientStart` | `-0.05` | number: начало перехода горизонт–зенит по компоненте направления Y. |
| `gradientEnd` | `0.55` | number: конец перехода горизонт–зенит по компоненте направления Y. |
| `sunsetGlow` | `0.9` | number: интенсивность базового сумеречного свечения. |
| `sunset` | `{ enabled: false }` | Опциональные HDR-полосы заката: `{enabled, width=0.035, bandHeight=0.22, horizonColor=0xffdf32, horizonIntensity=3, bandColor=0xff160b, bandIntensity=1.4, zenithColor=0x343b62, strength=1, elevation=-0.02, range=0.12, azimuthPower=1}`. Высоты/окно солнца заданы через sin угла, не градусы. Пример и туман — [LIGHTING.md](LIGHTING.md). |
| `belowDarken` | `0.32` | number: затемнение неба ниже горизонта. |
| `horizonVeil` | `1` | v2.9 (H1): сила горизонтальной вуали — сведения неба к цвету тумана у горизонта (непрерывность тумана на силуэте); применяется при `bindFog()`, `0` — вуаль выключена. |
| `veilHeight` | `0.3` | v2.9 (H1): высота полосы вуали по `dir.y` (0.3 ≈ 17° над горизонтом). |
| `renderOrder` | `10` | number: порядок в opaque-очереди: после геометрии — купол дорисовывает только «пустые» пиксели (без overdraw). Солнце: sunSizeDeg (0.9), sunHaloPower (18), sunHalo (0.42), sunHDR (2.6). Луна: moonSizeDeg (1.15), moonHalo (0.09), moonBrightness (1.35), moonMare (0.22). Звёзды: starDensity (0.7), starBrightness (1.35), starTwinkleSpeed (2.2), starTwinkle (0.35), starScaleA (90), starScaleB (175), starBrightB (0.38), starColorMix (0.55). Небо: gradientStart (-0.05), gradientEnd (0.55), sunsetGlow (0.9), belowDarken (0.32), flashColor (0xdfe9ff). Вуаль горизонта (H1, v2.9): horizonVeil (1) — сила сведения неба к цвету тумана у горизонта (применяется bindFog), veilHeight (0.3) — высота полосы по dir.y; непрерывность затуманенного террейна на силуэте. Атмосфера (шаг 4.2): atmosphere { enabled=false, turbidity=3.0, groundAlbedo=0x4d4b45, scatterIntensity=1.0 } — Preetham-рассеяние поверх градиента (при off шейдер/униформы не меняются). Фаза луны (шаг 4.2): moonPhase { enabled=false } — терминатор по SunCycle.moonPhaseAngle (при off луна как раньше). Закат: sunset { enabled=false, width=0.035, bandHeight=0.22, horizonColor=0xffdf32, horizonIntensity=3, bandColor=0xff160b, bandIntensity=1.4, zenithColor=0x343b62, strength=1, elevation=-0.02, range=0.12, azimuthPower=1 }. Width/bandHeight — sin угловой высоты над горизонтом; elevation/range — окно солнца. Цвета линейные после Color; HDR применяется до tone mapping. directionality=1: 0 окрашивает весь небосвод, 1 только к солнцу; cloudAmbient=0.24 / cloudLight=1: яркость ядра / кромок облаков. |
| `timeScale` | `1` | number: множитель времени (мерцание звёзд). |
| `follow` | `null` | THREE.PerspectiveCamera\| object\| null: камера — купол следует за ней (позиция) и масштабируется под 0.98·far (autoScale). |
| `autoScale` | `true` | boolean: масштабировать под camera.far. |
| `sunCycle` | — | SunCycle\| null: bindSunCycle сразу. |
| `fog` | — | FogManager\| null: bindFog сразу (общий tfFogColor). |
| `weather` | — | WeatherManager\| null: bindWeather сразу (uFlash). |
| `atmosphere` | `{ enabled: false }` | v3.0 (S1): Preetham-рассеяние поверх градиента. `{ enabled, turbidity=3.0, groundAlbedo=0x4d4b45, scatterIntensity=1.0 }`; при off шейдер/униформы не меняются. |
| `moonPhase` | `{ enabled: false }` | v3.0 (S2): терминатор луны по `SunCycle.moonPhaseAngle`. `{ enabled }`; при off луна рисуется как раньше. |

**Методы:**

| Сигнатура | Описание |
|---|---|
| `bindSunCycle(cycle)` | cycle: SunCycle; связывает skyUniforms и живые направления солнца/луны, цвета и интенсивности. Возвращает this. |
| `unbindSunCycle()` | Снимает связь с SunCycle и восстанавливает прежние привязки, если ими ещё владеет этот объект. Возвращает this. |
| `bindFog(fog)` | fog: FogManager; связывает цвет и силу тумана, следование за камерой и масштаб купола по дальней плоскости. Возвращает this. |
| `unbindFog()` | Снимает связь с FogManager и восстанавливает прежнюю привязку. Возвращает this. |
| `bindWeather(weather)` | weather: WeatherManager; назначает weather.skyUniforms для вспышек молнии. Возвращает this. |
| `unbindWeather()` | Снимает связь с WeatherManager. Возвращает this. |
| `update(dt)` | dt: секунды; обновляет время мерцания и следование за камерой. Фасад createSkySystem регистрирует обновление сам. |
| `getState()` | Возвращает снимок текущего состояния для UI/отладки; изменение снимка не является API настройки. |
| `dispose()` | Отвязывает контракты, освобождает геометрию и материал. Дочерние CloudLayer освобождаются отдельно либо через createSkySystem.dispose(). |

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_SKY_VERT` | GLSL, ~1 КБ | 5.1 — SkyDome: шейдеры купола. Вершина отдаёт направление «камера → точка купола» (купол центрирован на камере — направление и есть нормализованная локальная… |
| `TF_SKY_FRAG` | GLSL, ~6 КБ | Строка GLSL для TF_SKY_FRAG. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_ATMOSPHERE_GLSL` | GLSL | v3.0 (S1): Preetham-рассеяние (`tfAtmosScatter`) — Rayleigh/Mie по `uTurbidity`/`uGroundAlbedo`/`uScatterIntensity`, поверх художественного градиента; подключается только при `atmosphere.enabled`. |

*5.2 процедурные облака*

### CloudLayer

*extends `Mesh`; строка 11705*

CloudLayer — слой процедурных облаков (система Engine: update(dt)). Два режима: автономный — options.follow (камера): сам следует за камерой и масштабируется под 0.98·far; bindSunCycle/bindFog/bindWeather работают как у SkyDome (тот же контракт униформ); в составе — attachTo(skyDome) (делает createSkySystem): облака — ребёнок купола, follow/scale наследуются, униформы SunCycle/Fog/ Weather — ОБЩИЕ {value}-объекты с куполом (одна запись — оба материала видят; uTime тикает купол). Погода: bindWeather(weather) — coverage/darken/ветер следуют rain/snow/ storm и windSpeed/windAngle WeatherManager…

**`new CloudLayer(options = {})`**

| Опция | По умолчанию | Описание |
|---|---|---|
| `radius` | `2364` | number: радиус сферы (≈ 0.985·радиус купола). |
| `style` | `'procedural'` | `'lowpoly'` включает объёмные облака с плоскими треугольными гранями в одном mesh. |
| `lowpoly` | `{count: 48, seed: 1, size: 0.055, altitude: 0.22}` | Число облаков (0..512), seed, размер (0.005..0.15) и высота (0.08..0.5) в долях `radius`. Геометрия создаётся один раз. |
| `segments` | `32` | number: тесселяция. |
| `coverage` | `0.42` | number: базовое покрытие 0..1 (погода добавляет сверху: дождь +0.42, гроза +0.64, снег +0.30). |
| `softness` | `0.24` | number: мягкость края (порог smoothstep). |
| `opacity` | `0.92` | number: общая непрозрачность (lowpoly: 1). |
| `scale` | `0.9` | number: пространственная частота шума (больше = мельче облака). |
| `height` | `1` | number: высота «облачного листа» (угловая проекция: меньше = облака «выше» и мельче у зенита). |
| `warp` | `0.65` | number: сила доменного искажения. |
| `lightStep` | `0.4` | number: шаг сэмпла к солнцу (толщина). |
| `silver` | `0.55` | number: сила «серебряной каймы». |
| `fadeStart` | `7` | number: дистанционный fade листа (начало). |
| `fadeEnd` | `18` | number: дистанционный fade листа (конец). |
| `horizonSoft` | `0.05` | number: начало полосы гашения у горизонта; оно же — clamp знаменателя проекции листа (полоса тянется до horizonSoft·3 + 0.02). |
| `flashBoost` | `1.7` | number: усиление подсветки молнией. |
| `colorBright` | `0xf4f7fb` | ColorRepresentation: освещённая сторона облаков. |
| `brightness` | `1.3` | number: HDR-яркость освещённых облаков (>1 — bloom/god-rays подхватывают яркие кромки). |
| `colorDark` | `0x8b98ac` | ColorRepresentation: теневая сторона облаков. |
| `flashColor` | `0xdfe9ff` | ColorRepresentation: цвет вспышки молнии. |
| `renderOrder` | `-5` | number: порядок в transparent-очереди: облака ДО воды (-1) и погодных полей (0) — дождь/снег видны на их фоне. |
| `windSpeed` | `2.4` | number: дрейф без погоды (м/с). |
| `windAngle` | `0.6` | number: направление дрейфа без погоды (рад). |
| `windFactor` | `0.02` | number: шумовых единиц/с на м/с ветра. |
| `coverageResponse` | `4.5` | number: время сглаживания покрытия (с). |
| `timeScale` | `1` | number: множитель скорости внутреннего времени анимации. |
| `follow` | `null` | object\| null: камера (автономный режим). |
| `autoScale` | `true` | boolean: масштабировать под camera.far. |
| `octaves` | — | number: октавы основного FBM (define — смена значения вызывает рекомпиляцию программы). |
| `sunCycle` | — | SunCycle\| null: bindSunCycle сразу (автономно). |
| `fog` | — | FogManager или null: общие uniforms тумана. |
| `weather` | — | WeatherManager\| null: bindWeather сразу. |
| `castShadows` | `false` | v3.0 (S3): тени облаков на террейне. `true` \| `{ enabled=false, strength=0.35, scale=1 }` — при enabled материал получает define `TF_CLOUD_SHADOWS` и униформы `uCloudShadowDir`/`uCloudShadowStrength`/`uCloudShadowScale`; сами облака рисуются как раньше. |
| `streaks` | `{ enabled: false }` | `{enabled, stretch=8, detail=3, angle=0}` — вытянутые изогнутые облака. Stretch 1..100, detail 0.1..32, angle в радианах. Тени террейна при `cloudLayer` разделяют тот же домен. |
| `sunset` | `{ enabled: false }` | Собственная палитра как у `SkyDome.sunset`; при `attachTo(sky)` наследуется активная палитра неба. `createSkySystem` связывает автоматически. |

В режиме `lowpoly` работают покрытие, непрозрачность, ветер, погода, освещение
от `SunCycle`, закат, молнии и скай-туман. Непрозрачность по умолчанию — `1`.
Покрытие плавно меняет размер облаков;
непрозрачность и исчезновение на границе используют экранный дизеринг с записью
глубины, чтобы пересекающиеся части облаков корректно перекрывались.
Параметры процедурного шума, `streaks` и `castShadows` в этом режиме не применяются;
процедурные тени террейна `cloudShadows` следует отключить.

```js
const sky = createSkySystem({
  scene, camera, engine, sunCycle, fog,
  clouds: { style: 'lowpoly', coverage: 0.6, lowpoly: { count: 48, seed: 7 } }
});
```

**Методы:**

| Сигнатура | Описание |
|---|---|
| `shareSkyUniforms(sky)` | sky: SkyDome; делит объекты uniforms с куполом (свет, туман, молнии и время). Облака перестают самостоятельно увеличивать uTime. |
| `attachTo(skyDome)` | skyDome: SkyDome; вызывает shareSkyUniforms и добавляет облака в купол, наследуя его положение и масштаб. Фасад делает это автоматически. |
| `bindSunCycle(cycle)` | cycle: SunCycle; автономная привязка живых цветов и направлений. Занимает cycle.skyUniforms только если слот свободен. |
| `unbindSunCycle()` | Снимает связь с SunCycle и восстанавливает прежние привязки, если ими ещё владеет этот объект. Возвращает this. |
| `bindFog(fog)` | fog: FogManager; автономная привязка цвета/силы тумана, положения и масштаба облачного слоя без купола. |
| `unbindFog()` | Снимает связь с FogManager и восстанавливает прежнюю привязку. Возвращает this. |
| `bindWeatherUniforms(weather)` | weather: WeatherManager; автономная привязка weather.skyUniforms к облакам для вспышек молний без купола. |
| `unbindWeatherUniforms()` | Отвязывает uniforms молний от WeatherManager, восстанавливая предыдущую ссылку. |
| `bindWeather(weather)` | weather: WeatherManager; покрытие, затемнение и ветер следуют погоде. Вспышки привязываются отдельно через купол или bindWeatherUniforms. |
| `unbindWeather()` | Снимает связь с WeatherManager. Возвращает this. |
| `setCoverage(v)` | Ручное покрытие 0..1 (без погоды/поверх базового — погода всё равно добавит). |
| `update(dt)` | dt: секунды; обновляет ветер, покрытие и следование за камерой. В автономном режиме также увеличивает время. |
| `getState()` | Возвращает снимок текущего состояния для UI/отладки; изменение снимка не является API настройки. |
| `dispose()` | Освобождает принадлежащие объекту ресурсы. Перед вызовом снимите объект с Engine и удалите ссылки на него; внешние общие ресурсы освобождает их владелец. |

#### Константы и пресеты

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_CLOUD_WRAP` | `128` | Период решётки шума = модуль дрейфа ветра (shader/CPU — одно число!) |

#### GLSL-чанки (шейдерный код)

| Имя | Значение / состав | Описание |
|---|---|---|
| `TF_CLOUD_VERT` | GLSL, ~1 КБ | Строка GLSL для TF_CLOUD_VERT. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_CLOUD_FRAG` | GLSL, ~6 КБ | Строка GLSL для TF_CLOUD_FRAG. Используется соответствующим материалом/проходом; не функция JavaScript. |
| `TF_CLOUD_DENSITY_GLSL` | GLSL | v3.0 (S3): общая чанка плотности (периодный шум + FBM + доменное искажение + покрытие). Террейн переиспользует `tfCloudDensity` для теней облаков; включать один раз на шейдер (объявляет `uWindOff`/`uCloudParams`/`uCloudParams2`). |

*5.3 фасад*

### createSkySystem(options = {})

*строка 12074*

```
@param {object} [options]
Ядро: scene, camera, engine, fog (FogManager), sunCycle (или lights — риг
createLightRig: возьмётся lights.cycle), weather (WeatherManager),
post (PostPipeline), water (WaterSurface — привязать к sunCycle, если ещё
не привязана), group (своя группа; иначе создаётся и добавляется в scene;
группа ДОЛЖНА оставаться в начале координат — купол позиционируется
мировой позицией камеры).
Небо: sky — false (без купола) | объект опций SkyDome (radius/segments/
sunSizeDeg/starDensity/... — см. JSDoc SkyDome; follow по умолчанию camera).
Облака: clouds — false (без облаков) | объект опций CloudLayer (coverage/
softness/warp/octaves/... — см. JSDoc CloudLayer; radius по умолчанию
0.985·radius купола).
priority — приоритет системы Engine (по умолчанию 5).
autoBind — false отключает автопривязку SunCycle/Fog/Weather/Post/Water
(default true; объекты, явно переданные в sky/clouds-опциях, привязываются
их конструкторами как обычно).
@returns {object} фасад {group, sky, clouds, uniforms, update, setTime,
setCloudCoverage, getState, dispose}.
```

---

*Документ сгенерирован из AST исходного файла (acorn) + JSDoc/баннеры оригинала;
описания опций конструкторов извлечены из комментариев к ко v2.6.0.*

| Сигнатура | Входы, результат и поведение |
|---|---|
| `getState()` | Возвращает {look, transition, sky, clouds, cloudLayers}; transition — прогресс 0..1. |
| `dispose()` | Снимает tick, prepass-исключения и связи fog/weather/cycle/water; освобождает созданные купол/облака. |

### createEnvironmentLighting

Подключает PMREM/IBL к PBR-материалам сцены (`MeshStandardMaterial`, `MeshPhysicalMaterial`),
не меняя видимый фон, светильники и тени. Без вызова рендер не меняется.

| Опция | По умолчанию | Описание |
|---|---|---|
| `scene`, `renderer` | `engine.scene`, `engine.renderer` | `THREE.Scene` и `THREE.WebGLRenderer`. |
| `texture` или `sky` | — | Ровно один источник: загруженная HDR/LDR-панорама с `EquirectangularReflectionMapping` или `CubeTexture`; либо `SkyDome`, например `skySystem.sky`. |
| `intensity` | `1` | Множитель `scene.environmentIntensity`. Не применяется к материалам с собственным `envMap`. |
| `size` | `128` | Размер грани захвата неба: степень двойки (округляется вниз), 16–1024. Для текстур разрешение выбирает three.js. |
| `updateInterval` | `0` | Секунды между захватами неба. `0` — один захват при создании, затем только `refresh()`. Панорамы автоматически не пересчитываются. |
| `engine`, `priority` | `null`, `10` | При положительном интервале Engine обновляет PMREM после неба; без Engine вызывайте `update(dt)` сами. |

```js
const ibl = createEnvironmentLighting({
  engine, sky: skySystem.sky, intensity: 0.35, updateInterval: 2,
});
// При ручном переключении времени суток: skySystem.setTime(19); ibl.refresh();
// При выгрузке: ibl.dispose(); skySystem.dispose();
```

Захватывается только купол: палитра, закат и ореолы, без облаков, локального
тумана, молний, анимации звёзд и солнечного диска. Положение игровой камеры
не влияет на захват. Для статической сцены не задавайте период: захват и
фильтрация выполняются синхронно.

IBL складывается с `AmbientLight` и `HemisphereLight`. Если они уже имитируют
свет неба, уменьшите их интенсивность или `intensity` IBL. Материальный `aoMap`
в three.js гасит непрямой свет, включая IBL. Экранный AO в `PostPipeline`
приближённо ослабляет долю итогового света; режим оценки по `lights` не
измеряет IBL. При необходимости задайте долю вручную:
`post.setAO({ lights: false, ambientShare: 0.65 })` (пример настройки, не универсальное значение).

| Сигнатура | Описание |
|---|---|
| `refresh()` | Пересчитывает PMREM сейчас, освобождает старый render target и перезапускает интервал. |
| `update(dt)` | При включённом периоде обновляет небо не чаще одного раза за вызов. |
| `dispose()` | Снимает тик и освобождает PMREM. Восстанавливает прежнее окружение, только если его не заменил вызывающий код. Не освобождает переданные текстуру или купол. |

На сцену — один контроллер. Чтобы заменить источник, вызовите `dispose()` и
создайте контроллер заново. Освобождайте контроллер до купола и рендера.

### Художественная атмосфера по референсам (опорные настройки)

`SKY_LOOK_PRESETS`: семь замороженных опорных настроений, включая `winter-day` (синий зимний день),
`rose-dusk` (розово-фиолетовые сумерки со звёздами), `coral-sunset`
(коралловый горизонт). Используются через `createSkySystem({ look, ... })`
или `system.setLook(name, overrides = {})`. Нужен `lights: rig` либо `sunCycle`.
Без `look` дефолты прежние.

`setLook` применяет время, палитру SunCycle, облака, туман и сбрасывает историю
постобработки. `overrides` частично переопределяет `palette`, `sunset`, `clouds`,
`fog`, `time`, `hemiIntensityScale`. Связанные объекты Color сохраняются.
Один SunCycle/FogManager предполагает одного владельца художественной палитры.
Небо сохраняет движение облаков, погодные переходы, молнии и смену времени.

- `SunCycle.setPalette(values)`: частичная правка известных цветов `cycle.palette`.
- `SunCycle({hemiIntensityScale: 1})`: нейтральный множитель рассеянного света.
- `SkyDome.setSunset(options)`: включение/выключение и настройка существующего
  закатного слоя; повторная настройка активного слоя меняет только uniforms.
- `sunset.directionality`: 0 — окраска всего неба, 1 — только к солнцу (дефолт).
  `sunset.cloudAmbient` / `cloudLight` (0.24 / 1) задают яркость ядра и кромок облаков.
  Для отдельно созданного CloudLayer после `setSunset` вызовите
  `clouds.shareSkyUniforms(sky)`; фасад делает это автоматически.

Пример и интерактивная настройка: `examples/atmosphere-studio.html`.
Это процедурная художественная интерпретация цветов и атмосферы референсов.


### Непрерывная настройка атмосферы

`system.setAtmosphere(settings, {duration: 0})` принимает частичную конфигурацию:
`time`, `hemiIntensityScale`, `palette` (ключи SunCycle), `sunset` (опции SkyDome),
`clouds` (опции configure), `fog: {color, distanceScale, preset}`.
Параметры не ограничены библиотекой. Нужен связанный SunCycle или lights.

`system.blendLooks(a, b, amount, {duration: 0})` смешивает две опорные конфигурации
при `amount` в [0,1]. `setLook(name, overrides, {duration: 0})` по-прежнему допускает
мгновенную смену; duration задаёт секунды перехода. Новый запрос стартует из
текущего видимого состояния. Время проходит коротким путём через полночь, цвета
смешиваются в linear RGB. Ручное `system.update(dt)` двигает переход без Engine;
при переданном Engine работает зарегистрированная система.

`getAtmosphere()` возвращает независимую копию конфигурации с THREE.Color.
`getState().transition` — прогресс [0,1]. Переход не переключает погоду:
ею управляет связанный WeatherManager.

`CloudLayer.configure(options)` меняет числовые uniforms без перекомпиляции:
coverage, softness, opacity, scale, height, warp, lightStep, silver, brightness,
colorBright/colorDark, fadeStart/fadeEnd/horizonSoft и новые параметры:

| Поле | Дефолт | Значение |
|---|---|---|
| variation | 0 | 0..1: крупные неоднородные массы и чистые промежутки |
| massScale | 0.25 | 0.03..3: частота массивов, меньше → крупнее |
| detail | 0 | 0..2: мелкая детализация края |
| horizonBlur | 0 | 0..1: смягчение деталей и растворение у горизонта |
| weatherInfluence | 1 | 0..1: влияние погодного слоя; 0 — ручная облачность |

Без новых параметров сохраняется прежний ясный вид. При привязанной погоде
дождь/снег сглаженно закрывают просветы независимо от baseCoverage/opacity;
при грозе тучи дополнительно темнеют, молнии сохраняются. Low-poly в осадки
создаёт процедурный подслой, который исчезает при прояснении. Поле
`clouds.getState().overcast` отражает заполнение слоя. Базовая форма и покрытие
сохраняются при смене погоды. Тени используют те же uCloudStructure/uCloudCover.


### Разные высоты облаков и глубокая ночь

`createSkySystem({clouds: {layers: [...]}})` создаёт от одного до четырёх слоёв.
`system.clouds` остаётся первым слоем для совместимости; `system.cloudLayers`
содержит все слои. Для каждого можно задать `altitude` (м), `thickness` (0..1),
`seed`, `windMultiplier`, `windDirectionOffset`, `coverageMultiplier`,
`opacityMultiplier`, `scaleMultiplier`. Верхние слои рисуются раньше нижних,
все связаны с погодой, светом, туманом и корректно освобождаются фасадом.

При `altitude > 0` облака используют мировую проекцию горизонтального слоя,
поэтому движение камеры даёт параллакс. Слои рассчитаны на обзор с земли.
`thickness` усиливает оптическую плотность и затенение ядра. Тени основного
слоя учитывают ту же высоту. Без layers сохраняется один слой; при altitude=0,
thickness=0 сохраняется прежняя проекция.

`setAtmosphere({clouds:{altitude:550, layerSpread:1.5}}, {duration:2})` меняет
высоту основного слоя и расстояния остальных относительно исходных высот.
Индивидуальные ветры/начальные сдвиги сохраняются при смене настроения.
Высоты доступны также в `getState().cloudLayers`.

`createSkySystem({night:{enabled:true}})` включает холодную глубокую ночь.
`SunCycle.setNight(options)` и `setAtmosphere({night:{...}})` настраивают:
`strength` (0..1), `ambientScale` (0.25), `moonScale` (0.35), цвета `zenith`,
`horizon`, `sky` (небесный ambient), `ground`, `moon` (лунный свет). При опущенном night прежние
дефолты сохраняются. Глубокая ночь плавно наступает при уходе солнца ниже
горизонта: розовый закат гаснет, туман/облака остывают, ambient и луна тускнеют.
Сумеречная палитра сохраняется около заката. В студии и игре night включён.

## Большие миры и симуляция

Модули подключаются независимо. Полный пример находится в [Space Benchmark](../examples/space-benchmark/README.md).
См. [масштаб и координаты](LARGE_WORLDS.md), [пошаговый режим](SIMULATION.md) и [эффекты](EFFECTS.md).

### Simulation

Независимые часы с фиксированным шагом и очередью отложенных команд. Конструктор принимает
JSON-совместимый `state`, `seed`, `fixedTimeStep` в секундах (1/60), `maxSubSteps` (60)
и функции `resolve(before, command, {tick,random})`, `commit(state, results, sim)`, `update(state, dt, sim)`.
Обработчики resolve и commit задаются парой. Передавайте одну дельту в `advance(dt)` либо
подключите `fixedUpdate` к Engine. Часы `tick`, `time`, `backlog` и `alpha` доступны для чтения.

| Сигнатура | Назначение |
|---|---|
| `addSystem(fn,{every,offset})` | Вызывает fn(state,elapsed,sim) на тиках tick % every === offset. elapsed считается с регистрации или прошлого вызова. Снятие и возврат той же функции в том же тике сохраняют остаток времени. |
| `removeSystem(fn)` | Отписывает со следующего тика. |
| `plan()` | Фаза planning. Снимает накопленный долг и останавливает шаги. |
| `enqueue(command,delayTicks=0)` | Копирует данные команды на тик tick + 1 + delayTicks. pending показывает размер очереди. |
| `clear()` | Удаляет все ожидающие команды. |
| `execute(ticks=1)` | Начинает executing на указанное число шагов. На границе remaining=0 возвращает planning. |
| `realtime()` | Возвращает непрерывный режим. Уже поставленные команды сохраняются. |
| `pause()`, `resume()` | Управляют автоматическими шагами независимо от фазы. timeScale ≥ 0. |
| `advance(dt)` | Погашает не больше maxSubSteps целых шагов, оставляет долг. Возвращает число шагов. |
| `step(count=1)` | Ручной ход на паузе, ограниченный фазой planning. Возвращает число шагов. |
| `snapshot()` | Копия версии 1 между тиками, включая PRNG, фазы, очередь, скорость, долг и при необходимости systemTimes. При загрузке повторите [расписание систем](SIMULATION.md#смена-частоты-обновлений). |
| `restore(data)` | Проверяет формат и шаг, заменяет state и часы. Внешние ссылки на прежнее состояние устаревают. |
| `dispose()` | Освобождает состояние и обработчики после отключения системы. |

События `tick` и `phasechange` приходят через EventDispatcher. Состояние генератора
`sim.random()` входит в снимок. Функции, подписки и ресурсы представления создаёт приложение.

### SimulationWorker

Отправляет модульному Worker возрастающий абсолютный номер тика через `advanceTo(tick)`.
Один запрос в полёте, одна последняя цель. Первый запрос содержит `{tick,init}`, следующие
только `{tick}`. Ответ `{tick,value,ms}`. При сбое или тайм-ауте `timeoutMs` (10000)
вызывается синхронная фабрика `fallback(init)`, возвращающая функцию расчёта до тика.
В `stats` доступны status, tick, pending (тики), value, ms и error. Для перемотки
и перед выгрузкой вызовите `dispose()`. Фоновый ответ не меняет Simulation автоматически.

### FloatingOrigin

Хранит `offset` и последний сдвиг `delta` в глобальных единицах. `update(point)` возвращает
true при сдвиге хотя бы на cellSize по одной из осей и округляет новое начало до сетки.
`toLocal(point,out?)` вычитает offset до округления координат на GPU, `toWorld(point,out?)`
прибавляет его. Привязка объектов и физики к новой системе координат лежит на приложении.

### RegionStreamer

Поддерживает квадрат областей XZ вокруг `floor(point / size)` с радиусом в ячейках.
`update(point)` обрабатывает до budget вызовов синхронных `load(x,z)` и `unload(data,x,z)`,
сначала освобождает ненужные, затем загружает от центра. Возвращает pending, число
оставшихся операций. count показывает число загруженных областей. `dispose()` выгружает все.

### InstancedLOD

Распределяет экземпляры между страницами InstancedBatcher. `levels` задаются по убыванию
`minPixels` с geometry и material. Последний уровень — запасной. `add(matrix,color?)`
возвращает постоянную ссылку для `setMatrix`, `setColor` (при useColor), `remove`.
`update(camera,viewportHeight,offset?)` возвращает число отобранных экземпляров visibleCount.
Высота в физических пикселях. boundingSphere охватывает все уровни одной модели до применения матрицы экземпляра. Матрицы заданы относительно parent, offset вычитается в тех же
координатах. culling и lod можно выключить по отдельности. `getHandle(hit)` сопоставляет
текущее пересечение Raycaster с объектом. После `dispose()` внешние ресурсы остаются у владельца.

### PlanarCamera

Управляет камерой над XZ. Углы elevation и azimuth в радианах, fov в градусах.
`moveTo(point,distance?,immediate?)`, `pan(dx,dz)`, `zoomBy(factor)`, `follow(objectOrPoint)`
меняют цель. `follow(null)` завершает слежение. `update(dt)` плавно меняет ракурс, damping=0
отключает сглаживание. `setCamera(camera)` меняет перспективу на орто или обратно, устанавливает
zoom=1. Масштаб в центре управляется distance. `resize(w,h)`, `project(point,out?)`,
`unproject(x,y,planeY=0,out?)` и `pick(x,y,objects)` используют CSS-пиксели от левого верхнего
угла. project возвращает Vector3 с глубиной NDC. Промах при unproject или pick даёт null.

### FrameProfiler

Считает статистику по последним capacity кадрам, по умолчанию 240. `record(frameMs,simulationMs?,renderMs?)`
принимает миллисекунды. Для WebGL2 передайте renderer и оберните команды в
`beginGPU()` / `endGPU()`. `poll()` неблокирующе считывает готовые запросы и возвращает остаток.
`snapshot()` выдаёт fps, frames, frameMs, simulationMs, renderMs, gpuMs, gpuSupported, pending,
disjoint. Серии содержат samples, mean, p50, p95, p99, max или null при отсутствии данных.
`reset()` начинает независимую серию. `dispose()` удаляет запросы, renderer остаётся у вызывающего.

### EffectBatch

Общий ограниченный пул для `beam`, `trail`, `glow`, `flash`, `shield`, `shockwave`,
`impact`, `explosion`, `debris`. Первые два метода принимают начало и конец, остальные
точку. Последним параметром идут опции color, size, intensity, life и count для осколков.
`update(dt)` после эмиссии заполняет до трёх пакетов. `getStats()` содержит capacity, active,
visible, created и dropped. `clear()` сбрасывает эффекты, `dispose()` удаляет группу и буферы.

### createStarfield

Создаёт THREE.Group с процедурными звёздами и туманностью. По умолчанию небо реагирует
только на поворот и угол обзора. Бюджет count относится ко всей сфере. Параметры seed,
size, brightness, nebula, base, cool, warm и orthoFov.

`group.setView(pan, zoom=1, time=null)` возвращает группу. Передайте абсолютное смещение
взгляда `{x,y}` в радианах вправо и вверх, положительный масштаб и при необходимости
время в секундах от нуля. Масштаб выше единицы приближает фон. Ближние звёзды
смещаются сильнее дальних. Время включает мерцание и ближний слой пыли при nebula > 0.
Для сброса вызовите `group.setView()`, для очистки — `group.dispose()`.
[Пример для обеих проекций](EFFECTS.md#параллакс-звёзд-и-туманностей).

### createAtmosphereMaterial

Возвращает аддитивный ShaderMaterial для увеличенной копии выпуклого тела. Опции color,
lightDirection (мировое направление к источнику), intensity, power, night.
Меняйте `uniforms.uLight.value` при перемещении источника. Освободите материал через dispose.
