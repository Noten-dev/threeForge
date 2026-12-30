# Частицы, эффекты и окружение

[API](API.md#effectbatch) · [Эмиссия на стенде](../examples/space-benchmark/fleet.js) · [Окружение](../examples/space-benchmark/environment.js)

## Выбор представления

| Задача | Механизм | Бюджет |
|---|---|---|
| Мелкие симметричные частицы | ParticleField с mode=points | Одна вершина на частицу, ограничение размера зависит от драйвера |
| Крупные вращающиеся спрайты, полосы | Обычные режимы sprite и streak | По два треугольника, учитывайте площадь прозрачных слоёв |
| Траектории, которые рассчитывает CPU | ParticleSystem | capacity, счётчики live и droppedTotal |
| Лучи, вспышки, оболочки, фрагменты | EffectBatch | Пул capacity и до трёх вызовов отрисовки на пакет |
| Фон и рассеяние на краю сферы | createStarfield и createAtmosphereMaterial | Два прохода фона и по одной оболочке на тело |
| Преломление экрана | PostPipeline.setDistortion | Одна область в финальном проходе |

```js
import * as T from 'three';
import * as TF from './threeForge.js';

const sky = TF.createStarfield({count: 18000, seed: 4, nebula: .75});
scene.add(sky);
const fx = new TF.EffectBatch({parent: scene, capacity: 1024, seed: 7});
const particles = new TF.ParticleManager({scene, camera, quality: 'high'});
const field = particles.createField({mode: 'points', capacity: 20000,
  box: [180, 130, 180], size: [.04, .1], fall: 0, additive: true});
field.setIntensity(1).setBudget(5000);
const from = new T.Vector3(-3, 0, 0);
const to = new T.Vector3(3, 0, 0);

function onContact() {
  fx.impact(to, {count: 6, size: 2}).shield(to, {size: 3, life: .8});
  fx.shockwave(to, {size: 5, color: 0x7ccfff});
}
function beforeRender(dt) {
  fx.beam(from, to, {size: .08, life: 0}).glow(from, {size: .65});
  particles.update(dt);
  fx.update(dt);
}
function release() {
  particles.dispose();
  fx.dispose();
  sky.dispose();
}
```

Координаты эффектов копируются в момент вызова. Передавайте точки в системе root.
Для плавного следа используйте `trail(previous,current,{life:.3})`. Сбрасывайте
previous при телепорте. Размер — радиус или полуширина, длительность — секунды.
Вспышка flash, разлёт debris и кольцо shockwave составляют explosion. Метод impact
объединяет короткую вспышку с несколькими фрагментами. Эффекты можно сочетать с
анимацией эмиссии самого материала. Аддитивное свечение не освещает соседние меши.

Вызывайте update один раз за визуальный кадр после эмиссии. Новые записи видны
хотя бы один кадр. life=0 освобождает слот после записи в буфер, поэтому getStats().visible
может превышать active. При достижении предела новые записи отбрасываются.
Передавайте нулевую дельту на паузе. Прекратите повторную эмиссию длительных эффектов
при остановке времени. Ограничивайте разовые залпы на стороне сценария.

## Материалы и постобработка

Для атмосферы добавьте к телу копию сферы с радиусом около 1,04 от радиуса поверхности.
Передайте в createAtmosphereMaterial цвет и lightDirection в мировых координатах.
Обновляйте `material.uniforms.uLight.value` при перемещении источника. Это визуальная
аппроксимация рассеяния. Рельеф, освещённая поверхность, облака и ночные огни в
демо вычисляются отдельным материалом приложения.

```js
const p = rig.project(center);
post.setDistortion();
if (p.z > -1 && p.z < 1 && age < 1) {
  post.setDistortion(p.x/rig.width, 1-p.y/rig.height, .1*age, .003*(1-age));
}
post.render();
```

Центр задаётся в UV от нижнего левого угла, сила и радиус — в долях высоты.
Отрицательная сила меняет направление. Повторный вызов заменяет предыдущую область.
Без AA и цветокоррекции искажение может включить дополнительный проход. Нейтральная
настройка сохраняет исходный путь. При подключённом post.attach(engine) ручной
post.render не нужен. Для ярких границ включайте bloom и проверяйте результат
в HDR и без него.

Для оценки используйте фиксированный seed и переключайте отдельно поле, эффекты
и постобработку. На мелких фрагментах затраты подачи вершин могут преобладать
над заполнением пикселей. points теряет ориентацию текстуры и подрезается границами
WebGL по центру точки. Оставляйте sprite для крупных хлопьев и управляемого вращения.
Старые проекты сохраняют режим sprite. При прямой сборке материала для THREE.Points
используйте mode=gpu-points и передавайте актуальную высоту viewport в uViewportHeight.
