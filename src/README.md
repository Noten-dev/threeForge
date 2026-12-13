# ThreeForge Engine — комплект для интеграции

Игровой движок поверх **three.js r186**: единый ESM-файл без других зависимостей.
Текущая версия указана в [VERSION](VERSION); имя файла движка от версии не зависит.
Составные модели поддерживают библиотеку компонентов; см. [MODELS.md](MODELS.md).
Процедурный мир «под ключ»: игровой цикл с фиксированным шагом, дневной цикл и CSM-тени,
туман, погода, частицы (GPU/CPU), потоковый террейн с растительностью и водой, небо и облака,
физика тел, ввод, звук, постобработка (SSAO/TAA/bloom/god-rays/FXAA), куллинг, LOD, инстансинг.

> **v2.7 Shadow Overhaul** — глубокая переработка теней: каскады CSM 1–4 с настраиваемыми
> сплитами/весами тайлов, генерируемый PCF (тиры тапов 4–64, soft-режим с contact-hardening-
> аппроксимацией), туманный фейд для всех источников, плавные ночные тени + тени луны,
> бюджет обновлений `LightManager`, пресеты `applyShadowQuality('ultra', …)`, отладочный
> `SunShadowHelper`. Дефолты совпадают с v2.6 — детали в [CHANGELOG.md](CHANGELOG.md),
> рецепты в [QUICKSTART.md](QUICKSTART.md#85-тени-v27-shadow-overhaul).

## Файлы

| Файл | Назначение |
|---|---|
| [`threeForge.js`](threeForge.js) | Движок (единый ESM-модуль) |
| [`VERSION`](VERSION) | Текущая версия движка; `docs:check` проверяет совпадение с метаданными npm |
| [`AGENT_GUIDE.md`](AGENT_GUIDE.md) | Вход для агента: выбор API, типы, зависимости, жизненный цикл, примеры и управление общей сценой |
| [`API.json`](API.json) | Проверяемый каталог экспортов, сигнатур и фактических вызовов из демо (`docs:build` / `docs:check`) |
| [`API.md`](API.md) | Справочник экспортов: назначение, входы, методы, события, GLSL и пресеты |
| [`MODELS.md`](MODELS.md) | Руководство по рецептам `createModel`, каталогу и импорту glTF/GLB |
| [`QUICKSTART.md`](QUICKSTART.md) | Руководство по интеграции: подключение, рабочий минимум, открытый мир, физика, ввод/звук, частицы, оптимизация, чек-лист ошибок |
| [`CHANGELOG.md`](CHANGELOG.md) | История релизов и ещё не выпущенных изменений |
| [`../PLAN.md`](../PLAN.md) | Единый план открытых задач ThreeForge |
| [`tools/dev/`](tools/dev/) | Dev-стенд: GLSL-валидатор (`npm run shaders`), smoke-тесты (`npm run smoke`, `npm run shadow`, `npm run showcase`), headless-скриншоты демо (`npm run shot`) |

## Быстрый вход (для агента)

Правила и команды — в [`../AGENTS.md`](../AGENTS.md).

1. Прочитать **AGENT_GUIDE.md**, затем **QUICKSTART.md** — TL;DR и раздел «Подключение» (import map / npm).
2. Поставить `three@0.186.0` (ровно r186 — модуль опирается на `THREE.Timer` и внутренние shadow-классы).
3. Импортировать нужное из `threeForge.js`; детали конкретных классов — в **API.md** (номера строк справочные; сигнатуры проверять в исходнике). Составные модели и пресеты описываются рецептами — формат, образцы и цикл агента в **MODELS.md**.
4. Системы подключаются в `Engine` через `addSystem({ fixedUpdate?, update? }, priority)`; `PostPipeline` — через `attach(engine)`; `PhysicsWorld.step(dt)` оборачивается в `fixedUpdate`.

## Проверки перед PR

На Node.js 20.6+ выполните `npm ci --engine-strict`, затем `npm test`: Node-регрессии (включая физику, ввод и стриминг),
smoke двигателя, теней и зон Showcase, проверка актуальности `API.json`.
Браузер и GLSL-валидатор для этого набора не нужны.

GitHub Actions запускает проверки на PR, при push в `main`, на тегах `v*`,
по понедельникам и вручную перед выпуском. Для локальных WebGL-проверок
сначала выполните `npx playwright install --with-deps chromium`.

| Проверка | Та же команда локально |
|---|---|
| `Node minimum`, `Node regressions` | `npm test` на Node.js 20.6.0 и 24 соответственно |
| `GLSL validation` | `npm run shaders` |
| `Showcase WebGL` | `npm run test:showcase:webgl` |
| `Lighting WebGL` | `npm run test:lighting` |
| `glTF WebGL` | `npm run test:gltf:webgl` |
| `Last Signal WebGL` | `npm run test:last-signal:webgl` |
| `Echo Forge WebGL` | `npm run test:echo:webgl` |
| `Models WebGL` | `npm run test:models:webgl` |
| `Weather WebGL` | `npm run test:weather:webgl` |
| `Sunset WebGL` | `npm run test:sunset` |

Для блокировки слияния выберите нужные проверки в required status checks
правила защиты `main`. При сбое workflow прикладывает журнал и доступные кадры.
На Linux x64 `shaders` проверяет SHA-256 загружаемого архива до распаковки.
Для запуска без сети укажите локальный бинарник через `GLSLANG_PATH`.

## Демо «Forge Showcase»

Витрина-песочница: `examples/forge-showcase.html` + entry `examples/forge-showcase.js`, общий мир с Hub и 6 тематическими зонами (`core`, `lighting`, `weather`, `physics`, `props`, `lab`). Каждая зона — отдельный
модуль в `examples/forge-showcase/zones/` с `meta` (id/label/spawn/description) и `build(ctx)`.

- Поиск всех экспортов API, входы/выходы/очистка и исходник примера прямо в сцене.
  Прямой переход: `?api=WaterSurface`; лаборатория: `?zone=lab&shot=1&cam=wide`.
- Лаборатория: кисть рельефа с коллайдером/splatmap, бассейн с отражением и глубиной,
  атмосфера и слои облаков, все пресеты моделей, взмах и пространственный звук.
- Доступ агента: `window.__showcase.find/show/catalog/context`; контракт описан в AGENT_GUIDE.
- Полная браузерная проверка: `npm run test:showcase:webgl` (свой сервер, Chromium, кадры в `/tmp/threeforge-showcase`).
- Запуск: `npm run serve` → открыть `/` (рут отдаёт `forge-showcase.html`;
  `sword-field.html` остаётся по прямому пути `/examples/sword-field.html`).
- Витрина моделей и пресетов без террейна: `examples/models-gallery.html`
  (`?shot=1` — статичный кадр для headless-скриншотов); рецепты и цикл агента —
  в [MODELS.md](MODELS.md).
- [Первый снег](../examples/winter-walk.html) — интерактивная зимняя прогулка
  по процедурному лесу. После `npm run serve` откройте `/examples/winter-walk.html`.
- Smoke без браузера/WebGL: `npm run showcase` — acorn-синтаксис entry+навигатор+зон, Node-import
  зон (`meta`/`build`), запрет `terrain.heightAt` и `setSunCascadeCount`.
- Emissive-патч зоны `lighting` исправлен: объявления находятся вне `main()`,
  Fresnel получает нормаль параметром. Компиляция покрыта `npm run shaders`.

### Замер производительности Showcase

После установки Chromium для WebGL-проверок:

```sh
npm run --silent perf:showcase > /tmp/threeforge-perf.json
npm run perf:showcase -- --quick  # проверка стенда, не базовая линия
npm run --silent perf:showcase -- --gpu > /tmp/threeforge-perf-gpu.json
```

- Маршрут: лаборатория → ядро/оптимизация → погода. В каждой точке сначала
  завершается стриминг, затем снимаются интервалы между кадрами, CPU-время `Engine.frame()`,
  draw calls и треугольники. Интервал между кадрами включает кадровый ритм браузера.
- `gpuRenderMs` измеряет все проходы рендера через `EXT_disjoint_timer_query_webgl2`;
  отчёт отмечает отсутствие расширения (`unsupported`) и сброс таймера (`disjoint`).
  GPU-время не суммируется с CPU-временем.
- Холодный телепорт в `(1024, -1024)`: время до сборки чанка назначения и до
  первого кадра после его сборки. Измеряется при обычном цикле движка.
- Три сборки/завершения в одном документе с одинаковой камерой: счётчики
  `renderer.info.memory` до и после `dispose`. Это количество ресурсов, не байты
  и не размер JS-кучи.

Отчёт фиксирует Chromium, CPU, WebGL-бэкенд, размер буфера, DPR и число воркеров.
По умолчанию используется SwiftShader. `--gpu` использует полный Chromium и требует
подтверждённый аппаратный WebGL-бэкенд, без подмены программным. Для сравнений
запускайте один режим на одной машине. Порогов времени в CI нет.

## Гарантии очистки

> **v2.8 Gameplay Kit** — игровой набор: FP-контроллер, вьюмодель (кулак+меч), scatter-пропсы,
> процедурные меч/кулак/цветок (+тип детали `flower`), парящие острова, stylized-материалы
> (toon+rim), кино-грейд постобработки, DOM-HUD. Демо: `examples/sword-field.html`
> (прямой путь; рут `/` теперь отдаёт витрину `forge-showcase.html`); тесты:
> `npm run smoke` (база), `npm run game` (111 проверок),
> `npm run shadow` (74), `npm run shaders` (70 GLSL).
> Single-file вариант демо (открывается двойным кликом, без сервера) собирается
> командой `npm run standalone` в `examples/sword-field-standalone.html`
> (артефакт в git не кладётся).

> **v2.9 Horizon & Contact-AO & Day fix** — три исправления рендера
> (подробности в [CHANGELOG.md](CHANGELOG.md)): **H1** вуаль горизонта неба
> (непрерывность тумана на силуэте, `SkyDome.bindFog`); **S1–S4** SSAO как контактная
> подсветка стыков (квадратичный спад по дистанции окклюдера, плотные дефолты,
> применение только к ambient-составляющей через `uAOAmbient`/`ao.lights`) — исчезли
> «обволакивающие» ореолы вместо теней; **D2** дневной режим с CSM: shadow-map луны
> существует с первого кадра (`needsUpdate`), иначе PCF/PCFSoft ловил
> GL INVALID_OPERATION на всех draw освещаемых материалов.

> **Примечание v2.7:** в файл движка внесён Shadow Overhaul (метки SH1..SH9 в
> CHANGELOG) — токен-поток больше не совпадает с оригиналом v2.6.0; проверка
> `tools/validate.mjs` применима только к исходной очищенной сборке. Качество
> текущего движка проверяется dev-стендом: `npm run shaders`, `npm run smoke`,
> `npm run shadow` (в том числе эквивалентность дефолтных CSM эталону three).

Исходная очищенная v2.6.0 была получена удалением комментариев через AST (acorn).
Следующие гарантии относятся к тому этапу, до функциональных доработок:

- токен-поток совпадал с оригиналом **токен-в-токен** (97 982 токена), список экспортов сохранялся;
- строковые литералы и GLSL-шейдеры не затрагивались;
- сохранены все 106 JSDoc-комментариев (`/** … */`) у классов, методов и функций;
- удалены: changelog-шапка (спасён в CHANGELOG.md), баннеры разделов, inline-заметки и метки фиксов;
- модуль импортируется и проходит smoke-тест в Node 20 + three@0.186.0.


## Игра и студия атмосферы

После `npm run serve`:

- [Эхо Кузни](../examples/echo-forge.html): пять святилищ, стражи, клинок,
  импульс с деформацией рельефа, карта, checkpoint и победа.
- [Студия атмосферы](../examples/atmosphere-studio.html): семь исходных настроений,
  непрерывное смешивание, редактирование цветов/облаков/света и погоды.
- [План и покрытие систем](../examples/echo-forge/README.md).

`npm run test:echo` — правила игры; `npm run test:echo:webgl` — реальный
WebGL и прохождение; кадры сохраняются в `/tmp/threeforge-echo-forge`.
