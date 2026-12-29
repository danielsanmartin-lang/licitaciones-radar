'use strict';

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

let vistaActual = 'hoy';

// El orden de la barra lateral, que es también el de los atajos ⌘1…⌘9 (las nueve primeras).
const VISTAS = ['hoy', 'bandeja', 'resumen', 'otras', 'sda', 'siguiendo', 'vencimientos',
                'adjudicatarios', 'organismos', 'analitica', 'ajustes', 'cobertura', 'versiones'];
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
  // En línea y no un `<button>`, que hace caja propia: con un nombre de dos renglones, lo
  // que va detrás («· Madrid») se quedaba solo en el tercero.
  const b = crear('span', 'enlace-ficha', texto);
  b.title = tipo === 'organismo' ? 'Ver la ficha del organismo' : 'Ver la ficha de la empresa';
  b.tabIndex = 0;
  b.setAttribute('role', 'button');
  const abrir = (e) => {
    e.stopPropagation();
    abrirFicha(tipo, nombre, ambito);
  };
  b.addEventListener('click', abrir);
  b.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    abrir(e);
  });
  return b;
}

// Un expediente por lotes trae a todas sus ganadoras en el mismo campo, unidas con « · »
// o «||» (como `empresas_en` en el servidor). Enlazado entero abría la ficha de una
// «empresa» que no existe; aquí cada una lleva a la suya.
const SEPARADORES_EMPRESAS = /\s*(?:\|\||\s·\s)\s*/;

function empresasEn(texto) {
  return (texto || '').split(SEPARADORES_EMPRESAS).map((p) => p.trim()).filter(Boolean);
}

function enlacesEmpresas(texto, ambito = '') {
  const frag = document.createDocumentFragment();
  empresasEn(texto).forEach((nombre, i) => {
    if (i > 0) frag.appendChild(document.createTextNode(' · '));
    frag.appendChild(enlaceFicha(nombre, 'competidor', nombre, ambito));
  });
  return frag;
}

// La cabecera de la vista sale de su propia sección: `data-titulo`, `data-icono`,
// `data-tono` y el párrafo `.intro`. Es marcado estático de `index.html`, nunca texto de un
// pliego, y por eso puede ir por `innerHTML` (lleva algún `<strong>`).
function actualizarAccionesVista(vista) {
  const caja = $('vista-acciones');
  if (!caja) return;
  for (const el of caja.querySelectorAll('[data-en-vista]')) {
    el.hidden = el.dataset.enVista !== vista;
  }
}

function pintarCabecera(vista) {
  const sec = $('vista-' + vista);
  $('vista-titulo').textContent = sec.dataset.titulo || '';
  const intro = sec.querySelector(':scope > .intro');
  $('vista-sub').innerHTML = intro ? intro.innerHTML : '';
  $('vista-icono').className = `vista-icono tono-${sec.dataset.tono || 'acento'}`;
  $('vista-icono-uso').setAttribute('href', '#' + (sec.dataset.icono || 'ico-bandeja'));
  actualizarAccionesVista(vista);
  const cab = document.querySelector('.vista-cabecera');
  if (cab) cab.classList.remove('con-scroll');
  document.title = vista === 'hoy' ? 'Radar de Licitaciones'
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
    hoy: cargarHoy,
    resumen: cargarResumenVista,
    otras: cargarOtras,
    sda: cargarSda,
    siguiendo: cargarSiguiendo,
    vencimientos: cargarVencimientos,
    adjudicatarios: () => {
      cargarFavoritos();
      cargarPartners();
      return cargarAdjudicatarios();
    },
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

function pintarLotesPanel(lotes) {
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
    const prefijo = l.lote ? `Lote ${l.lote}` : 'Lote';
    cab.appendChild(crear('strong', 'lote-titulo',
      l.nombre ? `${prefijo} · ${l.nombre}` : prefijo));
    if (l.encaja) cab.appendChild(pildora('Encaja', { clase: 'lote-ok' }));
    if (l.importe !== null && l.importe !== undefined) {
      cab.appendChild(crear('span', 'lote-imp', fmtImporte(l.importe)));
    }
    item.appendChild(cab);
    if (l.descripcion && l.descripcion !== l.nombre) {
      item.appendChild(crear('p', 'lote-desc', l.descripcion));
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
      if (l.partner) detalles.push(`${l.partner} es partner`);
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
    // El presupuesto base manda, y debajo la otra cifra publicada con su nombre (ver
    // `consultas.anotar_presupuesto`). Sin presupuesto base, lo que haya: «de licitación» y
    // no «Importe» a secas porque unas líneas más abajo, al lado de «Importe adjudicado»,
    // se leían como dos versiones de la misma cifra. Si la fuente solo publica la
    // adjudicación, `importe_referencia` es esa misma cifra y aquí no se repite; sin
    // ninguna, «sin importe», como siempre.
    ['Presupuesto base', d.presupuesto_base ? fmtImporte(d.presupuesto_base) : ''],
    ...(d.otro_importe ? [[d.otro_importe.etiqueta, fmtImporte(d.otro_importe.valor)]] : []),
    ['Importe de licitación', !d.presupuesto_base
      && (d.valor_estimado || d.importe_sin_iva || !d.importe_adjudicacion)
      ? fmtImporte(d.importe_referencia) : ''],
    // Sin fecha, fuera: `fmtFecha` devuelve «—» y el filtro de abajo no lo quitaba, así
    // que un contrato adjudicado enseñaba «Fin de plazo —».
    [!d.sda ? 'Fin de plazo' : d.dias_restantes < 0 ? 'Admitía adhesiones hasta'
      : 'Admite adhesiones hasta',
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

  // Tira compacta de resumen ejecutivo arriba de la ficha: importe, plazo/estado y señal
  // competitiva (criterios o nº de ofertas).
  const impResumen = d.importe_adjudicacion
    ? ['Adjudicado', fmtImporte(d.importe_adjudicacion)]
    : [d.presupuesto_base ? 'Presupuesto base' : 'Importe', fmtImporte(d.importe_referencia)];
  let plazoResumen = ['Estado', d.estado || '—'];
  if (d.sda && d.dias_restantes !== null && d.dias_restantes !== undefined && d.dias_restantes >= 0) {
    plazoResumen = ['Adhesiones SDA', fmtFecha(d.fecha_limite_presentacion)];
  } else if (d.fecha_limite_presentacion) {
    const dr = d.dias_restantes;
    const suf = dr === null || dr === undefined ? ''
      : dr < 0 ? ' (vencido)' : dr === 0 ? ' (hoy)' : ` (${dr} d)`;
    plazoResumen = ['Plazo', fmtFecha(d.fecha_limite_presentacion) + suf];
  } else if (d.fecha_fin_prevista || d.fecha_fin_estimada) {
    plazoResumen = ['Fin contrato', fmtFecha(d.fecha_fin_prevista || d.fecha_fin_estimada)];
  }
  const senalResumen = d.num_ofertas > 0
    ? ['Ofertas', d.num_ofertas === 1 ? '1 oferta' : `${d.num_ofertas} ofertas`]
    : critRes ? ['Criterios', critRes.texto] : null;
  const kpisPanel = [impResumen, plazoResumen, senalResumen].filter(Boolean);

  const cont = $('panel-contenido');
  cont.dataset.id = id;
  cont.innerHTML = `
    <div class="panel-cabecera">
      <h2></h2>
      <div class="panel-copiar">
        <button class="boton-sec" id="p-copiar" title="Copia la ficha con formato, para pegarla en Slack o en un correo">
          <svg class="ico" aria-hidden="true"><use href="#ico-copiar"/></svg>Copiar ficha</button>
        <span id="p-copiado" class="guardado"></span>
      </div>
      <div class="acciones" id="p-acciones"></div>
    </div>
    <div class="panel-resumen" id="p-resumen"></div>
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
    <div id="p-partners" hidden><h4>Partners que ya trabajan aquí</h4></div>
    <div id="p-bajas" hidden>
      <h4 class="con-ayuda" title="${AYUDA_BAJA}">Bajas de este organismo</h4>
      <ul class="bajas-lineas"></ul>
    </div>
    <div id="p-oferta" class="oferta" hidden></div>
    <h4>Notas</h4>
    <textarea id="p-notas" placeholder="Notas: con quién hablar, qué preguntar, decisión tomada…"></textarea>
    <div><button class="boton-sec" id="p-guardar">Guardar notas</button><span id="p-ok" class="guardado"></span></div>
    <h4>Enlaces y documentos</h4>
    <div class="enlaces" id="p-enlaces"></div>
    <h4>Historial</h4>
    <ul class="hist" id="p-hist"></ul>`;

  const resPanel = $('p-resumen');
  for (const [t, v] of kpisPanel) {
    const kpi = crear('div', 'panel-kpi');
    kpi.appendChild(crear('span', 'panel-kpi-t', t));
    kpi.appendChild(crear('strong', 'panel-kpi-v', v));
    resPanel.appendChild(kpi);
  }

  cont.querySelector('h2').textContent = d.objeto || '(sin objeto)';
  const ambitoFicha = d.perfil || !TEMAS.toda_la_it ? '' : 'categoria:' + TEMAS.toda_la_it.clave;
  for (const [k, v] of campos) {
    const dd = cont.querySelector(`dd[data-c="${k}"]`);
    // El órgano y el adjudicatario llevan a su ficha. Con tus perfiles si la licitación
    // casa con alguno; si no —viene de «Otras»—, con toda la IT, que es donde la ficha
    // tiene algo que contar. Desde la ficha se puede cambiar.
    if (k === 'Órgano') dd.appendChild(enlaceFicha(v, 'organismo', v, ambitoFicha));
    else if (k === 'Adjudicatario') {
      dd.appendChild(enlacesEmpresas(v, ambitoFicha));
      if (d.partner) dd.appendChild(pildoraPartner(d.partner));
    }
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
    if (ok) avisarToast('Ficha copiada al portapapeles');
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
    p.textContent = d.descripcion;
    $('p-motivo').after(p);
  }
  const cerrada = explicacionLlegoCerrada(d);
  if (cerrada) {
    $('p-sin-plazo').hidden = false;
    $('p-sin-plazo').querySelector('.motivo').textContent =
      `${cerrada.etiqueta}. ${cerrada.largo}`;
  }

  pintarLotesPanel(d.lotes_detalle);
  pintarCriteriosPanel(d.criterios);
  pintarBajasPanel(d.bajas);
  pintarPartnersPanel(d);
  const loteEncaja = textoLotesEncajan(d);
  if (loteEncaja) $('p-motivo').before(crear('p', 'lote-encaja', loteEncaja));
  pintarEnlacesConsulta(d);
  pintarOferta(d);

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
      if (vistaActual === 'sda') cargarSda();
      if (vistaActual === 'hoy') cargarHoy();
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
  const docs = documentosUnicos(d);
  if (docs.length) {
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

// --- Tu oferta ----------------------------------------------------------------
//
// En lo que has presentado: por cuánto, con quién y en qué quedó. Quién ganó y a qué precio
// sale de la adjudicación, y si dices con quién fuiste, el resultado también; se puede
// corregir a mano. Lo guarda `consultas.fijar_oferta`, por expediente.

const RESULTADOS_OFERTA = [
  ['ganada', 'Ganada', 'ico-trofeo'],
  ['perdida', 'Perdida', 'ico-cruz'],
  ['desierta', 'Desierta o anulada', 'ico-punto'],
];

function textoOferta(o) {
  const g = o.ganadores;
  const frases = [];
  if (!g.length) {
    frases.push(o.resultado === 'desierta'
      ? 'No se la llevó nadie: quedó desierta o la anularon.'
      : 'Todavía no se ha publicado quién la gana. Al abrir la aplicación te avisará cuando salga.');
  } else if (g.length > 1) {
    frases.push('Se repartió entre varias: ' + g.map((x) =>
      nombreEmpresa(x.adjudicatario) + (x.importe ? ` (${fmtImporte(x.importe)})` : '')).join(', ') + '.');
  } else {
    frases.push(`Ganó ${nombreEmpresa(g[0].adjudicatario)}`
      + (g[0].importe ? ` por ${fmtImporte(g[0].importe)}` : '')
      + (g[0].fecha ? `, el ${fmtFecha(g[0].fecha)}` : '') + '.');
    if (o.importe && g[0].importe && o.resultado !== 'ganada') {
      const dif = o.importe - g[0].importe;
      const pct = (Math.abs(dif) / g[0].importe * 100).toLocaleString('es-ES',
        { maximumFractionDigits: 1 });
      frases.push(Math.abs(dif) < 1 ? 'Ofertaste lo mismo.'
        : `Ofertaste ${fmtImporte(Math.abs(dif))} ${dif > 0 ? 'más' : 'menos'} (un ${pct} %).`);
    }
  }
  if (g.length && !o.resultado) {
    frases.push('¿La ganaste? Márcalo abajo, o di con quién fuiste y saldrá solo.');
  } else if (g.length && !o.decidido) {
    frases.push(`Se da por ${o.resultado} porque ${o.con_quien} ${o.resultado === 'ganada'
      ? 'está' : 'no está'} entre quienes la ganaron; si no es así, cámbialo.`);
  }
  return frases.join(' ');
}

function pintarOferta(d) {
  const caja = $('p-oferta');
  if (!d.oferta) return;
  caja.hidden = false;
  caja.appendChild(crear('h4', '', 'Tu oferta'));

  const campos = crear('div', 'oferta-campos');
  const campo = (texto, atributos) => {
    const etiqueta = crear('label', '', texto);
    const entrada = document.createElement('input');
    Object.assign(entrada, { type: 'text', autocomplete: 'off', ...atributos });
    etiqueta.appendChild(entrada);
    campos.appendChild(etiqueta);
    return entrada;
  };
  const importe = campo('Importe, sin IVA', { inputMode: 'decimal', placeholder: '135.000 €' });
  const quien = campo('Con quién fuiste', { placeholder: 'Partner, o vacío si ibas solo' });
  const lista = document.createElement('datalist');
  lista.id = 'oferta-partners';
  for (const nombre of d.partners || []) lista.appendChild(new Option(nombre, nombre));
  quien.setAttribute('list', lista.id);
  campos.appendChild(lista);

  const botones = crear('div', 'acciones');
  const texto = crear('p', 'pista');
  texto.setAttribute('role', 'status');
  caja.append(campos, texto, botones);

  let oferta = d.oferta;
  const pintar = () => {
    importe.value = oferta.importe ? oferta.importe.toLocaleString('es-ES',
      { minimumFractionDigits: Number.isInteger(oferta.importe) ? 0 : 2,
        maximumFractionDigits: 2 }) + ' €' : '';
    quien.value = oferta.con_quien || '';
    texto.textContent = textoOferta(oferta);
    for (const b of botones.children) {
      const suyo = b.dataset.r === oferta.resultado;
      b.classList.toggle('activo', suyo);
      b.setAttribute('aria-pressed', suyo);
    }
  };
  const mandar = async (cambios) => {
    let r, resp;
    try {
      r = await fetch('/api/oferta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licitacion_id: d.id, ...cambios }),
      });
      resp = await r.json();
    } catch {
      resp = { error: 'No hay conexión con el radar.' };
    }
    if (r && r.ok && resp.ok) {
      oferta = resp.oferta;
      if (vistaActual === 'siguiendo') cargarSiguiendo();
    } else {
      avisarLote(`No se ha guardado: ${resp.error || 'el radar no ha respondido'}`, false);
    }
    pintar();
  };
  for (const [valor, nombre, ico] of RESULTADOS_OFERTA) {
    const b = crear('button', 'boton-sec');
    b.dataset.r = valor;
    b.append(icono(ico), nombre);
    // Volver a pulsar el que se marcó a mano lo quita, y vuelve a salir de la adjudicación.
    b.addEventListener('click', () => mandar({
      resultado: oferta.decidido && oferta.resultado === valor ? '' : valor }));
    botones.appendChild(b);
  }
  importe.addEventListener('change', () => mandar({ importe: importe.value }));
  quien.addEventListener('change', () => mandar({ con_quien: quien.value }));
  for (const entrada of [importe, quien]) {
    // Escape cierra la ficha: soltar antes el campo es lo que guarda lo escrito.
    entrada.addEventListener('keydown', (e) => { if (e.key === 'Escape') entrada.blur(); });
  }
  pintar();
}

// --- Documentos sin repetir ---------------------------------------------------
//
// PLACSP publica cada documento dos veces: como adjunto del pliego, con su extensión
// («PPT FC FAMP 2026.pdf», GetDocumentByIdServlet), y como documento publicado, sin ella
// («PPT FC FAMP 2026», docAccCmpnt). En el acuerdo marco de la FAMP eran 37 enlaces para
// 25 documentos. Se reconocen por el nombre sin extensión ni mayúsculas y se queda el
// primero; sin nombre, por la dirección.
function documentosUnicos(d) {
  const docs = Array.isArray(d.documentos) ? d.documentos : [];
  const vistos = new Set();
  const salida = [];
  for (const doc of docs) {
    if (!doc || !doc.url) continue;
    const nombre = (doc.nombre || '').trim().toLowerCase()
      .replace(/\.(pdf|docx?|xlsx?|odt|ods|zip|rtf|txt)$/i, '').replace(/\s+/g, ' ');
    const clave = nombre || doc.url;
    if (vistos.has(clave) || vistos.has(doc.url)) continue;
    vistos.add(clave);
    vistos.add(doc.url);
    salida.push(doc);
  }
  return salida;
}

// --- Copiar la ficha ---------------------------------------------------------
//
// Para pegar una licitación en Slack o en un correo con un clic: el título, los mismos
// campos que enseña la ficha, la descripción y, debajo, lo que la ficha cuenta en sus
// apartados —el detalle de los criterios de adjudicación, los lotes, la consulta previa
// enlazada y las bajas del organismo—, más los enlaces. La ficha fue creciendo y la copia
// se había quedado en los campos de arriba: quien la recibía no veía cómo se puntúa.
// Sin «Por qué ha entrado», el triaje, las notas ni el historial: eso es trabajo interno,
// no información del pliego. Va en HTML —Slack lo pega con negritas, viñetas y enlaces— y
// en texto plano para donde no se admita formato.

const LARGO_DESCRIPCION_COPIADA = 400;
const LARGO_DESCRIPCION_LOTE_COPIADA = 160;
// Un acuerdo marco con sesenta lotes no cabe en un mensaje: los primeros y cuántos faltan.
const MAXIMO_LOTES_COPIADOS = 15;
// Ni sus treinta anexos: los pliegos primero, y el resto, en la ficha oficial.
const MAXIMO_DOCUMENTOS_COPIADOS = 8;
const RE_PLIEGO = /^(pcap|ppt|pliego)|pliego|prescripciones|cl[aá]usulas/i;

function escaparHTML(texto) {
  return String(texto).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function recortar(texto, largo) {
  const t = (texto || '').replace(/\s+/g, ' ').trim();
  return t.length > largo ? t.slice(0, largo).replace(/\s+\S*$/, '') + '…' : t;
}

// Los apartados de la ficha, en líneas de texto: [título, [líneas]].
function seccionesParaCopiar(d) {
  const secciones = [];

  const criterios = (d.criterios || []).map((c) => {
    const tipo = c.tipo === 'SUBJ' ? 'Juicio de valor' : c.es_precio ? 'Precio' : 'Automático';
    const peso = c.peso !== null && c.peso !== undefined ? ` · ${fmtDecimal(c.peso, 1)} pts` : '';
    // Muchos órganos repiten el nombre del criterio al principio de su explicación
    // («Metodología» y «Metodología conforme al epígrafe 5»): entonces, solo la explicación.
    const desc = recortar(c.descripcion, LARGO_DESCRIPCION_COPIADA);
    const nota = recortar(c.nota, LARGO_DESCRIPCION_COPIADA);
    const repite = desc && nota && nota.toLowerCase().startsWith(desc.toLowerCase());
    const texto = repite ? nota : [desc || '(sin descripción)', nota && `(${nota})`]
      .filter(Boolean).join(' ');
    return `${tipo}${peso} · ${texto}`;
  });
  if (criterios.length) secciones.push(['Criterios de adjudicación', criterios]);

  const lotes = d.lotes_detalle || [];
  if (lotes.length) {
    const lineas = lotes.slice(0, MAXIMO_LOTES_COPIADOS).map((l) => {
      const prefijo = l.lote ? `Lote ${l.lote}` : 'Lote';
      const partes = [l.nombre ? `${prefijo} · ${recortar(l.nombre, LARGO_DESCRIPCION_LOTE_COPIADA)}` : prefijo];
      if (l.importe !== null && l.importe !== undefined) partes.push(fmtImporte(l.importe));
      if (l.descripcion && l.descripcion !== l.nombre) {
        partes.push(recortar(l.descripcion, LARGO_DESCRIPCION_LOTE_COPIADA));
      }
      if (l.adjudicatario) {
        let adj = `ganó ${l.adjudicatario}`;
        if (l.importe_adjudicacion !== null && l.importe_adjudicacion !== undefined) {
          adj += ` por ${fmtImporte(l.importe_adjudicacion)}`;
        }
        partes.push(adj);
      }
      if (l.num_ofertas > 0) partes.push(l.num_ofertas === 1 ? '1 oferta' : `${l.num_ofertas} ofertas`);
      return (l.encaja ? '[encaja] ' : '') + partes.join(' · ');
    });
    if (lotes.length > MAXIMO_LOTES_COPIADOS) {
      lineas.push(`… y ${lotes.length - MAXIMO_LOTES_COPIADOS} lotes más en la ficha oficial`);
    }
    secciones.push([`Lotes (${lotes.length})`, lineas]);
  }

  // Los enlaces que se han descartado a mano no son de esta licitación: fuera.
  if (d.licitaciones_de_la_consulta && !d.licitaciones_de_la_consulta.preparando) {
    const lineas = (d.licitaciones_de_la_consulta.candidatas || [])
      .filter((c) => c.decision !== 'no')
      .map((c) => [c.objeto || '(sin objeto)',
                   c.publicada && `publicada ${fmtFecha(c.publicada)}`,
                   c.importe && fmtImporte(c.importe), c.estado,
                   c.adjudicatario && `ganó ${c.adjudicatario}`,
                   `coincidencia ${c.nivel}`].filter(Boolean).join(' · '));
    if (lineas.length) {
      secciones.push([esConsulta(d) ? 'Licitaciones que salieron de esta consulta'
        : 'Licitaciones que salieron de este anuncio previo', lineas]);
    }
  } else {
    const lineas = (d.consultas_previas || [])
      .filter((c) => c.decision !== 'no')
      .map((c) => [c.objeto || '(sin objeto)',
                   c.fecha_publicacion && `${NOMBRE_PREVIA[c.tipo]} del ${fmtFecha(c.fecha_publicacion)}`,
                   `coincidencia ${c.nivel}`].filter(Boolean).join(' · '));
    if (lineas.length) secciones.push([tituloOrigen(d.consultas_previas), lineas]);
  }

  const bajas = lineasBajas(d.bajas);
  if (bajas.length) {
    secciones.push(['Bajas de este organismo (cuánto por debajo del presupuesto adjudica)',
                    bajas]);
  }
  return secciones;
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
  const encaja = recortar(textoLotesEncajan(d), LARGO_DESCRIPCION_COPIADA);
  const descripcion = recortar(d.descripcion, LARGO_DESCRIPCION_COPIADA);
  const secciones = seccionesParaCopiar(d);
  const enlaces = [];
  if (d.url_detalle) enlaces.push(['Ficha en la plataforma oficial', d.url_detalle]);
  // Una entrada sin dirección es una línea de texto: «… y N documentos más».
  const docs = documentosUnicos(d);
  if (docs.length) {
    // Orden estable: los pliegos delante, y cada grupo en el orden en que se publicó.
    const esPliego = (doc) => RE_PLIEGO.test(doc.tipo || '') || RE_PLIEGO.test(doc.nombre || '');
    const ordenados = [...docs.filter(esPliego), ...docs.filter((doc) => !esPliego(doc))];
    for (const doc of ordenados.slice(0, MAXIMO_DOCUMENTOS_COPIADOS)) {
      enlaces.push([`${doc.tipo || 'Documento'}: ${doc.nombre || 'Documento'}`, doc.url]);
    }
    const fuera = ordenados.length - MAXIMO_DOCUMENTOS_COPIADOS;
    if (fuera > 0) {
      enlaces.push([`… y ${fuera} ${fuera === 1 ? 'documento más' : 'documentos más'} ` +
                    'en la ficha oficial', null]);
    }
  } else {
    (d.urls_pliegos || []).forEach((u, i) => enlaces.push([`Pliego / documento ${i + 1}`, u]));
  }
  if (d.organo_perfil_url) enlaces.push(['Perfil del contratante del órgano', d.organo_perfil_url]);
  if (d.organo_web) enlaces.push(['Web del órgano', d.organo_web]);

  const texto = [
    `*${titulo}*`,
    ...(encaja ? [encaja] : []),
    ...filas.map(([k, v]) => `• ${k}: ${v}`),
    ...(descripcion ? ['', descripcion] : []),
    ...secciones.flatMap(([t, lineas]) => ['', `*${t}*`, ...lineas.map((l) => `• ${l}`)]),
    ...(enlaces.length ? ['', ...enlaces.map(([t, u]) => (u ? `• ${t}: ${u}` : `• ${t}`))] : []),
  ].join('\n');
  const lista = (items) => `<ul>${items.map((l) => `<li>${escaparHTML(l)}</li>`).join('')}</ul>`;
  const html =
    `<p><b>${escaparHTML(titulo)}</b></p>` +
    (encaja ? `<p><i>${escaparHTML(encaja)}</i></p>` : '') +
    `<ul>${filas.map(([k, v]) => `<li><b>${escaparHTML(k)}:</b> ${escaparHTML(v)}</li>`).join('')}</ul>` +
    (descripcion ? `<p>${escaparHTML(descripcion)}</p>` : '') +
    secciones.map(([t, lineas]) => `<p><b>${escaparHTML(t)}</b></p>${lista(lineas)}`).join('') +
    (enlaces.length
      ? `<ul>${enlaces.map(([t, u]) => (u
          ? `<li><a href="${escaparHTML(u)}">${escaparHTML(t)}</a></li>`
          : `<li>${escaparHTML(t)}</li>`)).join('')}</ul>`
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

// --- Consulta o anuncio previo ↔ licitación --------------------------------
//
// PLACSP no dice qué pliego sale de cada consulta previa ni de cada anuncio previo: lo
// deduce el radar (ver `radar/enlaces.py`) y lo enseña con su nivel de confianza, para que
// lo cierre una persona con «Es esta» o «No es esta».

const NOMBRE_PREVIA = { consulta: 'consulta', previo: 'anuncio previo' };

function esConsulta(d) {
  return d.fuente === 'placsp:consultas_previas';
}

function tituloOrigen(origen) {
  const hay = (tipo) => origen.some((c) => c.tipo === tipo);
  if (hay('consulta') && hay('previo')) return 'Viene de una consulta y de un anuncio previo';
  return hay('previo') ? 'Viene de un anuncio previo' : 'Viene de una consulta previa';
}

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
        'Todavía no. Este órgano no ha publicado nada que se le parezca desde ' +
        `${esConsulta(d) ? 'la consulta' : 'el anuncio previo'}. ` +
        `El radar lo vuelve a mirar en cada búsqueda y, si ${esConsulta(d) ? 'la' : 'lo'} ` +
        'sigues, el icono de la aplicación te avisa cuando salga.'));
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
  caja.appendChild(crear('h4', '', tituloOrigen(origen)));
  for (const c of origen) {
    caja.appendChild(filaEnlace(c, {
      nivel: c.nivel,
      detalle: c.fecha_publicacion
        ? `${NOMBRE_PREVIA[c.tipo]} del ${fmtFecha(c.fecha_publicacion)}` : '',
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
  if (ok) {
    ok.textContent = 'guardado';
    setTimeout(() => { ok.textContent = ''; }, 1800);
  }
  avisarToast('Notas guardadas');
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
