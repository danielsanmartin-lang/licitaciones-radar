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
  el.prepend(botonEstrella('empresa', e.empresa, e.favorito));
  // Una UTE con un partner dentro lleva la etiqueta; el botón es para marcar a la empresa.
  if (e.con_partner && !e.partner) {
    el.querySelector('.organo').append(' · ', pildoraPartner(e.con_partner));
  }
  const marca = crear('button', 'marca-partner');
  alternarPartner(marca, e.empresa, e.partner, ['Partner', '✓ Partner']);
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

async function cambiarFavorito(tipo, nombre, favorito) {
  const r = await fetch('/api/favoritos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tipo, nombre, favorito }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'No se ha podido guardar el favorito.');
  favoritosActuales = d;
  pintarFavoritos(tipo);
}

// La estrella de cada fila. No abre la ficha: la fila sí.
function botonEstrella(tipo, nombre, activo) {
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
      await cambiarFavorito(tipo, nombre, !marcado);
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

async function cambiarPartner(nombre, partner) {
  const r = await fetch('/api/partners', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nombre, partner }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'No se ha podido guardar el partner.');
  partnersActuales = d.items;
  pintarPartners();
}

// Un botón que marca o desmarca a la empresa. `textos`: [sin marcar, marcado]. No abre
// la ficha, aunque esté dentro de una fila que sí la abre.
function alternarPartner(b, nombre, activo, textos) {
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
      await cambiarPartner(nombre, !marcado);
      marcado = !marcado;
      pintar();
      avisarToast(marcado ? 'Marcada como partner' : 'Quitada de los partners');
    } catch { /* se queda como estaba, que es la verdad */ }
  };
}

// El botón de la cabecera de la ficha. `nombre` es el de la ficha y no el pulsado: en la
// de una empresa, la razón social más larga de las que se juntan.
function pintarFavoritoFicha(tipoFicha, nombre, activo) {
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
      await cambiarFavorito(tipo, nombre, !marcado);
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
  $(`${f.tipo}-ambito`).value = f.ambito;
  $(`${f.tipo}-favorito`).hidden = true;
  $('competidor-partner').hidden = true;
  $('vista-titulo').textContent = f.nombre;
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
  pintarFavoritoFicha(f.tipo, f.tipo === 'organismo' ? d.organo : d.empresa, d.favorito);
  if (f.tipo === 'competidor') {
    alternarPartner($('competidor-partner'), d.empresa, d.partner,
                    ['Marcar como partner', '✓ Partner']);
  }
  if (f.tipo === 'organismo') pintarFichaOrganismo(cont, d, f.ambito);
  else pintarFichaCompetidor(cont, d, f.ambito);
}

function filaCifras(cifras) {
  const fila = crear('div', 'cifras-clave');
  for (const [etiqueta, valor, pie] of cifras.filter(Boolean)) {
    const c = crear('div', 'cifra-clave fija');
    c.appendChild(ayudaSiBaja(crear('span', 't', etiqueta), etiqueta));
    c.appendChild(crear('span', 'n', valor));
    if (pie) c.appendChild(crear('span', 's', pie));
    fila.appendChild(c);
  }
  return fila;
}

// Una mediana de dos casos no es una mediana: por debajo de tres no se enseña.
const MINIMO_MEDIANA_FICHA = 3;


// Los contratos que vencen: con el incumbente enlazado, que es la llamada que se hace.
// `conOrgano` en la del competidor: allí cada contrato es de un organismo distinto.
function bloqueVencen(d, ambito, pregunta, conOrgano = false) {
  const el = bloqueAnalitica('Qué vence', pregunta);
  if (!d.vencen.length) {
    nota(el, `Nada con fecha de fin en los próximos ${d.meses_vencen} meses.`);
    return el;
  }
  titular(el, d.vencen.length.toLocaleString('es-ES'), `en ${d.meses_vencen} meses`);
  const lista = crear('div', 'lista-ficha');
  for (const v of d.vencen.slice(0, 20)) {
    const fila = crear('div', 'fila-ficha');
    fila.appendChild(enlaceTexto(v.objeto || '(sin objeto)', v.id));
    fila.appendChild(crear('span', 'cifra', `vence ${fmtFecha(v.fecha_fin)}`));
    const origen = pildoraOrigenFin(v);
    if (origen) fila.appendChild(origen);
    const det = crear('span', 'detalle');
    det.appendChild(document.createTextNode(`${fmtImporte(v.importe)} · `));
    det.appendChild(enlacesEmpresas(v.adjudicatario, ambito));
    if (conOrgano && v.organo) {
      det.appendChild(document.createTextNode(' · '));
      det.appendChild(enlaceFicha(v.organo, 'organismo', v.organo, ambito));
    }
    fila.appendChild(det);
    lista.appendChild(fila);
  }
  el.appendChild(lista);
  if (d.vencen.length > 20) nota(el, `Y ${d.vencen.length - 20} más.`);
  return el;
}

// El objeto de un contrato, que abre la ficha de la licitación.
function enlaceTexto(texto, id) {
  const b = crear('button', 'enlace-ficha objeto', texto);
  b.addEventListener('click', () => abrirPanel(id));
  return b;
}

function bloqueTarjetas(titulo, pregunta, items, vacio, resto = 0) {
  const el = bloqueAnalitica(titulo, pregunta);
  if (!items.length) {
    nota(el, vacio);
    return el;
  }
  const lista = crear('div', 'lista');
  for (const it of items) lista.appendChild(tarjeta(it));
  el.appendChild(lista);
  if (resto > 0) nota(el, `Y ${resto.toLocaleString('es-ES')} más, los más antiguos.`);
  return el;
}

// --- Bloques de «quién repite» y de precio, compartidos por las dos fichas ----------
//
// Las renovaciones las empareja el servidor (`_sucesiones`): mismo órgano, objeto
// parecido y publicada al menos tres meses después. Aquí solo se cuentan y se enlazan.

// Las empresas de un lado de la pareja, cada una enlazada a su ficha.
function empresasEnlazadas(lado, ambito) {
  const frag = document.createDocumentFragment();
  lado.empresas.forEach((e, i) => {
    if (i) frag.appendChild(document.createTextNode(' / '));
    frag.appendChild(enlaceFicha(e.nombre, 'competidor', e.nombre, ambito));
  });
  if (!lado.empresas.length) frag.appendChild(document.createTextNode('sin adjudicar todavía'));
  return frag;
}

// Una renovación: el contrato nuevo (que abre su ficha), su fecha y quién lo tenía antes y
// quién ahora. `conOrgano` en la del competidor, donde cada una es de un órgano distinto.
function filaSucesion(p, ambito, conOrgano) {
  const fila = crear('div', 'fila-ficha');
  fila.appendChild(enlaceTexto(p.siguiente.objeto || '(sin objeto)', p.siguiente.id));
  fila.appendChild(crear('span', 'cifra', fmtFecha(p.siguiente.fecha)));
  const det = crear('span', 'detalle');
  if (conOrgano) {
    det.appendChild(enlaceFicha(p.organo, 'organismo', p.organo, ambito));
    det.appendChild(document.createTextNode(' · '));
  }
  det.appendChild(document.createTextNode('antes: '));
  det.appendChild(empresasEnlazadas(p.previo, ambito));
  det.appendChild(document.createTextNode(' → ahora: '));
  det.appendChild(empresasEnlazadas(p.siguiente, ambito));
  fila.appendChild(det);
  return fila;
}

function listaSucesiones(el, titulo, pares, ambito, conOrgano, tope = 10) {
  if (!pares.length) return;
  el.appendChild(crear('h4', '', titulo));
  const lista = crear('div', 'lista-ficha');
  for (const p of pares.slice(0, tope)) lista.appendChild(filaSucesion(p, ambito, conOrgano));
  el.appendChild(lista);
  if (pares.length > tope) nota(el, `Y ${pares.length - tope} más.`);
}

function metodoSucesiones(el) {
  const m = metodo(el);
  nota(m, 'La fuente no dice qué contrato renueva a cuál, así que se deduce: el mismo ' +
          'órgano, publicado al menos tres meses después y con un objeto parecido (palabras ' +
          'en común). De los candidatos se toma el más parecido, y cada contrato se empareja ' +
          'una sola vez. Es una aproximación: dos contratos parecidos del mismo órgano no ' +
          'siempre son el mismo servicio.');
  return m;
}

function bloqueRetencion(d, ambito) {
  const el = bloqueAnalitica('Clientes que retiene y que pierde',
    '¿Cuando le toca renovar, se queda el contrato?');
  const r = d.retencion;
  if (!r.resueltos && !r.ganados_a_otros.length && !r.en_marcha.length) {
    nota(el, 'Ninguno de sus contratos tiene todavía una renovación identificada en este ámbito.');
    metodoSucesiones(el);
    return el;
  }
  if (r.resueltos) {
    titular(el, `${fmtEntero(r.retenidos)} de ${fmtEntero(r.resueltos)}`,
      r.resueltos === 1 ? 'renovación que se quedó' : 'renovaciones que se quedó');
  }
  listaSucesiones(el, 'Los que perdió', r.perdidos, ambito, true);
  listaSucesiones(el, 'Los que ganó a otro', r.ganados_a_otros, ambito, true);
  listaSucesiones(el, 'Renovación en marcha', r.en_marcha, ambito, true);
  metodoSucesiones(el);
  return el;
}

// Una tabla de tres columnas con cabecera: lo de la empresa al lado de lo del mercado.
function tablaComparada(el, cabecera, filas) {
  const tabla = crear('table', 'tabla-escueta tabla-comparada');
  const thead = crear('thead');
  const tr = crear('tr');
  cabecera.forEach((t, i) => tr.appendChild(crear('th', i ? 'num' : '', t)));
  thead.appendChild(tr);
  tabla.appendChild(thead);
  const cuerpo = crear('tbody');
  for (const fila of filas) {
    const f = crear('tr');
    fila.forEach((t, i) => f.appendChild(i ? crear('td', 'num', t) : ayudaSiBaja(crear('td', '', t), t)));
    cuerpo.appendChild(f);
  }
  tabla.appendChild(cuerpo);
  el.appendChild(tabla);
  return tabla;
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
    return `Encaja ${cual}${nombre ? ` · ${nombre.slice(0, 90)}` : ''}${importe}${total}`;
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

// Histórico de bajas por tipo de servicio (ver `radar/bajas.py`): lo que rebaja este
// organismo en cada temática, con el mercado de esa temática al lado.
function bloqueBajas(d) {
  const el = bloqueAnalitica('Bajas por tipo de servicio',
    '¿Cuánto por debajo del presupuesto adjudica, en lo tuyo y frente al resto?');
  conAyuda(el.querySelector('h3'), AYUDA_BAJA);
  const b = d.bajas;
  if (!b) {
    nota(el, 'Ningún expediente de IT adjudicado con los dos importes publicados.');
    return el;
  }
  const pct = (v) => (v === null || v === undefined ? '—' : `${fmtDecimal(v)} %`);
  const filas = [b.total, ...b.por_categoria].map((f) =>
    [f.nombre, pct(f.mediana), fmtEntero(f.comparables), pct(f.mercado)]);
  tablaComparada(el, ['', 'Este organismo', 'Contratos', 'Mercado'], filas);
  const m = metodo(el);
  nota(m, 'Baja = cuánto por debajo del presupuesto (sin IVA) se adjudicó, en mediana. ' +
          `Hacen falta al menos ${b.minimo} contratos; con menos sale «—». Un expediente ` +
          'cuenta en cada tipo de servicio que tenga. Fuera los adjudicados por lo mismo ' +
          'que se licitó, los sobrecostes, las bajas de más del 50 % (precios unitarios) ' +
          'y los anuncios de PLACSP con varios lotes, que comparan el primer lote con el ' +
          'total. Siempre sobre toda la IT, sea cual sea el ámbito de la ficha.');
  return el;
}

function bloquePrecio(d) {
  const el = bloqueAnalitica('Precio y tamaño frente al mercado',
    '¿Compite en precio? ¿En qué tamaño de contrato juega?');
  const ella = d.precio.empresa;
  const mercado = d.precio.mercado;
  const mediana = (x, campo, n, formato) =>
    (x[n] >= MINIMO_MEDIANA_FICHA && x[campo] !== null) ? formato(x[campo]) : '—';
  tablaComparada(el, ['', 'Ella', 'Mercado'], [
    ['Importe mediano',
     mediana(ella, 'importe_mediano', 'importes', fmtImporteCorto),
     mediana(mercado, 'importe_mediano', 'importes', fmtImporteCorto)],
    ['Baja mediana',
     mediana(ella, 'baja_mediana', 'baja_comparables', (v) => `${fmtDecimal(v)} %`),
     mediana(mercado, 'baja_mediana', 'baja_comparables', (v) => `${fmtDecimal(v)} %`)],
  ]);
  const procs = new Map(mercado.procedimientos.map((x) => [x.procedimiento, [null, x.pct]]));
  for (const x of ella.procedimientos) {
    procs.set(x.procedimiento, [x.pct, (procs.get(x.procedimiento) || [])[1] ?? null]);
  }
  const filas = [...procs.entries()]
    .sort((a, b) => (b[1][0] ?? -1) - (a[1][0] ?? -1) || (b[1][1] ?? -1) - (a[1][1] ?? -1))
    .map(([nombre, [suyo, total]]) =>
      [nombre, suyo === null ? '—' : `${suyo} %`, total === null ? '—' : `${total} %`]);
  if (filas.length) {
    el.appendChild(crear('h4', '', 'Por qué procedimiento gana'));
    tablaComparada(el, ['', 'Ella', 'Mercado'], filas);
  }
  const m = metodo(el);
  nota(m, `El mercado es lo adjudicado en el mismo ámbito (${fmtEntero(mercado.expedientes)} ` +
          `expedientes). Las medianas necesitan al menos ${MINIMO_MEDIANA_FICHA} casos; con ` +
          `menos sale «—». Una baja más alta que la del mercado es que entra más barato.`);
  return el;
}

function bloqueRivales(d, ambito) {
  const el = bloqueAnalitica('Rivales y socios',
    '¿Quién más gana en sus clientes, y con quién va en UTE?');
  const { rivales, socios } = d.rivales;
  if (!rivales.length) {
    nota(el, 'Nadie más gana en sus organismos dentro de este ámbito.');
  } else {
    const tope = Math.max(1, ...rivales.map((x) => x.organismos));
    for (const x of rivales) {
      el.appendChild(filaBarra(x.empresa, 100 * x.organismos / tope,
        `${fmtEntero(x.organismos)} en común · ${fmtEntero(x.expedientes)} contratos`,
        { apilada: true, alPulsar: () => abrirFicha('competidor', x.empresa, ambito) }));
    }
  }
  if (socios.length) {
    el.appendChild(crear('h4', '', 'UTE en las que aparece'));
    const lista = crear('div', 'lista-ficha');
    for (const x of socios) {
      const fila = crear('div', 'fila-ficha');
      fila.appendChild(enlaceFicha(x.empresa, 'competidor', x.empresa, ambito));
      fila.appendChild(crear('span', 'cifra', `${fmtEntero(x.expedientes)} contratos`));
      lista.appendChild(fila);
    }
    el.appendChild(lista);
  }
  const m = metodo(el);
  nota(m, '«En común» son los organismos donde las dos han ganado algo en este ámbito. Las ' +
          'UTE son las adjudicatarias cuyo nombre la incluye y dice UTE o unión temporal.');
  return el;
}

function bloqueDondeTeGano(d, ambito) {
  const el = bloqueAnalitica('Dónde te ha ganado',
    '¿Qué te ha quitado de lo que presentaste?');
  const t = d.donde_te_gano;
  if (!t.presentadas_adjudicadas && !t.incumbente_atado.length) {
    nota(el, 'Nada de lo que has marcado como «Presentada» está adjudicado todavía, y no has ' +
             'descartado nada por «incumbente atado» en sus organismos.');
    return el;
  }
  if (t.presentadas_adjudicadas) {
    titular(el, `${fmtEntero(t.ganadas_por_ella)} de ${fmtEntero(t.presentadas_adjudicadas)}`,
      'de lo que presentaste y ya está adjudicado');
  }
  const fila = (x) => {
    const f = crear('div', 'fila-ficha');
    f.appendChild(enlaceTexto(x.objeto || '(sin objeto)', x.id));
    f.appendChild(crear('span', 'cifra', fmtFecha(x.fecha)));
    const det = crear('span', 'detalle');
    det.appendChild(enlaceFicha(x.organo || '(sin órgano)', 'organismo', x.organo, ambito));
    f.appendChild(det);
    return f;
  };
  for (const [titulo, items] of [['Se las llevó ella', t.le_gano],
    ['Descartaste por «incumbente atado» donde ya tenía contrato', t.incumbente_atado]]) {
    if (!items.length) continue;
    el.appendChild(crear('h4', '', titulo));
    const lista = crear('div', 'lista-ficha');
    items.slice(0, 10).forEach((x) => lista.appendChild(fila(x)));
    el.appendChild(lista);
  }
  const m = metodo(el);
  nota(m, 'Sale de tu triaje, en cualquier ámbito. Lo de «incumbente atado» es aproximado: ' +
          'que tuviera un contrato anterior en ese organismo no prueba que fuera el de ese pliego.');
  return el;
}

function bloqueProveedor(d, ambito) {
  const el = bloqueAnalitica('¿Cambia de proveedor?',
    '¿Cuando renueva un contrato, repite con la misma empresa?');
  const p = d.proveedor;
  if (!p.resueltos && !p.en_marcha.length) {
    nota(el, 'Todavía no hay ninguna renovación identificada de sus contratos en este ámbito.');
    metodoSucesiones(el);
    return el;
  }
  if (p.resueltos) {
    titular(el, `${fmtEntero(p.repite)} de ${fmtEntero(p.resueltos)}`,
      p.resueltos === 1 ? 'renovación con la misma empresa' : 'renovaciones con la misma empresa');
  }
  listaSucesiones(el, 'Sus renovaciones', p.parejas, ambito, false);
  listaSucesiones(el, 'Renovación en marcha', p.en_marcha, ambito, false);
  metodoSucesiones(el);
  return el;
}

function bloqueComoCompra(d, ambito) {
  const el = bloqueAnalitica('Cómo compra',
    '¿Por qué procedimiento, cuánto duran sus contratos y cuánto tarda en decidir?');
  const c = d.como_compra;
  const filas = [];
  if (c.duraciones >= MINIMO_MEDIANA_FICHA) {
    filas.push(['Duración de sus contratos', `${fmtEntero(c.duracion_mediana)} meses`]);
  }
  if (c.recorridos >= MINIMO_MEDIANA_FICHA) {
    filas.push(['De la publicación a la adjudicación', `${fmtEntero(c.dias_adjudicar)} días`]);
  }
  if (c.lotes_sabidos) {
    filas.push(['Divide en lotes', `${fmtEntero(c.con_lotes)} de ${fmtEntero(c.lotes_sabidos)}`]);
  }
  if (filas.length) tablaEscueta(el, filas);
  if (c.procedimientos.length) {
    el.appendChild(crear('h4', '', 'Procedimiento'));
    const tope = Math.max(1, ...c.procedimientos.map((x) => x.expedientes));
    for (const x of c.procedimientos) {
      el.appendChild(filaBarra(x.procedimiento, 100 * x.expedientes / tope,
        `${fmtEntero(x.expedientes)} · ${x.pct} %`,
        { apilada: true, pista: pistaVer(x.expedientes),
          alPulsar: () => irADesglose({
            origen: 'organismo', bloque: 'procedimiento', clave: x.procedimiento,
            nombre: d.organo, titulo: 'Cómo compra', elemento: x.procedimiento }) }));
    }
  }
  el.appendChild(crear('h4', '', 'Consultas previas abiertas'));
  if (!c.consultas_abiertas.length) {
    nota(el, 'Ninguna ahora mismo.');
  } else {
    const lista = crear('div', 'lista-ficha');
    for (const x of c.consultas_abiertas) {
      const f = crear('div', 'fila-ficha');
      f.appendChild(enlaceTexto(x.objeto || '(sin objeto)', x.id));
      f.appendChild(crear('span', 'cifra', fmtFecha(x.fecha)));
      lista.appendChild(f);
    }
    el.appendChild(lista);
    nota(el, 'Es el aviso más temprano de un pliego: el órgano preguntando al mercado antes de escribirlo.');
  }
  const m = metodo(el);
  nota(m, `Las medianas necesitan al menos ${MINIMO_MEDIANA_FICHA} expedientes. Los días hasta ` +
          'adjudicar se miden como en la Analítica, sobre el cambio de estado publicado. Los ' +
          'lotes, sobre lo que viene de PLACSP o de Cataluña: TED no lo dice.');
  return el;
}

function bloqueContactoOrganismo(d) {
  const c = d.contacto || {};
  const tiene = c.telefono || c.email || c.web || c.perfil_url || c.organo_padre || c.nivel_admin || c.dir3;
  if (!tiene) return null;
  const el = bloqueAnalitica('Contacto y entidad', 'Datos directos de contacto y ubicación administrativa.');
  const lista = crear('div', 'contacto-organo');
  const fila = (etiqueta, nodo) => {
    const p = crear('div', 'contacto-fila');
    p.appendChild(crear('span', 'contacto-etiqueta', etiqueta));
    p.appendChild(nodo);
    lista.appendChild(p);
  };
  if (c.nivel_admin) fila('Administración', crear('span', '', c.nivel_admin));
  if (c.organo_padre) fila('Entidad matriz', crear('span', '', c.organo_padre));
  if (c.dir3) fila('DIR3', crear('span', '', c.dir3));
  if (c.telefono) {
    const a = document.createElement('a');
    a.href = `tel:${c.telefono.replace(/\s+/g, '')}`;
    a.textContent = c.telefono;
    fila('Teléfono', a);
  }
  if (c.email) {
    const a = document.createElement('a');
    a.href = `mailto:${c.email}`;
    a.textContent = c.email;
    fila('Correo', a);
  }
  if (c.web) fila('Web', enlaceExterno(c.web, c.web));
  if (c.perfil_url) fila('Perfil del contratante', enlaceExterno(c.perfil_url, 'Abrir perfil en PLACSP'));
  el.appendChild(lista);
  return el;
}

function bloqueCriteriosCompetenciaOrganismo(d) {
  const cr = d.criterios || {};
  const cp = d.competencia || {};
  if (!cr.sabidos && !cp.sabidos) return null;
  const el = bloqueAnalitica('Criterios y competencia',
    '¿Cuánto pesa el precio en sus pliegos y cuántas empresas suelen presentarse?');
  const filas = [];
  if (cr.sabidos) {
    if (cr.peso_precio_mediano !== null && cr.peso_precio_mediano !== undefined) {
      filas.push(['Peso mediano del precio',
        `${fmtDecimal(cr.peso_precio_mediano)} % (técnico ${fmtDecimal(cr.peso_tecnico_mediano ?? (100 - cr.peso_precio_mediano))} %)`, true]);
    }
    if (cr.peso_subjetivo_mediano !== null && cr.peso_subjetivo_mediano > 0) {
      filas.push(['Juicio de valor mediano', `${fmtDecimal(cr.peso_subjetivo_mediano)} %`, true]);
    }
    filas.push(['Pliegos a 100 % precio', `${fmtEntero(cr.solo_precio)} de ${fmtEntero(cr.sabidos)}`, true]);
  }
  if (cp.sabidos) {
    if (cp.mediana_ofertas !== null && cp.mediana_ofertas !== undefined) {
      filas.push(['Mediana de ofertas', `${fmtDecimal(cp.mediana_ofertas)} ofertas (${fmtEntero(cp.sabidos)} adj.)`, true]);
    }
    filas.push(['Adjudicados con 1 sola oferta', `${fmtEntero(cp.oferta_unica)} de ${fmtEntero(cp.sabidos)}`, true]);
    if (cp.comparables_precio > 0) {
      const pctTec = Math.round(100 * cp.gana_tecnica / cp.comparables_precio);
      filas.push(['Gana calidad técnica (no el más barato)',
        `${pctTec} % (${fmtEntero(cp.gana_tecnica)} de ${fmtEntero(cp.comparables_precio)})`, true]);
    }
  }
  if (filas.length) tablaEscueta(el, filas);
  else nota(el, 'Todavía hay pocos expedientes con criterios u ofertas publicados.');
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
  cont.appendChild(filaCifras([
    ['Expedientes', fmtEntero(c.expedientes),
     `${fmtEntero(c.abiertos)} ${c.abiertos === 1 ? 'abierto' : 'abiertos'} ahora`],
    ['Importe mediano', fmtImporteCorto(c.importe_mediano), 'el mayor publicado de cada uno'],
    c.baja_comparables >= MINIMO_MEDIANA_FICHA &&
      ['Baja mediana', `${fmtDecimal(c.baja_mediana)} %`,
       `de ${fmtEntero(c.baja_comparables)} adjudicaciones comparables`],
    c.plazo_expedientes >= MINIMO_MEDIANA_FICHA &&
      ['Plazo para presentar', `${c.plazo_mediano} días`, 'de mediana'],
    ['Adjudicados', fmtEntero(c.adjudicados), 'con empresa publicada'],
  ]));

  const meses = bloqueAnalitica('Cuándo publica',
    `¿En qué meses saca sus expedientes? Por mes de primera publicación` +
    (d.desde ? `, ${d.desde === d.hasta ? d.desde : `de ${d.desde} a ${d.hasta}`}.` : '.'));
  meses.appendChild(columnas(d.meses.map((m) => ({
    etiqueta: MESES_CORTOS[m.mes - 1], valor: m.expedientes,
    alPulsar: m.expedientes ? () => irADesglose({
      origen: 'organismo', bloque: 'meses', clave: String(m.mes).padStart(2, '0'),
      nombre: d.organo, titulo: 'Cuándo publica', elemento: MESES_LARGOS[m.mes - 1] }) : null,
    pista: d.desde !== d.hasta ? `${pistaVer(m.expedientes)}, año a año` : pistaVer(m.expedientes),
  })), { serie: 'expedientes', etiquetarTodo: true }));
  // Lo que licita con un ritmo conocido: la próxima vez que se espera.
  for (const r of (d.relicitaciones || []).slice(0, 4)) {
    const p = nota(meses, '');
    p.classList.add('relicitacion-nota');
    const objeto = (r.objeto || '').trim().replace(/[\s.;,]+$/, '');
    const corto = objeto.length <= 80 ? objeto
      : objeto.slice(0, 80).replace(/\s+\S*$/, '') + '…';
    p.append(`Suele licitar «${corto}»: ` +
             (r.retrasada ? `se esperaba en ${r.texto} y aún no ha salido` :
              r.abierta ? `la próxima debería salir ya (${r.texto})` :
              `la próxima, prevista hacia ${r.texto}`) +
             ` (confianza ${r.confianza}; ${r.motivo}).`);
  }

  const gana = bloqueAnalitica('Quién gana aquí', '¿A quién le adjudica, y cuántas veces?');
  const empresas = d.adjudicatarios.empresas;
  if (!empresas.length) {
    nota(gana, 'Ningún expediente adjudicado con empresa publicada.');
  } else {
    const tope = Math.max(1, ...empresas.map((e) => e.contratos));
    for (const e of empresas) {
      gana.appendChild(filaBarra(e.empresa, 100 * e.contratos / tope,
        `${fmtEntero(e.contratos)} · ${fmtImporteCorto(e.importe)}`,
        { apilada: true, alPulsar: () => abrirFicha('competidor', e.empresa, ambito) }));
    }
    if (d.adjudicatarios.distintas > empresas.length) {
      nota(gana, `${fmtEntero(d.adjudicatarios.distintas)} empresas distintas en total.`);
    }
  }
  const m = metodo(gana);
  nota(m, 'El órgano es el que firma, tal como lo publica la fuente: una misma agencia ' +
          'puede tener varias fichas, una por firmante.');

  const bloqueContacto = bloqueContactoOrganismo(d);
  const bloqueCrit = bloqueCriteriosCompetenciaOrganismo(d);
  // En mosaico, como la Analítica: dos columnas sin los huecos de las filas de dos.
  cont.appendChild(mosaico([
    bloqueContacto, bloqueCrit,
    meses, gana,
    bloqueProveedor(d, ambito), bloqueComoCompra(d, ambito),
    bloqueVencen(d, ambito, '¿Qué contratos suyos se acaban y quién los tiene ahora?'),
    bloqueBajas(d),
  ]));
  cont.appendChild(bloqueTarjetas('Qué tiene abierto', '¿Qué se le puede presentar hoy?',
    d.abiertos, 'Nada abierto ahora mismo.'));
  cont.appendChild(bloqueTarjetas('Sus expedientes', 'Lo que ya no está en plazo, de lo más reciente a lo más antiguo.',
    d.anteriores, 'Todavía no hay expedientes cerrados.',
    d.anteriores_total - d.anteriores.length));
}

function pintarFichaCompetidor(cont, d, ambito) {
  $('vista-titulo').textContent = d.empresa;
  $('vista-sub').textContent = [
    d.nifs && d.nifs.length ? `NIF ${d.nifs.join(', ')}` : '',
    `ámbito: ${d.ambito}`,
  ].filter(Boolean).join(' · ');
  const c = d.cifras;
  cont.appendChild(filaCifras([
    ['Expedientes ganados', fmtEntero(c.ganados), `en ${fmtEntero(c.organismos)} organismos`],
    ['Importe adjudicado', fmtImporteCorto(c.importe), 'su parte, si lo ganó con otras'],
    c.baja_comparables >= MINIMO_MEDIANA_FICHA &&
      ['Baja mediana', `${fmtDecimal(c.baja_mediana)} %`,
       `de ${fmtEntero(c.baja_comparables)} adjudicaciones comparables`],
    ['Comunidades', fmtEntero(c.comunidades), 'donde ha ganado algo'],
  ]));

  const anios = bloqueAnalitica('Año a año', '¿Gana más o menos que antes?');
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

  const clientes = bloqueAnalitica('A quién le vende', '¿Qué organismos le adjudican más?');
  const tope = Math.max(1, ...d.organismos.map((x) => x.expedientes));
  for (const x of d.organismos) {
    clientes.appendChild(filaBarra(x.organo, 100 * x.expedientes / tope,
      `${fmtEntero(x.expedientes)} · ${fmtImporteCorto(x.importe)}`,
      { apilada: true, alPulsar: () => abrirFicha('organismo', x.organo, ambito) }));
  }
  if (c.organismos > d.organismos.length) {
    nota(clientes, `${fmtEntero(c.organismos)} organismos distintos en total.`);
  }

  const contratos = bloqueAnalitica('Sus adjudicaciones', 'De la más reciente a la más antigua.');
  const lista = crear('div', 'lista-ficha');
  for (const x of d.contratos) {
    const fila = crear('div', 'fila-ficha');
    fila.appendChild(enlaceTexto(x.objeto || '(sin objeto)', x.id));
    const cifra = crear('span', 'cifra', fmtImporte(x.importe));
    if (x.con_otras) {
      cifra.title = `Su parte: lo ganó con ${fmtEntero(x.con_otras)} empresa${x.con_otras === 1 ? '' : 's'} `
        + `más y se reparte a partes iguales. El expediente: ${fmtImporte(x.importe_expediente)}.`;
    }
    fila.appendChild(cifra);
    const det = crear('span', 'detalle');
    det.appendChild(document.createTextNode(
      (x.fecha_adjudicacion ? fmtFecha(x.fecha_adjudicacion) : 'sin fecha') + ' · '));
    det.appendChild(enlaceFicha(x.organo || '(sin órgano)', 'organismo', x.organo, ambito));
    if (x.con_otras) det.appendChild(document.createTextNode(` · con ${fmtEntero(x.con_otras)} más`));
    fila.appendChild(det);
    lista.appendChild(fila);
  }
  contratos.appendChild(lista);
  if (d.contratos_total > d.contratos.length) {
    nota(contratos, `Y ${fmtEntero(d.contratos_total - d.contratos.length)} más, las más antiguas.`);
  }
  if (d.variantes.length > 1) {
    const m = metodo(contratos, 'Razones sociales juntadas');
    nota(m, d.variantes.join(' · '));
  }

  cont.appendChild(mosaico([
    anios, donde,
    clientes, bloqueVencen(d, ambito,
      '¿Qué contratos suyos se acaban? Es la ocasión de quitárselos.', true),
    bloqueRetencion(d, ambito), bloqueRivales(d, ambito),
    bloquePrecio(d), bloqueDondeTeGano(d, ambito),
    aTodoAncho(contratos),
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
    if (!lista || !lista.classList.contains('lista-ficha')) {
      lista = crear('div', 'lista-ficha');
      cont.appendChild(lista);
    }
    lista.appendChild(filaSucesion(it, ambito, true));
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
