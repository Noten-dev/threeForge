# Большие миры и камера 2.5D

[API](API.md#большие-миры-и-симуляция) · [Симуляция](SIMULATION.md) · [Стенд](../examples/space-benchmark/README.md)

## Разделение координат

Храните состояние в глобальных координатах JS Number. Для отрисовки выбирайте точку
отсчёта рядом с наблюдателем. При величине порядка 10⁹ даже десятки единиц могут
потеряться при переходе в Float32. Сначала вычтите начало, затем записывайте данные
в атрибуты. Перенос родительской группы после заполнения instanceMatrix не вернёт
уже потерянную дробную часть.

Пример ниже работает с обычной сценой three, импортами `T` и `TF`, перспективной
камерой и canvas без CSS-трансформации. Плоскость движения глобально имеет Y=0.

```js
const origin = new TF.FloatingOrigin({cellSize: 1024});
const focus = new T.Vector3(1e9 + .25, 0, -1e9);
const rig = new TF.PlanarCamera({camera, distance: 80, elevation: .8,
  width: canvas.clientWidth, height: canvas.clientHeight});
const local = new T.Vector3();

function aim(dt) {
  if (origin.update(focus)) {
    // Одинаковая поправка к текущей позе и цели исключает ложный пролёт.
    rig.target.sub(origin.delta);
    rig.goal.sub(origin.delta);
    // Пересчитайте обычные меши, источники, линии, следы и локальные коллайдеры.
  }
  rig.moveTo(origin.toLocal(focus, local)).update(dt);
}
origin.update(focus);
rig.moveTo(origin.toLocal(focus), 80, true);

function destination(event) {
  const box = canvas.getBoundingClientRect();
  const hit = rig.unproject(event.clientX - box.left, event.clientY - box.top, -origin.offset.y);
  return hit && origin.toWorld(hit);
}
```

Сдвиг происходит при выходе из ячейки по любой оси. `origin.delta` действует только
для текущего вызова. Если используете `rig.follow(target)`, пересчитывайте локальную
цель перед `rig.update(dt)` и не вызывайте одновременно `moveTo`. Оба режима
проекции сохраняют масштаб в центре. Ракурс, близкий к горизонту, даёт длинные
лучи по краям. Обрабатывайте промах `unproject` и задавайте разумные near и far.
Для HUD проверяйте границы экрана и z в NDC. Для WebGL по умолчанию это [−1, 1].
Авторитетными остаются глобальные координаты. При порядках выше точности Number
разделите адрес на целочисленный сектор и локальную позицию.

## Области и инстансы

```js
const material = new T.MeshStandardMaterial();
const fine = new T.IcosahedronGeometry(1, 2);
const coarse = new T.IcosahedronGeometry(1, 0);
const objects = new TF.InstancedLOD({parent: scene, pageSize: 1024, levels: [
  {geometry: fine, material, minPixels: 16}, {geometry: coarse, material}
]});
const regions = new TF.RegionStreamer({
  size: 128, radius: 2, budget: 3,
  load(x, z) {
    const random = TF.createPRNG(Math.imul(x, 73856093) ^ Math.imul(z, 19349663));
    const m = new T.Matrix4();
    return Array.from({length: 80}, () => objects.add(
      m.makeTranslation((x + random()) * 128, 0, (z + random()) * 128)));
  },
  unload(handles) { for (const handle of handles) objects.remove(handle); }
});

function draw(dt) {
  aim(dt);
  regions.update(focus);
  objects.update(rig.camera, renderer.domElement.height, origin.offset);
  renderer.render(scene, rig.camera);
}

function release() {
  regions.dispose();
  objects.dispose();
  for (const resource of [fine, coarse, material]) resource.dispose();
}
```

В диапазоне 5×5 максимум 25 активных регионов. При телепорте устаревшие задачи
отбрасываются, сначала выгружаются ненужные ячейки. Бюджет ограничивает число
операций за вызов. Дорогую генерацию дробите или запускайте в Worker. Для сетевой
загрузки возвращайте из load синхронный контейнер с AbortController и флагом
актуальности. При выгрузке отменяйте запрос и игнорируйте запоздалый результат.
Для рельефа уже есть специализированный TerrainStreamer с собственной очередью.

## Что определяет стоимость кадра

- Для группы, целиком попадающей в кадр, достаточно InstancedBatcher. Он выгружает
  изменённые диапазоны атрибутов. Разбивка на пространственные страницы полезна,
  когда целые области скрыты. Проверяйте стоимость лишних вызовов.
- InstancedLOD отбирает сферы объектов, меняет страницы при смене уровня и
  сохраняет связь с handle при уплотнении. Меняйте матрицы только через setMatrix
  и цвета через setColor. Не сохраняйте instanceId между кадрами. Стабильная
  камера, статичный parent и неизменные объекты дают повторное использование результата.
  Движущаяся камера требует линейного обхода загруженных объектов. Используйте
  RegionStreamer для ограничения рабочего множества.
- minPixels измеряет приближённый диаметр охватывающей сферы в пикселях буфера.
  Для перспективы учитывается глубина по оси камеры. Для орто используется высота
  окна. Между уровнями нет плавного перехода. Для отдельных крупных моделей с
  гистерезисом и плавной сменой подходит LODGroup. Не применяйте сдвиговую
  деформацию матрицы к сферам отсечения.
- CullBVH и SceneCuller предназначены для самостоятельных объектов. Перестраивайте
  статический индекс при изменении границ. SpatialHashGrid даёт кандидатов для
  столкновений. Для больших или небезопасных индексов выполняется консервативный
  поиск. PhysicsWorld поддерживает сферы и AABB с дискретным шагом. При быстрых
  перемещениях проверяйте весь отрезок движения и учитывайте радиус тела.
- Проверяйте счётчики на одном renderer после нескольких выгрузок. Вызывайте dispose
  у каждого владельца. Снятие объекта со сцены оставляет геометрию, текстуры и
  материалы у создавшего их кода. Контрольный счётчик текстур может включать общий
  LUT освещения, созданный самим three.
- Результат отбора зависит от одной камеры. Повторите update для видовых окон с
  другим frustum. Для теней и отражений учтите объекты за границей основной камеры.
  Сравнивайте culling и lod по отдельности с фиксированным размером буфера и seed.

## Переход с прежнего API

Существующие программы могут продолжать использовать InstancedBatcher и LODGroup.
Изменение затрагивает `LODGroup({metric:'screen'})` с zoom и орто. Проверьте прежние
пороги, если компенсировали zoom вручную. Уровни сортируются по убыванию доли
высоты кадра. Первый уровень обычно имеет threshold=1, переход на следующий
уровень задаёт его собственный порог. При переходе на InstancedLOD указывайте
порог **на более детальном уровне** в физических пикселях. Например, для высоты
1080 и границы 0,1 начните с minPixels=108. Дистанционные пороги не изменились.
