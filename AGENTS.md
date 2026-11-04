# Работа с ThreeForge

## Структура и контракты

- `src/threeforge-v2_6_0.js` — единый ESM-модуль поверх `three@0.186.0`.
  Имя историческое и сохранено для совместимости; текущая версия в package.json — 3.0.0.
- `src/AGENT_GUIDE.md` — входы, результаты, зависимости и цикл агента;
  `src/API.json` — актуальные сигнатуры 200 экспортов и исполняемые фрагменты демо
  (`npm run docs:build` обновляет, `npm run docs:check` проверяет синхронизацию).
- `src/QUICKSTART.md` — подключение; `src/API.md` — справочник;
  `src/CHANGELOG.md` — история; `src/MODELS.md` — руководство по рецептам
  `createModel` (формат, пресеты, цикл агента). Сигнатуры уточняйте в коде:
  номера строк могут устареть.
- `examples/forge-showcase.html` + `.js` — основное демо;
  `examples/forge-showcase/zones/` — шесть зон, включая `lab` (рельеф/вода/атмосфера/модели/звук).
  `examples/forge-showcase/features.js` связывает группы API с зонами;
  `?api=ИмяЭкспорта` и `window.__showcase` — навигация агента. `examples/sword-field.html` — Gameplay Kit.
  `examples/models-gallery.html` — витрина моделей и пресетов (`?shot=1` — кадр).
- `src/tools/dev/` — сервер, проверки, скриншоты.
- `ENGINE_ROADMAP.md`, `PLAN-fixes.md`, `.bob/plans/` — исторические планы;
  пункт в плане не доказывает отсутствие реализации.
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
| `npm run shadow` | Логика теней |
| `npm run showcase` | Синтаксис и импорт шести зон; не исполняет `build()` |
| `npm run shaders` | Компиляция GLSL через glslang |
| `npm run test:server` | HTTP-регрессии: URL, пути, симлинки |
| `npm run standalone` | Пересобрать `examples/sword-field-standalone.html` |
| `npm run shot -- wide shots/wide.png` | Скриншот sword-field; требует сервер и Playwright Chromium |

Для Showcase добавьте к `shot` флаг `--page=forge-showcase`.
Для движка запускайте smoke + shadow + shaders; для примеров дополнительно showcase.
Headless-тесты не заменяют визуальную проверку WebGL.
Если glslang не найден, `shaders` скачивает Linux x64-бинарь; можно задать `GLSLANG_PATH`.
EPERM при запуске валидатора — ограничение среды, а не ошибка GLSL.

## Документация

- Обновляйте инструкции и changelog по фактическим изменениям; не объявляйте новую версию автоматически.
- `node src/tools/extract.mjs src/threeforge-v2_6_0.js /tmp/threeforge-structure.json`
  извлекает текущую структуру без перезаписи документации.
- `gen_api.py` и `gen_changelog.py` — исторические генераторы. Проверяйте вывод во временном файле:
  документация дополнена вручную, а changelog исходной сборки отсутствует в сокращённой шапке.
- `clean.mjs` и `validate.mjs` предназначены для очистки исходника и сравнения двух сборок;
  это не проверки корректности текущего движка. Не запускайте очистку поверх рабочего файла.
