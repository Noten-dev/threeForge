import * as T from 'three';
import * as TF from '../../src/threeForge.js';

// Общий объёмный шум для литосферы, облаков и короны. Два отсчёта на октаву.
const noise = `
	uniform sampler2D field;
	uniform float seconds;
	float sample3(vec3 p) {
		vec3 i = floor(p), f = fract(p);
		f = f*f*(3.-2.*f);
		vec2 uv = (i.xy + f.xy + i.z * vec2(37.,17.) + .5)/256.;
		return mix(texture2D(field,uv).r, texture2D(field,uv+vec2(37.,17.)/256.).r, f.z);
	}
	float fbm(vec3 p) {
		float sum = 0., a = .53;
		for (int i=0;i<6;i++) {
			sum += a*sample3(p);
			p = p.yzx*2.08+13.4;
			a *= .48;
		}
		return sum;
	}
`;
const vertexShader = `
	varying vec3 localPos, normalV, eye;
	void main() {
		localPos = position;
		vec4 v = modelViewMatrix * vec4(position,1.);
		normalV = normalMatrix * normal;
		eye = isOrthographic ? vec3(0,0,1) : -v.xyz;
		gl_Position = projectionMatrix * v;
	}
`;
// Один профиль плотности для колец и их тени. Узкие полосы усредняются на общем плане.
const ringProfile = `
	float density(float r) {
		float w = fwidth(r);
		float stripes = (.09*sin(143.*r)+.06*sin(367.*r))*(1.-smoothstep(.003,.018,w));
		float dust = .44+.21*sin(15.*r)+.13*sin(42.*r)+stripes;
		float gap = smoothstep(.016,.043,abs(r-1.91));
		return dust * gap * smoothstep(1.29,1.42,r) * (1.-smoothstep(2.07,2.25,r));
	}
`;
const surface = noise + ringProfile + `
	varying vec3 localPos, normalV, eye;
	uniform vec3 lightDir, sea, land, air;
	uniform float seed, bands, sunElevation;
	void main() {
		vec3 n = normalize(normalV), v = normalize(eye);
		vec3 l = mat3(viewMatrix)*lightDir;
		float day = dot(n,l);
		float facing = clamp(dot(n,v),0.,1.);
		vec3 p = normalize(localPos);
		vec3 q = p*3.1+seed;
		float height = fbm(q+fbm(q*2.2)*.5);
		float terrain = smoothstep(.49,.53,height);
		float detail = fbm(q*16.);
		vec3 ocean = sea*(.25+smoothstep(.2,.52,height));
		vec3 continents = land*(.25+detail) + vec3(.38,.31,.16)*smoothstep(.26,.65,detail);
		vec3 albedo = mix(ocean, continents, terrain);
		float spec = pow(max(dot(reflect(-l,n),v),0.),56.)*(1.-terrain);
		float latitude = abs(p.y);
		albedo = mix(albedo,vec3(.8,.92,1.),smoothstep(.92,1.05,latitude+.19*detail));
		float storms = fbm(q*1.6+vec3(.013*seconds,.13*height,0.)+detail*.32);
		float cloud = smoothstep(.50,.73,storms+.09*(detail-.5));
		float shadow = 1.;
		if (bands>0.) {
			float line = p.y+.035*storms+.024*height;
			float f = fbm(vec3(line*52.,seed,p.z));
			albedo = mix(sea,land,smoothstep(.22,.74,f+.12*sin(40.*line)));
			cloud *= .33;
			spec *= .05;
			// Пересечение луча к звезде с плоскостью экватора в радиусах планеты.
			float t = -p.y/(abs(sunElevation)>.001 ? sunElevation : .001);
			float radius = length(n+l*t);
			shadow -= step(0.,t)*density(radius);
		}
		albedo = mix(albedo,vec3(1.,.98,.97),cloud);
		vec3 lit = albedo*(vec3(.012,.021,.047)+vec3(1.35,1.2,1.07)*max(day,0.)*shadow);
		lit += (.75*spec+pow(1.-facing,3.)*air*1.85)*smoothstep(-.36,.52,day)*shadow;
		lit += air*(.024+.11*max(day,0.))*pow(1.-facing,1.9);
		float hubs = smoothstep(.51,.6,detail)*terrain*(1.-smoothstep(.54,.65,height));
		float lamps = smoothstep(.62,.85,sample3(q*145.));
		lit += vec3(2.5,1.2,.35)*hubs*lamps*(1.-smoothstep(-.18,.08,day))*(1.-cloud)*(1.-bands);
		gl_FragColor = vec4(lit,1.);
		#include <tonemapping_fragment>
		#include <colorspace_fragment>
	}
`;

function starMaterial(shared, halo) {
	return new T.ShaderMaterial({
		uniforms: shared, vertexShader, transparent: halo, depthWrite: !halo, blending: halo ? T.AdditiveBlending : T.NormalBlending,
		fragmentShader: noise + `varying vec3 localPos, normalV, eye;
		void main() {` + (halo ? `
			vec2 xy = localPos.xy;
			float r = length(xy);
			vec3 p = vec3(xy/max(.001,r),seconds*.06);
			float ray = fbm(p*7.+r);
			float corona = exp(-max(r-.97,0.)*(8.-5.5*ray))*(.48+ray*ray*3.4);
			float flare = exp(-abs(xy.y)*55.) * exp(-abs(xy.x)*.84);
			float tail = max(0.,1.-r*.2);
			vec3 col = vec3(1.,.26,.046)*(corona + tail*tail*(1.25*flare+.25*ray*ray));
			gl_FragColor = vec4(col,tail);
		` : `
			vec3 p = normalize(localPos);
			float t = fbm(5.*p+vec3(.08*seconds,0.,fbm(p*13.)));
			float granular = fbm(37.*p+.05*seconds);
			float rim = 1.-max(0.,dot(normalize(normalV),normalize(eye)));
			vec3 col = mix(vec3(1.2,.14,.012),vec3(6.,3.1,.94),smoothstep(.43,.88,t+.25*granular));
			gl_FragColor = vec4(col*(1.-.52*rim)+vec3(1.7,.34,.02)*pow(rim,5.),1.);
		`) + `
			#include <tonemapping_fragment>
			#include <colorspace_fragment>
		}`
	});
}

function rings(light,color) {
	const geometry = new T.RingGeometry(1.29,2.25,144,1);
	const material = new T.ShaderMaterial({
		transparent:true, side:T.DoubleSide, depthWrite:false, forceSinglePass:true,
		uniforms:{lightDir:{value:light},tint:{value:new T.Color(color)}},
		vertexShader:`varying vec3 radiusV;
			void main() {
				radiusV = mat3(modelViewMatrix)*position/length(modelViewMatrix[0].xyz);
				gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.);
			}`,
		fragmentShader: ringProfile + `varying vec3 radiusV;
			uniform vec3 lightDir, tint;
			void main() {
				float r = length(radiusV);
				float opacity = density(r);
				float behind = min(dot(radiusV,mat3(viewMatrix)*lightDir),0.);
				float sun = smoothstep(.88,1.12,r*r-behind*behind);
				vec3 ice = mix(tint,vec3(.92,.9,.86),.2+.65*opacity);
				gl_FragColor = vec4(ice*(.026+.76*sun),opacity);
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}`
	});
	const ring = new T.Mesh(geometry,material);
	ring.rotation.x = -Math.PI/2;
	return ring;
}

function moonMaterial(shared,seed) {
	return new T.ShaderMaterial({vertexShader,
		uniforms:{...shared,seed:{value:seed},lightDir:{value:new T.Vector3()}},
		fragmentShader:noise+`
			varying vec3 localPos, normalV;
			uniform vec3 lightDir;
			uniform float seed;
			void main() {
				vec3 p = normalize(localPos);
				float maria = fbm(p*3.+seed);
				float relief = fbm(p*25.+maria);
				vec3 rock = mix(vec3(.16,.18,.21),vec3(.65,.62,.56),smoothstep(.3,.62,maria));
				float sun = dot(normalize(normalV),mat3(viewMatrix)*lightDir);
				gl_FragColor = vec4(rock*(.25+relief)*(.043+max(0.,sun+relief*.28-.14)),1.);
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}`
	});
}

function orbit(center,radius,geometry,material) {
	const line = new T.Mesh(geometry,material);
	line.position.copy(center);
	line.rotation.x = -Math.PI/2;
	line.scale.setScalar(radius);
	return line;
}

export function createEnvironment(scene) {
	const root = new T.Group(), orbits = new T.Group();
	const sky = TF.createStarfield({count:35000,size:.92,brightness:.82,nebula:.28,
		base:0x040714,cool:0x4f8ad5,warm:0xca707e});
	sky.rotation.x = -.42;
	const offset = new T.Vector3(), axes = new T.Matrix3();
	scene.add(root,sky,orbits);
	const random = TF.createPRNG(397);
	const field = new T.DataTexture(Uint8Array.from({length:256*256},()=>random()*256),256,256,T.RedFormat);
	field.magFilter = field.minFilter = T.LinearFilter;
	field.wrapS = field.wrapT = T.RepeatWrapping;
	field.needsUpdate = true;
	const shared = {field:{value:field},seconds:{value:0}};
	const sphere = new T.SphereGeometry(1,96,64);
	const satellite = new T.SphereGeometry(1,40,28);
	const star = new T.Mesh(sphere,starMaterial(shared,false));
	star.position.set(-322,0,-201);
	star.scale.setScalar(46);
	const halo = new T.Mesh(new T.PlaneGeometry(10,10),starMaterial(shared,true));
	star.add(halo);
	root.add(star);
	const planets = [], moons = [];
	// Ширина линии в пикселях не зависит от наклона и радиуса орбиты.
	const path = new T.RingGeometry(.9,1.1,192);
	const guide = new T.ShaderMaterial({
		transparent:true,depthWrite:false,vertexShader,uniforms:{fade:{value:0}},
		fragmentShader:`varying vec3 localPos;
			uniform float fade;
			void main() {
				float r = length(localPos.xy);
				float pixel = length(vec2(dFdx(r),dFdy(r)));
				float edge = abs(r-1.)/max(.000001,pixel);
				float line = 1.-smoothstep(0.,1.35,edge);
				gl_FragColor = vec4(.18,.39,.56,.11*fade*line);
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}`
	});
	// Радиус орбиты, долгота (градусы), радиус тела, палитра и наклон колец (радианы).
	const configs = [
		['Нерея',375,16,22,0x0b548e,0x346458,0x51b9ff],
		['Эол',200,-28,19,0x6a3642,0xf5c380,0xffac63,.38],
		['Иней',595,227,21,0x4275a3,0x99ccdd,0x99eaff],
		['Гелиада',850,70,32,0x822e26,0xdb713b,0xff8653],
		['Кобальт',1140,134,42,0x233359,0x8065bd,0x868fff,-.34]
	];
	for (const [name,distance,longitude,r,sea,land,air,ringTilt] of configs) {
		const bands = ringTilt===undefined ? 0 : 1;
		const a = T.MathUtils.degToRad(longitude);
		const light = new T.Vector3(-Math.cos(a),0,-Math.sin(a));
		const material = new T.ShaderMaterial({ vertexShader, fragmentShader:surface,
			uniforms:{...shared,lightDir:{value:light},sea:{value:new T.Color(sea)},land:{value:new T.Color(land)},
				air:{value:new T.Color(air)},bands:{value:bands},seed:{value:planets.length*3.1+4}} });
		const planet = new T.Mesh(sphere,material);
		planet.position.copy(star.position).addScaledVector(light,-distance);
		planet.name = name;
		planet.userData.viewDistance = r*(bands ? 6.6 : 5.2);
		planet.scale.setScalar(r);
		// Вращаем вокруг собственной полярной оси. Плоскость колец остаётся неподвижной.
		planet.rotation.set(bands ? -.22 : 0,0,ringTilt ?? .26,'ZXY');
		root.add(planet);
		planets.push(planet);
		const atmosphere = new T.Mesh(sphere,TF.createAtmosphereMaterial({color:air,lightDirection:light,intensity:1.75,night:.1}));
		atmosphere.scale.setScalar(1.035);
		planet.add(atmosphere);
		const elevation = new T.Vector3(0,1,0).applyEuler(planet.rotation).dot(light);
		material.uniforms.sunElevation = {value:elevation};
		if (bands) planet.add(rings(light,air));
		orbits.add(orbit(star.position,distance,path,guide));
		const moon = new T.Mesh(satellite,moonMaterial(shared,moons.length+8));
		moon.scale.setScalar(.136*r);
		moon.userData.distance = r*(bands ? 2.8 : 1.65);
		root.add(moon);
		moons.push(moon);
		orbits.add(orbit(planet.position,moon.userData.distance,path,guide));
	}
	return {
		root, star, planets, moons, orbits, sky, outerRadius:Math.max(...configs.map(c=>c[1])),
		update(time,camera,distance) {
			shared.seconds.value = time;
			halo.quaternion.copy(camera.quaternion);
			// Смещение относительно системы переживает перенос начала координат.
			// Берём только поперечное движение камеры, зум задаём отдельно.
			axes.setFromMatrix4(camera.matrixWorldInverse);
			offset.subVectors(camera.position,scene.position).applyMatrix3(axes).multiplyScalar(1/2250);
			sky.setView(offset,Math.pow(152/distance,.255),time);
			// В бою и у поверхности убираем навигационные линии из кадра.
			guide.uniforms.fade.value = T.MathUtils.smoothstep(distance,260,850);
			guide.visible = guide.uniforms.fade.value>0;
			planets.forEach((planet,i) => {
				planet.rotation.y = .024*time/(1+.3*i);
				const moon = moons[i], a = .067*time+2.64+2*i;
				moon.position.set(Math.cos(a),0,Math.sin(a)).multiplyScalar(moon.userData.distance).add(planet.position);
				moon.material.uniforms.lightDir.value.subVectors(star.position,moon.position).normalize();
				moon.rotation.y = time*.15;
			});
		},
		dispose() {
			const resources = new Set([field]);
			sky.dispose();
			for (const group of [root,orbits]) {
				group.removeFromParent();
				group.traverse(obj => { if (obj.geometry) resources.add(obj.geometry).add(obj.material); });
			}
			for (const resource of resources) resource.dispose();
		}
	};
}
