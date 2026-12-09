'use strict';

const POR_PAGINA = 100;
let offset = 0;
let ultimoTotal = 0;
let ultimoTotalSinFiltros = 0;

const $ = (id) => document.getElementById(id);

const eur = new Intl.NumberFormat('es-ES', {
  style: 'currency', currency: 'EUR', maximumFractionDigits: 0,
});

function fmtImporte(v) {
  return (v === null || v === undefined) ? 'sin importe' : eur.format(v);
}

function fmtFecha(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return iso.slice(0, 10);
  return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
}

// --- Aviso de carga --------------------------------------------------------

// Con histórico en la base, algunas consultas recorren cientos de miles de filas y
// la pestaña tarda en pintarse. Antes no se avisaba de nada y, peor, el contenedor
// se vaciaba DESPUÉS de recibir los datos: durante esos segundos seguía en pantalla
// el contenido de la pestaña anterior y la aplicación parecía congelada.
//
// Tres detalles son los que hacen que el aviso ayude en vez de estorbar:
//   - el contenedor se vacía ANTES de pedir los datos, no después;
//   - el aviso no se pinta hasta pasados 150 ms, para que una consulta rápida no
//     provoque un parpadeo;
//   - cada contenedor lleva número de pasada, y la respuesta que llega tarde
//     —porque ya se ha cambiado de pestaña o de ventana— se descarta en lugar de
//     pintarse encima de lo que se está mirando.
const RETARDO_CARGANDO = 150;
const pasadas = new Map();

function empezarCarga(idContenedor, texto = 'Cargando…') {
  const cont = $(idContenedor);
  const pasada = (pasadas.get(idContenedor) || 0) + 1;
  pasadas.set(idContenedor, pasada);

  cont.innerHTML = '';
  cont.setAttribute('aria-busy', 'true');
  const temporizador = setTimeout(() => {
    if (pasadas.get(idContenedor) === pasada) {
      cont.innerHTML = `<p class="cargando">${texto}</p>`;
    }
  }, RETARDO_CARGANDO);

  // `terminar()` devuelve false si esta carga ya está pisada por otra posterior:
  // quien llama tiene que abandonar sin pintar.
  return {
    terminar() {
      clearTimeout(temporizador);
      if (pasadas.get(idContenedor) !== pasada) return false;
      cont.removeAttribute('aria-busy');
      cont.innerHTML = '';
      return true;
    },
  };
}

let soloNovedades = false;
let cierranEnDias = '';
// El otro filtro que solo pone un contador: «sin vencer» deja fuera lo vencido.
let sinVencidas = '';
let kpiActivo = 'en_plazo';
// El filtro que pone una cifra de «Qué tengo de verdad hoy» (Analítica): `{ etiqueta,
// params }`. No tiene control propio en la barra de filtros, así que se dice en «Filtrando
// por» con su botón para quitarlo.
let filtroAnalitica = null;

// Cada contador de la cabecera y el filtro que aplica. Tiene que coincidir con lo
// que calcula consultas.resumen() o el número volvería a no cuadrar con la lista.
// «sin vencer» no cuenta lo de plazo vencido: con ello decía 412 donde quedaban 101 que
// todavía se podían mirar. Se llamaba «coincidencias», y la lista de debajo decía «15 de
// 412 coincidencias»: la misma palabra para dos cifras. «Coincidencias» es ahora solo el
// total, el de «ver todas». Lo que sigues ya no tiene contador aquí: tiene su vista.
const KPIS = [
  { clave: 'en_plazo', etiqueta: 'abiertas', filtro: { vivas: '1' } },
  { clave: 'cierran_7_dias', etiqueta: 'cierran ≤7d', clase: 'urgente',
    filtro: { vivas: '1', cierran_en_dias: '7' } },
  { clave: 'sin_vencer', etiqueta: 'sin vencer',
    filtro: { vivas: '0', sin_vencidas: '1' } },
  { clave: 'sin_revisar', etiqueta: 'sin revisar', filtro: { vivas: '0', estado: 'nuevo' } },
];

function fmtFechaHora(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return iso.slice(0, 16).replace('T', ' ');
  return d.toLocaleString('es-ES', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

// "57 de 668 coincidencias" en lugar de "57 licitaciones": responde solo a la pregunta
// de por qué no salen todas. Aparte de `cargarLista` porque el triaje en su sitio
// (`aplicarTriajeEnListas`) lo rehace sin volver a pedir la lista.
function pintarContador() {
  const totalTxt = ultimoTotal.toLocaleString('es-ES');
  $('contador').textContent = ultimoTotal === ultimoTotalSinFiltros
    ? `${totalTxt} ${ultimoTotal === 1 ? 'coincidencia' : 'coincidencias'}`
    : `${totalTxt} de ${ultimoTotalSinFiltros.toLocaleString('es-ES')} coincidencias`;
}

function filtros() {
  return {
    q: $('q').value.trim(),
    perfil: $('perfil').value,
    estado: $('estado').value,
    ccaa: $('ccaa').value,
    importe_min: $('importe_min').value,
    orden: $('orden').value,
    vivas: $('vivas').checked ? '1' : '0',
    novedades: soloNovedades ? '1' : '',
    cierran_en_dias: cierranEnDias,
    sin_vencidas: sinVencidas,
    con_plazo: $('con-plazo').checked ? '1' : '',
    ...valoresMasFiltros(),
    ...(filtroAnalitica ? filtroAnalitica.params : {}),
  };
}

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
  ['sda', 'f-sda'],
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
                   'nivel_admin', 'sda']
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
  if (v.organo) partes.push(`organismo «${v.organo}»`);
  if (v.empresa) partes.push(`empresa «${v.empresa}»`);
  if (v.cpv) partes.push(`CPV ${textoOpcion('f-cpv')}`);
  if (v.procedimiento) partes.push(`procedimiento ${v.procedimiento.toLowerCase()}`);
  if (v.importe_max) partes.push(`hasta ${eur.format(Number(v.importe_max))}`);
  if (v.fuente) partes.push(`fuente ${textoOpcion('f-fuente')}`);
  if (v.nivel_admin) partes.push(textoOpcion('f-nivel-admin'));
  if (v.sda) partes.push(v.sda === 'vigentes' ? 'solo SDA vigentes' : 'sin SDA');
  if (v.publicada_desde && v.publicada_hasta) {
    partes.push(`publicadas del ${fmtFecha(v.publicada_desde)} al ${fmtFecha(v.publicada_hasta)}`);
  } else if (v.publicada_desde) {
    partes.push(`publicadas desde el ${fmtFecha(v.publicada_desde)}`);
  } else if (v.publicada_hasta) {
    partes.push(`publicadas hasta el ${fmtFecha(v.publicada_hasta)}`);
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
// abiertas" seguía marcada. Ahora los filtros activos se dicen en voz alta.
function describirFiltros() {
  const partes = [];
  if (filtroAnalitica) partes.push(`desde la Analítica: ${filtroAnalitica.etiqueta}`);
  if ($('vivas').checked) partes.push('solo abiertas (plazo sin vencer)');
  if (cierranEnDias) partes.push(`cierran en ${cierranEnDias} días`);
  if (sinVencidas) partes.push('sin las de plazo vencido');
  if ($('con-plazo').checked) partes.push('sin las que no publican plazo');
  const estado = $('estado');
  if (estado.value) partes.push(estado.options[estado.selectedIndex].text.toLowerCase());
  if ($('perfil').value) partes.push($('perfil').value);
  if ($('ccaa').value) partes.push($('ccaa').value);
  if ($('importe_min').value) {
    partes.push(`desde ${eur.format(Number($('importe_min').value))}`);
  }
  if (soloNovedades) partes.push('solo novedades');
  if ($('q').value.trim()) partes.push(`texto “${$('q').value.trim()}”`);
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
// Los límites de la herramienta, en su vista al pie de la barra lateral. Las cifras salen
// del dato y no escritas a mano —si TED empezara a publicar región, el número baja
// solo—; el resto es prosa fija porque no depende de la base. Ningún porcentaje cableado
// aquí: eso envejece en silencio y acaba mintiendo.
function pintarCobertura(c) {
  if (!c) return;
  const sinCom = c.sin_comunidad.toLocaleString('es-ES');
  const total = c.expedientes.toLocaleString('es-ES');

  const desde = {};
  for (const f of c.fuentes || []) desde[f.fuente] = f.desde;
  const placsp = desde['placsp:licitaciones'];
  const historico = [['PLACSP', placsp], ['TED', desde.ted], ['Cataluña', desde.catalunya]]
    .filter(([, d]) => d).map(([n, d]) => `${n} desde ${d}`).join(', ');

  const puntos = [
    [`TED no publica región.`,
     ` ${sinCom} de ${total} expedientes se quedan sin comunidad ` +
     `(${c.sin_comunidad_ted.toLocaleString('es-ES')} vienen de TED): no entran en el ` +
     `reparto por comunidad ni los encuentra el filtro territorial.`],
    ['La comunidad es la del órgano que contrata, no la del trabajo.',
     ' Las compras centralizadas del Estado se firman en Madrid, así que «Madrid» no es ' +
     'el mercado madrileño: es España comprando desde Madrid.'],
    ['El histórico es desigual.',
     historico ? ` ${historico}.` : ' Todavía no hay histórico descargado.'],
    ['No se busca dentro de los PDF.',
     ' Solo en el título, el objeto y la descripción de los lotes, así que un pliego que ' +
     'solo menciona tu producto por dentro no aparece.'],
    ['Los contratos menores están desactivados.',
     ' De 6.572 de muestra solo pasaban 2 el filtro, y uno traía el importe mal.'],
    ['En el reparto por comunidad, los contratos de más de 50 M€ salen de las barras.',
     ' No caben en la misma escala; van al pie de cada gráfico con su nombre y su importe.'],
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
    <div class="meta"></div>`;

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
    const n = document.createElement('span');
    n.textContent = String(d);
    dias.appendChild(n);
    const u = document.createElement('small');
    u.textContent = 'días';
    dias.appendChild(u);
  }
  derecha.appendChild(dias);

  const desde = it.dias_desde_publicacion;
  if (desde !== null && desde !== undefined) {
    const p = document.createElement('div');
    p.className = it.es_nueva ? 'publicada recien' : 'publicada';
    p.textContent = desde === 0 ? 'hoy'
      : desde === 1 ? 'hace 1 día'
      : `hace ${desde.toLocaleString('es-ES')} días`;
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
      : `publicada hace ${desde} ${desde === 1 ? 'día' : 'días'}`;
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
      : `cierra ${fmtFecha(it.fecha_limite_presentacion)}`;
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
    meta.appendChild(pildora(`ganó ${it.adjudicatario.slice(0, 38)}`, { clase: 'incumbente' }));
  }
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
  // El enlace entre una consulta previa y el pliego que sale de ella (ver
  // `radar/enlaces.py`). En la consulta, si ya se ha licitado; en el pliego, que hubo
  // consulta antes: el órgano habló con el mercado, y alguien pudo influir en lo que pide.
  if (it.licitada) {
    const firme = it.licitada !== 'posible';
    meta.appendChild(pildora(firme ? 'Ya licitada' : 'Posible licitación', {
      clase: firme ? 'licitada' : 'licitada posible', ico: 'ico-destello',
      titulo: TEXTO_NIVEL[it.licitada] }));
  } else if (it.consulta_previa) {
    meta.appendChild(pildora('Hubo consulta previa', {
      clase: 'consulta-previa', titulo: TEXTO_NIVEL[it.consulta_previa] }));
  }
  // Varios anuncios del mismo expediente colapsados en una fila.
  if ((it.anuncios || 1) > 1) {
    meta.appendChild(pildora(`${it.anuncios} anuncios`, { clase: 'anuncios' }));
  }
  if (it.ccaa) meta.appendChild(pildora(it.ccaa));
  if (it.nivel_admin) meta.appendChild(pildora(it.nivel_admin));
  if (it.procedimiento) meta.appendChild(pildora(it.procedimiento));
  meta.appendChild(pildora(it.fuente));
  if (it.estado_revision !== 'nuevo') meta.appendChild(pildora(it.estado_revision));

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
  const carga = reset ? empezarCarga('lista') : null;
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
    fa.textContent = 'Filtrando por: ' + activos.join(' · ');
    const btn = document.createElement('button');
    btn.className = 'quitar';
    btn.textContent = 'ver todas';
    btn.addEventListener('click', limpiarFiltros);
    fa.appendChild(btn);
    if (filtroAnalitica) {
      const quitar = document.createElement('button');
      quitar.className = 'quitar';
      quitar.textContent = 'quitar el de la Analítica';
      quitar.addEventListener('click', () => { filtroAnalitica = null; cargarLista(); });
      fa.appendChild(quitar);
    }
  } else {
    fa.hidden = true;
  }

  $('vacio').hidden = d.total !== 0;
  if (d.total === 0) {
    $('vacio').textContent = activos.length
      ? 'Nada con estos filtros.'
      : 'Sin coincidencias todavía. En «Términos de búsqueda» puedes forzar una búsqueda.';
    // Lo que gana una empresa ya no está en plazo: con «Solo abiertas» no sale nunca.
    // Se dice y se ofrece, pero no se desmarca solo.
    if ($('f-empresa').value.trim() && $('vivas').checked) {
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

// --- Otras licitaciones ----------------------------------------------------
//
// Lo que el radar descarga y no casa con ningún perfil. Es casi toda la base, así que
// arranca acotado —solo lo abierto— y se ordena por temáticas, que son chips de
// selección múltiple: ninguno elegido es «todas».
//
// La primera vez, sin nada guardado, arranca con las temáticas IT marcadas y no con
// todas: con todas, nueve de cada diez fichas son «Resto» y la pestaña se abría con agua
// y protectoras de animales (11.030 abiertas contra 1.217 de IT en la base real). Quien
// quiera el resto lo marca, o desmarca todas.

const TEMAS_OTRAS = 'temas-otras';
let otrasOffset = 0;
let otrasTotal = 0;

function pintarContadorOtras() {
  const total = otrasTotal.toLocaleString('es-ES');
  const partes = [];
  if (otrasTemas.size) partes.push([...otrasTemas].map(nombreTema).join(' + '));
  if ($('otras-vivas').checked) partes.push('solo abiertas');
  if ($('otras-descartadas').checked) partes.push('descartadas');
  $('otras-contador').textContent =
    `${total} ${otrasTotal === 1 ? 'licitación' : 'licitaciones'} fuera de tus perfiles` +
    (partes.length ? ` · ${partes.join(' · ')}` : '');
}
let otrasTemas = new Set();
let otrasTemasDeFabrica = true;
try {
  const guardado = localStorage.getItem(TEMAS_OTRAS);
  if (guardado !== null) {
    otrasTemas = new Set(JSON.parse(guardado));
    otrasTemasDeFabrica = false;
  }
} catch { /* sin almacén se abre con las de fábrica, las IT */ }

// Los chips se crean una vez y luego solo cambian su cifra y su estado. Rehacerlos en
// cada carga movería el foco de quien está navegando con el teclado.
function pintarChipsTemas() {
  const cont = $('otras-temas');
  const todos = [...TEMAS.categorias, ...(TEMAS.resto ? [TEMAS.resto] : [])];
  if (otrasTemasDeFabrica && TEMAS.categorias.length) {
    otrasTemas = new Set(TEMAS.categorias.map((c) => c.clave));
    otrasTemasDeFabrica = false;
  }
  cont.textContent = '';
  for (const c of todos) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip-tema' + (c.clave === (TEMAS.resto || {}).clave ? ' resto' : '');
    b.dataset.tema = c.clave;
    b.setAttribute('aria-pressed', otrasTemas.has(c.clave) ? 'true' : 'false');
    const t = document.createElement('span');
    t.textContent = c.nombre;
    const n = document.createElement('span');
    n.className = 'n';
    b.append(t, n);
    b.addEventListener('click', () => {
      if (otrasTemas.has(c.clave)) otrasTemas.delete(c.clave);
      else otrasTemas.add(c.clave);
      b.setAttribute('aria-pressed', otrasTemas.has(c.clave) ? 'true' : 'false');
      try {
        localStorage.setItem(TEMAS_OTRAS, JSON.stringify([...otrasTemas]));
      } catch { /* sin almacén, la elección dura lo que la ventana */ }
      cargarOtras();
    });
    cont.appendChild(b);
  }
  // Quitar lo elegido que ya no existe: una temática renombrada en una versión nueva
  // dejaría un filtro invisible que nadie puede desmarcar.
  for (const clave of [...otrasTemas]) {
    if (!todos.some((c) => c.clave === clave)) otrasTemas.delete(clave);
  }
}

function cifrasChips(porCategoria) {
  for (const b of $('otras-temas').querySelectorAll('.chip-tema')) {
    const n = porCategoria ? (porCategoria[b.dataset.tema] || 0) : null;
    b.querySelector('.n').textContent = n === null ? '' : n.toLocaleString('es-ES');
  }
}

function queryOtras(extra = {}) {
  const p = new URLSearchParams({
    q: $('otras-q').value.trim(),
    categorias: [...otrasTemas].join(','),
    ccaa: $('otras-ccaa').value,
    tipo: $('otras-tipo').value,
    importe_min: $('otras-importe').value,
    orden: $('otras-orden').value,
    vivas: $('otras-vivas').checked ? '1' : '0',
    estado: $('otras-descartadas').checked ? 'descartado' : '',
    ...extra,
  });
  for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
  return p.toString();
}

let cargandoMasOtras = false;

async function cargarOtras(reset = true) {
  // Ver `cargandoMas`: lo mismo para «Cargar más» de esta pestaña.
  if (!reset && cargandoMasOtras) return;
  const carga = reset
    ? empezarCarga('otras-lista', $('otras-vivas').checked
        ? 'Cargando…'
        : 'Cargando… con las cerradas son cientos de miles y puede tardar unos segundos')
    : null;
  const pasada = pasadas.get('otras-lista');
  if (reset) otrasOffset = 0;
  else cargandoMasOtras = true;

  let d;
  try {
    const r = await fetch('/api/otras?' + queryOtras({ limite: POR_PAGINA, offset: otrasOffset }));
    d = await r.json();
  } catch {
    if (carga ? carga.terminar() : pasadas.get('otras-lista') === pasada) {
      $('otras-contador').textContent = 'No se pudo cargar la lista.';
    }
    return;
  } finally {
    if (!reset) cargandoMasOtras = false;
  }
  if (carga ? !carga.terminar() : pasadas.get('otras-lista') !== pasada) return;

  if (d.error) {
    $('otras-contador').textContent = d.error;
    $('otras-mas').hidden = true;
    return;
  }

  // Sin cifra cuando el servidor no las ha calculado —con las cerradas y sin búsqueda
  // serían ocho segundos solo para esto—, en vez de enseñar ceros que no lo son.
  if (reset) cifrasChips(d.por_categoria);

  const aviso = $('otras-aviso');
  aviso.hidden = !d.clasificacion_pendiente;
  aviso.textContent = d.clasificacion_pendiente
    ? 'Las temáticas se están calculando por primera vez: se hace en la próxima ' +
      'búsqueda y tarda alrededor de un minuto. Hasta entonces, filtrar por temática ' +
      'puede no encontrar nada.'
    : '';

  const frag = document.createDocumentFragment();
  for (const it of d.items) frag.appendChild(tarjeta(it));
  $('otras-lista').appendChild(frag);

  otrasTotal = d.total;
  pintarContadorOtras();

  $('otras-vacio').hidden = d.total !== 0;
  if (d.total === 0) {
    $('otras-vacio').textContent = $('otras-vivas').checked
      ? 'Nada abierto con estos filtros. Prueba a quitar «Solo abiertas».'
      : 'Nada con estos filtros.';
  }
  otrasOffset += d.items.length;
  $('otras-mas').hidden = otrasOffset >= d.total;
}

// --- Buscar ahora ----------------------------------------------------------

// El texto del botón va en su propio <span>: el botón lleva dentro un <svg>, y
// asignarle `textContent` al botón entero se llevaba el icono por delante en cuanto
// empezaba la primera búsqueda.
function etiquetaBoton(texto) {
  $('buscar-ahora-txt').textContent = texto;
}

let vigilando = null;
let seVioEnMarcha = false;
let ticsVigilando = 0;

// 8 × 1,5 s: las cifras de la cabecera se refrescan cada 12 segundos mientras carga.
const TICS_POR_REFRESCO = 8;

function fmtBytes(n) {
  const mb = (n || 0) / (1024 * 1024);
  return mb >= 1024
    ? (mb / 1024).toFixed(1).replace('.', ',') + ' GB'
    : Math.round(mb) + ' MB';
}

// La misma cadena que `_ritmo()` en progreso.py, para que la terminal y la pantalla no
// digan cifras distintas. `fmtBytes` no sirve aquí: redondea a MB enteros y estas
// descargas van por debajo de 2 MB/s, así que saldrían todas como «1 MB».
function fmtVelocidad(bytesPorS) {
  return ((bytesPorS || 0) / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB/s';
}

// Mismo formato que la línea de la terminal: 45s, 12m, 1h 39m.
// Qué está pasando, en una frase. La compone `progreso._frase()` en Python y se usa
// tal cual en los tres sitios que lo cuentan —la terminal, la pantalla de arranque y el
// detalle del botón— para que no puedan discrepar. Lo único que se añade aquí es la
// etapa, que solo existe en la carga inicial.
function fraseProgreso(det) {
  if (!det) return 'Preguntando a las fuentes…';
  const etapa = det.etapas ? `Etapa ${det.etapa} de ${det.etapas}. ` : '';
  return etapa + (det.frase || det.resumen || 'Preparando la búsqueda…');
}

// Porcentaje solo cuando la fuente ha dicho cuánto pesa lo que manda. Si no, barra
// indeterminada: es más honesto que un porcentaje inventado, y al lado está la frase,
// que sí avanza.
function barraProgreso(barra, det) {
  if (det && (det.fase || '').startsWith('descargando') && det.bytes_total > 0) {
    barra.max = det.bytes_total;
    barra.value = det.bytes;
  } else {
    barra.removeAttribute('value');
  }
}

function fmtDuracion(segundos) {
  const s = Math.round(segundos || 0);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

// Aviso de que hay una búsqueda entrando por detrás. Dos formas:
//   - la carga inicial (`detalle.etapas` > 0), con sus etapas y lo que cuesta cada una;
//   - una búsqueda normal, en corto. Antes esta no salía —«ya se cuenta en la cabecera»—,
//     pero desde que la pantalla de arranque deja entrar sin esperar, alguien tiene que
//     decir que sigue buscando y que el resumen llegará al terminar. Mientras la pantalla
//     de arranque está delante no se pinta: lo cuenta ella.
function pintarCarga(det, explicacion) {
  const caja = $('carga');
  if (!det || enArranque) {
    caja.hidden = true;
    return;
  }
  caja.hidden = false;
  $('carga-etapa').closest('label').hidden = !det.etapas;
  if (!det.etapas) {
    $('carga-titulo').textContent = 'Sigue buscando licitaciones nuevas';
    $('carga-detalle').textContent = explicacion ||
      'Puedes trabajar mientras: al terminar te avisará aquí con el resumen de lo nuevo.';
    $('carga-latido').textContent =
      (det.frase || det.resumen || '') + (det.segundos ? ` Lleva ${fmtDuracion(det.segundos)}.` : '');
    pintarBarraTarea(det);
    return;
  }

  $('carga-titulo').textContent =
    `Se está trayendo el histórico · etapa ${det.etapa} de ${det.etapas}` +
    (det.etiqueta ? ` · ${det.etiqueta}` : '');
  // Qué cubre esta etapa y lo que va a tardar. Decir de antemano que son dos horas es
  // lo que evita que una espera normal se lea como un cuelgue.
  $('carga-detalle').textContent = [
    det.detalle_etapa ? det.detalle_etapa.charAt(0).toUpperCase() + det.detalle_etapa.slice(1) + '.' : '',
    det.coste ? `Esta etapa lleva ${det.coste}.` : '',
    'Puedes trabajar mientras: las licitaciones van apareciendo solas.',
  ].filter(Boolean).join(' ');
  // La frase la compone el indicador en Python, para que la terminal y esto cuenten lo
  // mismo. Aquí solo se le añade el reloj, que es lo que demuestra que avanza.
  $('carga-latido').textContent =
    (det.frase || det.resumen || '') + (det.segundos ? ` Lleva ${fmtDuracion(det.segundos)}.` : '');

  $('carga-etapa-txt').textContent = `etapa ${det.etapa} de ${det.etapas}`;
  const etapa = $('carga-etapa');
  etapa.max = det.etapas;
  etapa.value = Math.max(0, det.etapa - 1);
  pintarBarraTarea(det);
}

// La barra de lo que se está haciendo ahora mismo: bytes, ficheros del ZIP o nada.
function pintarBarraTarea(det) {
  const barra = $('carga-tarea');
  const txt = $('carga-tarea-txt');
  const quien = det.titulo || det.fuente || 'preparando';
  const descargando = (det.fase || '').startsWith('descargando');
  if (descargando && det.bytes_total > 0) {
    barra.max = det.bytes_total;
    barra.value = det.bytes;
    txt.textContent = `descargando ${fmtBytes(det.bytes)} de ${fmtBytes(det.bytes_total)}`;
  } else if (descargando) {
    // La descarga manda sobre el contador de ficheros aunque este traiga números: son
    // los del ZIP del año anterior, y dejarlos pintados es lo que hacía parecer que la
    // aplicación se había quedado clavada al 100%.
    barra.removeAttribute('value');
    txt.textContent =
      `descargando ${fmtBytes(det.bytes)}` +
      (det.bytes_por_s ? ` · ${fmtVelocidad(det.bytes_por_s)}` : '') +
      ' — el servidor no dice cuánto pesa, así que no hay porcentaje';
  } else if (det.subtareas > 0) {
    barra.max = det.subtareas;
    barra.value = det.subtarea;
    txt.textContent = `fichero ${det.subtarea} de ${det.subtareas} del ZIP`;
  } else {
    // Sin total conocido la barra se deja indeterminada: es más honesto que
    // inventarse un porcentaje que no significa nada.
    barra.removeAttribute('value');
    txt.textContent = quien;
  }
}

// Devuelve true si al salir hay una búsqueda corriendo, que es lo que necesita saber
// la pantalla de arranque para decidir si espera o entra directamente.
async function lanzarBusqueda(opciones = {}) {
  const btn = $('buscar-ahora');
  let r, d;
  try {
    r = await fetch('/api/buscar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opciones),
    });
    d = await r.json();
  } catch {
    $('ultima-busqueda').textContent = 'no se ha podido hablar con el radar';
    return false;
  }
  if (!r.ok) {
    // 409 = ya hay una en marcha; no es un error, solo hay que esperarla. Pasa a
    // diario durante la carga inicial, que dura horas y tiene el cerrojo tomado.
    $('ultima-busqueda').textContent = r.status === 409
      ? 'ya se está descargando; espera a que termine'
      : (d.error || 'No se pudo lanzar la búsqueda.');
    if (r.status === 409) {
      vigilarBusqueda();
      return true;
    }
    return false;
  }
  btn.disabled = true;
  etiquetaBoton('Buscando…');
  // Antes de que el vigilante dé su primera vuelta pasa segundo y medio, y un botón
  // que se apaga sin decir nada durante segundo y medio parece un botón roto.
  pintarProgresoBusqueda(null);
  vigilarBusqueda();
  return true;
}

// El detalle debajo del botón de «Términos de búsqueda». Se pinta siempre que hay algo
// en marcha, la haya lanzado el botón o no: si entras ahí mientras corre la carga
// inicial, tiene que decirte por qué el botón está desactivado.
function pintarProgresoBusqueda(det) {
  $('busqueda-progreso').hidden = false;
  $('busqueda-frase').textContent =
    fraseProgreso(det) + (det && det.segundos ? ` Lleva ${fmtDuracion(det.segundos)}.` : '');
  barraProgreso($('busqueda-barra'), det);
}

function ocultarProgresoBusqueda() {
  $('busqueda-progreso').hidden = true;
}

// Devuelve una promesa que se cumple cuando la búsqueda termina, con la bandeja ya
// recargada. La pantalla de arranque la espera; el botón no, que para eso tiene su
// propio detalle debajo. Si ya había un vigilante, se devuelve su misma promesa: dos
// intervalos sobre el mismo estado se pisarían el botón.
let vigilancia = null;

function vigilarBusqueda() {
  if (vigilancia) return vigilancia;
  let cumplir;
  vigilancia = new Promise((r) => { cumplir = r; });
  const btn = $('buscar-ahora');
  seVioEnMarcha = false;
  ticsVigilando = 0;
  // El aviso de la búsqueda anterior ya no vale: va a haber otro.
  $('busqueda-terminada').hidden = true;

  vigilando = setInterval(async () => {
    let d;
    try {
      d = await (await fetch('/api/busqueda-estado')).json();
    } catch {
      return;  // el servidor puede tardar un instante; se reintenta al siguiente tic
    }
    if (d.en_marcha) {
      seVioEnMarcha = true;
      const det = d.detalle;
      // La última línea del registro cuenta como señal de vida: al principio de una
      // búsqueda la instantánea todavía no existe, pero el registro ya escribe.
      senalDeVida('busqueda', huellaDetalle(det) + (d.progreso || []).slice(-1));
      btn.disabled = true;
      etiquetaBoton(det && det.etapas
        ? `Carga inicial (${det.etapa}/${det.etapas})`
        : 'Buscando…');
      pintarCarga(det, d.explicacion);
      pintarProgresoBusqueda(det);
      // De la carga inicial solo se espera aquí la etapa 1, la de unos minutos: sin ella
      // la bandeja de una instalación nueva está vacía. De la 2 en adelante son horas, y
      // esas no se esperan con la aplicación tapada: se entra y las cuenta el aviso de
      // la cabecera, que dice «puedes trabajar mientras». Si ya está a la vista el
      // resumen con «Continuar», no se toca nada: es quien ha lanzado esas etapas.
      if (enArranque && $('arranque-resumen').hidden) {
        const deHoras = Boolean(det && det.etapas && det.etapa > 1);
        if (cumplirEtapa1 && det && det.etapas) cumplirEtapa1(det);
        if (!deHoras) {
          pintarArranque(det);
          pintarLentitud(det, d.explicacion);
        } else if (!cumplirEtapa1) {
          cerrarArranque();
        }
      }
      // Durante la carga inicial toda la narración vive en el bloque de abajo. Aquí
      // solo el estado corto: antes se pintaba la última línea del log recortada a 90
      // caracteres, que decía lo mismo en jerga y cortada a mitad de palabra.
      if (det && det.etapas) {
        $('ultima-busqueda').textContent =
          `carga inicial en marcha · etapa ${det.etapa} de ${det.etapas}` +
          (det.segundos ? ` · ${fmtDuracion(det.segundos)}` : '');
      } else {
        const ultima = (d.progreso || []).filter((l) => !l.startsWith('Evaluando')).pop();
        $('ultima-busqueda').textContent = ultima ? ultima.slice(0, 90) : 'descargando…';
      }

      // Solo los contadores, y no la lista: cada etapa de la carga inicial reevalúa
      // los perfiles, así que las cifras van subiendo y es eso lo que hay que poder
      // ver sin recargar. Recargar la lista movería el sitio por donde se va leyendo.
      if (++ticsVigilando % TICS_POR_REFRESCO === 0) cargarResumen();
      return;
    }
    clearInterval(vigilando);
    vigilando = null;
    pintarCarga(null);
    ocultarProgresoBusqueda();
    btn.disabled = false;
    etiquetaBoton('Buscar ahora');
    if (seVioEnMarcha) {
      await cargarResumen();
      await cargarLista();
      // Si la pantalla de arranque ya no está —se entró sin esperar, o es la búsqueda
      // de «Buscar ahora»—, nadie más va a contar lo que ha traído.
      if (!enArranque) avisarBusquedaTerminada();
      if (vistaActual === 'resumen') cargarResumenVista();
    }
    // Lo último, y después de recargar: quien espera la promesa destapa la bandeja ya
    // con lo que se acaba de traer, no con lo de ayer rellenándose a la vista.
    vigilancia = null;
    cumplir();
    // Se entró sin esperar a la etapa 1 de la carga inicial: nadie más va a lanzar las
    // que faltan. Con la pantalla de arranque delante lo hace ella, después del resumen.
    if (!enArranque) seguirCargaInicial();
  }, 1500);
  return vigilancia;
}

// --- Pantalla de arranque --------------------------------------------------
//
// Al abrir la aplicación se hacen dos cosas, en este orden, y ninguna se puede saltar:
//
//   1. Instalar la versión nueva del programa, si la hay. Primero, porque la búsqueda
//      tiene que correr ya con el código nuevo, y porque instalar reinicia la
//      aplicación: buscar antes sería buscar para nada.
//   2. Traer lo publicado desde la última vez. Antes esto no lo hacía nadie y había que
//      acordarse de pulsar «Buscar ahora».
//
// Lo que se ve mientras tanto es el progreso de verdad —la misma frase que escribe la
// terminal—, no un «cargando» fijo.
//
// Hay dos salidas manuales, y las dos aparecen solo cuando hacen falta: cuando la
// búsqueda pasa de dos minutos —va lenta, se explica por qué y se recomienda esperar,
// ver `pintarLentitud()`— y cuando algo deja de dar señales de vida, ver
// `vigilarCuelgue()`. Hay además dos casos en los que no se espera, porque no son
// saltarse nada:
//   - la carga inicial de horas (de la etapa 2 en adelante) no se espera aquí: se entra
//     y la narra el aviso de la cabecera, que dice «puedes trabajar mientras». La etapa
//     1, la de unos minutos, sí: es la que llena una instalación nueva;
//   - si ya se buscó hace menos de diez minutos no se vuelve a buscar: la búsqueda ya
//     está hecha, y abrir y cerrar la ventana no debería costar un minuto cada vez.
//     La versión, en cambio, se comprueba siempre: es una sola pregunta a GitHub.

let enArranque = true;

// Cuánto vale una búsqueda antes de repetirla, en minutos. Lo que se publique en diez
// minutos no justifica esperar otro minuto delante de una pantalla de espera.
const MINUTOS_FRESCO = 10;

// Cuánto sin ninguna señal de vida antes de ofrecer la salida. Tres minutos y no
// menos: PLACSP se queda hasta dos minutos callado en cada intento de conexión antes
// de reintentar, y eso es lentitud, no un cuelgue. Por encima de eso, lo que no
// contesta no va a contestar.
const SIN_SENALES_MS = 3 * 60 * 1000;

let ultimaSenal = Date.now();
let ultimaHuella = '';

function cerrarArranque() {
  if (!enArranque) return;
  enArranque = false;
  $('arranque').hidden = true;
  // Se entra: lo que hay ahora pasa a ser «la última vez» para la próxima. Sin esperar
  // la respuesta, y sin quejarse si no llega: lo peor que pasa es que la próxima vez
  // «Desde la última vez» cuente un poco de más.
  fetch('/api/resumen/apertura', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  // Si la búsqueda sigue por detrás, que lo diga la cabecera desde ya y no al siguiente
  // tic del vigilante.
  if (vigilando) estadoBusqueda().then((d) => d && d.en_marcha && pintarCarga(d.detalle, d.explicacion));
  // Ya dentro: si algo de lo que sigues se ha adjudicado, o se acerca una relicitación,
  // se dice ahora.
  avisarAdjudicaciones();
}

// --- Avisos al entrar ----------------------------------------------------------
//
// Al entrar (y al terminar una búsqueda con la app abierta), un diálogo con:
// - cada licitación que sigues o en la que te has presentado y tiene adjudicatario
//   nuevo: quién ganó y por cuánto (ver `radar/avisos_adjudicacion.py`);
// - las relicitaciones esperadas cuya ventana se abre: el momento de llamar al cliente
//   antes de que salga el pliego (ver `radar/relicitacion.py`);
// - lo que sigues y ha cambiado: plazo ampliado o adelantado, documentos nuevos,
//   rectificación de TED o anulación (ver `radar/avisos_cambios.py`).
// Solo se quita con «OK», que apunta lo enseñado en el servidor para no volver a avisar.
// Pulsar un elemento con ficha hace lo mismo que «OK» y abre esa ficha.

// Lo que hay en pantalla, para apuntarlo al pulsar «OK»; null si no está abierto.
let avisosEnPantalla = null;

function itemAviso(que, quien, linea, clase = 'gano', id = null) {
  const li = document.createElement('li');
  li.append(crear('span', 'que', que || 'Licitación sin título'),
            crear('span', 'quien', quien || ''), crear('span', clase, linea));
  if (id != null) {
    li.classList.add('con-ficha');
    li.tabIndex = 0;
    li.title = 'Abrir la ficha (cierra el aviso, como «OK»)';
    const abrir = () => { cerrarAdjudicaciones(); abrirPanel(id); };
    li.addEventListener('click', abrir);
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrir(); }
    });
  }
  return li;
}

// Lo que ha cambiado de un expediente que sigues, en una línea.
function textoCambios(cambios) {
  return cambios.map((c) => {
    if (c.tipo === 'anulada') return 'Anulada o desistida';
    if (c.tipo === 'resuelta') return 'Declarada desierta o resuelta';
    if (c.tipo === 'cierre_inminente') {
      if (c.dias === 0) return 'Cierra hoy';
      if (c.dias === 1) return 'Cierra mañana';
      return `Cierra en ${c.dias} días (${fmtFecha(c.ahora)})`;
    }
    if (c.tipo === 'plazo_ampliado') {
      return `Plazo ampliado: del ${fmtFecha(c.antes)} al ${fmtFecha(c.ahora)}`;
    }
    if (c.tipo === 'plazo_adelantado') {
      return `Plazo adelantado: del ${fmtFecha(c.antes)} al ${fmtFecha(c.ahora)}`;
    }
    if (c.tipo === 'plazo_publicado') return `Ya tiene fin de plazo: ${fmtFecha(c.ahora)}`;
    if (c.tipo === 'evaluacion') return 'Ha pasado a fase de evaluación';
    if (c.tipo === 'importe_cambiado') {
      return `Importe modificado: de ${fmtImporte(c.antes)} a ${fmtImporte(c.ahora)}`;
    }
    if (c.tipo === 'documentos') {
      return c.n === 1 ? 'Un documento nuevo en los pliegos'
        : `${c.n} documentos nuevos en los pliegos`;
    }
    if (c.tipo === 'rectificacion') {
      return c.n === 1 ? 'Rectificación publicada en TED'
        : `${c.n} rectificaciones publicadas en TED`;
    }
    return '';
  }).filter(Boolean).join(' · ');
}

async function avisarAdjudicaciones() {
  if (avisosEnPantalla || enArranque) return;
  let r;
  try {
    r = await pedirJSON('/api/avisos-al-abrir');
  } catch {
    return;
  }
  const adj = (r && r.adjudicaciones) || [];
  const reli = (r && r.relicitaciones) || [];
  const camb = (r && r.cambios) || [];
  // Dos llamadas casi a la vez (entrar y terminar la búsqueda): solo pinta la primera.
  if ((!adj.length && !reli.length && !camb.length) || avisosEnPantalla || enArranque) return;
  avisosEnPantalla = { adjudicaciones: adj.map((a) => a.clave),
                       relicitaciones: reli.map((a) => a.clave),
                       cambios: camb.map((a) => a.clave) };
  const titulos = [];
  if (camb.length) {
    titulos.push(camb.length === 1 ? 'Ha cambiado algo que sigues'
      : `Han cambiado ${camb.length} licitaciones que sigues`);
  }
  if (adj.length) {
    titulos.push(adj.length === 1 ? 'Se ha adjudicado algo que sigues'
      : `Se han adjudicado ${adj.length} licitaciones que sigues`);
  }
  if (reli.length) {
    titulos.push(reli.length === 1 ? 'Se acerca una relicitación'
      : `Se acercan ${reli.length} relicitaciones`);
  }
  $('adjudicadas-titulo').textContent = titulos.join(' · ');
  const lista = $('adjudicadas-lista');
  lista.textContent = '';
  // Con más de un tipo de aviso, cada uno con su encabezado.
  const varios = [adj, reli, camb].filter((l) => l.length).length > 1;
  // Primero lo que cambia en lo que sigues: un plazo que se mueve es lo más urgente.
  if (camb.length && varios) lista.appendChild(crear('li', 'seccion', 'Cambios en lo que sigues'));
  for (const c of camb) {
    lista.appendChild(itemAviso(c.objeto, c.organo, textoCambios(c.cambios), 'cambio', c.id));
  }
  if (adj.length && varios) lista.appendChild(crear('li', 'seccion', 'Adjudicaciones'));
  for (const a of adj) {
    lista.appendChild(itemAviso(a.objeto, a.organo, `Ganó ${a.adjudicatario}`
      + (a.importe_adjudicacion != null ? ` por ${fmtImporte(a.importe_adjudicacion)}` : '')
      + (a.fecha_adjudicacion ? ` · ${fmtFecha(a.fecha_adjudicacion)}` : ''), 'gano', a.id));
  }
  if (reli.length && varios) lista.appendChild(crear('li', 'seccion', 'Relicitaciones que se acercan'));
  for (const a of reli) {
    const cuando = a.abierta ? `Debería salir ya (${a.texto})`
      : `Debería salir en ${a.texto}`;
    lista.appendChild(itemAviso(a.objeto,
      [a.organo, a.adjudicatario ? `ahora lo tiene ${a.adjudicatario}` : ''].filter(Boolean).join(' · '),
      `${cuando}: buen momento para llamar. Confianza ${a.confianza}: ${a.motivo}.`,
      'cuando'));
  }
  $('adjudicadas').hidden = false;
  // Que se lea desde el título: enfocar «OK» sin más bajaba hasta el final de la lista.
  $('adjudicadas').scrollTop = 0;
  $('adjudicadas-ok').focus({ preventScroll: true });
}

function cerrarAdjudicaciones() {
  if (!avisosEnPantalla) return;
  const vistos = avisosEnPantalla;
  avisosEnPantalla = null;
  $('adjudicadas').hidden = true;
  // Sin esperar: si no llegara, lo peor es que la próxima vez se vuelva a avisar.
  fetch('/api/avisos-al-abrir/vistos', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(vistos) }).catch(() => {});
}

// A partir de cuánto se dice que la búsqueda va lenta y se ofrece entrar. Dos minutos:
// una búsqueda normal con las fuentes contestando bien tarda alrededor de uno.
const LENTA_TRAS_S = 120;

function pintarLentitud(det, explicacion) {
  const lenta = Boolean(det && det.segundos >= LENTA_TRAS_S) && $('arranque-colgado').hidden;
  $('arranque-lenta').hidden = !lenta;
  if (lenta) {
    $('arranque-lenta-porque').textContent = explicacion ||
      'Las plataformas oficiales a veces responden muy despacio. Lo que ya ha llegado ' +
      'queda guardado.';
  }
}

// Algo ha cambiado en lo que se está esperando: bytes, fase, fichas, versión. Se
// compara la huella y no el hecho de haber contestado, porque un proceso atascado sigue
// dejando su última instantánea en disco y el servidor la sirve igual de bien.
function senalDeVida(quien, huella) {
  const nueva = `${quien}|${huella}`;
  if (nueva === ultimaHuella) return;
  ultimaHuella = nueva;
  ultimaSenal = Date.now();
  $('arranque-colgado').hidden = true;
}

// Sin `segundos`, que cambia en cada instantánea aunque no se mueva nada más: con él,
// una descarga clavada parecería viva para siempre.
function huellaDetalle(det) {
  if (!det) return '';
  return [det.etapa, det.fuente, det.tarea, det.fase, det.bytes, det.paginas,
          det.fichas, det.subtarea].join('·');
}

// Por reloj y no por los tics de ningún vigilante: si lo que falla es el propio
// servidor, las peticiones fallan sin contar nada y esto tiene que seguir mirando.
function vigilarCuelgue() {
  const reloj = setInterval(() => {
    if (!enArranque) {
      clearInterval(reloj);
      return;
    }
    const callado = Date.now() - ultimaSenal;
    if (callado < SIN_SENALES_MS) return;
    $('arranque-colgado-txt').textContent =
      `Lleva ${fmtDuracion(callado / 1000)} sin dar señales de vida: parece que se ha ` +
      'quedado colgado. Puedes entrar con lo que ya hay; se volverá a intentar la ' +
      'próxima vez que abras la aplicación.';
    $('arranque-colgado').hidden = false;
    // Una sola salida a la vista: dos botones de entrar con textos distintos confunden.
    $('arranque-lenta').hidden = true;
  }, 5000);
}

function pasoArranque(texto) {
  $('arranque-paso').textContent = texto;
}

function pintarArranque(det) {
  // En la primera vez, qué trae la etapa y lo que cuesta, con el texto de
  // `pipeline.ETAPAS_PRIMERA_CARGA`: es lo que convierte unos minutos de espera en algo
  // que se entiende.
  if (det && det.etapas && det.etiqueta && !$('arranque-explica').hidden) {
    $('arranque-explica-etapa').textContent =
      `Ahora: ${det.etiqueta.charAt(0).toLowerCase()}${det.etiqueta.slice(1)}, ` +
      `${det.coste || 'unos minutos'}.`;
  }
  $('arranque-frase').textContent = fraseProgreso(det);
  barraProgreso($('arranque-barra'), det);
  $('arranque-tiempo').textContent =
    det && det.segundos ? `Lleva ${fmtDuracion(det.segundos)}.` : '';
}

function buscadoHaceMenosDe(iso, minutos) {
  if (!iso) return false;
  const cuando = new Date(iso);
  if (isNaN(cuando)) return false;
  return (Date.now() - cuando.getTime()) < minutos * 60 * 1000;
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

async function pedirJSON(url, opciones) {
  return (await fetch(url, opciones)).json();
}

async function estadoBusqueda() {
  try {
    return await pedirJSON('/api/busqueda-estado');
  } catch {
    return null;
  }
}

// --- Paso 1: la versión ------------------------------------------------------

// Las fases que no son descarga no tienen frase propia en `progreso._frase()`, que
// está pensado para las fuentes de datos. Para estas cuatro se dice aquí.
const FRASES_ACTUALIZACION = {
  comprobando: 'Preguntando a GitHub cuál es la última versión publicada.',
  verificando: 'Comprobando que lo descargado es lo que se ha publicado.',
  descomprimiendo: 'Descomprimiendo la aplicación nueva.',
  sustituyendo: 'Poniendo el programa nuevo en su sitio. Lo anterior se guarda al lado.',
};

function pintarInstalacion(det) {
  const propia = det && FRASES_ACTUALIZACION[det.fase];
  if (propia) {
    $('arranque-frase').textContent = propia;
    barraProgreso($('arranque-barra'), null);
  } else {
    pintarArranque(det);
    if (!det) $('arranque-frase').textContent = 'Preparando la instalación…';
  }
}

// El motivo va en la cabecera y no en un diálogo: no hay nada que decidir, solo que
// saber por qué se sigue en la versión de antes.
function avisarVersionNoInstalada(version, mensaje) {
  const caja = $('aviso-version');
  caja.hidden = false;
  caja.innerHTML = '<p><strong></strong> <span class="pista"></span></p>';
  caja.querySelector('strong').textContent =
    `No se ha podido instalar la versión ${version}.`;
  caja.querySelector('.pista').textContent =
    (mensaje || 'No ha dicho por qué.') +
    ' Se volverá a intentar la próxima vez que abras la aplicación.';
}

// Devuelve true si la aplicación se está reiniciando con la versión nueva: entonces no
// hay que seguir con nada más, esta página está a punto de desaparecer.
async function instalarVersionNueva() {
  pasoArranque('Paso 1 de 2 · versión del programa');
  $('arranque-titulo').textContent = 'Comprobando si hay una versión nueva';
  pintarInstalacion({ fase: 'comprobando' });

  let info;
  try {
    info = await pedirJSON('/api/actualizacion');
  } catch {
    return false;  // sin servidor no hay nada que instalar; lo dirá la bandeja
  }
  // Se guarda para el resumen del final, que dice en qué versión estás y si es la
  // última: es la misma pregunta a GitHub, no hace falta repetirla.
  infoVersion = info;
  // Sin red o sin releases no se puede instalar nada. No es saltarse el paso: es que
  // no ha habido respuesta, y quedarse aquí esperándola no la va a traer.
  if (!info.hay_nueva) return false;

  const version = info.version_nueva;
  versionAnterior = info.version_actual;
  const tienes = `Tienes la ${info.version_actual}.`;
  $('arranque-titulo').textContent = `Instalando la versión ${version}`;
  $('arranque-tiempo').textContent = tienes;
  let lanzada;
  try {
    lanzada = await pedirJSON('/api/actualizacion', { method: 'POST' });
  } catch {
    lanzada = { ok: false, mensaje: 'No se ha podido hablar con el radar.' };
  }
  if (!lanzada.ok) {
    avisarVersionNoInstalada(version, lanzada.mensaje);
    return false;
  }

  let resultado = null;
  while (enArranque) {
    await dormir(1000);
    let e;
    try {
      e = await pedirJSON('/api/actualizacion/estado');
    } catch {
      continue;  // un tic sin contestar no es un cuelgue; muchos seguidos, sí
    }
    senalDeVida('version', `${e.en_marcha}|${huellaDetalle(e.detalle)}`);
    if (e.en_marcha) {
      pintarInstalacion(e.detalle);
      if (!$('arranque-tiempo').textContent) $('arranque-tiempo').textContent = tienes;
      continue;
    }
    resultado = e.resultado;
    break;
  }
  if (!enArranque) return false;

  // `sin_cambios` es que otra ventana la instaló mientras tanto: no hay nada que
  // avisar, y el reinicio ya lo hará quien la instaló.
  if (!resultado || !resultado.ok || resultado.sin_cambios) {
    if (!resultado || !resultado.sin_cambios) {
      avisarVersionNoInstalada(version, resultado && resultado.mensaje);
    }
    return false;
  }

  $('arranque-titulo').textContent = `Reiniciando con la versión ${version}`;
  $('arranque-frase').textContent =
    'Instalada. La aplicación se vuelve a abrir sola; tu base de datos, tu triaje y ' +
    'tus términos de búsqueda no se han tocado.';
  barraProgreso($('arranque-barra'), null);
  $('arranque-tiempo').textContent = '';
  return reiniciarConVersion(version, resultado.app_nueva);
}

// El puente con la ventana de macOS, si la hay. En el navegador no existe.
// Lo que sabe hacer la ventana nativa. Lo declara ella al cargar la página
// (`window.radarVentana`, ver `Radar.swift`); las de antes de la 2.4.1 no declaran nada.
function ventanaPuede(capacidad) {
  const v = window.radarVentana;
  return Boolean(v && Array.isArray(v.puede) && v.puede.includes(capacidad));
}

function ventanaNativa() {
  return window.webkit && window.webkit.messageHandlers &&
    window.webkit.messageHandlers.radar;
}

// El número del icono de la aplicación en el Dock: lo mismo que «N nuevas» de la barra
// lateral, más las consultas previas que sigues cuyo pliego ha salido. Lo pone la ventana
// de macOS; en el navegador no hay icono al que ponérselo.
let ultimaInsignia = null;
function avisarIcono(n) {
  const nativa = ventanaNativa();
  const numero = Math.max(0, Number(n) || 0);
  if (!nativa || numero === ultimaInsignia) return;
  ultimaInsignia = numero;
  nativa.postMessage({ accion: 'insignia', numero });
}

// Con la aplicación abierta todo el día, quien busca cada N horas es el servidor
// (`radar/automatica.py`), no esta página: con la ventana cerrada WebKit ralentiza los
// temporizadores de una página que no se ve. Aquí solo se está atento a dos cosas:
//   - si hay una búsqueda en marcha que nadie está vigilando —la ha lanzado el servidor,
//     la tarea de las mañanas o `start.command`—, se vigila, para que la cabecera cuente
//     cómo va y al terminar salga «Búsqueda terminada: N nuevas»;
//   - cada pocos minutos se refrescan las cifras y el número del icono.
// Nada de esto corre con la pantalla de arranque delante: ahí ya se está esperando.
const SEGUNDOS_ENTRE_MIRADAS = 60;
const MIRADAS_POR_REFRESCO = 5;
let miradas = 0;
setInterval(async () => {
  if (enArranque || vigilancia) return;
  const d = await estadoBusqueda();
  if (d && d.en_marcha) {
    vigilarBusqueda();
    return;
  }
  if (++miradas % MIRADAS_POR_REFRESCO === 0) cargarResumen();
}, SEGUNDOS_ENTRE_MIRADAS * 1000);

// Lo llama la ventana de macOS al pulsar el aviso de «N licitaciones nuevas»: la
// Bandeja con solo lo nuevo, que es lo que el aviso acaba de contar.
window.verNovedades = async () => {
  if (enArranque) return;
  await cargarResumen();
  soloNovedades = true;
  $('tab-novedades').classList.add('activo');
  mostrarVista('bandeja');
  await cargarLista();
};

async function reiniciarConVersion(version, appNueva) {
  const nativa = ventanaNativa();
  if (appNueva) {
    // La app empaquetada: el cambio de un bundle por otro solo lo puede hacer la
    // ventana, cerrándose. Si no hay ventana —no debería pasar: esa copia no tiene
    // start.command— se dice y se sigue.
    if (nativa) {
      nativa.postMessage({ accion: 'instalar-app', ruta: appNueva, version });
      return true;
    }
    avisarVersionNoInstalada(version,
      `Está descargada en ${appNueva}, pero solo la aplicación de macOS puede ponerla ` +
      'en su sitio.');
    return false;
  }
  if (nativa) {
    // Copia de trabajo dentro de la ventana: ella rehace el .app con el código nuevo y
    // se vuelve a abrir. Si no puede rehacerse, llama a `reiniciarServidorYRecargar()`.
    nativa.postMessage({ accion: 'reiniciar', version });
    return true;
  }
  await reiniciarServidorYRecargar();
  return true;
}

// La versión que ejecutaba el servidor antes de instalar. Es con lo que se sabe que el
// reinicio ha terminado: cuando el servidor deja de decir esta.
let versionAnterior = null;

// Reinicia el proceso de Python (mismo PID, código nuevo) y recarga esta página cuando
// el servidor ya es otro. Es el camino del navegador, y el de reserva de la ventana de
// macOS cuando no consigue rehacerse.
//
// Se espera a que deje de ser la versión vieja, no a que sea la nueva: la etiqueta
// puede llevar «v» delante o no, y una versión futura podría no tener siquiera este
// endpoint —un 404 también dice que ya no es el servidor de antes—.
async function reiniciarServidorYRecargar() {
  try {
    await fetch('/api/reiniciar', { method: 'POST' });
  } catch { /* si ya se está reiniciando, no contesta: es lo esperado */ }
  for (;;) {
    await dormir(1000);
    let r;
    try {
      r = await fetch('/api/actualizacion/estado');
    } catch {
      continue;  // todavía arrancando
    }
    if (r.status === 404) break;
    let e;
    try {
      e = await r.json();
    } catch {
      continue;
    }
    if (e.version !== versionAnterior) break;
  }
  location.reload();
}
window.reiniciarServidorYRecargar = reiniciarServidorYRecargar;

// --- Novedades tras actualizar ---------------------------------------------
//
// Cuando la aplicación se reabre con una versión nueva, la pantalla de arranque lo dice
// y enseña qué ha cambiado desde la que se tenía, mientras el paso 2 sigue buscando
// debajo. Al terminar no se cierra sola: espera a «Continuar», porque hay algo que leer
// y quitarlo de delante en mitad de una frase es peor que no haberlo puesto.

// Texto con `**negrita**` y `` `código` `` —lo que conservan las notas de la release—
// pintado con `textContent`, trozo a trozo. Las notas vienen de GitHub y no se
// interpretan como HTML.
function textoConFormato(el, texto) {
  for (const trozo of String(texto).split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
    if (!trozo) continue;
    let nodo;
    if (trozo.startsWith('**') && trozo.endsWith('**') && trozo.length > 4) {
      nodo = document.createElement('strong');
      nodo.textContent = trozo.slice(2, -2);
    } else if (trozo.startsWith('`') && trozo.endsWith('`') && trozo.length > 2) {
      nodo = document.createElement('code');
      nodo.textContent = trozo.slice(1, -1);
    } else {
      nodo = document.createTextNode(trozo);
    }
    el.appendChild(nodo);
  }
  return el;
}

function enlaceExterno(url, texto) {
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = texto;
  return a;
}

function subtituloNovedades(n, buscando) {
  if (n.bienvenida) {
    return 'Esto es lo que trae la versión con la que empiezas' +
      (buscando ? '; mientras lo lees, el radar prepara tu primera carga debajo.' : '.');
  }
  return (n.desde ? `Tenías la ${n.desde}. Esto es lo nuevo desde entonces` :
                    'Esto es lo nuevo de esta versión') +
    (buscando ? '; mientras lo lees, el radar sigue buscando licitaciones debajo.' : '.');
}

// Tras una actualización, o la primera vez que se abre (`bienvenida`): en las dos se
// cuenta qué trae la versión, y en las dos «Continuar» la da por vista.
// Una versión con sus notas: número, título, fecha y los bloques que ya ha preparado el
// servidor (`novedades.bloques`). La usan la pantalla de arranque y el historial.
function seccionVersion(v) {
  const sec = document.createElement('section');
  sec.className = 'novedades-version';
  const h = document.createElement('h3');
  const num = document.createElement('span');
  num.className = 'novedades-num';
  num.textContent = `v${v.version}`;
  h.appendChild(num);
  if (v.titulo) h.appendChild(document.createTextNode(' ' + v.titulo));
  sec.appendChild(h);
  if (v.fecha) {
    const f = document.createElement('p');
    f.className = 'novedades-fecha';
    f.textContent = 'publicada el ' + fmtFecha(v.fecha);
    sec.appendChild(f);
  }
  let ul = null;
  for (const b of v.bloques || []) {
    if (b.tipo === 'punto') {
      if (!ul) {
        ul = document.createElement('ul');
        sec.appendChild(ul);
      }
      ul.appendChild(textoConFormato(document.createElement('li'), b.texto));
      continue;
    }
    ul = null;
    const el = document.createElement(b.tipo === 'titulo' ? 'h4' : 'p');
    sec.appendChild(textoConFormato(el, b.texto));
  }
  return sec;
}

// --- Historial de versiones ------------------------------------------------
//
// Al pie de la barra lateral: todas las versiones publicadas, con sus notas. La que tienes
// instalada va marcada, y si hay una más nueva sin instalar se dice, con la forma de
// traerla: se instala sola al abrir la aplicación.
async function cargarVersiones() {
  const carga = empezarCarga('lista-versiones');
  $('versiones-estado').textContent = '';
  let d;
  try {
    d = await pedirJSON('/api/historial-versiones');
  } catch {
    d = { versiones: [], error: 'No se ha podido hablar con el radar.' };
  }
  if (!carga.terminar()) return;
  const lista = $('lista-versiones');
  lista.textContent = '';

  const estado = $('versiones-estado');
  const pendientes = (d.versiones || []).filter((v) => v.sin_instalar);
  estado.textContent = d.version ? `Tienes la versión ${d.version}.` : '';
  if (pendientes.length) {
    estado.textContent += ` Hay ${pendientes.length === 1 ? 'una más nueva' :
      `${pendientes.length} más nuevas`} sin instalar: se instala sola la próxima vez ` +
      'que abras la aplicación.';
  }

  if (!(d.versiones || []).length) {
    const p = crear('p', 'vacio',
      (d.error ? 'No se han podido traer las versiones ahora mismo. ' : '') + 'Puedes verlas en ');
    if (d.url) p.appendChild(enlaceExterno(d.url, 'la página de versiones'));
    p.appendChild(document.createTextNode('.'));
    lista.appendChild(p);
    return;
  }
  for (const v of d.versiones) {
    const sec = seccionVersion(v);
    if (v.instalada || v.sin_instalar) {
      sec.classList.add(v.instalada ? 'instalada' : 'sin-instalar');
      sec.querySelector('h3').appendChild(
        pildora(v.instalada ? 'la tuya' : 'sin instalar',
                { clase: v.instalada ? 'version-tuya' : 'version-nueva' }));
    }
    lista.appendChild(sec);
  }
}

function pintarNovedades(n) {
  $('arranque-caja').classList.add('con-novedades');
  $('arranque-novedades').hidden = false;
  $('novedades-titulo').textContent = n.bienvenida
    ? `Te damos la bienvenida al Radar · versión ${n.hasta}`
    : `Actualizado a la versión ${n.hasta}`;
  $('novedades-sub').textContent = subtituloNovedades(n, true);

  const lista = $('novedades-lista');
  lista.textContent = '';
  for (const v of n.versiones || []) lista.appendChild(seccionVersion(v));

  // Sin red no hay notas, pero la actualización sí ha ocurrido: se dice y se enlaza.
  const pie = document.createElement('p');
  pie.className = 'pista novedades-pie';
  if (!(n.versiones || []).length) {
    pie.textContent = (n.error ? 'No se han podido traer las novedades ahora mismo. ' : '') +
      'Puedes leerlas en ';
    pie.appendChild(enlaceExterno(n.url, 'la página de versiones'));
    pie.appendChild(document.createTextNode('.'));
  } else if (n.mas_antiguas) {
    pie.textContent = `Y ${n.mas_antiguas} ${n.mas_antiguas === 1 ? 'versión' : 'versiones'} ` +
      'más antiguas, en ';
    pie.appendChild(enlaceExterno(n.url, 'la página de versiones'));
    pie.appendChild(document.createTextNode('.'));
  }
  if (pie.textContent) lista.appendChild(pie);
}

// Las dos cosas han terminado: se dice qué ha traído la búsqueda y en qué versión
// estás, y se espera a «Continuar». Antes esto solo pasaba tras una actualización y el
// resto de las veces la pantalla se iba sola: se entraba sin saber si había algo nuevo.
//
// `conLicitaciones` es false cuando no hay búsqueda que resumir (la carga inicial, o
// sin servidor): entonces solo sale si hay novedades de versión que leer.
async function mostrarResumenArranque(n, conLicitaciones) {
  pasoArranque('Paso 1 y paso 2 terminados');
  if (n && n.actualizada) $('novedades-sub').textContent = subtituloNovedades(n, false);
  $('arranque-titulo').textContent = primeraVez ? 'Tu radar ya tiene su primera carga' : 'Todo listo';
  // Fuera lo que era del progreso: dejarlo vacío seguiría ocupando su hueco.
  for (const id of ['arranque-frase', 'arranque-barra', 'arranque-tiempo', 'arranque-explica']) {
    $(id).hidden = true;
  }
  $('arranque-colgado').hidden = true;
  $('arranque-lenta').hidden = true;

  const cuerpo = $('arranque-resumen-cuerpo');
  cuerpo.textContent = '';
  if (conLicitaciones) {
    let r = null;
    try {
      r = await pedirJSON('/api/resumen-novedades?periodo=busqueda');
    } catch { /* sin resumen se entra igual: la bandeja ya está al día */ }
    if (r && !r.error) cuerpo.appendChild(bloqueResumen(r, { compacto: true }));
  }
  if (primeraVez) {
    // Lo lanza `seguirCargaInicial()` en cuanto esta pantalla está a la vista: se dice
    // ya, para que al entrar el aviso de la cabecera no pille por sorpresa.
    const p = document.createElement('p');
    p.className = 'pista';
    p.textContent = 'Ahora sigue por detrás con el resto del histórico: la Plataforma del ' +
      'Estado, unos 5 GB, y lo publicado desde entonces. Según tu conexión puede ir de ' +
      'unos minutos a un par de horas. Puedes trabajar mientras: las licitaciones van ' +
      'apareciendo solas y arriba verás cómo va.';
    cuerpo.appendChild(p);
  }
  if (!enArranque) return;  // se ha entrado mientras se pedía el resumen
  $('arranque-version').textContent = textoVersion(n);
  $('arranque-resumen').hidden = false;
  $('arranque-continuar').focus();
}

// Solo es la versión la que se marca como vista al pulsarlo; quien cierra la aplicación
// antes vuelve a ver las novedades la próxima vez.
async function continuarArranque() {
  $('arranque-continuar').disabled = true;
  // Sin esperar la respuesta. Apuntarlo es una escritura, y la primera vez se pulsa con
  // la etapa 2 de la carga inicial ya escribiendo por detrás: medido, «Continuar» se
  // quedaba varios segundos sin hacer nada esperando su turno. Si no llega a apuntarse,
  // las novedades se vuelven a enseñar la próxima vez: no pasa nada.
  if (novedadesArranque && novedadesArranque.actualizada) {
    fetch('/api/novedades/vistas', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  }
  cerrarArranque();
}

// --- Paso 2: las licitaciones ------------------------------------------------
//
// En una instalación nueva el paso 2 es la carga inicial, la misma que hace
// `start.command`: la etapa 1 aquí delante, y la 2, la 3 y la 4 por detrás al entrar.
// Antes la aplicación hacía una búsqueda normal, que en una base vacía trae una página
// de PLACSP y los últimos 30 días de TED y Cataluña, y en cuanto escribe el cursor ya no
// mira atrás: quien la descargaba de GitHub se quedaba con unas decenas de licitaciones
// para siempre. Qué falta lo dice `etapas_pendientes`, que apunta la propia carga.

// Que esta apertura está haciendo la carga inicial: cambia los títulos y el resumen.
let primeraVez = false;
// Las etapas que esta sesión ya ha lanzado. Una que falla sigue pendiente, y sin esto se
// relanzaría en bucle; así se reintenta la próxima vez que se abra la aplicación.
const etapasLanzadas = new Set();
// Se lo pasa el vigilante a cada tic de la carga inicial, para ver cuándo pasa de la
// etapa 1 a la 2 en el mismo proceso: es lo que hace `--primera-carga` lanzado a mano
// sin `--etapas`. Solo cuenta si antes se ha visto la 1, para que la instantánea que
// dejó una carga anterior no dé la etapa por terminada antes de empezar.
let cumplirEtapa1 = null;

function esperarEtapa1() {
  let vista = false;
  const pasa = new Promise((r) => {
    cumplirEtapa1 = (det) => {
      if (det.etapa === 1) vista = true;
      else if (vista) r();
    };
  });
  return Promise.race([vigilarBusqueda(), pasa]).finally(() => { cumplirEtapa1 = null; });
}

function pintarPrimeraVez() {
  primeraVez = true;
  pasoArranque('Paso 2 de 2 · tu primera carga');
  $('arranque-titulo').textContent = 'Primera vez: preparando tu radar';
  $('arranque-explica').hidden = false;
}

// Devuelve true si hay una búsqueda que resumir al terminar: la que se acaba de hacer,
// la que ya estaba en marcha, o una de hace menos de diez minutos que se reutiliza.
async function buscarLoNuevo() {
  pasoArranque('Paso 2 de 2 · licitaciones nuevas');
  $('arranque-tiempo').textContent = '';
  let d = await estadoBusqueda();
  if (!d) return false;  // sin servidor no hay nada que esperar; que lo cuente la bandeja

  if (d.en_marcha && d.detalle && d.detalle.etapas) {
    if (d.detalle.etapa > 1) return false;  // la carga inicial de horas: no se espera
    pintarPrimeraVez();
    etapasLanzadas.add(1);
    await esperarEtapa1();
    return true;
  }

  // Ya hay una corriendo: la tarea programada de la mañana, un `start.command`, u otra
  // ventana. Se espera a esa en lugar de pedir otra, que el cerrojo rechazaría.
  if (d.en_marcha) {
    $('arranque-titulo').textContent = 'Terminando la búsqueda que ya estaba en marcha';
    await vigilarBusqueda();
    return true;
  }

  const pendientes = d.etapas_pendientes || [];
  if (pendientes.includes(1) && !etapasLanzadas.has(1)) {
    pintarPrimeraVez();
    pintarArranque(null);
    etapasLanzadas.add(1);
    if (!(await lanzarBusqueda({ primera_carga: true, etapas: [1] }))) return false;
    await esperarEtapa1();
    return true;
  }
  if (buscadoHaceMenosDe(d.ultima_busqueda, MINUTOS_FRESCO)) return true;
  // Quedaron etapas de una vez anterior (se cerró la aplicación a medias): se terminan
  // por detrás al entrar, con `seguirCargaInicial()`, en lugar de una búsqueda normal.
  // La etapa 4 ya es una búsqueda de todas las fuentes, y una normal escribiría el
  // cursor de PLACSP dejando un hueco entre el último ZIP y hoy.
  if (pendientes.length) return false;

  $('arranque-titulo').textContent = 'Buscando licitaciones nuevas';
  pintarArranque(null);
  if (await lanzarBusqueda()) {
    await vigilarBusqueda();
    return true;
  }
  return false;
}

// Lo que contestó /api/novedades al abrir: si la versión es nueva y desde cuál se venía.
let novedadesArranque = null;

async function arrancar() {
  vigilarCuelgue();

  // En paralelo y sin esperarla: si la versión es nueva, sus novedades se pintan en
  // cuanto llegan, mientras los dos pasos siguen su curso.
  const novedades = pedirJSON('/api/novedades').catch(() => null);
  novedades.then((n) => {
    novedadesArranque = n;
    if (n && n.actualizada && enArranque) pintarNovedades(n);
  });

  // Una búsqueda que ya venía corriendo se deja terminar antes de instalar: el
  // actualizador se niega a cambiar el código por debajo de una ingesta, y con razón.
  // La carga inicial no, que son horas: esa se engancha directamente y la versión
  // nueva se instalará la próxima vez.
  const d = await estadoBusqueda();
  if (!d) {
    cerrarArranque();
    return;
  }
  // La etapa 1 sí se espera, en el paso 2: es la que llena una instalación nueva.
  const cargaInicial = d.en_marcha && d.detalle && d.detalle.etapas && d.detalle.etapa > 1;
  if (cargaInicial) {
    vigilarBusqueda();
    cerrarArranque();
    return;
  }
  if (d.en_marcha && !(d.detalle && d.detalle.etapas)) {
    pasoArranque('Antes de nada');
    $('arranque-titulo').textContent = 'Terminando la búsqueda que ya estaba en marcha';
    await vigilarBusqueda();
  }

  if (enArranque && await instalarVersionNueva()) return;
  const hayBusqueda = enArranque ? await buscarLoNuevo() : false;
  const n = await novedades;
  // Se ha entrado sin esperar, o la carga inicial ya ha destapado la aplicación: el
  // resumen lo dará el aviso de la cabecera cuando la búsqueda termine.
  if (!enArranque) return;
  // No se cierra sola: se enseña qué ha traído la búsqueda y la versión, y se espera a
  // «Continuar». Sin búsqueda que resumir, solo si hay novedades de versión que leer.
  if (hayBusqueda || (n && n.actualizada)) await mostrarResumenArranque(n, hayBusqueda);
  else cerrarArranque();
  await seguirCargaInicial();
}

// Lanza por detrás las etapas de la carga inicial que falten, si no hay nada en marcha.
// Se llama al terminar el arranque —con el resumen ya a la vista, para que el vigilante
// no lo cierre— y al terminar una búsqueda que corría por detrás.
async function seguirCargaInicial() {
  const d = await estadoBusqueda();
  if (!d || d.en_marcha) return;
  const resto = (d.etapas_pendientes || []).filter((e) => !etapasLanzadas.has(e));
  if (!resto.length) return;
  resto.forEach((e) => etapasLanzadas.add(e));
  await lanzarBusqueda({ primera_carga: true, etapas: resto });
}

// --- Resumen de lo nuevo ------------------------------------------------------
//
// Lo mismo en tres sitios —la pantalla de arranque, el aviso de la cabecera cuando una
// búsqueda termina por detrás y la pestaña «Resumen»— y con la misma consulta
// (`consultas.resumen_novedades`), para que no puedan dar cifras distintas.

// Los dos primeros cuentan lo que ha ENTRADO en el radar; los tres de calendario, lo
// PUBLICADO en ese plazo. La etiqueta larga es la que lo dice.
const PERIODOS = [
  { clave: 'busqueda', etiqueta: 'Última búsqueda' },
  { clave: 'visita', etiqueta: 'Desde la última vez' },
  { clave: 'semana', etiqueta: 'Última semana' },
  { clave: 'mes', etiqueta: 'Último mes' },
  { clave: 'trimestre', etiqueta: 'Último trimestre' },
];
let periodoResumen = 'busqueda';

// Lo que contestó GitHub en el paso 1 del arranque. La pestaña lo reutiliza para su pie
// en lugar de volver a preguntar.
let infoVersion = null;

function cuantas(n) {
  return n === 1 ? '1 licitación nueva' : `${n.toLocaleString('es-ES')} licitaciones nuevas`;
}

function sinV(version) {
  return String(version || '').replace(/^v/i, '');
}

// En qué versión estás y si es la última. `n` es lo de /api/novedades al abrir (puede no
// estar); `infoVersion`, lo que dijo GitHub.
function textoVersion(n) {
  const actual = sinV((infoVersion && infoVersion.version_actual) ||
                      (n && (n.hasta || n.version)));
  if (!actual) return '';
  // La que corre es más nueva que la última de GitHub: una versión montada desde la copia
  // de trabajo antes de publicarla. Decir «es la última publicada» sería mentir.
  const publicada = infoVersion && !infoVersion.error && sinV(infoVersion.version_nueva);
  if (publicada && publicada !== actual && !infoVersion.hay_nueva) {
    return `Versión ${actual}, todavía sin publicar en GitHub (allí la última es la ${publicada}).`;
  }
  if (n && n.actualizada) return `Versión ${actual}: recién instalada, es la última publicada.`;
  if (!infoVersion) return `Versión ${actual}.`;
  if (infoVersion.error) {
    return `Versión ${actual}. No se ha podido comprobar si hay otra más nueva: ` +
      `${infoVersion.error}`;
  }
  if (infoVersion.hay_nueva) {
    return `Versión ${actual}. Hay una más nueva, la ${sinV(infoVersion.version_nueva)}, ` +
      'que no se ha podido instalar; se volverá a intentar la próxima vez que abras la ' +
      'aplicación.';
  }
  return `Versión ${actual} · es la última publicada (comprobado en GitHub).`;
}

// De cuándo es lo que se cuenta, en una línea.
function cuandoResumen(r) {
  if (r.periodo === 'busqueda') {
    if (!r.busqueda) return '';
    const que = r.busqueda.primera_carga ? 'en la carga del histórico' : 'en la búsqueda';
    return `${que} que terminó el ${fmtFechaHora(r.busqueda.terminada)}`;
  }
  if (r.periodo === 'visita') {
    return r.desde ? `desde que entraste el ${fmtFechaHora(r.desde)}` : 'desde la última vez';
  }
  return `publicadas desde el ${fmtFecha(r.desde)}`;
}

function textoFallos(r) {
  const fallos = (r.busqueda && r.busqueda.fallos) || [];
  if (!fallos.length) return '';
  const cortadas = fallos.filter((f) => (f.error || '').startsWith('atascada'));
  const nombres = [...new Set(fallos.map((f) => f.nombre || f.fuente))].join(', ');
  return (cortadas.length
    ? `Se ha cortado alguna fuente por llevar demasiado sin avanzar (${nombres}).`
    : `Alguna fuente no ha respondido bien (${nombres}).`) +
    ' Lo que falte se pedirá en la próxima búsqueda.';
}

// El bloque con las cifras. `compacto` es para la pantalla de arranque, donde no cabe
// más que lo esencial; la pestaña añade debajo la lista de expedientes.
function bloqueResumen(r, { compacto = false } = {}) {
  const caja = document.createElement('div');
  caja.className = compacto ? 'resumen compacto' : 'resumen';

  const total = document.createElement('p');
  total.className = 'resumen-total';
  if (r.sin_datos) {
    total.textContent = r.periodo === 'busqueda'
      ? 'Todavía no hay ninguna búsqueda apuntada.'
      : 'Todavía no hay una visita anterior apuntada.';
    caja.appendChild(total);
    const p = document.createElement('p');
    p.className = 'pista';
    p.textContent = r.periodo === 'busqueda'
      ? 'Aparecerá aquí en cuanto termine la próxima.'
      : 'Desde la próxima vez que abras el radar, aquí verás lo que ha entrado entretanto.';
    caja.appendChild(p);
    return caja;
  }
  const n = document.createElement('strong');
  n.textContent = r.total ? cuantas(r.total) : 'Ninguna licitación nueva';
  total.appendChild(n);
  caja.appendChild(total);

  const cuando = cuandoResumen(r);
  if (cuando) {
    const p = document.createElement('p');
    p.className = 'pista resumen-cuando';
    p.textContent = cuando + (r.total ? ', en tu bandeja:' : '.');
    caja.appendChild(p);
  }
  // Con algo al lado se lee mejor: «12 esta semana» dice poco si no se sabe si es mucho.
  if (r.anterior) {
    caja.appendChild(crear('p', 'pista resumen-cuando',
      `Un año antes, en las mismas fechas: ${r.anterior.total.toLocaleString('es-ES')}.`));
  }

  if (r.total) {
    const ul = document.createElement('ul');
    ul.className = 'resumen-perfiles';
    for (const pf of r.por_perfil) {
      const li = document.createElement('li');
      if (!pf.total) li.className = 'cero';
      const nom = document.createElement('span');
      nom.textContent = pf.perfil;
      const cif = document.createElement('strong');
      cif.textContent = pf.total.toLocaleString('es-ES');
      li.append(nom, cif);
      ul.appendChild(li);
    }
    caja.appendChild(ul);
  }

  const temas = (r.por_tematica || []).filter((t) => t.total);
  const pt = document.createElement('p');
  pt.className = 'pista resumen-temas';
  pt.textContent = temas.length
    ? 'En «Otras licitaciones»: ' +
      temas.map((t) => `${t.nombre} ${t.total.toLocaleString('es-ES')}`).join(' · ')
    : 'Nada nuevo en las temáticas IT de «Otras licitaciones».';
  caja.appendChild(pt);

  const fallos = textoFallos(r);
  if (fallos) {
    const pf = document.createElement('p');
    pf.className = 'resumen-fallos';
    pf.textContent = fallos;
    caja.appendChild(pf);
  }
  return caja;
}

// La búsqueda ha terminado con la aplicación abierta: se dice arriba qué ha traído.
async function avisarBusquedaTerminada() {
  let r;
  try {
    r = await pedirJSON('/api/resumen-novedades?periodo=busqueda');
  } catch {
    return;
  }
  if (!r || r.error || r.sin_datos) return;
  $('terminada-titulo').textContent = r.total
    ? `Búsqueda terminada: ${cuantas(r.total)}`
    : 'Búsqueda terminada: no hay licitaciones nuevas en tu bandeja';
  const perfiles = r.por_perfil.filter((p) => p.total)
    .map((p) => `${p.perfil} ${p.total.toLocaleString('es-ES')}`).join(' · ');
  const temas = (r.por_tematica || []).some((t) => t.total);
  let detalle = perfiles;
  if (temas) {
    detalle += (detalle ? '; también hay novedades' : 'Hay novedades') +
      ' en «Otras licitaciones»';
  }
  if (detalle) detalle += '.';
  $('terminada-detalle').textContent = [detalle, textoFallos(r)].filter(Boolean).join(' ');
  $('busqueda-terminada').hidden = false;
  avisarAdjudicaciones();
}

function pintarPeriodos() {
  const cont = $('resumen-periodos');
  cont.textContent = '';
  for (const per of PERIODOS) {
    const b = document.createElement('button');
    b.className = 'ventana' + (per.clave === periodoResumen ? ' activa' : '');
    const t = document.createElement('div');
    t.className = 't';
    t.textContent = per.etiqueta;
    b.appendChild(t);
    b.addEventListener('click', () => {
      periodoResumen = per.clave;
      cargarResumenVista();
    });
    cont.appendChild(b);
  }
}

async function cargarResumenVista() {
  pintarPeriodos();
  $('resumen-lista').textContent = '';
  const carga = empezarCarga('resumen-cuerpo');
  let r;
  try {
    r = await pedirJSON('/api/resumen-novedades?periodo=' + periodoResumen);
  } catch {
    if (carga.terminar()) {
      $('resumen-cuerpo').innerHTML = '<p class="vacio">No se ha podido cargar el resumen.</p>';
    }
    return;
  }
  if (!carga.terminar()) return;
  if (r.error) {
    const p = document.createElement('p');
    p.className = 'vacio';
    p.textContent = r.error;
    $('resumen-cuerpo').appendChild(p);
    return;
  }
  $('resumen-cuerpo').appendChild(bloqueResumen(r));

  const frag = document.createDocumentFragment();
  for (const it of r.items || []) frag.appendChild(tarjeta(it));
  $('resumen-lista').appendChild(frag);
  if (r.total > (r.items || []).length) {
    const p = document.createElement('p');
    p.className = 'pista';
    p.textContent = `Se enseñan las ${r.items.length} más recientes de ${r.total.toLocaleString('es-ES')}; ` +
      'el resto, en la Bandeja.';
    $('resumen-lista').appendChild(p);
  }
  pintarVersionPie();
}

// La versión, también aquí: es lo otro que se enseña al abrir, y quien entró sin esperar
// no lo ha visto. Una sola pregunta a GitHub por sesión.
async function pintarVersionPie() {
  if (!infoVersion) {
    try {
      infoVersion = await pedirJSON('/api/actualizacion');
    } catch { /* sin respuesta se dice solo la versión */ }
  }
  $('resumen-version').textContent = textoVersion(novedadesArranque);
}

// --- Vencimientos ----------------------------------------------------------

let mesesVencimiento = 6;
let perfilVencimiento = '';

// --- Siguiendo -----------------------------------------------------------------
//
// Lo que sigues y lo presentado, en tres grupos. Las de los dos primeros son tarjetas de la
// Bandeja: abren la misma ficha, y «ganó X» ya sale cuando el expediente está adjudicado.
// El tercero son los contratos que sigues desde Vencimientos, con su tarjeta de allí.
async function cargarSiguiendo() {
  const carga = empezarCarga('siguiendo-en-plazo');
  $('siguiendo-vencidas').textContent = '';
  $('siguiendo-vencimientos').textContent = '';
  $('siguiendo-n-plazo').textContent = '';
  $('siguiendo-n-vencidas').textContent = '';
  $('siguiendo-n-vencimientos').textContent = '';
  let d;
  try {
    d = await pedirJSON('/api/siguiendo');
  } catch {
    if (carga.terminar()) {
      $('siguiendo-en-plazo').innerHTML = '<p class="vacio">No se ha podido cargar.</p>';
    }
    return;
  }
  if (!carga.terminar()) return;
  pintarGrupoSiguiendo('siguiendo-en-plazo', 'siguiendo-n-plazo', d.en_plazo,
    'Nada de lo que sigues está en plazo ahora mismo.', false);
  pintarGrupoSiguiendo('siguiendo-vencidas', 'siguiendo-n-vencidas', d.vencidas,
    'Todavía no se ha cerrado nada de lo que sigues.', true);
  const contratos = d.vencimientos || [];
  $('siguiendo-n-vencimientos').textContent =
    contratos.length ? contratos.length.toLocaleString('es-ES') : '';
  const lista = $('siguiendo-vencimientos');
  if (!contratos.length) {
    lista.appendChild(crear('p', 'vacio',
      'Ningún contrato. Pulsa «Seguir» en una tarjeta de Vencimientos para traerlo aquí.'));
  }
  for (const it of contratos) lista.appendChild(tarjetaProspecto(it, tipoProspecto(it)));
}

// El apartado de una tarjeta de prospección suelta, por sus días: lo que hace falta en
// Siguiendo, donde se mezclan los que vencen, los vencidos y los que no tienen fecha.
function tipoProspecto(it) {
  if (it.dias_para_vencer == null) return 'sin-fecha';
  return it.dias_para_vencer < 0 ? 'vencido' : 'vence';
}

function pintarGrupoSiguiendo(idLista, idCifra, items, vacio, cerradas) {
  $(idCifra).textContent = items.length ? items.length.toLocaleString('es-ES') : '';
  const cont = $(idLista);
  if (!items.length) {
    cont.appendChild(crear('p', 'vacio', vacio));
    return;
  }
  for (const it of items) {
    const el = tarjeta(it);
    // De lo cerrado, lo que se quiere saber es quién se lo llevó y por cuánto. «ganó X»
    // ya lo pinta la tarjeta; aquí se le añade el importe, o se dice que todavía no se
    // sabe, en el mismo sitio: detrás del plazo.
    const ganador = el.querySelector('.pill.incumbente');
    if (ganador && it.importe_adjudicacion) {
      ganador.lastChild.textContent += ` · ${fmtImporte(it.importe_adjudicacion)}`;
    } else if (cerradas && !it.adjudicatario) {
      const pendiente = pildora('adjudicación pendiente');
      const plazo = el.querySelector('.pill.plazo-vencido, .pill.plazo-pronto, .pill.plazo-ok');
      if (plazo) plazo.after(pendiente);
      else el.querySelector('.meta').appendChild(pendiente);
    }
    cont.appendChild(el);
  }
}

async function cargarVencimientos() {
  const meses = mesesVencimiento;
  const carga = empezarCarga('lista-vencimientos');
  // Los botones de ventana y el total se borran también: son del plazo anterior y
  // dejarlos mientras carga el nuevo es peor que no mostrar nada.
  $('ventanas').innerHTML = '';
  $('total-ventana').textContent = '';
  llenarPerfilVencimientos();
  // Sus propios parámetros y no `query()`, que lleva dentro los filtros de la Bandeja.
  const q = $('vencimientos-q').value.trim();
  const params = (extra = {}) => {
    const p = new URLSearchParams({ meses });
    if (perfilVencimiento) p.set('perfil', perfilVencimiento);
    if (q) p.set('q', q);
    for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
    return p.toString();
  };
  $('vencimientos-exportar').href = '/api/vencimientos.xlsx?' + params({
    descartados: $('vencimientos-descartados').checked ? '1' : '' });

  const cont = $('lista-vencimientos');
  let d;
  try {
    d = await pedirJSON('/api/vencimientos?' + params({
      descartados: $('vencimientos-descartados').checked ? '1' : '' }));
  } catch {
    if (carga.terminar()) {
      cont.innerHTML = '<p class="vacio">No se pudieron cargar los vencimientos.</p>';
    }
    return;
  }
  if (!carga.terminar()) return;

  // Botones de ventana con su recuento e importe, para comparar de un vistazo.
  $('ventanas').innerHTML = (d.por_ventana || []).map((v) =>
    `<button class="ventana ${v.meses === meses ? 'activa' : ''}" data-meses="${v.meses}">
       <div class="n">${v.total.toLocaleString('es-ES')}</div>
       <div class="t">${v.meses} meses</div>
       <div class="imp">${fmtImporte(v.importe)}</div>
     </button>`
  ).join('');
  for (const b of $('ventanas').querySelectorAll('.ventana')) {
    b.addEventListener('click', () => {
      mesesVencimiento = Number(b.dataset.meses);
      cargarVencimientos();
    });
  }

  // El calendario de los doce meses que vienen, encima de la lista: de un vistazo, qué
  // meses vienen cargados y de quién son los contratos.
  const calendario = $('calendario-vencimientos');
  calendario.textContent = '';
  if ((d.por_mes || []).some((m) => m.contratos)) {
    const bloque = bloqueAnalitica('Calendario de renovaciones',
      '¿Qué meses vienen cargados? Por expediente: un contrato con prórroga no cuenta dos veces.');
    bloque.appendChild(calendarioRenovaciones(d.por_mes, (mes) => irADesglose({
      origen: 'vencimientos', bloque: 'meses', clave: mes, unidad: 'contratos',
      titulo: 'Calendario de renovaciones', elemento: `Acaban en ${nombreMes(mes)}`,
      periodo: perfilVencimiento ? `perfil «${perfilVencimiento}»` : '' })));
    calendario.appendChild(bloque);
  }

  const plural = d.total === 1 ? 'contrato vence' : 'contratos vencen';
  $('total-ventana').innerHTML =
    `<strong>${d.total.toLocaleString('es-ES')}</strong> ${plural} en los próximos ` +
    `${meses} meses, por <strong>${fmtImporte(d.importe_total)}</strong> en total` +
    (q ? ' con la búsqueda <strong></strong>.' : '.');
  // El texto buscado va por textContent: lo ha escrito el usuario y no es HTML.
  if (q) $('total-ventana').querySelector('strong:last-child').textContent = `«${q}»`;
  if (d.descartados_ocultos) {
    $('total-ventana').appendChild(document.createTextNode(
      ` ${d.descartados_ocultos.toLocaleString('es-ES')} descartados en la prospección no salen.`));
  }

  if (!d.items.length && q) {
    cont.appendChild(crear('p', 'vacio',
      `Nada que case con «${q}» vence en los próximos ${meses} meses.`));
  } else if (!d.items.length) {
    cont.innerHTML = `<p class="vacio">Nada vence en los próximos ${meses} meses.
      Para verlo hace falta histórico de adjudicaciones:
      <code>python3 radar.py ingest --primera-carga</code></p>`;
  } else {
    for (const it of d.items) cont.appendChild(tarjetaProspecto(it, 'vence'));
  }

  pintarApartadoProspeccion('prospeccion-vencidos', d.vencidos, d.vencidos_total,
    `Vencidos en los últimos ${d.meses_vencidos} meses`,
    'Ya han acabado. Si el órgano no ha publicado todavía la renovación, es el momento ' +
    'de llamar: o la está preparando, o ha prorrogado.', 'vencido');
  pintarApartadoProspeccion('prospeccion-sin-fecha', d.sin_fecha, d.sin_fecha_total,
    'Sin fecha de fin',
    `Adjudicados en los últimos ${d.anios_sin_fecha} años de los que no se puede ni ` +
    'estimar cuándo acaban, porque la fuente no publica la duración del contrato. No se ' +
    'inventa: van de la adjudicación más antigua a la más reciente.',
    'sin-fecha');
}

// El desplegable de perfiles de Vencimientos. Los perfiles salen del último resumen,
// como los de la Bandeja; se rehace solo si han cambiado.
function llenarPerfilVencimientos() {
  const sel = $('vencimientos-perfil');
  const firma = JSON.stringify(ultimosPerfiles);
  if (sel.dataset.firma === firma) return;
  sel.dataset.firma = firma;
  sel.textContent = '';
  sel.appendChild(new Option('Todos tus perfiles', ''));
  for (const p of ultimosPerfiles) sel.appendChild(new Option(p, p));
  sel.value = ultimosPerfiles.includes(perfilVencimiento) ? perfilVencimiento : '';
}

function pintarApartadoProspeccion(idCaja, items, total, titulo, pista, tipo) {
  const caja = $(idCaja);
  const lista = caja.querySelector('.lista');
  lista.textContent = '';
  caja.hidden = !items || !items.length;
  if (caja.hidden) return;
  caja.querySelector('.apartado-titulo').textContent =
    `${titulo} · ${total.toLocaleString('es-ES')}`;
  caja.querySelector('.apartado-pista').textContent =
    pista + (total > items.length ? ` Salen los ${items.length} primeros; el Excel los lleva todos.` : '');
  for (const it of items) lista.appendChild(tarjetaProspecto(it, tipo));
}

// «Seguir» lleva el contrato a Siguiendo, a su grupo «Vencimientos que sigues».
const ESTADOS_PROSPECCION = [
  ['pendiente', 'Pendiente'],
  ['siguiendo', 'Seguir'],
  ['descartado', 'Descartar'],
];

// De dónde sale una fecha de fin que no publica la fuente. `fin_base` llega como
// «formalizacion:2025-12-31». Para la publicada no hay nada que explicar: null.
const BASE_FIN = {
  adjudicacion: ['adjudicación', 'Se adjudicó el'],
  formalizacion: ['formalización', 'Se formalizó el contrato el'],
  anuncio_adjudicacion: ['anuncio de adjudicación', 'Se publicó la adjudicación el'],
  publicacion: ['publicación', 'Se publicó la licitación el'],
};
function explicacionFin(it) {
  if (!it.fin_origen || it.fin_origen === 'publicada' || !it.fin_base) return null;
  // La duración puede venir en la propia base («adjudicacion:2025-03-01:24») cuando es
  // la de otro anuncio del expediente (ver `db.estimar_fin_por_expediente`).
  const [tipo, fecha, mesesBase] = it.fin_base.split(':');
  const [corto, largo] = BASE_FIN[tipo] || [tipo, 'Fecha de partida:'];
  const durac = it.duracion_meses || (mesesBase ? Number(mesesBase) : null);
  const meses = durac ? Math.round(durac) : null;
  const duracion = meses ? ` + ${meses} ${meses === 1 ? 'mes' : 'meses'}` : '';
  const aproximada = it.fin_origen === 'aproximada';
  return {
    aproximada,
    corto: `${aproximada ? 'aproximada' : 'estimada'} · ${corto}${duracion}`,
    largo: `Fecha ${aproximada ? 'aproximada' : 'estimada'}: la fuente no publica cuándo ` +
      `acaba. ${largo} ${fmtFecha(fecha)} y la duración publicada es de ${meses || '?'} ` +
      `${meses === 1 ? 'mes' : 'meses'}.` +
      (aproximada ? ' Tiende a adelantarse a la real, porque la adjudicación suele llegar ' +
        '2–6 meses después de publicar la licitación.' : ''),
  };
}

// Cuándo debería salir el pliego que lo renueva (ver `radar/relicitacion.py`):
// «relicitación mar–may 2027 · confianza alta», con el porqué al pasar el ratón.
const TEXTO_CONFIANZA = {
  alta: 'Se ha repetido al menos tres veces con un ritmo regular.',
  media: 'Se ha visto dos veces, o con un ritmo irregular.',
  baja: 'No hay historia: se deduce del fin del contrato actual, porque el pliego suele ' +
        'salir entre seis y dos meses antes.',
};
function pildoraRelicitacion(r) {
  if (!r) return null;
  const texto = r.retrasada
    ? `relicitación esperada en ${r.texto}: aún no ha salido`
    : r.abierta
      ? `relicitación esperada ahora (${r.texto}) · confianza ${r.confianza}`
      : `relicitación esperada ${r.texto} · confianza ${r.confianza}`;
  const clase = `relicitacion confianza-${r.confianza}${r.abierta ? ' abierta' : ''}`;
  return pildora(texto, { clase, ico: 'ico-reloj',
    titulo: `Por qué: ${r.motivo}. ${TEXTO_CONFIANZA[r.confianza] || ''}` +
      (r.retrasada ? ' Puede estar al caer, haberse prorrogado el contrato o haber ' +
        'salido con otro título.' : '') });
}

// La píldora que dice que una fecha de fin es estimada y por qué. Null si es publicada.
function pildoraOrigenFin(it) {
  const e = explicacionFin(it);
  if (!e) return null;
  return pildora(e.corto, { clase: e.aproximada ? 'fin-estimado fin-aproximado' : 'fin-estimado',
                            titulo: e.largo });
}

// Una tarjeta de la prospección: el contrato, su incumbente y, debajo, en qué punto está
// la llamada. `tipo` es el apartado: «vence», «vencido» o «sin-fecha».
function tarjetaProspecto(it, tipo) {
  const p = it.prospeccion || { estado: 'pendiente' };
  const el = document.createElement('article');
  el.className = `tarjeta prospecto pros-${p.estado}`;
  el.dataset.id = it.id;
  el.innerHTML = `
    <div class="principal">
      <h3></h3>
      <div class="organo"></div>
    </div>
    <div class="derecha"></div>
    <div class="meta"></div>
    <div class="prospeccion-fila"></div>`;
  el.querySelector('h3').textContent = it.objeto || '(sin objeto)';
  if (it.organo) el.querySelector('.organo').appendChild(enlaceFicha(it.organo, 'organismo', it.organo));

  const derecha = el.querySelector('.derecha');
  const dias = crear('div', 'dias');
  if (tipo === 'sin-fecha') {
    dias.innerHTML = '<small>sin fecha</small>';
  } else {
    const n = Math.abs(it.dias_para_vencer);
    if (tipo === 'vencido') dias.classList.add('vencido');
    else if (it.dias_para_vencer <= 90) dias.classList.add('pronto');
    dias.appendChild(crear('span', '', n.toLocaleString('es-ES')));
    dias.appendChild(crear('small', '', tipo === 'vencido' ? 'días desde' : 'días'));
  }
  derecha.appendChild(dias);

  const meta = el.querySelector('.meta');
  // Una UTE de seis razones sociales no cabe y se recorta: el nombre entero, al pasar el ratón.
  const incumbente = pildora('incumbente: ', { clase: 'incumbente', titulo: it.adjudicatario || '' });
  incumbente.lastChild.appendChild(it.adjudicatario
    ? enlaceFicha(it.adjudicatario, 'competidor', it.adjudicatario)
    : document.createTextNode('no publicado'));
  meta.appendChild(incumbente);
  meta.appendChild(pildora(fmtImporte(it.importe), { clase: 'importe' }));
  if (it.fecha_fin) {
    meta.appendChild(pildora(`${tipo === 'vencido' ? 'venció' : 'vence'} ` +
                             fmtFecha(it.fecha_fin), { ico: 'ico-calendario' }));
    const origen = pildoraOrigenFin(it);
    if (origen) meta.appendChild(origen);
  } else if (it.fecha_adjudicacion) {
    meta.appendChild(pildora(`adjudicada ${fmtFecha(it.fecha_adjudicacion)}`,
                             { ico: 'ico-calendario' }));
  }
  // Si la fecha es estimada, la duración ya va en su píldora.
  if (it.duracion_meses && !explicacionFin(it)) {
    meta.appendChild(pildora(`contrato de ${Math.round(it.duracion_meses)} meses`));
  }
  if (it.prorroga_texto) {
    const pTxt = it.prorroga_meses
      ? `prórroga hasta ${Math.round(it.prorroga_meses)} m`
      : 'prórroga prevista';
    meta.appendChild(pildora(pTxt, { clase: 'prorroga', titulo: `Prórroga: ${it.prorroga_texto}` }));
  }
  if (it.num_ofertas !== null && it.num_ofertas !== undefined && it.num_ofertas > 0) {
    meta.appendChild(pildora(
      it.num_ofertas === 1 ? '1 oferta · baja competencia' : `${it.num_ofertas} ofertas`,
      { clase: it.num_ofertas === 1 ? 'ofertas-baja' : 'ofertas',
        titulo: it.num_ofertas === 1
          ? 'Se adjudicó con una sola oferta presentada'
          : `Se presentaron ${it.num_ofertas} ofertas` },
    ));
  }
  for (const perfil of (it.perfil || '').split(',').filter(Boolean)) {
    meta.appendChild(pildora(perfil, { clase: 'perfil' }));
  }
  if (it.ccaa) meta.appendChild(pildora(it.ccaa));
  // Lo primero que el mismo órgano ha publicado después en tus perfiles: puede ser la
  // renovación —y entonces ya no hay que llamar, hay que presentarse— o algo distinto.
  const reli = pildoraRelicitacion(it.relicitacion);
  if (reli) meta.appendChild(reli);
  if (it.renovacion) {
    const r = pildora(`después publicó: ${(it.renovacion.objeto || '').slice(0, 48)}`, {
      clase: 'renovacion', ico: 'ico-destello',
      titulo: `El ${fmtFecha(it.renovacion.publicada)}. Puede ser la renovación: ábrela para comprobarlo.` });
    r.addEventListener('click', (ev) => { ev.stopPropagation(); abrirPanel(it.renovacion.id); });
    meta.appendChild(r);
  }

  // En qué punto está la llamada. Va dentro de la tarjeta, que al pulsarla abre la ficha:
  // los controles paran el clic para no abrirla al cambiar de estado.
  const fila = el.querySelector('.prospeccion-fila');
  fila.addEventListener('click', (ev) => ev.stopPropagation());
  const grupo = crear('div', 'segmentos');
  grupo.setAttribute('role', 'group');
  grupo.setAttribute('aria-label', 'Estado de la prospección');
  for (const [valor, texto] of ESTADOS_PROSPECCION) {
    const b = crear('button', valor === p.estado ? 'activo' : '', texto);
    b.setAttribute('aria-pressed', String(valor === p.estado));
    b.addEventListener('click', async () => {
      if (await guardarProspeccion(it.clave, { estado: valor })) {
        // Seguir o dejar de seguir cambia el número de «Siguiendo» en la barra lateral.
        if (valor === 'siguiendo' || p.estado === 'siguiendo') cargarResumen();
        p.estado = valor;
        // En Siguiendo, dejar de seguir la saca de su grupo.
        if (vistaActual === 'siguiendo') {
          if (valor !== 'siguiendo') cargarSiguiendo();
          return;
        }
        // Descartar la saca de la lista; lo demás solo cambia la tarjeta.
        if (valor === 'descartado' && !$('vencimientos-descartados').checked) {
          cargarVencimientos();
          return;
        }
        for (const otro of grupo.querySelectorAll('button')) {
          otro.classList.toggle('activo', otro === b);
          otro.setAttribute('aria-pressed', String(otro === b));
        }
        el.className = `tarjeta prospecto pros-${valor}`;
      }
    });
    grupo.appendChild(b);
  }
  fila.appendChild(grupo);
  const nota = document.createElement('input');
  nota.type = 'text';
  nota.className = 'nota-prospeccion';
  nota.placeholder = 'Nota: con quién has hablado, cuándo volver a llamar…';
  nota.value = p.nota || '';
  let guardada = nota.value;
  const guardarNota = async () => {
    if (nota.value === guardada) return;
    if (await guardarProspeccion(it.clave, { nota: nota.value })) {
      guardada = nota.value;
      nota.classList.add('guardada');
      setTimeout(() => nota.classList.remove('guardada'), 1200);
    }
  };
  nota.addEventListener('blur', guardarNota);
  nota.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') nota.blur(); });
  fila.appendChild(nota);

  el.addEventListener('click', () => abrirPanel(it.id));
  return el;
}

async function guardarProspeccion(clave, cambios) {
  try {
    const r = await pedirJSON('/api/prospeccion', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clave, ...cambios }),
    });
    return !r.error;
  } catch {
    return false;
  }
}

$('vencimientos-perfil').addEventListener('change', () => {
  perfilVencimiento = $('vencimientos-perfil').value;
  cargarVencimientos();
});
$('vencimientos-descartados').addEventListener('change', () => cargarVencimientos());
let debounceVencimientos;
$('vencimientos-q').addEventListener('input', () => {
  clearTimeout(debounceVencimientos);
  debounceVencimientos = setTimeout(() => cargarVencimientos(), 300);
});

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
  const carga = empezarCarga('lista-adjudicatarios');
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
    if (q && d.distintos) {
      cont.appendChild(crear('p', 'vacio', 'Ninguna empresa con ese nombre en este ámbito.'));
      return;
    }
    cont.innerHTML = `<p class="vacio">Aún no hay adjudicaciones en la base.
      Prueba: <code>python3 radar.py ingest --primera-carga</code></p>`;
    return;
  }

  for (const e of d.items) {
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
    // Con el mismo ámbito que el ranking: si no, la ficha de una empresa de cloud
    // enseñaría solo lo que casa con los perfiles y no cuadraría con su cifra.
    el.addEventListener('click', () => abrirFicha('competidor', e.empresa, ambitoAdjudicatarios));
    cont.appendChild(el);
  }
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
    } catch { /* se queda como estaba, que es la verdad */ }
  });
  return b;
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
    ? 'Cargando… con una temática, la primera vez tarda unos segundos' : 'Cargando…');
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
  if (f.tipo === 'organismo') pintarFichaOrganismo(cont, d, f.ambito);
  else pintarFichaCompetidor(cont, d, f.ambito);
}

function filaCifras(cifras) {
  const fila = crear('div', 'cifras-clave');
  for (const [etiqueta, valor, pie] of cifras.filter(Boolean)) {
    const c = crear('div', 'cifra-clave fija');
    c.appendChild(crear('span', 't', etiqueta));
    c.appendChild(crear('span', 'n', valor));
    if (pie) c.appendChild(crear('span', 's', pie));
    fila.appendChild(c);
  }
  return fila;
}

// Una mediana de dos casos no es una mediana: por debajo de tres no se enseña.
const MINIMO_MEDIANA_FICHA = 3;

function parejas(cont, filas) {
  for (const fila of filas) {
    const caja = crear('div', 'pareja');
    fila.filter(Boolean).forEach((b) => caja.appendChild(b));
    cont.appendChild(caja);
  }
}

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
    det.appendChild(enlaceFicha(v.adjudicatario, 'competidor', v.adjudicatario, ambito));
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
    fila.forEach((t, i) => f.appendChild(crear('td', i ? 'num' : '', t)));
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
  if (!b) return;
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
  if (!lineas.length) return;
  const ul = caja.querySelector('ul');
  for (const t of lineas) ul.appendChild(crear('li', '', t));
  caja.hidden = false;
}

// Histórico de bajas por tipo de servicio (ver `radar/bajas.py`): lo que rebaja este
// organismo en cada temática, con el mercado de esa temática al lado.
function bloqueBajas(d) {
  const el = bloqueAnalitica('Bajas por tipo de servicio',
    '¿Cuánto por debajo del presupuesto adjudica, en lo tuyo y frente al resto?');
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
  const bloquesExtras = [bloqueContacto, bloqueCrit].filter(Boolean);
  parejas(cont, [
    ...(bloquesExtras.length ? [bloquesExtras] : []),
    [meses, gana],
    [bloqueProveedor(d, ambito), bloqueComoCompra(d, ambito)],
    [bloqueVencen(d, ambito, '¿Qué contratos suyos se acaban y quién los tiene ahora?'),
     bloqueBajas(d)],
  ]);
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
    ['Importe adjudicado', fmtImporteCorto(c.importe), 'el mayor publicado de cada uno'],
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
    fila.appendChild(crear('span', 'cifra', fmtImporte(x.importe)));
    const det = crear('span', 'detalle');
    det.appendChild(document.createTextNode(
      (x.fecha_adjudicacion ? fmtFecha(x.fecha_adjudicacion) : 'sin fecha') + ' · '));
    det.appendChild(enlaceFicha(x.organo || '(sin órgano)', 'organismo', x.organo, ambito));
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

  parejas(cont, [
    [anios, donde],
    [clientes, bloqueVencen(d, ambito,
      '¿Qué contratos suyos se acaban? Es la ocasión de quitárselos.', true)],
    [bloqueRetencion(d, ambito), bloqueRivales(d, ambito)],
    [bloquePrecio(d), bloqueDondeTeGano(d, ambito)],
    [contratos],
  ]);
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
    ? 'Buscando… con una temática, la primera vez tarda unos segundos' : 'Buscando…');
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

// --- Términos de búsqueda --------------------------------------------------

// Las listas de términos se editan como texto, una por línea: es lo más simple sin
// saber JSON, y el orden no importa.
const CAMPOS_TERMINOS = [
  ['terminos_fuertes', 'Términos fuertes',
   'se bastan solos para que una licitación entre (phishing, DMARC…)'],
  ['terminos_debiles', 'Términos ambiguos',
   'solo entran si además aparece algo del contexto (concienci, formacion…)'],
  ['contexto_requerido', 'Contexto requerido',
   'lo que confirma que va de seguridad (ciberseguridad, malware…)'],
  ['excluir', 'Exclusiones',
   'manda sobre todo lo demás (seguridad vial, riesgos laborales…)'],
  ['terminos_consulta', 'Qué se pregunta a TED y Cataluña',
   'filtran en su servidor; no metas palabras genéricas aquí'],
  ['cpv_prefijos', 'Códigos CPV',
   'suman puntos pero nunca aceptan por sí solos'],
];

let perfilesOriginales = null;

// --- Búsqueda automática y avisos -------------------------------------------
//
// Al final de «Términos de búsqueda». Lo guarda el servidor, que es quien busca, y lo
// lee la ventana de macOS antes de poner un aviso.

function pintarAutomatica(d) {
  $('auto-intervalo').value = String(d.intervalo_min);
  $('auto-avisos').checked = Boolean(d.avisos);
  $('auto-sonido').checked = Boolean(d.sonido);
  $('auto-sonido').disabled = !d.avisos;
  const partes = [];
  if (d.ultima_iniciada) partes.push(`Última búsqueda: ${fmtFechaHora(d.ultima_iniciada)}.`);
  if (!d.intervalo_min) {
    partes.push('No busca sola: solo al abrir la aplicación, con «Buscar ahora» y con la tarea de las mañanas, si la tienes.');
  } else if (d.proxima) {
    partes.push(`Siguiente: hacia las ${new Date(d.proxima).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}.`);
  } else if (!d.activa) {
    // Sin planificador: `start.command` de una versión vieja o RADAR_SIN_AUTOMATICA.
    partes.push('Este servidor no tiene la búsqueda automática en marcha.');
  }
  if (!ventanaNativa() && d.avisos) {
    partes.push('Los avisos con sonido los pone la aplicación del Mac; en el navegador no salen.');
  }
  $('auto-cuando').textContent = partes.join(' ');
}

async function cargarAutomatica() {
  try {
    pintarAutomatica(await pedirJSON('/api/preferencias'));
  } catch {
    $('auto-cuando').textContent = 'No se ha podido leer cómo está la búsqueda automática.';
  }
}

async function guardarAutomatica(cambio) {
  $('auto-aviso').textContent = '';
  let r, d;
  try {
    r = await fetch('/api/preferencias', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cambio),
    });
    d = await r.json();
  } catch {
    $('auto-aviso').textContent = 'No se ha podido guardar.';
    return;
  }
  if (!r.ok) {
    $('auto-aviso').textContent = d.error || 'No se ha podido guardar.';
    return;
  }
  pintarAutomatica(d);
  // El aviso de «guardado» va y viene: lo que importa es lo que dice la línea de arriba.
  $('auto-aviso').textContent = 'Guardado.';
  setTimeout(() => { $('auto-aviso').textContent = ''; }, 2500);
}

async function cargarAjustes() {
  cargarAutomatica();
  const carga = empezarCarga('lista-perfiles');
  let d;
  try {
    d = await (await fetch('/api/perfiles')).json();
  } catch {
    if (carga.terminar()) {
      $('lista-perfiles').innerHTML =
        '<p class="vacio">No se pudieron cargar los términos de búsqueda.</p>';
    }
    return;
  }
  if (!carga.terminar()) return;

  perfilesOriginales = JSON.parse(JSON.stringify(d.perfiles));
  pintarAvisoEquipo(d.equipo_pendiente);

  $('consejos').innerHTML = '<ul>' + [
    '<b>Usa raíces, no palabras completas.</b> «conscienci» cubre conscienciar, conscienciació y concienciación.',
    '<b>Deja las erratas.</b> «phising» con una sola s aparece tal cual en pliegos publicados.',
    '<b>Los textos de Cataluña están en catalán.</b> Incluye ciberseguridad y ciberseguretat. Los acentos son indiferentes.',
    '<b>Los espacios cuentan.</b> «spf » con espacio final busca la sigla suelta; sin él es una raíz y casaría en «spfx».',
    '<b>El ENS no se escribe como término.</b> En catalán «ens» es «ente». La sigla en mayúsculas ya cuenta como «esquema nacional de seguridad».',
    '<b>Pulsa «Ver qué cambiaría» antes de guardar.</b> Te dice cuántas licitaciones entran y salen con los términos nuevos.',
  ].map((t) => `<li>${t}</li>`).join('') + '</ul>';

  const cont = $('lista-perfiles');
  cont.innerHTML = '';
  d.perfiles.forEach((p, i) => {
    const caja = document.createElement('section');
    caja.className = 'perfil-caja';
    caja.dataset.indice = i;
    caja.innerHTML = `
      <header>
        <h3></h3>
        <label class="check"><input type="checkbox" data-campo="activo" ${p.activo ? 'checked' : ''}> activo</label>
        <span class="campo-num">importe mínimo
          <input type="number" data-campo="importe_minimo" min="0" step="1000"
                 placeholder="sin mínimo"> €</span>
      </header>
      <div class="campos">
        ${CAMPOS_TERMINOS.map(([clave, titulo, ayuda]) => `
          <div class="campo-term">
            <label><b>${titulo}</b><br>${ayuda}</label>
            <textarea data-campo="${clave}" spellcheck="false"></textarea>
          </div>`).join('')}
      </div>`;
    // Lo que escribe cada uno —y lo que llega en los términos del equipo— va por el DOM y
    // no dentro de la plantilla: un término con «</textarea>» o «<» rompería el HTML.
    caja.querySelector('h3').textContent = p.nombre;
    caja.querySelector('[data-campo="importe_minimo"]').value = p.importe_minimo ?? '';
    for (const [clave] of CAMPOS_TERMINOS) {
      caja.querySelector(`textarea[data-campo="${clave}"]`).value = (p[clave] || []).join('\n');
    }
    cont.appendChild(caja);
  });
  $('previsualizacion').hidden = true;
  $('ajustes-aviso').textContent = '';
}

// La lista de términos del equipo llega con cada versión. Si no habías tocado los tuyos
// se aplica sola; si los habías cambiado, se pregunta aquí: ver qué cambiaría, usarla o
// quedarte con los tuyos (ver radar/perfiles_equipo.py).
function pintarAvisoEquipo(pendiente) {
  const caja = $('aviso-equipo');
  caja.hidden = !pendiente;
  if (!pendiente) return;
  caja.innerHTML = `
    <p><strong>Hay términos nuevos del equipo.</strong> No se han aplicado solos porque
      has cambiado los tuyos. Si los usas, los tuyos quedan guardados en
      <code>perfiles.anterior.json</code>.</p>
    <div class="botones">
      <button class="boton-sec" data-accion="previsualizar">Ver qué cambiaría</button>
      <button class="boton-pri" data-accion="aplicar">Usar los del equipo</button>
      <button class="boton-sec" data-accion="descartar">Quedarme con los míos</button>
    </div>
    <div class="resultado" hidden></div>`;
  caja.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => decidirEquipo(b.dataset.accion)));
}

async function decidirEquipo(accion) {
  const caja = $('aviso-equipo');
  const resultado = caja.querySelector('.resultado');
  caja.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  resultado.hidden = false;
  resultado.textContent = accion === 'descartar' ? 'Guardando…'
    : 'Calculando sobre todo lo descargado…';
  let r, d;
  try {
    r = await fetch('/api/perfiles-equipo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accion }),
    });
    d = await r.json();
  } catch {
    d = { error: 'No se pudo contactar con el radar.' };
  } finally {
    caja.querySelectorAll('button').forEach((b) => { b.disabled = false; });
  }
  if (!r || !r.ok) {
    resultado.textContent = d.error || 'No se pudo completar.';
    return;
  }
  if (accion === 'previsualizar') {
    resultado.innerHTML =
      `Con los del equipo pasarías de <strong>${d.antes.toLocaleString('es-ES')}</strong> a ` +
      `<strong>${d.despues.toLocaleString('es-ES')}</strong> coincidencias ` +
      `(${d.entran} entran, ${d.salen} salen).`;
    return;
  }
  if (accion === 'aplicar') {
    await cargarAjustes();
    $('ajustes-aviso').textContent = d.pendiente
      ? 'Términos del equipo guardados · se aplicarán en cuanto termine la búsqueda en curso'
      : `Términos del equipo aplicados · ${d.coincidencias.toLocaleString('es-ES')} coincidencias`;
    await cargarResumen();
    await cargarLista();
    return;
  }
  caja.hidden = true;
}

function leerAjustes() {
  // Los espacios de los extremos NO se recortan: hay términos que los llevan a
  // propósito para casar una palabra suelta. «spf » con espacio busca la sigla SPF;
  // recortado a «spf» es una raíz y casa también en «spfx». (Nunca en medio de una
  // palabra, porque el matcher ancla a principio de palabra: ver `patron()`.) Solo se
  // descartan las líneas vacías y el retorno de carro.
  const lineas = (t) => t
    .split('\n')
    .map((s) => s.replace(/\r/g, ''))
    .filter((s) => s.trim() !== '');
  return [...$('lista-perfiles').querySelectorAll('.perfil-caja')].map((caja) => {
    const original = perfilesOriginales[Number(caja.dataset.indice)];
    // Se parte del original para no perder campos que la pantalla no muestra
    // (fuentes, ccaa) en lugar de reescribir el perfil desde cero.
    const p = { ...original };
    p.activo = caja.querySelector('[data-campo="activo"]').checked;
    const imp = caja.querySelector('[data-campo="importe_minimo"]').value.trim();
    p.importe_minimo = imp === '' ? null : Number(imp);
    for (const [clave] of CAMPOS_TERMINOS) {
      p[clave] = lineas(caja.querySelector(`[data-campo="${clave}"]`).value);
    }
    return p;
  });
}

function avisoDeAlcance(perfiles) {
  // TED y Cataluña filtran en su servidor: un término nuevo en terminos_consulta o
  // un CPV nuevo no aparece hasta volver a preguntarles.
  const cambiado = perfiles.some((p, i) => {
    const o = perfilesOriginales[i] || {};
    return JSON.stringify(p.terminos_consulta || []) !== JSON.stringify(o.terminos_consulta || [])
        || JSON.stringify(p.cpv_prefijos || []) !== JSON.stringify(o.cpv_prefijos || []);
  });
  return cambiado;
}

async function previsualizarAjustes() {
  const perfiles = leerAjustes();
  const caja = $('previsualizacion');
  const btn = $('previsualizar');
  // Recorrer todo lo descargado tarda un par de segundos: sin este aviso parece
  // que el botón no ha hecho nada.
  caja.hidden = false;
  caja.textContent = 'Calculando sobre todo lo descargado…';
  btn.disabled = true;
  let r, d;
  try {
    r = await fetch('/api/perfiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ perfiles, previsualizar: true }),
    });
    d = await r.json();
  } finally {
    btn.disabled = false;
  }
  if (!r.ok) {
    caja.innerHTML = `<strong>No se puede guardar:</strong> ${d.error}`;
    return;
  }
  const lista = (titulo, items) => items.length
    ? `<h4>${titulo}</h4><ul>${items.map((x) =>
        `<li>${(x.objeto || '').slice(0, 95)} — ${x.organo || ''}</li>`).join('')}</ul>`
    : '';
  const avisos = (d.avisos || []).length
    ? `<h4>Cosas a tener en cuenta</h4><ul>${
        d.avisos.map((a) => `<li>${a}</li>`).join('')}</ul>`
    : '';
  caja.innerHTML =
    `Pasarías de <strong>${d.antes.toLocaleString('es-ES')}</strong> a ` +
    `<strong>${d.despues.toLocaleString('es-ES')}</strong> coincidencias ` +
    `(${d.entran} entran, ${d.salen} salen).` +
    avisos +
    lista('Ejemplos de lo que entraría', d.muestra_entran) +
    lista('Ejemplos de lo que saldría', d.muestra_salen);
}

async function guardarAjustes() {
  const perfiles = leerAjustes();
  const hayQueRebuscar = avisoDeAlcance(perfiles);
  const r = await fetch('/api/perfiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ perfiles }),
  });
  const d = await r.json();
  if (!r.ok) {
    $('ajustes-aviso').textContent = d.error;
    return;
  }
  // Con una búsqueda en marcha el servidor guarda pero no reevalúa: lo hace la propia
  // búsqueda al terminar, con estos términos (ver `/api/perfiles`).
  $('ajustes-aviso').textContent = d.pendiente
    ? 'Guardado · se aplicará en cuanto termine la búsqueda en curso'
    : `Guardado · ${d.coincidencias.toLocaleString('es-ES')} coincidencias`;
  perfilesOriginales = JSON.parse(JSON.stringify(perfiles));
  await cargarResumen();
  // Y la lista, no solo los contadores: «Guardar y aplicar» acaba de reevaluar todo lo
  // descargado, así que la bandeja de detrás es la de los términos viejos. Antes había
  // que cambiar de pestaña y tocar un filtro para verla al día.
  await cargarLista();

  if (hayQueRebuscar) {
    const caja = $('previsualizacion');
    caja.hidden = false;
    caja.innerHTML =
      '<strong>Has cambiado lo que se pregunta a TED y Cataluña.</strong> Esas dos ' +
      'fuentes filtran en su servidor, así que los términos nuevos no traerán nada ' +
      'hasta volver a preguntarles. Tarda más que una búsqueda normal.';
    const btn = document.createElement('button');
    btn.className = 'boton-pri';
    btn.style.marginTop = '10px';
    btn.textContent = 'Volver a preguntar a las fuentes';
    btn.addEventListener('click', () => {
      caja.hidden = true;
      mostrarVista('bandeja');
      lanzarBusqueda({ reiniciar_cursor: true, dias: 365 });
    });
    caja.appendChild(btn);
  }
}

// --- Cambio de vista -------------------------------------------------------

// El panel y su fondo se abren y se cierran juntos. Antes había tres sitios distintos
// poniendo `$('panel').hidden` a mano, y con el fondo serían seis.
// La ficha es la tercera columna cuando cabe al lado de la lista, como el panel de
// detalle de Zepo Desk, y flota encima cuando no. El corte es el mismo que el de la
// consulta `@media (max-width: 1239px)` de styles.css: si cambia uno, el otro.
const FICHA_FLOTANTE = window.matchMedia('(max-width: 1239px)');

function fichaFlotante() {
  return FICHA_FLOTANTE.matches;
}

function abrirCajon() {
  // El fondo oscurecido solo cuando flota: fija, la ficha no tapa nada que haya que
  // apartar, y oscurecer la lista que se sigue leyendo al lado no tendría sentido.
  $('panel-fondo').hidden = !fichaFlotante();
  $('panel').hidden = false;
}

// La fila de la ficha abierta se queda marcada, como en Zepo Desk: con la ficha al lado,
// es lo que dice de cuál de las cien es lo que se está leyendo.
function marcarSeleccionada(id) {
  for (const el of document.querySelectorAll('.tarjeta.seleccionada')) {
    el.classList.remove('seleccionada');
  }
  if (id == null) return;
  for (const el of document.querySelectorAll(`.tarjeta[data-id="${Number(id)}"]`)) {
    el.classList.add('seleccionada');
  }
}

// Si la ventana cambia de ancho con la ficha abierta, el fondo tiene que aparecer o irse:
// si no, una ficha que pasa a flotar se quedaría sin dónde pulsar para cerrarla.
FICHA_FLOTANTE.addEventListener('change', () => {
  if (!$('panel').hidden) $('panel-fondo').hidden = !fichaFlotante();
});

async function cerrarCajon() {
  // Si la nota no se ha podido guardar, la ficha se queda abierta con el texto (y el
  // aviso de abajo lo dice): cerrarla era perderla. Sin cambios, cierra sin esperar.
  if (!(await guardarNotasPendientes())) return;
  notasFicha = null;
  $('panel').hidden = true;
  $('panel-fondo').hidden = true;
  marcarSeleccionada(null);
}

let vistaActual = 'bandeja';

// El orden de la barra lateral, que es también el de los atajos ⌘1…⌘9.
const VISTAS = ['bandeja', 'resumen', 'otras', 'siguiendo', 'vencimientos', 'adjudicatarios',
                'organismos', 'analitica', 'ajustes', 'cobertura', 'versiones'];
// Las fichas: vistas sin entrada en la barra lateral, a las que se llega desde un nombre.
// Mientras se mira una, la barra lateral resalta la lista de la que es. El desglose (los
// expedientes de una barra) resalta la pestaña del gráfico de donde se viene (`padre`).
const VISTAS_DETALLE = { organismo: 'organismos', competidor: 'adjudicatarios',
                         desglose: 'analitica' };

// --- Volver a la pantalla anterior ------------------------------------------------
//
// Cada cambio de pantalla —una vista de la barra lateral, una ficha, la Bandeja desde una
// cifra de la Analítica, el aviso de «N nuevas»…— apila de dónde se venía, y «‹» en la
// cabecera (o ⌘[, o el botón «atrás» del ratón) lo deshace: la misma pantalla, a la misma
// altura. Hasta la 2.4 solo las fichas tenían «Volver», y elegir una vista en la barra
// lateral vaciaba la pila.
//
// De la Bandeja se guardan además sus filtros: si se sale de ella con «abiertas» y se
// vuelve después de haber pulsado una cifra de la Analítica, tiene que volver a enseñar
// las abiertas, no lo de la Analítica.
const MAXIMO_PILA_VOLVER = 50;
let pilaVolver = [];
// La ficha que se está mirando: `{ tipo, nombre, ambito }`.
let fichaActual = null;

function estadoBandeja() {
  return {
    kpiActivo, cierranEnDias, sinVencidas, soloNovedades, filtroAnalitica,
    q: $('q').value, perfil: $('perfil').value, estado: $('estado').value,
    ccaa: $('ccaa').value, importe_min: $('importe_min').value, orden: $('orden').value,
    vivas: $('vivas').checked, conPlazo: $('con-plazo').checked, mas: valoresMasFiltros(),
  };
}

function restaurarBandeja(e) {
  ({ kpiActivo, cierranEnDias, sinVencidas, soloNovedades, filtroAnalitica } = e);
  $('q').value = e.q;
  $('perfil').value = e.perfil;
  $('estado').value = e.estado;
  $('ccaa').value = e.ccaa;
  $('importe_min').value = e.importe_min;
  $('orden').value = e.orden;
  $('vivas').checked = e.vivas;
  if ($('con-plazo').checked !== e.conPlazo) ponerConPlazo(e.conPlazo);
  ponerMasFiltros(e.mas);
  $('tab-novedades').classList.toggle('activo', soloNovedades);
  for (const b of $('kpis').querySelectorAll('button.kpi')) {
    b.classList.toggle('activo', b.dataset.kpi === kpiActivo);
  }
}

function mismaFicha(a, b) {
  return (!a && !b) || Boolean(a && b && a.tipo === b.tipo && a.nombre === b.nombre
                                && JSON.stringify(a.desglose) === JSON.stringify(b.desglose));
}

// El nombre de una pantalla apilada, para el «Volver a …» del botón.
function nombrePantalla(v) {
  if (v.ficha) return v.ficha.nombre;
  return $('vista-' + v.vista).dataset.titulo || '';
}

function pintarAtras() {
  const b = $('atras');
  const ultima = pilaVolver[pilaVolver.length - 1];
  b.disabled = !ultima;
  b.title = ultima ? `Volver a ${nombrePantalla(ultima)} (⌘[)` : 'No hay pantalla anterior';
  b.setAttribute('aria-label', b.title);
}

function abrirFicha(tipo, nombre, ambito = '') {
  if (!nombre) return;
  mostrarVista(tipo, { ficha: { tipo, nombre, ambito } });
}

async function volver() {
  if (enArranque) return;
  const v = pilaVolver.pop();
  if (!v) return;
  tooltip().hidden = true;
  let recargarBandeja = false;
  if (v.bandeja && JSON.stringify(v.bandeja) !== JSON.stringify(estadoBandeja())) {
    restaurarBandeja(v.bandeja);
    recargarBandeja = true;
  }
  // Se espera a que la vista se pinte para devolver el scroll: hasta entonces no hay
  // por dónde bajar. La Bandeja no se recarga al mostrarla —su lista sigue ahí—, salvo
  // que se le hayan cambiado los filtros mientras tanto.
  await mostrarVista(v.vista, { ficha: v.ficha, apilar: false });
  if (recargarBandeja) await cargarLista();
  $('cuerpo').scrollTop = v.scroll;
}
window.volverAtras = volver;

// Un nombre que lleva a su ficha. Para dentro de una tarjeta, que ya abre la licitación
// al pulsarla: el clic en el nombre se queda en el nombre.
function enlaceFicha(texto, tipo, nombre, ambito = '') {
  const b = crear('button', 'enlace-ficha', texto);
  b.title = tipo === 'organismo' ? 'Ver la ficha del organismo' : 'Ver la ficha de la empresa';
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    abrirFicha(tipo, nombre, ambito);
  });
  return b;
}

// La cabecera de la vista sale de su propia sección: `data-titulo`, `data-icono`,
// `data-tono` y el párrafo `.intro`. Es marcado estático de `index.html`, nunca texto de un
// pliego, y por eso puede ir por `innerHTML` (lleva algún `<strong>`).
function pintarCabecera(vista) {
  const sec = $('vista-' + vista);
  $('vista-titulo').textContent = sec.dataset.titulo || '';
  const intro = sec.querySelector(':scope > .intro');
  $('vista-sub').innerHTML = intro ? intro.innerHTML : '';
  $('vista-icono').className = `vista-icono tono-${sec.dataset.tono || 'acento'}`;
  $('vista-icono-uso').setAttribute('href', '#' + (sec.dataset.icono || 'ico-bandeja'));
  document.title = vista === 'bandeja' ? 'Radar de Licitaciones'
    : `${sec.dataset.titulo} · Radar de Licitaciones`;
}

// Devuelve la carga de la vista, para quien necesite esperarla (`volver()`).
// `ficha` para las vistas de ficha (`VISTAS_DETALLE`); `apilar: false` solo para «Volver»,
// que es deshacer y no ir a otro sitio. Volver a pintar la pantalla en la que ya se está
// (un filtro de la Bandeja, el aviso de «N nuevas» estando en ella) no apila nada.
function mostrarVista(vista, { ficha = null, apilar = true } = {}) {
  const destino = VISTAS_DETALLE[vista] ? ficha : null;
  if (apilar && (vista !== vistaActual || !mismaFicha(destino, fichaActual))) {
    pilaVolver.push({
      vista: vistaActual, ficha: fichaActual, scroll: $('cuerpo').scrollTop,
      bandeja: vistaActual === 'bandeja' ? estadoBandeja() : null,
    });
    if (pilaVolver.length > MAXIMO_PILA_VOLVER) pilaVolver.shift();
  }
  fichaActual = destino;
  vistaActual = vista;
  pintarAtras();
  for (const v of [...VISTAS, ...Object.keys(VISTAS_DETALLE)]) {
    $('vista-' + v).hidden = v !== vista;
  }
  $('filtros').hidden = vista !== 'bandeja';
  pintarCabecera(vista);
  // Cada vista empieza arriba: el scroll vive en `.cuerpo`, que es el mismo para todas, y
  // sin esto se heredaba la posición de la anterior.
  $('cuerpo').scrollTop = 0;
  const resaltada = (destino && destino.padre) || VISTAS_DETALLE[vista] || vista;
  for (const b of document.querySelectorAll('.tab[data-vista]')) {
    const activa = b.dataset.vista === resaltada;
    b.classList.toggle('activo', activa);
    // La clase es para el ojo; `aria-selected` para quien no lo usa. Alternar solo la
    // primera dejaba a un lector de pantalla seis pestañas sin ninguna seleccionada.
    b.setAttribute('aria-selected', activa ? 'true' : 'false');
  }
  const cargas = {
    resumen: cargarResumenVista,
    otras: cargarOtras,
    siguiendo: cargarSiguiendo,
    vencimientos: cargarVencimientos,
    adjudicatarios: () => { cargarFavoritos(); return cargarAdjudicatarios(); },
    organismos: () => { cargarFavoritos(); return cargarOrganismos(); },
    organismo: cargarFicha,
    competidor: cargarFicha,
    desglose: () => cargarDesglose(),
    analitica: cargarAnalitica,
    ajustes: cargarAjustes,
    versiones: cargarVersiones,
  };
  return cargas[vista] ? cargas[vista]() : Promise.resolve();
}

// --- Panel de detalle ------------------------------------------------------

// Estado, etiqueta e icono. El icono importa aquí más que en ningún otro sitio: son
// cuatro botones idénticos en fila y el único que se pulsa por error es el de descartar.
const ESTADOS = [
  ['nuevo', 'Sin revisar', 'ico-punto'],
  ['vista', 'Vista', 'ico-leida'],
  ['siguiendo', 'Seguir', 'ico-ojo'],
  ['presentada', 'Presentada', 'ico-visto'],
  ['descartado', 'Descartar', 'ico-cruz'],
];

// Debe coincidir con db.MOTIVOS_DESCARTE; el servidor rechaza cualquier otro.
const MOTIVOS = [
  'fuera de nicho', 'importe bajo', 'incumbente atado',
  'fuera de plazo', 'ya presentada por otro', 'otro',
];

function pedirMotivoDescarte() {
  return new Promise((resolve) => {
    const cont = $('p-acciones');
    const caja = document.createElement('div');
    caja.className = 'acciones';
    caja.style.marginTop = '8px';
    caja.innerHTML = '<span style="font-size:12px;color:var(--texto-sec);width:100%">¿Por qué se descarta?</span>' +
      MOTIVOS.map((m) => `<button class="boton-sec" data-m="${m}">${m}</button>`).join('') +
      '<button class="boton-sec" data-m="">cancelar</button>';
    cont.after(caja);
    for (const b of caja.querySelectorAll('button')) {
      b.addEventListener('click', () => {
        caja.remove();
        resolve(b.dataset.m || null);
      });
    }
  });
}

// Dos clics seguidos en tarjetas distintas: si la primera ficha llegaba después que la
// segunda, se pintaba encima y se veía una ficha que no era la pulsada.
let pasadaPanel = 0;

function textoCompetenciaPanel(d) {
  const partes = [];
  if (d.num_ofertas !== null && d.num_ofertas !== undefined && d.num_ofertas > 0) {
    let base = d.num_ofertas === 1 ? '1 oferta' : `${d.num_ofertas} ofertas`;
    if (d.ofertas_pyme !== null && d.ofertas_pyme !== undefined) {
      base += ` (${d.ofertas_pyme} PYME)`;
    }
    partes.push(base);
  }
  if (d.oferta_mas_baja > 0 && d.oferta_mas_alta > 0) {
    partes.push(`rango ${fmtImporte(d.oferta_mas_baja)} – ${fmtImporte(d.oferta_mas_alta)}`);
  }
  if (d.num_ofertas >= 2 && d.oferta_mas_baja > 0 && d.importe_adjudicacion > 0) {
    partes.push(d.importe_adjudicacion <= d.oferta_mas_baja * 1.01
      ? 'ganó la oferta más baja' : 'ganó por puntuación técnica');
  }
  if (d.adjudicatario_pyme === 1 || d.adjudicatario_pyme === true) partes.push('adjudicatario PYME');
  else if (d.adjudicatario_pyme === 0 || d.adjudicatario_pyme === false) partes.push('gran empresa');
  return partes.join(' · ');
}

function pintarLotesPanel(lotes, terminos) {
  const caja = $('p-lotes');
  if (!lotes || !lotes.length) {
    caja.hidden = true;
    return;
  }
  caja.hidden = false;
  const cont = caja.querySelector('.lotes-lista');
  cont.textContent = '';
  for (const l of lotes) {
    const item = crear('div', `lote-item${l.encaja ? ' encaja' : ''}`);
    const cab = crear('div', 'lote-cab');
    const titulo = crear('strong', 'lote-titulo');
    const prefijo = l.lote ? `Lote ${l.lote}` : 'Lote';
    pintarTextoResaltado(titulo, l.nombre ? `${prefijo} · ${l.nombre}` : prefijo, terminos);
    cab.appendChild(titulo);
    if (l.encaja) cab.appendChild(pildora('Encaja', { clase: 'lote-ok' }));
    if (l.importe !== null && l.importe !== undefined) {
      cab.appendChild(crear('span', 'lote-imp', fmtImporte(l.importe)));
    }
    item.appendChild(cab);
    if (l.descripcion && l.descripcion !== l.nombre) {
      const desc = crear('p', 'lote-desc');
      pintarTextoResaltado(desc, l.descripcion, terminos);
      item.appendChild(desc);
    }
    const detalles = [];
    if (l.cpv && l.cpv.length) detalles.push(`CPV ${l.cpv.join(', ')}`);
    if (l.adjudicatario) {
      let adj = `Ganó ${l.adjudicatario}`;
      if (l.nif_adjudicatario) adj += ` (${l.nif_adjudicatario})`;
      if (l.importe_adjudicacion !== null && l.importe_adjudicacion !== undefined) {
        adj += ` por ${fmtImporte(l.importe_adjudicacion)}`;
      }
      detalles.push(adj);
    }
    if (l.num_ofertas !== null && l.num_ofertas !== undefined && l.num_ofertas > 0) {
      detalles.push(l.num_ofertas === 1 ? '1 oferta' : `${l.num_ofertas} ofertas`);
    }
    if (detalles.length) item.appendChild(crear('div', 'lote-meta', detalles.join(' · ')));
    cont.appendChild(item);
  }
}

function pintarCriteriosPanel(criterios) {
  const caja = $('p-criterios');
  if (!criterios || !criterios.length) {
    caja.hidden = true;
    return;
  }
  caja.hidden = false;
  const lista = caja.querySelector('.criterios-lista');
  lista.textContent = '';
  for (const c of criterios) {
    const li = document.createElement('li');
    const cab = crear('div', 'criterio-cab');
    const tipoTxt = c.tipo === 'SUBJ' ? 'Juicio de valor' : c.es_precio ? 'Precio' : 'Automático';
    cab.appendChild(pildora(tipoTxt, { clase: c.es_precio ? 'criterios-precio' : 'criterios' }));
    if (c.peso !== null && c.peso !== undefined) {
      cab.appendChild(crear('strong', 'criterio-peso', `${fmtDecimal(c.peso, 1)} pts`));
    }
    cab.appendChild(crear('span', '', c.descripcion || '(sin descripción)'));
    li.appendChild(cab);
    if (c.nota) li.appendChild(crear('p', 'pista criterio-nota', c.nota));
    lista.appendChild(li);
  }
}

async function abrirPanel(id) {
  const mia = ++pasadaPanel;
  // Lo escrito en la ficha que se deja, antes de pedir la nueva (si es la misma, para
  // que no vuelva con las notas de antes). Si no se ha podido guardar, no se cambia de
  // ficha: el texto sigue ahí para volver a intentarlo.
  if (!(await guardarNotasPendientes())) return;
  let d;
  try {
    d = await (await fetch('/api/licitacion/' + id)).json();
  } catch {
    return;
  }
  if (mia !== pasadaPanel || d.error) return;
  marcarSeleccionada(id);

  const critRes = resumenCriterios(d);
  const critTexto = critRes
    ? critRes.texto + (d.peso_subjetivo > 0 ? ` (${Math.round(d.peso_subjetivo)} % juicio de valor)` : '')
    : '';
  const hayContacto = Boolean(d.organo_telefono || d.organo_email || d.organo_web || d.organo_perfil_url);
  const compTexto = textoCompetenciaPanel(d);

  const campos = [
    ['Órgano', d.organo],
    ['Entidad matriz', d.organo_padre && d.organo_padre !== d.organo ? d.organo_padre : ''],
    ['Administración', d.nivel_admin],
    ['DIR3', d.dir3],
    ['Contacto órgano', hayContacto ? '__contacto__' : ''],
    ['Expediente', d.expediente],
    // «De licitación» y no «Importe» a secas: es el valor estimado o el presupuesto base,
    // lo que se licita, y unas líneas más abajo, al lado de «Importe adjudicado», se leían
    // como dos versiones de la misma cifra. Si la fuente solo publica la adjudicación,
    // `importe_referencia` es esa misma cifra y aquí no se repite; sin ninguna de las
    // dos, «sin importe», como siempre.
    ['Importe de licitación', (d.valor_estimado || d.importe_sin_iva || !d.importe_adjudicacion)
      ? fmtImporte(d.importe_referencia) : ''],
    // Sin fecha, fuera: `fmtFecha` devuelve «—» y el filtro de abajo no lo quitaba, así
    // que un contrato adjudicado enseñaba «Fin de plazo —».
    [d.sda ? 'Admite adhesiones hasta' : 'Fin de plazo',
      d.fecha_limite_presentacion ? fmtFecha(d.fecha_limite_presentacion) : ''],
    ['Sistema', d.sda ? 'Sistema dinámico de adquisición (SDA)' : ''],
    ['Criterios', critTexto],
    ['Publicada', d.fecha_publicacion ? fmtFecha(d.fecha_publicacion) : ''],
    ['Estado', d.estado],
    ['Procedimiento', d.procedimiento],
    ['Tipo', d.tipo_contrato],
    ['Lugar', [d.lugar, d.ccaa].filter(Boolean).join(' · ')],
    ['CPV', (d.cpv || []).join(', ')],
    ['Temática', (d.categorias || []).map(nombreTema).join(' · ')],
    ['Fuente', d.fuente],
    ['Adjudicatario', d.adjudicatario],
    ['NIF adjudicatario', d.nif_adjudicatario],
    // El adjudicado es el que enseñan las tarjetas de Vencimientos, y sin él las dos
    // cifras no cuadraban.
    ['Importe adjudicado', d.importe_adjudicacion ? fmtImporte(d.importe_adjudicacion) : ''],
    ['Competencia', compTexto],
    // Cuándo acaba el contrato adjudicado: lo que mira Vencimientos. Si la fuente no lo
    // publica y se ha estimado, la etiqueta lo dice (ver `explicacionFin`).
    ['Fin del contrato', (d.fecha_fin_prevista || d.fecha_fin_estimada)
      ? fmtFecha(d.fecha_fin_prevista || d.fecha_fin_estimada) : ''],
    ['Duración', d.duracion_meses ? `${Math.round(d.duracion_meses)} meses` : ''],
    ['Prórrogas', d.prorroga_texto],
  ].filter(([, v]) => v);
  const finFicha = { fin_origen: d.fin_origen, fin_base: d.fin_base, duracion_meses: d.duracion_meses };

  const cont = $('panel-contenido');
  cont.dataset.id = id;
  cont.innerHTML = `
    <h2></h2>
    <div class="panel-copiar">
      <button class="boton-sec" id="p-copiar" title="Copia la ficha con formato, para pegarla en Slack o en un correo">
        <svg class="ico" aria-hidden="true"><use href="#ico-copiar"/></svg>Copiar ficha</button>
      <span id="p-copiado" class="guardado"></span>
    </div>
    <dl>${campos.map(([k]) => `<div class="campo"><dt>${k}</dt><dd data-c="${k}"></dd></div>`).join('')}</dl>
    <h4>Por qué ha entrado</h4>
    <div class="motivo" id="p-motivo"></div>
    <div id="p-sin-plazo" hidden>
      <h4>Por qué no tiene plazo</h4>
      <div class="motivo"></div>
    </div>
    <div id="p-lotes" hidden>
      <h4>Lotes</h4>
      <div class="lotes-lista"></div>
    </div>
    <details id="p-criterios" class="criterios-detalle" hidden>
      <summary>Detalle de criterios de adjudicación</summary>
      <ul class="criterios-lista"></ul>
    </details>
    <div id="p-consulta" hidden></div>
    <div id="p-bajas" hidden>
      <h4>Bajas de este organismo</h4>
      <ul class="bajas-lineas"></ul>
    </div>
    <h4>Triaje</h4>
    <div class="acciones" id="p-acciones"></div>
    <textarea id="p-notas" placeholder="Notas: con quién hablar, qué preguntar, decisión tomada…"></textarea>
    <div><button class="boton-sec" id="p-guardar">Guardar notas</button><span id="p-ok" class="guardado"></span></div>
    <h4>Enlaces y documentos</h4>
    <div class="enlaces" id="p-enlaces"></div>
    <h4>Historial</h4>
    <ul class="hist" id="p-hist"></ul>`;

  const terminos = terminosParaResaltar(d.motivo, consultaActivaVista());
  pintarTextoResaltado(cont.querySelector('h2'), d.objeto || '(sin objeto)', terminos);
  const ambitoFicha = d.perfil || !TEMAS.toda_la_it ? '' : 'categoria:' + TEMAS.toda_la_it.clave;
  for (const [k, v] of campos) {
    const dd = cont.querySelector(`dd[data-c="${k}"]`);
    // El órgano y el adjudicatario llevan a su ficha. Con tus perfiles si la licitación
    // casa con alguno; si no —viene de «Otras»—, con toda la IT, que es donde la ficha
    // tiene algo que contar. Desde la ficha se puede cambiar.
    if (k === 'Órgano') dd.appendChild(enlaceFicha(v, 'organismo', v, ambitoFicha));
    else if (k === 'Adjudicatario') dd.appendChild(enlaceFicha(v, 'competidor', v, ambitoFicha));
    else if (k === 'Contacto órgano') {
      const piezas = [];
      if (d.organo_telefono) {
        const a = document.createElement('a');
        a.href = `tel:${d.organo_telefono.replace(/\s+/g, '')}`;
        a.textContent = d.organo_telefono;
        piezas.push(a);
      }
      if (d.organo_email) {
        const a = document.createElement('a');
        a.href = `mailto:${d.organo_email}`;
        a.textContent = d.organo_email;
        piezas.push(a);
      }
      if (d.organo_web) piezas.push(enlaceExterno(d.organo_web, 'Web'));
      if (d.organo_perfil_url) piezas.push(enlaceExterno(d.organo_perfil_url, 'Perfil contratante'));
      piezas.forEach((nodo, idx) => {
        if (idx > 0) dd.appendChild(document.createTextNode(' · '));
        dd.appendChild(nodo);
      });
    } else if (k === 'Fin del contrato') {
      dd.textContent = v + ' ';
      const origen = pildoraOrigenFin(finFicha);
      if (origen) dd.appendChild(origen);
    } else dd.textContent = v;
  }
  $('p-copiar').addEventListener('click', async () => {
    const camposCopia = campos.map(([k, v]) => {
      if (k !== 'Contacto órgano') return [k, v];
      const txt = [d.organo_telefono, d.organo_email].filter(Boolean).join(' · ');
      return [k, txt];
    }).filter(([, v]) => v);
    const ficha = fichaParaCopiar(d, camposCopia, finFicha);
    const ok = await copiarAlPortapapeles(ficha.html, ficha.texto);
    $('p-copiado').textContent = ok ? 'copiada' : 'no se ha podido copiar';
    setTimeout(() => ($('p-copiado').textContent = ''), 1800);
  });
  const temas = (d.categorias || []).filter((c) => !TEMAS.resto || c !== TEMAS.resto.clave);
  $('p-motivo').textContent = d.motivo
    ? (d.perfil ? `${d.perfil.split(' + ').join(' · ')} — ${d.motivo}` : d.motivo)
    : temas.length
      ? 'No casa con ningún perfil activo: está en «Otras licitaciones» por su ' +
        `temática (${temas.map(nombreTema).join(' · ')}).`
      : 'Esta licitación está en la base pero no casa con ningún perfil activo.';
  if (d.descripcion) {
    const p = document.createElement('p');
    p.className = 'descripcion';
    pintarTextoResaltado(p, d.descripcion, terminos);
    $('p-motivo').after(p);
  }
  const cerrada = explicacionLlegoCerrada(d);
  if (cerrada) {
    $('p-sin-plazo').hidden = false;
    $('p-sin-plazo').querySelector('.motivo').textContent =
      `${cerrada.etiqueta}. ${cerrada.largo}`;
  }

  pintarLotesPanel(d.lotes_detalle, terminos);
  pintarCriteriosPanel(d.criterios);
  pintarBajasPanel(d.bajas);
  const loteEncaja = textoLotesEncajan(d);
  if (loteEncaja) $('p-motivo').before(crear('p', 'lote-encaja', loteEncaja));
  pintarEnlacesConsulta(d);

  // Acciones de triaje
  const actual = d.estado_revision || 'nuevo';
  $('p-acciones').innerHTML = ESTADOS.map(([v, t, ico]) =>
    `<button class="boton-sec ${v === actual ? 'activo' : ''}" data-e="${v}">` +
    `<svg class="ico" aria-hidden="true"><use href="#${ico}"/></svg>${t}</button>`
  ).join('');
  for (const b of $('p-acciones').querySelectorAll('button')) {
    b.addEventListener('click', async () => {
      const cambios = { estado: b.dataset.e };
      // Al descartar se pregunta por qué: es lo que permite afinar los perfiles
      // con datos en vez de a ojo.
      if (b.dataset.e === 'descartado') {
        const motivo = await pedirMotivoDescarte();
        if (motivo === null) return;
        cambios.motivo_descarte = motivo;
      }
      // La nota a medio escribir va con el triaje: la ficha se repinta justo después.
      const notas = $('p-notas').value;
      if (notasFicha && notasFicha.id === id && notas !== notasFicha.guardadas) {
        cambios.notas = notas;
      }
      const hecho = await guardar(id, cambios);
      if (!hecho) return;
      if (cambios.notas !== undefined && notasFicha && notasFicha.id === id) {
        notasFicha.guardadas = cambios.notas;
      }
      abrirPanel(id);
      // Las tarjetas del expediente, en su sitio: ni se recarga la lista ni se pierde
      // por dónde ibas. Lo que deja de salir con el filtro de ahora se quita, y el
      // contador y «Cargar más» se ajustan (una tarjeta es un expediente).
      const quitadas = aplicarTriajeEnListas(hecho.ids || [id], cambios.estado);
      if (d.perfil && (actual === 'descartado') !== (cambios.estado === 'descartado')) {
        // Sin filtros cuenta lo que no está descartado.
        ultimoTotalSinFiltros += cambios.estado === 'descartado' ? -1 : 1;
      }
      offset -= quitadas.lista;
      ultimoTotal -= quitadas.lista;
      // Sin la tarjeta en la Bandeja no se sabe si ahora debe salir (seguir algo de
      // «Otras» la pasa a la Bandeja): se rehace, que no es la lista que se está mirando.
      // Y si se ha quedado vacía, también, para que diga por qué.
      if (!quitadas.encontradas || ultimoTotal <= 0) cargarLista();
      else pintarContador();
      otrasOffset -= quitadas['otras-lista'];
      otrasTotal -= quitadas['otras-lista'];
      if (otrasTotal <= 0 && vistaActual === 'otras') cargarOtras();
      else if (quitadas['otras-lista']) pintarContadorOtras();
      cargarResumen();
      // En «Siguiendo», dejar de seguirla la saca de allí; son pocas y se rehace.
      if (vistaActual === 'siguiendo') cargarSiguiendo();
    });
  }

  $('p-notas').value = d.notas || '';
  notasFicha = { id, guardadas: d.notas || '' };
  // Al salir del campo se guarda solo; el botón sigue para quien lo busque.
  $('p-notas').addEventListener('blur', async () => {
    const habia = notasFicha && notasFicha.id === id
      && $('p-notas').value !== notasFicha.guardadas;
    if (habia && await guardarNotasPendientes()) avisarNotasGuardadas();
  });
  $('p-guardar').addEventListener('click', async () => {
    if (await guardarNotasPendientes()) avisarNotasGuardadas();
  });

  const enlaces = [];
  if (d.url_detalle) enlaces.push({ url: d.url_detalle, tipo: 'Oficial', nombre: 'Ficha en la plataforma oficial' });
  const docs = Array.isArray(d.documentos) && d.documentos.length ? d.documentos : null;
  if (docs) {
    for (const doc of docs) {
      if (doc && doc.url) enlaces.push({ url: doc.url, tipo: doc.tipo || 'Documento', nombre: doc.nombre || doc.tipo || 'Documento' });
    }
  } else {
    (d.urls_pliegos || []).forEach((u, i) => enlaces.push({ url: u, tipo: 'Pliego', nombre: `Pliego / documento ${i + 1}` }));
  }
  const caja = $('p-enlaces');
  caja.textContent = '';
  if (enlaces.length) {
    for (const { url, tipo, nombre } of enlaces) {
      const a = document.createElement('a');
      a.className = 'enlace-doc';
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.appendChild(crear('span', 'doc-tipo', tipo));
      a.appendChild(crear('span', 'doc-nombre', nombre));
      caja.appendChild(a);
    }
  } else {
    const vacio = document.createElement('span');
    vacio.className = 'pista';
    vacio.textContent = 'Sin enlaces publicados.';
    caja.appendChild(vacio);
  }

  // La fecha del cambio es la que publica la fuente. Cuando no hay ninguna —fichas
  // guardadas antes de que se empezara a registrar— se dice que la fecha es la del día
  // en que la vio el radar, en gris, en vez de hacerla pasar por fecha oficial.
  $('p-hist').innerHTML = (d.historial || []).map((h) =>
    `<li>${h.fecha_cambio
        ? escaparHTML(fmtFecha(h.fecha_cambio))
        : `<span style="color:var(--texto-sec)">visto el ${escaparHTML(fmtFecha(h.detectado_en))}</span>`
      } — ${h.estado_anterior ? `${escaparHTML(h.estado_anterior)} → ` : ''}${escaparHTML(h.estado)}` +
    `${h.adjudicatario ? ` · adjudicada a ${escaparHTML(h.adjudicatario)}` : ''}</li>`
  ).join('') || '<li>Solo se ha visto una versión.</li>';

  abrirCajon();
}

// --- Copiar la ficha ---------------------------------------------------------
//
// Para pegar una licitación en Slack o en un correo con un clic: el título, los mismos
// campos que enseña la ficha, la descripción y los enlaces. Sin «Por qué ha entrado», el
// triaje, las notas ni el historial: eso es trabajo interno, no información del pliego.
// Va en HTML —Slack lo pega con negritas, viñetas y enlaces— y en texto plano para donde
// no se admita formato.

const LARGO_DESCRIPCION_COPIADA = 400;

function escaparHTML(texto) {
  return String(texto).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fichaParaCopiar(d, campos, finFicha) {
  const titulo = d.objeto || '(sin objeto)';
  const filas = campos.map(([k, v]) => {
    const e = k === 'Fin del contrato' ? explicacionFin(finFicha) : null;
    return [k, e ? `${v} (${e.corto})` : v];
  });
  // Quien la recibe pegada no ve la etiqueta: que sepa que no es para presentarse.
  const cerrada = explicacionLlegoCerrada(d);
  if (cerrada) {
    filas.push(['Plazo', `${cerrada.etiqueta} (${cerrada.corto}), sin plazo para presentarse`]);
  }
  let descripcion = (d.descripcion || '').replace(/\s+/g, ' ').trim();
  if (descripcion.length > LARGO_DESCRIPCION_COPIADA) {
    descripcion = descripcion.slice(0, LARGO_DESCRIPCION_COPIADA).replace(/\s+\S*$/, '') + '…';
  }
  const enlaces = [];
  if (d.url_detalle) enlaces.push(['Ficha en la plataforma oficial', d.url_detalle]);
  if (Array.isArray(d.documentos) && d.documentos.length) {
    for (const doc of d.documentos) {
      if (doc && doc.url) enlaces.push([`${doc.tipo || 'Documento'}: ${doc.nombre || 'Documento'}`, doc.url]);
    }
  } else {
    (d.urls_pliegos || []).forEach((u, i) => enlaces.push([`Pliego / documento ${i + 1}`, u]));
  }

  const texto = [
    `*${titulo}*`,
    ...filas.map(([k, v]) => `• ${k}: ${v}`),
    ...(descripcion ? ['', descripcion] : []),
    ...(enlaces.length ? ['', ...enlaces.map(([t, u]) => `• ${t}: ${u}`)] : []),
  ].join('\n');
  const html =
    `<p><b>${escaparHTML(titulo)}</b></p>` +
    `<ul>${filas.map(([k, v]) => `<li><b>${escaparHTML(k)}:</b> ${escaparHTML(v)}</li>`).join('')}</ul>` +
    (descripcion ? `<p>${escaparHTML(descripcion)}</p>` : '') +
    (enlaces.length
      ? `<ul>${enlaces.map(([t, u]) =>
          `<li><a href="${escaparHTML(u)}">${escaparHTML(t)}</a></li>`).join('')}</ul>`
      : '');
  return { html, texto };
}

// Al portapapeles, con formato. Primero por el evento `copy`: dentro del clic, de forma
// síncrona, deja poner a la vez el HTML y el texto plano exactos, y funciona igual en el
// navegador y en la vista web de la app de Mac. Copiar una selección de la página —lo
// que se hacía antes como último recurso— se llevaba los estilos calculados, y en el
// tema oscuro el texto pegado en un correo salía casi blanco. Si el evento no llega, se
// prueba la API del portapapeles.
async function copiarAlPortapapeles(html, texto) {
  // Algo seleccionado hace falta para que WebKit dispare `copy`; el contenido da igual,
  // porque el manejador lo sustituye.
  const ancla = document.createElement('textarea');
  ancla.className = 'copia-oculta';
  ancla.value = texto;
  document.body.appendChild(ancla);
  ancla.select();
  let puesto = false;
  const alCopiar = (ev) => {
    ev.clipboardData.setData('text/html', html);
    ev.clipboardData.setData('text/plain', texto);
    ev.preventDefault();
    puesto = true;
  };
  document.addEventListener('copy', alCopiar);
  try { document.execCommand('copy'); } catch { /* se prueba lo siguiente */ }
  document.removeEventListener('copy', alCopiar);
  ancla.remove();
  if (puesto) return true;
  try {
    if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([texto], { type: 'text/plain' }),
      })]);
      return true;
    }
  } catch { /* se prueba lo siguiente */ }
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    return false;
  }
}

// --- Consulta previa ↔ licitación ------------------------------------------
//
// PLACSP no dice qué pliego sale de cada consulta previa: lo deduce el radar (ver
// `radar/enlaces.py`) y lo enseña con su nivel de confianza, para que lo cierre una
// persona con «Es esta» o «No es esta».

const TEXTO_NIVEL = {
  confirmada: 'Confirmada por ti',
  segura: 'Segura: mismo órgano y mismo número de expediente',
  probable: 'Probable: mismo órgano y objeto muy parecido',
  posible: 'Posible: mismo órgano y objeto parecido. Compruébalo',
};

function pintarEnlacesConsulta(d) {
  const caja = $('p-consulta');
  caja.textContent = '';
  caja.hidden = true;

  if (d.licitaciones_de_la_consulta) {
    const e = d.licitaciones_de_la_consulta;
    caja.hidden = false;
    caja.appendChild(crear('h4', '', '¿Se ha licitado ya?'));
    if (e.preparando) {
      caja.appendChild(crear('p', 'pista',
        'Se calcula en la próxima búsqueda: hace falta un índice que crea ella.'));
      return;
    }
    if (!e.candidatas.length) {
      caja.appendChild(crear('p', 'pista',
        'Todavía no. Este órgano no ha publicado nada que se le parezca desde la consulta. ' +
        'El radar lo vuelve a mirar en cada búsqueda y, si la sigues, el icono de la ' +
        'aplicación te avisa cuando salga.'));
      return;
    }
    for (const c of e.candidatas) {
      caja.appendChild(filaEnlace(c, {
        nivel: c.nivel,
        detalle: [c.publicada && `publicada ${fmtFecha(c.publicada)}`,
                  c.importe && fmtImporte(c.importe), c.estado,
                  c.adjudicatario && `ganó ${c.adjudicatario}`].filter(Boolean).join(' · '),
        palabras: c.palabras,
        decidir: { consulta_id: d.id, licitacion_id: c.licitacion_id, decision: c.decision },
      }));
    }
    return;
  }

  const origen = d.consultas_previas || [];
  if (!origen.length) return;
  caja.hidden = false;
  caja.appendChild(crear('h4', '', 'Viene de una consulta previa'));
  for (const c of origen) {
    caja.appendChild(filaEnlace(c, {
      nivel: c.nivel,
      detalle: c.fecha_publicacion ? `consulta del ${fmtFecha(c.fecha_publicacion)}` : '',
      decidir: { consulta_id: c.id, licitacion_id: c.licitacion_id, decision: c.decision },
    }));
  }
}

function filaEnlace(c, { nivel, detalle, palabras, decidir }) {
  const fila = crear('div', `enlace-consulta${decidir.decision === 'no' ? ' rechazada' : ''}`);
  const cab = crear('div', 'enlace-cabecera');
  cab.appendChild(pildora(nivel, { clase: `nivel-${nivel}`, titulo: TEXTO_NIVEL[nivel] }));
  const titulo = crear('button', 'enlace-titulo', c.objeto || '(sin objeto)');
  titulo.title = 'Abrir esta ficha';
  titulo.addEventListener('click', () => abrirPanel(c.id));
  cab.appendChild(titulo);
  fila.appendChild(cab);
  if (detalle) fila.appendChild(crear('div', 'pista', detalle));
  if (palabras) fila.appendChild(crear('div', 'pista', `En común: ${palabras}`));

  const acciones = crear('div', 'enlace-acciones');
  const boton = (texto, decision) => {
    const b = crear('button', 'boton-sec', texto);
    b.addEventListener('click', async () => {
      try {
        await pedirJSON('/api/enlace', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...decidir, decision }),
        });
      } catch { return; }
      abrirPanel(Number($('panel-contenido').dataset.id) || decidir.consulta_id);
      if (vistaActual === 'bandeja') cargarLista();
      if (vistaActual === 'siguiendo') cargarSiguiendo();
      cargarResumen();
    });
    acciones.appendChild(b);
  };
  if (decidir.decision) {
    acciones.appendChild(crear('span', 'pista',
      decidir.decision === 'si' ? 'Confirmada.' : 'Descartada.'));
    boton('Deshacer', null);
  } else {
    boton('Es esta', 'si');
    boton('No es esta', 'no');
  }
  fila.appendChild(acciones);
  return fila;
}

// Devuelve la respuesta (`{ ok, ids }`) o null si no se ha guardado, y en ese caso lo
// dice. Antes no se miraba la respuesta: con la base ocupada por una búsqueda, o el radar
// cerrado, la pantalla daba la nota o el descarte por hechos y se perdían al recargar.
async function guardar(id, cambios) {
  let r, d;
  try {
    r = await fetch('/api/revision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licitacion_id: id, ...cambios }),
    });
    d = await r.json();
  } catch {
    d = { error: 'No hay conexión con el radar.' };
  }
  if (r && r.ok && d.ok) return d;
  avisarLote(`No se ha guardado: ${d.error || 'el radar no ha respondido'}`, false);
  return null;
}

// --- Notas de la ficha -------------------------------------------------------
//
// Las notas se perdían al pulsar Seguir o Descartar (la ficha se repinta con lo guardado),
// con Escape, y al abrir otra ficha o cerrarla sin haber pulsado «Guardar notas». Ahora se
// guardan solas al salir del campo, van con el triaje, y se guardan antes de abrir otra
// ficha o cerrar esta. `notasFicha` es lo que hay guardado de la ficha abierta.
let notasFicha = null;

async function guardarNotasPendientes() {
  const caja = $('p-notas');
  if (!notasFicha || !caja) return true;
  // El texto se lee ANTES de esperar a nada: quien llama puede repintar o cerrar la ficha
  // en cuanto esto empieza.
  const { id } = notasFicha;
  const texto = caja.value;
  if (texto === notasFicha.guardadas) return true;
  const r = await guardar(id, { notas: texto });
  if (!r) return false;
  if (notasFicha && notasFicha.id === id) notasFicha.guardadas = texto;
  return true;
}

function avisarNotasGuardadas() {
  const ok = $('p-ok');
  if (!ok) return;
  ok.textContent = 'guardado';
  setTimeout(() => { ok.textContent = ''; }, 1800);
}

// --- Triaje sin recargar la lista ---------------------------------------------
//
// Seguir, descartar o marcar como vista recargaba la Bandeja entera: la lista volvía
// arriba y se perdía el sitio. Ahora las tarjetas del expediente se repintan o se quitan
// donde están, según si con los filtros de ahora seguirían saliendo.

function sigueEnLista(idLista, estado) {
  if (idLista === 'otras-lista') {
    // «Otras» no enseña lo que sigues ni lo presentado: eso está en la Bandeja.
    if (estado === 'siguiendo' || estado === 'presentada') return false;
    return $('otras-descartadas').checked ? estado === 'descartado' : estado !== 'descartado';
  }
  const filtro = filtros().estado;
  return filtro ? estado === filtro : estado !== 'descartado';
}

function aplicarTriajeEnListas(ids, estado) {
  // `vistas` cuenta las tarjetas encontradas: si la Bandeja no tenía ninguna (se ha triado
  // desde otra pestaña o desde un aviso), quien llama la rehace.
  const quitadas = { lista: 0, 'otras-lista': 0, encontradas: 0 };
  for (const idLista of ['lista', 'otras-lista']) {
    const cont = $(idLista);
    // Una tarjeta por expediente: si varios ids del grupo estuvieran en pantalla, que
    // no se cuente dos veces el mismo.
    const vistas = new Set();
    for (const id of ids) {
      for (const el of cont.querySelectorAll(`.tarjeta[data-id="${Number(id)}"]`)) {
        if (!el._it || vistas.has(el)) continue;
        vistas.add(el);
        if (idLista === 'lista') quitadas.encontradas += 1;
        if (sigueEnLista(idLista, estado)) {
          const nueva = tarjeta({ ...el._it, estado_revision: estado });
          nueva.classList.toggle('seleccionada', el.classList.contains('seleccionada'));
          el.replaceWith(nueva);
        } else {
          el.remove();
          quitadas[idLista] += 1;
        }
      }
    }
  }
  return quitadas;
}

// --- Eventos ---------------------------------------------------------------

let debounce;
$('q').addEventListener('input', () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => cargarLista(), 300);
});
for (const id of ['perfil', 'estado', 'ccaa', 'importe_min', 'orden', 'vivas']) {
  $(id).addEventListener('change', () => {
    // Tocar un filtro a mano deja de corresponder a ningún contador de la cabecera.
    if (id !== 'orden') {
      kpiActivo = null;
      cierranEnDias = '';
      sinVencidas = '';
      for (const b of $('kpis').querySelectorAll('button.kpi')) b.classList.remove('activo');
    } else {
      try {
        localStorage.setItem(ORDEN_BANDEJA, $('orden').value);
      } catch { /* sin almacén, volverá al de fábrica al recargar */ }
    }
    cargarLista();
  });
}
// «Más filtros»: como los de la barra, tocarlos apaga el contador de la cabecera. Los dos
// de texto esperan a que se deje de escribir, como la búsqueda.
function alCambiarMasFiltros() {
  kpiActivo = null;
  cierranEnDias = '';
  sinVencidas = '';
  for (const b of $('kpis').querySelectorAll('button.kpi')) b.classList.remove('activo');
  pintarBotonMasFiltros();
  cargarLista();
}
let debounceMasFiltros;
for (const [param, id] of MAS_FILTROS) {
  if (param === 'organo' || param === 'empresa') {
    $(id).addEventListener('input', () => {
      clearTimeout(debounceMasFiltros);
      debounceMasFiltros = setTimeout(alCambiarMasFiltros, 300);
    });
  } else {
    $(id).addEventListener('change', alCambiarMasFiltros);
  }
}
$('mas-filtros-boton').addEventListener('click', () => abrirMasFiltros($('mas-filtros').hidden));
$('mas-filtros-quitar').addEventListener('click', () => {
  ponerMasFiltros();
  alCambiarMasFiltros();
});
// No quita el contador activo: ocultar lo que no tiene plazo se suma a cualquiera de ellos.
$('con-plazo').addEventListener('change', () => {
  ponerConPlazo($('con-plazo').checked);
  cargarLista();
});
$('limpiar-abrir').addEventListener('click', abrirLimpiar);
$('limpiar-cancelar').addEventListener('click', () => { $('limpiar').hidden = true; });
$('lote-deshacer').addEventListener('click', deshacerLimpieza);
$('lote-cerrar').addEventListener('click', () => { $('lote-aviso').hidden = true; });
$('mas').addEventListener('click', () => cargarLista(false));
$('cerrar').addEventListener('click', cerrarCajon);
$('panel-fondo').addEventListener('click', cerrarCajon);
for (const b of document.querySelectorAll('.tab[data-vista]')) {
  b.addEventListener('click', () => mostrarVista(b.dataset.vista));
}
$('analitica-perfil').addEventListener('change', () => {
  ambitoAnalitica = $('analitica-perfil').value;
  cargarAnalitica();
});
$('adjudicatarios-ambito').addEventListener('change', () => {
  ambitoAdjudicatarios = $('adjudicatarios-ambito').value;
  cargarAdjudicatarios();
});
$('organismos-ambito').addEventListener('change', () => {
  ambitoOrganismos = $('organismos-ambito').value;
  cargarOrganismos();
});
let debounceOrganismos;
$('organismos-q').addEventListener('input', () => {
  clearTimeout(debounceOrganismos);
  debounceOrganismos = setTimeout(() => cargarOrganismos(), 250);
});
let debounceAdjudicatarios;
$('adjudicatarios-q').addEventListener('input', () => {
  clearTimeout(debounceAdjudicatarios);
  debounceAdjudicatarios = setTimeout(() => cargarAdjudicatarios(), 250);
});
// Cambiar el ámbito de una ficha es mirar la misma con otros ojos, no ir a otra: no se
// apila en «Volver».
for (const tipo of ['organismo', 'competidor']) {
  $(`${tipo}-ambito`).addEventListener('change', () => {
    if (!fichaActual) return;
    fichaActual = { ...fichaActual, ambito: $(`${tipo}-ambito`).value };
    cargarFicha();
  });
}
$('atras').addEventListener('click', volver);
// El botón «atrás» de los ratones que lo tienen, como en el navegador.
document.addEventListener('mouseup', (e) => {
  if (e.button === 3) {
    e.preventDefault();
    volver();
  }
});
let debounceOtras;
$('otras-q').addEventListener('input', () => {
  clearTimeout(debounceOtras);
  debounceOtras = setTimeout(() => cargarOtras(), 300);
});
for (const id of ['otras-ccaa', 'otras-tipo', 'otras-importe', 'otras-orden', 'otras-vivas',
                  'otras-descartadas']) {
  $(id).addEventListener('change', () => cargarOtras());
}
$('otras-mas').addEventListener('click', () => cargarOtras(false));
$('buscar-ahora').addEventListener('click', () => lanzarBusqueda());
$('arranque-entrar').addEventListener('click', cerrarArranque);
$('arranque-sin-esperar').addEventListener('click', cerrarArranque);
$('arranque-continuar').addEventListener('click', continuarArranque);
$('adjudicadas-ok').addEventListener('click', cerrarAdjudicaciones);
$('terminada-ver').addEventListener('click', () => {
  $('busqueda-terminada').hidden = true;
  periodoResumen = 'busqueda';
  mostrarVista('resumen');
});
$('terminada-cerrar').addEventListener('click', () => { $('busqueda-terminada').hidden = true; });
$('previsualizar').addEventListener('click', () => previsualizarAjustes());
$('auto-intervalo').addEventListener('change', (e) =>
  guardarAutomatica({ intervalo_min: Number(e.target.value) }));
$('auto-avisos').addEventListener('change', (e) => guardarAutomatica({ avisos: e.target.checked }));
$('auto-sonido').addEventListener('change', (e) => guardarAutomatica({ sonido: e.target.checked }));
$('guardar-perfiles').addEventListener('click', () => guardarAjustes());

// Tema (Automático / Claro / Oscuro), guardado en localStorage.
const TEMA_APP = 'tema-app';
function aplicarTema(valor) {
  const limpio = valor === 'claro' || valor === 'oscuro' ? valor : 'auto';
  if (limpio === 'auto') delete document.documentElement.dataset.tema;
  else document.documentElement.dataset.tema = limpio;
  $('tema-app').value = limpio;
  try { localStorage.setItem(TEMA_APP, limpio); } catch { /* sin almacén */ }
}
try {
  aplicarTema(localStorage.getItem(TEMA_APP) || 'auto');
} catch {
  aplicarTema('auto');
}
$('tema-app').addEventListener('change', (e) => aplicarTema(e.target.value));
$('tab-novedades').addEventListener('click', async () => {
  soloNovedades = !soloNovedades;
  $('tab-novedades').classList.toggle('activo', soloNovedades);
  mostrarVista('bandeja');
  await cargarLista();
  if (!soloNovedades) {
    // Al salir del filtro se marca la visita: lo visto deja de ser novedad.
    await fetch('/api/visita', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    cargarResumen();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    // Escribiendo una nota, Escape sale del campo (y se guarda al salir) en vez de
    // cerrar la ficha; con el aviso de adjudicaciones delante, es de ese aviso.
    const t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || t.isContentEditable)) {
      t.blur();
    } else if (!$('adjudicadas') || $('adjudicadas').hidden) {
      cerrarCajon();
    }
  }
  // ⌘[ es «Atrás» en todas las apps de Mac. En la ventana nativa lo sirve el menú Ver
  // (`Radar.swift`), que llama a `volverAtras`; esto es para el navegador y las ventanas
  // de antes de la 2.4.1.
  if ((e.metaKey || e.ctrlKey) && e.key === '[') {
    e.preventDefault();
    volver();
  }
  // ⌘1…⌘9 cambian de vista en el orden de la barra lateral, como en Zepo Desk. Con la
  // pantalla de arranque delante no: todavía no hay nada a lo que ir.
  if ((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key) && !enArranque) {
    e.preventDefault();
    mostrarVista(VISTAS[Number(e.key) - 1]);
  }
});

try {
  $('con-plazo').checked = localStorage.getItem(CON_PLAZO) === '1';
} catch { /* sin almacén, se enseña todo, que es lo de fábrica */ }
try {
  const guardado = localStorage.getItem(ORDEN_BANDEJA);
  if (guardado && [...$('orden').options].some((o) => o.value === guardado)) {
    $('orden').value = guardado;
  }
} catch { /* sin almacén se abre con el de fábrica, que es lo correcto */ }

// Dentro de la app de macOS la barra de título va integrada: la clase deja libre la franja
// de arriba, que es la que la ventana usa para arrastrarse (ver `html.nativa` en styles.css).
if (ventanaNativa()) document.documentElement.classList.add('nativa');
pintarCabecera('bandeja');
// La versión, al pie de la barra lateral. No sale a internet: es la que ejecuta el servidor.
pedirJSON('/api/actualizacion/estado')
  .then((e) => { if (e && e.version) $('version-app').textContent = `Versión ${e.version}`; })
  .catch(() => {});

// La bandeja se pinta por detrás de la pantalla de arranque, con lo que ya haya en la
// base, para que al destaparla no haya que esperar a nada más.
cargarResumen();
cargarLista();
cargarTemas();
// Y `arrancar()` decide qué pasa delante: instalar la versión nueva si la hay, y
// después buscar lo nuevo y esperarlo, engancharse a la carga que ya venía de antes
// —start.command lanza las etapas caras en segundo plano y abre la aplicación acto
// seguido— o entrar directamente.
arrancar();

// --- Analítica -------------------------------------------------------------
//
// Una fila de cifras clave arriba y, debajo, una tarjeta por pregunta, cada una con la
// gráfica que pide su dato: columnas para lo que tiene orden (meses, tramos), barras para
// los rankings de nombres largos y una barra partida para el reparto de la cartera. Las
// piezas están en «Piezas de gráfica», más abajo.
//
// Regla de pintado, la misma que en `tarjeta()`: el `innerHTML` solo lleva el andamio con
// huecos numéricos o de clase CSS; los nombres de órgano y los objetos de los pliegos van
// por `textContent`, porque vienen de fuentes que no controlamos.

const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun',
                      'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
                      'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// 'AAAA-MM' → «marzo de 2027».
function nombreMes(mes) {
  return `${MESES_LARGOS[Number(mes.slice(5, 7)) - 1]} de ${mes.slice(0, 4)}`;
}

let rangoAnalitica = 'todo';
// '' (todos los perfiles), 'perfil:…' o 'categoria:…'. Ver `ponerAmbito`.
let ambitoAnalitica = '';

// Los tres rangos. No hay selector libre de fechas a propósito: un comercial quiere «lo de
// este año», y pedir 2019 devolvería una serie de un expediente al mes que se lee como si
// el mercado se hubiera hundido. El corte en 2024 es donde el histórico deja de ser
// residual (2023 son 203 expedientes contra 931 de 2024).
function rangosAnalitica() {
  const hoy = new Date();
  const anio = hoy.getFullYear();
  const hace24 = new Date(hoy.getFullYear(), hoy.getMonth() - 23, 1);
  const mes = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return [
    { clave: 'anio', etiqueta: String(anio), desde: `${anio}-01` },
    { clave: '24m', etiqueta: 'últimos 24 meses', desde: mes(hace24) },
    { clave: 'todo', etiqueta: 'todo desde 2024', desde: '2024-01' },
  ];
}

// `String(42.5)` da «42.5». El resto del fichero resuelve esto con
// `.toFixed(1).replace('.', ',')`; aquí se hace una vez y se reutiliza.
function fmtDecimal(v, decimales = 1) {
  if (v === null || v === undefined) return '—';
  return Number(v).toFixed(decimales).replace('.', ',');
}

function fmtImporteCorto(v) {
  if (v === null || v === undefined) return 'sin dato';
  // Con separador de millar: el reparto por comunidades llega a «3.402,0 M€», y sin él
  // ese número se lee como 340 o como 34.020 según a quién se le pregunte.
  if (Math.abs(v) >= 1e6) {
    return (v / 1e6).toLocaleString('es-ES', { minimumFractionDigits: 1,
                                               maximumFractionDigits: 1 }) + ' M€';
  }
  if (Math.abs(v) >= 1000) return Math.round(v / 1000).toLocaleString('es-ES') + 'k €';
  return eur.format(v);
}

// --- Piezas de gráfica --------------------------------------------------------
//
// Cuatro piezas para toda la pestaña, con las reglas de la guía de visualización que usa
// también Zepo Desk: marcas finas (columnas de 24 px como mucho, barras de 10), esquinas
// de 4 px solo en el extremo del dato, rejilla en hilo de 1 px, el color de la serie solo
// en la marca —las cifras y las etiquetas van siempre en color de texto— y un tooltip que
// amplía pero nunca es la única forma de leer un dato: lo que dice también está escrito
// en la gráfica o en «Ver los datos».
//
// Siguen siendo `div` y no SVG, salvo la línea del año en curso: así el texto no se escala
// con la tarjeta y los dos temas salen de las variables CSS sin hacer nada.

function crear(etiqueta, clase, texto) {
  const el = document.createElement(etiqueta);
  if (clase) el.className = clase;
  if (texto !== undefined) el.textContent = texto;
  return el;
}

const fmtEntero = (v) => Math.round(v || 0).toLocaleString('es-ES');

// Las marcas del eje: números redondos (0, 25, 50…) y no el máximo de los datos partido en
// tres, que daría rayas en 36,7 y 73,3 que nadie sabe leer.
function escalaBonita(maximo, marcas = 3) {
  if (!(maximo > 0)) return { tope: 1, paso: 1 };
  const bruto = maximo / marcas;
  const potencia = 10 ** Math.floor(Math.log10(bruto));
  const paso = [1, 2, 2.5, 5, 10].map((m) => m * potencia).find((p) => p >= bruto);
  return { tope: paso * Math.ceil(maximo / paso), paso };
}

// Un solo tooltip para toda la pestaña. Va el valor primero y en grande: quien pasa el
// ratón ya sabe de qué serie es y lo que busca es el número.
let tooltipGrafica = null;

function tooltip() {
  if (!tooltipGrafica) {
    tooltipGrafica = crear('div', 'tt');
    tooltipGrafica.setAttribute('role', 'tooltip');
    tooltipGrafica.hidden = true;
    document.body.appendChild(tooltipGrafica);
    // Va fijo sobre la ventana: si la página se mueve debajo, se quedaría flotando
    // encima de otra gráfica diciendo la cifra de la de antes.
    $('cuerpo').addEventListener('scroll', () => { tooltipGrafica.hidden = true; },
                                 { passive: true });
  }
  return tooltipGrafica;
}

// `filas` es [{ valor, nombre, clase }]: la clase pinta el trazo que identifica la serie.
// Todo por `textContent`: los nombres de órgano y de empresa vienen de las fuentes.
// `pista` es la última línea, en pequeño: «Pulsa para ver los 12», en lo que lleva a algún
// sitio. Es lo único que dice que una columna se puede pulsar, porque aquí no hay mano.
function conTooltip(marca, titulo, filas, pista = '') {
  const mostrar = () => {
    const tt = tooltip();
    tt.textContent = '';
    tt.appendChild(crear('div', 'tt-titulo', titulo));
    for (const f of filas) {
      const fila = crear('div', 'tt-fila');
      if (f.clase) fila.appendChild(crear('span', `tt-clave ${f.clase}`));
      fila.appendChild(crear('strong', '', f.valor));
      if (f.nombre) fila.appendChild(crear('span', 'tt-nombre', f.nombre));
      tt.appendChild(fila);
    }
    if (pista) tt.appendChild(crear('div', 'tt-pista', pista));
    colocarTooltip(marca);
  };
  escucharTooltip(marca, mostrar);
  // El mismo contenido para quien no ve el tooltip.
  marca.setAttribute('aria-label',
    [titulo, ...filas.map((f) => [f.nombre, f.valor].filter(Boolean).join(': '))].join('. '));
}

// Lo enseña encima de `marca` (o debajo, si arriba no cabe), sin salirse de la ventana.
function colocarTooltip(marca) {
  const tt = tooltip();
  tt.hidden = false;
  const caja = marca.getBoundingClientRect();
  const ancho = tt.offsetWidth;
  const alto = tt.offsetHeight;
  const x = Math.min(Math.max(8, caja.left + caja.width / 2 - ancho / 2),
                     window.innerWidth - ancho - 8);
  const arriba = caja.top - alto - 8;
  tt.style.left = `${x}px`;
  tt.style.top = `${arriba > 8 ? arriba : caja.bottom + 8}px`;
}

function escucharTooltip(marca, mostrar) {
  const ocultar = () => { tooltip().hidden = true; };
  marca.addEventListener('pointerenter', mostrar);
  marca.addEventListener('pointerleave', ocultar);
  marca.addEventListener('focus', mostrar);
  marca.addEventListener('blur', ocultar);
}

// Lo que lleva a otra pantalla al pulsarlo: con el ratón, y con Enter o la barra
// espaciadora para quien va con el teclado. El cursor no cambia, como en el resto de la
// aplicación: lo que avisa es el relleno al pasar por encima y la pista del tooltip.
function hacerPulsable(el, alPulsar) {
  el.classList.add('pulsable');
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.addEventListener('click', alPulsar);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      alPulsar();
    }
  });
}

// «Pulsa para ver los 12», o «Pulsa para verlo» cuando es uno.
function pistaVer(n) {
  if (n === 1) return 'Pulsa para verlo';
  return n ? `Pulsa para ver los ${fmtEntero(n)}` : 'Pulsa para ver la lista';
}

// El mismo tooltip, para una explicación en texto corrido en lugar de cifras: sale al
// instante, no al segundo largo del `title` nativo, y también con el teclado.
function conExplicacion(marca, titulo, texto) {
  escucharTooltip(marca, () => {
    const tt = tooltip();
    tt.textContent = '';
    tt.appendChild(crear('div', 'tt-titulo', titulo));
    tt.appendChild(crear('div', 'tt-texto', texto));
    colocarTooltip(marca);
  });
  marca.tabIndex = 0;
  marca.setAttribute('aria-label', `${titulo}. ${texto}`);
}

// Columnas sobre una rejilla, para lo que tiene orden: los meses y los tramos. `serie2`
// es una segunda serie de la MISMA unidad que va encima como línea con puntos; nunca un
// segundo eje.
//
// `puntos`: [{ etiqueta, valor, valor2?, parcial?, titulo?, alPulsar?, pista? }]. Con
// `alPulsar`, la columna lleva a sus expedientes (ver `irADesglose`).
function columnas(puntos, { formato = fmtEntero, serie = '', serie2 = '',
                            etiquetarTodo = false } = {}) {
  const maximo = Math.max(0, ...puntos.map((p) => p.valor || 0),
                          ...puntos.map((p) => p.valor2 ?? 0));
  const { tope, paso } = escalaBonita(maximo);
  const pct = (v) => (100 * (v || 0) / tope).toFixed(2);

  const fig = crear('div', 'columnas');
  const area = crear('div', 'col-area');
  for (let v = 0; v <= tope + paso / 1000; v += paso) {
    const guia = crear('div', v === 0 ? 'col-guia base' : 'col-guia');
    guia.style.bottom = `${pct(v)}%`;
    guia.appendChild(crear('span', 'col-marca', formato(v)));
    area.appendChild(guia);
  }

  const n = puntos.length;
  const plot = crear('div', 'col-plot');
  plot.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  const capaPuntos = crear('div', 'col-plot col-puntos');
  capaPuntos.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  const linea = [];

  puntos.forEach((p, i) => {
    const col = crear('div', 'col');
    col.tabIndex = 0;
    const barra = crear('div', p.parcial ? 'col-barra parcial' : 'col-barra');
    barra.style.height = `${pct(p.valor)}%`;
    col.appendChild(barra);
    if (etiquetarTodo) {
      const cifra = crear('span', 'col-valor', formato(p.valor));
      cifra.style.bottom = `calc(${pct(p.valor)}% + 4px)`;
      col.appendChild(cifra);
    }
    plot.appendChild(col);

    const hueco = crear('div', 'col-hueco');
    if (p.valor2 !== undefined && p.valor2 !== null) {
      // El del mes en curso, hueco: su dato está a medias y no se lee como los demás.
      const punto = crear('span', p.parcial2 ? 'col-punto parcial' : 'col-punto');
      punto.style.bottom = `${pct(p.valor2)}%`;
      hueco.appendChild(punto);
      linea.push(`${i + 0.5},${(100 - pct(p.valor2)).toFixed(2)}`);
    }
    capaPuntos.appendChild(hueco);

    const filas = [{ valor: formato(p.valor), nombre: serie, clase: 'serie-1' }];
    if (p.valor2 !== undefined && p.valor2 !== null) {
      filas.push({ valor: formato(p.valor2), nombre: serie2, clase: 'serie-2' });
    }
    if (p.detalle) filas.push({ valor: '', nombre: p.detalle });
    // Una columna es una sola marca para las dos series: el punto de la línea no recibe
    // el ratón, así que pulsar en cualquier sitio de la columna lleva a la misma lista.
    if (p.alPulsar) hacerPulsable(col, p.alPulsar);
    conTooltip(col, p.titulo || p.etiqueta, filas, p.alPulsar ? p.pista || pistaVer() : '');
  });

  area.appendChild(plot);
  if (linea.length > 1) {
    // La única pieza en SVG: una línea que une columnas no se puede hacer con cajas. Se
    // estira con la tarjeta (`preserveAspectRatio="none"`) y el trazo no, porque
    // `vector-effect` lo deja en 2 px pase lo que pase con la escala.
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'col-linea');
    svg.setAttribute('viewBox', `0 0 ${n} 100`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const poli = document.createElementNS(ns, 'polyline');
    poli.setAttribute('points', linea.join(' '));
    poli.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(poli);
    area.appendChild(svg);
  }
  if (linea.length) area.appendChild(capaPuntos);
  fig.appendChild(area);

  const ejes = crear('div', 'col-ejes');
  ejes.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  for (const p of puntos) ejes.appendChild(crear('span', '', p.etiqueta));
  fig.appendChild(ejes);
  return fig;
}

// La leyenda imita a la marca: un cuadrado para las columnas, un trazo para la línea.
function leyenda(series) {
  const caja = crear('div', 'leyenda');
  for (const s of series) {
    const item = crear('span', 'leyenda-item');
    item.appendChild(crear('span', `muestra ${s.forma || 'rect'} ${s.clase}`));
    item.appendChild(crear('span', '', s.nombre));
    caja.appendChild(item);
  }
  return caja;
}

// Una barra horizontal por fila, para los rankings: nombres largos que no caben debajo de
// una columna. `pct` es sobre el mayor de la lista y la cifra va escrita al final.
function filaBarra(etiqueta, pct, texto, opciones = {}) {
  const fila = crear('div', opciones.apilada ? 'fila-barra apilada' : 'fila-barra');
  fila.appendChild(crear('span', 'etiqueta', etiqueta));
  const carril = crear('div', 'barra');
  const relleno = crear('div', opciones.parcial ? 'barra-relleno barra-parcial' : 'barra-relleno');
  relleno.style.width = `${Math.max(0, Number(pct)).toFixed(1)}%`;
  carril.appendChild(relleno);
  fila.appendChild(carril);
  fila.appendChild(crear('span', 'valor', texto));
  conTooltip(fila, etiqueta, [{ valor: texto }], opciones.pista || '');
  // Las de órganos y empresas llevan a su ficha; las demás, a sus expedientes.
  if (opciones.alPulsar) hacerPulsable(fila, opciones.alPulsar);
  return fila;
}

// Un todo partido en sus partes, con 2 px de fondo entre segmento y segmento en lugar de
// un borde. Debajo, la leyenda con la cifra y el porcentaje: el aqua sobre blanco no llega
// a 3:1 de contraste, y el número escrito es lo que lo hace legible igual.
//
// `partes`: [{ nombre, valor, clase }]
function barraApilada(partes) {
  const total = partes.reduce((s, p) => s + p.valor, 0) || 1;
  const caja = crear('div', 'apilada');
  const barra = crear('div', 'apilada-barra');
  const lista = crear('ul', 'apilada-leyenda');
  for (const p of partes) {
    if (!p.valor) continue;
    const porcentaje = `${Math.round(100 * p.valor / total)} %`;
    const seg = crear('span', `apilada-seg ${p.clase}`);
    seg.style.flexGrow = String(p.valor);
    seg.tabIndex = 0;
    conTooltip(seg, p.nombre, [{ valor: fmtEntero(p.valor), nombre: porcentaje }],
               p.alPulsar ? p.pista || '' : '');
    barra.appendChild(seg);

    const li = crear('li');
    li.appendChild(crear('span', `muestra rect ${p.clase}`));
    li.appendChild(crear('span', 'apilada-nombre', p.nombre));
    li.appendChild(crear('strong', '', fmtEntero(p.valor)));
    li.appendChild(crear('span', 'apilada-pct', porcentaje));
    lista.appendChild(li);
    // Con `alPulsar`, el tramo y su fila de la leyenda llevan a esas fichas.
    if (p.alPulsar) {
      for (const el of [seg, li]) {
        el.classList.add('pulsable');
        el.setAttribute('role', 'button');
        el.addEventListener('click', p.alPulsar);
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); p.alPulsar(); }
        });
      }
      li.tabIndex = 0;
    }
  }
  caja.appendChild(barra);
  caja.appendChild(lista);
  return caja;
}

// La cabecera de cada tarjeta: título, la pregunta que responde y, si la hay, la cifra que
// la responde en grande.
function bloqueAnalitica(titulo, pregunta, ancla) {
  const el = crear('section', 'bloque');
  if (ancla) el.id = `bloque-${ancla}`;
  const cab = crear('header', 'bloque-cab');
  cab.appendChild(crear('h3', '', titulo));
  cab.appendChild(crear('p', 'pregunta', pregunta));
  el.appendChild(cab);
  return el;
}

function titular(el, valor, pie) {
  const t = crear('div', 'titular');
  t.appendChild(crear('span', 'titular-valor', valor));
  if (pie) t.appendChild(crear('span', 'titular-pie', pie));
  el.appendChild(t);
  return t;
}

// Lo que se ve siempre: avisos que cambian cómo leer la gráfica.
function nota(el, texto) {
  const p = crear('p', 'nota', texto);
  el.appendChild(p);
  return p;
}

// Y lo que explica cómo se ha calculado, plegado. Antes iba todo a la vista y cada tarjeta
// eran tres párrafos de letra pequeña debajo de la gráfica: lo que quedaba era un muro de
// texto. La explicación sigue ahí para quien la busque, a un clic.
function metodo(el, titulo = 'Cómo se calcula') {
  const caja = crear('details', 'metodo');
  caja.appendChild(crear('summary', '', titulo));
  el.appendChild(caja);
  return caja;
}

function tablaEscueta(el, filas) {
  // `filas` es [[texto, cifra, apagado, alPulsar], …]. Las dos celdas por textContent: la
  // primera trae nombres de órgano y objetos de pliegos. Con `alPulsar`, la fila abre lo
  // que cuenta: la licitación, o sus expedientes.
  const tabla = crear('table', 'tabla-escueta');
  for (const [texto, cifra, apagado, alPulsar] of filas) {
    const tr = crear('tr');
    tr.appendChild(crear('td', apagado ? 'apagado' : '', texto));
    tr.appendChild(crear('td', 'num', cifra));
    if (alPulsar) hacerPulsable(tr, alPulsar);
    tabla.appendChild(tr);
  }
  el.appendChild(tabla);
  return tabla;
}

function insuficiente(el, minimo, que) {
  const vacio = crear('div', 'bloque-vacio');
  vacio.appendChild(crear('strong', '', `Todavía no hay ${que} suficiente`));
  vacio.appendChild(crear('span', '',
    `Hacen falta al menos ${minimo}. Para tener histórico: ` +
    'python3 radar.py ingest --primera-carga'));
  el.appendChild(vacio);
  return el;
}

// Los tramos (de importe, de baja, de días) son ordinales: columnas, y con la cifra en
// cada una, que son cinco y caben.
function etiquetaTramo(t, unidad) {
  if (t.hasta === null) return `+${unidad(t.desde)}`;
  if (t.desde === 0) return `<${unidad(t.hasta)}`;
  return `${unidad(t.desde)}–${unidad(t.hasta)}`;
}

function tituloTramo(t, unidad, prefijo = '') {
  if (t.hasta === null) return `${prefijo}más de ${unidad(t.desde)}`;
  if (t.desde === 0) return `${prefijo}hasta ${unidad(t.hasta)}`;
  return `${prefijo}entre ${unidad(t.desde)} y ${unidad(t.hasta)}`;
}

// Con `alPulsar(i, t)`, cada tramo con algo dentro lleva a sus expedientes.
function columnasDeTramos(tramos, unidad, serie, alPulsar = null) {
  return columnas(tramos.map((t, i) => ({
    etiqueta: etiquetaTramo(t, unidad),
    titulo: tituloTramo(t, unidad),
    valor: t.expedientes,
    alPulsar: alPulsar && t.expedientes ? () => alPulsar(i, t) : null,
    pista: pistaVer(t.expedientes),
  })), { serie, etiquetarTodo: true });
}

// La rampa secuencial: de 0 a `maximo` en a lo sumo cinco tramos de números redondos.
// El cero es «sin dato» y va en el relleno neutro, no en el primer paso: así un hueco no
// se confunde con «poco».
// `cortes` son los límites superiores de cada paso menos el último; `pasoDe` devuelve la
// clase (`paso-0`…`paso-5` en styles.css), que lleva el relleno y su tinta.
function escala(cortes, minimo, maximo) {
  const pasoDe = (v) => {
    if (!(v > 0)) return 'paso-0';
    const i = cortes.findIndex((c) => v <= c);
    return 'paso-' + (i === -1 ? cortes.length + 1 : i + 1);
  };
  return { cortes, minimo, maximo, tramos: cortes.length + 1, pasoDe };
}

// Tramos iguales de números redondos: para recuentos pequeños, como el mapa de calor.
function escalaLineal(maximo) {
  const { paso } = escalaBonita(maximo, 5);
  const tramos = Math.max(1, Math.min(5, Math.ceil(maximo / paso)));
  return escala(Array.from({ length: tramos - 1 }, (_, i) => (i + 1) * paso), 0, tramos * paso);
}

// Tramos con el mismo número de comunidades en cada uno, para el dinero: un tramo lineal
// pintaba de un color Madrid y del mismo todas las demás, de 28 k€ a 570 k€. Con menos de
// cinco valores no hay quintiles que valgan y se vuelve a la lineal.
function escalaCuantiles(valores) {
  const v = valores.filter((x) => x > 0).sort((a, b) => a - b);
  if (v.length < 5) return escalaLineal(Math.max(0, ...v));
  const cortes = [0.2, 0.4, 0.6, 0.8].map((q) => v[Math.floor(q * v.length) - 1]);
  return escala([...new Set(cortes)], v[0], v[v.length - 1]);
}

function leyendaEscala(esc, formato) {
  const caja = crear('div', 'escala');
  caja.appendChild(crear('span', '', formato(esc.minimo)));
  const limites = [esc.minimo, ...esc.cortes, esc.maximo];
  for (let i = 1; i <= esc.tramos; i++) {
    const t = crear('span', 'tramo ' + 'paso-' + i);
    t.title = `de ${formato(limites[i - 1])} a ${formato(limites[i])}`;
    caja.appendChild(t);
  }
  caja.appendChild(crear('span', '', formato(esc.maximo)));
  return caja;
}

// Las comunidades en una rejilla, cada una más o menos donde está: [nombre, abreviatura,
// columna, fila]. Un mapa de verdad haría enorme a Castilla y León y diminuta a La Rioja;
// aquí todas pesan lo mismo y lo que cuenta es el color.
const BALDOSAS = [
  ['Galicia', 'GAL', 0, 0], ['Asturias', 'AST', 1, 0], ['Cantabria', 'CNT', 2, 0],
  ['País Vasco', 'PVA', 3, 0], ['Navarra', 'NAV', 4, 0],
  ['Castilla y León', 'CYL', 2, 1], ['La Rioja', 'RIO', 3, 1], ['Aragón', 'ARA', 4, 1],
  ['Cataluña', 'CAT', 5, 1],
  ['Extremadura', 'EXT', 1, 2], ['Madrid', 'MAD', 2, 2], ['Castilla-La Mancha', 'CLM', 3, 2],
  ['Comunidad Valenciana', 'VAL', 4, 2], ['Islas Baleares', 'BAL', 5, 2],
  ['Andalucía', 'AND', 2, 3], ['Murcia', 'MUR', 3, 3],
];
const BALDOSAS_APARTE = [['Canarias', 'CAN', 0], ['Ceuta', 'CEU', 2], ['Melilla', 'MEL', 3]];

// `valores`: { comunidad: { valor, detalle, n? } }. La cifra va dentro de cada baldosa, con
// la tinta que le toca a su relleno, y el detalle en el tooltip. Con `alPulsar(comunidad)`,
// cada baldosa con algo lleva a sus expedientes; `n` es cuántos, para la pista.
function mapaBaldosas(valores, { formato = fmtEntero, alPulsar = null } = {}) {
  const esc = escalaCuantiles(Object.values(valores).map((v) => v.valor || 0));
  const caja = crear('div', 'mapa');
  const pintar = (destino, [nombre, abrev, col, fila]) => {
    const v = valores[nombre] || {};
    const b = crear('div', `baldosa ${esc.pasoDe(v.valor)}`);
    b.style.gridColumn = String(col + 1);
    b.style.gridRow = String(fila + 1);
    b.tabIndex = 0;
    b.appendChild(crear('b', '', abrev));
    b.appendChild(crear('span', '', v.valor ? formato(v.valor) : '—'));
    const pulsable = alPulsar && v.valor;
    if (pulsable) hacerPulsable(b, () => alPulsar(nombre));
    conTooltip(b, nombre, [{ valor: v.valor ? formato(v.valor) : 'nada', nombre: v.detalle || '' }],
               pulsable ? pistaVer(v.n) : '');
    destino.appendChild(b);
  };
  const rejilla = crear('div', 'baldosas');
  BALDOSAS.forEach((b) => pintar(rejilla, b));
  caja.appendChild(rejilla);
  const aparte = crear('div', 'baldosas baldosas-aparte');
  BALDOSAS_APARTE.forEach(([n, a, c]) => pintar(aparte, [n, a, c, 0]));
  caja.appendChild(aparte);
  caja.appendChild(leyendaEscala(esc, formato));
  if (esc.tramos === 5 && esc.cortes.length === 4) {
    caja.appendChild(crear('p', 'nota', 'Cada tono reúne a una quinta parte de las ' +
      'comunidades con algo, de menos a más; pasa el ratón por la escala para ver sus límites.'));
  }
  return caja;
}

// Un órgano por fila y los doce meses, con la cifra dentro de cada celda que no es cero.
// Con `alPulsar(organo, mes)` (mes de 0 a 11), cada celda con algo lleva a sus expedientes.
function mapaCalor(filas, maximo, ambito = '', alPulsar = null) {
  const esc = escalaLineal(maximo);
  const rejilla = crear('div', 'calor');
  rejilla.appendChild(crear('span', ''));
  for (const m of MESES_CORTOS) rejilla.appendChild(crear('span', 'calor-mes', m));
  for (const f of filas) {
    const nombre = crear('span', 'calor-organo');
    nombre.appendChild(enlaceFicha(f.organo, 'organismo', f.organo, ambito));
    nombre.title = f.organo;
    rejilla.appendChild(nombre);
    f.meses.forEach((n, i) => {
      const celda = crear('span', `calor-celda ${esc.pasoDe(n)}`, n ? String(n) : '');
      celda.tabIndex = 0;
      if (alPulsar && n) hacerPulsable(celda, () => alPulsar(f.organo, i));
      conTooltip(celda, `${f.organo} · ${MESES_CORTOS[i]}`,
                 [{ valor: fmtEntero(n), nombre: n === 1 ? 'expediente' : 'expedientes' }],
                 alPulsar && n ? pistaVer(n) : '');
      rejilla.appendChild(celda);
    });
  }
  const caja = crear('div', 'mapa');
  caja.appendChild(rejilla);
  caja.appendChild(leyendaEscala(esc, fmtEntero));
  return caja;
}

// Los doce meses que vienen, con cuántos contratos acaban en cada uno y de quién son. Con
// `alPulsar(mes)` ('AAAA-MM'), cada mes con algo lleva a esos contratos.
function calendarioRenovaciones(porMes, alPulsar = null) {
  return columnas(porMes.map((m) => {
    const mes = Number(m.mes.slice(5, 7));
    const etiqueta = MESES_CORTOS[mes - 1] + (mes === 1 ? ` ${m.mes.slice(2, 4)}` : '');
    return {
      etiqueta,
      titulo: `${MESES_CORTOS[mes - 1]} ${m.mes.slice(0, 4)}`,
      valor: m.contratos,
      detalle: m.incumbentes.length
        ? 'incumbentes: ' + m.incumbentes.map((i) => `${i.empresa} (${i.contratos})`).join(', ')
        : '',
      alPulsar: alPulsar && m.contratos ? () => alPulsar(m.mes) : null,
      pista: pistaVer(m.contratos),
    };
  }), { serie: 'contratos que vencen', etiquetarTodo: true });
}

// --- Los bloques ------------------------------------------------------------------

function pintarCalendario(d) {
  const el = bloqueAnalitica('Cuándo sale el trabajo',
    '¿En qué meses tengo que estar preparado y en cuáles no pasa nada?', 'calendario');
  if (!d.suficiente) return insuficiente(el, `${d.minimo_meses} meses`, 'serie');

  const media = {};
  for (const m of d.media_por_mes) media[m.mes] = m.media;
  const hayMedia = d.media_por_mes.length > 0;
  const curso = {};
  if (d.anio_en_curso) {
    for (const m of d.meses) {
      if (m.mes.startsWith(d.anio_en_curso)) curso[m.mes.slice(5, 7)] = m.expedientes;
    }
  }
  const nombreMedia = hayMedia ? `media de ${d.anios_completos.join(' y ')}` : '';
  const nombreCurso = d.anio_en_curso || '';
  // Lo que hay detrás de cada columna: ese mes de TODOS los años del periodo, que es de
  // donde salen la media y el punto. La lista los separa por año.
  const total = {};
  for (const m of d.meses) total[m.mes.slice(5, 7)] = (total[m.mes.slice(5, 7)] || 0) + m.expedientes;

  // Sin años completos la columna es el propio año en curso: no hay con qué comparar.
  const puntos = MESES_CORTOS.map((mes, i) => {
    const mm = String(i + 1).padStart(2, '0');
    const enCurso = d.mes_en_curso && d.mes_en_curso.slice(5, 7) === mm;
    return {
      etiqueta: mes + (enCurso ? '*' : ''),
      titulo: mes + (enCurso ? ' (en curso)' : ''),
      valor: hayMedia ? (media[mm] || 0) : (curso[mm] || 0),
      valor2: hayMedia ? curso[mm] : undefined,
      parcial: enCurso && !hayMedia,
      parcial2: enCurso && hayMedia,
      alPulsar: total[mm] ? () => irADesglose({
        origen: 'analitica', bloque: 'calendario', clave: mm,
        titulo: 'Cuándo sale el trabajo', elemento: MESES_LARGOS[i] }) : null,
      pista: hayMedia || total[mm] !== (curso[mm] || 0)
        ? `${pistaVer(total[mm])}, año a año` : pistaVer(total[mm]),
    };
  });
  const formato = (v) => fmtDecimal(v, Number.isInteger(v) ? 0 : 1);
  el.appendChild(columnas(puntos, {
    formato,
    serie: hayMedia ? nombreMedia : nombreCurso,
    serie2: nombreCurso,
  }));
  if (hayMedia) {
    el.appendChild(leyenda([
      { nombre: nombreMedia, clase: 'serie-1' },
      { nombre: nombreCurso, clase: 'serie-2', forma: 'linea' },
    ]));
  } else {
    nota(el, 'Todavía no hay ningún año natural completo, así que lo que se ve es el año ' +
             'en curso: no hay con qué comparar.');
  }
  // El corte sale del último dato descargado, no de hoy: si nadie ingesta en una semana,
  // este número baja solo.
  if (d.mes_en_curso) {
    nota(el, `* ${MESES_CORTOS[Number(d.mes_en_curso.slice(5, 7)) - 1]} está en curso: ` +
             `datos hasta el ${fmtFecha(d.corte)} (${d.dias_con_datos} de ` +
             `${d.dias_del_mes} días), así que no entra en la media.`);
  }
  // La tabla de la gráfica, para quien no quiera ir mes a mes con el ratón.
  const datos = metodo(el, 'Ver los datos');
  tablaEscueta(datos, puntos.map((p) => [
    p.titulo,
    p.valor2 === undefined ? formato(p.valor)
      : `${formato(p.valor)} de media · ${p.valor2 ?? '—'} en ${nombreCurso}`,
  ]));
  return el;
}

function pintarImportes(d) {
  const el = bloqueAnalitica('Tamaño de los contratos',
    '¿De qué tamaño son estas operaciones, y qué me dejo fuera si filtro por importe?',
    'importes');
  titular(el, fmtImporteCorto(d.mediana),
          `de mediana · la mitad entre ${fmtImporteCorto(d.p25)} y ${fmtImporteCorto(d.p75)}`);
  el.appendChild(columnasDeTramos(d.tramos, fmtImporteCorto, 'expedientes',
    (i, t) => irADesglose({ origen: 'analitica', bloque: 'importes', clave: i,
                            titulo: 'Tamaño de los contratos',
                            elemento: tituloTramo(t, fmtImporteCorto) })));
  if (d.mayores.length) {
    const mayores = crear('div', 'bloque-lista');
    mayores.appendChild(crear('h4', '', 'Los cinco mayores'));
    tablaEscueta(mayores, d.mayores.map((m) => [
      `${m.organo || '(sin órgano)'} — ${(m.objeto || '').slice(0, 70)}`,
      fmtImporteCorto(m.imp), true, () => abrirPanel(m.id),
    ]));
    el.appendChild(mayores);
  }
  const m = metodo(el);
  nota(m, `${d.con_importe.toLocaleString('es-ES')} de ` +
          `${d.expedientes.toLocaleString('es-ES')} expedientes publican importe. Se toma el ` +
          'mayor importe publicado de cada uno, y no hay media ni suma: cinco contratos son ' +
          'la mitad del total y la media saldría veinte veces por encima de la mediana. Los ' +
          'cinco mayores van con nombre porque algunos están repetidos entre fuentes.');
  return el;
}

function pintarBaja(d) {
  const el = bloqueAnalitica('Importe al que se están cerrando los contratos',
    '¿Cuánto por debajo del presupuesto se están cerrando estos contratos?', 'baja');
  if (!d.suficiente) {
    return insuficiente(el, `${d.minimo_comparables} adjudicaciones comparables`, 'datos');
  }
  titular(el, `${fmtDecimal(d.mediana)} %`,
          `de baja mediana · sobre ${d.comparables.toLocaleString('es-ES')} adjudicaciones`);
  el.appendChild(columnasDeTramos(d.tramos, (v) => `${v} %`, 'expedientes',
    (i, t) => irADesglose({ origen: 'analitica', bloque: 'baja', clave: i,
                            titulo: 'Importe al que se cierran',
                            elemento: tituloTramo(t, (v) => `${v} %`, 'baja ') })));
  // Lo excluido se enseña, no se esconde: es casi la mitad de la muestra.
  const m = metodo(el);
  nota(m, `De ${d.con_ambos_importes.toLocaleString('es-ES')} expedientes que publican ` +
          'presupuesto y adjudicación, se han dejado fuera:');
  tablaEscueta(m, d.excluidos.map((e) => [e.motivo, e.expedientes.toLocaleString('es-ES'), true]));
  nota(m, 'Se compara contra el presupuesto base de licitación, no contra el valor ' +
          'estimado, que incluye prórrogas y modificaciones e inflaría la baja.');
  return el;
}

function pintarPlazo(d) {
  const el = bloqueAnalitica('Cuánto tiempo tengo para presentar',
    '¿Si lo veo publicado hoy, me da tiempo a preparar la oferta?', 'plazo');
  if (!d.suficiente) {
    return insuficiente(el, `${d.minimo_expedientes} expedientes con plazo`, 'datos');
  }
  titular(el, `${d.mediana_dias} días`,
          `de plazo mediano · la mitad entre ${d.p25} y ${d.p75}`);
  el.appendChild(columnasDeTramos(d.tramos, (v) => `${v} d`, 'expedientes',
    (i, t) => irADesglose({ origen: 'analitica', bloque: 'plazo', clave: i,
                            titulo: 'Cuánto tiempo tengo para presentar',
                            elemento: tituloTramo(t, (v) => `${v} días`) })));
  const m = metodo(el);
  nota(m, `Medido sobre ${d.expedientes.toLocaleString('es-ES')} expedientes, con las ` +
          'dos fechas tomadas del mismo anuncio. De ' +
          `${d.con_ambas_fechas.toLocaleString('es-ES')} con ambas fechas se han ` +
          'dejado fuera:');
  tablaEscueta(m, d.excluidos.map((e) => [e.motivo, e.expedientes.toLocaleString('es-ES'), true]));
  return el;
}

function pintarCiclo(d) {
  const el = bloqueAnalitica('Cuándo entra en el forecast',
    '¿Si veo esto publicado hoy, cuándo se decide?', 'ciclo');
  if (!d.suficiente) {
    return insuficiente(el, `${d.minimo_expedientes} expedientes con recorrido`, 'historial');
  }
  titular(el, `${d.mediana_dias} días`,
          `de la publicación a la adjudicación · la mitad entre ${d.p25} y ${d.p75}`);
  el.appendChild(columnasDeTramos(d.tramos, (v) => `${v} d`, 'expedientes',
    (i, t) => irADesglose({ origen: 'analitica', bloque: 'ciclo', clave: i,
                            titulo: 'Cuándo entra en el forecast',
                            elemento: tituloTramo(t, (v) => `${v} días`) })));
  const m = metodo(el);
  nota(m, `Medido sobre ${d.expedientes.toLocaleString('es-ES')} expedientes que ` +
          'recorrieron los dos hitos con fecha publicada por la fuente.');
  return el;
}

function pintarRenovaciones(d, mercado) {
  const el = bloqueAnalitica('A quién llamo antes del pliego',
    '¿Quién tiene un contrato acabándose antes de que salga el pliego nuevo?', 'renovaciones');
  titular(el, d.expedientes.toLocaleString('es-ES'),
          `contratos vencen en ${d.meses} meses · ${d.con_incumbente} con incumbente identificado`);
  if (d.por_mes) {
    el.appendChild(calendarioRenovaciones(d.por_mes, (mes) => irADesglose({
      origen: 'analitica', bloque: 'renovaciones', clave: mes, unidad: 'contratos',
      titulo: 'A quién llamo antes del pliego', elemento: `acaban en ${nombreMes(mes)}`,
      periodo: 'a fecha de hoy' })));
  }
  // Vencimientos solo lista lo de tus perfiles: mandar ahí desde una temática del
  // mercado llevaría a una lista que no cuadra con esta cifra.
  if (!mercado) {
    const enlace = crear('button', 'boton-sec', 'Ver la lista en Vencimientos');
    enlace.addEventListener('click', () => mostrarVista('vencimientos'));
    el.appendChild(enlace);
  }
  nota(el, 'Siempre a fecha de hoy: el rango de arriba no le afecta.' +
           (mercado ? ' La pestaña Vencimientos lista solo lo de tus perfiles.' : ''));
  return el;
}

function pintarCpv(d) {
  const el = bloqueAnalitica('Qué compran exactamente',
    '¿En qué epígrafes cae mi producto, y merece la pena afinar el radar por ahí?', 'cpv');
  const tope = Math.max(1, ...d.divisiones.map((x) => x.expedientes));
  const verCpv = (codigo, elemento) => irADesglose({
    origen: 'analitica', bloque: 'cpv', clave: codigo, titulo: 'Qué compran exactamente',
    elemento });
  for (const x of d.divisiones) {
    // Apilada: «79 servicios para empresas y seguridad» no cabe en una columna de etiqueta.
    el.appendChild(filaBarra(`${x.division} ${x.nombre}`, 100 * x.expedientes / tope,
                             x.expedientes.toLocaleString('es-ES'),
                             { apilada: true, pista: pistaVer(x.expedientes),
                               alPulsar: () => verCpv(x.division, `CPV ${x.division} · ${x.nombre}`) }));
  }
  // En una temática del mercado no hay «tu producto»: el servidor manda la lista vacía.
  if (d.del_producto.length) {
    const lista = crear('div', 'bloque-lista');
    lista.appendChild(crear('h4', '', 'Los códigos que son tu producto'));
    tablaEscueta(lista, d.del_producto.map((x) => [
      `${x.codigo} · ${x.nombre}`, x.expedientes.toLocaleString('es-ES'), false,
      x.expedientes ? () => verCpv(x.codigo, `CPV ${x.codigo} · ${x.nombre}`) : null,
    ]));
    el.appendChild(lista);
    const boton = crear('button', 'boton-sec', 'Afinar los términos de búsqueda');
    boton.addEventListener('click', () => mostrarVista('ajustes'));
    el.appendChild(boton);
  }
  const m = metodo(el);
  nota(m, 'Un expediente tiene varios CPV, así que los recuentos no suman el total y no ' +
          `se pueden repartir en porcentajes. ${d.sin_cpv} expedientes no traen ninguno.`);
  return el;
}

// Una comunidad de los repartos territoriales, a sus expedientes. `bloque` es
// 'comunidades-adjudicadas' o 'comunidades-activas'; lo activo es siempre de hoy.
function verComunidad(bloque, titulo, ccaa) {
  irADesglose({ origen: 'analitica', bloque, clave: ccaa, titulo, elemento: ccaa,
                periodo: bloque === 'comunidades-activas' ? 'a fecha de hoy' : undefined });
}

// Los dos repartos territoriales comparten pintado porque son el mismo gráfico con dos
// preguntas distintas: dónde se ha repartido lo ya cerrado y dónde queda dinero en juego.
function pintarComunidades(d, titulo, pregunta, ancla) {
  const el = bloqueAnalitica(titulo, pregunta, ancla);
  el.classList.add('etiquetas-anchas');
  if (!d.comunidades.length) {
    nota(el, 'No hay ningún expediente con comunidad e importe en este periodo.');
    return el;
  }
  const tope = Math.max(1, ...d.comunidades.map((c) => c.importe));
  for (const c of d.comunidades) {
    el.appendChild(filaBarra(c.ccaa, 100 * c.importe / tope,
                             `${fmtImporteCorto(c.importe)} · ${c.expedientes}`,
                             { pista: pistaVer(c.expedientes),
                               alPulsar: () => verComunidad(ancla, titulo, c.ccaa) }));
  }

  // Cuánto se ha quedado fuera de la escala, a la vista y en una línea: en lo que está vivo
  // son el 96 % del dinero, y callarlo dejaría un gráfico que dice que el mercado está
  // repartido cuando son cuatro plataformas de compra.
  const m = metodo(el);
  if (d.excluidos.length) {
    const n = d.excluidos.length;
    const uno = n === 1;
    const pct = Math.round(100 * d.importe_excluido / d.importe_con_excluidos);
    nota(el, `Fuera de la escala, ${uno ? 'un contrato' : `${n} contratos`} de más de ` +
             `${fmtImporteCorto(d.importe_maximo)}: con ${uno ? 'él' : 'ellos'} el total es ` +
             `${fmtImporteCorto(d.importe_con_excluidos)}, y el ${pct} % del dinero ` +
             `está ${uno ? 'en ese contrato' : `en esos ${n}`}.`);
    tablaEscueta(m, d.excluidos.map((e) => [
      `${e.ccaa} · ${(e.objeto || '(sin objeto)').slice(0, 55)} — su comunidad suma en ` +
      `realidad ${fmtImporteCorto(e.total_de_su_comunidad)}`,
      fmtImporteCorto(e.importe), true, e.id ? () => abrirPanel(e.id) : null,
    ]));
    nota(m, `Se ${uno ? 'aparta' : 'apartan'} de las barras porque no son contratos sino ` +
            'continentes —sistemas dinámicos y acuerdos marco de los que se gana un lote—: ' +
            'en la misma escala, el resto de comunidades pintaría una raya de un píxel. ' +
            `Las barras suman ${fmtImporteCorto(d.importe_en_barras)}.`);
  } else {
    nota(m, `Total repartido: ${fmtImporteCorto(d.importe_con_excluidos)}. Ningún ` +
            `contrato pasa de ${fmtImporteCorto(d.importe_maximo)}, así que no se ha ` +
            'dejado nada fuera de la escala.');
  }
  nota(m, 'Cada barra es el importe y, detrás, el número de expedientes. De cada ' +
          'expediente se toma su mayor importe publicado, no la suma de sus lotes.' +
          (d.sin_comunidad
            ? ` ${d.sin_comunidad.toLocaleString('es-ES')} expedientes no traen comunidad ` +
              '—TED no publica región— y no entran en el reparto.'
            : ''));
  return el;
}

// El hermano por número. Va aparte y no como una opción de `pintarComunidades` porque
// no comparte casi nada: no hay umbral, no hay tabla de apartados y el pie dice otra cosa.
function pintarComunidadesRecuento(d, titulo, pregunta, ancla, bloque) {
  const el = bloqueAnalitica(titulo, pregunta, ancla);
  el.classList.add('etiquetas-anchas');
  if (!d.recuento.length) {
    nota(el, 'No hay ningún expediente con comunidad en este periodo.');
    return el;
  }
  const tope = Math.max(1, ...d.recuento.map((c) => c.expedientes));
  for (const c of d.recuento) {
    el.appendChild(filaBarra(c.ccaa, 100 * c.expedientes / tope,
                             c.expedientes.toLocaleString('es-ES'),
                             { pista: pistaVer(c.expedientes),
                               alPulsar: () => verComunidad(bloque, titulo, c.ccaa) }));
  }
  // Dos tarjetas contiguas con cifras distintas para la misma comunidad parecen un
  // fallo, así que se dice por qué no lo son.
  const m = metodo(el);
  if (d.excluidos.length) {
    const n = d.excluidos.length;
    const aparta = n === 1
      ? 'incluido el contrato que el gráfico de importe aparta'
      : `incluidos los ${n} contratos que el gráfico de importe aparta`;
    nota(m, `Aquí cuentan los ${d.expedientes_contados.toLocaleString('es-ES')} ` +
            `expedientes con comunidad, ${aparta} de su escala: un recuento no lo ` +
            'desequilibra un contrato grande, y dejarlo fuera escondería licitaciones ' +
            'a las que sí se puede ir.');
  }
  nota(m, d.sin_comunidad
    ? `${d.sin_comunidad.toLocaleString('es-ES')} expedientes no traen comunidad —TED no ` +
      'publica región— y no entran en el reparto.'
    : 'Todos los expedientes del periodo traen comunidad.');
  return el;
}

function pintarProcedimiento(d) {
  const el = bloqueAnalitica('Cómo se compra',
    '¿Por qué puerta se entra, y en cuántos casos no se puede ni pujar?', 'procedimiento');
  el.classList.add('etiquetas-anchas');
  const tope = Math.max(1, ...d.procedimientos.map((x) => x.expedientes));
  for (const x of d.procedimientos) {
    el.appendChild(filaBarra(x.procedimiento, 100 * x.expedientes / tope,
                             x.expedientes.toLocaleString('es-ES'),
                             { pista: pistaVer(x.expedientes),
                               alPulsar: () => irADesglose({
                                 origen: 'analitica', bloque: 'procedimiento',
                                 clave: x.procedimiento, titulo: 'Cómo se compra',
                                 elemento: x.procedimiento === 'el resto'
                                   ? 'El resto de procedimientos' : x.procedimiento }) }));
  }
  nota(el, 'En un negociado sin publicidad no se puja: o te han invitado o no existes. Esa ' +
           'barra es trabajo comercial de antes del pliego, no mercado al que presentarse.');
  if (d.sin_dato) {
    const m = metodo(el);
    nota(m, `${d.sin_dato.toLocaleString('es-ES')} expedientes no publican el ` +
            'procedimiento. Los nombres en catalán se cuentan con su equivalente en ' +
            'castellano.');
  }
  return el;
}

function pintarOrganos(d, mercado) {
  const el = bloqueAnalitica('Quién compra',
    '¿Qué compradores repiten, y a quién merece la pena ir a ver?', 'organos');
  const tope = Math.max(1, ...d.organos.map((x) => x.expedientes));
  for (const x of d.organos) {
    el.appendChild(filaBarra(x.organo, 100 * x.expedientes / tope,
                             x.expedientes.toLocaleString('es-ES'),
                             { apilada: true,
                               alPulsar: () => abrirFicha('organismo', x.organo, ambitoAnalitica) }));
  }
  const m = metodo(el);
  nota(m, `${d.distintos.toLocaleString('es-ES')} órganos distintos han publicado algo ` +
          (mercado ? 'de esta temática' : 'que casa con el radar') +
          '; aquí están los que más repiten.');
  // Se advierte en lugar de fusionar: una regla de «nombres parecidos» junta cosas que
  // no son la misma, y aquí el coste de equivocarse lo paga quien coja el teléfono.
  nota(m, 'La fuente publica el órgano que firma, no el organismo, así que una misma ' +
          'agencia puede aparecer varias veces con firmantes distintos.');
  return el;
}

// El dinero por comunidad en un mapa. Los mismos datos que las barras de al lado, sin los
// contratos de más de 50 M€, que no caben en ninguna escala (van contados al pie).
function pintarMapa(d, titulo, pregunta, ancla, bloque) {
  const el = bloqueAnalitica(titulo, pregunta, ancla);
  if (!d.comunidades.length) {
    nota(el, 'Nada con comunidad publicada en este periodo.');
    return el;
  }
  const valores = {};
  for (const c of d.comunidades) {
    valores[c.ccaa] = { valor: c.importe, n: c.expedientes,
                        detalle: `${fmtEntero(c.expedientes)} ${c.expedientes === 1 ? 'expediente' : 'expedientes'}` };
  }
  el.appendChild(mapaBaldosas(valores, { formato: fmtImporteCorto,
    alPulsar: (ccaa) => verComunidad(bloque, titulo, ccaa) }));
  const pie = [];
  if (d.excluidos.length) {
    pie.push(`Fuera del mapa, ${fmtEntero(d.excluidos.length)} ${d.excluidos.length === 1
      ? 'contrato' : 'contratos'} de más de ${fmtImporteCorto(d.importe_maximo)}.`);
  }
  if (d.sin_comunidad) pie.push(`${fmtEntero(d.sin_comunidad)} sin comunidad (TED no la publica).`);
  if (pie.length) nota(el, pie.join(' '));
  return el;
}

function pintarEstacionalidad(d) {
  const el = bloqueAnalitica('Cuándo publica cada uno',
    '¿En qué meses saca sus expedientes cada uno de los que más compran?', 'estacionalidad');
  if (!d.organos.length) {
    nota(el, 'Nada con órgano publicado en este periodo.');
    return el;
  }
  el.appendChild(mapaCalor(d.organos, d.maximo, ambitoAnalitica, (organo, i) => irADesglose({
    origen: 'analitica', bloque: 'estacionalidad', clave: String(i + 1).padStart(2, '0'),
    nombre: organo, titulo: `Cuándo publica · ${organo}`, elemento: MESES_LARGOS[i] })));
  const m = metodo(el);
  nota(m, `Los ${d.organos.length} órganos con más expedientes de ${fmtEntero(d.distintos)}, ` +
          'por el mes de la primera publicación de cada expediente, sumando los años del ' +
          'periodo de arriba. Pulsa un órgano para ver su ficha, o una celda para ver ' +
          'sus expedientes de ese mes, año a año.');
  return el;
}

const SERIES_CUOTA = ['serie-1', 'serie-2', 'serie-3', 'serie-4', 'serie-5'];
// Lo que el servidor entiende por «las que no son ninguna de las cinco» (`desglose.py`).
const OTRAS_EMPRESAS = '*otras*';

function textoVariacion(v, anio) {
  if (v === null || v === undefined) return '';
  if (v === 0) return `= frente a ${anio}`;
  return `${v > 0 ? '↑' : '↓'} ${fmtDecimal(Math.abs(v))} pts`;
}

function pintarCuota(d) {
  const el = bloqueAnalitica('Cuota de mercado',
    '¿Quién se lleva más expedientes cada año, y quién crece y quién se cae?', 'cuota');
  if (!d.suficiente) return insuficiente(el, d.minimo_expedientes, 'adjudicación');
  const fig = crear('div', 'cuota');
  d.anios.forEach((anio, i) => {
    const fila = crear('div', 'cuota-fila');
    fila.appendChild(crear('span', 'anio', anio + (anio === d.anio_en_curso ? '*' : '')));
    const barra = crear('div', 'apilada-barra');
    const partes = [
      ...d.empresas.map((e, k) => ({ nombre: e.empresa, clase: SERIES_CUOTA[k], ...e.por_anio[i] })),
      { nombre: 'Otras empresas', clase: 'serie-gris', otras: true, ...d.otros[i] },
    ];
    for (const parte of partes) {
      if (!parte.expedientes) continue;
      const seg = crear('span', `apilada-seg ${parte.clase}`);
      seg.style.flexGrow = String(parte.expedientes);
      seg.tabIndex = 0;
      hacerPulsable(seg, () => irADesglose({
        origen: 'analitica', bloque: 'cuota', clave: anio,
        nombre: parte.otras ? OTRAS_EMPRESAS : parte.nombre,
        titulo: 'Cuota de mercado', elemento: `${parte.nombre} en ${anio}`,
        periodo: `desde ${d.siempre_desde}` }));
      conTooltip(seg, `${parte.nombre} · ${anio}`, [{
        valor: `${fmtDecimal(parte.cuota)} %`,
        nombre: `${fmtEntero(parte.expedientes)} de ${fmtEntero(d.totales[i].expedientes)}` +
                (parte.importe ? ` · ${fmtImporteCorto(parte.importe)}` : ''),
      }], pistaVer(parte.expedientes));
      barra.appendChild(seg);
    }
    fila.appendChild(barra);
    fig.appendChild(fila);
  });
  el.appendChild(fig);

  // La leyenda lleva la cifra del último año escrita, que es lo que da la lectura: tres de
  // los cinco colores no llegan a 3:1 sobre el blanco y no pueden ser lo único que la dé.
  const ultimo = d.anios.length - 1;
  const anterior = d.anios[ultimo - 1];
  const lista = crear('ul', 'cuota-leyenda');
  d.empresas.forEach((e, k) => {
    const li = crear('li');
    li.appendChild(crear('span', `muestra rect ${SERIES_CUOTA[k]}`));
    const nombre = crear('span', 'apilada-nombre');
    nombre.appendChild(enlaceFicha(e.empresa, 'competidor', e.empresa, ambitoAnalitica));
    li.appendChild(nombre);
    li.appendChild(crear('strong', '', `${fmtDecimal(e.por_anio[ultimo].cuota)} %`));
    li.appendChild(crear('span', 'variacion', textoVariacion(e.variacion, anterior)));
    lista.appendChild(li);
  });
  const li = crear('li');
  li.appendChild(crear('span', 'muestra rect serie-gris'));
  li.appendChild(crear('span', 'apilada-nombre',
    `Otras ${fmtEntero(d.empresas_distintas - d.empresas.length)} empresas`));
  li.appendChild(crear('strong', '', `${fmtDecimal(d.otros[ultimo].cuota)} %`));
  li.appendChild(crear('span', 'variacion', ''));
  lista.appendChild(li);
  el.appendChild(lista);
  nota(el, `Cuota en ${d.anios[ultimo]}${d.anios[ultimo] === d.anio_en_curso ? ' (en curso, *)' : ''}` +
           ` y diferencia en puntos frente a ${anterior}.`);
  const m = metodo(el);
  nota(m, `Expedientes adjudicados con empresa publicada, por el año de la adjudicación (o el ` +
          `de la primera publicación si no se fecha), desde ${d.siempre_desde}. Las cinco son ` +
          'las que más ganan en todos esos años juntos, para que cada una tenga siempre el ' +
          'mismo color. No depende del periodo de arriba: una cuota de tres meses no dice nada.');
  return el;
}

// ¿Se puede desbancar al incumbente? Con las mismas parejas contrato → renovación que las
// fichas (`_sucesiones` en el servidor).
function pintarIncumbentes(d) {
  const el = bloqueAnalitica('¿Se puede desbancar al incumbente?',
    '¿Cuando un contrato se renueva, se lo queda la misma empresa?', 'incumbentes');
  if (!d.renovaciones) {
    nota(el, 'Todavía no hay ninguna renovación identificada en este ámbito y periodo.');
    metodoSucesiones(el);
    return el;
  }
  if (d.suficiente) {
    const pct = Math.round(100 * d.repite / d.renovaciones);
    titular(el, `${pct} %`, `de ${fmtEntero(d.renovaciones)} renovaciones se las quedó el mismo`);
    const verParejas = (clave, elemento) => () => irADesglose({
      origen: 'analitica', bloque: 'incumbentes', clave, unidad: 'renovaciones',
      titulo: '¿Se puede desbancar al incumbente?', elemento });
    el.appendChild(barraApilada([
      { nombre: 'Repite el incumbente', valor: d.repite, clase: 'serie-1',
        pista: pistaVer(d.repite),
        alPulsar: verParejas('repite', 'Las que se quedó el mismo') },
      { nombre: 'Cambia de empresa', valor: d.renovaciones - d.repite, clase: 'serie-gris',
        pista: pistaVer(d.renovaciones - d.repite),
        alPulsar: verParejas('cambia', 'Las que cambiaron de empresa') },
    ]));
  } else {
    nota(el, `Solo hay ${fmtEntero(d.renovaciones)} renovaciones identificadas, ${fmtEntero(d.repite)} ` +
             `con la misma empresa; hacen falta ${d.minimo} para dar un porcentaje.`);
  }
  if (d.incumbentes.length) {
    el.appendChild(crear('h4', '', 'Los incumbentes, y cuántas renovaciones retuvieron'));
    const tope = Math.max(1, ...d.incumbentes.map((x) => x.contratos));
    for (const x of d.incumbentes) {
      el.appendChild(filaBarra(x.empresa, 100 * x.retenidos / tope,
        `${fmtEntero(x.retenidos)} de ${fmtEntero(x.contratos)}`,
        { apilada: true,
          alPulsar: () => abrirFicha('competidor', x.empresa, ambitoAnalitica) }));
    }
  }
  if (d.organos_que_cambian.length) {
    el.appendChild(crear('h4', '', 'Los organismos que más cambian'));
    const tope = Math.max(1, ...d.organos_que_cambian.map((x) => x.renovaciones));
    for (const x of d.organos_que_cambian) {
      el.appendChild(filaBarra(x.organo, 100 * x.cambios / tope,
        `${fmtEntero(x.cambios)} de ${fmtEntero(x.renovaciones)}`,
        { apilada: true,
          alPulsar: () => abrirFicha('organismo', x.organo, ambitoAnalitica) }));
    }
  }
  if (d.en_marcha) {
    nota(el, `${fmtEntero(d.en_marcha)} ${d.en_marcha === 1 ? 'renovación publicada sigue' : 'renovaciones publicadas siguen'} sin adjudicar.`);
  }
  const m = metodoSucesiones(el);
  nota(m, 'El periodo se aplica a la renovación: cuándo se publicó la segunda, que es cuando ' +
          'se decidió si el incumbente seguía.');
  return el;
}

function pintarConsultas(d) {
  const el = bloqueAnalitica('De consulta previa a pliego',
    '¿Cuánto margen da una consulta preliminar de mercado antes de que salga la licitación?',
    'consultas');
  if (d.preparando) {
    nota(el, 'Se está preparando: hace falta un índice nuevo en la base, que se crea en la ' +
             'próxima búsqueda. En cuanto termine, aquí estará.');
    return el;
  }
  if (d.mediana_dias !== null) {
    titular(el, `${d.mediana_dias} días`,
            `de mediana · la mitad entre ${d.p25} y ${d.p75}`);
  }
  if (d.suficiente) {
    el.appendChild(columnasDeTramos(d.tramos, (v) => `${v} d`, 'consultas',
      (i, t) => irADesglose({ origen: 'analitica', bloque: 'consultas', clave: i,
                              unidad: 'consultas', titulo: 'De consulta previa a pliego',
                              elemento: `Pliego ${tituloTramo(t, (v) => `${v} días`)} después`,
                              periodo: 'todo el mercado' })));
  }
  nota(el, `En todo el mercado: ${fmtEntero(d.enlazadas)} de ${fmtEntero(d.consultas)} consultas ` +
           'se han podido enlazar con su licitación. Es un mínimo: muchas cambian de número ' +
           'al licitarse.');
  const m = metodo(el);
  nota(m, 'Se enlaza solo lo seguro: mismo NIF de órgano y mismo número de expediente, sin ' +
          'mayúsculas ni espacios, y la licitación publicada después. Se mide sobre todo el ' +
          'histórico y todo el mercado, porque en un solo nicho apenas hay casos.');

  const titulo = crear('h4', '', d.abiertas_total
    ? `Abiertas en tu ámbito y todavía sin pliego: ${fmtEntero(d.abiertas_total)}`
    : 'Ninguna consulta abierta en tu ámbito sin pliego todavía');
  el.appendChild(titulo);
  if (d.abiertas.length) {
    const lista = crear('div', 'lista');
    for (const it of d.abiertas) lista.appendChild(tarjeta(it));
    el.appendChild(lista);
  } else {
    nota(el, d.del_ambito === 1
      ? 'La única consulta de tu ámbito ya no está abierta o ya tiene licitación.'
      : d.del_ambito
        ? `De las ${fmtEntero(d.del_ambito)} consultas de tu ámbito, ninguna sigue abierta sin licitación.`
        : 'En este ámbito no ha entrado ninguna consulta preliminar.');
  }
  return el;
}

function pintarAdjudicatarios(d) {
  const el = bloqueAnalitica('Quién gana',
    '¿Qué empresas se llevan estos contratos, y contra quién voy a competir?',
    'adjudicatarios');
  if (!d.empresas.length) {
    nota(el, 'No hay ningún expediente adjudicado con empresa publicada en este periodo.');
    return el;
  }
  const tope = Math.max(1, ...d.empresas.map((x) => x.expedientes));
  for (const x of d.empresas) {
    el.appendChild(filaBarra(x.empresa, 100 * x.expedientes / tope,
                             `${x.expedientes.toLocaleString('es-ES')} · ` +
                             fmtImporteCorto(x.importe),
                             { apilada: true,
                               alPulsar: () => abrirFicha('competidor', x.empresa, ambitoAnalitica) }));
  }
  const boton = crear('button', 'boton-sec', 'Ver el ranking completo');
  boton.addEventListener('click', () => {
    // El mismo ámbito en la pestaña, para que la lista empiece por estas empresas.
    ambitoAdjudicatarios = ambitoAnalitica;
    $('adjudicatarios-ambito').value = ambitoAnalitica;
    mostrarVista('adjudicatarios');
  });
  el.appendChild(boton);
  const m = metodo(el);
  nota(m, `${d.distintas.toLocaleString('es-ES')} empresas distintas se han repartido ` +
          `${d.expedientes_adjudicados.toLocaleString('es-ES')} expedientes adjudicados. ` +
          'Cada barra es el número de expedientes y, detrás, su importe. Se cuentan ' +
          'expedientes, no anuncios, se juntan las variantes de la misma razón social y el ' +
          'importe es el mayor publicado de cada expediente.');
  return el;
}

// Los estados de la fuente, juntados en cuatro momentos de la vida de un expediente. El
// color sigue al momento y no al puesto: lo abierto es siempre el azul, aunque sea lo que
// menos haya, y lo cerrado va en gris porque es lo que menos se puede trabajar.
// Los tramos de la barra. El reparto lo hace el servidor (`FASES_CARTERA`), que es el
// mismo que usa el filtro `fase` de la bandeja: aquí solo el nombre y el color.
const MOMENTOS = {
  abiertas: { nombre: 'Publicadas o por salir', clase: 'serie-1' },
  evaluacion: { nombre: 'En evaluación', clase: 'serie-2' },
  adjudicadas: { nombre: 'Adjudicadas o cerradas', clase: 'serie-gris' },
  otras: { nombre: 'Anuladas o sin estado', clase: 'serie-gris-2' },
};

// Lleva a la Bandeja con exactamente las fichas de una cifra de «Qué tengo de verdad
// hoy». Se quitan los demás filtros —texto, comunidad, importe, «ocultar sin plazo»—
// porque si no el número de la lista no sería el que se acaba de pulsar, y el perfil es
// el del ámbito de la Analítica. `solo_casan` deja fuera lo que sigues y ya no casa, que
// el bloque tampoco cuenta.
function irDesdeCartera(etiqueta, params, { vivas = false, orden = null } = {}) {
  kpiActivo = null;
  cierranEnDias = '';
  sinVencidas = '';
  soloNovedades = false;
  $('tab-novedades').classList.remove('activo');
  ponerConPlazo(false);
  $('q').value = '';
  $('estado').value = '';
  $('ccaa').value = '';
  $('importe_min').value = '';
  ponerMasFiltros();
  const perfil = ambitoAnalitica.startsWith('perfil:') ? ambitoAnalitica.slice(7) : '';
  $('perfil').value = [...$('perfil').options].some((o) => o.value === perfil) ? perfil : '';
  $('vivas').checked = vivas;
  if (orden) $('orden').value = orden;
  filtroAnalitica = { etiqueta, params: { solo_casan: '1', ...params } };
  for (const b of $('kpis').querySelectorAll('button.kpi')) b.classList.remove('activo');
  mostrarVista('bandeja');
  cargarLista();
}

function pintarCartera(d) {
  const el = bloqueAnalitica('Qué tengo de verdad hoy',
    '¿Esto es un pipeline o un archivo histórico?', 'cartera');
  const fila = crear('div', 'cifras-fila');
  const corte = fmtDecimal(d.puntuacion_lista_corta);
  // En el orden en que se trabaja: lo que se puede presentar hoy, primero. Los nombres
  // dicen de qué periodo es cada cifra porque «413 coincidencias» se leía como pipeline,
  // y es todo lo que ha casado desde que hay datos, abierto o no.
  const cifras = [
    ['con plazo abierto', 'se puede presentar hoy', d.con_plazo_abierto, 'ojo',
     () => irDesdeCartera('con plazo abierto', {}, { vivas: true })],
    ['coincidencias', 'desde que hay datos, abiertas o no', d.expedientes, '',
     () => irDesdeCartera('todas las coincidencias', {})],
    [`puntúan más de ${corte}`, 'las que mejor encajan', d.lista_corta, '',
     () => irDesdeCartera(`puntúan más de ${corte}`,
       { puntuacion_min: String(d.puntuacion_lista_corta) }, { orden: 'puntuacion' })],
    ['sin plazo abierto', 'cerradas, adjudicadas o vencidas', d.sin_plazo_abierto, '',
     () => irDesdeCartera('sin plazo abierto', { cerradas: '1' })],
  ];
  for (const [etiqueta, pie, valor, clase, alPulsar] of cifras) {
    const c = crear('button', `cifra-cartera ${clase}`.trim());
    c.title = 'Ver estas licitaciones en la Bandeja';
    c.appendChild(crear('span', '', etiqueta));
    c.appendChild(crear('b', '', valor.toLocaleString('es-ES')));
    c.appendChild(crear('span', 'pie', pie));
    c.addEventListener('click', alPulsar);
    fila.appendChild(c);
  }
  el.appendChild(fila);

  el.appendChild(barraApilada(d.fases.map((f) => ({
    nombre: MOMENTOS[f.clave].nombre,
    valor: f.expedientes,
    clase: MOMENTOS[f.clave].clase,
    alPulsar: () => irDesdeCartera(MOMENTOS[f.clave].nombre.toLowerCase(), { fase: f.clave }),
  }))));

  // La frase sale del dato: el día que esto sea un pipeline de verdad, dejará de decir
  // que es un archivo.
  const publicadas = (d.fases.find((f) => f.clave === 'abiertas') || {}).expedientes || 0;
  nota(el, d.es_archivo_historico
    ? `De ${d.expedientes.toLocaleString('es-ES')} coincidencias, ${d.con_plazo_abierto} ` +
      'tienen el plazo abierto: esto es sobre todo un archivo histórico, y su valor está ' +
      'en los otros bloques, no en presentar ofertas hoy.'
    : `${d.con_plazo_abierto} coincidencias tienen el plazo abierto: hay pipeline vivo que ` +
      'trabajar en la bandeja.');
  if (publicadas > d.con_plazo_abierto) {
    nota(el, `«Publicadas o por salir» (${publicadas}) es el estado que publica la fuente: ` +
      `de ellas, solo las que siguen en plazo cuentan como «con plazo abierto». Pulsa ` +
      'cualquier cifra o tramo para ver esas licitaciones en la Bandeja.');
  } else {
    nota(el, 'Pulsa cualquier cifra o tramo para ver esas licitaciones en la Bandeja.');
  }
  const m = metodo(el, 'Ver cada estado');
  if (d.consultas_previas_sin_importe) {
    nota(m, `${d.consultas_previas_sin_importe} son consultas previas al mercado sin ` +
            'importe publicado: son la puerta de entrada antes del pliego, no operaciones.');
  }
  tablaEscueta(m, d.estados.map((e) => [e.estado, e.expedientes.toLocaleString('es-ES'), true]));
  return el;
}

// Lo que se lee primero: las cifras que responden a cada tarjeta, en una fila. Cada una
// lleva a su tarjeta, que es donde está el porqué.
function pintarCompetencia(d) {
  const el = bloqueAnalitica('¿Cuántos compiten?',
    '¿Cuántas empresas se presentan a cada licitación, y gana el más barato o la técnica?',
    'competencia');
  if (!d || !d.suficiente) return insuficiente(el, (d && d.minimo) || 10, 'adjudicación con nº de ofertas');
  titular(el, `${fmtDecimal(d.mediana)} ofertas`,
    `de mediana · la mitad entre ${fmtDecimal(d.p25)} y ${fmtDecimal(d.p75)} · ${d.pct_oferta_unica} % con oferta única`);
  el.appendChild(columnas(d.tramos.map((t) => ({
    etiqueta: t.etiqueta, valor: t.expedientes,
  })), { serie: 'expedientes', etiquetarTodo: true }));
  const filas = [];
  if (d.comparables_precio > 0) {
    const pctTec = Math.round(100 * d.gana_tecnica / d.comparables_precio);
    filas.push(['Gana calidad técnica (no el más barato)',
      `${pctTec} % (${fmtEntero(d.gana_tecnica)} de ${fmtEntero(d.comparables_precio)})`, true]);
  }
  if (d.pyme_sabidas > 0) {
    const pctPyme = Math.round(100 * d.pyme_ganadas / d.pyme_sabidas);
    filas.push(['Adjudicaciones a PYMEs',
      `${pctPyme} % (${fmtEntero(d.pyme_ganadas)} de ${fmtEntero(d.pyme_sabidas)})`, true]);
  }
  if (d.peso_precio_mediano !== null && d.peso_precio_mediano !== undefined) {
    filas.push(['Peso mediano del precio en pliegos',
      `${fmtDecimal(d.peso_precio_mediano)} % (${fmtEntero(d.solo_precio)} de ${fmtEntero(d.criterios_sabidos)} son 100 % precio)`, true]);
  }
  if (filas.length) tablaEscueta(el, filas);
  const m = metodo(el);
  nota(m, `Sobre ${fmtEntero(d.expedientes)} expedientes de PLACSP que publican el número de ofertas ` +
          'recibidas. Se compara la oferta ganadora contra la oferta más baja recibida cuando hubo ' +
          'al menos dos licitadores.');
  return el;
}

function pintarNivelesAdmin(d) {
  const el = bloqueAnalitica('¿Qué administración compra?',
    '¿Son ministerios del Estado, comunidades autónomas, ayuntamientos o universidades?',
    'niveles-admin');
  if (!d || !d.con_nivel) {
    nota(el, 'Todavía no hay expedientes con el nivel de administración identificado.');
    return el;
  }
  const tope = Math.max(1, ...d.niveles.map((x) => x.expedientes));
  for (const x of d.niveles) {
    const pct = Math.round(100 * x.expedientes / d.con_nivel);
    el.appendChild(filaBarra(x.nivel, 100 * x.expedientes / tope,
      `${fmtEntero(x.expedientes)} (${pct} %)`, { apilada: true }));
  }
  const m = metodo(el);
  nota(m, `${fmtEntero(d.con_nivel)} expedientes clasificados según el tipo de poder adjudicador ` +
          'y la jerarquía del órgano en PLACSP' +
          (d.sin_nivel ? ` (${fmtEntero(d.sin_nivel)} sin clasificar).` : '.'));
  return el;
}

function pintarCifrasClave(d) {
  const fila = crear('div', 'cifras-clave');
  // El salto es directo y no suave: medido, el desplazamiento suave de `.cuerpo` no avanza
  // en el WebKit de la app y el clic parecía no hacer nada. A cambio, la tarjeta de destino
  // se ilumina un momento, que es lo que dice adónde se ha llegado.
  const ir = (ancla) => () => {
    const destino = $(`bloque-${ancla}`);
    if (!destino) return;
    const cuerpo = $('cuerpo');
    const salto = destino.getBoundingClientRect().top - cuerpo.getBoundingClientRect().top;
    cuerpo.scrollTop += salto - 16;
    destino.classList.remove('destacado');
    void destino.offsetWidth;  // para que la animación vuelva a empezar si se repite el clic
    destino.classList.add('destacado');
  };
  const cifras = [
    ['Expedientes', d.generado_para.expedientes.toLocaleString('es-ES'),
     `${d.generado_para.anuncios.toLocaleString('es-ES')} anuncios`, 'calendario'],
    ['Importe mediano', fmtImporteCorto(d.importes.mediana),
     `la mitad entre ${fmtImporteCorto(d.importes.p25)} y ${fmtImporteCorto(d.importes.p75)}`,
     'importes'],
    d.baja.suficiente && ['Baja mediana', `${fmtDecimal(d.baja.mediana)} %`,
     'sobre el presupuesto', 'baja'],
    d.plazo.suficiente && ['Plazo para presentar', `${d.plazo.mediana_dias} días`,
     'de mediana', 'plazo'],
    d.ciclo.suficiente && ['Hasta adjudicar', `${d.ciclo.mediana_dias} días`,
     'desde la publicación', 'ciclo'],
    ['Vencen pronto', d.renovaciones.expedientes.toLocaleString('es-ES'),
     `en ${d.renovaciones.meses} meses`, 'renovaciones'],
  ].filter(Boolean);
  const comparado = comparacionCifras(d);
  for (const [etiqueta, valor, pie, ancla] of cifras) {
    const b = crear('button', 'cifra-clave');
    b.appendChild(crear('span', 't', etiqueta));
    b.appendChild(crear('span', 'n', valor));
    b.appendChild(crear('span', 's', pie));
    if (comparado[ancla]) b.appendChild(crear('span', 'comparado', comparado[ancla]));
    b.addEventListener('click', ir(ancla));
    fila.appendChild(b);
  }
  return fila;
}

// «Lo que va de año» frente a las mismas fechas del año anterior. El recuento, en tanto por
// ciento; las medianas, con la cifra de entonces al lado, porque «la baja sube un 7 %» no se
// entiende y «en 2025 era del 15,0 %» sí. En color de texto: subir no siempre es bueno.
function comparacionCifras(d) {
  const c = d.comparacion;
  if (!c) return {};
  const antes = `en ${c.anio}, mismas fechas`;
  const salida = {};
  if (c.expedientes) {
    const cambio = Math.round(100 * (d.generado_para.expedientes - c.expedientes) / c.expedientes);
    salida.calendario = cambio === 0 ? `= que ${c.anio} (${fmtEntero(c.expedientes)})`
      : `${cambio > 0 ? '↑' : '↓'} ${Math.abs(cambio)} % frente a ${c.anio} (${fmtEntero(c.expedientes)})`;
  }
  if (c.importe_mediano) salida.importes = `${antes}: ${fmtImporteCorto(c.importe_mediano)}`;
  if (c.baja_mediana !== null && d.baja.suficiente) {
    salida.baja = `${antes}: ${fmtDecimal(c.baja_mediana)} %`;
  }
  if (c.plazo_mediano !== null && d.plazo.suficiente) {
    salida.plazo = `${antes}: ${c.plazo_mediano} días`;
  }
  if (c.ciclo_mediano !== null && d.ciclo.suficiente) {
    salida.ciclo = `${antes}: ${c.ciclo_mediano} días`;
  }
  return salida;
}

// Mientras llega el rango nuevo se deja el anterior a la vista, apagado, en lugar de
// vaciar la pestaña: así no salta nada de sitio y se ve qué es lo que va a cambiar.
let pasadaAnalitica = 0;

async function cargarAnalitica() {
  const pasada = ++pasadaAnalitica;
  const rango = rangosAnalitica().find((r) => r.clave === rangoAnalitica);
  const ambito = ambitoAnalitica;
  const cont = $('analitica');
  const habia = cont.querySelector('.bloque') !== null;
  const carga = habia ? null : empezarCarga('analitica', esMercado(ambito)
    ? 'Calculando sobre el histórico… la primera vez que se mira una temática tarda unos segundos'
    : 'Calculando sobre el histórico…');
  if (habia) cont.classList.add('recargando');

  $('analitica-rango').innerHTML = rangosAnalitica().map((r) =>
    `<button class="ventana ${r.clave === rangoAnalitica ? 'activa' : ''}"
             data-rango="${r.clave}"><div class="t"></div></button>`).join('');
  [...$('analitica-rango').querySelectorAll('.ventana')].forEach((b, i) => {
    b.querySelector('.t').textContent = rangosAnalitica()[i].etiqueta;
    b.addEventListener('click', () => {
      rangoAnalitica = b.dataset.rango;
      cargarAnalitica();
    });
  });

  let d;
  try {
    const p = ponerAmbito(new URLSearchParams({ desde: rango.desde }), ambito);
    d = await (await fetch('/api/analitica?' + p)).json();
  } catch {
    d = { error: 'No se pudo cargar la analítica.' };
  }
  // Si mientras tanto se ha pedido otro rango, esta respuesta ya no es la que se mira.
  if (pasada !== pasadaAnalitica) return;
  if (carga && !carga.terminar()) return;
  cont.classList.remove('recargando');
  cont.textContent = '';
  tooltip().hidden = true;
  $('analitica-resumen').textContent = '';

  if (d.error) {
    cont.appendChild(crear('p', 'vacio', d.error));
    return;
  }
  const g = d.generado_para;
  if (!g.expedientes) {
    cont.innerHTML = g.mercado
      ? `<p class="vacio">Nada de esta temática en este periodo. Si acabas de actualizar,
         las temáticas se calculan en la próxima búsqueda.</p>`
      : `<p class="vacio">Sin coincidencias en este periodo.
         Para tener histórico: <code>python3 radar.py ingest --primera-carga</code></p>`;
    return;
  }

  $('analitica-resumen').innerHTML =
    `<strong>${g.expedientes.toLocaleString('es-ES')}</strong> expedientes ` +
    `(<span id="an-anuncios"></span> anuncios) desde <span id="an-desde"></span>` +
    `<span id="an-perfil"></span>.`;
  $('an-anuncios').textContent = g.anuncios.toLocaleString('es-ES');
  $('an-desde').textContent = g.desde || 'el principio';
  // Los perfiles no suman: un 9,5 % de los expedientes casa con dos o más, así que si
  // alguien suma los filtros le sale más que el total.
  $('an-perfil').textContent = g.mercado
    ? ` · temática «${g.ambito}»: todo el mercado, case o no con tus perfiles`
    : g.perfil
      ? ` · perfil «${g.perfil}» (algunos cuentan también en otros perfiles)`
      : '';

  cont.appendChild(pintarCifrasClave(d));

  // Las filas se escriben aquí y no las decide el CSS porque el emparejado no es
  // estético: cada fila junta dos bloques que se leen del mismo tirón, y el orden es el
  // de la venta —cuándo sale, cuánto vale, a qué precio, cuánto tiempo hay, dónde está,
  // quién compra, cómo— y no el del cálculo. El calendario va solo y a lo ancho: son doce
  // meses y dos series, y en media tarjeta las columnas se quedaban en palitos.
  const filas = [
    [pintarCalendario(d.calendario)],
    [pintarImportes(d.importes), pintarBaja(d.baja)],
    [pintarPlazo(d.plazo), pintarCiclo(d.ciclo)],
    // Dinero a la izquierda y número a la derecha de la MISMA pregunta: el orden de las
    // dos listas casi nunca coincide —Cataluña es 3.ª en euros y 2.ª en operaciones, País
    // Vasco 10.ª y 6.ª— y ese desajuste es justo lo que hay que poder ver de un vistazo.
    [pintarMapa(d.comunidades.adjudicadas, 'Mapa del dinero adjudicado',
                '¿En qué comunidades se ha adjudicado el dinero?', 'mapa-adjudicado',
                'comunidades-adjudicadas'),
     pintarMapa(d.comunidades.activas, 'Mapa del dinero en juego',
                '¿Dónde queda dinero con el plazo todavía abierto?', 'mapa-activo',
                'comunidades-activas')],
    [pintarComunidades(d.comunidades.adjudicadas,
                       'Comunidades por importe adjudicado',
                       '¿Dónde se ha repartido el dinero que ya está adjudicado?',
                       'comunidades-adjudicadas'),
     pintarComunidadesRecuento(d.comunidades.adjudicadas,
                       'Comunidades por número de adjudicaciones',
                       '¿Dónde se cierran más operaciones, cuesten lo que cuesten?',
                       undefined, 'comunidades-adjudicadas')],
    [pintarComunidades(d.comunidades.activas,
                       'Comunidades por importe en juego',
                       '¿Dónde queda dinero en juego, con el plazo todavía abierto?',
                       'comunidades-activas'),
     pintarComunidadesRecuento(d.comunidades.activas,
                       'Comunidades por licitaciones abiertas',
                       '¿Dónde hay más pliegos abiertos ahora mismo?',
                       undefined, 'comunidades-activas')],
    // Quién compra y quién gana, juntos: son las dos llamadas que salen de esta pestaña.
    [pintarOrganos(d.organos, g.mercado), pintarAdjudicatarios(d.adjudicatarios)],
    // Los dos a lo ancho: doce meses por diez órganos, y tres años de seis empresas.
    [pintarEstacionalidad(d.estacionalidad)],
    [pintarCuota(d.cuota)],
    [pintarCpv(d.cpv), pintarProcedimiento(d.procedimiento)],
    [pintarConsultas(d.consultas), pintarIncumbentes(d.incumbentes)],
    ...(d.competencia || d.niveles_admin
      ? [[pintarCompetencia(d.competencia), pintarNivelesAdmin(d.niveles_admin)]]
      : []),
    // La cartera, con tu triaje y tus puntuaciones, solo existe para tus perfiles: con
    // una temática el servidor la manda vacía y las renovaciones se quedan solas.
    d.cartera ? [pintarRenovaciones(d.renovaciones, g.mercado), pintarCartera(d.cartera)]
              : [pintarRenovaciones(d.renovaciones, g.mercado)],
  ];
  for (const fila of filas) {
    const caja = crear('div', 'pareja');
    fila.forEach((b) => caja.appendChild(b));
    cont.appendChild(caja);
  }
}
