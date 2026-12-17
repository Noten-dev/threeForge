# ThreeForge — модели: руководство по рецептам `createModel`

> Справочник по формату — [API.md](API.md) (раздел `createModel`); история —
> [CHANGELOG.md](CHANGELOG.md). Витрина всех возможностей —
> `examples/models-gallery.html` (`npm run serve`, затем
> `/examples/models-gallery.html`). Проверки — `npm run test:models`.

## 1. Идея

Модель — это **чистые данные** (рецепт), а не код three.js. Рецепт описывает
иерархию деталей, материалы-палитру, симметрию и повторы; движок сам создаёт
геометрии, материалы, тени и освобождение ресурсов. Рецепты сериализуемы в JSON
(кроме опциональных runtime-объектов: экземпляров `THREE.Material` и `FogManager`),
поэтому их может составлять, хранить и передавать агент.

**Цикл агента:**

```js
import { createModel, createModelSchema, validateModelRecipe, getModelPresets, getModelPreset } from 'threeforge';

// 1. Изучить формат и образцы (один раз на сессию).
const schema = createModelSchema();          // типы, параметры, дефолты, поля
const presets = getModelPresets();           // [{ name, description }]

// 2. Составить рецепт (или взять пресет и модифицировать).
const recipe = getModelPreset('windmill');
recipe.materials.sail = { color: 0x88aaff }; // точечная правка палитры

// 3. Проверить без сборки — все ошибки сразу, с путями деталей.
const check = validateModelRecipe(recipe);
if (!check.ok) throw new Error(check.errors.join('\n'));

// 4. Собрать, поставить в сцену, анимировать узлы по именам.
const mill = createModel(recipe);
scene.add(mill);
engine.addSystem({ update: dt => { mill.getObjectByName('blades').rotation.z += dt * 0.7; } });

// 5. Освободить, когда модель не нужна.
mill.dispose();
```

## 2. Корень рецепта

| Поле | Тип | Смысл |
|---|---|---|
| `name` | string | Имя группы (`getObjectByName` сработает и на неё) |
| `preset` | string | Имя пресета; остальные поля переопределяют его, `materials` сливается по именам, `parts` заменяет детали целиком |
| `type`, `geometry` | string, object | Одиночная модель без `parts` |
| `materials` | object | Палитра: имя → параметры `MeshStandardMaterial` или экземпляр |
| `material` | string/object/Material | Материал по умолчанию для деталей без собственного |
| `color` | number/string | Быстрый цвет одиночной модели |
| `components` | object | Библиотека деталей, на которые ссылается `use` (§11) |
| `overrides` | object | Правки деталей по путям ID от корня (§12) |
| `parts` | array | Детали сборки (см. §3) |
| `anchor` | `'origin' \| 'base' \| 'center'` | Pivot до корневой трансформации. `'base'` — модель «стоит на земле»: низ bounds = Y0 |
| `position`, `rotation`, `scale` | `[x,y,z]` / число | Трансформация всей сборки (после anchor) |
| `castShadow`, `receiveShadow` | boolean | Дефолт теней, наследуется и переопределяется деталями |
| `merge` | boolean | Слить совместимые непрозрачные детали (меньше draw calls, без раздельной анимации) |
| `fog`, `sunShadow` | FogManager / boolean | Патчи создаваемых материалов |

## 3. Деталь (`parts`)

| Поле | Тип | Смысл |
|---|---|---|
| `name` | string | Имя узла. Копии: `repeat` → `имя_1..N`, `mirror` → `имя_mirror[_ось]` |
| `id` | string | Необязательный стабильный ID для адресной правки, уникальный среди соседних деталей (§12) |
| `use`, `overrides` | string, object | Ссылка на компонент и локальные правки его потомков (§11–12) |
| `type` | string | Тип геометрии (§4). Несовместим с `parts` |
| `geometry` | object | Параметры типа |
| `material` | string/object/Material | Имя палитры / параметры / экземпляр |
| `color` | number/string | Перекрасить материал детали (создаёт отдельный экземпляр палитры) |
| `parts` | array | **Вложенные детали** — подгруппа-«сустав»: отдельный `THREE.Group` с собственным pivot. Наследует `material`/тени. Основа иерархий и анимаций |
| `position`, `rotation`, `scale` | `[x,y,z]` / число | Локальная трансформация (у «сустава» — точка вращения) |
| `mirror` | `'x'\|'y'\|'z'` / массив | Одна зеркальная копия на каждую уникальную ось относительно плоскости axis=0 **родителя**. Комбинации осей не создаются |
| `repeat` | object | Копии: `line` — `{count, step, rotateStep?}`; `circle` — `{count, axis?, center?, arc?, orient?, step?}` (радиус задаётся самим `position` относительно `center`; `step` добавляет спираль; `orient: true` доворачивает копии) |
| `castShadow`, `receiveShadow` | boolean | Переопределение наследуемого |

Порядок применения: геометрия → материал → собственная трансформация →
`repeat` → `mirror`. Копии разделяют геометрию и материал с оригиналом
(`dispose` без дублей).

## 4. Типы геометрий

Примитивы: `box` (со скруглением `bevel`), `sphere`, `cylinder`, `cone`,
`torus`, `capsule`, `plane` (авто-`DoubleSide`), `lathe` (тело вращения профиля
`[[x ≥ 0, y], …]`), `extrude` (контур XY с отверстиями вдоль +Z),
`loft` (оболочка между XY-сечениями), `tube` (труба по точкам `[[x, y, z], …]`, Catmull-Rom).

Процедурные (вершинные цвета): `tree`, `rock`, `bush`, `grass`, `flower`,
`sword`, `fist`.

Полные параметры, дефолты и диапазоны — `createModelSchema().types`
(единый источник для валидатора). Приёмы: пирамида = `cone` с `segments: 4` +
`rotation.y: π/4`; брус вдоль оси = `cylinder` с поворотом `π/2`; труба-кольцо =
`torus`; силуэт крыши/фронтона = `extrude` треугольника; ваза/башня/кубок =
`lathe`; верёвка/хвост/пружина = `tube`.

### Контуры `extrude` и `loft`

- **`extrude`**: `points` задаёт внешний контур, `holes` — до 16 сквозных
  отверстий. Направление обхода произвольно. Отверстия должны лежать строго
  внутри внешнего контура, не касаться друг друга и не быть вложенными.
  `depth` (по умолчанию 1) задаёт длину вдоль +Z. Если задан `bevel`, он также
  меняет края отверстий: выбирайте фаску меньше зазоров и размера вырезов.
- **`loft`**: `sections` — 2–64 объекта `{ z, points }` в порядке строгого
  возрастания `z`. Между соседними сечениями соединяются вершины с одинаковым
  индексом без сглаживания силуэта. Во всех сечениях нужны одинаковое число
  вершин и направление обхода; согласуйте и начальные вершины, иначе боковые
  стенки могут перекрутиться или пересечься. `caps: false` оставляет оба торца
  открытыми (по умолчанию они закрыты). Чтобы поставить форму вдоль +Y,
  поверните её на `-Math.PI / 2` вокруг X.
- Для `loft` и экструзии с отверстиями задавайте простые контуры без дубликатов
  и соседних коллинеарных рёбер: 3–256 точек `[[x, y], …]` на контур. Последнее
  ребро замыкается автоматически; повторить первую точку в конце можно.

## 5. Материалы

- Палитра на корне: `materials: { wood: { color: 0x7a5636, roughness: 0.85 }, metal: { …, metalness: 0.7 } }`; в деталях — `material: 'wood'`. Одно имя — один экземпляр на модель (экономия и единообразие).
- Параметры — любые поля `MeshStandardMaterial`: `color`, `roughness`, `metalness`, `emissive`, `emissiveIntensity`, `flatShading`, `side`, `map`…
- Авто-свойства создаваемых материалов: `roughness: 0.75`; `vertexColors` включается при вершинных цветах геометрии; `DoubleSide` для `grass`/`flower`/`plane`. Палитра учитывает геометрию: для пары «имя + вершинные цвета» создаётся отдельный экземпляр автоматически.
- `color` в детали — шорткат перекраски (не работает с экземплярами `THREE.Material` — ошибка).
- Экземпляры материалов и текстур принадлежат вызывающему: `dispose()` модели их не трогает.
- Светящееся пламя/окна: `emissive` + `emissiveIntensity` + `castShadow: false` у детали.

## 6. Пресеты

`house`, `windmill`, `well`, `cart`, `character`, `torch`, `tower`, `campfire`, `rover`.
Все — чистые рецепты с палитрой и `anchor: 'base'`; демонстрируют иерархию,
`mirror`, `repeat`, `lathe`/`extrude`/`torus`/`tube`.

- `getModelPreset(name)` — копия для модификации; `TF_MODEL_PRESETS` — таблица.
- Точки анимации: `windmill` → узел `blades` (`rotation.z`); `character` → узлы `arm`/`arm_mirror`, `leg`/`leg_mirror` (`rotation.x` — шаг); `cart` → узлы `wheel*` (вращение вокруг локальной X после поворота колеса).
- Переопределения: `{ preset: 'house', materials: { roof: { color: 0x226644 } }, scale: 1.2 }`; свои `parts` заменяют детали пресета целиком.

## 7. Примеры: от простого к сложному

**Стол** (`repeat` вдоль Z и `mirror` по X дают четыре ноги):

```js
createModel({
  anchor: 'base',
  materials: { wood: { color: 0x8a6238, roughness: 0.85 } },
  parts: [
    { name: 'top', type: 'box', geometry: { width: 1.6, height: 0.08, depth: 0.9, bevel: 0.02 }, position: [0, 0.74, 0], material: 'wood' },
    { name: 'leg', type: 'box', geometry: { width: 0.08, height: 0.7, depth: 0.08 }, position: [0.7, 0.35, 0.36], repeat: { count: 2, step: [0, 0, -0.72] }, mirror: 'x', material: 'wood' }
  ]
});
```

**Лестница с перилами** (`repeat` + `mirror`):

```js
createModel({
  anchor: 'base',
  materials: { stone: { color: 0x9a958c }, wood: { color: 0x7a5636 } },
  parts: [
    { name: 'step', type: 'box', geometry: { width: 1.5, height: 0.16, depth: 0.34, bevel: 0.02 }, position: [0, 0.08, 0], repeat: { count: 6, mode: 'line', step: [0, 0.16, 0.3] }, material: 'stone' },
    { name: 'post', type: 'box', geometry: { width: 0.07, height: 0.7, depth: 0.07 }, position: [0.78, 0.45, 0.1], repeat: { count: 2, mode: 'line', step: [0, 0.8, 1.5] }, mirror: 'x', material: 'wood' },
    { name: 'rail', type: 'box', geometry: { width: 0.05, height: 0.05, depth: 1.95 }, position: [0.78, 1.17, 0.85], rotation: [-0.49, 0, 0], mirror: 'x', material: 'wood' }
  ]
});
```

**Ваза** (`lathe`) и **пружина** (`tube`):

```js
createModel({ type: 'lathe', anchor: 'base', material: { color: 0x7a4a8a, roughness: 0.35 },
  geometry: { points: [[0.02, 0], [0.34, 0.04], [0.42, 0.34], [0.26, 0.72], [0.3, 0.98], [0.2, 1.06]], segments: 18 } });
createModel({ type: 'tube', anchor: 'base', material: { color: 0x8a8f98, metalness: 0.7, roughness: 0.3 },
  geometry: { radius: 0.055, points: Array.from({ length: 26 }, (_, i) => [Math.cos(i * 0.52) * 0.42, 0.1 + i * 0.075, Math.sin(i * 0.52) * 0.42]) } });
```

**Монтажная пластина** и **конический переход со смещением**:

```js
createModel({ type: 'extrude', geometry: {
  points: [[-2, -1], [2, -1], [2, 1], [-2, 1]],
  holes: [
    [[-1.6, -0.4], [-0.8, -0.4], [-0.8, 0.4], [-1.6, 0.4]],
    [[0.8, -0.4], [1.6, -0.4], [1.6, 0.4], [0.8, 0.4]]
  ],
  depth: 0.2, bevel: 0.04
} });
createModel({ type: 'loft', geometry: {
  sections: [
    { z: 0, points: [[-1, -1], [1, -1], [1, 1], [-1, 1]] },
    { z: 1, points: [[-0.8, -0.75], [0.8, -0.75], [0.8, 0.75], [-0.8, 0.75]] },
    { z: 2, points: [[0, -0.4], [0.8, -0.4], [0.8, 0.4], [0, 0.4]] }
  ],
  caps: false
} });
```

**Персонаж с суставами** — см. пресет `character`: группы `arm`/`leg` стоят в
плечах/бёдрах, внутренние детали заданы относительно сустава; анимация шага —
поворот этих групп, копии `_mirror` качаются в противофазе.

## 8. Чек-лист качества

1. `anchor: 'base'` для всего, что стоит на земле/полу.
2. Палитра из 3–6 имён вместо литеральных цветов в каждой детали.
3. `bevel: 0.02…0.1` у заметных крупных box — силуэт без «бумажных» рёбер.
4. `segments` по дистанции: 6–10 для дальних/мелких, 12–20 для близких крупных; `lathe`/`torus`/`tube` — главные источники полигонов, держите `tubularSegments` ≤ 32 для фона.
5. Симметрия — `mirror`, ряды/кольца — `repeat`, а не копии вручную.
6. Имена у всего, что будете анимировать; суставы — вложенные `parts`.
7. `castShadow: false` для пламени, свечений, тонких квадов; `plane` уже `DoubleSide`.
8. Статичный мелкий реквизит одной модели — `merge: true` (один меш на группу совместимых деталей).
9. Перед сборкой — `validateModelRecipe`: ловит опечатки до траты кадров.
10. После удаления из сцены — `model.dispose()`.

## 9. Частые ошибки

| Ошибка | Сообщение валидатора/сборки |
|---|---|
| Опечатка в типе | `parts[N].type: неизвестный тип "…" (доступны: …)` |
| Имени нет в палитре | `parts[N].material: в materials нет палитры "…"` |
| `type`/`geometry` вместе с `parts` | `…: type недопустим вместе с parts` |
| `repeat` `line` без `step` | `parts[N].repeat.step: обязателен для mode "line"` |
| `lathe` с `x < 0` | `points[i].x: не может быть отрицательным` |
| `position`/`scale` не из трёх чисел | `…position: [x, y, z] из конечных чисел` |
| `color` при материале-экземпляре | `…: color не применяется к материалу-экземпляру` |
| Неизвестное поле рецепта | `parts[N]: неизвестное поле "…"` |

## 10. Производительность

- Копии `repeat`/`mirror` не дублируют геометрию и материал (clone делит ресурсы).
- `merge: true` объединяет только детали с одинаковым материалом, теневыми флагами
  и набором атрибутов: например, меш без UV не объединяется с текстурированным.
  Прозрачные и преломляющие детали остаются отдельными для сортировки; группы
  из одного меша не пересобираются. У объединённых деталей теряются исходные
  точки анимации; итоговый меш берёт имя первой детали.
- Для сотен одинаковых моделей в мире — не `createModel` в цикле, а одна
  геометрия (`create…Geometry` или merged-меш) + `scatterProps`/инстансинг.

`createModel` и `validateModelRecipe` применяют одни правила. До создания
геометрии отклоняются опечатки, пропущенные обязательные параметры (например,
`geometry.points` у `tube`) и превышение бюджета модели: 64 уровня деталей,
10 000 узлов и верхняя оценка в 500 000 треугольников. Узлы и треугольники
считаются после всех `repeat`/`mirror`, в том числе при `merge: true`.
Лимиты доступны в `createModelSchema().limits`, диапазоны детализации —
в `createModelSchema().types`. `model:inspect` выводит фактическое число
треугольников собранной модели, а не верхнюю оценку.

## 11. Компоненты сложных сборок

`components` — библиотека деталей на корне. `use` ссылается на определение;
компоненты могут включать другие компоненты. Это обычные детали с прежними
`parts`, материалами, трансформациями, `repeat` и `mirror`.

```js
const recipe = {
  materials: { stone: { color: 0x8899aa } },
  components: {
    column: { type: 'cylinder', geometry: { radius: 0.15, height: 2 }, material: 'stone' },
    arch: { parts: [
      { use: 'column', position: [1, 1, 0], mirror: 'x' },
      { type: 'box', geometry: { width: 2.4, height: 0.3, depth: 0.4 }, position: [0, 2.1, 0], material: 'stone' }
    ] }
  },
  parts: [{ use: 'arch', name: 'arcade', repeat: { count: 5, step: [0, 0, 2] } }]
};
const check = validateModelRecipe(recipe);
if (!check.ok) throw new Error(check.errors.join('\n'));
const arcade = createModel(recipe);
```

Поля экземпляра **заменяют** одноимённые поля определения целиком: `geometry`
и `parts` не сливаются, трансформации не складываются. Материалы берутся из общей
корневой палитры. При переопределении пресета `components` заменяет библиотеку
целиком; для точечной правки возьмите `getModelPreset('rover')`.

Валидатор проверяет также неиспользуемые определения. Неизвестные ссылки,
циклы и превышение лимита раскрытия (64 уровня / 10000 посещённых узлов)
отклоняются до создания GPU-ресурсов. Старые рецепты остаются рабочими.
Разные включения компонента создают независимые
узлы/геометрии; для разделения геометрии используйте `repeat`/`mirror`.

Пресет `rover` показывает цепочку wheel → axle → сборка, шесть колёс и отдельный
узел `head`. Он доступен в селекторе лаборатории общей сцены и в галерее моделей.
Дочерние имена повторяются внутри разных компонентов: ищите их от нужной группы,
например `model.getObjectByName('axle_1').getObjectByName('wheel')`.

## 12. Адресные правки

`id` — адрес детали в рецепте, `name` — имя узла в three.js. Задайте каждому
адресуемому узлу `id` из латинских букв, цифр, `_` и `-`. ID уникален среди
соседних деталей; перестановка или переименование узла не меняет его адрес.
Корень `use` получает собственный `id`, не ID определения компонента.

В `overrides` каждый ключ — путь из ID через `/`. На корне путь начинается с
деталей модели, у детали с `use` — с её дочерних деталей. Например, вариант
`rover` с более широкой колеёй и шинами:

```json
{
  "preset": "rover",
  "overrides": {
    "axle/wheel": { "position": [1.05, 0, 0] },
    "axle/wheel/tire": { "geometry": { "tube": 0.16 }, "material": "metal" }
  }
}
```

Можно переопределять `position`, `rotation`, `scale`, `geometry`, `material`
и `color`. `geometry` дополняет прежние параметры по ключам (например, радиус
шины из пресета сохранится); остальные поля заменяются целиком. Правки на
`use` действуют только на это включение и применяются раньше правок снаружи.
Рецепт и определения компонентов не меняются.

Пути адресуют исходные детали до `repeat` и `mirror`, поэтому пример меняет
все шесть колёс. Если одной копии нужны свои параметры, опишите её отдельным
`use` с собственным ID. Имя вроде `axle_1` не является путём к копии. Собранные
узлы и их копии хранят локальный ID в `userData.modelPartId`; `merge: true`
может убрать эти узлы, но не отменяет правки рецепта. Формат правок доступен
в `createModelSchema().override` (версия схемы 3).

## 13. Инспекция и предпросмотр из терминала

```sh
npm run model:inspect -- path/to/recipe.json
npm run model:inspect -- --preset rover
npm run model:inspect -- --unmerged path/to/recipe.json
```

Для рецептов инспектор собирает модель без браузера и возвращает JSON: `bounds`, число
мешей, треугольников, уникальных геометрий и материалов, имена и `tree`.
У узлов дерева есть `name` и `kind` (`model`, `group`, `mesh`); у мешей —
число треугольников. `recipePath` появляется, если у детали и всех её
родительских деталей заданы ID. У копий `repeat` и `mirror` разные имена,
но одинаковый `recipePath`: он нужен для `overrides`, не для выбора копии.
При `merge: true` дерево и статистика описывают собранную модель. Флаг
`--unmerged` отключает слияние для инспекции, не меняя файл рецепта.

Чтобы увидеть модель, установите Chromium Playwright (`npx playwright install chromium`),
затем запустите:

```sh
npm run model:preview -- --preset rover --out /tmp/rover-preview
npm run model:preview -- path/to/recipe.json --out /tmp/variant-preview
```

Команда автоматически запускает локальный предпросмотр на время рендера.
Она сохраняет четыре ортографических PNG 768×768: `iso.png`, `front.png`
(со стороны +Z), `side.png` (+X), `top.png` (+Y). Каждый ракурс кадрируется
по габаритам модели. Команда возвращает JSON с путями к PNG и перезаписывает
только эти четыре файла в выходном каталоге. При ошибке обе команды
возвращают код 1; файл рецепта не меняется.

## 14. Каталог моделей и компонентов

```sh
npm run model:catalog -- search rover
npm run model:catalog -- search "каменная башня"
npm run model:inspect -- --catalog rover@1
npm run model:preview -- --catalog rover-wide@1 --out /tmp/rover-wide
npm run model:preview -- --catalog component:rover-wheel@2 --out /tmp/wheel
npm run --silent model:catalog -- export rover-wide@1 > variant.json
```

`search` ищет по ID, названию, описанию и тегам без учёта регистра. Все
слова запроса должны встретиться; без запроса команда перечисляет каталог.
У каждой записи есть `ref` для CLI, `format` (`recipe`, `gltf` или `glb`)
и путь `preview` к PNG. `export` работает только с рецептами: он возвращает
самодостаточный JSON со всеми зависимостями, который можно менять и открывать
без каталога. Для готовой модели `search` возвращает `source.url` для
`createGLTFCache().load(url)` и `source.scene`, если указан индекс сцены.

Файл записи — `catalog/models/<id>@<версия>.json` или
`catalog/components/<id>@<версия>.json`; рядом лежит изометрический `<id>@<версия>.png`.
В записи обязательны `title`, `description` и `tags`. Для процедурной модели
`recipe` — обычный рецепт без `preset`; у компонента это одна деталь со
своей `materials` в записи. Поле `dependencies` сопоставляет локальный
псевдоним `use` и точную ссылку на компонент, например `{"wheel":"rover-wheel@1"}`.
Одинаковые псевдонимы и имена материалов в разных компонентах не конфликтуют.

Не переписывайте опубликованную запись: добавьте следующую целочисленную
версию. `rover@1` использует `rover-axle@1` → `rover-wheel@1`.
Чтобы заменить колёсный узел, `rover-axle@2` переключает `wheel` на
`rover-wheel@2`, а `rover-wide@1` выбирает эту ось и меняет колею через
`overrides`. Старый ровер остаётся на исходных версиях. Для новой записи
запустите `model:preview -- --catalog …` и положите `iso.png` рядом с JSON
под именем записи.

### Создание варианта из каталога

`model:catalog variant` берёт точную версию JSON-модели, применяет файл правок
и создаёт новую запись и её `iso`-превью. Готовые модели glTF/GLB не поддерживаются.
Например, сохраните в `rover-trail.json`:

```json
{
  "title": "Ровер для бездорожья",
  "dependencies": { "axle": "rover-axle@2" },
  "overrides": {
    "axle/wheel": { "position": [1.05, 0, 0] },
    "axle/shaft": { "geometry": { "height": 2.1 } }
  }
}
```

```sh
npm run model:catalog -- variant rover@1 rover-trail@1 rover-trail.json
npm run model:inspect -- --unmerged --catalog rover-trail@1
npm run model:preview -- --catalog rover-trail@1 --out /tmp/rover-trail
```

`dependencies` заменяет только объявленные в исходной модели псевдонимы
компонентов и требует точных версий. Здесь `rover-axle@2` сама фиксирует
`rover-wheel@2`. `overrides` дополняет исходные правки по путям ID: указанные
поля заменяются, а параметры `geometry` дополняются по ключам. Можно также
указать `title`, `description` и `tags`; по умолчанию заголовок берётся из
новой ссылки, описание и теги — из исходника.

Команда проверяет зависимости, пути и рецепт и рендерит PNG в Chromium
Playwright до публикации. Исходная версия не меняется. Если JSON или PNG
варианта уже существует, команда отказывается его перезаписывать.

### Готовые модели glTF/GLB

```sh
npm run model:catalog -- search gltf маяк
npm run model:inspect -- --catalog field-beacon@1
npm run model:preview -- --catalog field-beacon@1 --out /tmp/field-beacon
```

Для готовой модели вместо `recipe` запишите `"gltf": {"file":"beacon.gltf","scene":1}`.
Положите файл и все буферы и текстуры в `catalog/models/<id>@<версия>/`, сохраняя
их относительные пути. `file` — локальный путь к `.gltf` или `.glb` внутри этой
папки; в сегментах допустимы латинские буквы, цифры, `.`, `_` и `-`. Для glTF
с внешними ресурсами инструменты загружают только файлы из пакета этой версии.
Без `scene` используется сцена по умолчанию из файла; индексы начинаются с 0.
Новая версия получает отдельную папку, даже если изменился только буфер.

Для обеих команд нужен Chromium Playwright. Инспекция показывает дерево и мировые
габариты выбранной сцены, статистику геометрии и список клипов с длительностью
в секундах. Превью показывает исходную позу. Готовая модель не имеет `recipePath`
и не поддерживает `--unmerged`, `overrides` или использование в качестве `component:`.

### Prefab: игровой объект из каталога

Prefab не копирует модель. Создайте `catalog/prefabs/<id>@<версия>.json` с
`title`, `description`, `tags`, точным `model: "id@версия"` и объектом `prefab`.
Ссылка ведёт на запись из `catalog/models/` (рецепт либо glTF/GLB).
Превью берётся у модели; менять файлы опубликованной модели не нужно.
Пример: [полевой маяк с LOD](../catalog/prefabs/field-beacon@2.json).

| Поле `prefab` | Формат |
|---|---|
| `sockets` | `имя: { position?, rotation? }`. |
| `colliders` | `имя: { shape: "aabb", halfExtents, position? }` или `имя: { shape: "sphere", radius, position? }`. У обоих форм опциональны `sensor`, `collisionGroup` и `collisionMask`. |
| `animations` | Только для glTF: `состояние: { clip, loop?, speed? }`, как в `createAnimator`. Состояния не запускаются автоматически. |
| `lod` | Дальние уровни: `[{ distance, hysteresis?, model }]`. `model` — точная ссылка `"id@версия"` либо объект `{ kind: "recipe", recipe }`. |

Все положения и размеры заданы в координатах корня prefab, не в координатах
отдельного меша. Неуказанные позиции и углы равны нулю; углы — Euler XYZ в
радианах. Имена начинаются с латинской буквы или цифры и могут содержать
`_` и `-`.

```sh
npm run model:catalog -- search prefab lod
npm run model:inspect -- --catalog prefab:field-beacon@2
npm run model:preview -- --catalog prefab:field-beacon@2 --out /tmp/field-beacon
npm run --silent model:catalog -- export-prefab field-beacon@2 > field-beacon.prefab.json
```

Инспекция показывает крепления, коллайдеры и состояния, проверяя клипы
основной сцены glTF. В `lod` отчёта — габариты, дерево и число треугольников
дальних уровней. Превью показывает только основной уровень в исходной позе.
Экспорт разворачивает зависимости рецептов и заменяет ссылки LOD на источники
`{ kind: "recipe", recipe }` или `{ kind: "gltf", url, scene? }`. При публикации
раздавайте glTF по экспортированным URL `/catalog/models/…` либо замените URL.

Основная модель — уровень `0`. Дистанции следующих уровней конечны, положительны
и строго возрастают. При удалении уровень включается на `distance`; при
приближении остаётся активным до дистанции меньше `distance × (1 − hysteresis)`.
Эта граница должна быть выше предыдущего порога; `hysteresis` по умолчанию `0`.
Используйте общее начало координат и масштаб у всех уровней, чтобы модель не
смещалась при переключении. Уровни загружаются при создании prefab, а не по
дистанции. Дальние уровни статичны; сокеты и физика не переключаются.

```js
const input = await (await fetch('./field-beacon.prefab.json')).json();
const [a, b] = await Promise.all([
  TF.createModelPrefab(input, { parent: scene, physics }),
  TF.createModelPrefab(input, { parent: scene, physics, position: [8, 0, 0] })
]);
a.sockets.top.add(sign);
a.animator.play('signal');
// В цикле: a.animator.update(dt); затем a.updateLOD(camera); b.updateLOD(camera).
// Вызывайте updateLOD до рендера, один раз с основной камерой.
// После перемещения a.root или его родителя: a.syncColliders() до шага физики.
// При удалении: a.dispose(); b.dispose();
```

У экземпляров независимые корни, точки крепления, тела и анимация. Общие
ресурсы glTF освобождаются после последнего экземпляра. Подробности:
[контракт prefab](API.md#createmodelprefabinput-options).

### Батч статических копий

Для повторяющегося декора передайте один дескриптор prefab и массив поз в
`createModelPrefabBatch`. Батч разделяет геометрию и материалы между копиями
и выбирает LOD для каждой позы. Это отдельный визуальный API: сокеты, коллайдеры
и анимация остаются задачей `createModelPrefab`. Батч отклоняет prefab с
именованными состояниями анимации, а также skin, morph, прозрачные материалы
и меши со сдвиговым (`shear`) или вырожденным трансформом.

```js
// Статичные копии маяка: оставляем геометрию и LOD, не запускаем Signal.
const { animations, ...staticPrefab } = input.prefab;
const beacons = await TF.createModelPrefabBatch({ ...input, prefab: staticPrefab }, {
  parent: scene,
  placements: [
    { position: [0, 0, 0] },
    { position: [8, 0, -4], rotation: [0, Math.PI / 4, 0], scale: 0.8 }
  ]
});
// Перед всеми проходами кадра: beacons.updateLOD(camera).
// При удалении: beacons.dispose().
```

Для большого мира делите копии на батчи по пространственным чанкам: отсечение
работает по общим границам каждого меша батча, не по отдельным копиям. Буферы
уровня выделяются при первом использовании уровня; батч хранит все модели LOD
до `dispose()`.

### Бюджет визуальной анимации

Один бюджет на сцену даёт жёсткий лимит выборок поз за кадр. Дальним видимым
персонажам можно увеличить `minInterval`, а для статического LOD отключить
выборки. При возврате анимация догонит прошедшее время одним обновлением.
Приоритет даёт фору, но не исключает остальные записи из очереди.

```js
const budget = TF.createAnimationBudget({ maxUpdatesPerFrame: 12 });
const registration = budget.add(a.animator, { priority: 0.1, minInterval: 1 / 30 });
const updateModelLOD = {
  update() { registration.configure({ enabled: a.updateLOD(camera) === 0 }); }
};
engine.addSystem(updateModelLOD, 10); // после перемещения камеры, перед бюджетом
engine.addSystem(budget, 11);
```

Для зарегистрированного контроллера не вызывайте `animator.update(dt)` сами.
`play()` и `stop()` по-прежнему применяются сразу. Смена клипа или `restart`
начинаются с последней рассчитанной позы и не наследуют её пропущенное время.
`a.dispose()` автоматически снимает его регистрацию; при закрытии сцены
снимите обе системы с `Engine` и вызовите `budget.dispose()`.

## 15. Импорт glTF и GLB

Для готовых файлов используйте `createGLTFCache`, а для процедурных JSON-рецептов —
`createModel`. Готовый меш можно добавить в ту же сцену или группу; он не становится
новым типом `geometry` в рецепте.

В браузере без сборщика добавьте в существующую import map запись
`"three/addons/": "/node_modules/three/examples/jsm/"` (либо тот же CDN и версию,
что у `three`). `.gltf` может ссылаться на соседние `.bin` и текстуры: оставьте
их по исходным относительным путям и раздавайте по HTTP(S). Удалённому серверу
нужны CORS-заголовки. `.glb` обычно хранит данные в одном файле.

```js
import { createGLTFCache } from 'threeforge';

const cache = createGLTFCache(); // один кэш на приложение
const asset = await cache.load('/assets/robot.glb');
let robot;
try {
  robot = asset.instantiate();
} finally {
  asset.dispose(); // экземпляр сохраняет собственную ссылку
}
scene.add(robot.scene);
const animator = robot.createAnimator({
  idle: { clip: 'Idle' },
  walk: { clip: 'Walk' },
  wave: { clip: 'Wave', loop: 'once' },
});
animator.play('idle');
engine.addSystem(animator); // либо вызывайте animator.update(dt) сами, в секундах
// При смене игрового состояния:
animator.play('walk', { fade: 0.25 });
// Позднее:
engine.removeSystem(animator);
robot.dispose(); // освобождает и animator
```

Для другого положения вызовите `instantiate()` снова до `asset.dispose()` или
возьмите новую ссылку через `cache.load()`; пока жив первый экземпляр, повторной
загрузки не будет. Геометрии, материалы, текстуры и клипы общие. Для изменения
материала одной копии назначьте ей свой `material.clone()` и освободите его
самостоятельно. Чтобы модель отбрасывала тень, включите `castShadow` у нужных
мешей. Если модель исчезает на границе кадра или области тени из-за статических
границ меша, задайте границы с запасом на анимацию или отключите для него
`frustumCulled`.
[Полный контракт →](API.md#creategltfcacheoptions)

### Сжатие геометрии Meshopt

Для GLB с `EXT_meshopt_compression` заведите отдельный кэш. В three r186 уже
есть декодер со встроенным WebAssembly. Он загружается при первом `load()`
этого кэша, а не при импорте движка. `configureLoader` действует на весь
кэш: для обычных моделей используйте `createGLTFCache()` без настройки.

```js
import { createGLTFCache } from 'threeforge';

const compressed = createGLTFCache({
  async configureLoader(loader) {
    const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js');
    await MeshoptDecoder.ready;
    loader.setMeshoptDecoder(MeshoptDecoder);
  }
});
const asset = await compressed.load('/assets/tree.meshopt.glb');
const tree = asset.instantiate();
asset.dispose();
scene.add(tree.scene);
// При выгрузке:
tree.dispose();
```

Если расширение обязательно и исходных данных в GLB нет, без декодера
`load()` отклонит промис с ошибкой `setMeshoptDecoder`. Расширение файла
остаётся `.glb`; выбирайте кэш по известному формату ассета. Повторный
`load()` до освобождения последнего экземпляра использует общие ресурсы.
После выгрузки GLB запрашивается заново, но декодер остаётся готовым.

**Когда сжимать.** Для одной `northern-pine@1` из «Последнего сигнала»
оставляйте исходный GLB: он занимает 16 276 байт, меньше одного модуля
декодера. Для набора разных моделей сравните суммарную экономию с размером
декодера и задержкой первого кадра. Копии одной модели в кэше эту экономию
не увеличивают. Сжатие передачи не уменьшает число треугольников и размер
распакованных атрибутов на GPU.

**Как измерить.** После `npm ci` и `npx playwright install chromium` запустите
`npm run test:gltf:webgl`. Проверка сжимает в памяти позиции, нормали и цвета
вершин сосны без квантования и без запасной копии. Опубликованный каталог
не меняется. В Chromium со SwiftShader сравниваются данные атрибутов и кадр
128×128, проверяются ошибка без декодера, число запросов и освобождение
геометрии и материала после последней ссылки.

В конце — JSON с конфигурацией, пятью парными замерами в чередующемся
порядке и медианами. `glbBytes` — размер файла без HTTP-сжатия;
`meshopt.coldBytes` включает и `decoderBytes`. `firstFrameMs` — от `load()`
в новом документе до чтения готового кадра из WebGL. Движок и рендерер
уже созданы; загрузка GLTFLoader, а для Meshopt ещё импорт декодера и
подготовка WebAssembly (`decoderMs`), **входят** в это время. `reloadMs` —
повтор после полного освобождения экземпляров в том же документе.
Оба GLB отдаёт локальный обработчик Playwright: это сравнение вариантов
на одной машине, не прогноз задержки в сети или на аппаратном GPU.
