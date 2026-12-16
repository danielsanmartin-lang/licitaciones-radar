'use strict';

// --- Los bloques ------------------------------------------------------------------

let vistaTerritorio = { adjudicadas: 'mapa', activas: 'mapa' };

function indiceTramoMediana(tramos, valor) {
  if (valor === null || valor === undefined || !tramos || !tramos.length) return -1;
  return tramos.findIndex((t) => (t.hasta === null || valor < t.hasta) && valor >= t.desde);
}

// El salto es directo y no suave: medido, el desplazamiento suave de `.cuerpo` no avanza
// en el WebKit de la app y el clic parecía no hacer nada. A cambio, la tarjeta de destino
// se ilumina un momento, que es lo que dice adónde se ha llegado.
function irAAncla(ancla, { esBloque = true } = {}) {
  const destino = $(esBloque ? `bloque-${ancla}` : ancla);
  if (!destino) return;
  const cuerpo = $('cuerpo');
  const barra = $('analitica-barra');
  const margen = barra ? barra.offsetHeight + 12 : 16;
  const salto = destino.getBoundingClientRect().top - cuerpo.getBoundingClientRect().top;
  cuerpo.scrollTop += salto - margen;
  if (esBloque) {
    destino.classList.remove('destacado');
    void destino.offsetWidth;  // para que la animación vuelva a empezar si se repite el clic
    destino.classList.add('destacado');
  }
}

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
    const valCurso = curso[mm];
    const puedeProyectar = enCurso && valCurso !== undefined
      && d.dias_con_datos >= 5 && d.dias_del_mes && d.dias_con_datos < d.dias_del_mes;
    const proyeccion = puedeProyectar
      ? Math.round(valCurso * d.dias_del_mes / d.dias_con_datos) : undefined;
    return {
      etiqueta: mes + (enCurso ? '*' : ''),
      titulo: mes + (enCurso ? ' (en curso)' : ''),
      valor: hayMedia ? (media[mm] || 0) : (valCurso || 0),
      valor2: hayMedia ? valCurso : undefined,
      parcial: enCurso && !hayMedia,
      parcial2: enCurso && hayMedia,
      proyeccion,
      alPulsar: total[mm] ? () => irADesglose({
        origen: 'analitica', bloque: 'calendario', clave: mm,
        titulo: 'Cuándo sale el trabajo', elemento: MESES_LARGOS[i] }) : null,
      pista: hayMedia || total[mm] !== (valCurso || 0)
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
             `${d.dias_del_mes} días), así que no entra en la media. El tramo discontinuo ` +
             'marca el dato parcial y el punto hueco el ritmo estimado a fin de mes.');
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
                            elemento: tituloTramo(t, fmtImporteCorto) }),
    { medianaIndice: indiceTramoMediana(d.tramos, d.mediana) }));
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
  conAyuda(titular(el, `${fmtDecimal(d.mediana)} %`,
          `de baja mediana · sobre ${d.comparables.toLocaleString('es-ES')} adjudicaciones`),
    AYUDA_BAJA);
  el.appendChild(columnasDeTramos(d.tramos, (v) => `${v} %`, 'expedientes',
    (i, t) => irADesglose({ origen: 'analitica', bloque: 'baja', clave: i,
                            titulo: 'Importe al que se cierran',
                            elemento: tituloTramo(t, (v) => `${v} %`, 'baja ') }),
    { medianaIndice: indiceTramoMediana(d.tramos, d.mediana) }));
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
                            elemento: tituloTramo(t, (v) => `${v} días`) }),
    { medianaIndice: indiceTramoMediana(d.tramos, d.mediana_dias) }));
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
                            elemento: tituloTramo(t, (v) => `${v} días`) }),
    { medianaIndice: indiceTramoMediana(d.tramos, d.mediana_dias) }));
  const m = metodo(el);
  nota(m, `Medido sobre ${d.expedientes.toLocaleString('es-ES')} expedientes que ` +
          'recorrieron los dos hitos con fecha publicada por la fuente.');
  return el;
}

function pintarDuracion(d) {
  const el = bloqueAnalitica('Duración y prórrogas',
    '¿Cuánto duran estos contratos y con qué frecuencia incluyen prórroga?', 'duracion');
  if (!d || !d.suficiente) {
    return insuficiente(el, `${(d && d.minimo_expedientes) || 20} expedientes con duración`, 'datos');
  }
  const medTxt = Number.isInteger(d.mediana_meses)
    ? String(d.mediana_meses) : fmtDecimal(d.mediana_meses, 1);
  titular(el, `${medTxt} meses`,
          `de duración mediana · la mitad entre ${fmtDecimal(d.p25, 0)} y ${fmtDecimal(d.p75, 0)} · ${d.pct_prorroga} % con prórroga`);
  el.appendChild(columnasDeTramos(d.tramos, (v) => `${v} m`, 'expedientes',
    (i, t) => irADesglose({ origen: 'analitica', bloque: 'duracion', clave: i,
                            titulo: 'Duración y prórrogas',
                            elemento: tituloTramo(t, (v) => `${v} meses`) }),
    { medianaIndice: indiceTramoMediana(d.tramos, d.mediana_meses) }));
  const filas = [
    ['Contratos con prórroga prevista',
      `${d.pct_prorroga} % (${fmtEntero(d.con_prorroga)} de ${fmtEntero(d.expedientes)})`, true],
  ];
  if (d.mediana_prorroga_meses !== null && d.mediana_prorroga_meses !== undefined) {
    filas.push(['Prórroga mediana cuando se publica',
      `${fmtDecimal(d.mediana_prorroga_meses, Number.isInteger(d.mediana_prorroga_meses) ? 0 : 1)} meses`, true]);
  }
  tablaEscueta(el, filas);
  const m = metodo(el);
  nota(m, `Medido sobre ${fmtEntero(d.con_duracion)} de ${fmtEntero(d.expedientes)} expedientes ` +
          'con duración publicada.');
  if (d.excluidos && d.excluidos.length) {
    tablaEscueta(m, d.excluidos.map((e) => [e.motivo, fmtEntero(e.expedientes), true]));
  }
  return el;
}

function pintarDesiertas(d) {
  const el = bloqueAnalitica('Sin adjudicar (desiertas o anuladas)',
    '¿Cuántos expedientes cerrados se quedan sin ganador, y en qué importes?', 'desiertas');
  if (!d || !d.suficiente) {
    return insuficiente(el, `${(d && d.minimo_expedientes) || 20} expedientes cerrados`, 'datos');
  }
  titular(el, `${fmtDecimal(d.pct_sin_ganador)} %`,
          `sin adjudicar · ${fmtEntero(d.desiertas)} desiertas/desistidas y ` +
          `${fmtEntero(d.anuladas)} anuladas de ${fmtEntero(d.cerrados)} cerrados`);
  const verDesiertas = (clave, elemento) => () => irADesglose({
    origen: 'analitica', bloque: 'desiertas', clave,
    titulo: 'Sin adjudicar (desiertas o anuladas)', elemento });
  el.appendChild(barraApilada([
    { nombre: 'Resueltas sin adjudicatario', valor: d.desiertas, clase: 'serie-2',
      pista: pistaVer(d.desiertas),
      alPulsar: d.desiertas ? verDesiertas('desiertas', 'Resueltas sin adjudicatario') : null },
    { nombre: 'Anuladas', valor: d.anuladas, clase: 'serie-5',
      pista: pistaVer(d.anuladas),
      alPulsar: d.anuladas ? verDesiertas('anuladas', 'Anuladas') : null },
    { nombre: 'Adjudicadas o formalizadas', valor: d.adjudicadas, clase: 'serie-gris' },
  ]));
  const tramosCon = (d.por_tramo_importe || []).filter((t) => t.cerrados > 0);
  if (tramosCon.length) {
    const lista = crear('div', 'bloque-lista');
    lista.appendChild(crear('h4', '', 'Tasa sin ganador por importe'));
    tablaEscueta(lista, d.por_tramo_importe.map((t, i) => [
      tituloTramo(t, fmtImporteCorto),
      t.cerrados ? `${fmtDecimal(t.pct)} % (${fmtEntero(t.sin_ganador)}/${fmtEntero(t.cerrados)})` : '—',
      true,
      t.sin_ganador ? verDesiertas(`tramo:${i}`, `Sin adjudicar · ${tituloTramo(t, fmtImporteCorto)}`) : null,
    ]));
    el.appendChild(lista);
  }
  const m = metodo(el);
  nota(m, 'En PLACSP el estado «resuelta» incluye tanto formalizaciones como desiertas o ' +
          'desistimientos: se cuentan como sin adjudicar las anuladas y las resueltas que ' +
          'no publican adjudicatario en ningún anuncio.');
  return el;
}

function pintarRenovaciones(d, mercado) {
  const el = bloqueAnalitica('A quién llamo antes del pliego',
    '¿Quién tiene un contrato acabándose antes de que salga el pliego nuevo?', 'renovaciones',
    { alcance: 'Siempre a hoy' });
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
    enlace.addEventListener('click', () => {
      perfilVencimiento = ambitoAnalitica.startsWith('perfil:') ? ambitoAnalitica.slice(7) : '';
      if ($('vencimientos-perfil')) $('vencimientos-perfil').value = perfilVencimiento;
      mostrarVista('vencimientos');
    });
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

// Unifica mapa, barras por importe y barras por número en una sola tarjeta con selector.
function pintarTerritorio(d, { titulo, pregunta, ancla, bloque, claveEstado, alcance = '' }) {
  const seg = crear('div', 'segmentos');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Modo de visualización');
  const cuerpo = crear('div', 'territorio-cuerpo');
  const modos = [
    ['mapa', 'Mapa'],
    ['importe', 'Importe'],
    ['recuento', 'Expedientes'],
  ];

  const pintarModo = (modo) => {
    vistaTerritorio[claveEstado] = modo;
    for (const b of seg.querySelectorAll('button')) {
      const activo = b.dataset.modo === modo;
      b.classList.toggle('activo', activo);
      b.setAttribute('aria-pressed', activo ? 'true' : 'false');
    }
    cuerpo.textContent = '';

    if (modo === 'recuento') {
      if (!d.recuento.length) {
        nota(cuerpo, 'No hay ningún expediente con comunidad en este periodo.');
        return;
      }
      const tope = Math.max(1, ...d.recuento.map((c) => c.expedientes));
      const caja = crear('div', 'territorio-barras etiquetas-anchas');
      for (const c of d.recuento) {
        caja.appendChild(filaBarra(c.ccaa, 100 * c.expedientes / tope,
                                  c.expedientes.toLocaleString('es-ES'),
                                  { pista: pistaVer(c.expedientes),
                                    alPulsar: () => verComunidad(bloque, titulo, c.ccaa) }));
      }
      cuerpo.appendChild(caja);
      const m = metodo(cuerpo);
      if (d.excluidos.length) {
        const n = d.excluidos.length;
        const aparta = n === 1
          ? 'incluido el contrato que las vistas de importe apartan'
          : `incluidos los ${n} contratos que las vistas de importe apartan`;
        nota(m, `Aquí cuentan los ${d.expedientes_contados.toLocaleString('es-ES')} ` +
                `expedientes con comunidad, ${aparta} de su escala.`);
      }
      nota(m, d.sin_comunidad
        ? `${d.sin_comunidad.toLocaleString('es-ES')} expedientes no traen comunidad —TED no ` +
          'publica región— y no entran en el reparto.'
        : 'Todos los expedientes del periodo traen comunidad.');
      return;
    }

    if (!d.comunidades.length) {
      nota(cuerpo, 'No hay ningún expediente con comunidad e importe en este periodo.');
      return;
    }

    if (modo === 'mapa') {
      const valores = {};
      for (const c of d.comunidades) {
        valores[c.ccaa] = {
          valor: c.importe, n: c.expedientes,
          detalle: `${fmtEntero(c.expedientes)} ${c.expedientes === 1 ? 'expediente' : 'expedientes'}`,
        };
      }
      cuerpo.appendChild(mapaBaldosas(valores, {
        formato: fmtImporteCorto,
        alPulsar: (ccaa) => verComunidad(bloque, titulo, ccaa),
      }));
    } else {
      const tope = Math.max(1, ...d.comunidades.map((c) => c.importe));
      const caja = crear('div', 'territorio-barras etiquetas-anchas');
      for (const c of d.comunidades) {
        caja.appendChild(filaBarra(c.ccaa, 100 * c.importe / tope,
                                  `${fmtImporteCorto(c.importe)} · ${c.expedientes}`,
                                  { pista: pistaVer(c.expedientes),
                                    alPulsar: () => verComunidad(bloque, titulo, c.ccaa) }));
      }
      cuerpo.appendChild(caja);
    }

    const m = metodo(cuerpo);
    if (d.excluidos.length) {
      const n = d.excluidos.length;
      const uno = n === 1;
      const pct = Math.round(100 * d.importe_excluido / d.importe_con_excluidos);
      nota(cuerpo, `Fuera de la escala, ${uno ? 'un contrato' : `${n} contratos`} de más de ` +
                   `${fmtImporteCorto(d.importe_maximo)}: con ${uno ? 'él' : 'ellos'} el total es ` +
                   `${fmtImporteCorto(d.importe_con_excluidos)}, y el ${pct} % del dinero ` +
                   `está ${uno ? 'en ese contrato' : `en esos ${n}`}.`);
      tablaEscueta(m, d.excluidos.map((e) => [
        `${e.ccaa} · ${(e.objeto || '(sin objeto)').slice(0, 55)} — su comunidad suma en ` +
        `realidad ${fmtImporteCorto(e.total_de_su_comunidad)}`,
        fmtImporteCorto(e.importe), true, e.id ? () => abrirPanel(e.id) : null,
      ]));
      nota(m, `Se ${uno ? 'aparta' : 'apartan'} de la escala porque son continentes ` +
              `(sistemas dinámicos o acuerdos marco). Sin ellos la suma es ${fmtImporteCorto(d.importe_en_barras)}.`);
    } else {
      nota(m, `Total repartido: ${fmtImporteCorto(d.importe_con_excluidos)}. Ningún ` +
              `contrato pasa de ${fmtImporteCorto(d.importe_maximo)}.`);
    }
    if (d.sin_comunidad) {
      nota(m, `${d.sin_comunidad.toLocaleString('es-ES')} expedientes no traen comunidad ` +
              '—TED no publica región— y no entran en el reparto.');
    }
  };

  for (const [clave, texto] of modos) {
    const b = crear('button', '', texto);
    b.type = 'button';
    b.dataset.modo = clave;
    b.addEventListener('click', () => pintarModo(clave));
    seg.appendChild(b);
  }

  const el = bloqueAnalitica(titulo, pregunta, ancla, { alcance, controles: seg });
  el.appendChild(cuerpo);
  pintarModo(vistaTerritorio[claveEstado] || 'mapa');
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

function pintarEstacionalidad(d) {
  const el = bloqueAnalitica('Cuándo publica cada uno',
    '¿En qué meses saca sus expedientes cada uno de los que más compran?', 'estacionalidad');
  if (!d.organos.length) {
    nota(el, 'Nada con órgano publicado en este periodo.');
    return el;
  }
  el.appendChild(mapaCalor(d.organos, d.maximo, ambitoAnalitica, (organo, i) => irADesglose({
    origen: 'analitica', bloque: 'estacionalidad', clave: String(i + 1).padStart(2, '0'),
    nombre: organo, titulo: `Cuándo publica · ${organo}`, elemento: MESES_LARGOS[i] }),
    { mesActual: new Date().getMonth() }));
  const m = metodo(el);
  nota(m, `Los ${d.organos.length} órganos con más expedientes de ${fmtEntero(d.distintos)}, ` +
          'por el mes de la primera publicación de cada expediente, sumando los años del ' +
          'periodo de arriba. La columna resaltada es el mes actual. Pulsa un órgano o una celda.');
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
    '¿Quién se lleva más expedientes cada año, y quién crece y quién se cae?', 'cuota',
    { alcance: `Desde ${d.siempre_desde}` });
  if (!d.suficiente) return insuficiente(el, d.minimo_expedientes, 'adjudicación');
  if (d.concentracion_top5 !== null && d.concentracion_top5 !== undefined) {
    const tipoM = d.concentracion_top5 >= 60 ? 'muy concentrado'
      : d.concentracion_top5 >= 35 ? 'moderadamente concentrado' : 'fragmentado';
    titular(el, `${fmtDecimal(d.concentracion_top5)} %`,
            `concentran las 5 primeras en ${d.anio_concentracion} · mercado ${tipoM}`);
  }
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
  const serieTxt = (porAnio) => porAnio
    .filter((a) => a.cuota !== null && a.cuota !== undefined)
    .map((a) => `${a.anio.slice(2)}: ${fmtDecimal(a.cuota, 0)}%`)
    .join(' → ');
  const lista = crear('ul', 'cuota-leyenda');
  d.empresas.forEach((e, k) => {
    const li = crear('li');
    li.appendChild(crear('span', `muestra rect ${SERIES_CUOTA[k]}`));
    const nombre = crear('span', 'apilada-nombre');
    nombre.appendChild(enlaceFicha(e.empresa, 'competidor', e.empresa, ambitoAnalitica));
    li.appendChild(nombre);
    li.appendChild(crear('span', 'cuota-evolucion', serieTxt(e.por_anio)));
    li.appendChild(crear('strong', '', `${fmtDecimal(e.por_anio[ultimo].cuota)} %`));
    li.appendChild(crear('span', 'variacion', textoVariacion(e.variacion, anterior)));
    lista.appendChild(li);
  });
  const li = crear('li');
  li.appendChild(crear('span', 'muestra rect serie-gris'));
  li.appendChild(crear('span', 'apilada-nombre',
    `Otras ${fmtEntero(d.empresas_distintas - d.empresas.length)} empresas`));
  li.appendChild(crear('span', 'cuota-evolucion', serieTxt(d.otros)));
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
    el.appendChild(crear('h4', '', 'Los incumbentes, y qué porcentaje de renovaciones retuvieron'));
    for (const x of d.incumbentes) {
      el.appendChild(filaBarraProporcion(x.empresa, x.retenidos, x.contratos,
        { alPulsar: () => abrirFicha('competidor', x.empresa, ambitoAnalitica) }));
    }
  }
  if (d.organos_que_cambian.length) {
    el.appendChild(crear('h4', '', 'Los organismos que más cambian de proveedor'));
    for (const x of d.organos_que_cambian) {
      el.appendChild(filaBarraProporcion(x.organo, x.cambios, x.renovaciones,
        { alPulsar: () => abrirFicha('organismo', x.organo, ambitoAnalitica) }));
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
    'consultas', { alcance: 'Todo el mercado' });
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
function irDesdeCartera(etiqueta, params, { vivas = false, orden = null, estado = '' } = {}) {
  kpiActivo = null;
  cierranEnDias = '';
  sinVencidas = '';
  soloNovedades = false;
  $('tab-novedades').classList.remove('activo');
  ponerConPlazo(false);
  $('q').value = '';
  $('estado').value = estado;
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
    '¿Esto es un pipeline o un archivo histórico?', 'cartera', { alcance: 'Siempre a hoy' });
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
  el.appendChild(columnas(d.tramos.map((t, i) => ({
    etiqueta: t.etiqueta, valor: t.expedientes,
    alPulsar: t.expedientes ? () => irADesglose({
      origen: 'analitica', bloque: 'competencia', clave: i,
      titulo: '¿Cuántos compiten?', elemento: t.etiqueta }) : null,
    pista: pistaVer(t.expedientes),
  })), { serie: 'expedientes', etiquetarTodo: true, mostrarPct: true }));

  if (d.criterios_mezcla && d.criterios_mezcla.suficiente) {
    const cm = d.criterios_mezcla;
    el.appendChild(crear('h4', '', `Reparto típico de criterios (${fmtEntero(cm.expedientes)} pliegos)`));
    el.appendChild(barraApilada([
      { nombre: 'Precio', valor: Math.round(cm.precio * 10), clase: 'serie-2' },
      { nombre: 'Técnico automático', valor: Math.round(cm.tecnico_auto * 10), clase: 'serie-1' },
      { nombre: 'Juicio de valor', valor: Math.round(cm.subjetivo * 10), clase: 'serie-3' },
    ].filter((x) => x.valor > 0)));
  }

  const filas = [];
  if (d.comparables_precio > 0) {
    const pctTec = Math.round(100 * d.gana_tecnica / d.comparables_precio);
    filas.push(['Gana calidad técnica (no el más barato)',
      `${pctTec} % (${fmtEntero(d.gana_tecnica)} de ${fmtEntero(d.comparables_precio)})`, true]);
  }
  if (d.tecnica_por_peso && d.tecnica_por_peso.suficiente) {
    const tp = d.tecnica_por_peso;
    filas.push(['Gana técnica si precio < 60 % vs. ≥ 60 %',
      `${tp.precio_bajo.pct} % frente a ${tp.precio_alto.pct} %`, true]);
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
  if (d.dispersion && d.dispersion.suficiente) {
    filas.push(['Brecha entre oferta más alta y más baja',
      `${fmtDecimal(d.dispersion.mediana)} % (mitad entre ${fmtDecimal(d.dispersion.p25)} y ${fmtDecimal(d.dispersion.p75)} %)`, true]);
  }
  if (filas.length) tablaEscueta(el, filas);

  const bajasValidas = (d.baja_por_ofertas || []).filter((b) => b.baja_mediana !== null);
  if (bajasValidas.length >= 2) {
    const sub = crear('div', 'bloque-lista');
    sub.appendChild(conAyuda(crear('h4', '', 'Baja mediana según nº de ofertas'), AYUDA_BAJA));
    tablaEscueta(sub, bajasValidas.map((b) => [
      b.etiqueta, `${fmtDecimal(b.baja_mediana)} % (${fmtEntero(b.comparables)} adj.)`, true,
    ]));
    el.appendChild(sub);
  }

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
      `${fmtEntero(x.expedientes)} (${pct} %)`,
      { apilada: true, pista: pistaVer(x.expedientes),
        alPulsar: () => irADesglose({
          origen: 'analitica', bloque: 'niveles-admin', clave: x.nivel,
          titulo: '¿Qué administración compra?', elemento: x.nivel }) }));
  }
  const m = metodo(el);
  nota(m, `${fmtEntero(d.con_nivel)} expedientes clasificados según el tipo de poder adjudicador ` +
          'y la jerarquía del órgano en PLACSP' +
          (d.sin_nivel ? ` (${fmtEntero(d.sin_nivel)} sin clasificar).` : '.'));
  return el;
}

const ETIQUETAS_ACTIVIDAD = {
  presentada: { nombre: 'Presentadas', clase: 'serie-3' },
  siguiendo: { nombre: 'En seguimiento', clase: 'serie-1' },
  vista: { nombre: 'Vistas', clase: 'serie-4' },
  nuevo: { nombre: 'Sin revisar', clase: 'serie-2' },
  descartado: { nombre: 'Descartadas', clase: 'serie-gris' },
};

function pintarActividad(d) {
  const el = bloqueAnalitica('Tu actividad en el radar',
    '¿Qué proporción del mercado estás siguiendo, presentando o descartando, y por qué?',
    'actividad', { alcance: 'Siempre a hoy' });
  if (!d || !d.total) {
    nota(el, 'Todavía no hay expedientes revisados en este ámbito.');
    return el;
  }
  titular(el, fmtEntero(d.total), 'expedientes evaluados en total (incluidos descartados)');
  el.appendChild(barraApilada(d.estados.map((s) => ({
    nombre: ETIQUETAS_ACTIVIDAD[s.clave].nombre,
    valor: s.expedientes,
    clase: ETIQUETAS_ACTIVIDAD[s.clave].clase,
    pista: 'Ver en la Bandeja',
    alPulsar: () => irDesdeCartera(
      ETIQUETAS_ACTIVIDAD[s.clave].nombre.toLowerCase(), {}, { vivas: false, estado: s.clave },
    ),
  }))));
  if (d.motivos_descarte && d.motivos_descarte.length) {
    el.appendChild(crear('h4', '', 'Por qué se descartan'));
    const tope = Math.max(1, ...d.motivos_descarte.map((x) => x.expedientes));
    for (const x of d.motivos_descarte) {
      el.appendChild(filaBarra(x.motivo, 100 * x.expedientes / tope,
        fmtEntero(x.expedientes), { apilada: true }));
    }
  }
  return el;
}

function pintarComparativaPerfiles(d) {
  if (!d || d.modo !== 'tabla' || !d.perfiles || d.perfiles.length < 2) return null;
  const el = bloqueAnalitica('Comparativa entre tus perfiles',
    '¿Qué línea tiene más volumen, mejor tamaño de contrato o menos competencia?',
    'comparativa-perfiles');
  const tabla = crear('table', 'tabla-escueta tabla-comparada tabla-perfiles');
  const thead = document.createElement('thead');
  const headTr = document.createElement('tr');
  for (const [txt, num] of [
    ['Perfil', false], ['Exp.', true], ['Abiertas', true],
    ['Importe med.', true], ['Baja med.', true], ['Plazo', true], ['1 oferta', true],
  ]) {
    headTr.appendChild(ayudaSiBaja(crear('th', num ? 'num' : '', txt), txt));
  }
  thead.appendChild(headTr);
  tabla.appendChild(thead);
  const tbody = document.createElement('tbody');
  for (const p of d.perfiles) {
    const tr = document.createElement('tr');
    tr.appendChild(crear('td', '', p.perfil));
    tr.appendChild(crear('td', 'num', fmtEntero(p.expedientes)));
    tr.appendChild(crear('td', 'num', fmtEntero(p.abiertas)));
    tr.appendChild(crear('td', 'num', fmtImporteCorto(p.importe_mediano)));
    tr.appendChild(crear('td', 'num', p.baja_mediana !== null ? `${fmtDecimal(p.baja_mediana)} %` : '—'));
    tr.appendChild(crear('td', 'num', p.plazo_mediano !== null ? `${p.plazo_mediano} d` : '—'));
    tr.appendChild(crear('td', 'num', p.pct_oferta_unica !== null ? `${p.pct_oferta_unica} %` : '—'));
    hacerPulsable(tr, () => {
      const valor = `perfil:${p.perfil}`;
      if ([...$('analitica-perfil').options].some((o) => o.value === valor)) {
        ambitoAnalitica = valor;
        $('analitica-perfil').value = valor;
        cargarAnalitica();
      }
    });
    tr.title = `Filtrar Analítica al perfil «${p.perfil}»`;
    tbody.appendChild(tr);
  }
  tabla.appendChild(tbody);
  el.appendChild(tabla);
  nota(el, 'Pulsa cualquier perfil para ver toda la Analítica filtrada por él.');
  return el;
}

function pintarCifrasClave(d) {
  const fila = crear('div', 'cifras-clave');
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
    d.competencia && d.competencia.suficiente && ['Competencia',
     `${fmtDecimal(d.competencia.mediana)} ofertas`,
     `${d.competencia.pct_oferta_unica} % con oferta única`, 'competencia'],
    d.incumbentes && d.incumbentes.suficiente && ['Incumbente repite',
     `${Math.round(100 * d.incumbentes.repite / d.incumbentes.renovaciones)} %`,
     `en ${fmtEntero(d.incumbentes.renovaciones)} renovaciones`, 'incumbentes'],
    ['Vencen pronto', d.renovaciones.expedientes.toLocaleString('es-ES'),
     `en ${d.renovaciones.meses} meses`, 'renovaciones'],
  ].filter(Boolean);
  const comparado = comparacionCifras(d);
  for (const [etiqueta, valor, pie, ancla] of cifras) {
    const b = crear('button', 'cifra-clave');
    b.appendChild(ayudaSiBaja(crear('span', 't', etiqueta), etiqueta));
    b.appendChild(crear('span', 'n', valor));
    b.appendChild(crear('span', 's', pie));
    if (comparado[ancla]) b.appendChild(crear('span', 'comparado', comparado[ancla]));
    b.addEventListener('click', () => irAAncla(ancla));
    fila.appendChild(b);
  }
  return fila;
}

// «Lo que va de año» frente a las mismas fechas del año anterior. Si no hay comparación
// interanual y se mira un perfil individual, enseña de referencia el total de tus perfiles.
function comparacionCifras(d) {
  const c = d.comparacion;
  if (c) {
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
  const ref = d.comparativa_perfiles && d.comparativa_perfiles.modo === 'referencia'
    ? d.comparativa_perfiles.referencia : null;
  if (!ref) return {};
  const etiq = 'todos tus perfiles';
  const salida = {};
  if (ref.importe_mediano) salida.importes = `${etiq}: ${fmtImporteCorto(ref.importe_mediano)}`;
  if (ref.baja_mediana !== null && d.baja.suficiente) {
    salida.baja = `${etiq}: ${fmtDecimal(ref.baja_mediana)} %`;
  }
  if (ref.plazo_mediano !== null && d.plazo.suficiente) {
    salida.plazo = `${etiq}: ${ref.plazo_mediano} días`;
  }
  if (ref.ciclo_mediano !== null && d.ciclo.suficiente) {
    salida.ciclo = `${etiq}: ${ref.ciclo_mediano} días`;
  }
  if (ref.ofertas_mediana !== null && d.competencia && d.competencia.suficiente) {
    salida.competencia = `${etiq}: ${fmtDecimal(ref.ofertas_mediana)} ofertas`;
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
    : 'Calculando sobre el histórico…', { tipo: 'analitica' });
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
  if ($('analitica-capitulos')) $('analitica-capitulos').textContent = '';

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

  // Cada capítulo, sus tarjetas en orden; el mosaico las reparte en dos columnas sin
  // huecos (ver `mosaico`). Las de doce meses van a todo el ancho, y por eso al principio
  // o al final de su capítulo: en medio partirían el mosaico y dejarían un escalón encima.
  const capitulos = [
    {
      id: 'cap-ritmo',
      titulo: 'Ritmo, importes y plazos',
      bloques: [
        aTodoAncho(pintarCalendario(d.calendario)),
        pintarImportes(d.importes), pintarBaja(d.baja),
        pintarPlazo(d.plazo), pintarCiclo(d.ciclo),
        d.duracion ? pintarDuracion(d.duracion) : null,
        d.desiertas ? pintarDesiertas(d.desiertas) : null,
      ],
    },
    {
      id: 'cap-territorio',
      titulo: 'Territorio',
      bloques: [
        pintarTerritorio(d.comunidades.adjudicadas, {
          titulo: 'Dónde se ha adjudicado',
          pregunta: '¿Dónde se ha repartido el dinero y cuántas operaciones se cierran?',
          ancla: 'comunidades-adjudicadas',
          bloque: 'comunidades-adjudicadas',
          claveEstado: 'adjudicadas',
        }),
        pintarTerritorio(d.comunidades.activas, {
          titulo: 'Dónde queda dinero en juego',
          pregunta: '¿Dónde hay presupuesto o pliegos con el plazo todavía abierto?',
          ancla: 'comunidades-activas',
          bloque: 'comunidades-activas',
          claveEstado: 'activas',
          alcance: 'Siempre a hoy',
        }),
      ],
    },
    {
      id: 'cap-actores',
      titulo: 'Actores y competencia',
      bloques: [
        pintarOrganos(d.organos, g.mercado), pintarAdjudicatarios(d.adjudicatarios),
        d.niveles_admin ? pintarNivelesAdmin(d.niveles_admin) : null,
        d.competencia ? pintarCompetencia(d.competencia) : null,
        pintarCpv(d.cpv), pintarProcedimiento(d.procedimiento),
        aTodoAncho(pintarCuota(d.cuota)),
        aTodoAncho(pintarEstacionalidad(d.estacionalidad)),
      ],
    },
    {
      id: 'cap-oportunidad',
      titulo: 'Oportunidad y cartera',
      bloques: [
        pintarConsultas(d.consultas), pintarIncumbentes(d.incumbentes),
        pintarRenovaciones(d.renovaciones, g.mercado),
        d.cartera ? pintarCartera(d.cartera) : null,
        d.actividad ? pintarActividad(d.actividad) : null,
        d.comparativa_perfiles ? pintarComparativaPerfiles(d.comparativa_perfiles) : null,
      ],
    },
  ];

  const navCaps = $('analitica-capitulos');
  for (const cap of capitulos) {
    const bloques = cap.bloques.filter(Boolean);
    if (!bloques.length) continue;
    const h = crear('h2', 'analitica-capitulo', cap.titulo);
    h.id = cap.id;
    cont.appendChild(h);
    if (navCaps) {
      const btn = crear('button', 'analitica-cap-btn', cap.titulo);
      btn.type = 'button';
      btn.addEventListener('click', () => irAAncla(cap.id, { esBloque: false }));
      navCaps.appendChild(btn);
    }
    cont.appendChild(mosaico(bloques));
  }
}
