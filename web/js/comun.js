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

// --- Ayuda al pasar el ratón -----------------------------------------------
//
// «Baja» es jerga de contratación pública y sale en el panel, las fichas y la Analítica.
// Un solo texto para todos los sitios, para que no digan cosas distintas.
const AYUDA_BAJA = 'Baja: cuánto por debajo del presupuesto de licitación (sin IVA) se ' +
  'adjudicó. Una baja del 15 % es adjudicar por el 85 % de lo presupuestado. Se da la ' +
  'mediana: la mitad de los contratos se adjudicó con más baja y la otra mitad con menos.';

const AYUDA_OTRO_IMPORTE = 'El presupuesto base es lo que se licita ahora, sin IVA. El valor ' +
  'estimado suma además las prórrogas y modificaciones posibles.';

// Subrayado punteado y cursor de ayuda: lo que avisa de que hay explicación. Va en la
// etiqueta y no en el botón entero, que sigue siendo un botón.
function conAyuda(el, texto) {
  el.title = texto;
  el.classList.add('con-ayuda');
  return el;
}

// Las etiquetas que hablan de bajas («Baja mediana», «Baja med.», «Bajas de…») llevan la
// ayuda. Así las tablas y las cifras clave no tienen que saber qué fila la necesita.
function ayudaSiBaja(el, texto) {
  return /^bajas?\b/i.test(texto || '') ? conAyuda(el, AYUDA_BAJA) : el;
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

function pintarEsqueleto(cont, texto, tipo) {
  cont.textContent = '';
  if (tipo === 'lista') {
    const caja = document.createElement('div');
    caja.className = 'esqueleto-lista';
    for (let i = 0; i < 5; i++) {
      const t = document.createElement('div');
      t.className = 'esqueleto-tarjeta';
      t.innerHTML = '<div class="esqueleto-linea"></div>' +
        '<div class="esqueleto-linea esqueleto-corta"></div>';
      caja.appendChild(t);
    }
    cont.appendChild(caja);
    return;
  }
  if (tipo === 'analitica') {
    const caja = document.createElement('div');
    caja.className = 'esqueleto-analitica';
    caja.innerHTML =
      '<div class="esqueleto-kpis">' +
        '<div class="esqueleto-kpi"></div>'.repeat(5) +
      '</div>' +
      '<div class="esqueleto-bloque"></div>' +
      '<div class="esqueleto-bloque"></div>';
    const p = document.createElement('p');
    p.className = 'pista esqueleto-txt';
    p.textContent = texto;
    caja.appendChild(p);
    cont.appendChild(caja);
    return;
  }
  const p = document.createElement('p');
  p.className = 'cargando';
  p.textContent = texto;
  cont.appendChild(p);
}

function empezarCarga(idContenedor, texto = 'Cargando…', { tipo = '' } = {}) {
  const cont = $(idContenedor);
  const pasada = (pasadas.get(idContenedor) || 0) + 1;
  pasadas.set(idContenedor, pasada);

  cont.innerHTML = '';
  cont.setAttribute('aria-busy', 'true');
  const temporizador = setTimeout(() => {
    if (pasadas.get(idContenedor) === pasada) {
      pintarEsqueleto(cont, texto, tipo);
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

// «hoy a las 03:00», «ayer a las 20:02», «el 24 dic a las 02:10»: para lo que acaba de
// pasar, que con la fecha entera obliga a pensar qué día es hoy.
function fmtCuando(iso, ahora = new Date()) {
  const d = new Date(iso);
  if (!iso || isNaN(d)) return '';
  const medianoche = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  // Redondeado: el día del cambio de hora tiene 23 o 25 horas.
  const dias = Math.round((medianoche(ahora) - medianoche(d)) / 864e5);
  const fecha = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== ahora.getFullYear()) fecha.year = 'numeric';
  const dia = dias === 0 ? 'hoy' : dias === 1 ? 'ayer'
    : 'el ' + d.toLocaleDateString('es-ES', fecha);
  const hora = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  return `${dia} a la${d.getHours() === 1 ? '' : 's'} ${hora}`;
}

// Los días que hace de algo, en la unidad en la que se leen: 5 años, y no 1.778 días. Hasta
// dos meses, los días; hasta dos años, los meses. Va redondeado: la fecha exacta está
// siempre al lado, en su etiqueta.
function tiempoPasado(dias) {
  if (dias < 60) return [dias, dias === 1 ? 'día' : 'días'];
  const meses = Math.round(dias / 30.44);
  return meses < 24 ? [meses, 'meses'] : [Math.round(dias / 365.25), 'años'];
}

const haceTiempo = (dias) => `hace ${tiempoPasado(dias).join(' ')}`;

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
