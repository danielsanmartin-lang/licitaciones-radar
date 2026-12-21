'use strict';

// --- Analítica -------------------------------------------------------------
//
// Una portada —titulares, cuatro cifras y tres filas de tarjetas— y, debajo, el detalle por
// capítulos: una tarjeta por pregunta, cada una con la gráfica que pide su dato. Columnas
// para lo que tiene orden (meses, tramos), una línea para lo que sube y baja, barras para
// los rankings de nombres largos y una barra partida para los repartos. Un solo color, el
// azul, para lo que se cuenta, y gris para lo que da contexto. Las piezas están en «Piezas
// de gráfica», más abajo.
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

// La caja de una gráfica con eje vertical: la rejilla y sus marcas. Con `sinEje` se queda
// solo la línea de base, para cuando cada dato lleva su cifra escrita encima y la rejilla
// diría lo mismo dos veces.
function armazonColumnas(tope, paso, formato, sinEje) {
  const fig = crear('div', sinEje ? 'columnas sin-eje' : 'columnas');
  const area = crear('div', 'col-area');
  for (let v = 0; v <= (sinEje ? 0 : tope + paso / 1000); v += paso) {
    const guia = crear('div', v === 0 ? 'col-guia base' : 'col-guia');
    guia.style.bottom = `${(100 * v / tope).toFixed(2)}%`;
    if (!sinEje) guia.appendChild(crear('span', 'col-marca', formato(v)));
    area.appendChild(guia);
  }
  return { fig, area };
}

// Columnas sobre una rejilla, para lo que tiene orden: los meses y los tramos. `serie2`
// es una segunda serie de la MISMA unidad que va encima como línea con puntos; nunca un
// segundo eje.
//
// `puntos`: [{ etiqueta, valor, valor2?, parcial?, titulo?, alPulsar?, pista? }]. Con
// `alPulsar`, la columna lleva a sus expedientes (ver `irADesglose`).
function columnas(puntos, { formato = fmtEntero, serie = '', serie2 = '',
                            etiquetarTodo = false, medianaIndice = -1,
                            mostrarPct = false, sinEje = false } = {}) {
  const maximo = Math.max(0, ...puntos.map((p) => p.valor || 0),
                          ...puntos.map((p) => p.valor2 ?? 0),
                          ...puntos.map((p) => p.proyeccion ?? 0));
  const { tope, paso } = escalaBonita(maximo);
  const pct = (v) => (100 * (v || 0) / tope).toFixed(2);
  const sumaValores = mostrarPct
    ? puntos.reduce((s, p) => s + (p.valor || 0), 0)
    : 0;

  const { fig, area } = armazonColumnas(tope, paso, formato, sinEje);

  const n = puntos.length;
  const plot = crear('div', 'col-plot');
  plot.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  const capaPuntos = crear('div', 'col-plot col-puntos');
  capaPuntos.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  const linea = [];
  let ultimoParcial2 = false;

  puntos.forEach((p, i) => {
    const col = crear('div', 'col');
    col.tabIndex = 0;
    const esMediana = medianaIndice === i;
    const barra = crear('div',
      'col-barra' + (p.parcial ? ' parcial' : '') + (esMediana ? ' mediana' : '')
        + (p.apagada ? ' apagada' : ''));
    barra.style.height = `${pct(p.valor)}%`;
    col.appendChild(barra);
    if (etiquetarTodo) {
      const cifra = crear('span', 'col-valor' + (esMediana ? ' mediana' : ''), formato(p.valor));
      cifra.style.bottom = `calc(${pct(p.valor)}% + 4px)`;
      col.appendChild(cifra);
    }
    plot.appendChild(col);

    const hueco = crear('div', 'col-hueco');
    if (p.proyeccion !== undefined && p.proyeccion !== null) {
      const proy = crear('span', 'col-proyeccion');
      proy.style.bottom = `${pct(p.proyeccion)}%`;
      hueco.appendChild(proy);
    }
    if (p.valor2 !== undefined && p.valor2 !== null) {
      // El del mes en curso, hueco: su dato está a medias y no se lee como los demás.
      const punto = crear('span', p.parcial2 ? 'col-punto parcial' : 'col-punto');
      punto.style.bottom = `${pct(p.valor2)}%`;
      hueco.appendChild(punto);
      linea.push(`${i + 0.5},${(100 - pct(p.valor2)).toFixed(2)}`);
      ultimoParcial2 = Boolean(p.parcial2);
    }
    capaPuntos.appendChild(hueco);

    const pctTxt = sumaValores > 0
      ? ` · ${Math.round(100 * (p.valor || 0) / sumaValores)} %`
      : '';
    const nombreSerie = `${serie}${pctTxt}${esMediana ? ' (tramo de la mediana)' : ''}`;
    const filas = [{ valor: formato(p.valor), nombre: nombreSerie, clase: 'serie-1' }];
    if (p.valor2 !== undefined && p.valor2 !== null) {
      filas.push({ valor: formato(p.valor2), nombre: serie2, clase: 'serie-2' });
    }
    if (p.proyeccion !== undefined && p.proyeccion !== null) {
      filas.push({ valor: `~${formato(p.proyeccion)}`, nombre: 'ritmo estimado mes completo', clase: 'serie-2' });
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
    const solida = ultimoParcial2 && linea.length > 2 ? linea.slice(0, -1) : (ultimoParcial2 ? [] : linea);
    if (solida.length > 1) {
      const poli = document.createElementNS(ns, 'polyline');
      poli.setAttribute('points', solida.join(' '));
      poli.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.appendChild(poli);
    }
    if (ultimoParcial2 && linea.length >= 2) {
      const poliP = document.createElementNS(ns, 'polyline');
      poliP.setAttribute('class', 'col-linea-parcial');
      poliP.setAttribute('points', linea.slice(-2).join(' '));
      poliP.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.appendChild(poliP);
    }
    area.appendChild(svg);
  }
  if (linea.length || puntos.some((p) => p.proyeccion != null)) area.appendChild(capaPuntos);
  fig.appendChild(area);

  const ejes = crear('div', 'col-ejes');
  ejes.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  puntos.forEach((p, i) => {
    const sp = crear('span', medianaIndice === i ? 'mediana-eje' : '', p.etiqueta);
    ejes.appendChild(sp);
  });
  fig.appendChild(ejes);
  return fig;
}

// Un SVG de `ancho` × 100 que se estira con su caja. Los trazos no se deforman
// (`vector-effect`) y los puntos y los textos van aparte, en HTML: dentro saldrían
// aplastados.
function lienzo(ancho, clase, trazos) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', clase);
  svg.setAttribute('viewBox', `0 0 ${ancho} 100`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const [claseTrazo, d] of trazos) {
    const t = document.createElementNS(ns, 'path');
    t.setAttribute('class', claseTrazo);
    t.setAttribute('d', d);
    t.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(t);
  }
  return svg;
}

// Una curva por todos los puntos `[x, y]`, plana en cada uno. Así no se pasa nunca de los
// datos: una curva que sube más que el punto más alto enseña un máximo que no existe.
function curva(puntos) {
  return puntos.map(([x, y], i) => {
    if (!i) return `M${x.toFixed(2)},${y.toFixed(2)}`;
    const [ax, ay] = puntos[i - 1];
    const h = (x - ax) / 2.6;
    return `C${(ax + h).toFixed(2)},${ay.toFixed(2)} ${(x - h).toFixed(2)},${y.toFixed(2)} `
      + `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join('');
}

// Una línea con lo que importa, sobre una banda gris con lo normal.
//
// `puntos`: [{ etiqueta, pie?, titulo?, valor, parcial?, min?, max?, filas, alPulsar?,
// pista? }]. `min` y `max` son la banda; `valor` puede faltar (un mes que no ha llegado).
// El `parcial` va suelto y hueco: unirlo pintaría una caída que es solo un mes a medias.
// `filas` es lo que dice el tooltip.
function lineas(puntos, { formato = fmtEntero, etiquetarTodo = false, relleno = false } = {}) {
  const hay = (v) => v !== null && v !== undefined;
  const maximo = Math.max(0, ...puntos.flatMap((p) => [p.valor, p.max].filter(hay)));
  // Con la cifra encima de cada punto hace falta aire arriba para que quepa la mayor.
  const { tope, paso } = etiquetarTodo ? { tope: maximo * 1.22 || 1, paso: maximo || 1 }
    : escalaBonita(maximo, 5);
  const n = puntos.length;
  const y = (v) => 100 - 100 * v / tope;
  const { fig, area } = armazonColumnas(tope, paso, formato, etiquetarTodo);

  const trazos = [];
  const conBanda = puntos.map((p, i) => [p, i + 0.5]).filter(([p]) => hay(p.min) && hay(p.max));
  if (conBanda.length > 1) {
    const arriba = curva(conBanda.map(([p, x]) => [x, y(p.max)]));
    const abajo = curva(conBanda.map(([p, x]) => [x, y(p.min)]).reverse());
    trazos.push(['trazo-banda', `${arriba}L${abajo.slice(1)}Z`]);
  }
  const seguidos = puntos.map((p, i) => [p, i + 0.5])
    .filter(([p]) => hay(p.valor) && !p.parcial).map(([p, x]) => [x, y(p.valor)]);
  if (seguidos.length > 1) {
    const d = curva(seguidos);
    if (relleno) {
      trazos.push(['trazo-relleno',
        `${d}L${seguidos[seguidos.length - 1][0]},100L${seguidos[0][0]},100Z`]);
    }
    trazos.push(['trazo-linea', d]);
  }
  area.appendChild(lienzo(n, 'col-linea', trazos));

  const plot = crear('div', 'col-plot');
  plot.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  const ejes = crear('div', 'col-ejes');
  ejes.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  for (const p of puntos) {
    const col = crear('div', 'col');
    col.tabIndex = 0;
    if (hay(p.valor)) {
      const punto = crear('span', p.parcial ? 'linea-punto parcial' : 'linea-punto');
      punto.style.bottom = `${100 - y(p.valor)}%`;
      col.appendChild(punto);
      if (etiquetarTodo) {
        const cifra = crear('span', 'linea-valor', formato(p.valor));
        cifra.style.bottom = `calc(${100 - y(p.valor)}% + 11px)`;
        col.appendChild(cifra);
      }
    }
    if (p.alPulsar) hacerPulsable(col, p.alPulsar);
    conTooltip(col, p.titulo || p.etiqueta, p.filas, p.alPulsar ? p.pista || pistaVer() : '');
    plot.appendChild(col);
    const eje = crear('span', '', p.etiqueta);
    if (p.pie) eje.appendChild(crear('small', 'eje-pie', p.pie));
    ejes.appendChild(eje);
  }
  area.appendChild(plot);
  fig.appendChild(area);
  fig.appendChild(ejes);
  return fig;
}

// La tendencia de una cifra clave, sin ejes: dice si sube o baja, no cuánto. Los
// trimestres sin casos bastantes no están y la línea pasa por encima, cada uno en su
// sitio del eje. Con menos de cuatro no hay tendencia que enseñar.
function chispa(serie, trimestres, formato) {
  if (serie.length < 4) return null;
  const de = trimestres.indexOf(serie[0].trimestre);
  const a = trimestres.indexOf(serie[serie.length - 1].trimestre);
  const valores = serie.map((p) => p.valor);
  const min = Math.min(...valores);
  const alto = Math.max(...valores) - min || 1;
  const n = a - de + 1;
  const pts = serie.map((p) => [trimestres.indexOf(p.trimestre) - de + 0.5,
                                88 - 72 * (p.valor - min) / alto]);
  const d = curva(pts);
  const caja = crear('div', 'chispa');
  // Lo que dice la chispa está escrito en la ficha y en «Ver los datos».
  caja.setAttribute('aria-hidden', 'true');
  caja.appendChild(lienzo(n, 'col-linea', [
    ['trazo-relleno', `${d}L${pts[pts.length - 1][0]},100L${pts[0][0]},100Z`],
    ['trazo-linea', d]]));
  const zonas = crear('div', 'col-plot');
  zonas.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
  for (let i = de; i <= a; i++) {
    const p = serie.find((x) => x.trimestre === trimestres[i]);
    const zona = crear('span', 'chispa-zona');
    if (p) {
      const punto = crear('span', i === a ? 'linea-punto ultimo' : 'linea-punto');
      punto.style.bottom = `${100 - pts[serie.indexOf(p)][1]}%`;
      zona.appendChild(punto);
      conTooltip(zona, nombreTrimestre(p.trimestre),
        [{ valor: formato(p.valor), nombre: `${fmtEntero(p.n)} expedientes` }]);
    }
    zonas.appendChild(zona);
  }
  caja.appendChild(zonas);
  return caja;
}

// '2026-T1' → «ene–mar 2026», que se entiende sin contar trimestres.
function nombreTrimestre(t) {
  const i = 3 * (Number(t.slice(6)) - 1);
  return `${MESES_CORTOS[i]}–${MESES_CORTOS[i + 2]} ${t.slice(0, 4)}`;
}

// Una fila de «lo normal»: la mediana y, en su carril, entre qué valores cae la mitad
// central. Cada carril tiene su escala, de cero a algo más que el cuartil de arriba: son
// euros, días y meses, y lo que se compara es cada cifra con las suyas.
function tira({ nombre, valor, p25, mediana, p75, formato, alPulsar }) {
  const tope = Math.max(p75 * 1.3, mediana * 1.1) || 1;
  const x = (v) => `${(100 * v / tope).toFixed(1)}%`;
  const fila = crear('div', 'tira');
  const izq = crear('div');
  izq.appendChild(crear('span', 'tira-nombre', nombre));
  izq.appendChild(crear('strong', 'tira-valor', valor));
  fila.appendChild(izq);
  const der = crear('div', 'tira-grafica');
  const carril = crear('div', 'tira-carril');
  const centro = crear('span', 'tira-centro');
  centro.style.left = x(p25);
  centro.style.width = x(p75 - p25);
  carril.appendChild(centro);
  const punto = crear('span', 'tira-punto');
  punto.style.left = x(mediana);
  carril.appendChild(punto);
  der.appendChild(carril);
  const pies = crear('div', 'tira-pies');
  // Cada extremo escribe hacia fuera cuando los dos están cerca, para no pisarse.
  const juntos = (p75 - p25) / tope < 0.3;
  for (const [v, clase] of [[p25, 'izquierda'], [p75, 'derecha']]) {
    const pie = crear('span', juntos ? `tira-pie ${clase}` : 'tira-pie', formato(v));
    pie.style.left = x(v);
    pies.appendChild(pie);
  }
  der.appendChild(pies);
  fila.appendChild(der);
  if (alPulsar) hacerPulsable(fila, alPulsar);
  conTooltip(fila, nombre, [
    { valor, nombre: 'mediana', clase: 'serie-1' },
    { valor: `${formato(p25)} a ${formato(p75)}`, nombre: 'la mitad central', clase: 'tono-2' },
  ], alPulsar ? 'Pulsa para ver el reparto' : '');
  return fila;
}

// Los nombres de empresa llegan casi todos en mayúsculas y con la forma jurídica detrás:
// «TELEFONICA SOLUCIONES DE INFORMATICA Y COMUNICACIONES DE ESPAÑA, S.A.U.» no se lee, se
// descifra. Solo cambia cómo se pinta —la ficha se abre con el nombre entero, que sigue
// en el tooltip— y solo si viene todo en mayúsculas: el que ya trae minúsculas está
// escrito como su dueño quiere. Las tildes que faltan no se inventan.
const FORMA_JURIDICA = new RegExp('[\\s,]+(?:S[.,]?\\s?[AL]\\.?\\s?[ULP]?\\.?|S\\.?\\s?COOP\\.?|'
  + 'SOCIEDAD (?:AN[OÓ]NIMA|LIMITADA)(?: UNIPERSONAL)?)(?:[\\s,]+(?:S\\.?M\\.?E\\.?|(?:SOCIEDAD )?\\(?UNIPERSONAL\\)?))?$', 'i');
const PALABRAS_MENUDAS = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y', 'E', 'EN', 'PARA', 'POR']);

// «Suministro De Licencias Para El Ministerio», como lo publica el Estado, con los artículos
// y las preposiciones en minúscula. Solo entre dos palabras: «Lote E» se queda.
function conMenudas(texto) {
  return texto.replace(/(\s)(\S+)(?=\s)/g, (todo, blanco, palabra) =>
    (PALABRAS_MENUDAS.has(palabra.toUpperCase()) ? blanco + palabra.toLowerCase() : todo));
}

function nombreEmpresa(nombre) {
  // Alguna viene con la dirección: «INDRA …, S.L.U., Avda. de Bruselas 35, Alcobendas».
  const corto = (nombre || '').trim()
    .replace(/,\s*(?:Avda|Av|Avenida|C\/|Calle|Plaza|Pza|Paseo|Ctra|Carretera|Pol[íi]gono)[.\s].*$/i, '')
    .replace(/[\s,;]+$/, '').replace(FORMA_JURIDICA, '')
    || nombre || '';
  if (/[a-záéíóúñü]/.test(corto)) {
    // «Soluciones De Informatica Y Comunicaciones»: con mayúscula hasta en los «de».
    return conMenudas(corto);
  }
  return corto.split(/\s+/).map((palabra, i) => {
    if (i && PALABRAS_MENUDAS.has(palabra)) return palabra.toLowerCase();
    // Siglas: hasta tres letras, sin vocales, o con cifras o puntos («IBM», «S2», «NTT»).
    if (palabra.length <= 3 || !/[AEIOUÁÉÍÓÚÜ]/.test(palabra) || /[\d.&]/.test(palabra)) return palabra;
    return palabra.replace(/[A-ZÁÉÍÓÚÑÜ]+/g, (t) => t[0] + t.slice(1).toLowerCase());
  }).join(' ');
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
  const rotulo = crear('span', 'etiqueta', etiqueta);
  // Una segunda cifra que acompaña al nombre y no es la que mide la barra.
  if (opciones.detalle) rotulo.appendChild(crear('small', 'etiqueta-detalle', opciones.detalle));
  fila.appendChild(rotulo);
  const carril = crear('div', 'barra');
  const relleno = crear('div', opciones.parcial ? 'barra-relleno barra-parcial' : 'barra-relleno');
  relleno.style.width = `${Math.max(0, Number(pct)).toFixed(1)}%`;
  carril.appendChild(relleno);
  fila.appendChild(carril);
  fila.appendChild(crear('span', 'valor', texto));
  conTooltip(fila, opciones.titulo || etiqueta,
             opciones.filas || [{ valor: texto }], opciones.pista || '');
  // Las de órganos y empresas llevan a su ficha; las demás, a sus expedientes.
  if (opciones.alPulsar) hacerPulsable(fila, opciones.alPulsar);
  return fila;
}

// Una barra donde el carril es el 100 % del actor y el relleno su porcentaje real
// (p. ej. 2 de 2 = 100 %, no una rayita junto a 5 de 15).
function filaBarraProporcion(etiqueta, parte, total, opciones = {}) {
  const pct = total > 0 ? Math.min(100, 100 * parte / total) : 0;
  const texto = `${fmtEntero(parte)} de ${fmtEntero(total)} (${Math.round(pct)} %)`;
  return filaBarra(etiqueta, pct, texto, { ...opciones, apilada: true });
}

// Lo de uno frente a lo del mercado: la barra es lo suyo y la raya, el mercado, sobre la
// misma escala. En una tabla de dos columnas había que restar de cabeza en cada fila.
// `suyo` y `mercado` pueden faltar (un tipo de contrato que él no hace, o sin casos).
function filaFrente({ nombre, detalle = '', suyo, mercado, tope, formato, titulo, quien = 'suyo',
                      alPulsar = null, pista = '' }) {
  const hay = (v) => v !== null && v !== undefined;
  const fila = crear('div', 'fila-barra apilada frente');
  const rotulo = ayudaSiBaja(crear('span', 'etiqueta', nombre), nombre);
  if (detalle) rotulo.appendChild(crear('small', 'etiqueta-detalle', detalle));
  fila.appendChild(rotulo);
  fila.appendChild(carrilFrente(suyo, mercado, tope));
  const cifra = crear('span', 'valor', hay(suyo) ? formato(suyo) : '—');
  fila.appendChild(cifra);
  conTooltip(fila, titulo || nombre, [
    { valor: hay(suyo) ? formato(suyo) : '—', nombre: quien, clase: 'serie-1' },
    { valor: hay(mercado) ? formato(mercado) : '—', nombre: 'el mercado', clase: 'serie-marca' },
  ], pista);
  if (alPulsar) hacerPulsable(fila, alPulsar);
  return fila;
}

function carrilFrente(suyo, mercado, tope) {
  const x = (v) => `${Math.min(100, 100 * v / (tope || 1)).toFixed(1)}%`;
  const carril = crear('div', 'barra');
  if (suyo) {
    const relleno = crear('div', 'barra-relleno');
    relleno.style.width = x(suyo);
    carril.appendChild(relleno);
  }
  if (mercado !== null && mercado !== undefined) {
    const marca = crear('span', 'barra-marca');
    marca.style.left = x(mercado);
    carril.appendChild(marca);
  }
  return carril;
}

const leyendaFrente = (quien) => leyenda([{ nombre: quien, clase: 'serie-1' },
  { nombre: 'el mercado', clase: 'serie-marca', forma: 'marca' }]);

// Un todo partido en sus partes, con 2 px de fondo entre segmento y segmento en lugar de
// un borde. Debajo, la leyenda con la cifra y el porcentaje: el aqua sobre blanco no llega
// a 3:1 de contraste, y el número escrito es lo que lo hace legible igual.
//
// `partes`: [{ nombre, valor, clase }]
// Con `soloPct`, lo que se reparte ya es un porcentaje (el peso de cada criterio) y no hay
// una cuenta de expedientes que enseñar.
function barraApilada(partes, { soloPct = false } = {}) {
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
    conTooltip(seg, p.nombre, [soloPct ? { valor: porcentaje, nombre: '' }
      : { valor: fmtEntero(p.valor), nombre: porcentaje }],
               p.alPulsar ? p.pista || '' : '');
    barra.appendChild(seg);

    const li = crear('li');
    li.appendChild(crear('span', `muestra rect ${p.clase}`));
    li.appendChild(crear('span', 'apilada-nombre', p.nombre));
    li.appendChild(crear('strong', '', soloPct ? porcentaje : fmtEntero(p.valor)));
    if (!soloPct) li.appendChild(crear('span', 'apilada-pct', porcentaje));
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

// La cabecera de cada tarjeta: título, alcance opcional o controles, y la pregunta.
function bloqueAnalitica(titulo, pregunta, ancla, { alcance = '', controles = null } = {}) {
  const el = crear('section', 'bloque');
  if (ancla) el.id = `bloque-${ancla}`;
  const cab = crear('header', 'bloque-cab');
  if (alcance || controles) {
    const fila = crear('div', 'bloque-cab-fila');
    fila.appendChild(crear('h3', '', titulo));
    const der = crear('div', 'bloque-cab-der');
    if (alcance) der.appendChild(crear('span', 'bloque-alcance', alcance));
    if (controles) der.appendChild(controles);
    fila.appendChild(der);
    cab.appendChild(fila);
  } else {
    cab.appendChild(crear('h3', '', titulo));
  }
  cab.appendChild(crear('p', 'pregunta', pregunta));
  el.appendChild(cab);
  return el;
}

// --- Mosaico: las tarjetas en dos columnas, sin huecos ---------------------------------
//
// Las tarjetas iban de dos en dos, por filas, cada una con su altura: al lado de una lista
// larga quedaba un hueco del alto de la diferencia, y con varias filas así la pestaña era
// un queso. Ahora las tarjetas se apilan en dos columnas, de arriba abajo y en su orden,
// como un muro de ladrillos (el reparto, en `repartirTramo`). Solo cambia DÓNDE se pinta
// —la rejilla coloca, el DOM no se toca—, así que el tabulador, el lector de pantalla y
// el PDF siguen leyendo las tarjetas en el orden en que se escribieron.
//
// La rejilla tiene filas de `MOSAICO_FILA` px y cada tarjeta ocupa las que mide. Una
// tarjeta ya colocada no salta de columna al abrir su «Cómo se calcula»: crece, y las de
// debajo bajan. Solo se reparte de nuevo si cambia el número de columnas. Las marcadas
// con `aTodoAncho` (los calendarios de doce meses) cruzan las dos columnas y empiezan
// por debajo de lo más bajo de las dos.
const MOSAICO_COLUMNA_MIN = 360;
const MOSAICO_FILA = 4;

function aTodoAncho(el) {
  if (el) el.classList.add('bloque-ancho');
  return el;
}

function mosaico(bloques) {
  const m = crear('div', 'mosaico');
  for (const b of bloques) if (b) m.appendChild(b);
  let pendiente = false;
  // Mira el ancho del mosaico y el alto de cada tarjeta: se recoloca al cambiar la ventana,
  // al dejar de estar oculto (mide 0 mientras su vista no se ve) y cuando una tarjeta crece.
  const obs = new ResizeObserver(() => {
    if (!m.isConnected) {
      // Se ha repintado la vista y este mosaico ya no está: fuera el observador.
      if (m._conectado) obs.disconnect();
      return;
    }
    m._conectado = true;
    if (pendiente) return;
    pendiente = true;
    // En el siguiente fotograma, para no cambiar tamaños dentro del aviso del observador.
    requestAnimationFrame(() => {
      pendiente = false;
      colocarMosaico(m);
    });
  });
  obs.observe(m);
  for (const b of m.children) obs.observe(b);
  return m;
}

function colocarMosaico(m) {
  const hijos = [...m.children];
  const ancho = m.clientWidth;
  if (!ancho) return;
  const hueco = parseFloat(getComputedStyle(m).columnGap) || 0;
  const cols = hijos.length > 1 && ancho >= 2 * MOSAICO_COLUMNA_MIN + hueco ? 2 : 1;
  const repartir = cols !== m._cols;
  m._cols = cols;
  if (cols === 1) {
    m.classList.remove('en-columnas');
    for (const h of hijos) {
      h.style.gridColumn = '';
      h.style.gridRow = '';
    }
    return;
  }
  m.classList.add('en-columnas');
  // Primero el ancho de cada una —las de ancho completo ya cruzan por la hoja de estilos—
  // y después todas las alturas de una vez: medir entre cambio y cambio obligaría a
  // recalcular la página en cada tarjeta.
  for (const h of hijos) {
    if (!h.classList.contains('bloque-ancho') && !repartir && h._col !== undefined) {
      h.style.gridColumn = String(h._col + 1);
    }
  }
  const filas = hijos.map((h) => Math.max(1, Math.ceil(
    (h.getBoundingClientRect().height + hueco) / MOSAICO_FILA)));
  const ancha = (h) => h.classList.contains('bloque-ancho');
  if (repartir || hijos.some((h) => !ancha(h) && h._col === undefined)) {
    // Por tramos: las tarjetas que hay entre dos de ancho completo se reparten juntas.
    let tramo = [];
    const cerrar = () => {
      const cols = repartirTramo(tramo.map((i) => filas[i]));
      tramo.forEach((i, k) => { hijos[i]._col = cols[k]; });
      tramo = [];
    };
    hijos.forEach((h, i) => {
      if (ancha(h)) cerrar();
      else tramo.push(i);
    });
    cerrar();
  }
  const fondo = [0, 0];
  hijos.forEach((h, i) => {
    if (ancha(h)) {
      const inicio = Math.max(...fondo);
      h.style.gridRow = `${inicio + 1} / span ${filas[i]}`;
      fondo.fill(inicio + filas[i]);
      return;
    }
    h.style.gridColumn = String(h._col + 1);
    h.style.gridRow = `${fondo[h._col] + 1} / span ${filas[i]}`;
    fondo[h._col] += filas[i];
  });
}

// En qué columna va cada tarjeta de un tramo, dadas sus alturas (en filas de la rejilla).
// Mandar cada una a la columna más baja deja el final del tramo desigualado, y ese
// escalón es un hueco justo encima de la tarjeta de ancho completo que viene después. Así
// que se prueban todos los repartos que no desordenan la lectura —cada tarjeta empieza a
// la altura de la anterior, o como mucho `MOSAICO_TOLERANCIA` px más arriba— y gana el
// que acaba con las columnas más igualadas; con empate, el que sube antes las tarjetas.
// Sin esa holgura, exigir que ninguna empiece más arriba que la anterior dejaba el mismo
// escalón de 200 px que se quería quitar. Son ocho tarjetas como mucho: 256
// combinaciones, nada. Por si acaso, con muchas más se queda en lo de siempre.
const MOSAICO_TRAMO_MAX = 12;
const MOSAICO_TOLERANCIA = 200;

function repartirTramo(altos) {
  const n = altos.length;
  if (n > MOSAICO_TRAMO_MAX) {
    const fondo = [0, 0];
    return altos.map((a) => {
      const c = fondo[1] < fondo[0] ? 1 : 0;
      fondo[c] += a;
      return c;
    });
  }
  const holgura = MOSAICO_TOLERANCIA / MOSAICO_FILA;
  const cols = new Array(n);
  let mejor = null;
  const probar = (i, f0, f1, ultimo, suma) => {
    if (mejor && Math.max(f0, f1) > mejor.fin) return;
    if (i === n) {
      const fin = Math.max(f0, f1);
      if (!mejor || fin < mejor.fin || (fin === mejor.fin && suma < mejor.suma)) {
        mejor = { fin, suma, cols: cols.slice() };
      }
      return;
    }
    // La izquierda primero: con todo igual, por ahí se empieza a leer.
    for (const c of [0, 1]) {
      const inicio = c === 0 ? f0 : f1;
      if (inicio < ultimo - holgura) continue;
      cols[i] = c;
      probar(i + 1, c === 0 ? f0 + altos[i] : f0, c === 1 ? f1 + altos[i] : f1,
             inicio, suma + inicio);
    }
  };
  probar(0, 0, 0, 0, 0);
  return mejor ? mejor.cols : [];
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
function columnasDeTramos(tramos, unidad, serie, alPulsar = null, { medianaIndice = -1 } = {}) {
  return columnas(tramos.map((t, i) => ({
    etiqueta: etiquetaTramo(t, unidad),
    titulo: tituloTramo(t, unidad),
    valor: t.expedientes,
    alPulsar: alPulsar && t.expedientes ? () => alPulsar(i, t) : null,
    pista: pistaVer(t.expedientes),
  })), { serie, etiquetarTodo: true, medianaIndice, mostrarPct: true });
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

// Un órgano por fila y los doce meses, con la cifra dentro de cada celda que no es cero
// y el total a la derecha. Con `alPulsar(organo, mes)` (mes de 0 a 11), cada celda lleva a
// sus expedientes.
function mapaCalor(filas, maximo, ambito = '', alPulsar = null, { mesActual = null } = {}) {
  const esc = escalaLineal(maximo);
  const rejilla = crear('div', 'calor calor-con-total');
  rejilla.appendChild(crear('span', ''));
  MESES_CORTOS.forEach((m, i) => {
    rejilla.appendChild(crear('span', mesActual === i ? 'calor-mes calor-actual' : 'calor-mes', m));
  });
  rejilla.appendChild(crear('span', 'calor-mes calor-total-cab', 'Total'));
  for (const f of filas) {
    const nombre = crear('span', 'calor-organo');
    nombre.appendChild(enlaceFicha(f.organo, 'organismo', f.organo, ambito));
    nombre.title = f.organo;
    rejilla.appendChild(nombre);
    f.meses.forEach((n, i) => {
      const clase = `calor-celda ${esc.pasoDe(n)}${mesActual === i ? ' calor-actual' : ''}`;
      const celda = crear('span', clase, n ? String(n) : '');
      celda.tabIndex = 0;
      if (alPulsar && n) hacerPulsable(celda, () => alPulsar(f.organo, i));
      conTooltip(celda, `${f.organo} · ${MESES_CORTOS[i]}`,
                 [{ valor: fmtEntero(n), nombre: n === 1 ? 'expediente' : 'expedientes' }],
                 alPulsar && n ? pistaVer(n) : '');
      rejilla.appendChild(celda);
    });
    rejilla.appendChild(crear('span', 'calor-total', fmtEntero(f.total)));
  }
  const caja = crear('div', 'mapa');
  caja.appendChild(rejilla);
  caja.appendChild(leyendaEscala(esc, fmtEntero));
  return caja;
}

// Los doce meses que vienen, con cuántos contratos acaban en cada uno y de quién son. Con
// `alPulsar(mes)` ('AAAA-MM'), cada mes con algo lleva a esos contratos.
// Con `cerca`, los primeros meses van en color y el resto en gris: son los que urgen.
function calendarioRenovaciones(porMes, alPulsar = null, { cerca = 0 } = {}) {
  return columnas(porMes.map((m, i) => {
    const mes = Number(m.mes.slice(5, 7));
    const etiqueta = MESES_CORTOS[mes - 1] + (mes === 1 ? ` ${m.mes.slice(2, 4)}` : '');
    return {
      etiqueta,
      titulo: `${MESES_CORTOS[mes - 1]} ${m.mes.slice(0, 4)}`,
      valor: m.contratos,
      apagada: cerca > 0 && i >= cerca,
      detalle: m.incumbentes.length
        ? 'incumbentes: ' + m.incumbentes.map((x) => `${nombreEmpresa(x.empresa)} (${x.contratos})`).join(', ')
        : '',
      alPulsar: alPulsar && m.contratos ? () => alPulsar(m.mes) : null,
      pista: pistaVer(m.contratos),
    };
  }), { serie: 'contratos que vencen', etiquetarTodo: true, sinEje: cerca > 0 });
}
