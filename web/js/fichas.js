'use strict';

// --- Adjudicatarios --------------------------------------------------------

// --- Ámbito: perfiles o temática del mercado --------------------------------
//
// Analítica y Adjudicatarios se pueden mirar sobre lo que traen tus perfiles —lo de
// siempre— o sobre una temática entera del mercado, case o no con ellos. El valor del
// desplegable lleva el tipo delante («perfil:…», «categoria:…») porque un perfil se
// puede llamar como una temática y son dos preguntas distintas.

// Las temáticas las dice el servidor (`/api/categorias`), no este fichero: viven en
// `radar/categorias.py`, y una lista copiada aquí acabaría desfasada.
let TEMAS = { categorias: [], resto: null, toda_la_it: null, ccaa: [] };
let ultimosPerfiles = [];

function nombreTema(clave) {
  if (TEMAS.resto && clave === TEMAS.resto.clave) return TEMAS.resto.nombre;
  if (TEMAS.toda_la_it && clave === TEMAS.toda_la_it.clave) return TEMAS.toda_la_it.nombre;
  const c = TEMAS.categorias.find((x) => x.clave === clave);
  return c ? c.nombre : clave;
}

async function cargarTemas() {
  try {
    TEMAS = await (await fetch('/api/categorias')).json();
  } catch { /* sin temáticas, los selectores ofrecen solo los perfiles */ }
  llenarAmbitos();
  pintarChipsTemas();
  llenarSelect($('otras-ccaa'), TEMAS.ccaa.map((c) => [c, c]));
}

// Los dos desplegables de ámbito, con dos grupos. Se construyen con `Option` y no con
// cadenas: el nombre de un perfil lo escribe quien usa la herramienta.
function llenarAmbitos() {
  for (const sel of [$('analitica-perfil'), $('adjudicatarios-ambito'), $('organismos-ambito'),
                     $('organismo-ambito'), $('competidor-ambito')]) {
    const firma = JSON.stringify([ultimosPerfiles, TEMAS.categorias]);
    if (sel.dataset.firma === firma) continue;
    sel.dataset.firma = firma;
    const elegido = sel.value;
    sel.textContent = '';
    const perfiles = document.createElement('optgroup');
    perfiles.label = 'Tus perfiles';
    perfiles.appendChild(new Option('Todos los perfiles', ''));
    for (const p of ultimosPerfiles) perfiles.appendChild(new Option(p, 'perfil:' + p));
    sel.appendChild(perfiles);
    if (TEMAS.categorias.length) {
      // «Resto» no se ofrece: son 600.000 fichas de obras y limpieza, la primera
      // vez tardaría decenas de segundos y no dice nada del mercado IT.
      const mercado = document.createElement('optgroup');
      mercado.label = 'Mercado por temática';
      if (TEMAS.toda_la_it) {
        mercado.appendChild(new Option(TEMAS.toda_la_it.nombre,
                                       'categoria:' + TEMAS.toda_la_it.clave));
      }
      for (const c of TEMAS.categorias) {
        mercado.appendChild(new Option(c.nombre, 'categoria:' + c.clave));
      }
      sel.appendChild(mercado);
    }
    sel.value = [...sel.options].some((o) => o.value === elegido) ? elegido : '';
  }
}

// «perfil:X» → perfil=X, «categoria:Y» → categoria=Y, «» → nada (todos los perfiles).
function ponerAmbito(params, valor) {
  const i = (valor || '').indexOf(':');
  if (i > 0) params.set(valor.slice(0, i), valor.slice(i + 1));
  return params;
}

const esMercado = (valor) => (valor || '').startsWith('categoria:');

let ambitoAdjudicatarios = '';

async function cargarAdjudicatarios() {
  const carga = empezarCarga('lista-adjudicatarios', 'Cargando…', { tipo: 'lista' });
  const cont = $('lista-adjudicatarios');
  $('adjudicatarios-contador').textContent = '';
  const q = $('adjudicatarios-q').value.trim();
  const pExp = ponerAmbito(new URLSearchParams(), ambitoAdjudicatarios);
  if (q) pExp.set('q', q);
  $('adjudicatarios-exportar').href = '/api/adjudicatarios.xlsx?' + pExp;
  let d;
  try {
    const p = ponerAmbito(new URLSearchParams({ limite: 30 }), ambitoAdjudicatarios);
    if (q) p.set('q', q);
    const r = await fetch('/api/adjudicatarios?' + p);
    d = await r.json();
  } catch {
    if (carga.terminar()) {
      cont.innerHTML = '<p class="vacio">No se pudieron cargar los adjudicatarios.</p>';
    }
    return;
  }
  if (!carga.terminar()) return;

  if (d.error) {
    cont.innerHTML = '<p class="vacio"></p>';
    cont.firstChild.textContent = d.error;
    return;
  }
  // Como en Organismos: cuántas hay y, buscando, de cuántas. El ranking enseña las 30
  // primeras, y sin decirlo parecía que no había más.
  const n = (x) => x.toLocaleString('es-ES');
  $('adjudicatarios-contador').textContent =
    (d.total === d.distintos ? `${n(d.total)} empresas` : `${n(d.total)} de ${n(d.distintos)} empresas`)
    + (d.items.length < d.total ? ` · las ${n(d.items.length)} que más contratos ganan` : '');
  if (!d.items.length) {
    if (q && (d.distintos || d.otro_ambito)) {
      pintarOtroAmbito(cont, d.otro_ambito);
      return;
    }
    cont.innerHTML = `<p class="vacio">Aún no hay adjudicaciones en la base.
      Prueba: <code>python3 radar.py ingest --primera-carga</code></p>`;
    return;
  }

  for (const e of d.items) cont.appendChild(filaEmpresa(e, ambitoAdjudicatarios));
  if (d.otro_ambito && d.otro_ambito.total) pintarOtroAmbito(cont, d.otro_ambito, true);
}

// Una empresa del ranking. Abre su ficha con el ámbito en que se contó: si no, la ficha
// de una empresa de cloud enseñaría solo lo que casa con los perfiles y no cuadraría con
// su cifra.
function filaEmpresa(e, ambito) {
  const el = document.createElement('article');
  el.className = 'tarjeta fila-empresa';
  el.innerHTML = `
    <div>
      <h3></h3>
      <div class="organo">${e.organos} organismo${e.organos === 1 ? '' : 's'} distinto${e.organos === 1 ? '' : 's'}</div>
    </div>
    <div class="cifras">
      <span><b>${e.contratos}</b> contratos</span>
      <span><b>${fmtImporte(e.importe)}</b></span>
    </div>`;
  el.querySelector('h3').textContent = e.empresa;
  el.prepend(botonEstrella('empresa', e.nombre_marca, e.favorito, e.favorito_claves));
  // Una UTE con un partner dentro lleva la etiqueta; el botón es para marcar a la empresa.
  if (e.con_partner && !e.partner) {
    el.querySelector('.organo').append(' · ', pildoraPartner(e.con_partner));
  }
  const marca = crear('button', 'marca-partner');
  alternarPartner(marca, e.nombre_marca, e.partner, ['Partner', '✓ Partner'], e.partner_claves);
  el.querySelector('.cifras').prepend(marca);
  el.addEventListener('click', () => abrirFicha('competidor', e.empresa, ambito));
  return el;
}

// Buscar no se queda corto: si en tus perfiles sale poco o nada, el servidor ha mirado
// también en «Toda la IT» (`otro_ambito`, con las que solo están allí). Una empresa que
// gana fuera de tus perfiles parecía no existir: «TRC» traía TRC BAT y no TRC Informática,
// con 111 adjudicaciones de IT. Sin `otro_ambito` y sin nada es que ya se miraba Toda la IT.
// `hayAqui`: debajo de las que sí salen en este ámbito.
function pintarOtroAmbito(cont, otro, hayAqui = false) {
  const aviso = crear('div', 'otro-ambito');
  cont.appendChild(aviso);
  const fueraDeIT = 'Puede que gane fuera de la IT (formación, asesoría legal, obras…), ' +
    'que esta lista no recorre.';
  if (!otro) {
    aviso.appendChild(crear('p', '', `Ninguna empresa con ese nombre en este ámbito. ${fueraDeIT}`));
    return;
  }
  if (!otro.total) {
    aviso.appendChild(crear('p', '',
      `Ninguna empresa con ese nombre en este ámbito ni en ${otro.nombre}. ${fueraDeIT}`));
    return;
  }
  const n = otro.total;
  const cuantas = n === 1 ? '1 empresa' : `${n.toLocaleString('es-ES')} empresas`;
  aviso.appendChild(crear('p', '', hayAqui
    ? `En ${otro.nombre} hay ${cuantas} más con ese nombre, que no ` +
      `${n === 1 ? 'sale' : 'salen'} en este ámbito:`
    : `En este ámbito no hay ninguna con ese nombre; en ${otro.nombre}, sí (${cuantas}):`));
  const valor = 'categoria:' + otro.categoria;
  const b = crear('button', 'boton-sec', `Ver la lista en ${otro.nombre}`);
  b.addEventListener('click', () => {
    $('adjudicatarios-ambito').value = valor;
    $('adjudicatarios-ambito').dispatchEvent(new Event('change'));
  });
  aviso.appendChild(b);
  for (const e of otro.items) cont.appendChild(filaEmpresa(e, valor));
}

// --- Favoritos -------------------------------------------------------------------
//
// Empresas y organismos marcados con la estrella: una fila de botones encima de cada
// listado, y cada uno abre su ficha con el ámbito del listado. Los guarda el servidor.
//
// Una empresa se marca con su `nombre_marca`, el que más se publica, y no con el que se
// enseña, que cambia con el ámbito. `claves`: con cuáles está ya guardada, que pueden ser
// otras razones sociales suyas; al quitarla se quitan todas.

let favoritosActuales = { empresa: [], organismo: [] };
const FAVORITOS = {
  empresa: { cont: 'adjudicatarios-favoritos', ficha: 'competidor',
             ambito: () => ambitoAdjudicatarios,
             vacio: 'Pulsa ☆ junto a una empresa para tenerla aquí a un clic.' },
  organismo: { cont: 'organismos-favoritos', ficha: 'organismo',
               ambito: () => ambitoOrganismos,
               vacio: 'Pulsa ☆ junto a un organismo para tenerlo aquí a un clic.' },
};

async function cargarFavoritos() {
  try {
    favoritosActuales = await pedirJSON('/api/favoritos');
  } catch { /* sin favoritos se ve el listado igual */ }
  pintarFavoritos('empresa');
  pintarFavoritos('organismo');
}

function pintarFavoritos(tipo) {
  const conf = FAVORITOS[tipo];
  const cont = $(conf.cont);
  cont.innerHTML = '';
  cont.appendChild(crear('span', 'favoritos-titulo', '★ Favoritos'));
  const lista = favoritosActuales[tipo] || [];
  if (!lista.length) {
    cont.appendChild(crear('span', 'pista', conf.vacio));
    return;
  }
  for (const f of lista) {
    const b = crear('button', 'favorito', f.nombre);
    b.title = `Abrir la ficha de ${f.nombre}`;
    b.addEventListener('click', () => abrirFicha(conf.ficha, f.nombre, conf.ambito()));
    cont.appendChild(b);
  }
}

async function cambiarFavorito(tipo, nombre, favorito, claves) {
  const r = await fetch('/api/favoritos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tipo, nombre, favorito, claves }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'No se ha podido guardar el favorito.');
  favoritosActuales = d;
  pintarFavoritos(tipo);
}

// La estrella de cada fila. No abre la ficha: la fila sí.
function botonEstrella(tipo, nombre, activo, claves = []) {
  const b = crear('button', 'estrella');
  let marcado = Boolean(activo);
  const pintar = () => {
    b.textContent = marcado ? '★' : '☆';
    b.classList.toggle('activa', marcado);
    b.setAttribute('aria-pressed', marcado ? 'true' : 'false');
    b.title = marcado ? 'Quitar de favoritos' : 'Añadir a favoritos';
    b.setAttribute('aria-label', `${b.title}: ${nombre}`);
  };
  pintar();
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await cambiarFavorito(tipo, nombre, !marcado, claves);
      marcado = !marcado;
      pintar();
      avisarToast(marcado ? 'Añadido a favoritos' : 'Quitado de favoritos');
    } catch { /* se queda como estaba, que es la verdad */ }
  });
  return b;
}

// --- Partners --------------------------------------------------------------------
//
// Empresas partner, marcadas a mano: en cada fila de Adjudicatarios y en la cabecera de
// su ficha. Una fila de botones encima del listado, como la de favoritos, abre su ficha
// en «Toda la IT»: los partners ganan sobre todo fuera de tus perfiles, y es ahí donde
// se ve dónde ganan y con quién pierden. Las tarjetas que ganó uno llevan la etiqueta, y
// la Bandeja y Vencimientos se pueden filtrar por ellos.

let partnersActuales = [];

async function cargarPartners() {
  try {
    partnersActuales = (await pedirJSON('/api/partners')).items;
  } catch { /* sin la lista se ve el listado igual */ }
  pintarPartners();
}

const ambitoPartners = () => (TEMAS.toda_la_it ? 'categoria:' + TEMAS.toda_la_it.clave : '');

function pintarPartners() {
  const cont = $('adjudicatarios-partners');
  cont.innerHTML = '';
  cont.appendChild(crear('span', 'favoritos-titulo partners-titulo', 'Partners'));
  if (!partnersActuales.length) {
    cont.appendChild(crear('span', 'pista',
      'Pulsa «Partner» junto a una empresa, o en su ficha, para verla aquí y saber dónde gana.'));
    return;
  }
  for (const p of partnersActuales) {
    const b = crear('button', 'favorito', p.nombre);
    b.title = `Abrir la ficha de ${p.nombre} en toda la IT`;
    b.addEventListener('click', () => abrirFicha('competidor', p.nombre, ambitoPartners()));
    cont.appendChild(b);
  }
}

async function cambiarPartner(nombre, partner, claves) {
  const r = await fetch('/api/partners', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nombre, partner, claves }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'No se ha podido guardar el partner.');
  partnersActuales = d.items;
  pintarPartners();
}

// Un botón que marca o desmarca a la empresa. `textos`: [sin marcar, marcado]. No abre
// la ficha, aunque esté dentro de una fila que sí la abre.
function alternarPartner(b, nombre, activo, textos, claves = []) {
  let marcado = Boolean(activo);
  const pintar = () => {
    b.textContent = marcado ? textos[1] : textos[0];
    b.classList.toggle('activa', marcado);
    b.setAttribute('aria-pressed', marcado ? 'true' : 'false');
    b.title = marcado ? `Quitar a ${nombre} de los partners` : `Marcar a ${nombre} como partner`;
  };
  pintar();
  b.hidden = false;
  b.onclick = async (ev) => {
    ev.stopPropagation();
    try {
      await cambiarPartner(nombre, !marcado, claves);
      marcado = !marcado;
      pintar();
      avisarToast(marcado ? 'Marcada como partner' : 'Quitada de los partners');
    } catch { /* se queda como estaba, que es la verdad */ }
  };
}

// El botón de la cabecera de la ficha. `nombre` es el de la ficha y no el pulsado: en la
// de una empresa, su `nombre_marca`.
function pintarFavoritoFicha(tipoFicha, nombre, activo, claves = []) {
  const tipo = tipoFicha === 'organismo' ? 'organismo' : 'empresa';
  const b = $(`${tipoFicha}-favorito`);
  let marcado = Boolean(activo);
  const pintar = () => {
    b.textContent = marcado ? '★ En favoritos' : '☆ Añadir a favoritos';
    b.classList.toggle('activa', marcado);
    b.setAttribute('aria-pressed', marcado ? 'true' : 'false');
  };
  pintar();
  b.hidden = false;
  b.onclick = async () => {
    try {
      await cambiarFavorito(tipo, nombre, !marcado, claves);
      marcado = !marcado;
      pintar();
      avisarToast(marcado ? 'Añadido a favoritos' : 'Quitado de favoritos');
    } catch { /* se queda como estaba */ }
  };
}

// --- Exportar PDF ----------------------------------------------------------------
//
// La Analítica y las fichas de organismo y de competidor se exportan imprimiendo la
// propia página con la hoja de impresión de `styles.css`. En la app de macOS lo hace la
// ventana (pregunta dónde guardar y deja el PDF); en el navegador, su diálogo de imprimir,
// donde está «Guardar como PDF».

function trozoNombre(texto) {
  return (texto || '').replace(/[\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70);
}

function exportarPdf(partes, cabecera) {
  const hoy = new Date();
  const fecha = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-` +
    String(hoy.getDate()).padStart(2, '0');
  $('impresion-cabecera').textContent = ['Radar de Licitaciones', ...cabecera,
    `exportado el ${hoy.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' })}`]
    .filter(Boolean).join(' · ');
  tooltip().hidden = true;
  const nombre = [...partes.map(trozoNombre).filter(Boolean), fecha].join(' - ') + '.pdf';
  const nativa = ventanaNativa();
  if (!nativa) {
    window.print();
    return;
  }
  // Una ventana de antes de la 2.4 recibe el mensaje y no hace nada. Pasaba con la copia
  // de Aplicaciones que usa el código del repositorio: el código era el nuevo y la
  // ventana, la vieja. Desde la 2.4.1 la ventana dice qué sabe hacer.
  if (!ventanaPuede('pdf')) {
    avisarLote('Esta ventana de la aplicación es de una versión anterior y no sabe guardar ' +
      'PDF. Ciérrala con ⌘Q y vuelve a abrirla para ponerla al día.', false);
    return;
  }
  nativa.postMessage({ accion: 'pdf', nombre });
}

function textoAmbito(select) {
  const op = select.options[select.selectedIndex];
  return op ? op.textContent.trim() : '';
}

$('analitica-pdf').addEventListener('click', () => {
  const rango = rangosAnalitica().find((r) => r.clave === rangoAnalitica);
  const ambito = textoAmbito($('analitica-perfil'));
  exportarPdf(['Analitica', ambito, rango && rango.etiqueta],
    ['Analítica', `ámbito: ${ambito}`, rango && `periodo: ${rango.etiqueta}`]);
});
for (const tipo of ['organismo', 'competidor']) {
  $(`${tipo}-pdf`).addEventListener('click', () => {
    if (!fichaActual) return;
    const ambito = textoAmbito($(`${tipo}-ambito`));
    exportarPdf([tipo === 'organismo' ? 'Organismo' : 'Competidor', $('vista-titulo').textContent],
      [tipo === 'organismo' ? 'Ficha de organismo' : 'Ficha de competidor', `ámbito: ${ambito}`]);
  });
}

// --- Organismos -------------------------------------------------------------------

let ambitoOrganismos = '';

async function cargarOrganismos() {
  const carga = empezarCarga('lista-organismos', esMercado(ambitoOrganismos)
    ? 'Cargando… con una temática, la primera vez tarda unos segundos' : 'Cargando…',
    { tipo: 'lista' });
  const cont = $('lista-organismos');
  $('organismos-contador').textContent = '';
  let d;
  try {
    const p = ponerAmbito(new URLSearchParams(), ambitoOrganismos);
    const q = $('organismos-q').value.trim();
    if (q) p.set('q', q);
    $('organismos-exportar').href = '/api/organismos.xlsx?' + p;
    d = await pedirJSON('/api/organismos?' + p);
  } catch {
    if (carga.terminar()) cont.appendChild(crear('p', 'vacio', 'No se pudieron cargar.'));
    return;
  }
  if (!carga.terminar()) return;
  if (d.error) {
    cont.appendChild(crear('p', 'vacio', d.error));
    return;
  }
  $('organismos-contador').textContent = d.total === d.distintos
    ? `${d.total.toLocaleString('es-ES')} organismos`
    : `${d.total.toLocaleString('es-ES')} de ${d.distintos.toLocaleString('es-ES')} organismos`;
  if (!d.items.length) {
    cont.appendChild(crear('p', 'vacio', 'Ningún organismo con ese nombre en este ámbito.'));
    return;
  }
  for (const o of d.items) {
    const el = crear('article', 'tarjeta fila-organismo');
    el.appendChild(botonEstrella('organismo', o.organo, o.favorito));
    const izq = crear('div');
    izq.appendChild(crear('h3', '', o.organo));
    const subOrg = [
      o.nivel_admin,
      o.organo_padre && o.organo_padre !== o.organo ? o.organo_padre : '',
      o.ultimo ? `último expediente: ${fmtFecha(o.ultimo)}` : '',
    ].filter(Boolean).join(' · ');
    izq.appendChild(crear('div', 'organo', subOrg));
    el.appendChild(izq);
    const cifras = crear('div', 'cifras');
    for (const [n, t] of [[o.expedientes, 'expedientes'], [o.abiertos, 'abiertos'],
                          [o.adjudicados, 'adjudicados']]) {
      const span = crear('span');
      span.appendChild(crear('b', '', n.toLocaleString('es-ES')));
      span.appendChild(document.createTextNode(' ' + t));
      cifras.appendChild(span);
    }
    el.appendChild(cifras);
    el.addEventListener('click', () => abrirFicha('organismo', o.organo, ambitoOrganismos));
    cont.appendChild(el);
  }
}

// --- Fichas de organismo y de competidor ---------------------------------------------
//
// Las mismas piezas que la Analítica, sobre un solo órgano o una sola empresa: las cifras
// en fila, columnas para lo que tiene orden y barras para los rankings. Todo nombre de
// órgano o de empresa lleva a su propia ficha, y «Volver» deshace el camino.

let pasadaFicha = 0;

async function cargarFicha() {
  const f = fichaActual;
  if (!f) return;
  const pasada = ++pasadaFicha;
  const id = `ficha-${f.tipo}`;
  // La otra ficha se vacía: sus tarjetas llevan los mismos id, y al pulsar una frase de
  // esta se iba a la de aquella, que está escondida. Al volver a ella se pinta de nuevo.
  $(f.tipo === 'organismo' ? 'ficha-competidor' : 'ficha-organismo').textContent = '';
  $(`${f.tipo}-ambito`).value = f.ambito;
  $(`${f.tipo}-favorito`).hidden = true;
  $('competidor-partner').hidden = true;
  $('vista-titulo').textContent = f.tipo === 'competidor' ? nombreEmpresa(f.nombre) : f.nombre;
  $('vista-sub').textContent = '';
  const carga = empezarCarga(id, esMercado(f.ambito)
    ? 'Calculando… con una temática, la primera vez tarda unos segundos' : 'Calculando…');
  let d;
  try {
    const p = ponerAmbito(new URLSearchParams(
      f.tipo === 'organismo' ? { nombre: f.nombre } : { empresa: f.nombre }), f.ambito);
    d = await pedirJSON(`/api/${f.tipo}?` + p);
  } catch {
    if (carga.terminar()) $(id).appendChild(crear('p', 'vacio', 'No se ha podido cargar la ficha.'));
    return;
  }
  if (pasada !== pasadaFicha || !carga.terminar()) return;
  tooltip().hidden = true;
  const cont = $(id);
  if (d.error) {
    cont.appendChild(crear('p', 'vacio', `${d.error} Prueba con otro ámbito en el desplegable.`));
    return;
  }
  pintarFavoritoFicha(f.tipo, f.tipo === 'organismo' ? d.organo : d.nombre_marca, d.favorito,
                      d.favorito_claves);
  if (f.tipo === 'competidor') {
    alternarPartner($('competidor-partner'), d.nombre_marca, d.partner,
                    ['Marcar como partner', '✓ Partner'], d.partner_claves);
  }
  if (f.tipo === 'organismo') pintarFichaOrganismo(cont, d, f.ambito);
  else pintarFichaCompetidor(cont, d, f.ambito);
  // Ya, sin esperar a su observador: al volver, el scroll se devuelve nada más pintar.
  for (const m of cont.querySelectorAll('.mosaico')) colocarMosaico(m);
}

// «Encaja el lote 3 · Concienciación · 85.000 € (de 2,1 M€ en total)». Con varios,
// «Encajan los lotes 3 y 5 · 125.000 € (de 2,1 M€ en total)». Null si no hay.
function textoLotesEncajan(it) {
  const lotes = it.lotes_encajan || [];
  if (!lotes.length) return null;
  const total = it.importe_referencia
    ? ` (de ${fmtImporteCorto(it.importe_referencia)} en total)` : '';
  const importe = it.importe_lotes != null ? ` · ${fmtImporte(it.importe_lotes)}` : '';
  // Algunos órganos numeran los lotes con un id interno («501466»): eso no es un número
  // de lote que nadie vaya a buscar en el pliego.
  const numero = (l) => /^\d{1,3}$/.test(String(l.lote || '').trim());
  if (lotes.length === 1) {
    const l = lotes[0];
    const nombre = (l.nombre || '').replace(/^\s*lote\s*\d+\s*[:.\-–]?\s*/i, '')
      .replace(/[\s.;,]+$/, '');
    const cual = numero(l) ? `el lote ${l.lote}` : 'un lote';
    return `Encaja ${cual}${nombre ? ` · ${recortar(nombre, 90)}` : ''}${importe}${total}`;
  }
  if (!lotes.every(numero)) return `Encajan ${lotes.length} lotes${importe}${total}`;
  const nums = lotes.map((l) => l.lote);
  const lista = nums.length > 2
    ? `${nums.slice(0, -1).join(', ')} y ${nums[nums.length - 1]}` : nums.join(' y ');
  return `Encajan los lotes ${lista}${importe}${total}`;
}

// Para preparar el precio: cuánto rebaja este organismo en lo que es esta licitación, y
// el mercado al lado. Con pocos contratos suyos no se da su mediana, pero sí la del
// mercado, que sigue siendo una referencia.
function pintarBajasPanel(b) {
  const caja = $('p-bajas');
  const lineas = lineasBajas(b);
  if (!lineas.length) return;
  const ul = caja.querySelector('ul');
  for (const t of lineas) ul.appendChild(crear('li', '', t));
  caja.hidden = false;
}

// Las frases de «Bajas de este organismo», aparte para que «Copiar ficha» lleve las mismas.
function lineasBajas(b) {
  if (!b) return [];
  const pct = (v) => `${fmtDecimal(v)} %`;
  const contratos = (n) => `${fmtEntero(n)} ${n === 1 ? 'contrato' : 'contratos'}`;
  const linea = (f, prefijo) => {
    const suyo = f.mediana !== null
      ? `${prefijo} adjudica con una baja mediana del ${pct(f.mediana)} (${contratos(f.comparables)})`
      : `${prefijo}, ${f.comparables ? `solo ${contratos(f.comparables)} comparables` : 'ningún contrato comparable'}: pocos para dar su baja`;
    return f.mercado !== null ? `${suyo}; el mercado, ${pct(f.mercado)}.` : `${suyo}.`;
  };
  const lineas = [];
  if (b.organismo.mediana !== null) lineas.push(linea(b.organismo, 'En toda la IT'));
  for (const f of b.por_categoria) {
    // «En ciberseguridad», pero «en IA» y «en consultoría y soporte IT»: solo la inicial.
    const nombre = /^[A-ZÁÉÍÓÚ]{2}/.test(f.nombre) ? f.nombre
      : f.nombre[0].toLowerCase() + f.nombre.slice(1);
    if (f.mediana !== null || f.mercado !== null) lineas.push(linea(f, `En ${nombre}`));
  }
  return lineas;
}

// --- Las piezas de una ficha -------------------------------------------------------
//
// Con el mismo aspecto que la portada de la Analítica: qué hay que saber en tres frases,
// cuatro cifras con el mercado al lado y, debajo, las tarjetas. Las listas van en filas de
// fecha, objeto e importe, y plegadas: enteras eran seis mil píxeles por ficha.

// Una mediana de dos casos no es una mediana: por debajo de tres no se enseña.
const MINIMO_MEDIANA_FICHA = 3;
const FILAS_A_LA_VISTA = 6;

// Las cuatro cifras. Cada una: { etiqueta, valor, pie, frente? }, y con `frente`
// ({ suyo, mercado }) una barra con la raya del mercado.
function cifrasFicha(cifras) {
  const fila = crear('div', 'cifras-clave');
  for (const c of cifras.filter(Boolean).slice(0, 4)) {
    const el = crear('div', 'cifra-clave fija');
    el.appendChild(ayudaSiBaja(crear('span', 't', c.etiqueta), c.etiqueta));
    el.appendChild(crear('span', 'n', c.valor));
    if (c.pie) el.appendChild(crear('span', 's', c.pie));
    if (c.frente) {
      const { suyo, mercado } = c.frente;
      el.appendChild(carrilFrente(suyo, mercado, 1.25 * Math.max(suyo, mercado)));
    }
    fila.appendChild(el);
  }
  return fila;
}

// Enseña las primeras filas y un botón con cuántas hay. Al imprimir salen todas (ver
// `.plegada` en la hoja de impresión): en el papel no hay botón que pulsar.
function plegable(el, filas, { tope = FILAS_A_LA_VISTA, clase = 'contratos', que = '' } = {}) {
  // «larga»: en el PDF puede partirse entre dos hojas (ver la hoja de impresión).
  const lista = crear('div', filas.length > 10 ? 'plegada larga' : 'plegada');
  if (clase) lista.classList.add(clase);
  filas.forEach((f, i) => { f.hidden = i >= tope; lista.appendChild(f); });
  el.appendChild(lista);
  if (filas.length <= tope) return lista;
  const b = crear('button', 'boton-sec');
  let abierta = false;
  const pintar = () => {
    b.textContent = abierta ? 'Ver menos' : `Ver ${que || 'los'} ${fmtEntero(filas.length)}`;
    b.setAttribute('aria-expanded', abierta ? 'true' : 'false');
  };
  b.type = 'button';
  b.addEventListener('click', () => {
    abierta = !abierta;
    filas.forEach((f, i) => { f.hidden = !abierta && i >= tope; });
    pintar();
  });
  pintar();
  el.appendChild(b);
  return lista;
}

// El objeto sin el prefijo de TED («España – Servicios de formación – …»), que se comía la
// primera línea de cada fila. El entero sigue en la ficha de la licitación.
function objetoLegible(texto) {
  const limpio = (texto || '').replace(/\s+/g, ' ').trim();
  const sin = limpio.match(/^España\s+–\s+[^–]{3,140}?\s+–\s+(.{12,})$/);
  const objeto = (sin ? sin[1] : limpio).replace(/\.(\s\.)+/g, '.').replace(/[\s.;,]+$/, '');
  return (/[a-záéíóúñü]/.test(objeto) ? conMenudas(objeto) : objeto) || '(sin objeto)';
}

// El objeto de un contrato, que abre la ficha de la licitación.
function enlaceObjeto(texto, id) {
  // El texto, dentro: WebKit —la ventana de la app— no recorta a dos líneas un botón.
  const b = crear('button', 'enlace-ficha objeto');
  b.appendChild(crear('span', 'objeto-texto', objetoLegible(texto)));
  b.title = texto || '';
  b.addEventListener('click', () => abrirPanel(id));
  return b;
}

// Una empresa por su nombre legible, enlazada con el entero.
function enlaceEmpresa(nombre, ambito) {
  return enlaceFicha(nombreEmpresa(nombre), 'competidor', nombre, ambito);
}

// Las adjudicatarias de un contrato: dos como mucho y cuántas más. Un acuerdo marco puede
// tener veinticinco, y escritas todas ocupaban media pantalla.
function empresasBreves(texto, ambito) {
  const frag = document.createDocumentFragment();
  const todas = empresasEn(texto);
  todas.slice(0, 2).forEach((e, i) => {
    if (i) frag.append(', ');
    frag.appendChild(enlaceEmpresa(e, ambito));
  });
  if (todas.length > 2) {
    const mas = crear('span', '', ` y ${todas.length - 2} más`);
    mas.title = todas.slice(2).map(nombreEmpresa).join(', ');
    frag.appendChild(mas);
  }
  return frag;
}

// Una fila de lista: el día en grande a la izquierda, el objeto con su detalle, y la cifra.
// `fecha` es ISO, o [arriba, abajo] ya escrito; `partes`, trozos que se separan con « · ».
function filaContrato({ id, objeto, fecha, partes = [], cifra = '', tituloCifra = '',
                        pildora: pil = null, cerca = false }) {
  const fila = crear('div', 'contrato');
  const cuando = crear('div', cerca ? 'contrato-fecha cerca' : 'contrato-fecha');
  let [arriba, abajo] = Array.isArray(fecha) ? fecha : ['—', ''];
  if (typeof fecha === 'string' && fecha) {
    arriba = `${Number(fecha.slice(8, 10))} ${MESES_CORTOS[Number(fecha.slice(5, 7)) - 1]}`;
    abajo = fecha.slice(0, 4);
  }
  cuando.appendChild(crear('strong', '', arriba));
  cuando.appendChild(crear('span', '', abajo));
  fila.appendChild(cuando);
  const cuerpo = crear('div', 'contrato-cuerpo');
  cuerpo.appendChild(enlaceObjeto(objeto, id));
  const det = crear('div', 'detalle');
  partes.filter(Boolean).forEach((p, i) => {
    if (i) det.append(' · ');
    det.append(p);
  });
  if (pil) det.append(partes.length ? ' ' : '', pil);
  if (det.childNodes.length) cuerpo.appendChild(det);
  fila.appendChild(cuerpo);
  const c = crear('span', 'cifra', cifra);
  if (tituloCifra) c.title = tituloCifra;
  fila.appendChild(c);
  return fila;
}

// Un ranking de nombres largos: [{ nombre, titulo?, parte, detalle, valor, alPulsar }].
function ranking(el, items, que) {
  const tope = Math.max(1, ...items.map((x) => x.parte));
  return plegable(el, items.map((x) => filaBarra(x.nombre, 100 * x.parte / tope, x.valor,
    { apilada: true, detalle: x.detalle, titulo: x.titulo || x.nombre, filas: x.filas,
      alPulsar: x.alPulsar })), { clase: '', que });
}

// Con su punto, si no lo trae ya: «…, S.A.» y «Suministro de…» acababan en dos.
const fraseFinal = (texto) => (/[.…]$/.test(texto) ? texto : `${texto}.`);
const plural = (n, uno, varios) => `${fmtEntero(n)} ${n === 1 ? uno : varios}`;

// Las frases de arriba, como `FRASES` en la Analítica: el servidor dice cuáles y con qué
// cifras (`_titulares_competidor`, `_titulares_organismo`).
const FRASES_FICHA = {
  vencen: (t) => [t.contratos === 1 ? 'Un contrato vence pronto'
    : `${fmtEntero(t.contratos)} contratos vencen en ${t.meses} meses`,
    `${t.contratos === 1 ? 'Acaba' : 'El primero acaba'} el ${fmtFecha(t.fecha)}: ` +
    fraseFinal(fichaActual.tipo === 'competidor' ? t.organo
      : empresasEn(t.adjudicatario).slice(0, 2).map(nombreEmpresa).join(', ')), 'vencen'],
  baja_mercado: (t) => [t.suya < t.mercado
    ? (fichaActual.tipo === 'competidor' ? 'Gana sin apenas competir en precio' : 'Adjudica con poca baja')
    : (fichaActual.tipo === 'competidor' ? 'Gana bajando más que el resto' : 'Aprieta en precio más que el resto'),
    `Baja mediana del ${porcentaje(t.suya)}; en el mercado, del ${porcentaje(t.mercado)}.`,
    fichaActual.tipo === 'competidor' ? 'procedimiento' : 'bajas'],
  retiene: (t) => [`Se quedó ${fmtEntero(t.retenidos)} de sus ${fmtEntero(t.de)} renovaciones`,
    t.retenidos === t.de ? 'Todavía nadie le ha quitado un contrato al renovarse.'
      : `Al renovarse, perdió ${fmtEntero(t.de - t.retenidos)}: ahí se le puede ganar.`, 'renueva'],
  cliente: (t) => [`Un solo cliente es el ${t.pct} % de lo que gana`,
    `${t.organo}: ${fmtImporteCorto(t.importe)}.`, 'clientes'],
  tamano: (t) => [t.suyo > t.mercado ? 'Va a contratos grandes' : 'Va a contratos pequeños',
    `Su contrato mediano es de ${fmtImporteCorto(t.suyo)}; el del mercado, de ` +
    `${fmtImporteCorto(t.mercado)}.`, 'anios'],
  abiertos: (t) => [t.expedientes === 1 ? 'Tiene una licitación abierta'
    : `Tiene ${fmtEntero(t.expedientes)} licitaciones abiertas`,
    t.cierra ? `${t.expedientes === 1 ? 'Cierra' : 'La primera cierra'} el ${fmtFecha(t.cierra)}.`
      : 'Sin fecha de cierre publicada.', 'abiertos'],
  proximo: (t) => [t.ya ? 'Una licitación está al caer' : `Lo próximo, hacia ${t.cuando}`,
    fraseFinal(recortar(objetoLegible(t.objeto), 90)) + (t.ya ? ` Se esperaba en ${t.cuando}.` : ''), 'proximo'],
  oferta_unica: (t) => [`En ${fmtEntero(t.expedientes)} de ${fmtEntero(t.de)} se presentó una sola empresa`,
    'Presentarse ya es media competencia.', 'decide'],
  proveedor: (t) => (2 * t.repite >= t.de
    ? [`Repite proveedor en ${fmtEntero(t.repite)} de ${fmtEntero(t.de)} renovaciones`,
       'Al que ya está dentro le suele renovar.', 'renueva']
    : [`Cambia de proveedor en ${fmtEntero(t.de - t.repite)} de ${fmtEntero(t.de)} renovaciones`,
       'Tener ya el contrato no asegura el siguiente.', 'renueva']),
  dominante: (t) => ['Una empresa gana buena parte',
    `${nombreEmpresa(t.empresa)}: ${fmtEntero(t.contratos)} de ${fmtEntero(t.de)} adjudicados.`, 'gana'],
};

// --- Tarjetas compartidas por las dos fichas ---------------------------------------

// Los contratos que vencen: con el incumbente enlazado, que es la llamada que se hace.
// `suya` en la de competidor: allí el incumbente ya se sabe y lo que cambia es el órgano.
function bloqueVencen(d, ambito, pregunta, suya = false) {
  if (!d.vencen.length) return null;
  const el = bloqueAnalitica('Lo que vence', pregunta, 'ficha-vencen',
    { alcance: `${d.meses_vencen} meses` });
  plegable(el, d.vencen.map((v) => {
    const otras = empresasEn(v.adjudicatario).length - 1;
    return filaContrato({
      id: v.id, objeto: v.objeto, fecha: v.fecha_fin, cerca: v.dias_para_vencer <= 180,
      partes: suya
        ? [v.organo && enlaceFicha(v.organo, 'organismo', v.organo, ambito),
           otras > 0 && `con ${plural(otras, 'empresa más', 'empresas más')}`]
        : [empresasBreves(v.adjudicatario, ambito)],
      cifra: fmtImporteCorto(v.importe), tituloCifra: fmtImporte(v.importe),
      pildora: pildoraOrigenFin(v),
    });
  }));
  return el;
}

// Las renovaciones las empareja el servidor (`_sucesiones`): mismo órgano, objeto parecido
// y publicada al menos tres meses después. Aquí solo se cuentan y se enlazan.
function empresasDe(lado, ambito) {
  const frag = document.createDocumentFragment();
  lado.empresas.slice(0, 2).forEach((e, i) => {
    if (i) frag.append(', ');
    frag.appendChild(enlaceEmpresa(e.nombre, ambito));
  });
  if (lado.empresas.length > 2) frag.append(` y ${lado.empresas.length - 2} más`);
  return frag;
}

// Una renovación: el contrato nuevo, quién lo tenía y quién lo tiene. Si sigue la misma
// empresa se escribe una vez: «Sothis → Sothis» no dice nada. En la ficha de la empresa
// (`lado`), solo la otra: quién se lo quitó o a quién se lo ganó.
function filaRenovacion(p, estado, ambito, conOrgano, lado = 'los dos') {
  let quien = crear('span', '');
  if (lado === 'ninguno') {
    quien = null;
  } else if (lado === 'previo') {
    quien.append('lo tenía ', empresasDe(p.previo, ambito));
  } else if (lado === 'siguiente') {
    quien.append('ahora ', empresasDe(p.siguiente, ambito));
  } else if (p.repite) {
    quien.append('sigue ', empresasDe(p.siguiente, ambito));
  } else {
    quien.append(p.siguiente.empresas.length ? 'de ' : 'lo tiene ', empresasDe(p.previo, ambito));
    if (p.siguiente.empresas.length) quien.append(' a ', empresasDe(p.siguiente, ambito));
  }
  return filaContrato({
    id: p.siguiente.id, objeto: p.siguiente.objeto, fecha: p.siguiente.fecha,
    partes: [conOrgano && enlaceFicha(p.organo, 'organismo', p.organo, ambito), quien],
    pildora: pildora(estado[0], { clase: `renueva ${estado[1]}` }),
  });
}

function metodoSucesiones(el) {
  const m = metodo(el);
  nota(m,
    'La fuente no dice qué contrato renueva a cuál, así que se deduce: el mismo órgano, ' +
    'publicado al menos tres meses después y con un objeto parecido (palabras en común). De ' +
    'los candidatos se toma el más parecido, y cada contrato se empareja una sola vez. Es una ' +
    'aproximación: dos contratos parecidos del mismo órgano no siempre son el mismo servicio.');
  return m;
}

// `grupos` es [[parejas, [texto de la píldora, clase], lado], …].
function listaRenovaciones(el, grupos, ambito, conOrgano) {
  const filas = grupos.flatMap(([pares, ...resto]) => pares.map((p) => [p, ...resto]))
    .sort((a, b) => (b[0].siguiente.fecha || '').localeCompare(a[0].siguiente.fecha || ''));
  if (filas.length) {
    plegable(el, filas.map(([p, estado, lado]) => filaRenovacion(p, estado, ambito, conOrgano, lado)),
             { tope: 5, que: 'las' });
  }
}

// --- La ficha de competidor ---------------------------------------------------------

function bloqueRetencion(d, ambito) {
  const r = d.retencion;
  if (!r.resueltos && !r.ganados_a_otros.length && !r.en_marcha.length) return null;
  const el = bloqueAnalitica('Cuando toca renovar', '¿Se queda el contrato o se lo quitan?',
    'ficha-renueva');
  if (r.resueltos) {
    titular(el, `${fmtEntero(r.retenidos)} de ${fmtEntero(r.resueltos)}`,
      r.resueltos === 1 ? 'renovación que se quedó' : 'renovaciones que se quedó');
    if (r.retenidos && r.perdidos.length) {
      el.appendChild(barraApilada([
        { nombre: 'Se lo quedó', valor: r.retenidos, clase: 'serie-1' },
        { nombre: 'Lo perdió', valor: r.perdidos.length, clase: 'serie-gris' }]));
    }
  }
  listaRenovaciones(el, [[r.conservados, ['se lo quedó', 'sigue'], 'ninguno'],
    [r.perdidos, ['lo perdió', 'cambia'], 'siguiente'],
    [r.ganados_a_otros, ['ganado a otro', 'gana'], 'previo'],
    [r.en_marcha, ['sin adjudicar todavía', 'espera'], 'ninguno']], ambito, true);
  metodoSucesiones(el);
  return el;
}

function bloqueProcedimientos(d) {
  const { empresa, mercado } = d.precio;
  const procs = new Map(mercado.procedimientos.map((x) => [x.procedimiento, { mercado: x.pct }]));
  for (const x of empresa.procedimientos) {
    procs.set(x.procedimiento, { ...procs.get(x.procedimiento), suyo: x.pct, n: x.expedientes });
  }
  const filas = [...procs.entries()].sort((a, b) => (b[1].suyo ?? -1) - (a[1].suyo ?? -1)
    || (b[1].mercado ?? -1) - (a[1].mercado ?? -1));
  if (!filas.length) return null;
  const el = bloqueAnalitica('Por qué puerta entra',
    'Procedimiento de lo que gana, frente a lo que se adjudica en el mercado', 'ficha-procedimiento');
  el.appendChild(leyendaFrente('ella'));
  const tope = Math.max(1, ...filas.flatMap(([, x]) => [x.suyo ?? 0, x.mercado ?? 0]));
  for (const [nombre, x] of filas) {
    el.appendChild(filaFrente({ nombre, suyo: x.suyo ?? null, mercado: x.mercado ?? null, tope,
      detalle: x.n ? plural(x.n, 'contrato', 'contratos') : '',
      formato: (v) => `${v} %`, quien: 'de lo que gana' }));
  }
  nota(metodo(el), `El mercado es lo adjudicado en el mismo ámbito (${fmtEntero(mercado.expedientes)} ` +
    `expedientes), también en el importe y la baja de arriba. Las medianas necesitan al menos ` +
    `${MINIMO_MEDIANA_FICHA} casos. Una baja más alta que la del mercado es que entra más barato.`);
  return el;
}

function bloqueRivales(d, ambito) {
  const { rivales, socios } = d.rivales;
  if (!rivales.length && !socios.length) return null;
  const el = bloqueAnalitica('Rivales y socios',
    'Quién más gana en sus clientes, y con quién va en UTE', 'ficha-rivales');
  if (rivales.length) {
    ranking(el, rivales.map((x) => ({
      nombre: nombreEmpresa(x.empresa), titulo: x.empresa, parte: x.organismos,
      detalle: plural(x.expedientes, 'contrato', 'contratos'),
      valor: plural(x.organismos, 'cliente en común', 'clientes en común'),
      alPulsar: () => abrirFicha('competidor', x.empresa, ambito) })));
  }
  if (socios.length) {
    el.appendChild(crear('h4', '', 'UTE en las que aparece'));
    tablaEscueta(el, socios.map((x) => [nombreEmpresa(x.empresa),
      plural(x.expedientes, 'contrato', 'contratos'), false,
      () => abrirFicha('competidor', x.empresa, ambito)]));
  }
  nota(metodo(el), '«En común» son los organismos donde las dos han ganado algo en este ámbito. ' +
    'Las UTE son las adjudicatarias cuyo nombre la incluye y dice UTE o unión temporal.');
  return el;
}

// Solo si hay algo que contar: a quien no marca lo que presenta le salía siempre vacía.
function bloqueDondeTeGano(d, ambito) {
  const t = d.donde_te_gano;
  if (!t.presentadas_adjudicadas && !t.incumbente_atado.length) return null;
  const el = bloqueAnalitica('Dónde te ha ganado', '¿Qué te ha quitado de lo que presentaste?',
    'ficha-te-gano');
  if (t.presentadas_adjudicadas) {
    titular(el, `${fmtEntero(t.ganadas_por_ella)} de ${fmtEntero(t.presentadas_adjudicadas)}`,
      'de lo que presentaste y ya está adjudicado');
  }
  for (const [titulo, items] of [['Se las llevó ella', t.le_gano],
    ['Las ganaste yendo con ella', t.juntos],
    ['Descartaste por «incumbente atado» donde ya tenía contrato', t.incumbente_atado]]) {
    if (!items.length) continue;
    el.appendChild(crear('h4', '', titulo));
    plegable(el, items.map((x) => filaContrato({ id: x.id, objeto: x.objeto, fecha: x.fecha,
      partes: [enlaceFicha(x.organo || '(sin órgano)', 'organismo', x.organo, ambito)] })),
      { que: 'las' });
  }
  nota(metodo(el), 'Sale de tu triaje, en cualquier ámbito. Lo de «incumbente atado» es aproximado: ' +
    'que tuviera un contrato anterior en ese organismo no prueba que fuera el de ese pliego.');
  return el;
}

function bloqueAdjudicaciones(d, ambito) {
  const el = aTodoAncho(bloqueAnalitica('Sus adjudicaciones',
    'De la más reciente a la más antigua', 'ficha-contratos'));
  plegable(el, d.contratos.map((x) => filaContrato({
    id: x.id, objeto: x.objeto, fecha: x.fecha_adjudicacion || ['—', 'sin fecha'],
    partes: [enlaceFicha(x.organo || '(sin órgano)', 'organismo', x.organo, ambito), x.ccaa,
             x.con_otras && `con ${plural(x.con_otras, 'empresa más', 'empresas más')}`],
    cifra: fmtImporte(x.importe),
    tituloCifra: x.con_otras
      ? `Su parte: lo ganó con ${plural(x.con_otras, 'empresa', 'empresas')} más y se reparte a `
        + `partes iguales. El expediente: ${fmtImporte(x.importe_expediente)}.` : '',
  })), { tope: 8, que: 'las' });
  if (d.contratos_total > d.contratos.length) {
    nota(el, `Y ${fmtEntero(d.contratos_total - d.contratos.length)} más, las más antiguas.`);
  }
  if (d.variantes.length > 1) nota(metodo(el, 'Razones sociales juntadas'), d.variantes.join(' · '));
  return el;
}

function pintarFichaCompetidor(cont, d, ambito) {
  const nombre = nombreEmpresa(d.empresa);
  $('vista-titulo').textContent = nombre;
  $('vista-sub').textContent = [
    nombre !== d.empresa ? d.empresa : '',
    d.nifs && d.nifs.length ? `NIF ${d.nifs.join(', ')}` : '',
    `ámbito: ${d.ambito}`,
  ].filter(Boolean).join(' · ');
  const c = d.cifras;
  const { empresa, mercado } = d.precio;
  const hay = (x, campo, n) => x[n] >= MINIMO_MEDIANA_FICHA && x[campo] !== null;
  const frente = (campo, n) => (hay(mercado, campo, n)
    ? { suyo: empresa[campo], mercado: mercado[campo] } : null);

  const arriba = pintarTitulares(d.titulares, FRASES_FICHA, 'ficha-');
  if (arriba) cont.appendChild(arriba);
  cont.appendChild(cifrasFicha([
    { etiqueta: 'Contratos ganados', valor: fmtEntero(c.ganados),
      pie: `en ${plural(c.organismos, 'organismo', 'organismos')}` +
        (c.comunidades ? ` de ${plural(c.comunidades, 'comunidad', 'comunidades')}` : '') },
    { etiqueta: 'Importe adjudicado', valor: fmtImporteCorto(c.importe),
      pie: 'su parte, si lo ganó con otras' },
    hay(empresa, 'importe_mediano', 'importes') && {
      etiqueta: 'Contrato mediano', valor: fmtImporteCorto(empresa.importe_mediano),
      pie: hay(mercado, 'importe_mediano', 'importes')
        ? `${fmtImporteCorto(mercado.importe_mediano)} en el mercado` : '',
      frente: frente('importe_mediano', 'importes') },
    hay(empresa, 'baja_mediana', 'baja_comparables') && {
      etiqueta: 'Baja mediana', valor: porcentaje(empresa.baja_mediana),
      pie: hay(mercado, 'baja_mediana', 'baja_comparables')
        ? `${porcentaje(mercado.baja_mediana)} en el mercado` : '',
      frente: frente('baja_mediana', 'baja_comparables') },
  ]));

  const anios = bloqueAnalitica('Año a año', '¿Gana más o menos que antes?', 'ficha-anios');
  anios.appendChild(columnas(d.por_anio.map((a) => ({
    etiqueta: a.anio, valor: a.expedientes,
    titulo: `${a.anio} · ${fmtImporteCorto(a.importe)}`,
    alPulsar: () => irADesglose({
      origen: 'competidor', bloque: 'anios', clave: a.anio, nombre: d.empresa,
      titulo: 'Año a año', elemento: `Lo que ganó en ${a.anio}` }),
    pista: pistaVer(a.expedientes),
  })), { serie: 'expedientes ganados', etiquetarTodo: true }));
  nota(anios, 'Por el año de adjudicación; si no se publicó, el de la primera publicación.');

  const donde = bloqueAnalitica('Dónde gana', '¿En qué comunidades se lleva los contratos?');
  if (!d.comunidades.length) {
    nota(donde, 'Ninguna adjudicación con comunidad publicada (TED no la publica).');
  } else {
    const valores = {};
    for (const x of d.comunidades) {
      valores[x.ccaa] = { valor: x.expedientes, n: x.expedientes,
                          detalle: fmtImporteCorto(x.importe) };
    }
    donde.appendChild(mapaBaldosas(valores, { alPulsar: (ccaa) => irADesglose({
      origen: 'competidor', bloque: 'comunidades', clave: ccaa, nombre: d.empresa,
      titulo: 'Dónde gana', elemento: `Lo que ganó en ${ccaa}` }) }));
  }
  cont.appendChild(filaPortada([anios, donde]));

  const clientes = bloqueAnalitica('A quién le vende', '¿Qué organismos le adjudican más?',
    'ficha-clientes');
  ranking(clientes, d.organismos.map((x) => ({
    nombre: x.organo, parte: x.expedientes, detalle: fmtImporteCorto(x.importe),
    valor: fmtEntero(x.expedientes),
    filas: [{ valor: plural(x.expedientes, 'contrato', 'contratos') },
            { valor: fmtImporteCorto(x.importe), nombre: 'su parte' }],
    alPulsar: () => abrirFicha('organismo', x.organo, ambito) })));
  if (c.organismos > d.organismos.length) {
    nota(clientes, `${fmtEntero(c.organismos)} organismos distintos en total.`);
  }

  cont.appendChild(mosaico([
    bloqueVencen(d, ambito, 'La ocasión de quitárselo: llama antes de que salga el pliego', true),
    clientes,
    bloqueRetencion(d, ambito), bloqueRivales(d, ambito),
    bloqueProcedimientos(d), bloqueDondeTeGano(d, ambito),
    bloqueAdjudicaciones(d, ambito),
  ]));
}

// --- La ficha de organismo ------------------------------------------------------------

// Cómo llamarle, en una línea y no en una tarjeta de formulario.
function tiraContacto(d) {
  const c = d.contacto || {};
  const caja = crear('div', 'contacto-tira');
  const dato = (etiqueta, nodo) => {
    const p = crear('div', 'contacto-dato');
    p.appendChild(crear('span', 'contacto-etiqueta', etiqueta));
    p.append(nodo);
    caja.appendChild(p);
  };
  const enlace = (href, texto) => {
    const a = crear('a', '', texto);
    a.href = href;
    return a;
  };
  if (c.telefono) dato('Teléfono', enlace(`tel:${c.telefono.replace(/\s+/g, '')}`, c.telefono));
  if (c.email) dato('Correo', enlace(`mailto:${c.email}`, c.email));
  if (c.web) dato('Web', enlaceExterno(c.web, c.web.replace(/^https?:\/\/(www\.)?|\/$/g, '')));
  if (c.perfil_url) dato('Perfil del contratante', enlaceExterno(c.perfil_url, 'Abrir en PLACSP'));
  if (c.dir3) dato('DIR3', crear('span', '', c.dir3));
  return caja.childNodes.length ? caja : null;
}

// Lo que licita con un ritmo conocido: la próxima vez que se espera.
function bloqueProximo(d) {
  const items = d.relicitaciones || [];
  if (!items.length) return null;
  const el = bloqueAnalitica('Lo próximo que debería sacar',
    'Lo que licita cada cierto tiempo, y cuándo le vuelve a tocar', 'ficha-proximo');
  const mes = (f) => MESES_CORTOS[Number(f.slice(5, 7)) - 1];
  plegable(el, items.map((r) => {
    const [a1, a2] = [r.desde.slice(0, 4), r.hasta.slice(0, 4)];
    const ya = r.retrasada || r.abierta;
    return filaContrato({
      id: r.id, objeto: r.objeto, cerca: ya,
      fecha: a1 === a2 ? [`${mes(r.desde)}–${mes(r.hasta)}`, a1]
        : [`${mes(r.desde)}–${mes(r.hasta)}`, `${a1}–${a2.slice(2)}`],
      partes: [r.motivo],
      pildora: pildora(r.retrasada ? 'se esperaba ya' : r.abierta ? 'debería salir ya'
        : `confianza ${r.confianza}`, { clase: `renueva ${ya ? 'cambia' : 'espera'}` }),
    });
  }), { tope: 4 });
  return el;
}

function bloqueProveedor(d, ambito) {
  const p = d.proveedor;
  if (!p.resueltos && !p.en_marcha.length) return null;
  const el = bloqueAnalitica('Cuando toca renovar', '¿Repite con la misma empresa o cambia?',
    'ficha-renueva');
  if (p.resueltos) {
    titular(el, `${fmtEntero(p.repite)} de ${fmtEntero(p.resueltos)}`,
      p.resueltos === 1 ? 'renovación con la misma empresa' : 'renovaciones con la misma empresa');
    if (p.repite && p.repite < p.resueltos) {
      el.appendChild(barraApilada([
        { nombre: 'Repite', valor: p.repite, clase: 'serie-1' },
        { nombre: 'Cambia', valor: p.resueltos - p.repite, clase: 'serie-gris' }]));
    }
  }
  listaRenovaciones(el, [[p.parejas.filter((x) => x.repite), ['repite', 'sigue']],
    [p.parejas.filter((x) => !x.repite), ['cambia', 'cambia']],
    [p.en_marcha, ['sin adjudicar todavía', 'espera']]], ambito, false);
  metodoSucesiones(el);
  return el;
}

function bloqueComoCompra(d) {
  const c = d.como_compra;
  const filas = [];
  if (c.duraciones >= MINIMO_MEDIANA_FICHA) {
    filas.push(['Duración de sus contratos', plural(c.duracion_mediana, 'mes', 'meses')]);
  }
  if (c.recorridos >= MINIMO_MEDIANA_FICHA) {
    filas.push(['De la publicación a la adjudicación', plural(c.dias_adjudicar, 'día', 'días')]);
  }
  if (c.lotes_sabidos) {
    filas.push(['Divide en lotes', `${fmtEntero(c.con_lotes)} de ${fmtEntero(c.lotes_sabidos)}`]);
  }
  if (!filas.length && !c.procedimientos.length) return null;
  const el = bloqueAnalitica('Cómo compra',
    'Por qué procedimiento, cuánto duran sus contratos y cuánto tarda en decidir', 'ficha-compra');
  const tope = Math.max(1, ...c.procedimientos.map((x) => x.expedientes));
  for (const x of c.procedimientos) {
    el.appendChild(filaBarra(x.procedimiento, 100 * x.expedientes / tope, `${x.pct} %`,
      { apilada: true, detalle: plural(x.expedientes, 'expediente', 'expedientes'),
        filas: [{ valor: plural(x.expedientes, 'expediente', 'expedientes'), nombre: `${x.pct} %` }],
        pista: pistaVer(x.expedientes),
        alPulsar: () => irADesglose({
          origen: 'organismo', bloque: 'procedimiento', clave: x.procedimiento,
          nombre: d.organo, titulo: 'Cómo compra', elemento: x.procedimiento }) }));
  }
  if (filas.length) tablaEscueta(el, filas);
  nota(metodo(el), `Las medianas necesitan al menos ${MINIMO_MEDIANA_FICHA} expedientes. Los días hasta ` +
    'adjudicar se miden como en la Analítica, sobre el cambio de estado publicado. Los lotes, ' +
    'sobre lo que viene de PLACSP o de Cataluña: TED no lo dice.');
  return el;
}

function bloqueConsultas(d) {
  const abiertas = d.como_compra.consultas_abiertas;
  if (!abiertas.length) return null;
  const el = bloqueAnalitica('Consultas previas abiertas',
    'El aviso más temprano: pregunta al mercado antes de escribir el pliego', 'ficha-consultas');
  plegable(el, abiertas.map((x) => filaContrato({ id: x.id, objeto: x.objeto, fecha: x.fecha })),
           { que: 'las' });
  return el;
}

function bloqueQueDecide(d) {
  const { criterios: cr, competencia: cp } = d;
  if (!cr.mezcla.suficiente && !cp.sabidos) return null;
  const el = bloqueAnalitica('Qué decide',
    'Cuánto pesa el precio en sus pliegos y cuántas empresas se presentan', 'ficha-decide');
  if (cr.mezcla.suficiente) {
    titular(el, `${Math.round(cr.mezcla.precio)} %`,
      `es precio, de media en ${fmtEntero(cr.mezcla.expedientes)} pliegos`);
    el.appendChild(barraApilada([
      { nombre: 'Precio', valor: cr.mezcla.precio, clase: 'serie-1' },
      { nombre: 'Técnica automática', valor: cr.mezcla.tecnico_auto, clase: 'tono-2' },
      { nombre: 'Juicio de valor', valor: cr.mezcla.subjetivo, clase: 'tono-3' },
    ], { soloPct: true }));
  }
  const filas = [];
  if (cp.mediana_ofertas !== null) {
    filas.push(['Ofertas por expediente, de mediana', fmtDecimal(cp.mediana_ofertas,
      Number.isInteger(cp.mediana_ofertas) ? 0 : 1)]);
  }
  if (cp.sabidos) {
    filas.push(['Con una sola oferta', `${fmtEntero(cp.oferta_unica)} de ${fmtEntero(cp.sabidos)}`]);
  }
  if (cp.comparables_precio) {
    filas.push(['Gana una oferta que no es la más barata',
      `${fmtEntero(cp.gana_tecnica)} de ${fmtEntero(cp.comparables_precio)}`]);
  }
  if (cr.mezcla.suficiente) {
    filas.push(['Pliegos que solo miran el precio',
      `${fmtEntero(cr.solo_precio)} de ${fmtEntero(cr.sabidos)}`]);
  }
  if (filas.length) tablaEscueta(el, filas);
  return el;
}

// Histórico de bajas por tipo de servicio (ver `radar/bajas.py`): lo que rebaja este
// organismo en cada temática, con el mercado de esa temática al lado.
function bloqueBajas(d) {
  const b = d.bajas;
  const filas = b ? [b.total, ...b.por_categoria].filter((f) => f.mediana !== null) : [];
  if (!filas.length) return null;
  const el = bloqueAnalitica('Bajas por tipo de servicio',
    'Cuánto por debajo del presupuesto adjudica, frente al resto', 'ficha-bajas',
    { alcance: 'Toda la IT' });
  conAyuda(el.querySelector('h3'), AYUDA_BAJA);
  el.appendChild(leyendaFrente('este organismo'));
  const tope = Math.max(1, ...filas.flatMap((f) => [f.mediana, f.mercado ?? 0]));
  for (const f of filas) {
    el.appendChild(filaFrente({ nombre: f.nombre, suyo: f.mediana, mercado: f.mercado, tope,
      detalle: plural(f.comparables, 'contrato', 'contratos'), formato: porcentaje,
      quien: 'este organismo' }));
  }
  nota(metodo(el), 'Baja = cuánto por debajo del presupuesto (sin IVA) se adjudicó, en mediana. ' +
    `Hacen falta al menos ${b.minimo} contratos; los tipos con menos no salen. Un expediente ` +
    'cuenta en cada tipo de servicio que tenga. Fuera los adjudicados por lo mismo que se ' +
    'licitó, los sobrecostes, las bajas de más del 50 % (precios unitarios) y los anuncios de ' +
    'PLACSP con varios lotes, que comparan el primer lote con el total. Siempre sobre toda la ' +
    'IT, sea cual sea el ámbito de la ficha.');
  return el;
}

function bloqueExpedientes(d, ambito) {
  if (!d.anteriores.length) return null;
  const el = aTodoAncho(bloqueAnalitica('Sus expedientes',
    'Lo que ya no está en plazo, de lo más reciente a lo más antiguo', 'ficha-expedientes'));
  plegable(el, d.anteriores.map((x) => filaContrato({
    id: x.id, objeto: x.objeto, fecha: x.fecha_publicacion || ['—', 'sin fecha'],
    partes: [x.adjudicatario && empresasBreves(x.adjudicatario, ambito), x.procedimiento],
    pildora: x.adjudicatario ? null : pildora('sin adjudicatario publicado', { clase: 'renueva espera' }),
    cifra: fmtImporte(x.importe_adjudicacion || x.importe_sin_iva || x.importe),
  })), { tope: 8 });
  if (d.anteriores_total > d.anteriores.length) {
    nota(el, `Y ${fmtEntero(d.anteriores_total - d.anteriores.length)} más, los más antiguos.`);
  }
  return el;
}

function pintarFichaOrganismo(cont, d, ambito) {
  const cto = d.contacto || {};
  $('vista-sub').textContent = [
    cto.nivel_admin || '',
    cto.organo_padre && cto.organo_padre !== d.organo ? cto.organo_padre : '',
    d.nifs.length ? `NIF ${d.nifs.join(', ')}` : '',
    d.comunidades.join(', '),
    `ámbito: ${d.ambito}`,
  ].filter(Boolean).join(' · ');
  const c = d.cifras;
  const comp = d.competencia;
  const periodo = !d.desde ? '' : d.desde === d.hasta ? ` en ${d.desde}` : ` desde ${d.desde}`;
  for (const parte of [
    pintarTitulares(d.titulares, FRASES_FICHA, 'ficha-'),
    cifrasFicha([
      { etiqueta: 'Expedientes', valor: fmtEntero(c.expedientes),
        pie: `${plural(c.abiertos, 'abierto', 'abiertos')} ahora · ` +
          `${plural(c.adjudicados, 'adjudicado', 'adjudicados')}` },
      { etiqueta: 'Importe mediano', valor: fmtImporteCorto(c.importe_mediano),
        pie: 'el mayor publicado de cada uno' },
      c.baja_comparables >= MINIMO_MEDIANA_FICHA && {
        etiqueta: 'Baja mediana', valor: porcentaje(c.baja_mediana),
        pie: d.baja_mercado !== null ? `${porcentaje(d.baja_mercado)} en el mercado`
          : `de ${fmtEntero(c.baja_comparables)} adjudicaciones comparables`,
        frente: d.baja_mercado !== null
          ? { suyo: c.baja_mediana, mercado: d.baja_mercado } : null },
      comp.sabidos >= MINIMO_MEDIANA_FICHA && {
        etiqueta: 'Con una sola oferta',
        valor: `${Math.round(100 * comp.oferta_unica / comp.sabidos)} %`,
        pie: `${fmtEntero(comp.oferta_unica)} de ${fmtEntero(comp.sabidos)} adjudicados` },
      c.plazo_expedientes >= MINIMO_MEDIANA_FICHA && {
        etiqueta: 'Plazo para presentar', valor: `${c.plazo_mediano} días`, pie: 'de mediana' },
    ]),
    tiraContacto(d),
  ]) {
    if (parte) cont.appendChild(parte);
  }

  if (d.abiertos.length) {
    const abiertos = bloqueAnalitica('Lo que tiene abierto', '¿Qué se le puede presentar hoy?',
      'ficha-abiertos');
    plegable(abiertos, d.abiertos.map((it) => tarjeta(it)), { clase: 'lista', que: 'las' });
    cont.appendChild(abiertos);
  }

  const meses = bloqueAnalitica('Cuándo publica',
    `¿En qué meses saca sus expedientes? Por mes de primera publicación${
      d.desde && d.desde !== d.hasta ? `, de ${d.desde} a ${d.hasta}` : periodo}`);
  meses.appendChild(columnas(d.meses.map((m) => ({
    etiqueta: MESES_CORTOS[m.mes - 1], valor: m.expedientes,
    alPulsar: m.expedientes ? () => irADesglose({
      origen: 'organismo', bloque: 'meses', clave: String(m.mes).padStart(2, '0'),
      nombre: d.organo, titulo: 'Cuándo publica', elemento: MESES_LARGOS[m.mes - 1] }) : null,
    pista: d.desde !== d.hasta ? `${pistaVer(m.expedientes)}, año a año` : pistaVer(m.expedientes),
  })), { serie: 'expedientes', etiquetarTodo: true }));

  const gana = bloqueAnalitica('Quién gana aquí', '¿A quién le adjudica, y cuántas veces?',
    'ficha-gana');
  const { empresas, distintas } = d.adjudicatarios;
  if (!empresas.length) {
    nota(gana, 'Ningún expediente adjudicado con empresa publicada.');
  } else {
    ranking(gana, empresas.map((e) => ({
      nombre: nombreEmpresa(e.empresa), titulo: e.empresa, parte: e.contratos,
      detalle: fmtImporteCorto(e.importe), valor: fmtEntero(e.contratos),
      filas: [{ valor: plural(e.contratos, 'contrato', 'contratos') },
              { valor: fmtImporteCorto(e.importe), nombre: 'en total' }],
      alPulsar: () => abrirFicha('competidor', e.empresa, ambito) })), 'las');
    if (distintas > empresas.length) {
      nota(gana, `${fmtEntero(distintas)} empresas distintas en total.`);
    }
  }
  nota(metodo(gana), 'El órgano es el que firma, tal como lo publica la fuente: una misma agencia ' +
    'puede tener varias fichas, una por firmante.');

  const partners = bloquePartnersOrgano(d);
  if (partners) cont.appendChild(partners);

  // En mosaico, como el detalle de la Analítica: dos columnas sin los huecos de las filas.
  cont.appendChild(mosaico([
    meses, bloqueProximo(d),
    gana, bloqueVencen(d, ambito, 'Qué contratos suyos se acaban y quién los tiene ahora'),
    bloqueConsultas(d), bloqueProveedor(d, ambito),
    bloqueQueDecide(d), bloqueComoCompra(d), bloqueBajas(d),
    bloqueExpedientes(d, ambito),
  ]));
}

// --- Desglose: de una barra a sus expedientes ----------------------------------------
//
// Cada columna, baldosa, celda o barra de un gráfico lleva a los expedientes que cuenta,
// en una pantalla propia y con «Volver» al gráfico, a la misma altura. La lista la arma el
// servidor con la MISMA función que el gráfico (`radar/desglose.py`): el número de arriba es
// el del tooltip que se acaba de ver, no uno parecido. Por eso no se manda a la Bandeja:
// no sabe filtrar por mes, tramo, CPV ni empresa, y con una temática no tiene esas fichas.

const LIMITE_DESGLOSE = 100;

// De dónde se viene: qué pestaña queda resaltada y cómo se llama en la cabecera. Las
// fichas se llaman como su órgano o su empresa.
const ORIGENES_DESGLOSE = {
  analitica: { padre: 'analitica', nombre: 'Analítica' },
  organismo: { padre: 'organismos' },
  competidor: { padre: 'adjudicatarios' },
  vencimientos: { padre: 'vencimientos', nombre: 'Vencimientos' },
};

const SINGULAR = { expedientes: 'expediente', contratos: 'contrato', consultas: 'consulta',
                   renovaciones: 'renovación' };

// `d`: { origen, bloque, clave, nombre?, titulo (del gráfico), elemento (lo pulsado),
// unidad? ('expedientes'), periodo? }. El ámbito y el rango los pone el sitio de origen,
// que es el que ha pintado el número: con otros, la lista no cuadraría con él.
function irADesglose(d) {
  let ambito = '';
  let desde = '';
  let periodo = d.periodo || '';
  if (d.origen === 'analitica') {
    ambito = ambitoAnalitica;
    const rango = rangosAnalitica().find((r) => r.clave === rangoAnalitica);
    desde = rango.desde;
    if (d.periodo === undefined) periodo = rango.etiqueta;
  } else if (d.origen === 'vencimientos') {
    ambito = perfilVencimiento ? `perfil:${perfilVencimiento}` : '';
  } else if (fichaActual) {
    ambito = fichaActual.ambito;
  }
  const origen = ORIGENES_DESGLOSE[d.origen];
  mostrarVista('desglose', { ficha: {
    tipo: 'desglose', nombre: `${d.titulo} · ${d.elemento}`, ambito, padre: origen.padre,
    desglose: { origen: d.origen, bloque: d.bloque, clave: String(d.clave),
                nombre: d.nombre || '', desde },
    textos: { de: origen.nombre || d.nombre, titulo: d.titulo, elemento: d.elemento,
              unidad: d.unidad || 'expedientes', periodo },
  } });
}

// La cifra que mete a cada expediente en lo pulsado, que no siempre es la de su tarjeta: el
// importe de un tramo es el MAYOR publicado del expediente, y la tarjeta enseña el del
// último anuncio.
function textoDato(x) {
  if (!x) return '';
  if (x.unidad === 'eur') {
    return `${x.texto}: ${fmtImporte(x.valor)}` + (x.fecha ? ` · ${fmtFecha(x.fecha)}` : '');
  }
  if (x.unidad === 'pct') return `${fmtDecimal(x.valor)} % ${x.texto}`;
  if (x.unidad === 'dias') {
    return `${fmtEntero(x.valor)} ${x.valor === 1 ? x.texto.replace(/^días/, 'día') : x.texto}`;
  }
  if (x.fecha) return `${x.texto} el ${fmtFecha(x.fecha)}`;
  return x.texto || '';
}

function textoGrupo(g) {
  if (/^\d{4}$/.test(g.clave)) return `en ${g.clave}`;
  if (g.clave === 'dentro') return 'que suman en el mapa y en las barras de importe';
  if (g.clave === 'fuera') return 'de más de 50 M€, que solo cuentan en las barras de número';
  return g.titulo || g.clave;
}

let pasadaDesglose = 0;
let desgloseCargados = 0;
let desgloseGrupo;

async function cargarDesglose(mas = false) {
  const f = fichaActual;
  if (!f || f.tipo !== 'desglose') return;
  const x = f.desglose;
  const t = f.textos;
  const pasada = mas ? pasadaDesglose : ++pasadaDesglose;
  const cont = $('lista-desglose');
  $('vista-titulo').textContent = t.elemento.charAt(0).toUpperCase() + t.elemento.slice(1);
  $('vista-sub').textContent = [`${t.de} › ${t.titulo}`, t.periodo].filter(Boolean).join(' · ');
  if (!mas) {
    desgloseCargados = 0;
    desgloseGrupo = undefined;
    $('desglose-resumen').textContent = '';
    $('desglose-mas').hidden = true;
  }
  const carga = mas ? null : empezarCarga('lista-desglose', esMercado(f.ambito)
    ? 'Buscando… con una temática, la primera vez tarda unos segundos' : 'Buscando…',
    { tipo: 'lista' });
  const p = ponerAmbito(new URLSearchParams({
    origen: x.origen, bloque: x.bloque, clave: x.clave,
    offset: desgloseCargados, limite: LIMITE_DESGLOSE,
  }), f.ambito);
  if (x.nombre) p.set('nombre', x.nombre);
  if (x.desde) p.set('desde', x.desde);
  let d;
  try {
    d = await pedirJSON('/api/desglose?' + p);
  } catch {
    if (pasada === pasadaDesglose && (!carga || carga.terminar())) {
      cont.appendChild(crear('p', 'vacio', 'No se ha podido cargar la lista.'));
    }
    return;
  }
  if (pasada !== pasadaDesglose || (carga && !carga.terminar())) return;
  tooltip().hidden = true;
  if (d.error) {
    cont.appendChild(crear('p', 'vacio', d.error));
    return;
  }
  if (!mas) {
    $('vista-sub').textContent = [`${t.de} › ${t.titulo}`, `ámbito: ${d.ambito}`, t.periodo]
      .filter(Boolean).join(' · ');
    pintarResumenDesglose(d, t);
    if (!d.items.length) cont.appendChild(crear('p', 'vacio', 'No queda nada aquí: la base ha cambiado desde que se pintó el gráfico.'));
  }
  const titulos = Object.fromEntries(d.grupos.map((g) => [g.clave, g]));
  for (const it of d.items) {
    if (it.grupo !== desgloseGrupo) {
      desgloseGrupo = it.grupo;
      const g = titulos[it.grupo];
      if (g && g.titulo) {
        const cab = crear('h4', 'desglose-grupo', g.titulo);
        cab.appendChild(crear('span', 'desglose-grupo-n', fmtEntero(g.total)));
        cont.appendChild(cab);
      }
    }
    pintarItemDesglose(cont, it, f.ambito);
  }
  desgloseCargados += d.items.length;
  $('desglose-mas').hidden = !d.hay_mas;
}

function pintarResumenDesglose(d, t) {
  const r = $('desglose-resumen');
  r.textContent = '';
  r.appendChild(crear('strong', '', fmtEntero(d.total)));
  r.appendChild(document.createTextNode(
    ` ${d.total === 1 ? (SINGULAR[t.unidad] || t.unidad) : t.unidad}`));
  if (d.grupos.length > 1) {
    r.appendChild(document.createTextNode(
      ': ' + d.grupos.map((g) => `${fmtEntero(g.total)} ${textoGrupo(g)}`).join(', ')));
  }
  r.appendChild(document.createTextNode('.'));
}

// Cada cosa con su tarjeta de siempre: la de la Bandeja, la de Vencimientos (con
// «Seguir») o la fila de una renovación, con el contrato de antes y el de ahora.
function pintarItemDesglose(cont, it, ambito) {
  if (it.forma === 'pareja') {
    let lista = cont.lastElementChild;
    if (!lista || !lista.classList.contains('contratos')) {
      lista = crear('div', 'contratos');
      cont.appendChild(lista);
    }
    const estado = it.repite === null ? ['sin adjudicar todavía', 'espera']
      : it.repite ? ['repite', 'sigue'] : ['cambia', 'cambia'];
    lista.appendChild(filaRenovacion(it, estado, ambito, true));
    return;
  }
  const el = it.forma === 'prospecto' ? tarjetaProspecto(it, tipoProspecto(it)) : tarjeta(it);
  const texto = it.forma === 'prospecto' ? '' : textoDato(it.dato);
  if (texto) {
    const detalle = it.dato.detalle;
    const pista = detalle
      ? `presupuesto ${fmtImporte(detalle.presupuesto)} → adjudicado ${fmtImporte(detalle.adjudicado)}`
      : 'Lo que la mete en lo que has pulsado del gráfico';
    el.querySelector('.meta').prepend(pildora(texto, { clase: 'dato-desglose', titulo: pista }));
  }
  cont.appendChild(el);
}

$('desglose-mas').addEventListener('click', () => cargarDesglose(true));
