'use strict';

// --- Partners que ya trabajan con el organismo -----------------------------------------
//
// Con quién ir a una licitación: los partners que ya le han ganado contratos a ese
// organismo, y cuáles (ver `radar/consultas/_partners.py`). Una etiqueta en la tarjeta, y la
// lista entera en la ficha de la licitación y en la del organismo.

// «Telefónica Soluciones de Informática y Comunicaciones de España» no cabe en una
// etiqueta: las dos primeras palabras, sin quedarse en un «de».
function partnerCorto(nombre) {
  const palabras = nombreEmpresa(nombre).split(/\s+/);
  let n = 2;
  while (n < palabras.length && PALABRAS_MENUDAS.has(palabras[n - 1].toUpperCase())) n += 1;
  return palabras.slice(0, n).join(' ').replace(/[,;.]+$/, '');
}

function cuentaContratos(p) {
  return `${plural(p.contratos, 'contrato', 'contratos')}` +
    (p.vigentes ? ` (${p.vigentes} en vigor)` : '');
}

function pildoraPartnersOrgano(partners) {
  if (!partners || !partners.length) return null;
  const p = pildora(partners.length === 1 ? `${partnerCorto(partners[0].partner)} ya trabaja aquí`
    : `${partners.length} partners ya trabajan aquí`, { clase: 'partner' });
  conExplicacion(p, partners.length === 1 ? 'Un partner ya trabaja con este organismo'
    : 'Partners que ya trabajan con este organismo',
  partners.map((x) => `${partnerCorto(x.partner)}: ${cuentaContratos(x)}`).join('. ') +
    '. Ábrela para ver cuáles.');
  return p;
}

// La lista de partners con sus contratos. `organo` es el que se mira: los contratos de otro
// órgano de la misma entidad dicen de cuál son.
function pintarPartnersOrgano(cont, partners, organo) {
  for (const p of partners) {
    const caja = crear('div', 'partner-organo');
    const cab = crear('div', 'partner-organo-cab');
    cab.appendChild(enlaceFicha(nombreEmpresa(p.partner), 'competidor', p.partner,
      TEMAS.toda_la_it ? 'categoria:' + TEMAS.toda_la_it.clave : ''));
    const otros = p.contratos - p.aqui;
    cab.appendChild(crear('span', 'partner-organo-cuenta', cuentaContratos(p) +
      (otros && p.aqui ? `, ${fmtEntero(otros)} con otros órganos de la misma entidad`
        : otros ? ', con otros órganos de la misma entidad' : '')));
    caja.appendChild(cab);
    plegable(caja, p.items.map((c) => filaContrato({
      id: c.id, objeto: c.objeto, fecha: c.fecha, cerca: c.vigente,
      partes: [c.organo !== organo && c.organo,
        empresasEn(c.adjudicatario).length > 1 && 'con otras empresas',
        c.fecha_fin && `${c.vigente ? 'acaba' : 'acabó'} el ${fmtFecha(c.fecha_fin)}`],
      pildora: c.vigente ? pildora('en vigor', { clase: 'renueva sigue' }) : null,
      cifra: fmtImporteCorto(c.importe),
    })), { tope: 3 });
    cont.appendChild(caja);
  }
}

// En la ficha de una licitación. `partners_organo` es null mientras no se ha creado el
// índice que hace falta para saberlo (lo crea la siguiente búsqueda).
function pintarPartnersPanel(d) {
  const caja = $('p-partners');
  caja.hidden = !d.hay_partners;
  if (caja.hidden) return;
  if (!d.partners_organo) {
    caja.appendChild(crear('p', 'pista', 'Se sabrá cuando termine la próxima búsqueda.'));
  } else if (!d.partners_organo.length) {
    caja.appendChild(crear('p', 'pista',
      'Ninguno de tus partners tiene contratos conocidos con este organismo.'));
  } else {
    pintarPartnersOrgano(caja, d.partners_organo, d.organo);
  }
}

// En la ficha del organismo.
function bloquePartnersOrgano(d) {
  if (!d.partners_organo || !d.partners_organo.length) return null;
  const el = aTodoAncho(bloqueAnalitica('Tus partners aquí',
    '¿Con quién ir? Lo que ya le han ganado, sea o no de tu temática', 'ficha-partners'));
  pintarPartnersOrgano(el, d.partners_organo, d.organo);
  return el;
}

// --- Contacto y «volver a llamar» ------------------------------------------------------

// El teléfono y el correo del órgano, para llamar sin abrir la ficha. Null si la fuente no
// publica ninguno.
function lineaContacto(it) {
  if (!it.organo_telefono && !it.organo_email) return null;
  const el = crear('div', 'contacto-linea');
  const enlace = (href, texto, titulo) => {
    const a = crear('a', '', texto);
    a.href = href;
    a.title = titulo;
    a.addEventListener('click', (ev) => ev.stopPropagation());
    el.appendChild(a);
  };
  if (it.organo_telefono) {
    enlace(`tel:${it.organo_telefono.replace(/\s+/g, '')}`, it.organo_telefono, 'Llamar');
  }
  if (it.organo_email) enlace(`mailto:${it.organo_email}`, it.organo_email, 'Escribir un correo');
  return el;
}

// La fecha de aquí, y no la de `toISOString`, que a medianoche es la de ayer.
function aISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-` +
    String(d.getDate()).padStart(2, '0');
}

const hoyISO = () => aISO(new Date());

// El día para volver a llamar. `alGuardar(dia)` recibe el día apuntado, o '' al quitarlo.
//
// Sin día es un botón y no un campo vacío: WebKit, que es lo que lleva la app de macOS,
// enseña la fecha de hoy en un campo vacío, y parecía que todos los contratos tenían una
// llamada apuntada. Y se guarda con un botón y no al cambiar el campo: tecleando «28», el
// navegador da por bueno el día 2, y en «Hoy» guardar vuelve a pintar la lista.
const DIAS_LLAMAR_PROPUESTOS = 7;

function controlLlamar(clave, dia, alGuardar = () => {}) {
  const el = crear('span', 'llamar');
  const boton = (texto, titulo) => {
    const b = crear('button', 'boton-sec', texto);
    b.type = 'button';
    b.title = titulo;
    el.appendChild(b);
    return b;
  };
  const abrir = boton('Volver a llamar', 'Elige un día y te aviso al abrir la app cuando llegue');
  const etiqueta = crear('label', '', 'Volver a llamar ');
  const campo = document.createElement('input');
  campo.type = 'date';
  etiqueta.appendChild(campo);
  el.appendChild(etiqueta);
  const guardarDia = boton('Guardar', 'Avisarme ese día');
  const quitar = boton('', '');

  let guardado = dia || '';
  let abierto = Boolean(guardado);
  campo.value = guardado;
  const pintar = () => {
    const toca = Boolean(guardado) && guardado <= hoyISO();
    el.classList.toggle('toca', toca);
    abrir.hidden = abierto;
    etiqueta.hidden = !abierto;
    // A medio teclear el año, el campo da por buenos el 0002 y el 0020.
    guardarDia.hidden = !abierto || campo.value === guardado || campo.value < '2020';
    quitar.hidden = !abierto;
    quitar.textContent = !guardado ? 'Cancelar' : toca ? 'Ya he llamado' : 'Quitar';
    quitar.title = !guardado ? 'No apuntar ningún día'
      : toca ? 'Quitarla de las llamadas pendientes' : 'No avisarme';
  };
  const apuntar = async (valor) => {
    if (!(await guardarProspeccion(clave, { llamar_el: valor }))) {
      avisarToast('No se ha podido guardar el día');
      return;
    }
    guardado = valor;
    campo.value = valor;
    abierto = Boolean(valor);
    pintar();
    cargarResumen();
    alGuardar(valor);
  };
  abrir.addEventListener('click', () => {
    const d = new Date();
    d.setDate(d.getDate() + DIAS_LLAMAR_PROPUESTOS);
    campo.value = aISO(d);
    abierto = true;
    pintar();
    campo.focus();
  });
  campo.addEventListener('input', pintar);
  campo.addEventListener('change', pintar);
  campo.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !guardarDia.hidden) apuntar(campo.value);
  });
  guardarDia.addEventListener('click', () => apuntar(campo.value));
  quitar.addEventListener('click', () => {
    if (guardado) { apuntar(''); return; }
    abierto = false;
    pintar();
  });
  pintar();
  return el;
}

// --- Hoy -------------------------------------------------------------------------------
//
// La pantalla con la que se abre: lo que hay que hacer hoy, sacado de las demás vistas (ver
// `radar/consultas/_hoy.py`). Cada cifra de arriba baja a su apartado.

const CUANDO_LLAMAR = (n) => (n === 0 ? 'hoy' : n === 1 ? 'mañana'
  : n < 0 ? haceTiempo(-n) : `en ${n} días`);

// Una fila de las de llamar: el contrato, quién lo tiene, el contacto y qué hacer con él.
function filaLlamar(it, { fecha, cerca, pil, partes = [], conDescartar = true }) {
  const fila = filaContrato({
    id: it.id, objeto: it.objeto, fecha, cerca, pildora: pil,
    partes: [it.organo && enlaceFicha(it.organo, 'organismo', it.organo),
      it.adjudicatario && (() => {
        const s = crear('span', '', 'lo tiene ');
        s.appendChild(empresasBreves(it.adjudicatario));
        return s;
      })(), ...partes],
    cifra: it.importe ? fmtImporteCorto(it.importe) : '',
  });
  const cuerpo = fila.querySelector('.contrato-cuerpo');
  const partners = pildoraPartnersOrgano(it.partners_organo);
  if (partners) fila.querySelector('.detalle').append(' ', partners);
  if (it.nota) cuerpo.appendChild(crear('p', 'hoy-nota', it.nota));
  const acciones = crear('div', 'hoy-acciones');
  const contacto = lineaContacto(it);
  acciones.appendChild(contacto || crear('span', 'pista', 'Sin teléfono ni correo publicados'));
  acciones.appendChild(controlLlamar(it.clave, it.llamar_el, () => cargarHoy()));
  if (conDescartar) {
    const b = crear('button', 'boton-sec', 'Descartar');
    b.type = 'button';
    b.title = 'No volver a proponerlo. Se recupera en Vencimientos, con «Ver descartados»';
    b.addEventListener('click', async () => {
      if (await guardarProspeccion(it.clave, { estado: 'descartado' })) cargarHoy();
    });
    acciones.appendChild(b);
  }
  cuerpo.appendChild(acciones);
  return fila;
}

const MES_CORTO = (iso) => MESES_CORTOS[Number(iso.slice(5, 7)) - 1];

// La ventana en la que se espera el pliego, en el hueco del día: «ago–oct / 2026».
function ventanaRelicitacion(r) {
  const [a1, a2] = [r.desde.slice(0, 4), r.hasta.slice(0, 4)];
  return [`${MES_CORTO(r.desde)}–${MES_CORTO(r.hasta)}`, a1 === a2 ? a1 : `${a1}–${a2.slice(2)}`];
}

function filaRelicitacion(it) {
  const r = it.relicitacion;
  const pil = pildora(`confianza ${r.confianza}`, { clase: 'renueva espera' });
  conExplicacion(pil, `Confianza ${r.confianza}`, `${r.motivo}. ${TEXTO_CONFIANZA[r.confianza] || ''}`);
  const fila = filaLlamar(it, { fecha: ventanaRelicitacion(r), cerca: !r.retrasada, pil,
    partes: [it.fecha_fin && `acaba el ${fmtFecha(it.fecha_fin)}`] });
  // Puede ser la renovación: hay que verlo antes de llamar por un pliego que ya salió.
  if (it.renovacion) fila.querySelector('.detalle').append(' ', pildoraRenovacion(it.renovacion));
  return fila;
}

// Un cambio o una adjudicación de lo que sigues. `visto_en` solo lo lleva lo ya confirmado.
function filaCambio(a) {
  const adjudicada = Boolean(a.adjudicatario);
  return filaContrato({
    id: a.id, objeto: a.objeto, cerca: !a.visto_en,
    fecha: a.visto_en ? a.visto_en.slice(0, 10) : ['nuevo', ''],
    partes: [adjudicada ? (() => {
      const s = crear('strong', '', 'Ganó ');
      s.appendChild(empresasBreves(a.adjudicatario));
      return s;
    })() : crear('strong', '', textoCambios(a.cambios)), a.organo],
    cifra: adjudicada && a.importe_adjudicacion != null
      ? fmtImporteCorto(a.importe_adjudicacion) : '',
  });
}

function bloqueHoy(titulo, pregunta, ancla, filas, opciones = {}) {
  const el = bloqueAnalitica(titulo, pregunta, ancla);
  plegable(el, filas, { tope: 5, ...opciones });
  return el;
}

// Un apartado sin nada: una línea que se abre con la explicación. Con su tarjeta entera,
// tres vacíos seguidos dejaban los pliegos —lo que sí había que mirar— fuera de la pantalla.
// Conserva el id: la cifra de arriba sigue llevando a él, y al llegar lo abre (`irAAncla`).
function bloqueHoyVacio(titulo, pregunta, ancla, vacio, corto = 'nada') {
  const el = crear('details', 'bloque bloque-plegado');
  el.id = `bloque-${ancla}`;
  const linea = crear('summary');
  linea.append(crear('h3', '', titulo), crear('span', 'bloque-alcance', corto));
  el.append(linea, crear('p', 'pregunta', pregunta));
  nota(el, vacio);
  return el;
}

async function cargarHoy() {
  // Al dar una llamada por hecha se vuelve a pintar: que no salte arriba del todo.
  const altura = $('cuerpo').scrollTop;
  const carga = empezarCarga('hoy');
  let d;
  try {
    d = await pedirJSON('/api/hoy');
  } catch {
    d = null;
  }
  if (!carga.terminar()) return;
  const cont = $('hoy');
  cont.textContent = '';
  if (!d || d.error) {
    cont.appendChild(crear('p', 'vacio', 'No se ha podido cargar.'));
    return;
  }
  const tocan = d.llamadas.filter((ll) => ll.dias <= 0).length;
  const cambios = [...d.cambios, ...d.adjudicaciones];

  const cifras = crear('div', 'kpis');
  for (const [n, etiqueta, ancla, urgente] of [
    [tocan, 'llamadas para hoy', 'hoy-llamadas', true],
    [cambios.length, 'cambios sin ver', 'hoy-cambios', true],
    [d.cierran.length, `cierran en ${d.dias_cierran} días`, 'hoy-cierran', true],
    [d.relicitaciones.length, 'pliegos al caer', 'hoy-caer', false],
    [d.retrasadas.length, 'pliegos con retraso', 'hoy-retraso', false],
    [d.sda_sin_decidir, 'SDA sin decidir', '', false],
    [d.por_revisar, 'abiertas sin revisar', '', false],
  ]) {
    const b = crear('button', urgente && n ? 'kpi urgente' : 'kpi');
    b.type = 'button';
    b.appendChild(crear('div', 'n', fmtEntero(n)));
    b.appendChild(crear('div', 't', etiqueta));
    b.addEventListener('click', () => {
      if (ancla) irAAncla(ancla);
      else mostrarVista(etiqueta.startsWith('SDA') ? 'sda' : 'bandeja');
    });
    cifras.appendChild(b);
  }
  cont.appendChild(cifras);

  // Lo que tiene algo va delante y en este orden; lo vacío, plegado y al final.
  const conAlgo = [];
  const vacios = [];
  const apartado = (titulo, pregunta, ancla, filas, vacio, opciones, corto) => {
    if (filas.length) conAlgo.push(bloqueHoy(titulo, pregunta, ancla, filas, opciones));
    else vacios.push(bloqueHoyVacio(titulo, pregunta, ancla, vacio, corto));
  };

  const despues = d.llamadas_despues
    ? `${plural(d.llamadas_despues, 'llamada', 'llamadas')} más adelante` : '';
  apartado('Llamadas apuntadas',
    'Las atrasadas, las de hoy y las de los próximos siete días', 'hoy-llamadas',
    d.llamadas.map((ll) => filaLlamar(ll, { fecha: ll.llamar_el, cerca: ll.dias <= 0,
      pil: pildora(CUANDO_LLAMAR(ll.dias), { clase: `renueva ${ll.dias <= 0 ? 'cambia' : 'espera'}` }),
      conDescartar: false })),
    'Pon un día en «Volver a llamar» —en un pliego de esta página o en Vencimientos— y te ' +
    'avisaré cuando llegue.', {}, despues || 'ninguna');
  if (despues && d.llamadas.length) nota(conAlgo[0], `Y ${despues}.`);
  apartado('Qué ha cambiado en lo que sigues',
    `Plazos, documentos y adjudicaciones de los últimos ${d.dias_cambios} días`, 'hoy-cambios',
    [...cambios, ...d.recientes].map(filaCambio), 'Nada en estos días.');
  apartado('Cierran pronto',
    `De lo que sigues o vas a presentar, en los próximos ${d.dias_cierran} días`, 'hoy-cierran',
    d.cierran.map((it) => tarjeta(it)), 'Nada de lo que sigues cierra en estos días.',
    { tope: FILAS_A_LA_VISTA, clase: 'lista', que: 'las' });
  apartado('Pliegos al caer',
    'Contratos que se repiten y tienen que volver a salir ya o en dos meses: es el momento de llamar',
    'hoy-caer', d.relicitaciones.map(filaRelicitacion), 'Ninguno en los próximos dos meses.',
    {}, 'ninguno');
  apartado('Pliegos con retraso',
    'Ya tenían que haber salido. O están al caer, o han prorrogado el contrato: una llamada lo ' +
    'aclara. Si el órgano ha publicado algo después, míralo antes: puede ser la renovación',
    'hoy-retraso', d.retrasadas.map(filaRelicitacion), 'Ninguno de los que se esperaban.',
    { tope: 8 }, 'ninguno');
  cont.append(...conAlgo, ...vacios);
  if (vistaActual === 'hoy') $('cuerpo').scrollTop = altura;
}

// --- Sistemas dinámicos ----------------------------------------------------------------
//
// Los SDA de ciberseguridad que siguen admitiendo empresas (ver `radar/consultas/_sda.py`).
// Lo que se decide es el triaje de siempre: pedir entrar es seguirlo, y estar dentro,
// presentada.

const ESTADOS_SDA = [
  ['nuevo', 'Sin decidir'],
  ['siguiendo', 'Pedir entrar'],
  ['presentada', 'Ya estamos dentro'],
  ['descartado', 'No interesa'],
];

function textoMotivoSda(it) {
  if (it.sda_motivo === 'propio') return 'Es de ciberseguridad.';
  const partes = it.sda_lotes.slice(0, 3).map((l) => `«${recortar(l, 90)}»`).join(', ');
  if (it.sda_motivo === 'lote') {
    return `Tiene ciberseguridad en ${it.sda_lotes.length === 1 ? 'un lote' : 'varios lotes'}: ${partes}.`;
  }
  if (it.sda_motivo === 'objeto') return `Es más amplio, pero incluye ${partes}.`;
  if (it.sda_motivo === 'perfil') return 'Casa con tus términos de búsqueda.';
  return 'Es de otra cosa, pero incluye códigos de ciberseguridad (CPV).';
}

function tarjetaSda(it) {
  const el = tarjeta(it);
  el.querySelector('.principal').appendChild(crear('div', 'lote-encaja', textoMotivoSda(it)));
  const fila = crear('div', 'prospeccion-fila');
  fila.addEventListener('click', (ev) => ev.stopPropagation());
  const grupo = crear('div', 'segmentos');
  grupo.setAttribute('role', 'group');
  grupo.setAttribute('aria-label', 'Qué hacer con este sistema');
  const actual = it.estado_revision === 'vista' ? 'nuevo' : it.estado_revision;
  for (const [valor, texto] of ESTADOS_SDA) {
    const b = crear('button', valor === actual ? 'activo' : '', texto);
    b.setAttribute('aria-pressed', String(valor === actual));
    b.addEventListener('click', async () => {
      if (valor === actual || !(await guardar(it.id, { estado: valor }))) return;
      cargarResumen();
      cargarLista();
      cargarSda();
    });
    grupo.appendChild(b);
  }
  fila.appendChild(grupo);
  el.appendChild(fila);
  return el;
}

async function cargarSda() {
  const altura = $('cuerpo').scrollTop;
  const carga = empezarCarga('sda-lista');
  let d;
  try {
    d = await pedirJSON('/api/sda');
  } catch {
    d = null;
  }
  if (!carga.terminar()) return;
  const cont = $('sda-lista');
  cont.textContent = '';
  if (!d || d.error) {
    cont.appendChild(crear('p', 'vacio', 'No se ha podido cargar.'));
    return;
  }
  if (!d.items.length) {
    cont.appendChild(crear('p', 'vacio',
      'No hay ningún sistema dinámico de ciberseguridad abierto en tu base. Si acabas de ' +
      'instalar la app, aparecerán al terminar la carga inicial.'));
    return;
  }
  const de = (...estados) => d.items.filter((it) => estados.includes(it.estado_revision));
  for (const [titulo, items] of [
    ['Sin decidir', de('nuevo', 'vista')], ['Pidiendo entrar', de('siguiendo')],
    ['Ya estamos dentro', de('presentada')], ['No interesan', de('descartado')]]) {
    if (!items.length) continue;
    const h = crear('h3', 'grupo-titulo', titulo);
    h.appendChild(crear('span', 'grupo-n', fmtEntero(items.length)));
    const lista = crear('div', 'lista');
    for (const it of items) lista.appendChild(tarjetaSda(it));
    cont.append(h, lista);
  }
  if (vistaActual === 'sda') $('cuerpo').scrollTop = altura;
}
