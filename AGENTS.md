# Работа с ThreeForge

## Структура и контракты

- `src/threeForge.js` — единый ESM-модуль поверх `three@0.186.0`.
  Версия движка задаётся в `src/VERSION`, метаданные npm должны с ней совпадать.
- `src/AGENT_GUIDE.md` — входы, результаты, зависимости и цикл агента;
  `src/API.json` — актуальные сигнатуры всех экспортов и исполняемые фрагменты демо
  (`npm run docs:build` обновляет, `npm run docs:check` проверяет синхронизацию).
- `src/QUICKSTART.md` — подключение; `src/API.md` — справочник;
  `src/CHANGELOG.md` — история; `src/MODELS.md` — руководство по рецептам
  `createModel` (формат, пресеты, цикл агента). Сигнатуры уточняйте в коде:
  номера строк могут устареть.
- `examples/forge-showcase.html` + `.js` — основное демо;
  `examples/forge-showcase/zones/` — шесть зон, включая `lab` (рельеф/вода/атмосфера/модели/звук).
  `examples/forge-showcase/features.js` связывает группы API с зонами;
  `?api=ИмяЭкспорта` и `window.__showcase` — навигация агента. `examples/sword-field.html` и `examples/gameplay-systems.html` — Gameplay Kit.
  `examples/models-gallery.html` — витрина моделей и пресетов (`?shot=1` — кадр).
- [Space Benchmark](examples/space-benchmark/README.md) — самостоятельный стенд на публичном API.
  Данные, проверка слота и ходы в `battle.js`, модели Worker в `background-model.js`
  и `linked-model.js`, представление
  в `scene.js`, `fleet.js` и `environment.js`, управление и диагностика в `main.js`.
  Держите прикладные правила в примерах. В ядре остаются общие механизмы.
  Руководства — [SIMULATION](src/SIMULATION.md), [LARGE_WORLDS](src/LARGE_WORLDS.md)
  и [EFFECTS](src/EFFECTS.md). Протоколы и измерения — в [benchmarks](benchmarks/REPORT.md).
- `src/tools/dev/` — сервер, проверки, скриншоты.
- `PLAN.md` — единый список открытых задач; история изменений — в `src/CHANGELOG.md`.
- Системы: `engine.addSystem({ fixedUpdate?, update? }, priority)`;
  физика: `fixedUpdate: h => physics.step(h)`; постобработка: `post.attach(engine)`.
- У `Terrain` есть `height(x, z)`. Для видимой поверхности фасада мира используйте
  `world.groundHeight(x, z)` через `groundFn`/`heightFn` (учитывает смещение поверхности).

## Изменения

- Сначала смотрите `git status --short` и diff затрагиваемых файлов. Сохраняйте чужие изменения.
- Делайте локальные исправления; сохраняйте ESM, JSDoc и существующие отступы.
  Не разбивайте единый файл и не меняйте публичные экспорты без необходимости задачи.
- Сохраняйте совместимость с three r186. Новые опциональные возможности по умолчанию нейтральны.
- В shader-патчах объявления uniforms/varyings/функций размещайте вне `main()`;
  локальные значения (`normal`) передавайте параметрами. Проверяйте сочетания патчей.
- Не редактируйте `node_modules/`, сгенерированный standalone и скриншоты как исходники.

## Команды (из корня, Node.js 20.6+)

Если зависимости отсутствуют: `npm ci` (нужен доступ к registry).

| Команда | Назначение |
|---|---|
| `npm run serve` | Сервер на порту 8123; `/` открывает Showcase |
| `npm run model:inspect -- --preset rover` | Проверка рецепта, bounds, меши/треугольники, дубли имён; принимает также путь JSON |
| `npm run test:models` | Регрессии геометрий, компонентов, валидации и владения ресурсами |
| `npm run smoke` | Импорт движка и Gameplay Kit без DOM/WebGL |
| `npm run docs:check` | Синхронизация API.json с кодом, справочником и примерами |
| `npm run test:showcase:webgl` | Сборка всех зон, действия и навигация API в Chromium; свой HTTP-сервер |
| `npm run test:space` | Время, Worker, PRNG, камера, стриминг, эффекты, производительность и ходы без браузера |
| `npm run test:space:webgl` | Chromium, четыре профиля, управление, визуальные проверки и повторные загрузки |
| `npm run test:space:webgl -- --gpu` | Аппаратный WebGL, включая холодный старт, контекст, маркеры и перенос начала |
| `npm run --silent perf:space:background` | Два хода сети, перезапуск Worker и поэлементная сверка |
| `npm run test:examples:webgl` | Проверка пяти дополнительных WebGL-примеров |
| `npm run --silent perf:space -- --gpu --1080p` | JSON полей и полной сцены. Без `--gpu` работает SwiftShader |
| `npm run --silent perf:space:soak -- --gpu --seconds=60` | Непрерывная серия с навигацией, памятью и проверкой выгрузки |
| `npm run shadow` | Логика теней |
| `npm run showcase` | Синтаксис и импорт шести зон; не исполняет `build()` |
| `npm run shaders` | Компиляция GLSL через glslang |
| `npm run test:server` | HTTP-регрессии: URL, пути, симлинки |
| `npm run test:gameplay` | InteractionSystem, TriggerVolume, Inventory, ObjectiveManager, ObjectPool, TweenManager, CameraShake, WaypointPath, NpcController, AudioBus |
| `npm run test:gameplay:webgl` | Браузерный прогон `examples/gameplay-systems.html` до победы |
| `npm run standalone` | Пересобрать `examples/sword-field-standalone.html` |
| `npm run shot -- wide shots/wide.png` | Скриншот sword-field; требует сервер и Playwright Chromium |

Для Showcase добавьте к `shot` флаг `--page=forge-showcase`.
Для движка запускайте smoke + shadow + shaders; для примеров дополнительно showcase.
Headless-тесты не заменяют визуальную проверку WebGL.
После изменений в больших мирах и эффектах запускайте оба test:space, проверяйте
обе проекции и одинаковые seed, разрешение и рендерер в сравниваемых сериях.
Сценарии `--intense` и `--regions` включаются явно в perf:space. Во втором случае
распределение объектов меняется. Не приписывайте разницу времени одному стримингу.
Для стендов Space и Gameplay Kit можно задать `TF_CHROME` с путём к Chrome.
Время GPU без доступного таймера оставляйте null. Не смешивайте аппаратные
и программные результаты. Новые экспорты добавляйте и в features.js, и в API.md.
Если glslang не найден, `shaders` скачивает Linux x64-бинарь; можно задать `GLSLANG_PATH`.
EPERM при запуске валидатора — ограничение среды, а не ошибка GLSL.

## Документация

- Обновляйте инструкции и changelog по фактическим изменениям; не объявляйте новую версию автоматически.
- `node src/tools/extract.mjs src/threeForge.js /tmp/threeforge-structure.json`
  извлекает текущую структуру без перезаписи документации.
- Исторические `clean.mjs` и `validate.mjs` удалены: они относились к разовой очистке
  исходной сборки и не являются проверками текущего движка. Структура и сигнатуры
  проверяются через `extract.mjs` и `npm run docs:check`.
