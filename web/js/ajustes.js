'use strict';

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
// Lo que había en las cajas al pintarlas o al guardar, para saber si se ha tocado algo.
let ajustesGuardados = null;
const AVISO_SIN_GUARDAR = 'Tienes cambios sin guardar.';

function hayCambiosSinGuardar() {
  return Boolean($('lista-perfiles').querySelector('.perfil-caja'))
    && JSON.stringify(leerAjustes()) !== ajustesGuardados;
}

function pintarSinGuardar() {
  const hay = hayCambiosSinGuardar();
  $('descartar-cambios').hidden = !hay;
  // Deshecho a mano, el aviso sobra; cualquier otro («Guardado · …») se queda.
  if (hay) $('ajustes-aviso').textContent = AVISO_SIN_GUARDAR;
  else if ($('ajustes-aviso').textContent === AVISO_SIN_GUARDAR) $('ajustes-aviso').textContent = '';
}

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

// Se llama cada vez que se entra en la pestaña. Con cambios sin guardar no se vuelve a
// pintar: ir a mirar la Bandeja y volver borraba los términos escritos, sin decir nada.
// `descartar` los tira a propósito.
async function cargarAjustes({ descartar = false } = {}) {
  cargarAutomatica();
  if (!descartar && hayCambiosSinGuardar()) {
    pintarSinGuardar();
    return;
  }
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
  ajustesGuardados = JSON.stringify(leerAjustes());
  $('previsualizacion').hidden = true;
  $('ajustes-aviso').textContent = '';
  pintarSinGuardar();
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
  // Los del equipo sustituyen lo que hay en las cajas, y lo que no se ha guardado tampoco
  // quedaría en `perfiles.anterior.json`.
  if (accion === 'aplicar' && hayCambiosSinGuardar()) {
    resultado.hidden = false;
    resultado.textContent = 'Tienes cambios sin guardar abajo, y se perderían. Guárdalos o ' +
      'descártalos antes de usar los del equipo.';
    return;
  }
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
    await cargarAjustes({ descartar: true });
    $('ajustes-aviso').textContent = d.pendiente
      ? 'Términos del equipo guardados · se aplicarán en cuanto termine la búsqueda en curso'
      : `Términos del equipo aplicados · ${d.coincidencias.toLocaleString('es-ES')} coincidencias`;
    await cargarResumen();
    await cargarLista();
    return;
  }
  caja.hidden = true;
}

// --- Términos que quizá faltan ------------------------------------------------
//
// Añadir solo escribe el término en su caja, como si lo hubieras tecleado: quien decide es
// «Guardar y aplicar», y antes se puede ver qué cambiaría.

async function cargarSugerencias() {
  const cont = $('lista-sugerencias');
  const btn = $('buscar-sugerencias');
  btn.disabled = true;
  cont.textContent = '';
  cont.appendChild(crear('p', 'pista', 'Comparando con lo que se queda fuera… unos diez segundos.'));
  let d;
  try {
    const r = await fetch('/api/sugerencias-terminos');
    d = await r.json();
  } catch {
    d = { error: 'No se pudo contactar con el radar.' };
  } finally {
    btn.disabled = false;
  }
  cont.textContent = '';
  if (d.error) {
    cont.appendChild(crear('p', 'pista', d.error));
    return;
  }
  if (!d.perfiles.length) {
    cont.appendChild(crear('p', 'pista', 'Nada que proponer: no hay nada parecido fuera de la Bandeja.'));
    return;
  }
  for (const p of d.perfiles) {
    cont.appendChild(crear('h4', '', p.perfil));
    for (const s of p.sugerencias) cont.appendChild(pintarSugerencia(p.perfil, s));
  }
}

function pintarSugerencia(perfil, s) {
  const el = crear('div', 'sugerencia');
  el.appendChild(crear('p', 'sugerencia-terminos', s.terminos.map((t) => `«${t}»`).join(' · ')));
  const n = (v) => `${v.toLocaleString('es-ES')} expediente${v === 1 ? '' : 's'}`;
  el.appendChild(crear('p', 'pista', `Traería ${n(s.entran)} que hoy no ves · ` +
    (s.tipo === 'variante' ? `otras formas de escribir «${s.origen}»`
      : `sale en ${n(s.dentro)} de los que ya entran`)));

  const lista = crear('ul');
  for (const e of s.ejemplos) {
    const li = crear('li');
    li.append(enlaceObjeto(recortar(e.objeto, 110), e.id), crear('p', 'pista',
      [e.organo, e.importe_referencia ? fmtImporteCorto(e.importe_referencia) : '',
        fmtFecha(e.fecha_publicacion)].filter(Boolean).join(' · ')));
    lista.appendChild(li);
  }
  el.appendChild(lista);

  const botones = crear('div', 'botones');
  const boton = (texto, alPulsar) => {
    const b = crear('button', 'boton-sec', texto);
    b.type = 'button';
    b.addEventListener('click', alPulsar);
    botones.appendChild(b);
  };
  const anadir = (campo, donde) => {
    anadirTerminos(perfil, campo, s.terminos);
    el.textContent = '';
    el.appendChild(crear('p', 'pista', `Añadido a ${donde}: ${s.terminos.join(', ')}. ` +
      'Falta «Guardar y aplicar».'));
  };
  boton('Añadir', () => anadir('terminos_fuertes', 'los términos fuertes'));
  if (s.entran_ambiguo) {
    boton(`Añadir como ambiguo (${s.entran_ambiguo})`,
      () => anadir('terminos_debiles', 'los términos ambiguos'));
  }
  boton('No me sirve', async () => {
    try {
      const r = await fetch('/api/sugerencias-terminos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ perfil, terminos: s.terminos }),
      });
      if (!r.ok) throw new Error();
      el.remove();
    } catch {
      $('ajustes-aviso').textContent = 'No se ha podido guardar que no te sirve.';
    }
  });
  el.appendChild(botones);
  return el;
}

function anadirTerminos(perfil, campo, terminos) {
  const i = perfilesOriginales.findIndex((p) => p.nombre === perfil);
  const area = $('lista-perfiles').querySelector(
    `.perfil-caja[data-indice="${i}"] textarea[data-campo="${campo}"]`);
  const lineas = area.value.split('\n').filter((l) => l.trim() !== '');
  area.value = [...lineas, ...terminos.filter((t) => !lineas.includes(t))].join('\n');
  pintarSinGuardar();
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
  // Nodo a nodo y no como HTML: el objeto y el órgano los escribe quien publica el anuncio.
  const lista = (titulo, items) => {
    if (!items.length) return;
    const ul = crear('ul');
    ul.append(...items.map((x) => crear('li', '', `${recortar(x.objeto, 95)} — ${x.organo || ''}`)));
    caja.append(crear('h4', '', titulo), ul);
  };
  const avisos = (d.avisos || []).length
    ? `<h4>Cosas a tener en cuenta</h4><ul>${
        d.avisos.map((a) => `<li>${a}</li>`).join('')}</ul>`
    : '';
  caja.innerHTML =
    `Pasarías de <strong>${d.antes.toLocaleString('es-ES')}</strong> a ` +
    `<strong>${d.despues.toLocaleString('es-ES')}</strong> coincidencias ` +
    `(${d.entran} entran, ${d.salen} salen).` +
    avisos;
  lista('Ejemplos de lo que entraría', d.muestra_entran);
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
  ajustesGuardados = JSON.stringify(perfiles);
  pintarSinGuardar();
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
