// Builds one landmark of src/sites.js off the main thread: the message is its name, the answer what build() returns.
import { lettering } from './signpaint.js';

const zoo = (part) => () => import('./zoo.js').then((m) => ({ build: m[part] }));
const humboldt = (part) => () => import('./humboldt.js').then((m) => ({ build: m[part] }));
const air = (part) => () => import('./airports.js').then((m) => ({ build: m[part] }));
const MODULES = { 'Midway Airfield': air('midwayField'), 'Midway Terminal': air('midway'), 'OHare Airfield': air('ohareField'), 'OHare Terminal 1': air('terminal1'), 'OHare Terminals 2 and 3': air('terminals23'), 'OHare Terminal 5': air('terminal5'), 'Lincoln Park Zoo': zoo('lincolnZoo'), 'Lincoln Park Conservatory': zoo('lincolnConservatory'), 'South Pond': zoo('southPond'), 'Humboldt Boathouse': humboldt('boathouse'), 'Paseo Boricua East': humboldt('flagEast'), 'Paseo Boricua West': humboldt('flagWest'), Pullman: () => import('./pullman.js'), 'University of Chicago': () => import('./uchicago.js'), 'Wrigley Field': () => import('./wrigley.js'), 'United Center': () => import('./unitedcenter.js'), 'Soldier Field': () => import('./soldierfield.js'), 'Rate Field': () => import('./ratefield.js'), 'Museum of Science and Industry': () => import('./msi.js'), Uptown: () => import('./uptown.js'), 'Chinatown Gate': () => import('./monuments.js').then((m) => ({ build: m.chinatownGate })), 'Logan Square Column': () => import('./monuments.js').then((m) => ({ build: m.loganColumn })), 'Garfield Park Conservatory': () => import('./conservatory.js'), 'Field Museum': () => import('./museums.js').then((m) => ({ build: m.fieldMuseum })), 'Shedd Aquarium': () => import('./museums.js').then((m) => ({ build: m.shedd })), 'Adler Planetarium': () => import('./museums.js').then((m) => ({ build: m.adler })), Kimball: () => import('./kimball.js'), Wrigleyville: () => import('./wrigleyville.js') };

// the buffers of everything typed in the answer, handed over rather than copied
const buffers = (o, list = []) => {
  for (const k in o) {
    const v = o[k];
    if (ArrayBuffer.isView(v)) list.push(v.buffer);
    else if (v && typeof v === 'object') buffers(v, list);
  }
  return list;
};

// the bridges over the Calumet and the lakefront: many sites, two modules, so they are asked for by name
const lakeAndRiver = (name) => () => import('./calumet.js').then(async (m) => ({ build: m.calumet(name) ?? (await import('./lakefront.js')).lakefront(name) }));

async function answer(name) {
  const job = (await (MODULES[name] ?? lakeAndRiver(name))()).build();
  let step = job.next();
  while (!step.done) step = job.next();
  const made = step.value;
  if (made.signs.length) made.text = lettering(made.signs, ...made.origin);
  self.postMessage(made, made.text ? [...buffers(made), made.text.image] : buffers(made));
}
// wrigley.js takes its builders from city.worker.js, which sets its own handler on import: ours goes over it
import('./wrigley.js').then(() => { self.onmessage = (e) => answer(e.data); self.postMessage('ready'); });
