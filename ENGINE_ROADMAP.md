# ThreeForge — дорожная карта доработок движка

> Исторический бэклог. На 3 ноября 2026 в рабочем коде уже есть расширения v3.0
> (правки высот, TerrainHeightfield, splat-карты, отражения воды, атмосфера, фазы луны,
> тени облаков). Текущий состав: 193 экспорта, 42 класса, 50 функций.
> Перед выбором задачи сверяйте пункты с исходником и `src/CHANGELOG.md`.

> Бэклог того, что стоит доработать или добавить **в самом движке** `src/threeforge-v2_6_0.js`
> (~14 030 строк, 186 экспортов, 40 классов, 49 функций). Это не план dev-окружения,
> примеров и сборки — только рантайм-ядро.
>
> Номера в скобках (`:1234`) — строки в `src/threeforge-v2_6_0.js` на момент аудита.

---

## Содержание

1. [TL;DR](#tldr)
2. [Ключевая поправка](#ключевая-поправка)
3. [Что уже реализовано](#что-уже-реализовано)
4. [Что отсутствует](#что-отсутствует)
5. [P0-баг: `heightAt` вместо `height`](#p0-баг-heightat-вместо-height)
6. [Приоритетный бэклог](#приоритетный-бэклог)
7. [Обёртки three.js r186](#обёртки-threejs-r186)
8. [Производительность](#производительность)
9. [Волны внедрения](#волны-внедрения)
10. [Топ-5 быстрых побед](#топ-5-быстрых-побед)
11. [Справочник захардкоженных лимитов](#справочник-захардкоженных-лимитов)

---

## TL;DR

Движок закрывает **рендер, мир и окружение** заметно лучше, чем типичный «движок на three.js»:
CSM, софтверный Hi-Z occlusion, стриминг террейна с воркерами, вода, небо, облака, погода,
пост-обработка с TAA и SSAO, GPU-партиклы — всё это уже есть и работает.

Чего нет — **геймплейного слоя и пайплайна контента**:

- нет анимации (`AnimationMixer` / скелеты / state machine);
- нет сериализации и сейвов;
- нет ассет-пайплайна (glTF, IBL, текстуры, аудио-буферы);
- нет декалей и soft particles;
- нет триггеров, капсулы и character controller в физике;
- нет шин/микшера в аудио;
- нет кнопок геймпада и ребайндинга;
- нет камерных эффектов «чувства удара».

Плюс два системных пробела: **нет глобального QualityManager** (качество приходится
крутить вручную по каждой подсистеме) и **нет хука `post.addEffect`** для расширения
пост-обработки без форка пайплайна.

Отдельно — один **P0-баг**, ломающий документированный сценарий «передать террейн
в контроллер» (см. [ниже](#p0-баг-heightat-вместо-height)).

---

## Ключевая поправка

Распространённое «наивное» предположение — что в движке нет физики и аудио. **Это не так.**
Обе подсистемы существуют и покрывают базовый уровень. Предлагать их «с нуля» не нужно —
нужно достраивать.

### Физика — `PhysicsWorld` (:6318)

Есть:

- гравитация `(0, −25, 0)`;
- коллайдеры sphere и box-AABB;
- broadphase `SpatialHashGrid` (:6225);
- heightfield (`setHeightfield` :6378);
- импульсный солвер, 12 итераций;
- сон тел (sleeping);
- `raycast` (:6679);
- `explode` (радиальный импульс).

Нет: капсулы, OBB, joints, триггеров, CCD, событий контактов.

### Аудио — `AudioManager` (:7000)

Есть:

- WebAudio;
- `playTone` / `play` / `loadBuffer` / `makeNoiseBuffer` / `playAmbient`;
- HRTF-паннер (:7079) и listener (:7033);
- лимит 24 голоса.

Нет: шин и микшера, реверба, окклюзии, `playAt` / follow за объектом,
voice stealing с приоритетом.

### Чего действительно нет

Анимация (`AnimationMixer` / `Skeleton` / state machine), сеть, сериализация и сейвы,
ассет-пайплайн (glTF / IBL), декали, UI-фреймворк, кнопки геймпада, ребайндинг ввода.

---

## Что уже реализовано

| Подсистема | Ключевые классы / точки входа | Заметки |
|---|---|---|
| Ядро | `Engine` (:55) | fixed timestep 1/60, `maxSubSteps 5`, `timeScale`, `stats.fps`, интерполяция `alpha` |
| Батчинг | `InstancedBatcher` (:325), `StaticBatcher` (:10137), `CullGroup` | — |
| LOD | `LODGroup` (:9087) | dither-crossfade |
| Куллинг | `CullBVH` (:9325), `SceneCuller` (:9446), `OcclusionCuller` (:9589) | софтверный Hi-Z 128×72 |
| Raycast по мешам | `MeshBVH` / `raycastMesh` (:9845 / :10115) | — |
| Террейн | `Terrain` (:5865), `TerrainStreamer` (:10383), `TerrainDetailManager` (:11829) | FBM + ridge, аналитические нормали; воркеры, LOD-кольца 48/24/12, бюджет 4 мс; детали tree/rock/bush/grass/flower |
| Вода | `WaterSurface` (:12411) | 4 волны, френель, пена, подводный режим |
| Небо | `SkyDome` (:13041) | 2 слоя звёзд, H1-вуаль |
| Облака | `CloudLayer` (:13460) | FBM, 5 октав |
| Освещение | `SunLight`, `SunLightShadow`, CSM 1–4 каскада, `LightManager` (:2026) | пул слотов, пресеты, бюджет теней |
| Туман | `FogManager` (:4224) | height-fog, пресеты |
| Партиклы / погода | `ParticleField`, `ParticleSystem`, `ParticleManager`, `WeatherManager` (:4855–5448) | GPU + CPU, 4 погоды, молнии |
| Пост-обработка | `PostPipeline` (:7894) | HDR, SSAO + bilateral, TAA + velocity, god-rays, bloom, FXAA, grade |
| Эмиссия | `EmissiveManager` (:3825) | — |
| Игрок | `FirstPersonController` (:3093), `ViewModel` (:3225) | — |
| Пропы | `scatterProps` (:3513), `FloatingProps` (:3358) | — |
| HUD | `Hud` (:3431) | базовый |
| Материалы и геометрия | `createStylizedMaterial`, `createGradientMap`, процедурные `createSword` / `Fist` / `Flower` / `Rock` / `Tree` / `Bush` / `GrassGeometry` | — |
| Шум и PRNG | `SimplexNoise`, `createPRNG` (:5771–5845) | фундамент для воспроизводимых миров |
| Ввод | `InputManager` (:6735) | клавиатура, мышь, pointer-lock, **оси** геймпада, deadzone 0.18 |
| Аудио | `AudioManager` (:7000) | см. [поправку](#ключевая-поправка) |

---

## Что отсутствует

| Область | Чего нет | Влияние |
|---|---|---|
| Анимация | `AnimationMixer`, `Skeleton`, state machine, root motion | персонажи и пропсы статичны |
| Физика | капсула, OBB, joints, триггеры, CCD, события контактов | нет нормального character controller и геймплейных зон |
| Аудио | шины/микшер, реверб, окклюзия, `playAt`, priority voice stealing | плоский звук, нет позиционного слоя |
| Сохранения | сериализация мира и состояния | нельзя сохранить/загрузить прогресс |
| Ассеты | `GLTFLoader`, DRACO/KTX2/Meshopt, IBL, менеджер текстур | контент только процедурный |
| Ввод | кнопки геймпада, haptics, ребайндинг, action-события | геймпад работает только как оси |
| UI | бары, тосты, субтитры, миникарта, пауза, world-space маркеры | HUD приходится писать вручную |
| VFX | декали, soft particles, trails | нет следов попаданий и мягких краёв частиц |
| Пост-обработка | хук `post.addEffect(pass)` | любой новый эффект требует форка `PostPipeline` |
| LOD/куллинг | auto-LOD, GPU Hi-Z, автопривязка куллеров | ручная настройка на каждую сцену |
| Камера | shake / recoil / hit-stop / FOV-kick | нет «чувства» удара |
| Архитектура | ECS-слой, navmesh, floating origin | потолок для крупных игр |

---

## P0-баг: `heightAt` вместо `height`

**Исправлен 3 ноября 2026:** `FirstPersonController` и `scatterProps` используют
`Terrain.height()`. Прямое подключение Terrain и приоритет пользовательских функций
покрыты `npm run game`. Ниже сохранено исходное описание дефекта.

**Симптом.** Документированный путь «создай террейн и передай его в контроллер»
падает с `TypeError: terrain.heightAt is not a function`.

**Причина.** Вызовы и определения разошлись:

| Кто вызывает | Что вызывает | Кто определяет |
|---|---|---|
| `FirstPersonController` (:3100) | `terrain.heightAt(x, z)` | — |
| `scatterProps` (:3525) | `terrain.heightAt(x, z)` | — |
| — | `Terrain.height()` (:5908) | `Terrain` |
| — | `TerrainStreamer.height()` (:10746) | `TerrainStreamer` |
| — | `createTerrainSystem().groundHeight()` (:12792) | фабрика (:12649) |

Единственный `heightAt` в ядре — у воды (`WaterSurface.heightAt`, :12585), к террейну он
отношения не имеет. Отсюда и путаница в именах.

**Фикс.** Один из двух, предпочтительно первый:

1. Заменить `heightAt` → `height` в `FirstPersonController` и `scatterProps` (2 строки).
2. Либо добавить алиас `heightAt(x, z) { return this.height(x, z); }` в `Terrain`
   и `TerrainStreamer` — тогда заработают и внешние вызовы, написанные «по докам».

---

## Приоритетный бэклог

Приоритеты: **high** — блокирует геймплей или заметно бьёт по качеству;
**med** — ощутимое улучшение; **low** — на будущее.

### Физика

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | Триггеры/сенсоры + слои и маски | зоны, двери, pickup-ы, damage-объёмы |
| high | Capsule-тело + swept-CCD | на базе `THREE.Capsule` и `Octree.capsuleIntersect` |
| high | Character controller поверх `FirstPersonController` | wall-slide, step-up, наклон, удар головой о потолок |
| high | События `collisionEnter` / `collisionStay` / `collisionExit`, `triggerEnter` / `triggerExit` | без них физика не наблюдаема из игры |
| med | Trimesh-коллизия через `Octree.fromGraphNode` | точная коллизия для статики |
| low | Joints (шарниры, конусы) | тряпки, механизмы, рэгдоллы |

### Аудио

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | Шины/микшер: SFX / Music / Ambience / Voice + ducking | базовая гигиена звука |
| high | `playAt(name, pos)` и `attachTo(obj)` (follow) | позиционный звук без ручного пересчёта |
| med-high | DSP: `ConvolverNode`, `BiquadFilter`, `DynamicsCompressor` | реверб по зонам, эквалайз, лимитер |
| med | Окклюзия через `PhysicsWorld.raycast` | глушение звука за геометрией |
| med | Doppler, rolloff-модели, voice stealing по приоритету | вместо текущего «лимит 24 и всё» |
| med | Музыка с кроссфейдом | переключение треков без щелчков |

### Анимация

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | `AnimationController` / state machine поверх `THREE.AnimationMixer` | `play`, `crossFadeTo`, blend, события, `finished` |
| med | Root motion | перенос движения клипа на капсулу |
| low | IK (`CCDIKSolver`) | ступни на неровностях, взгляд |
| low | Толпа (много скелетных персонажей) | инстансинг скинов, бюджет костей |

### Сериализация и сейвы

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | `WorldSerializer` | версионированная схема; seed + параметры генератора (мир воспроизводим через `createPRNG` / `SimplexNoise`); дельта террейна; пропсы; тела; время суток; погода; `LightManager`; инвентарь |
| med | Бэкенд `IndexedDB` + `CompressionStream` | большие сейвы без раздувания localStorage |

### Ассеты

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | `AssetManager` | `loadGLTF` (`GLTFLoader` + DRACO + KTX2 + Meshopt), texture, HDR, audio; кэш, ref-count dispose, прогресс |
| high | IBL через `PMREMGenerator.fromScene(собственный SkyDome)` | окружение совпадает с небом — крупный визуальный выигрыш почти бесплатно |

### Ввод

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | Кнопки геймпада в `isDown` / `isPressed` | сейчас только оси |
| med | Haptics (`gamepad.hapticActuators`) | отдача |
| med | Ребайндинг + persist + детект конфликтов | — |
| med | События `actionpressed` / `actionreleased` | отвязка геймплея от кодов клавиш |
| med | Мультигеймпад и радиальный deadzone | вместо одного устройства и осевого порога |
| med | Input contexts / stack | «в меню ввод не управляет игроком» без ручных флагов |

### UI

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | Бары (health/stamina), тосты, субтитры, damage-numbers, миникарта, экран паузы | расширение `Hud` |
| med | World-space маркеры через `CSS2DRenderer` | подписи над объектами |
| med | Screen-FX: damage-vignette, letterbox, hit-flash | — |

### Частицы и декали

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | Декали: `DecalGeometry` + пул | следы попаданий, кровь, наклейки |
| high | Soft particles: depth-fade на готовом `sceneRT.depthTexture` (:8336) | depth уже есть — почти бесплатно |
| med | Trails / ribbons | трассеры, следы клинка |
| low | Сортировка прозрачных объектов | артефакты наложения |

### Пост-обработка

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | Хук `post.addEffect(pass)` | **не** заменять `PostPipeline` на `EffectComposer`: потеряются fog-униформы, `TF_SHADOW_UNIFORMS`, `scenePassHook`, история TAA |
| med | `OutlinePass`, `GTAO`, `SSR`, LUT-грейдинг, SMAA, Bokeh | подключаются через хук |
| med | DOF, motion blur, volumetric-свет | — |

### LOD и куллинг

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | GPU Hi-Z из реального depth предыдущего кадра | сейчас Hi-Z софтверный по упрощённой сетке 128×72 |
| high | Автопривязка `SceneCuller` / `OcclusionCuller` к стримеру и деталям | сейчас подключается вручную |
| med | Auto-LOD через `SimplifyModifier` / `MeshoptSimplifier` | LOD-геометрия генерируется, а не задаётся |

### Террейн, вода, небо

| Приоритет | Пункт | Комментарий |
|---|---|---|
| med | Правки высот в рантайме + collision-mesh по чанкам + splatmap | «выкопали окоп» и смешали покрытия |
| med | Planar reflection / refraction для воды | отражения сцены, а не только френель |
| low-med | Атмосферное рассеяние (Preetham), фазы луны, тени облаков | глубина неба |

### Игровое «чувство»

| Приоритет | Пункт | Комментарий |
|---|---|---|
| high | `CameraFX`: shake (trauma-модель), recoil, hit-stop, FOV-kick | строится поверх `Engine.timeScale` |

### Архитектура и инструменты

| Приоритет | Пункт | Комментарий |
|---|---|---|
| med | Entity/Component слой | снимает ручную связку объектов |
| med | Floating origin для крупного мира | точность float на дистанции |
| med | Debug/editor: `Inspector` (r186) + `TransformControls` + `OrbitControls` | отладка сцены в рантайме |
| low-med | Deterministic replay | воспроизведение багов и матчей |
| low-med | Navmesh / AI | потребует физики и капсулы |
| low | XR | WebXR-слой |

---

## Обёртки three.js r186

Фабрики/адаптеры в `src/threeforge-v2_6_0.js`, чтобы не тянуть addon-импорты в игру.

### Стоит обернуть

| Addon r186 | Что даёт | Куда |
|---|---|---|
| `GLTFLoader` + `setDRACOLoader` / `setKTX2Loader` / `setMeshoptDecoder` | импорт моделей | `AssetManager` |
| `PMREMGenerator` | IBL-карта | окружение |
| `AnimationMixer`, `AnimationClip`, `AnimationAction.crossFadeTo` | анимация | `AnimationController` |
| `Pass` / `ShaderPass`-интерфейс | расширение пост-обработки | `post.addEffect` |
| `THREE.Capsule` + `Octree` | коллизия капсулы и trimesh | `PhysicsWorld` |
| `FontLoader`, `TextGeometry`, `CSS2DRenderer` | 3D-текст и world-space UI | UI-слой |
| `BufferGeometryUtils.mergeGeometries`, `SceneOptimizer.toBatchedMesh` | батчинг на ядре r186 (`BatchedMesh`) | батчеры |
| `Reflector` | плоские отражения | вода |
| `Inspector` (r186) | инспектор сцены | debug/editor |
| `TransformControls`, `DragControls`, `OrbitControls` | редактирование сцены | editor |
| `MeshSurfaceSampler` | scatter по поверхности меша | пропсы/детали |
| `DecalGeometry` | декали | VFX |
| `SimplifyModifier` | авто-LOD | LOD |

### Не оборачивать

| Addon | Почему |
|---|---|
| `Sky`, `Water`, `Water2` | собственные реализации глубже и связаны с fog/CSM |
| `UnrealBloomPass` | свой bloom в `PostPipeline` |
| `EffectComposer` как замена пайплайна | потеря fog-униформ, `TF_SHADOW_UNIFORMS`, `scenePassHook`, истории TAA |
| `PointerLockControls` | `FirstPersonController` + `InputManager.lockPointer` уже есть |

---

## Производительность

| Приоритет | Пункт | Детали |
|---|---|---|
| high | `BatchedMesh` (ядро r186) вместо/рядом с `InstancedBatcher` | per-object culling, сортировка, удаление без «дыр» |
| high | Transferables в `TerrainStreamer` | `postMessage({ arrays })` сейчас копирует буферы каждого чанка |
| high | `renderer.compileAsync(scene, camera)` после создания материалов и чанков | убирает фризы первой компиляции |
| high | `QualityManager` + dynamic resolution | тени, AO, частицы, разрешение — по `engine.stats.fps` |
| high | LOD-гистерезис + fade-in чанков | сейчас дёргается на границе кольца (:10595) |
| high | Оффлоад scatter деталей и процедурных текстур в воркеры | тяжёлая генерация уходит с главного потока |
| high | Hi-Z окклюзия из реального depth | замена софтверной сетки 128×72 |
| high | Автопривязка куллеров к стримеру | иначе куллинг просто не работает в типовой сцене |
| med-high | Пул геометрии чанков | `_assemble` аллоцирует и `dispose`-ит на каждом rebuild (:10713) |
| med-high | Предиктивный стриминг | приоритет по вектору скорости; куча вместо `sort` + `shift` O(n) (:10660) |
| med-high | `TextureManager` | VRAM-бюджет, KTX2, атласы, LRU-эвикция |
| med | `renderer.initTexture(tex)` | после процедурных генераций |
| med | `StaticBatcher` → `BufferGeometryUtils.mergeGeometries` | меньше своего кода |
| med | Sub-range culling в `InstancedBatcher` | не рисовать целиком страницу 16384 |
| med | Program-cache warmup | предварительная компиляция вариантов |
| low | Убрать шим `TFInstancedBufferGeometry` → `THREE.InstancedBufferGeometry` | ядро r186 экспортирует его само — бесплатно |
| low | Слияние проходов пост-обработки | меньше render target-переключений |

---

## Волны внедрения

### v3.0 — «Ассеты и ощущения»

Фундамент контента и тактильности.

- `AssetManager`, IBL (`PMREMGenerator` из `SkyDome`);
- `AnimationController`;
- декали, soft particles;
- `CameraFX`;
- расширение `Hud`;
- transferables, `compileAsync`, LOD-гистерезис;
- убрать шим `TFInstancedBufferGeometry`.

### v3.1 — «Геймплейные системы»

- триггеры, капсула, character controller, события физики;
- аудио: шины, `playAt`, DSP;
- `WorldSerializer`;
- кнопки геймпада;
- `post.addEffect` + `OutlinePass`.

### v3.2 — «Масштаб и инструменты»

- `BatchedMesh`, `QualityManager`;
- воркеры для scatter и текстур;
- Hi-Z из depth, автокуллинг, авто-LOD;
- KTX2 / VRAM-менеджмент;
- `Inspector`, `TransformControls`, редактор.

---

## Топ-5 быстрых побед

Минимум кода — максимум эффекта.

1. **Transferables в `TerrainStreamer`** — убирает копирование буферов чанков.
2. **`renderer.compileAsync`** — убирает фризы первого кадра.
3. **Soft particles** — depth уже лежит в `sceneRT.depthTexture` (:8336).
4. **Декали на `DecalGeometry`** — попадания сразу читаются.
5. **PMREM из собственного `SkyDome`** — IBL, согласованный с небом, почти бесплатно.

---

## Справочник захардкоженных лимитов

### Освещение и тени

| Параметр | Значение |
|---|---|
| CSM-каскады | 1–4 (дефолт 2) |
| PCF taps | 1–64 (дефолт 12) |
| Shadow map | 1024 (point 512) |
| Sun shadow far | 260 м |
| Moon shadow far | 60 м |
| Слоты `LightManager` | 6 point + 3 spot (+ `fadeReserve 2`) |
| `LightManager.shadowBudget` | **0 = без лимита** (:2039) |

### Террейн и детали

| Параметр | Значение |
|---|---|
| Размер чанка | 64 м |
| `viewDistance` | 5 чанков = 121 чанк (~704×704 м) |
| LOD-кольца | 1 → 48 / 3 → 24 / 5 → 12 |
| Streamer budget | 4 мс/кадр |
| Streamer timeout | 30 с |
| `TerrainStreamer.workers` | **0 = sync** (:10399) |
| tree / rock / bush / grass / flower | 12 000 / 8 000 / 16 000 / 40 000 / 30 000 |

### Вода, небо, атмосфера

| Параметр | Значение |
|---|---|
| Вода | 1400 м, 96 сегментов |
| Радиус `SkyDome` | 2400 |
| Радиус `CloudLayer` | 2364 |
| Fog `baseFar` | 3000 |

### Пост-обработка

| Параметр | Значение |
|---|---|
| AO | 16 сэмплов, разрешение 0.5 |
| Bloom | разрешение 0.25, 2 итерации |
| God-rays | 48 сэмплов |
| TAA | 16 сэмплов |
| Occlusion grid | 128×72 |

### Батчинг, физика, аудио, ввод

| Параметр | Значение |
|---|---|
| `InstancedBatcher.pageSize` | 16 384 |
| `StaticBatcher.maxVertices` | 65 000 |
| Physics | 12 итераций, cellSize 8 |
| Audio `maxVoices` | 24 |
| Gamepad deadzone | 0.18 |

### Маркеры в коде

| Что | Сколько | Где смотреть |
|---|---|---|
| `TODO` / `FIXME` / `HACK` / `XXX` / `placeholder` | 0 | — |
| `console.warn` | 51 | ключевые: `:2203` (LightManager только Point/Spot), `:3024` (stylized-patch без `opaque_fragment`), `:7916` (HDR fallback без `EXT_color_buffer_float`), `:7930` (TAA camera-only без float-RT), `:8097` (`CustomToneMapping` не в композите), `:10171` / `:10273` / `:10280` (батчинг без interleaved / SkinnedMesh / мульти-материала), `:10434` (WebWorker недоступен → sync), `:12439` (вода без fog-униформ), `:13188` (`SkyDome` без `FogManager`) |
| `throw new Error` | 6 | `:3517`, `:7898`, `:9848`, `:9849`, `:10387`, `:11860` |

---

*Документ описывает только рантайм-ядро движка. Dev-окружение, примеры и сборка — вне его рамок.*
