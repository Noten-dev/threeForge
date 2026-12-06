import * as THREE from 'three';
import { createModel } from 'threeforge';

// Детерминированная композиция: повторный запуск сохраняет расположение сада.
let seed = 8217;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.12;
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0xb9cbd0); scene.fog = new THREE.Fog(0xb9cbd0, 80, 235);
const camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, .1, 400); camera.rotation.order = 'YXZ';
scene.add(new THREE.HemisphereLight(0xe6f4f3, 0x48594c, 2.0));
const sun = new THREE.DirectionalLight(0xfff6d9, 2.6); sun.position.set(-45, 80, 25); scene.add(sun);
const mats = {
 concrete:new THREE.MeshStandardMaterial({color:0x66746f,roughness:1}),
 dark:new THREE.MeshStandardMaterial({color:0x303c3c,roughness:1}),
 glass:new THREE.MeshStandardMaterial({color:0x435854,roughness:.55,metalness:.2}),
 grass:new THREE.MeshStandardMaterial({color:0x8bab55,roughness:1}),
 path:new THREE.MeshStandardMaterial({color:0x949b82,roughness:1}),
 metal:new THREE.MeshStandardMaterial({color:0x59655e,roughness:.75,metalness:.5}),
 water:new THREE.MeshStandardMaterial({color:0xb7dce0,transparent:true,opacity:.67,roughness:.2,metalness:.1,side:THREE.DoubleSide})
};
const boxGeo = new THREE.BoxGeometry(1,1,1);
function box(x,y,z,w,h,d,mat) {const m=new THREE.Mesh(boxGeo,mat);m.position.set(x,y,z);m.scale.set(w,h,d);scene.add(m);return m;}
const roofs=[{x:0,z:0,w:42,d:34},{x:58,z:0,w:40,d:34},{x:116,z:0,w:40,d:34}];
function building(x,z,w,d,top=0,height=100, garden=false){
 box(x,top-height/2,z,w,height,d,mats.dark);
 // Повторяющиеся горизонтальные плиты и вертикальные стойки читаются сквозь дымку.
 for(let y=top-2;y>top-height;y-=3.4){box(x,y,z+d/2+.03,w,.22,.16,mats.concrete);box(x,y,z-d/2-.03,w,.22,.16,mats.concrete);box(x+w/2+.03,y,z,.16,.22,d,mats.concrete);box(x-w/2-.03,y,z,.16,.22,d,mats.concrete);}
 for(let dx=-w/2+2;dx<w/2;dx+=4){box(x+dx,top-height/2,z+d/2+.06,.22,height,.12,mats.concrete);box(x+dx,top-height/2,z-d/2-.06,.22,height,.12,mats.concrete);}
 for(let dz=-d/2+2;dz<d/2;dz+=4){box(x+w/2+.06,top-height/2,z+dz,.12,height,.22,mats.concrete);box(x-w/2-.06,top-height/2,z+dz,.12,height,.22,mats.concrete);}
 if(garden){box(x,top-.3,z,w,.6,d,mats.concrete);box(x,top+.02,z,w-.5,.08,d-.5,mats.grass);box(x,top+.075,z,w, .06,3.8,mats.path);}
}
roofs.forEach(r=>building(r.x,r.z,r.w,r.d,0,105,true));
for(const [x,z,w,d,t] of [[-55,-65,38,42,32],[4,-75,37,43,48],[65,-75,43,37,27],[125,-68,42,38,53],[172,-40,42,43,19],[-60,55,40,45,25],[30,67,45,40,38],[98,70,35,40,23],[170,55,50,45,43]]) building(x,z,w,d,t,150);
// Переходы объединены с поверхностью крыш, их границы участвуют в ограничении движения.
for(const x of [29.5,87]) {box(x,-.15,0,19,.3,4.2,mats.metal); for(const z of [-2,2]){box(x,1,z,19,.08,.08,mats.metal);for(let i=-8;i<=8;i+=2)box(x+i,.5,z,.08,1,.08,mats.metal);}for(let i=-9;i<=9;i+=.7)box(x+i,.02,0,.07,.04,4,mats.path);}
// Составные модели движка; копии делят геометрию и материалы.
const prototypes={};
for(const type of ['tree','bush','rock','grass','flower']) {try {prototypes[type]=createModel({type,anchor:'base'});} catch(e){console.warn(type,e);}}
function plant(type,x,z,s=1){const base=prototypes[type];if(!base)return;const obj=base.clone();obj.position.set(x,.08,z);obj.scale.setScalar(s);obj.rotation.y=rand()*Math.PI*2;scene.add(obj);}
for(const r of roofs){
 for(let i=0;i<170;i++){const x=r.x+(rand()-.5)*(r.w-3),z=(rand()-.5)*(r.d-3);if(Math.abs(z)<3)continue;const v=rand();plant(v<.035?'tree':v<.14?'bush':v<.23?'rock':v<.33?'flower':'grass',x,z,v<.035?1.7+rand():.6+rand()*.8);}
 // Бордюры, технические ящики и вентиляция.
 for(let i=0;i<9;i++)box(r.x-16+i*4,.18,-14,.12,.32,2,mats.concrete);
 box(r.x+12,.8,-10,3,1.6,2,mats.concrete);box(r.x+12,1.65,-10,3.1,.12,2.1,mats.metal);
 for(let i=0;i<5;i++)box(r.x+10.9+i*.55,1.73,-10,.06,.05,1.7,mats.dark);
}
// Садовый пруд и поток, падающий за край средней башни.
box(58,.11,9,9,.12,8,mats.concrete);box(58,.19,9,8.6,.05,7.6,mats.water);
box(58,.16,14.1,2,.08,5,mats.water);
const waterfall=box(58,-35,17.1,2.2,70,.12,mats.water);
for(let i=0;i<12;i++){const stripe=box(57.05+i*.17,-35,17.2,.025+rand()*.05,70,.02,new THREE.MeshBasicMaterial({color:0xe9ffff,transparent:true,opacity:.25}));stripe.userData.phase=rand()*10;}
// Облака из полупрозрачных слоёв скрывают основания зданий.
const cloudMat=new THREE.MeshBasicMaterial({color:0xe7f0ef,transparent:true,opacity:.12,depthWrite:false,side:THREE.DoubleSide});
const cloudGeo=new THREE.CircleGeometry(1,24);
for(let i=0;i<160;i++){const c=new THREE.Mesh(cloudGeo,cloudMat);c.rotation.x=-Math.PI/2;c.position.set((rand()-.25)*300,-48-rand()*24,(rand()-.5)*260);c.scale.set(12+rand()*30,8+rand()*24,1);scene.add(c);}
const keys=new Set(), intro=document.querySelector('#intro');let yaw=-Math.PI/2,pitch=-.05;
const spawn=()=>{camera.position.set(-13,1.7,0);yaw=-Math.PI/2;pitch=-.05;};spawn();
intro.addEventListener('click',()=>renderer.domElement.requestPointerLock());
document.addEventListener('pointerlockchange',()=>{intro.style.display=document.pointerLockElement===renderer.domElement?'none':'grid';keys.clear();});
document.addEventListener('mousemove',e=>{if(document.pointerLockElement!==renderer.domElement)return;yaw-=e.movementX*.002;pitch=THREE.MathUtils.clamp(pitch-e.movementY*.002,-1.4,1.4);});
addEventListener('keydown',e=>{keys.add(e.code);if(e.code==='KeyR')spawn();});addEventListener('keyup',e=>keys.delete(e.code));
function walkable(x,z){return roofs.some(r=>Math.abs(x-r.x)<r.w/2-.35&&Math.abs(z-r.z)<r.d/2-.35)||([29.5,87].some(b=>Math.abs(x-b)<9.8&&Math.abs(z)<1.7));}
let last=performance.now();function frame(now){requestAnimationFrame(frame);const dt=Math.min((now-last)/1000,.05);last=now;camera.rotation.set(pitch,yaw,0);if(document.pointerLockElement===renderer.domElement){let f=(keys.has('KeyW')?1:0)-(keys.has('KeyS')?1:0),s=(keys.has('KeyD')?1:0)-(keys.has('KeyA')?1:0);const len=Math.hypot(f,s)||1;f/=len;s/=len;const speed=(keys.has('ShiftLeft')?9:5)*dt;const dx=(-Math.sin(yaw)*f+Math.cos(yaw)*s)*speed,dz=(-Math.cos(yaw)*f-Math.sin(yaw)*s)*speed;if(walkable(camera.position.x+dx,camera.position.z))camera.position.x+=dx;if(walkable(camera.position.x,camera.position.z+dz))camera.position.z+=dz;}waterfall.material.opacity=.58+Math.sin(now*.001)*.08;renderer.render(scene,camera);}requestAnimationFrame(frame);
addEventListener('resize',()=>{camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);});
