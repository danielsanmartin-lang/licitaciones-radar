'use strict';

// --- «Más filtros» -----------------------------------------------------------------
//
// Organismo, empresa, CPV, procedimiento, importe máximo, fuente y fechas, en una segunda
// fila que se despliega. [parámetro de /api/bandeja, id del control]. Organismo y empresa
// buscan el texto DENTRO del nombre, sin tildes ni mayúsculas, así que «diputación foral»
// trae a todos sus firmantes; las fechas son las de la primera publicación del expediente.
const MAS_FILTROS = [
  ['organo', 'f-organo'], ['empresa', 'f-empresa'], ['cpv', 'f-cpv'],
  ['procedimiento', 'f-procedimiento'], ['importe_max', 'f-importe-max'],
  ['fuente', 'f-fuente'], ['nivel_admin', 'f-nivel-admin'],
  ['publicada_desde', 'f-desde'], ['publicada_hasta', 'f-hasta'],
  ['sda', 'f-sda'], ['partner', 'f-partner'],
];

function valoresMasFiltros() {
  const v = {};
  for (const [param, id] of MAS_FILTROS) v[param] = $(id).value.trim();
  return v;
}

function ponerMasFiltros(valores = {}) {
  for (const [param, id] of MAS_FILTROS) $(id).value = valores[param] || '';
  pintarBotonMasFiltros();
}

// Cuántos hay puestos. Las dos fechas son un solo filtro.
function cuantosMasFiltros() {
  const v = valoresMasFiltros();
  const sueltos = ['organo', 'empresa', 'cpv', 'procedimiento', 'importe_max', 'fuente',
                   'nivel_admin', 'sda', 'partner']
    .filter((k) => v[k]).length;
  return sueltos + (v.publicada_desde || v.publicada_hasta ? 1 : 0);
}

// «Más filtros · 2». Con alguno puesto, la fila se enseña: un filtro que actúa sin verse
// es justo lo que «Filtrando por» existe para evitar.
function pintarBotonMasFiltros() {
  const n = cuantosMasFiltros();
  const b = $('mas-filtros-boton');
  b.textContent = n ? `Más filtros · ${n}` : 'Más filtros';
  b.classList.toggle('activo', n > 0);
  if (n) abrirMasFiltros(true);
}

function abrirMasFiltros(abrir) {
  const fila = $('mas-filtros');
  if (fila.hidden === !abrir) return;
  fila.hidden = !abrir;
  $('mas-filtros-boton').setAttribute('aria-expanded', abrir ? 'true' : 'false');
  if (abrir) cargarOpcionesBandeja();
}

// Lo que ofrecen los desplegables, de lo que hay ahora en la Bandeja. Se pide cada vez
// que se abre la fila: el servidor lo guarda hasta que la base cambia, así que después
// de una búsqueda trae lo nuevo y si no, no cuesta nada.
async function cargarOpcionesBandeja() {
  let d;
  try {
    d = await pedirJSON('/api/bandeja/opciones');
  } catch {
    return;
  }
  if (!d || d.error) return;
  const conCifra = (lista) => lista.map((o) => [o.valor, `${o.nombre} (${fmtEntero(o.expedientes)})`]);
  llenarSelect($('f-cpv'), conCifra(d.cpv));
  llenarSelect($('f-procedimiento'), conCifra(d.procedimientos));
  llenarSelect($('f-fuente'), conCifra(d.fuentes));
  llenarSelect($('f-nivel-admin'), conCifra(d.niveles_admin || []));
  // Las sugerencias van sin cifra: el filtro busca dentro del nombre y puede traer más
  // (los lotes que una empresa ganó junto a otras), así que un número aquí no cuadraría.
  for (const [id, lista] of [['f-organos', d.organos], ['f-empresas', d.empresas]]) {
    const dl = $(id);
    dl.textContent = '';
    for (const o of lista) dl.appendChild(new Option(o.nombre));
  }
}

// El texto de una opción elegida, sin su cifra: «72 · servicios de TI».
function textoOpcion(id) {
  const sel = $(id);
  const op = sel.options[sel.selectedIndex];
  return op ? op.text.replace(/\s\(\d[\d.]*\)$/, '') : sel.value;
}

function describirMasFiltros() {
  const v = valoresMasFiltros();
  const partes = [];
  const quitarCampo = (id) => () => {
    $(id).value = '';
    alCambiarMasFiltros();
  };
  if (v.organo) partes.push({ etiqueta: `organismo «${v.organo}»`, quitar: quitarCampo('f-organo') });
  if (v.empresa) partes.push({ etiqueta: `empresa «${v.empresa}»`, quitar: quitarCampo('f-empresa') });
  if (v.partner) partes.push({ etiqueta: 'ganadas por un partner', quitar: quitarCampo('f-partner') });
  if (v.cpv) partes.push({ etiqueta: `CPV ${textoOpcion('f-cpv')}`, quitar: quitarCampo('f-cpv') });
  if (v.procedimiento) {
    partes.push({ etiqueta: `procedimiento ${v.procedimiento.toLowerCase()}`,
                  quitar: quitarCampo('f-procedimiento') });
  }
  if (v.importe_max) {
    partes.push({ etiqueta: `hasta ${eur.format(Number(v.importe_max))}`,
                  quitar: quitarCampo('f-importe-max') });
  }
  if (v.fuente) partes.push({ etiqueta: `fuente ${textoOpcion('f-fuente')}`, quitar: quitarCampo('f-fuente') });
  if (v.nivel_admin) partes.push({ etiqueta: textoOpcion('f-nivel-admin'), quitar: quitarCampo('f-nivel-admin') });
  if (v.sda) {
    partes.push({ etiqueta: v.sda === 'vigentes' ? 'solo SDA vigentes' : 'sin SDA',
                  quitar: quitarCampo('f-sda') });
  }
  if (v.publicada_desde || v.publicada_hasta) {
    const etiq = v.publicada_desde && v.publicada_hasta
      ? `publicadas del ${fmtFecha(v.publicada_desde)} al ${fmtFecha(v.publicada_hasta)}`
      : v.publicada_desde
        ? `publicadas desde el ${fmtFecha(v.publicada_desde)}`
        : `publicadas hasta el ${fmtFecha(v.publicada_hasta)}`;
    partes.push({ etiqueta: etiq, quitar: () => {
      $('f-desde').value = '';
      $('f-hasta').value = '';
      alCambiarMasFiltros();
    } });
  }
  return partes;
}

function aplicarKpi(clave) {
  const kpi = KPIS.find((k) => k.clave === clave);
  if (!kpi) return;
  kpiActivo = clave;
  filtroAnalitica = null;
  cierranEnDias = kpi.filtro.cierran_en_dias || '';
  sinVencidas = kpi.filtro.sin_vencidas || '';
  $('vivas').checked = kpi.filtro.vivas === '1';
  $('estado').value = kpi.filtro.estado || '';
  mostrarVista('bandeja');
  cargarLista();
  for (const b of $('kpis').querySelectorAll('button.kpi')) {
    b.classList.toggle('activo', b.dataset.kpi === clave);
  }
}

function limpiarFiltros() {
  kpiActivo = null;
  filtroAnalitica = null;
  cierranEnDias = '';
  sinVencidas = '';
  soloNovedades = false;
  ponerConPlazo(false);
  $('q').value = '';
  $('perfil').value = '';
  $('estado').value = '';
  $('ccaa').value = '';
  $('importe_min').value = '';
  $('vivas').checked = false;
  ponerMasFiltros();
  for (const b of $('kpis').querySelectorAll('button.kpi')) b.classList.remove('activo');
  cargarLista();
}

// El desplegable de triaje y la casilla de plazo se combinan, y eso no se veía:
// se elegía "todo menos descartadas" y seguían saliendo solo 57 porque "solo
// abiertas" seguía marcada. Ahora los filtros activos se dicen en voz alta como chips.
function describirFiltros() {
  const partes = [];
  const apagarKpis = () => {
    kpiActivo = null;
    for (const b of $('kpis').querySelectorAll('button.kpi')) b.classList.remove('activo');
  };
  if (filtroAnalitica) {
    partes.push({ etiqueta: `desde la Analítica: ${filtroAnalitica.etiqueta}`,
                  quitar: () => { filtroAnalitica = null; cargarLista(); } });
  }
  if ($('vivas').checked) {
    partes.push({ etiqueta: 'solo abiertas (plazo sin vencer)', quitar: () => {
      $('vivas').checked = false;
      apagarKpis();
      cargarLista();
    } });
  }
  if (cierranEnDias) {
    partes.push({ etiqueta: `cierran en ${cierranEnDias} días`, quitar: () => {
      cierranEnDias = '';
      apagarKpis();
      cargarLista();
    } });
  }
  if (sinVencidas) {
    partes.push({ etiqueta: 'sin las de plazo vencido', quitar: () => {
      sinVencidas = '';
      apagarKpis();
      cargarLista();
    } });
  }
  if ($('con-plazo').checked) {
    partes.push({ etiqueta: 'sin las que no publican plazo', quitar: () => {
      ponerConPlazo(false);
      cargarLista();
    } });
  }
  const estado = $('estado');
  if (estado.value) {
    partes.push({ etiqueta: estado.options[estado.selectedIndex].text.toLowerCase(), quitar: () => {
      estado.value = '';
      apagarKpis();
      cargarLista();
    } });
  }
  for (const [id, fmt] of [
    ['perfil', (v) => v],
    ['ccaa', (v) => v],
    ['importe_min', (v) => `desde ${eur.format(Number(v))}`],
  ]) {
    if ($(id).value) {
      partes.push({ etiqueta: fmt($(id).value), quitar: () => {
        $(id).value = '';
        apagarKpis();
        cargarLista();
      } });
    }
  }
  if (soloNovedades) {
    partes.push({ etiqueta: 'solo novedades', quitar: () => {
      soloNovedades = false;
      $('tab-novedades').classList.remove('activo');
      cargarLista();
    } });
  }
  if ($('q').value.trim()) {
    partes.push({ etiqueta: `texto “${$('q').value.trim()}”`, quitar: () => {
      $('q').value = '';
      cargarLista();
    } });
  }
  partes.push(...describirMasFiltros());
  return partes;
}

function query(extra = {}) {
  const p = new URLSearchParams();
  const f = { ...filtros(), ...extra };
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  return p.toString();
}

// --- Resumen y cabecera ----------------------------------------------------

// --- Qué cubre y qué no ----------------------------------------------------
//
// Los límites de la herramienta, en su vista al pie de la barra lateral. Lo único que sale
// del dato es desde cuándo hay histórico de cada fuente; el resto es prosa fija, sin
// cifras: un recuento o un porcentaje cableado aquí envejece en silencio y acaba
// mintiendo, y lo que importa es qué consecuencia tiene cada límite, no cuántos toca.
function pintarCobertura(c) {
  if (!c) return;

  const desde = {};
  for (const f of c.fuentes || []) desde[f.fuente] = f.desde;
  const placsp = desde['placsp:licitaciones'];
  const historico = [['PLACSP', placsp], ['TED', desde.ted], ['Cataluña', desde.catalunya]]
    .filter(([, d]) => d).map(([n, d]) => `${n} desde ${d}`).join(', ');

  const puntos = [
    ['Algunas licitaciones no traen comunidad.',
     ' TED, el diario europeo, no publica la región, y a veces tampoco se puede deducir ' +
     'del órgano que contrata. Esas licitaciones sí las ves en la Bandeja y en las ' +
     'búsquedas, con la comunidad en blanco, pero desaparecen en cuanto filtras por una ' +
     'comunidad y no cuentan en los gráficos por comunidad de la Analítica.'],
    ['La comunidad es la del órgano que contrata, no la del trabajo.',
     ' Las compras centralizadas del Estado se firman en Madrid, así que «Madrid» no es ' +
     'el mercado madrileño: es España comprando desde Madrid.'],
    ['El histórico es desigual.',
     historico ? ` ${historico}.` : ' Todavía no hay histórico descargado.'],
    ['No se busca dentro de los PDF.',
     ' Solo en el título, el objeto y la descripción de los lotes, así que un pliego que ' +
     'solo menciona tu producto por dentro no aparece.'],
    ['Los contratos menores están desactivados.', ''],
  ];
  const lista = $('cobertura-lista');
  lista.textContent = '';
  for (const [fuerte, resto] of puntos) {
    const li = document.createElement('li');
    li.innerHTML = '<b></b><span></span>';
    li.querySelector('b').textContent = fuerte;
    li.querySelector('span').textContent = resto;
    lista.appendChild(li);
  }
}

// --- Avisos de salud de las fuentes ----------------------------------------
//
// Se pueden cerrar, y se quedan cerrados hasta que se vuelvan a consultar datos. Eso no
// necesita ningún temporizador ni ninguna fecha de caducidad: la clave del descarte
// lleva dentro el `iniciado_en` de la ingesta que provocó el aviso, así que en cuanto
// corre una ingesta nueva la clave deja de coincidir y el aviso vuelve a salir —solo si
// sigue habiendo motivo, claro—.
//
// Hay que guardarlo fuera del DOM porque `#avisos` se reescribe entero en cada
// `cargarResumen()`, y eso ocurre cada 12 s mientras hay una búsqueda en marcha: poner
// `hidden` al cerrar duraría hasta el refresco siguiente. Es el mismo motivo que ya
// documenta el comentario de `#aviso-version` en index.html.
const AVISOS_DESCARTADOS = 'avisos-descartados';

// El orden elegido en la bandeja. Se recuerda porque el de fábrica cambió en esta
// versión —de «cierran antes» a «publicación más reciente»— y cambiar el valor por
// defecto sin dar manera de fijar el propio es cambiárselo dos veces a quien prefería
// el anterior.
const ORDEN_BANDEJA = 'orden-bandeja';
// «Ocultar sin plazo», que también se recuerda: es una forma de mirar la Bandeja, como el
// orden, y no un filtro de un momento.
const CON_PLAZO = 'ocultar-sin-plazo';

function ponerConPlazo(activo) {
  $('con-plazo').checked = activo;
  try {
    localStorage.setItem(CON_PLAZO, activo ? '1' : '0');
  } catch { /* sin almacén, se olvidará al recargar */ }
}

function claveAviso(f) {
  // El servidor la da hecha: un fallo se recuerda hasta la siguiente ingesta y una fuente
  // parada hasta que vuelva a publicar (ver `consultas.salud`).
  return f.clave_aviso || `${f.fuente}|${f.iniciado_en || ''}`;
}

function leerDescartados() {
  try {
    const guardado = JSON.parse(localStorage.getItem(AVISOS_DESCARTADOS) || '[]');
    return new Set(Array.isArray(guardado) ? guardado : []);
  } catch {
    // Un almacén deshabilitado, lleno o con basura de otra versión no puede dejar a
    // nadie sin avisos: se empieza de cero, que como mucho cuesta volver a cerrarlos.
    return new Set();
  }
}

function guardarDescartados(claves, vigentes) {
  // Se podan las claves que ya no corresponden a ninguna ingesta con aviso: si no, la
  // lista crecería una entrada por fuente y por ingesta para siempre.
  try {
    localStorage.setItem(AVISOS_DESCARTADOS,
                         JSON.stringify([...claves].filter((c) => vigentes.has(c))));
  } catch {
    // Sin sitio donde guardarlo el aviso reaparecerá al recargar. Es mejor eso que
    // dejar de pintarlo.
  }
}

// Igual que `tarjeta()`: el `innerHTML` solo lleva el andamio, y el texto va por
// `textContent` porque `error` es el mensaje crudo de una fuente que no controlamos.
//
// El motivo ya viene explicado en `aviso` desde el servidor. El error crudo va al
// `title`, para quien quiera el detalle: empieza por la URL pedida, que en Cataluña mide
// miles de caracteres, y pintado en línea tapaba el motivo, que va al final.
function pintarAvisos(fuentes) {
  const conAviso = (fuentes || []).filter((f) => f.aviso);
  const vigentes = new Set(conAviso.map(claveAviso));
  const descartados = leerDescartados();
  const problemas = conAviso.filter((f) => !descartados.has(claveAviso(f)));

  const av = $('avisos');
  av.textContent = '';
  av.hidden = problemas.length === 0;
  for (const f of problemas) {
    const linea = document.createElement('p');
    linea.innerHTML = '<strong></strong><span></span>' +
      '<button class="cerrar" aria-label="Cerrar aviso" title="Cerrar aviso">×</button>';
    linea.querySelector('strong').textContent = f.nombre || f.fuente;
    linea.querySelector('span').textContent = `: ${f.aviso}.`;
    if (f.error) linea.title = f.error.slice(0, 1000);
    linea.querySelector('.cerrar').addEventListener('click', () => {
      descartados.add(claveAviso(f));
      guardarDescartados(descartados, vigentes);
      pintarAvisos(fuentes);
    });
    av.appendChild(linea);
  }
}

// Rellena un desplegable de filtro con lo que hay ahora mismo, conservando lo elegido.
//
// Antes esto se hacía una sola vez por carga de página («si solo tiene la opción de
// todos, llénalo»), y el resultado era que activar un perfil en «Términos de búsqueda»
// no lo ponía en el desplegable de la bandeja hasta recargar la ventana: la lista ya
// lo filtraba bien, el desplegable no lo ofrecía.
//
// Se compara antes de tocar nada porque `cargarResumen()` se llama cada doce segundos
// mientras hay una búsqueda en marcha, y rehacer las opciones de un <select> que está
// desplegado lo cierra en las narices de quien lo estaba mirando.
function llenarSelect(sel, opciones) {
  const firma = JSON.stringify(opciones);
  if (sel.dataset.firma === firma) return;
  sel.dataset.firma = firma;

  const elegido = sel.value;
  // La primera opción es el «todos», que la escribe el HTML y no se toca.
  while (sel.options.length > 1) sel.remove(1);
  for (const [valor, etiqueta] of opciones) sel.add(new Option(etiqueta, valor));
  // Si lo que estaba elegido ya no está —se ha desactivado ese perfil— se vuelve a
  // «todos», que es lo que la lista está enseñando de todas formas.
  sel.value = [...sel.options].some((o) => o.value === elegido) ? elegido : '';
}

async function cargarResumen() {
  const r = await fetch('/api/resumen');
  const d = await r.json();

  // Cada contador es un botón que aplica exactamente su propio filtro, y su cifra
  // sale de la misma función que alimenta la lista: al pulsarlo tienen que salir
  // esas licitaciones y no otras.
  $('kpis').innerHTML = KPIS.map(({ clave, etiqueta, clase }) =>
    `<button class="kpi ${clase || ''}" data-kpi="${clave}">
       <div class="n">${(d[clave] ?? 0).toLocaleString('es-ES')}</div>
       <div class="t">${etiqueta}</div>
     </button>`
  ).join('');
  for (const b of $('kpis').querySelectorAll('button.kpi')) {
    b.addEventListener('click', () => aplicarKpi(b.dataset.kpi));
    b.classList.toggle('activo', b.dataset.kpi === kpiActivo);
  }

  // Mientras hay una búsqueda en marcha ese hueco lo ocupa el progreso, y refrescar
  // las cifras cada pocos segundos lo borraría a intervalos.
  if (!vigilando) {
    $('ultima-busqueda').textContent = d.ultima_busqueda
      ? 'última búsqueda: ' + fmtFechaHora(d.ultima_busqueda)
      : 'todavía no se ha buscado nada';
  }

  llenarSelect($('perfil'),
               d.por_perfil.map((p) => [p.perfil, `${p.perfil} (${p.total})`]));
  llenarSelect($('ccaa'),
               d.ccaa.map((c) => [c.ccaa, `${c.ccaa} (${c.total})`]));
  // Los de Analítica y Adjudicatarios son otros controles, no el mismo: el de arriba
  // vive dentro de #filtros, que se oculta en cualquier vista que no sea la bandeja.
  ultimosPerfiles = d.por_perfil.map((p) => p.perfil);
  llenarAmbitos();

  // Salud de las fuentes: una fuente rota y una fuente sin novedades se ven
  // igual si no se avisa explícitamente.
  pintarAvisos(d.fuentes);
  pintarCobertura(d.cobertura);

  // Pestaña de novedades: solo aparece si hay algo nuevo desde la última visita.
  const tabN = $('tab-novedades');
  if (d.novedades > 0) {
    tabN.hidden = false;
    tabN.textContent = `${d.novedades} nuevas`;
  } else if (!soloNovedades) {
    tabN.hidden = true;
  }

  // En la barra lateral, en corto: cuántas fuentes van bien. El detalle de cada una, al
  // pasar el ratón, que es donde cabe; los fallos ya los cuenta en rojo `#avisos`.
  const fuentes = d.fuentes || [];
  // Un fallo o una fuente parada; una búsqueda que no trae nada no cuenta.
  const rotas = fuentes.filter((f) => f.aviso && !f.en_curso).length;
  $('salud').textContent = !fuentes.length ? 'Sin búsquedas todavía'
    : rotas ? `Fuentes: ${rotas} con problemas de ${fuentes.length}`
    : `Fuentes: las ${fuentes.length} al día`;
  $('salud').title = fuentes.map((f) =>
    `${f.nombre || f.fuente}: ${f.aviso ? f.aviso
      : `${f.vistos.toLocaleString('es-ES')} vistas, ${f.nuevos} nuevas`}`
  ).join('\n');
  $('cuenta-bandeja').textContent = d.sin_revisar ? d.sin_revisar.toLocaleString('es-ES') : '';
  $('cuenta-hoy').textContent = d.llamadas_hoy ? d.llamadas_hoy.toLocaleString('es-ES') : '';
  $('cuenta-sda').textContent = d.sda_sin_decidir ? d.sda_sin_decidir.toLocaleString('es-ES') : '';
  $('cuenta-siguiendo').textContent =
    d.siguiendo_en_plazo ? d.siguiendo_en_plazo.toLocaleString('es-ES') : '';
  avisarIcono(d.insignia);
  ultimoResumen = d;
  $('limpiar-abrir').disabled = !d.sin_revisar;
  if (!$('limpiar').hidden) pintarLimpiar();
}

// --- Limpiar lo sin revisar ---------------------------------------------------
//
// Cientos de «sin revisar» que nadie va a mirar una a una —en una base real, 410: 311 con
// el plazo vencido, 96 sin fecha y 3 en plazo— se pasan a «vista» de una vez. Siguen en la
// Bandeja; lo que sigues, has presentado o descartado no se toca, y se puede deshacer.

// Lo último que contestó /api/resumen: las cifras de las tres opciones salen de ahí.
let ultimoResumen = null;
// Los ids de la última limpieza, para «Deshacer».
let ultimaLimpieza = null;
let relojAvisoLote = null;

const CRITERIOS_LIMPIEZA = [
  { criterio: 'vencidas', cifra: (d) => d.sin_revisar_vencidas, texto: 'con el plazo vencido o ya cerradas' },
  { criterio: 'sin_fecha', cifra: (d) => d.sin_revisar_sin_fecha, texto: 'sin fecha de cierre' },
  { criterio: 'todas', cifra: (d) => d.sin_revisar, texto: 'todas las sin revisar' },
];

function pintarLimpiar() {
  const cont = $('limpiar-opciones');
  cont.textContent = '';
  for (const c of CRITERIOS_LIMPIEZA) {
    const n = (ultimoResumen && c.cifra(ultimoResumen)) || 0;
    const b = crear('button', 'ventana');
    b.dataset.criterio = c.criterio;
    b.disabled = !n;
    b.appendChild(crear('div', 'n', n.toLocaleString('es-ES')));
    b.appendChild(crear('div', 't', c.texto));
    b.addEventListener('click', () => limpiarSinRevisar(c.criterio));
    cont.appendChild(b);
  }
}

function abrirLimpiar() {
  const abierto = !$('limpiar').hidden;
  $('limpiar').hidden = abierto;
  if (!abierto) pintarLimpiar();
}

async function limpiarSinRevisar(criterio) {
  for (const b of $('limpiar-opciones').querySelectorAll('button')) b.disabled = true;
  let d;
  try {
    d = await pedirJSON('/api/revision/lote', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ criterio }) });
  } catch {
    d = { error: 'No se ha podido hablar con el radar.' };
  }
  $('limpiar').hidden = true;
  if (d.error) {
    avisarLote(d.error, false);
    return;
  }
  ultimaLimpieza = d.ids;
  avisarLote(`${d.expedientes.toLocaleString('es-ES')} ` +
             `${d.expedientes === 1 ? 'marcada' : 'marcadas'} como vistas`, d.ids.length > 0);
  await cargarResumen();
  cargarLista();
}

async function deshacerLimpieza() {
  if (!ultimaLimpieza) return;
  const ids = ultimaLimpieza;
  ultimaLimpieza = null;
  $('lote-deshacer').disabled = true;
  try {
    await fetch('/api/revision/lote/deshacer', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
  } catch {
    avisarLote('No se ha podido deshacer: no hay conexión con el radar.', false);
    return;
  }
  avisarLote('Deshecho: vuelven a estar sin revisar.', false);
  await cargarResumen();
  cargarLista();
}

function avisarLote(texto, conDeshacer) {
  $('lote-aviso-txt').textContent = texto;
  $('lote-deshacer').hidden = !conDeshacer;
  $('lote-deshacer').disabled = false;
  $('lote-aviso').hidden = false;
  // Se va solo, pero con margen para pensárselo: deshacer es justo lo que se decide tarde,
  // después de echar un vistazo a la lista. Con 15 s se iba antes de haberla mirado.
  clearTimeout(relojAvisoLote);
  relojAvisoLote = setTimeout(() => { $('lote-aviso').hidden = true; }, 45000);
}

// Confirmación breve (copiar ficha, guardar notas, favoritos) reutilizando el toast sin pisar
// un «Deshacer» que siga abierto.
function avisarToast(texto) {
  if (!$('lote-aviso').hidden && !$('lote-deshacer').hidden) return;
  $('lote-aviso-txt').textContent = texto;
  $('lote-deshacer').hidden = true;
  $('lote-aviso').hidden = false;
  clearTimeout(relojAvisoLote);
  relojAvisoLote = setTimeout(() => { $('lote-aviso').hidden = true; }, 2800);
}

// --- Lista -----------------------------------------------------------------

// Un `<svg><use>` al sprite de `index.html`. Se crea como elemento y no como cadena
// porque todo lo que se monta en una tarjeta va por este camino: en cuanto una píldora
// se construye con `innerHTML`, el texto del pliego que lleva dentro se interpreta.
function icono(nombre) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#' + nombre);
  svg.appendChild(use);
  return svg;
}

// Una píldora. `texto` SIEMPRE por `textContent`: viene de los pliegos.
//
// Antes se montaban con plantillas de cadena, y el comentario de aquí abajo decía —con
// razón— que el objeto y el órgano iban por `textContent`... pero el adjudicatario, la
// comunidad, el procedimiento y la fuente se interpolaban en el `innerHTML`. Son campos
// que llegan de PLACSP, de TED y de Cataluña; el riesgo práctico es bajo, pero la regla
// que el fichero se da a sí mismo no admite excepciones que nadie ha decidido.
function pildora(texto, { clase = '', ico = null, titulo = '' } = {}) {
  const el = document.createElement('span');
  el.className = clase ? `pill ${clase}` : 'pill';
  if (ico) el.appendChild(icono(ico));
  const t = document.createElement('span');
  t.textContent = texto;
  el.appendChild(t);
  if (titulo) el.title = titulo;
  return el;
}

// La ganó un partner, o una UTE con uno dentro. Se marcan a mano, en Adjudicatarios o en
// la ficha de la empresa; `nombre` es el partner y no la adjudicataria, que puede ser la UTE.
function pildoraPartner(nombre) {
  return pildora('partner', { clase: 'partner', titulo: `${nombre} es partner` });
}

// --- Fichas que llegaron cerradas ---------------------------------------------
//
// Las que el radar recibió ya adjudicadas y sin fecha límite (ver `anotar_llego_cerrada`
// en radar/consultas.py, que es quien decide y da el motivo). Aquí solo se explican.
// `vista_viva` es la única en la que el radar sí la vio antes de cerrarse: ahí «Llegó…»
// no sería verdad, y la etiqueta lo dice de otra forma.
const LLEGO_CERRADA = {
  acuerdo_marco: ['contrato basado en un acuerdo marco',
    'Contrato basado en un acuerdo marco: solo pueden ofertar las empresas que ya están ' +
    'dentro del acuerdo, por invitación. Por eso no hubo plazo público y se publica ya ' +
    'adjudicado.'],
  negociado: ['negociado sin publicidad',
    'Procedimiento negociado sin publicidad: el órgano invitó directamente a las empresas, ' +
    'sin anuncio previo. Se conoce cuando ya está adjudicado.'],
  ted: ['anuncio de adjudicación de TED',
    'Es el anuncio de adjudicación de TED. El de licitación, con su plazo, se publicó ' +
    'aparte y el radar no lo tiene unido a esta ficha.'],
  vista_viva: ['nunca publicó fecha límite',
    'El radar la vio antes de cerrarse, pero la fuente nunca publicó fecha límite de ' +
    'presentación.'],
  generico: ['publicada ya cerrada',
    'La fuente la publicó ya cerrada y sin fecha límite: el radar no llegó a verla abierta.'],
};

function explicacionLlegoCerrada(it) {
  if (!it.llego_cerrada) return null;
  const motivo = it.llego_cerrada.motivo;
  const [corto, largo] = LLEGO_CERRADA[motivo] || LLEGO_CERRADA.generico;
  const ganada = Boolean(it.adjudicatario);
  const etiqueta = motivo === 'vista_viva'
    ? (ganada ? 'Adjudicada sin plazo' : 'Cerrada sin plazo')
    : (ganada ? 'Llegó adjudicada' : 'Llegó cerrada');
  const cierre = ganada
    ? 'Sirve para saber quién la ganó y cuándo vence, no para presentarse.'
    : 'Sirve como antecedente, no para presentarse.';
  return { etiqueta, corto, largo: `${largo} ${cierre}` };
}

// --- Resaltado de coincidencias --------------------------------------------
//
// Subraya en el texto los términos que dispararon el perfil (del campo `motivo`) y los
// de la búsqueda libre activa, sin distinguir tildes ni mayúsculas. Construye nodos DOM
// (`Text` + `<mark class="resaltado">`), nunca HTML interpolado.

function _sinTildes(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function terminosParaResaltar(motivo, consulta = '') {
  const terminos = new Set();
  if (motivo) {
    const m = String(motivo).matchAll(/"([^"]{2,})"/g);
    for (const [, t] of m) {
      const limpio = t.trim();
      if (limpio.length >= 2) terminos.add(limpio);
    }
  }
  if (consulta) {
    const tokens = String(consulta).match(/-?"[^"]*"|\S+/g) || [];
    for (const tok of tokens) {
      if (tok === 'OR' || tok === 'AND' || tok === 'NOT' || tok.startsWith('-')) continue;
      const limpio = tok.replace(/^"+|"+$/g, '').trim();
      if (limpio.length >= 2) terminos.add(limpio);
    }
  }
  return [...terminos].sort((a, b) => b.length - a.length);
}

function pintarTextoResaltado(el, texto, terminos) {
  el.textContent = '';
  if (!texto) return;
  if (!terminos || !terminos.length) {
    el.textContent = texto;
    return;
  }
  // Mapeo posición en texto normalizado -> índice en texto original, para respetar tildes.
  const chars = [...texto];
  let norm = '';
  const mapa = [];
  for (let i = 0; i < chars.length; i++) {
    const n = chars[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    for (let k = 0; k < n.length; k++) mapa.push(i);
    norm += n;
  }
  const rangos = [];
  for (const raw of terminos) {
    const aguja = _sinTildes(raw);
    if (!aguja) continue;
    let desde = 0;
    while (desde < norm.length) {
      const idx = norm.indexOf(aguja, desde);
      if (idx === -1) break;
      // Ancla a inicio de palabra (como `matching.patron`) para no resaltar dentro de otra.
      if (idx === 0 || !/[a-z0-9]/.test(norm[idx - 1])) {
        const ini = mapa[idx];
        const fin = mapa[idx + aguja.length - 1] + 1;
        rangos.push([ini, fin]);
      }
      desde = idx + aguja.length;
    }
  }
  if (!rangos.length) {
    el.textContent = texto;
    return;
  }
  rangos.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const unidos = [];
  for (const [ini, fin] of rangos) {
    if (!unidos.length || ini > unidos[unidos.length - 1][1]) unidos.push([ini, fin]);
    else if (fin > unidos[unidos.length - 1][1]) unidos[unidos.length - 1][1] = fin;
  }
  let pos = 0;
  for (const [ini, fin] of unidos) {
    if (ini > pos) el.appendChild(document.createTextNode(chars.slice(pos, ini).join('')));
    const mark = document.createElement('mark');
    mark.className = 'resaltado';
    mark.textContent = chars.slice(ini, fin).join('');
    el.appendChild(mark);
    pos = fin;
  }
  if (pos < chars.length) el.appendChild(document.createTextNode(chars.slice(pos).join('')));
}

function resumenCriterios(it) {
  if (it.peso_precio === null || it.peso_precio === undefined) return null;
  const pp = Math.round(it.peso_precio);
  const pt = it.peso_tecnico !== null && it.peso_tecnico !== undefined
    ? Math.round(it.peso_tecnico) : Math.max(0, 100 - pp);
  if (pp >= 95) return { texto: '100 % precio', clase: 'criterios-precio', soloPrecio: true };
  if (pp <= 5 && pt > 0) return { texto: `${pt} % técnico`, clase: 'criterios', soloPrecio: false };
  return { texto: `Precio ${pp} % · Técnico ${pt} %`, clase: 'criterios', soloPrecio: false };
}

function consultaActivaVista() {
  if (vistaActual === 'bandeja') return $('q').value.trim();
  if (vistaActual === 'otras') return $('otras-q').value.trim();
  return '';
}

function tarjeta(it) {
  const d = it.dias_restantes;
  const cerrada = explicacionLlegoCerrada(it);

  const el = document.createElement('article');
  el.className = `tarjeta rev-${it.estado_revision}`;
  el.dataset.id = it.id;
  // Para repintarla en su sitio tras el triaje (`aplicarTriajeEnListas`).
  el._it = it;
  // El andamio, sin un solo dato dentro: los datos se meten abajo, uno a uno.
  el.innerHTML = `
    <div class="principal">
      <h3></h3>
      <div class="organo"></div>
    </div>
    <div class="derecha"></div>
    <div class="meta"></div>
    <div class="meta-sec"></div>`;

  const terminos = terminosParaResaltar(it.motivo, consultaActivaVista());
  pintarTextoResaltado(el.querySelector('h3'), it.objeto || '(sin objeto)', terminos);
  const organo = el.querySelector('.organo');
  if (it.organo) {
    organo.appendChild(icono('ico-organo'));
    const n = document.createElement('span');
    n.textContent = it.organo;
    organo.appendChild(n);
  }

  // De un contrato con varios lotes, el que encaja: la tarjeta sigue siendo la
  // licitación entera, pero lo que interesa es esto (ver `matching._lotes_que_encajan`).
  const lote = textoLotesEncajan(it);
  if (lote) el.querySelector('.principal').appendChild(crear('div', 'lote-encaja', lote));

  // --- La columna de la derecha ---------------------------------------------
  //
  // La cifra grande sigue siendo los días al cierre, que es la que se decide mirando:
  // la antigüedad de la publicación ordena la lista, pero no dice qué hacer. Lo que se
  // añade debajo es esa antigüedad, en pequeño, porque desde que la bandeja abre por
  // «publicación más reciente» hace falta poder ver por qué una ficha está donde está.
  const derecha = el.querySelector('.derecha');
  const dias = document.createElement('div');
  if (it.sda && d !== null && d !== undefined && d >= 0) {
    // Un sistema dinámico de adquisición no cierra como un concurso: su «fin de plazo» es
    // hasta cuándo admite que se adhieran empresas, a menudo años. «543 días» se leía
    // como un plazo para presentarse.
    dias.className = 'dias sda';
    dias.innerHTML = '<span>SDA</span><small>abierto</small>';
    dias.title = `Sistema dinámico de adquisición: admite adhesiones hasta el ${fmtFecha(it.fecha_limite_presentacion)}`;
  } else if (d === null || d === undefined) {
    // «Sin plazo» en algo ya adjudicado hacía pensar que podía seguir abierto.
    dias.className = 'dias';
    dias.innerHTML = cerrada ? '<small>cerrada</small>' : '<small>sin plazo</small>';
  } else {
    dias.className = d < 0 ? 'dias vencido' : d <= 7 ? 'dias pronto' : 'dias';
    // Con el plazo pasado, cuánto lleva cerrada: «-1778 días» no lo leía nadie.
    const [n, unidad] = d < 0 ? tiempoPasado(-d) : [d, d === 1 ? 'día' : 'días'];
    dias.append(crear('span', '', String(n)),
      crear('small', '', d < 0 ? `${unidad} cerrada` : unidad));
  }
  derecha.appendChild(dias);

  const desde = it.dias_desde_publicacion;
  if (desde !== null && desde !== undefined) {
    const p = document.createElement('div');
    p.className = it.es_nueva ? 'publicada recien' : 'publicada';
    p.textContent = desde === 0 ? 'hoy'
      : haceTiempo(desde);
    p.title = 'primera publicación del expediente';
    derecha.appendChild(p);
  }

  // --- Las píldoras ---------------------------------------------------------
  //
  // Dos rangos, y el orden importa porque es el orden en que se leen. Primero las que
  // deciden —si es nueva, de qué perfil es, cuánto vale, cuándo cierra—, después las
  // descriptivas, que se reconocen de un vistazo y no se leen.
  const meta = el.querySelector('.meta');

  // Va la primera porque es lo único de la fila que caduca solo. `es_nueva` lo decide
  // el servidor sobre la PRIMERA publicación del expediente: una adjudicación de ayer
  // sobre un pliego de junio no es una oportunidad nueva, y marcarla como tal manda a
  // alguien a un contrato ya cerrado.
  if (it.es_nueva) {
    const cuando = desde === 0 ? 'publicada hoy'
      : `publicada ${haceTiempo(desde)}`;
    meta.appendChild(pildora('Nueva', { clase: 'nueva', ico: 'ico-destello', titulo: cuando }));
  }
  // `perfil` puede traer varios separados por coma: una licitación de protección de
  // correo con formación casa con dos perfiles y antes salía duplicada en la lista.
  for (const p of (it.perfil || '').split(',').filter(Boolean)) {
    meta.appendChild(pildora(p.trim(), { clase: 'perfil' }));
  }
  // Las fichas de «Otras licitaciones» no traen perfil y sí temáticas. «Resto» no se
  // pinta: no dice nada que no diga ya la falta de las demás.
  for (const c of (it.categorias || [])) {
    if (TEMAS.resto && c === TEMAS.resto.clave) continue;
    meta.appendChild(pildora(nombreTema(c), { clase: 'tema' }));
  }
  meta.appendChild(pildora(fmtImporte(it.importe_referencia), { clase: 'importe' }));
  // La fecha en la que salió, al lado de la del cierre. La cifra pequeña de la derecha
  // dice «hace 3 días», que es la antigüedad y sirve para ordenar; esto dice el día, que
  // es lo que se pregunta al mirar la lista («¿esto de cuándo es?») y lo que se copia al
  // correo. Se usa `primera_publicacion` —la del primer anuncio del expediente— y no la
  // del anuncio más reciente: es la misma con la que se decide «Nueva», así que la
  // píldora y la etiqueta no pueden contradecirse.
  const publicada = it.primera_publicacion || it.fecha_publicacion;
  if (publicada) {
    meta.appendChild(pildora(`publicada ${fmtFecha(publicada)}`,
                             { ico: 'ico-calendario',
                               titulo: 'primera publicación del expediente' }));
  }
  if (it.sda) {
    const p = pildora('SDA', { clase: 'sda' });
    conExplicacion(p, 'Sistema dinámico de adquisición',
      'No es un concurso con un plazo: es una lista abierta de proveedores. Mientras esté '
      + 'vigente se puede pedir entrar, y los contratos se adjudican después entre los '
      + 'admitidos.');
    meta.appendChild(p);
  }
  if (it.fecha_limite_presentacion) {
    const c = d === null ? '' : d < 0 ? 'plazo-vencido' : d <= 7 ? 'plazo-pronto' : 'plazo-ok';
    const texto = it.sda
      ? `${d !== null && d < 0 ? 'admitía' : 'admite'} adhesiones hasta ${fmtFecha(it.fecha_limite_presentacion)}`
      : `${d !== null && d < 0 ? 'cerró' : 'cierra'} ${fmtFecha(it.fecha_limite_presentacion)}`;
    meta.appendChild(pildora(texto, { clase: c, ico: 'ico-reloj' }));
  }
  // Delante de «ganó …»: es lo que dice que esto nunca fue una oportunidad para
  // presentarse. La explicación, al pasar el ratón.
  if (cerrada) {
    const p = pildora(cerrada.etiqueta, { clase: 'cerrada', ico: 'ico-info' });
    conExplicacion(p, cerrada.etiqueta, cerrada.largo);
    meta.appendChild(p);
  }
  if (it.adjudicatario) {
    meta.appendChild(pildora(`ganó ${recortar(it.adjudicatario, 38)}`,
                             { clase: 'incumbente', titulo: it.adjudicatario }));
  }
  if (it.partner) meta.appendChild(pildoraPartner(it.partner));
  const conPartners = pildoraPartnersOrgano(it.partners_organo);
  if (conPartners) meta.appendChild(conPartners);
  const crit = resumenCriterios(it);
  if (crit) {
    const sub = it.peso_subjetivo > 0 ? ` (${Math.round(it.peso_subjetivo)} % juicio de valor)` : '';
    meta.appendChild(pildora(crit.texto, {
      clase: crit.clase,
      titulo: `Criterios de adjudicación: ${crit.texto}${sub}`,
    }));
  }
  if (it.num_ofertas !== null && it.num_ofertas !== undefined && it.num_ofertas > 0) {
    meta.appendChild(pildora(
      it.num_ofertas === 1 ? '1 oferta' : `${it.num_ofertas} ofertas`,
      { clase: it.num_ofertas === 1 ? 'ofertas-baja' : 'ofertas',
        titulo: it.num_ofertas === 1
          ? 'Adjudicada con una sola oferta presentada'
          : `${it.num_ofertas} ofertas presentadas` },
    ));
  }
  if (it.prorroga_texto) {
    const pTxt = it.prorroga_meses
      ? `prórroga hasta ${Math.round(it.prorroga_meses)} m`
      : 'con prórroga';
    meta.appendChild(pildora(pTxt, { clase: 'prorroga', titulo: `Prórroga: ${it.prorroga_texto}` }));
  }
  // El enlace entre una consulta o un anuncio previo y el pliego que sale de ellos (ver
  // `radar/enlaces.py`). En la consulta, si ya se ha licitado; en el pliego, que hubo
  // consulta antes: el órgano habló con el mercado, y alguien pudo influir en lo que pide.
  if (it.licitada) {
    const firme = it.licitada !== 'posible';
    meta.appendChild(pildora(firme ? 'Ya licitada' : 'Posible licitación', {
      clase: firme ? 'licitada' : 'licitada posible', ico: 'ico-destello',
      titulo: TEXTO_NIVEL[it.licitada] }));
  } else if (it.consulta_previa) {
    meta.appendChild(pildora(it.tipo_previa === 'previo' ? 'Hubo anuncio previo'
      : 'Hubo consulta previa', {
      clase: 'consulta-previa', titulo: TEXTO_NIVEL[it.consulta_previa] }));
  }
  // Varios anuncios del mismo expediente colapsados en una fila.
  if ((it.anuncios || 1) > 1) {
    meta.appendChild(pildora(`${it.anuncios} anuncios`, { clase: 'anuncios' }));
  }

  // Metadatos descriptivos en una línea limpia separada por «·», para que `.meta` quede
  // solo con las señales que deciden.
  const metaSec = el.querySelector('.meta-sec');
  const sec = [
    it.ccaa,
    it.nivel_admin,
    it.procedimiento,
    it.fuente,
    it.estado_revision && it.estado_revision !== 'nuevo' ? it.estado_revision : '',
  ].filter(Boolean);
  if (sec.length) metaSec.textContent = sec.join(' · ');
  else metaSec.hidden = true;

  el.addEventListener('click', () => abrirPanel(it.id));
  return el;
}

// Con «Cargar más» pulsado dos veces, o un filtro tocado mientras llegaba la página
// siguiente, la respuesta vieja se añadía al final de la lista nueva: tarjetas repetidas
// o de otro filtro. Se descarta la que llega cuando ya no es la de ahora.
let cargandoMas = false;

async function cargarLista(reset = true) {
  // Sin `reset` esto es «Cargar más»: añade al final, así que no se vacía nada ni se
  // avisa de carga; lo que hay en pantalla sigue siendo válido.
  if (!reset && cargandoMas) return;
  const carga = reset ? empezarCarga('lista', 'Cargando…', { tipo: 'lista' }) : null;
  const pasada = pasadas.get('lista');
  if (reset) offset = 0;
  else cargandoMas = true;

  let d;
  try {
    const r = await fetch('/api/bandeja?' + query({ limite: POR_PAGINA, offset }));
    d = await r.json();
  } catch {
    if (carga ? carga.terminar() : pasadas.get('lista') === pasada) {
      $('contador').textContent = 'No se pudo cargar la lista.';
    }
    return;
  } finally {
    if (!reset) cargandoMas = false;
  }
  if (carga ? !carga.terminar() : pasadas.get('lista') !== pasada) return;

  if (d.error) {
    $('contador').textContent = d.error;
    $('mas').hidden = true;
    return;
  }

  ultimoTotal = d.total;
  ultimoTotalSinFiltros = d.total_sin_filtros;
  const frag = document.createDocumentFragment();
  for (const it of d.items) frag.appendChild(tarjeta(it));
  $('lista').appendChild(frag);

  pintarContador();

  const activos = describirFiltros();
  const fa = $('filtros-activos');
  if (activos.length) {
    fa.hidden = false;
    fa.textContent = '';
    fa.appendChild(document.createTextNode('Filtrando por: '));
    for (const f of activos) {
      const chip = document.createElement('span');
      chip.className = 'filtro-chip';
      chip.appendChild(document.createTextNode(f.etiqueta));
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'filtro-chip-x';
      x.title = `Quitar filtro: ${f.etiqueta}`;
      x.setAttribute('aria-label', `Quitar filtro: ${f.etiqueta}`);
      x.textContent = '×';
      x.addEventListener('click', f.quitar);
      chip.appendChild(x);
      fa.appendChild(chip);
    }
    const btn = document.createElement('button');
    btn.className = 'quitar';
    btn.textContent = 'ver todas';
    btn.addEventListener('click', limpiarFiltros);
    fa.appendChild(btn);
  } else {
    fa.hidden = true;
  }

  $('vacio').hidden = d.total !== 0;
  if (d.total === 0) {
    $('vacio').textContent = activos.length
      ? 'Nada con estos filtros.'
      : 'Sin coincidencias todavía. En «Términos de búsqueda» puedes forzar una búsqueda.';
    // Lo que gana una empresa —o un partner— ya no está en plazo: con «Solo abiertas» no
    // sale nunca. Se dice y se ofrece, pero no se desmarca solo.
    if (($('f-empresa').value.trim() || $('f-partner').value) && $('vivas').checked) {
      $('vacio').textContent = 'Lo que ha ganado una empresa ya está adjudicado, así que con ' +
        '«Solo abiertas» no sale. ';
      const b = crear('button', 'quitar-filtros', 'Quitar «Solo abiertas»');
      b.addEventListener('click', () => {
        $('vivas').checked = false;
        $('vivas').dispatchEvent(new Event('change'));
      });
      $('vacio').appendChild(b);
    }
  }
  offset += d.items.length;
  $('mas').hidden = offset >= d.total;
  const qs = query();
  $('exportar').href = '/api/export.csv?' + qs;
  $('exportar-excel').href = '/api/bandeja.xlsx?' + qs;
}
