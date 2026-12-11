// Actualiza data/indicadores.json con los últimos valores de cada fuente.
// Lo corre la GitHub Action .github/workflows/indicadores.yml (Node 20+, sin dependencias).
// Si una fuente falla, se conserva el último valor guardado y se marca como "desactualizado".

import { readFile, writeFile } from 'node:fs/promises';

const SALIDA = new URL('../data/indicadores.json', import.meta.url);
const MANUAL = new URL('../data/manual.json', import.meta.url);

const URLS = {
  oficial: 'https://dolarapi.com/v1/dolares/oficial',
  mep: 'https://dolarapi.com/v1/dolares/bolsa',
  uvaBcra: 'https://api.bcra.gob.ar/estadisticas/v4.0/monetarias/31?limit=15',
  uvaRespaldo: 'https://api.argentinadatos.com/v1/finanzas/indices/uva',
  inflacionMensual: 'https://api.argentinadatos.com/v1/finanzas/indices/inflacion',
  inflacionInteranual: 'https://api.argentinadatos.com/v1/finanzas/indices/inflacionInteranual',
  icc: 'https://www.indec.gob.ar/ftp/cuadros/economia/indice_icc_general_capitulos.csv',
};

// Fecha de hoy en Argentina (AAAA-MM-DD). El BCRA publica la UVA con días de anticipación.
const hoyAR = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });

async function traer(url, tipo = 'json') {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'indicadores-la-magdalena/1.0', Accept: tipo === 'json' ? 'application/json' : '*/*' },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} en ${url}`);
  return tipo === 'json' ? r.json() : r.text();
}

const ultimoHastaHoy = (lista) => {
  const hoy = hoyAR();
  return lista.filter((x) => x.fecha <= hoy).sort((a, b) => a.fecha.localeCompare(b.fecha)).at(-1);
};

// "1/10/2026" -> "2026-10"
const periodoICC = (s) => {
  const [, m, a] = s.trim().split('/');
  return `${a}-${m.padStart(2, '0')}`;
};
const numAR = (s) => Number(String(s).trim().replace(/\./g, '').replace(',', '.'));

const fuentes = {
  async dolar_oficial() {
    const d = await traer(URLS.oficial);
    return { compra: d.compra, venta: d.venta, fecha: d.fechaActualizacion };
  },

  async dolar_mep() {
    const d = await traer(URLS.mep);
    return { compra: d.compra, venta: d.venta, fecha: d.fechaActualizacion };
  },

  async uva() {
    try {
      const d = await traer(URLS.uvaBcra);
      const u = ultimoHastaHoy(d.results[0].detalle);
      if (!u) throw new Error('sin datos');
      return { valor: u.valor, fecha: u.fecha, fuente: 'BCRA' };
    } catch (e) {
      console.warn(`  UVA BCRA falló (${e.message}); uso respaldo`);
      const u = ultimoHastaHoy(await traer(URLS.uvaRespaldo));
      return { valor: u.valor, fecha: u.fecha, fuente: 'ArgentinaDatos (BCRA)' };
    }
  },

  async inflacion() {
    const [men, ia] = await Promise.all([traer(URLS.inflacionMensual), traer(URLS.inflacionInteranual)]);
    const m = men.at(-1);
    const i = ia.at(-1);
    return { mensual: m.valor, interanual: i.valor, periodo: m.fecha.slice(0, 7), periodo_interanual: i.fecha.slice(0, 7) };
  },

  async icc() {
    const csv = await traer(URLS.icc, 'text');
    const serie = csv
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.split(';'))
      .filter((c) => c[1] === 'nivel_general')
      .map((c) => ({ periodo: periodoICC(c[0]), valor: numAR(c[2]) }))
      .sort((a, b) => a.periodo.localeCompare(b.periodo));
    if (!serie.length) throw new Error('CSV del ICC sin filas de nivel general');
    const ult = serie.at(-1);
    const idx = new Map(serie.map((x) => [x.periodo, x.valor]));
    const [a, m] = ult.periodo.split('-').map(Number);
    const mesAnt = m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
    const anioAnt = `${a - 1}-${String(m).padStart(2, '0')}`;
    const pct = (ant) => (idx.has(ant) ? (ult.valor / idx.get(ant) - 1) * 100 : null);
    return { valor: ult.valor, base: 'Ene 2022 = 100', periodo: ult.periodo, mensual: pct(mesAnt), interanual: pct(anioAnt) };
  },
};

async function main() {
  let previo = {};
  try {
    previo = JSON.parse(await readFile(SALIDA, 'utf8')).indicadores ?? {};
  } catch {}

  const indicadores = {};
  let fallas = 0;
  for (const [clave, fn] of Object.entries(fuentes)) {
    try {
      indicadores[clave] = { ...(await fn()), actualizado: new Date().toISOString() };
      console.log(`✓ ${clave}`);
    } catch (e) {
      fallas++;
      console.error(`✗ ${clave}: ${e.message}`);
      if (previo[clave]) indicadores[clave] = { ...previo[clave], desactualizado: true };
    }
  }

  // El Índice CAC no tiene API pública: se carga a mano en data/manual.json.
  try {
    const manual = JSON.parse(await readFile(MANUAL, 'utf8'));
    if (manual.indice_cac) indicadores.indice_cac = { ...manual.indice_cac, carga_manual: true };
  } catch (e) {
    console.error(`✗ indice_cac (data/manual.json): ${e.message}`);
  }

  // Si un dato no cambió, se conserva tal cual estaba (con su hora original), para no
  // generar un commit en cada corrida de la Action.
  const sinHora = ({ actualizado, ...resto }) => JSON.stringify(resto);
  let cambios = false;
  for (const [clave, dato] of Object.entries(indicadores)) {
    if (previo[clave] && sinHora(previo[clave]) === sinHora(dato)) indicadores[clave] = previo[clave];
    else cambios = true;
  }
  if (Object.keys(previo).some((k) => !(k in indicadores))) cambios = true;

  if (cambios) {
    await writeFile(SALIDA, JSON.stringify({ generado: new Date().toISOString(), indicadores }, null, 2) + '\n');
    console.log(`Listo. ${fallas} fuente(s) con error.`);
  } else {
    console.log(`Sin cambios en los datos. ${fallas} fuente(s) con error.`);
  }
  if (fallas === Object.keys(fuentes).length) process.exit(1);
}

main();
