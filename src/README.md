# ThreeForge Engine 3.0 — комплект для интеграции

Игровой движок поверх **three.js r186**: единый ESM-файл без других зависимостей.
Текущая версия — **3.0.0**. Имя `threeforge-v2_6_0.js` сохранено для совместимости импортов.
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
| [`threeforge-v2_6_0.js`](threeforge-v2_6_0.js) | Движок (единый ESM-модуль с расширениями после исходной v2.6.0) |
| [`AGENT_GUIDE.md`](AGENT_GUIDE.md) | Вход для агента: выбор API, типы, зависимости, жизненный цикл, примеры и управление общей сценой |
| [`API.json`](API.json) | Проверяемый каталог 200 экспортов, сигнатур и фактических вызовов из демо (`docs:build` / `docs:check`) |
| [`API.md`](API.md) | Справочник 200 экспортов: назначение, входы, методы, события, GLSL и пресеты |
| [`MODELS.md`](MODELS.md) | Руководство по рецептам `createModel`: формат, палитры, иерархии, mirror/repeat, пресеты, цикл агента, чек-лист качества |
| [`QUICKSTART.md`](QUICKSTART.md) | Руководство по интеграции: подключение, рабочий минимум, открытый мир, физика, ввод/звук, частицы, оптимизация, чек-лист ошибок |
| [`CHANGELOG.md`](CHANGELOG.md) | История изменений v2.4 → v3.0 с метками фиксов (T/F/R/S/L/N/M/SH/GK) |
| [`../PLAN-fixes.md`](../PLAN-fixes.md) | План и статусы v2.9 (горизонт, contact-AO, дневной режим) + разбор причин |
| [`tools/dev/`](tools/dev/) | Dev-стенд: GLSL-валидатор (`npm run shaders`), smoke-тесты (`npm run smoke`, `npm run shadow`, `npm run showcase`), headless-скриншоты демо (`npm run shot`) |

## Быстрый вход (для агента)

Правила и команды — в [`../AGENTS.md`](../AGENTS.md),
план и результаты аудита — в [`../AUDIT.md`](../AUDIT.md).

1. Прочитать **AGENT_GUIDE.md**, затем **QUICKSTART.md** — TL;DR и раздел «Подключение» (import map / npm).
2. Поставить `three@0.186.0` (ровно r186 — модуль опирается на `THREE.Timer` и внутренние shadow-классы).
3. Импортировать нужное из `threeforge-v2_6_0.js`; детали конкретных классов — в **API.md** (номера строк справочные; сигнатуры проверять в исходнике). Составные модели и пресеты описываются рецептами — формат, образцы и цикл агента в **MODELS.md**.
4. Системы подключаются в `Engine` через `addSystem({ fixedUpdate?, update? }, priority)`; `PostPipeline` — через `attach(engine)`; `PhysicsWorld.step(dt)` оборачивается в `fixedUpdate`.

## Проверки перед PR

После `npm ci` запустите `npm test`: Node-регрессии (включая физику, ввод и стриминг),
smoke двигателя, теней и зон Showcase, проверка актуальности `API.json`.
Браузер и GLSL-валидатор для этого набора не нужны.

GitHub Actions запускает три независимые проверки на каждом PR и при push в `main`:

| Проверка | Та же команда локально |
|---|---|
| `Node regressions` | `npm test` |
| `GLSL validation` | `npm run shaders` |
| `Showcase WebGL` | `npx playwright install --with-deps chromium`, затем `npm run test:showcase:webgl` |

Чтобы ошибки действительно блокировали слияние, добавьте все три проверки в
required status checks правила защиты `main` на GitHub. При сбое WebGL workflow
прикладывает уже сохранённые скриншоты, если они есть.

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
- Smoke без браузера/WebGL: `npm run showcase` — acorn-синтаксис entry+навигатор+зон, Node-import
  зон (`meta`/`build`), запрет `terrain.heightAt` и `setSunCascadeCount`.
- Emissive-патч зоны `lighting` исправлен: объявления находятся вне `main()`,
  Fresnel получает нормаль параметром. Компиляция покрыта `npm run shaders`.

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

> **v2.9 Horizon & Contact-AO & Day fix** — три визуальных/рендерных фикса с полными
> разборами в [PLAN-fixes.md](../PLAN-fixes.md): **H1** вуаль горизонта неба
> (непрерывность тумана на силуэте, `SkyDome.bindFog`); **S1–S4** SSAO как контактная
> подсветка стыков (квадратичный спад по дистанции окклюдера, плотные дефолты,
> применение только к ambient-составляющей через `uAOAmbient`/`ao.lights`) — исчезли
> «обволакивающие» ореолы вместо теней; **D2** дневной режим с CSM: shadow-map луны
> существует с первого кадра (`needsUpdate`), иначе PCF/PCFSoft ловил
> GL INVALID_OPERATION на всех draw освещаемых материалов. Демо восстановлено,
> headless-скриншоты до/после — `npm run shot`, доказательства в `shots/`.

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
