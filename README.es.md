# Radar de Licitaciones

[English](README.md) · **Español**

Busca licitaciones y pliegos de la administración pública española relacionados con
**concienciación en ciberseguridad, formación, phishing simulado y protección del
correo electrónico**, más la **ciberseguridad en sentido amplio** —oficinas de
ciberseguridad, SOC, seguridad de la información, adecuación al ENS—, y los deja en
una bandeja para trabajarlos.

![La vista Analítica: importe mediano, baja mediana, licitaciones con una sola oferta, ritmo de publicación del año y contratos que vencen](docs/capturas/analitica.png)

| Bandeja: lo que encaja con tus términos | Vencimientos: a quién llamar antes de que salga el pliego |
| --- | --- |
| ![La Bandeja, con sus contadores, los filtros y la lista de licitaciones](docs/capturas/bandeja.png) | ![Calendario de contratos que vencen y, debajo, la lista](docs/capturas/vencimientos.png) |

<sub>Licitaciones reales ya publicadas. Los partners y las marcas de cada licitación son ejemplos, y los datos de contacto están difuminados.</sub>

No se conecta a ningún CRM ni a las notas de nadie. Todo vive en esta carpeta, así
que puedes copiarla, pasársela a un compañero por AirDrop o subirla a un repositorio
y funciona igual en cualquier Mac.

---

## Arranque en 30 segundos

Doble clic en **`Radar de Licitaciones.app`**.

Se abre como cualquier programa del Mac: su ventana, su icono en el Dock, su menú. Por
dentro arranca el servidor de Python, espera a que conteste y, antes de enseñar la
bandeja, hace dos cosas seguidas:

1. **Instala la versión nueva del programa, si la hay.** Pregunta a GitHub por la
   última release y, si es más nueva que la tuya, la descarga, la instala y la
   aplicación se vuelve a abrir sola. Son unos segundos. Ver
   [Actualizar el programa](#actualizar-el-programa).
2. **Trae lo publicado desde la última vez.** Mientras tanto se ve el progreso de
   verdad —qué fuente, cuántos megas, cuánto lleva—, y la lista aparece ya puesta al
   día. Suele ser cuestión de un minuto.

**Si acaba de actualizarse, lo dice.** Al reabrirse con la versión nueva, la pantalla de
arranque enseña «Actualizado a la versión X» y **qué ha cambiado desde la que tenías**
—las notas de cada versión que te has saltado—, mientras la búsqueda sigue debajo. Al
terminar las dos cosas no se cierra sola: dice «Todo listo» y espera a que pulses
**Continuar**. Ver [Actualizar el programa](#actualizar-el-programa).

No hay que dejar ninguna terminal abierta. **Cerrar la ventana no cierra la aplicación**:
se queda en el Dock, como Slack o Mail, buscando sola y avisando de lo que llega (ver
[Búsqueda automática y avisos](#búsqueda-automática-y-avisos)); un clic en el icono la
vuelve a abrir. **⌘Q** sí la cierra, y el servidor se para con ella.

**Ninguna de las dos se puede saltar.** No hay botón de «ver la bandeja sin esperar» ni
tope de tiempo: mientras lo que se espera dé señales de vida —bytes que llegan, una fase
que cambia, un reintento—, se espera. La única salida es para cuando algo se ha colgado:
si pasan **tres minutos sin ninguna señal**, aparece «Entrar sin esperar», y la próxima
vez que abras la aplicación se vuelve a intentar. Tres minutos y no menos porque PLACSP
se queda hasta dos callado en cada intento de conexión, y eso es lentitud, no un cuelgue.

Hay dos casos en los que no se espera, y no son saltarse nada:

- **Si ya se buscó hace menos de diez minutos, no se repite la búsqueda.** Ya está hecha;
  cerrar la ventana y volver a abrirla no cuesta otro minuto. La versión, en cambio, se
  comprueba siempre: es una sola pregunta a GitHub.
- **La carga inicial no se espera ahí.** Esa dura horas, así que se entra directamente
  y la cuenta la barra de la cabecera, que es la que dice «puedes trabajar mientras».
  Tampoco se instala una versión nueva mientras corre —cambiar el código por debajo de
  una carga de horas es pedir problemas—: se instalará al abrir la próxima vez.

El botón **«Buscar ahora»** ya no está en la cabecera: con esto no hay que pulsarlo
nunca. Sigue estando, al final de **Términos de búsqueda**, que es donde apetece —
después de tocar las palabras, para ver qué entra con ellas—, y **debajo va contando lo
mismo** que la pantalla de arranque: qué fuente, cuántos megas y cuánto lleva.

**La app se lleva el programa dentro** —`radar/`, `web/` y los certificados van en
`Contents/Resources`— así que es **un solo fichero de 1,7 MB** que se puede arrastrar a
Aplicaciones, comprimir y mandar por correo. Lo único que hace falta en el otro Mac es
Python 3.9 o superior.

Si no está, se monta en un segundo:

```bash
python3 herramientas/construir_app.py
```

**`start.command`** sigue ahí y hace lo mismo sin la ventana propia: descarga las
novedades y abre la bandeja en el navegador. Es el camino de siempre y el que conviene
si algo va raro, porque va contando lo que hace por la terminal.

> **La primera vez, macOS desconfía.** La app no está firmada con un certificado de
> Apple —eso cuesta 99 $ al año y no los vale para una herramienta de uso interno—, así
> que si te la has descargado de GitHub el sistema se negará a abrirla de un doble clic.
> Se resuelve una sola vez, y cómo depende de tu versión de macOS:
>
> - **macOS 15 (Sequoia) o posterior:** haz doble clic en la app y cierra el aviso. Ve a
>   **Ajustes del Sistema → Privacidad y seguridad**, baja hasta «Seguridad», donde sale
>   «Se ha bloqueado "Radar de Licitaciones"», y pulsa **Abrir igualmente**. Confirma
>   con tu contraseña o Touch ID y, en el aviso que vuelve a salir, pulsa **Abrir**. En
>   estas versiones el clic derecho → Abrir ya no basta.
> - **macOS 13 o 14:** **clic derecho sobre la app → Abrir**, y confirmar.
>
> Desde entonces se abre normal. Si prefieres la terminal, vale para cualquier versión:
>
> ```bash
> xattr -dr com.apple.quarantine "Radar de Licitaciones.app"
> ```
>
> Y si te la construyes tú con el comando de arriba, no pasa nada de esto.

La primera vez es distinta y merece su propio apartado, justo abajo.

Mientras descarga, la terminal muestra una línea que se va actualizando con la
fuente, la página, los megas que llevan llegados, a qué ritmo, lo que falta y el tiempo
transcurrido:

```
⠹ etapa 3/4 · placsp:agregadas · el histórico de 2025 (año 2 de 3) · descargando 84,2 MB/133,0 MB (63%) a 1,4 MB/s, queda menos de 1 min · 2.950 fichas · 1m 12s
```

Si esa línea se mueve, está trabajando. PLACSP contesta lento a ratos y cada
intento espera hasta dos minutos antes de reintentar, así que un tramo largo en
"conectando" es normal y no hay que cerrar nada.

Y si se corta a mitad, reintenta hasta cuatro veces con esperas crecientes en lugar de
rendirse a la primera, que es lo que antes dejaba un año entero marcado como fallido por
un solo timeout. Lo que **no** se puede es reanudar: medido contra la plataforma, PLACSP
ignora la cabecera `Range` y vuelve a mandar el fichero entero, así que un corte en el
ZIP de la Plataforma del Estado significa repetir esa descarga. El programa lo pide de
todas formas y aprovecharía lo ya bajado el día que la plataforma lo permita; mientras
tanto se asegura de lo importante, que es no coser nunca dos mitades de ficheros
distintos.

Si prefieres la terminal:

```bash
python3 radar.py ingest && python3 radar.py serve
```

Requisitos: **Python 3.9 o superior**. Ojo, que macOS ya no lo trae: Apple lo retiró
del sistema en Catalina, así que en un Mac recién estrenado hay que instalarlo una vez
desde [python.org](https://www.python.org/downloads/macos) —`start.command` lo detecta
y lo explica—. Aparte de eso no hay que instalar nada más: ni librerías, ni base de
datos, ni cuentas.

---

### Pasársela a un compañero

Un fichero.

```bash
python3 herramientas/construir_app.py --zip
```

Deja un **«Radar de Licitaciones X.Y.Z.zip» de unos 1.000 KB**. Eso es todo lo que hay
que mandar: por correo, por Slack o por AirDrop. Tu compañero lo descomprime, arrastra la
app a Aplicaciones y la abre. No hay que copiar carpetas, ni respetar rutas, ni instalar
nada más allá de Python.

**Lleva los términos de búsqueda del equipo**, `config/perfiles.equipo.json`, y tu
compañero empieza con ellos. No son tu `config/perfiles.json`, que es tu fichero de
trabajo y no viaja nunca: son la copia que publicas a propósito cuando quieres que los
demás busquen como tú.

```bash
python3 radar.py compartir-perfiles
```

Copia tus términos a la lista del equipo. Súbela al repositorio con la versión siguiente y,
al actualizarse, la app de cada compañero:

- **si no ha tocado sus términos**, los cambia sola por los nuevos;
- **si los ha tocado**, no se los pisa: la pestaña «Términos de búsqueda» le avisa de que
  hay términos nuevos del equipo y le deja ver qué cambiaría, usarlos o quedarse con los
  suyos. Si los usa, los de antes quedan en `perfiles.anterior.json`.

Al montar la app, `construir_app.py` avisa si tus términos ya no son los del equipo, para
que no se publique una versión con la lista vieja sin querer.

Lo que **no** viaja nunca dentro de la app, y conviene saberlo: tu base de datos, tu
triaje y tus notas. Hay un test que lo vigila (`tests/test_rutas.py`), porque mandar la
app a alguien no puede ser mandarle por accidente en qué oportunidades estás trabajando.

Y la primera vez, macOS desconfiará de la app igual que de cualquier programa sin firmar
descargado de internet: en macOS 15 o posterior, Ajustes del Sistema → Privacidad y
seguridad → Abrir igualmente; en el 13 o el 14, clic derecho → Abrir. Está explicado
arriba.

### Dónde viven tus datos

Depende de cómo la uses, y la regla es explícita:

| | |
|---|---|
| App montada **dentro de la carpeta del proyecto** | `data/` y `config/` del proyecto, como siempre |
| App **en Aplicaciones** o en otro sitio, en un Mac donde ya arrancó desde un repositorio | el `data/` y el `config/` de ese repositorio |
| App **en Aplicaciones** o recibida de alguien, en cualquier otro caso | `~/Library/Application Support/Radar de Licitaciones` |
| `RADAR_DATOS` en el entorno | donde diga esa variable, y manda sobre las demás |

Es decir: **si trabajas con el repositorio, nada cambia y tu base no se mueve de sitio.**
La app que montas ahí usa ese código y esa base, y además apunta la carpeta del
repositorio: si luego la arrastras a Aplicaciones, o abres en este Mac otra copia de la
app (la que preparas para un compañero, por ejemplo), sigue usando ese repositorio y esa
base en lugar de empezar de cero. Para probar aquí la experiencia de un compañero, con
base vacía en Application Support, borra lo apuntado:

```bash
defaults delete app.zepo.licitaciones-radar carpetaProyecto
```

Si lo que quieres es una instalación independiente que se lleve la base que ya tienes,
muévela una vez:

```bash
mkdir -p ~/Library/Application\ Support/Radar\ de\ Licitaciones
mv data ~/Library/Application\ Support/Radar\ de\ Licitaciones/
mkdir -p ~/Library/Application\ Support/Radar\ de\ Licitaciones/config
mv config/perfiles.json ~/Library/Application\ Support/Radar\ de\ Licitaciones/config/
```

Nunca se escribe dentro de la app. No es una preferencia: un `.app` puede estar en
`/Applications`, que no es tuyo; está firmado, y escribir dentro invalida la firma; y la
actualización lo sustituye entero, así que cualquier cosa guardada ahí se perdería en la
versión siguiente.

## La primera vez

Una base recién creada no se llena sola, y esto es lo que hay que saber para no pensar
que la herramienta está rota.

El motivo es cómo publica PLACSP: no hay una consulta que devuelva «todo lo de los
últimos dos años». Hay un **feed diario** que encadena snapshots hacia atrás, y unos
**ZIP anuales** con el histórico. La ingesta de cada mañana solo necesita la primera
página del feed, así que eso es lo que pide cuando no sabe por dónde se quedó; y en
cuanto anota por dónde va, lo que hay más atrás ya no lo vuelve a mirar. Con un
`ingest` a secas te quedarías con unas **50 coincidencias** y ninguna forma de
recuperar el resto.

Por eso, cuando la base está vacía, ni la app ni `start.command` hacen una búsqueda
normal: construyen el histórico en cuatro etapas, de la más barata a la más cara:

| | qué trae | cuánto cuesta |
|---|---|---|
| 1 | anuncios europeos (TED) y de Cataluña | unos minutos, apenas ocupa |
| 2 | histórico de plataformas agregadas y consultas previas | ~360 MB + ~4 min de proceso |
| 3 | histórico de la Plataforma del Estado | ~5 GB + ~15 min de proceso |
| 4 | lo publicado desde la fecha de corte de los ZIP | unos minutos |

Los tiempos de descarga no están porque no se pueden prometer: dependen de tu conexión y
de lo que dé PLACSP ese día. Medido aquí, esos 5 GB han tardado desde unos minutos
hasta casi dos horas. Lo que sí es predecible es el proceso —abrir los ZIP y volcar el
millón y pico de fichas en la base—, porque solo depende de tu máquina.

**La aplicación se abre en cuanto termina la etapa 1**, ya con unos mil expedientes que
encajan. En la app, la pantalla de arranque lo cuenta mientras tanto —«Primera vez:
preparando tu radar», con lo que trae la etapa y lo que cuesta—, te da la bienvenida con
las notas de la versión con la que empiezas y, al terminar, el resumen de lo que ha
llegado y **Continuar**. Las demás siguen descargando por detrás mientras trabajas:
arriba aparece un aviso con la etapa, los megas que van llegando y una barra, y los
contadores de la cabecera van subiendo solos sin recargar la página.

**Si se corta, se retoma sola.** La carga apunta en la base qué etapas le faltan
(`etapas_pendientes` en `preferencias`): las pedidas al empezar, y cada una se quita al
acabar sin errores. Si cierras la app a mitad, se cae la red o una fuente falla, la
próxima vez que la abras lanza por detrás las que falten, en lugar de la búsqueda normal
del arranque. Una base que ya tenía historia antes de este registro no tiene nada
apuntado, y a esa no se le pide nada.

Las etapas 2 y 3 son las que llenan **Vencimientos** y **Adjudicatarios**, que
necesitan histórico de adjudicaciones. Y la 3 es la que trae las diez comunidades que
no tienen plataforma propia (Valencia, Castilla y León, Aragón, Murcia…).

Mientras la carga inicial esté en marcha, la búsqueda del arranque, «Buscar ahora» y
la tarea de cada mañana se esperan: dos ingestas a la vez se pelean por el bloqueo de
escritura de SQLite. Es normal, y en **Términos de búsqueda** el botón lo dice —sale
desactivado, con la etapa— y debajo va la frase de lo que está haciendo.

Desde la terminal, si quieres controlarlo tú:

```bash
python3 radar.py ingest --primera-carga              # las cuatro etapas seguidas
python3 radar.py ingest --primera-carga --etapas 1   # solo la rápida
python3 radar.py ingest --primera-carga --etapas 2 3 4
```

---

## Cómo se usa

Las vistas están en la **barra lateral**, como en Zepo Desk: Hoy, la que se abre primero;
Bandeja, Resumen, Otras licitaciones y Sistemas dinámicos en «Licitaciones»; Siguiendo, Vencimientos, Adjudicatarios, Organismos y Analítica en
«Mercado»; y Términos de búsqueda, Qué cubre y qué no e Historial de versiones al pie,
junto al estado del radar (la última búsqueda, cómo van las fuentes y la versión). **⌘1…⌘9** abren las nueve
primeras en ese mismo orden.

**«‹» vuelve a la pantalla anterior**, como el «atrás» de un navegador: está a la izquierda
del título de cada vista, y también con **⌘[** (menú Ver → Atrás) o el botón «atrás» del
ratón. Vuelve a la misma altura de la página y, en la Bandeja, con los filtros que tenía:
de la Analítica a la Bandeja pulsando una cifra, «‹» te devuelve a la Analítica justo en
esa tarjeta, y otra vez «‹», a la Bandeja como la dejaste. Recuerda las últimas cincuenta
pantallas.

Al pulsar una licitación, su **ficha se abre a la derecha** y la lista se estrecha para
dejarle sitio, con la fila marcada; en una ventana estrecha la ficha flota encima. Escape
la cierra. La aplicación sigue el modo claro u oscuro de macOS.

**Copiar ficha**, bajo el título, copia la licitación para pegarla en Slack o en un
correo: el título, los mismos campos de la ficha en viñetas, la descripción y los enlaces,
con negritas y enlaces donde se admite formato. No se lleva «Por qué ha entrado», el
triaje, las notas ni el historial.

### Al abrir: la búsqueda y el resumen

Cada vez que se abre, la aplicación instala la versión nueva si la hay y trae lo
publicado desde la última vez. Al terminar **no entra sola**: enseña un resumen y espera
a que pulses **Continuar**.

- **Cuántas licitaciones nuevas** ha traído la búsqueda, por perfil («Concienciación y
  phishing 2 · Protección del correo 1»), y debajo las temáticas IT de «Otras
  licitaciones» (Ciberseguridad, Cloud…). Cuenta expedientes, no anuncios: el anuncio de
  TED que se suma a un expediente que ya tenías no es una licitación nueva.
- **Cuándo publicó por última vez cada fuente** («PLACSP, ayer a las 20:02»), y si no hay
  nada desde la búsqueda anterior. Lo que no ha cambiado no se vuelve a descargar, así que
  una búsqueda sin novedades dura un segundo: esto dice por qué. TED no sale en la lista,
  porque no se mide cuándo publica.
- **La versión**, y si es la última publicada en GitHub.
- Para volver a verlo más tarde, pulsa **«última búsqueda»** abajo a la izquierda: abre el
  mismo resumen en una ventana, siempre el de la búsqueda más reciente, también si la
  aplicación ha buscado sola mientras estaba abierta.
- Si alguna fuente ha fallado o se ha cortado, también lo dice, con el motivo en
  palabras («la plataforma no responde», «sin conexión»…). Un fin de semana o un festivo
  sin nada publicado no es un fallo y no se avisa.

Ya dentro, encima de la Bandeja, se avisa también si una fuente **lleva días sin
publicar nada** (el feed de PLACSP o los datos de Cataluña), como «fuente parada»: es la
fuente la que no publica, no la aplicación, y lo que publique se traerá en cuanto vuelva.
El aviso se puede cerrar y no vuelve hasta que la fuente se mueva y se pare otra vez.

**Los avisos al entrar.** Después del resumen, si hay algo que contar, sale una ventana
que se quita con **OK** (pulsar un aviso hace lo mismo y abre su ficha):

- **Cambios en lo que sigues** o en lo que te has presentado: **plazo ampliado o
  adelantado**, **documentos nuevos** en los pliegos, **rectificación** publicada en TED
  o **anulación**. Se compara con lo que había la última vez que se enseñó (o cuando lo
  empezaste a seguir), así que cada cambio se avisa una vez. Un cambio que solo mueve la
  hora del fin de plazo no se avisa.

- **Adjudicaciones** de lo que sigues o en lo que te has presentado: quién lo ha ganado y
  por cuánto. Se avisa una vez por expediente, y otra vez si cambia el adjudicatario (una
  corrección, una adjudicación anulada). Lo que ya estaba adjudicado al instalar esta
  versión, o al marcarlo como «Seguir», no se avisa: eso ya lo estás viendo.
- **Relicitaciones que se acercan**: contratos de Vencimientos cuya relicitación esperada,
  con confianza alta o media, empieza en menos de dos meses (ver
  [Vencimientos](#vencimientos)). Una vez por ventana: si la estimación cambia, vuelve a
  avisar. Los de encaje dudoso no avisan.
- **Llamadas para hoy**: los contratos de Vencimientos a los que pusiste un día en «Volver a
  llamar» y ya ha llegado, con el teléfono, el correo y tu nota. Una vez por fecha.

**Cómo busca.** Las cinco fuentes se descargan **a la vez**, y la pantalla lleva una línea
por cada una con su porcentaje, la velocidad de los últimos segundos y lo que le falta a
la página que está bajando. Lo que no ha cambiado desde la última búsqueda no se vuelve a
bajar: PLACSP contesta que es lo mismo y se da por visto. Cuando ya está todo descargado,
la pantalla dice en qué paso va —unir los anuncios europeos con su expediente, comparar lo
nuevo con tus términos—, que con novedades son un par de minutos.

**Si la búsqueda tarda.** A veces la Plataforma de Contratación del Estado responde muy
despacio —se han visto 50 kB/s, con páginas de unos 13 MB—, y entonces una búsqueda
normal puede pasar de una hora sin estar colgada. A partir de dos minutos la pantalla
explica por qué está tardando (la velocidad, los reintentos, cuántos días hay que
recuperar) y ofrece **«Entrar sin esperar»**. Es mejor esperar, porque el resumen sale
al terminar; pero si entras, la búsqueda sigue por detrás, la cabecera lo va contando y,
al acabar, avisa con **«Búsqueda terminada: N nuevas · Ver resumen»**.

**El número del icono.** Mientras la aplicación está abierta, su icono del Dock lleva un
número: las licitaciones nuevas desde la última vez que las miraste —las mismas de «N
nuevas» en la barra lateral— más las **consultas previas que sigues cuyo pliego ya ha
salido** (ver [Consultas previas y su pliego](#consultas-previas-y-su-pliego)). Se borra al
mirar las nuevas. Con la aplicación cerrada (⌘Q) no hay número: macOS no deja ponérselo a
una aplicación que no está corriendo.

### Búsqueda automática y avisos

Mientras la aplicación está abierta —también con la ventana cerrada, en el Dock— **busca
sola cada dos horas** y, si entra algo que encaja con tus perfiles, **te avisa con una
notificación de macOS con sonido**: «3 licitaciones nuevas», el reparto por perfil y los
primeros títulos. Pulsar el aviso abre la Bandeja con solo lo nuevo. Si estás mirando la
aplicación en ese momento, no sale el globo —ya lo dice la propia bandeja con «Búsqueda
terminada: N nuevas»—, solo el sonido.

Se configura al final de **Términos de búsqueda**, debajo de «Buscar ahora»: cada hora,
cada 2, 4 u 8 horas o nunca; avisar o no; con sonido o sin él. Ahí mismo se ve cuándo fue
la última búsqueda y hacia qué hora toca la siguiente.

- **La primera vez que haya algo que avisar, macOS pregunta** si dejas que la aplicación
  envíe notificaciones. Si dices que no (o macOS no se lo permite), avisa igual con el
  sonido y haciendo rebotar el icono del Dock; se puede cambiar en Ajustes del Sistema →
  Notificaciones → Radar de Licitaciones.
- **Quien busca es el servidor, no la página**, así que sigue a su hora con la ventana
  cerrada. Nunca se pisa con otra búsqueda —la de «Buscar ahora», la tarea de las mañanas
  o una carga inicial a medias—, deja los cinco primeros minutos a la búsqueda de la
  pantalla de arranque y, si el Mac estaba dormido, busca al despertar.
- **Avisa por búsqueda, no por visita**: lo que trae cada búsqueda se avisa una sola vez,
  aunque no mires la bandeja. La carga inicial no se avisa.
- Con la aplicación cerrada (⌘Q) no busca ni avisa; para eso sigue estando la tarea de
  las mañanas (ver [Que se actualice solo](#que-se-actualice-solo)), que descarga pero no
  avisa.

**Si se atasca de verdad.** Un vigilante mira que la búsqueda avance: bytes, fichas,
páginas o reintentos. Si pasan **15 minutos sin moverse nada**, corta esa fuente, guarda
lo que ya había llegado y sigue con las demás; la siguiente búsqueda retoma la que se
cortó. Ir lenta no es estar atascada: mientras lleguen datos, no se corta.

### Resumen

Lo mismo que se ve al abrir, para cualquier periodo:

| Periodo | Qué cuenta |
|---|---|
| Última búsqueda | lo que trajo la última búsqueda terminada |
| Desde la última vez | lo que ha entrado desde que abriste la aplicación la vez anterior |
| Última semana · Último mes · Último trimestre | lo **publicado** en ese plazo, por la fecha del primer anuncio del expediente |

Los dos primeros cuentan lo que ha entrado en el radar; los de calendario, lo publicado,
para que tras la carga inicial «el último trimestre» no sea el histórico de tres años.
En los de calendario se dice también cuántos hubo **en las mismas fechas un año antes**,
para saber si 12 en una semana es mucho o poco. Debajo salen los expedientes, con la
misma tarjeta que la Bandeja.

### Los números de la Bandeja

Cada cifra es un botón: al pulsarlo la lista muestra exactamente esas licitaciones.
Todas cuentan **expedientes**, no anuncios, igual que la lista.

| Contador | Qué es |
|---|---|
| abiertas | han pasado el filtro, siguen vivas y el plazo no ha vencido (lo que no publica fecha límite cuenta como abierto durante 180 días desde que se publicó) |
| cierran ≤7d | de las anteriores, las que se acaban esta semana |
| sin vencer | todas las que han pasado el filtro menos las de plazo vencido (con el mismo tope de 180 días para lo que no publica fecha límite): lo que todavía se puede mirar |
| sin revisar | no les has dado ni Seguir, ni Descartar, ni las has marcado como vistas |

Lo que sigues ya no tiene contador aquí: tiene su propia vista, **Siguiendo** (más abajo).

Debajo de la lista pone «110 de 2.716 coincidencias» —coincidencias son siempre todas, lo
que sale con «ver todas»— y qué filtros están puestos, porque
el desplegable de triaje y la casilla **«Solo abiertas» se combinan**: elegir «todo
menos descartadas» sin desmarcar la casilla sigue mostrando solo las abiertas. «Ver
todas» quita los filtros, y entonces sí sale también lo vencido.

**«Ocultar sin plazo»** quita de la lista lo que no publica fecha límite. Se suma a
cualquier contador y se recuerda la próxima vez.

**«Más filtros»** despliega una segunda fila con ocho más, para cuando la pregunta no es
«qué hay» sino «qué hay de…»:

- **Organismo** y **empresa adjudicataria**, con sugerencias mientras escribes. Buscan el
  texto *dentro* del nombre, sin tildes ni mayúsculas: «diputación foral» trae a todos sus
  firmantes, y una empresa trae todas sus razones sociales y también los lotes que ganó
  junto a otras.
- **CPV** (una división, como «72 · servicios de TI», o uno de los códigos de tu
  producto), **procedimiento** (en castellano, como en las tarjetas y los Excel: «Abierto»
  incluye «Obert»), **importe máximo** y **fuente**. Cada opción lleva cuántos expedientes de
  la Bandeja tiene, y es exactamente lo que sale al elegirla.
- **Publicada desde / hasta**: la fecha de la *primera* publicación del expediente, la de
  la píldora «publicada». Un pliego de 2024 adjudicado este año sigue siendo de 2024.
- **SDA**: «Solo SDA vigentes» deja los sistemas dinámicos de adquisición que todavía
  admiten empresas; «Sin SDA», todo lo demás (ver [Bandeja](#bandeja)).

El botón dice cuántos hay puestos («Más filtros · 2») y la fila se queda abierta mientras
haya alguno. Entran en «Filtrando por», en el CSV y en «‹». Las cifras de «Qué tengo de
verdad hoy» los quitan, para que el número cuadre. Lo que ha ganado una empresa ya está
adjudicado, así que con «Solo abiertas» marcada no sale: la lista lo dice y ofrece
quitarla.

**«Limpiar sin revisar…»** es para cuando se acumulan cientos de «sin revisar» que nadie
va a mirar una a una. Ofrece tres opciones, cada una con su cifra: las de **plazo
vencido**, las que **no tienen fecha** o **todas**. Las elegidas pasan a **«vista»**:
dejan de contar como sin revisar, pero siguen en la Bandeja y en la Analítica, que es la
diferencia con descartar. Lo que sigues, has presentado o descartado no se toca. Se
decide por expediente, con la fecha límite mayor de sus anuncios, y al terminar sale un
aviso con **«Deshacer»**.

### Siguiendo

Lo que has marcado para seguir y lo que has presentado, aunque ya no case con ningún
perfil, en tres grupos: **en plazo**, por lo que cierra antes; **plazo vencido o
cerradas**, de lo más reciente a lo más antiguo; y **vencimientos que sigues**, los
contratos a los que has dado «Seguir» en Vencimientos, del que vence antes al que vence
después. En las cerradas sale **quién ganó y por cuánto** —mirando todos los anuncios del
expediente, no solo el último— o «adjudicación pendiente» si todavía no se sabe. La cifra
de la barra lateral es lo que sigue en plazo más los contratos seguidos que aún no han
vencido.

**Lo que has presentado.** Al marcar una licitación como «Presentada», su ficha abre un
apartado **«Tu oferta»**: por cuánto y con quién fuiste. Cuando se publica la adjudicación
dice quién ganó, a qué precio y cuánto más o menos habías ofertado, y la da por **ganada**
si entre quienes se la llevaron está con quien ibas, o por **perdida** si no; si no
acierta, se corrige con un clic. Arriba de Siguiendo sale el balance: cuántas has
presentado, cuántas has ganado y por cuánto, y contra quién las pierdes. Es del expediente,
no del anuncio, y la ficha de una empresa no cuenta como «te ganó» lo que ganaste yendo con
ella.

### Consultas previas y su pliego

Vale también para los **anuncios previos**, con lo que se dice al final. Una consulta preliminar de mercado es el órgano preguntando antes de escribir el pliego,
y lo que interesa después es **cuándo sale ese pliego**. PLACSP no lo dice —el anuncio de
licitación no lleva ninguna referencia a la consulta—, así que el radar lo deduce en cada
búsqueda, entre lo que el mismo órgano publica en los dos años siguientes:

- **Segura**: mismo NIF de órgano y mismo número de expediente. Pasa poco: de 2.310
  consultas reales, 76.
- **Probable** o **posible**: mismo órgano y un objeto parecido. Las palabras pesan según
  lo raras que son en ese órgano: para el CSIC «suministro e instalación» no dice nada y
  «criomicroscopio» lo dice todo. Revisado a mano, las probables aciertan unas 13 de cada
  14 y las posibles unas 4 de cada 5; por debajo de eso no se propone nada.

En la ficha de una consulta sale **«¿Se ha licitado ya?»** con las candidatas, su nivel y
las palabras que comparten, y dos botones: **Es esta** y **No es esta**. Lo que decides
se guarda aparte y no lo deshace ninguna búsqueda. La ficha del pliego dice al revés
**de qué consulta viene**. En las listas, la consulta lleva **«Ya licitada»** (o «Posible
licitación») y el pliego, **«Hubo consulta previa»**: el órgano habló con el mercado
antes, y alguien pudo influir en lo que pide.

Si **sigues** una consulta, el número del icono de la aplicación sube cuando sale su
pliego (segura, probable o confirmada por ti). Y en Siguiendo, su tarjeta dice qué ha sido
de él: hasta cuándo está abierto, o quién lo ganó y por cuánto.

Un **anuncio previo** de PLACSP —el órgano avisando de lo que piensa sacar— tiene el mismo
problema: casi nunca lleva el número de expediente del pliego. El del antispam de MAZ es
«PDC 2025 - 55» y su pliego, «2025/A/SUM/0178»; quien seguía el previo lo veía como
«adjudicación pendiente» dos años después de adjudicarse. Se enlaza igual que una
consulta, pero solo si es segura o probable: por debajo acierta la mitad, porque muchos
órganos redactan todos sus previos con la misma fórmula. De 2.601 previos reales sin
pliego en su expediente, 685 lo encuentran. Los de TED no entran, porque no traen el NIF
del órgano.

La primera búsqueda después de actualizar recorre todas las consultas y anuncios previos,
menos de un minuto; las siguientes, solo los órganos que han publicado algo nuevo.

### Bandeja

Lo que ha pasado el filtro, con **los días que quedan para presentar** bien grandes
a la derecha, y debajo, en pequeño, cuánto lleva publicada —que es lo que explica por
qué está en ese sitio de la lista, ahora que la bandeja abre por lo último publicado—.
De cada licitación se ve el órgano, el importe, el plazo y los enlaces a los pliegos
oficiales.

**El importe es el presupuesto base**, sin IVA, siempre que se publique, y al lado, más
discreto, el **valor estimado** si es otra cifra: ese suma las prórrogas y modificaciones
posibles, y un contrato de 68.050 € podía salir como de 139.503 €. La ficha enseña las dos
con su nombre, y el filtro por importe, la ordenación y las exportaciones usan la que se ve
delante. TED no publica presupuesto base: si el expediente está también en PLACSP o en
Cataluña se toma el de allí, y si no, sale el valor estimado. La Analítica y el
`importe_minimo` de los perfiles siguen con el valor estimado.

En la fila de píldoras van **las dos fechas juntas**: «publicada 17 sept 2026» y
«cierra 02 oct 2026». La de arriba a la derecha dice la antigüedad («hace 5 días»), que
es para ordenar de un vistazo; esta dice el día, que es lo que se pregunta al mirar la
lista y lo que se copia al correo. Es la del **primer** anuncio del expediente, la
misma con la que se decide la etiqueta «Nueva», así que no pueden contradecirse.

**Lo que marcas como «siguiendo» o «presentada» no se va de la bandeja nunca**, aunque
dejes de tener un perfil que lo case. Es a propósito: marcar algo es una decisión tuya y
pesa más que el filtro automático. La ficha aparece sin píldora de perfil y su apartado
«Por qué ha entrado» dice que está en la base pero no casa con ningún perfil activo, que
es la verdad.

Lo aprendimos por las malas. Al estrechar los perfiles se fue de la bandeja un contrato
de 6,25 M€ de Canal de Isabel II que estaba en seguimiento, con 23 días de plazo: su
triaje y sus notas seguían en la base, intactos, pero no había manera de verlo —ni el
filtro de estado ni la búsqueda libre pasan por fuera de las coincidencias—, y el
contador de la cabecera decía 1 donde había 2. Ajustar los términos no puede esconderte
algo en lo que estás trabajando.

Lo **descartado** que deja de casar sí desaparece, y también a propósito: ahí el filtro y
tu decisión dicen lo mismo.

Las que llevan menos de una semana publicadas salen con la etiqueta **Nueva**, la única
rellena de la fila para que se vea sin leer. La semana se cuenta desde la **primera**
publicación del expediente, no desde el anuncio que se enseña: si una adjudicación de
ayer marcara como nuevo un pliego de junio, la etiqueta mandaría a alguien a un contrato
ya cerrado. Medido sobre la base real, ese criterio ingenuo marcaba 16 y cinco eran falsas.

**El desplegable de perfiles lista los que están activos**, aunque alguno no haya
casado todavía con nada: sale con su «(0)» al lado. Es la única manera de que activar un
perfil se note; si solo aparecieran los que tienen fichas, el que acabas de encender
seguiría sin estar y parecería que no se ha guardado.

El desplegable de orden ofrece **cierran antes**, **mejor encaje**, **publicación más
reciente**, **publicación más antigua** y **mayor importe**. Los dos de fecha usan también
la primera publicación del expediente, así que ordenar por «más reciente» deja justo
arriba las que llevan la etiqueta Nueva.

**SDA (sistemas dinámicos de adquisición).** Un SDA no es una licitación que cierra:
es una lista abierta a la que las empresas se adhieren durante años —la Comunidad de
Madrid, la Generalitat o Mutua Navarra los tienen de dos a cuatro años—, y de la que
luego salen los contratos específicos. Su «plazo» es hasta cuándo admite empresas, así que
la tarjeta dice **«admite adhesiones hasta …»** en vez de «cierra» y la cifra grande no
cuenta días: un SDA de tres años no debe parecer la licitación con más margen de la
lista. Se reconoce por el campo `ContractingSystemCode` de PLACSP cuando lo trae y, si
no, por el título, que tiene que *presentarse* como SDA —los contratos basados en un SDA
también lo citan, y esos sí son licitaciones normales— y dar al menos 90 días para
presentarse. El filtro está en «Más filtros».

Los de ciberseguridad tienen su propia vista, casen o no con tus perfiles (ver [Sistemas
dinámicos](#sistemas-dinámicos)).

**Con qué partner ir.** Si has marcado partners (con «Marcar como partner» en su ficha),
cada licitación abierta dice cuáles **ya trabajan con ese organismo** —«Telefónica
Soluciones ya trabaja aquí», «2 partners ya trabajan aquí»—. Al abrirla, «Partners que ya
trabajan aquí» los enseña a todos con sus contratos: cuántos, cuántos siguen en vigor,
hasta cuándo y por cuánto; pulsar uno abre su ficha. Se cuentan los contratos que han
ganado solos o en UTE, sean o no de tu temática, con ese mismo órgano o con otro de la
misma entidad (el mismo NIF), y la lista dice cuántos son de cada cosa. También sale en
los pliegos de «Hoy», en Siguiendo y en la ficha del organismo. La primera vez
hace falta que termine una búsqueda, que es cuando se crea el índice que lo hace rápido.

**Lotes que encajan.** En una licitación de muchos lotes en la que solo uno o dos son lo
tuyo, la tarjeta sigue siendo la licitación entera, pero lleva una línea destacada:
**«Encaja el lote 3 · Concienciación… · 85.000 € (de 2,1 M€ en total)»**. El orden por
importe y el filtro de importe máximo usan lo de esos lotes, no el total: un contrato de
2 M€ del que te toca un lote de 85.000 € no debe salir como el más grande. Una licitación
que tus perfiles excluían por su título general entra si uno de sus lotes encaja, y «Por
qué ha entrado» dice cuál. Solo con PLACSP, que es la fuente que publica los lotes uno
a uno.

Al pulsar una licitación se abre el panel de detalle, donde está lo importante:
**«Por qué ha entrado»**, que dice exactamente qué palabra o qué CPV la ha hecho
aparecer. Si algo no debería estar ahí, eso te dice qué afinar.

Debajo va **cuánto rebaja ese organismo** en lo que es esa licitación: su baja mediana en
toda la IT y en cada temática de la licitación, con la del mercado en esa temática al
lado. Es la referencia para el precio. Con menos de tres contratos comparables no se da
la suya, solo la del mercado (ver [bajas por tipo de servicio](#las-fichas-de-organismo-y-de-competidor)).

Cada licitación se marca como **Seguir**, **Presentada** o **Descartar**, y se le
pueden poner notas. Al descartar te pregunta el motivo (fuera de nicho, importe
bajo, incumbente atado…); esos motivos se acumulan y sirven para ajustar los
perfiles con datos en vez de a ojo. El triaje se conserva aunque la licitación
cambie de estado o cambies los perfiles.

Un mismo expediente genera varios anuncios a lo largo de su vida (licitación,
corrección, adjudicación por lotes). La bandeja los agrupa en una sola fila y lo
indica con una etiqueta «N anuncios», mostrando el estado más avanzado.

El triaje es del **expediente**, no del anuncio: lo que marcas se aplica a todos los
anuncios del grupo, y los que se publiquen después heredan la decisión. Eso es lo que
hace que **descartar aguante las siguientes descargas**. Ojo con la palabra: descartar
no impide que la licitación se siga descargando —así se ve si acaba adjudicada y a
quién—, lo que hace es sacarla de la bandeja, de los vencimientos y de las novedades.

Eso incluye el anuncio de TED: todo lo que supera el umbral europeo se publica dos
veces, y las dos filas se unen aunque no compartan ni expediente ni idioma —TED
numera cada anuncio por su cuenta y traduce el título al castellano—, emparejándolas
por importe exacto y día de cierre. Cuando esa pareja es ambigua (dos licitaciones
distintas con el mismo importe redondo y el mismo cierre, que se midieron 10 casos
sobre 629) **no se fusiona nada**: mejor dos filas separadas que mezclar el triaje de
dos expedientes.

El anuncio de **adjudicación** de TED no lleva fecha de cierre, así que se busca por el
resultado: la misma empresa ganadora y el mismo importe de adjudicación al céntimo, con el
órgano o el título a favor y las fechas cerca. De 1.825 sueltos en una base real se unen
736, y 32 se quedan como están porque encajan con más de un expediente. Si al unir dos
fichas una estaba decidida y la otra solo «vista», manda la decisión.

Cuando entran licitaciones nuevas desde tu última visita aparece una pestaña verde
**«N nuevas»** para ver solo esas.

### Hoy

La pantalla con la que se abre: lo que hay que hacer, sacado de las demás vistas. Arriba,
las cifras, que llevan a su apartado; debajo, lo que tiene algo y, al final y en una línea
cada uno, los apartados vacíos:

- **Llamadas apuntadas**: las atrasadas, las de hoy y las de los próximos siete días, con
  el teléfono, el correo y tu nota. «Ya he llamado» quita la fecha; cambiarla la aplaza.
- **Qué ha cambiado en lo que sigues**: lo que aún no has confirmado y lo de los últimos 14
  días, aunque ya hubieras dado «OK» en el aviso.
- **Cierran pronto**: lo que sigues o vas a presentar y cierra en 14 días.
- **Pliegos al caer**: contratos que se repiten y cuya relicitación se espera ya o en dos
  meses, con confianza alta o media.
- **Pliegos con retraso**: ya tenían que haber salido. De los de confianza baja, solo los
  de un contrato todavía en vigor; con todos, sobre la base real, serían 58 en vez de 8. Si
  el órgano ha publicado algo después, la fila lo enlaza: puede ser la renovación.

Lo que tiene día para volver a llamar pasa a las llamadas y no sale dos veces, y
«Descartar» es el mismo de Vencimientos. La cifra de la barra lateral son las llamadas que
tocan ya.

### Sistemas dinámicos

Los **SDA de ciberseguridad que siguen admitiendo empresas** (qué es un SDA, en
[Bandeja](#bandeja)). Los contratos que salen de un SDA solo los ven las empresas que ya
están dentro, así que interesa entrar aunque hoy no haya nada tuyo. Y en la Bandeja no se
veían: «Suministros y soluciones de ciberseguridad» de Aena, abierto hasta 2028, no nombra
ni la concienciación ni el correo.

No es una lista escrita a mano: es una regla sobre la base de cada uno, así que la tiene
cualquiera que instale la app y los nuevos aparecen solos. Entran los vigentes que son de
la temática «Ciberseguridad» —por el título, por algún lote o por el CPV— y los que casan
con tus perfiles; cada tarjeta dice por cuál de esas cosas está y en qué lote. Sobre la
base real son 10 de unos 700 SDA vigentes, entre ellos los de Aena, el Consorci de Serveis
Universitaris de Catalunya (dos), Navantia, Correos y el de software de la Administración
del Estado.

En cada uno se decide: **Pedir entrar** (lo lleva a Siguiendo, con sus avisos de cambios),
**Ya estamos dentro** o **No interesa**. Es el mismo triaje de la Bandeja. La cifra de la
barra lateral son los que quedan sin decidir.

### Otras licitaciones

Todo lo que el radar descarga y **no** casa con tus perfiles. El radar trae PLACSP entero
—unas 700.000 fichas con el histórico— y los perfiles se quedan con unos cientos; el resto
del mercado IT estaba en la base sin que hubiera por dónde verlo. Aquí se ve, ordenado por
**temáticas**, que se eligen con chips de selección múltiple (ninguno marcado es «todas»;
la primera vez se abre con todas las IT marcadas y «Resto» sin marcar, que si no son nueve
de cada diez fichas):

| Temática | Cómo se reconoce |
|---|---|
| Ciberseguridad | software de seguridad y antivirus (CPV 4873, 4876) o «ciberseguridad», «seguridad de la información», ENS, SOC, SIEM, pentest… |
| Cloud y hosting | alojamiento web y SaaS (72415, 72416, 72317) o «en la nube», «cloud», «SaaS», «hosting», Azure, M365… |
| IA y datos | solo por texto —no hay CPV de IA—: «inteligencia artificial», «big data», «business intelligence», «chatbot», «RPA»… |
| Desarrollo y software | programación y desarrollo (7221, 7223, 7224, 7226, 72413) o «software», «aplicación web», «mantenimiento evolutivo»… |
| Licencias de software | toda la división 48 o «licencias de software», «licencias Microsoft/Oracle/VMware»… |
| Infraestructura y hardware | equipos informáticos (302), servidores (4882), su mantenimiento (5031, 5032) o «servidores», «CPD», «virtualización»… |
| Redes y telecomunicaciones | 322, 324, 3252, 3255, 642, 727, 5033, 45314 o «telefonía móvil», «fibra óptica», «wifi», «cableado estructurado»… |
| Consultoría y soporte IT | 721, 7222, 7225, 723, 725, 726, 728, 729 y el 72000000 a secas, o «soporte informático», «CAU», «service desk»… |
| Resto de licitaciones | todo lo que no cae en ninguna de las anteriores: obras, limpieza, suministros… |

Una licitación puede estar en varias a la vez. Los términos se buscan como en los perfiles
—raíces, con catalán, gallego y euskera— y **sin el nombre del órgano**, para que todo lo
que contrata el Instituto Nacional de Ciberseguridad no sea ciberseguridad por el nombre.
Varios términos se descartaron al medirlos contra la base real: «cortafuegos» a secas son
sobre todo las franjas de los montes, «portátiles» los extintores y «cuadro de mando» el
armario del alumbrado público.

Tiene su propio buscador y sus filtros —comunidad, tipo de contrato, importe, orden—, y
abre con **solo lo abierto**: con las cerradas son cientos de miles. Cada chip lleva la
cifra con los demás filtros puestos; con las cerradas incluidas y sin búsqueda la cifra
no se calcula, porque costaría ocho segundos.

**Lo que ya está en la Bandeja no sale aquí**, ni siquiera por otro anuncio del mismo
expediente. Y el triaje funciona igual que en la Bandeja: **«Seguir» la pasa a la
Bandeja** —es lo que hace con cualquier ficha que sigues, case o no— y «Descartar» la
quita de la lista (con «Ver descartadas» se recuperan).

Las temáticas se calculan en la misma pasada que los perfiles, así que lo nuevo se
clasifica solo. La primera vez tras actualizar a esta versión, la búsqueda del arranque
tarda alrededor de un minuto más: clasifica la base entera. Las reglas viven en
`radar/categorias.py` y son del programa, no de cada uno: si cambian en una versión
nueva, la base se reclasifica sola.

### Vencimientos

Es la **lista de prospección**: contratos **ya adjudicados** que vencen, con el
incumbente y el importe, para llamar *antes* de que salga el pliego, cuando todavía se
puede influir. Un expediente por fila: un contrato con prórroga publicada sale una vez,
con su fin más tardío.

Los botones de ventana (3, 6, 12, 24 meses) muestran cuántos vencen en cada plazo y por
cuánto importe. Encima va el **calendario de renovaciones**: cuántos contratos acaban
cada uno de los doce meses que vienen, con sus incumbentes al pasar el ratón. **Pulsar un
mes abre esos contratos**, con la misma tarjeta de aquí abajo y su «Seguir». Arriba se
elige **el perfil** —todos, o solo concienciación, o solo correo—.

**El encaje.** De los 102 contratos de la pantalla, 20 habían entrado solo por palabras que valen para
muchas cosas: agroturismo, cuñas de radio, videoasistencia. La lista se ordena por
**mejor encaje**, y dentro de eso por fecha («Ordenar: vencen antes» deja solo la fecha):

- **claro**: el título nombra uno de tus términos fuertes, o uno ambiguo con su contexto.
- **posible** (lleva etiqueta): el término está en la descripción o en un lote, o el título
  habla de seguridad pero no de lo tuyo.
- **dudoso**: solo términos ambiguos y un título que no habla de seguridad, o una compra de
  espacio publicitario. Van **aparte**, en un apartado plegado al final, y no cuentan en
  los totales. Si sigues uno, le pones una nota o un día para llamar, vuelve a la lista.

Debajo de la ventana, cuatro apartados más:

- **Vencidos en los últimos seis meses.** Ya han acabado; si la renovación no ha salido,
  el órgano la está preparando o ha prorrogado, y es el momento de llamar.
- **Sin fecha de fin.** Adjudicados en los últimos cuatro años de los que no se puede ni
  estimar cuándo acaban, porque la fuente no publica la duración. No se inventa una
  fecha: van de la adjudicación más antigua a la más reciente.
- **Encaje dudoso**, plegado.
- **Sin adjudicar**, plegado. Expedientes que publicaron hasta cuándo iba a durar el contrato
  pero no dicen quién lo ganó en ningún anuncio, y están resueltos (en PLACSP, también los
  desiertos y desistidos), anulados o sin resolver. No son contratos que venzan: no cuentan
  en los totales, en el calendario ni en «Lo que vence» de la Analítica, y no salen en
  [Hoy](#hoy) ni en los avisos. Sobre la base real eran 6 de 41 a seis meses, y casi la mitad
  del importe. Se enseñan porque alguno puede tener ganador sin publicar.

**Fechas estimadas.** Cuando la fuente no publica la fecha de fin, se calcula con la
duración del contrato a partir de la adjudicación o del inicio de ejecución. Si tampoco
hay esas fechas —el feed de plataformas autonómicas de PLACSP no publica nunca la de
adjudicación—, se estima, y la tarjeta lo dice con una etiqueta y, al pasar el ratón,
cómo se ha calculado:

- **estimada**: adjudicación, formalización del contrato o publicación del anuncio de
  adjudicación, más la duración. Si el anuncio que trae el adjudicatario no publica la
  duración pero otro del mismo expediente sí (pasa mucho: la licitación la dice y la
  adjudicación no), se toma de ese. El error es de días.
- **aproximada**: publicación de la licitación más la duración, solo si ya hay
  adjudicatario. Se adelanta a la real lo que tardó la adjudicación (suelen ser 2-6
  meses), que para prospectar es el lado bueno del error.

Para estimar lo que ya estaba en la base antes de esta versión hay que releer una vez los
ZIP anuales de plataformas autonómicas (unos tres minutos con la caché descargada):

```bash
python3 radar.py vencimientos --estimar 2024,2025,2026
```

Cada tarjeta lleva el **teléfono y el correo del órgano**, si la fuente los publica (más o
menos la mitad; Cataluña no los da), para llamar o escribir sin abrir la ficha. Y **Volver
a llamar**: pon un día y, cuando llegue, la app te avisa al abrirse y lo deja en
[Hoy](#hoy) hasta que pulses «Ya he llamado» o cambies la fecha.

En cada tarjeta, **Seguir** la lleva a Siguiendo, a su grupo «Vencimientos que sigues»,
y **Descartar** la quita de la lista; cada una lleva además una nota de una línea («hablé
con Marta, volver en enero»). Se guarda por expediente en tu base. Lo descartado deja de
salir —la cabecera dice cuántos hay ocultos y «Ver descartados» los enseña—. Si el mismo órgano ha publicado algo después en tus
perfiles, la tarjeta lo dice («después publicó: …»): puede ser la renovación, y entonces
ya no toca llamar sino presentarse. Si además su relicitación iba con retraso, no dice que
«aún no ha salido» sino que mires si es eso.

**Relicitación esperada.** Para llamar, lo que importa no es cuándo acaba el contrato
sino cuándo saldrá el pliego que lo renueva, así que cada tarjeta lo estima:
**«relicitación esperada mar–may 2027 · confianza alta»**, y al pasar el ratón, por qué
(«licitó en mar 2021, abr 2023 y mar 2025»).

- **Alta**: tres o más publicaciones de la misma cadena de renovaciones (ver [cómo se sabe
  qué contrato renueva a cuál](#las-fichas-de-organismo-y-de-competidor)) a un ritmo
  regular; la siguiente se espera a ese mismo intervalo de la última.
- **Media**: dos publicaciones, o más a un ritmo irregular.
- **Baja**: sin historia, entre seis y dos meses antes del fin del contrato, que es lo que
  tarda un pliego en prepararse. Y también con historia, si el contrato de ahora dura más que
  el ritmo: RENFE licitaba su correo seguro cada año, pero el último contrato llega a
  finales de 2030, y hasta entonces no se espera pliego.

Si la ventana ya pasó y no ha salido nada, lo dice («aún no ha salido»: puede estar al
caer, haberse prorrogado o haber salido con otro título); pasado un año se deja de
esperar. Las de confianza alta y media salen también en la ficha del organismo y en el
aviso al abrir cuando falta poco. Sobre la base real salen 4 de confianza alta, 26 de
media y 188 de baja.

**Exportar Excel** pregunta dónde guardarlo (la próxima vez propone la misma carpeta) y
baja un `.xlsx` con cinco hojas: los que vencen en la ventana elegida
(con 3 meses, menos filas que con 6), los vencidos hace poco, los que no tienen fecha, los
de encaje dudoso y los que se quedaron sin adjudicar.
Van enteros, sin el recorte de la pantalla, con lo necesario para entender cada contrato
—objeto, descripción, órgano, incumbente, importe, duración, fechas, si la de fin es
estimada y cómo, CPV, la relicitación esperada con su confianza y su porqué, el
seguimiento, el día para volver a llamar, el encaje, la nota y el enlace a la ficha oficial— y respetan
el perfil y «Ver descartados». El órgano y el incumbente de cada tarjeta llevan
a su ficha.

### Adjudicatarios

Quién se está llevando estos contratos, agrupando las variantes de razón social
(«S2 GRUPO …, S.L.U.» y «S2 Grupo … S.L.» son la misma empresa). Al pulsar una
empresa se abre su **ficha de competidor** (más abajo).

Por defecto mira lo que casa con tus perfiles. El desplegable de arriba cambia el
**ámbito**: un perfil concreto, o una temática entera del mercado —ciberseguridad, cloud,
toda la IT…—, case o no con tus perfiles. Es el mismo selector que el de la Analítica.

**Favoritos.** La estrella ☆ de cada fila (o el botón «Añadir a favoritos» de su ficha)
la deja en una fila de botones encima del buscador: un clic y se abre su ficha. Una
empresa es la misma con cualquiera de sus razones sociales. Se guardan en tu base, como
el triaje.

### Organismos

Quién compra en tu ámbito, de más a menos expedientes, con un buscador que no distingue
acentos ni mayúsculas. Cada fila dice cuántos expedientes tiene, cuántos siguen abiertos
y cuántos están adjudicados, y lleva a su ficha. El órgano es el que firma, tal como lo
publica la fuente: una misma agencia puede salir varias veces, una por firmante, igual
que en la Analítica. Tiene sus **favoritos**, igual que Adjudicatarios.

### Las fichas de organismo y de competidor

Lo que la Analítica cuenta del mercado entero, contado de **un solo órgano** o de **una
sola empresa**, con las mismas reglas —por expediente, sin lo descartado, la baja de un
solo anuncio y el plazo del primero— y con el mismo selector de ámbito.

Desde la 2.15.0 empiezan como la Analítica: **hasta tres frases** con lo que hay que saber
antes de llamar o de competir (al pulsarlas se baja a su tarjeta), **cuatro cifras** con la
del mercado al lado —la raya de la barra— y debajo las tarjetas. Una frase solo sale si los
datos la sostienen: que alguien rebaja más que el mercado se dice con cinco casos o más y
una diferencia que no puede ser azar. Las listas enseñan las primeras filas y un botón con
cuántas hay; en el PDF salen enteras.

- **Organismo**: sus cifras (expedientes, importe mediano y, cuando hay al menos tres
  casos, baja, adjudicados con una sola oferta y plazo), cómo contactar, en qué meses publica y **cuándo se espera lo próximo**
  de lo que licita con un ritmo conocido, a quién adjudica, **si cambia de
  proveedor** al renovar, **cómo compra** (procedimiento, duración de sus contratos, días
  hasta adjudicar, si divide en lotes y sus consultas previas abiertas), **qué decide**
  (cuánto pesa el precio en sus pliegos y cuántas ofertas recibe), **cuánto rebaja
  por tipo de servicio** frente al mercado, qué contratos
  suyos vencen en los próximos 24 meses y con quién, lo que tiene abierto hoy y sus
  expedientes anteriores.
- **Competidor**: lo que ha ganado y por cuánto, año a año, en qué comunidades, a qué
  organismos les vende, qué contratos suyos vencen —la ocasión de quitárselos—, **qué
  clientes retiene y cuáles pierde** al renovar (y los que gana a otros), **sus rivales**
  (quién más gana en sus organismos) **y socios** (las UTE en las que aparece), **su precio
  y tamaño frente al mercado** (importe y baja medianos, y por qué procedimiento gana) y
  **dónde te ha ganado** (lo que marcaste como «Presentada» y se llevó, y lo que
  descartaste por «incumbente atado» en organismos donde ya tenía contrato). Y sus
  adjudicaciones, juntando sus razones sociales como el ranking de Adjudicatarios.

**Bajas por tipo de servicio.** Una sola baja mediana lo mezcla todo: un organismo que
compra licencias a precio de catálogo y adjudica consultoría con un 25 % de baja salía con
un 12 % que no sirve para ninguna de las dos ofertas. Este bloque la separa por temática
(desarrollo, licencias, consultoría, ciberseguridad…), con la del mercado al lado, que es
la pregunta al preparar el precio: «¿este organismo aprieta más o menos que el resto en
lo mío?». Las mismas reglas que la Analítica y las fichas —mediana, por expediente, fuera
lo que no es una baja—, incluida la de los lotes: un anuncio de PLACSP con varios lotes
solo cuenta si trae el importe de cada uno. Antes de la 2.9.0 se guardaba solo el del primero,
y compararlo con el presupuesto de todos inventaba bajas (medido: el 62 % de esos pares
daba más de un 50 %). Con el detalle por lote, si están todos adjudicados se compara el
total; si alguno quedó desierto, solo los adjudicados contra su propio presupuesto. Lo
descargado antes de la 2.9.0 no trae ese detalle, así que sus anuncios con varios lotes
se quedan fuera hasta que se releen con `python3 radar.py completar`.

Para dar la de un organismo hay que pasar por las bajas de toda la IT, unos 70.000
expedientes: 5 s con el disco en frío, nada más abrir la aplicación. Hasta la 2.10.0 lo
pagaba la primera ficha que se abría, y la primera después de cada búsqueda, porque lo
nuevo invalida lo calculado. Taparlo con la pantalla de arranque no bastaba: en esa misma
pantalla corre la búsqueda, que lo vuelve a invalidar. Desde la 2.10.1 lo calcula por
detrás un hilo del servidor (`radar/precalentar.py`), al arrancar y al acabar cada
búsqueda, y mientras se busca o se recalcula la ficha usa lo último calculado: unas pocas
licitaciones nuevas no mueven una mediana de 70.000.

**Cómo se sabe qué contrato renueva a cuál.** La fuente no lo dice, así que se deduce: el
mismo órgano, publicado al menos tres meses después y con un objeto parecido (palabras en
común, como con las consultas previas); de los candidatos, el más parecido, y cada
contrato se empareja una sola vez. Que siga la misma empresa se mira por el nombre y por
el NIF: el Estado publica «Fujitsu Technolgy» y «Technology», y salía que cambiaba de
Fujitsu a Fujitsu. Tomar sin más «lo siguiente que publica el órgano»
emparejaba un software con una formación y daba que el incumbente repite el 33 %; con
objeto parecido quedan unas cincuenta parejas creíbles en tus perfiles y repite el 58 %.
Es una aproximación, y cada bloque dice sobre cuántas renovaciones se calcula.

**Exportar PDF**, en la cabecera de cada ficha, la guarda en un PDF donde elijas: sin la
barra lateral ni los botones, en claro aunque el Mac esté en oscuro y en páginas A4 sin
partir las tarjetas. Si la ventana de la aplicación es de una versión anterior a la 2.4 y no
sabe guardar PDF, lo dice en lugar de no hacer nada.

**La copia de Aplicaciones se pone al día sola.** Si usas la app desde Aplicaciones con el
código del repositorio (ver [Dónde viven tus datos](#dónde-viven-tus-datos)), desde la 2.4.1
la ventana se rehace y se cambia sola cuando el código avanza, igual que la de la carpeta
del proyecto. Hasta entonces se quedaba en la versión con la que se copió: con una ventana
de la 2.3.3 y el código de la 2.4.0, «Exportar PDF» no hacía nada.

Se llega a ellas desde las filas de Organismos y Adjudicatarios, desde «Quién compra» y
«Quién gana» de la Analítica, desde el órgano y el incumbente de Vencimientos y desde el
órgano y el adjudicatario de la ficha de cualquier licitación. Todo nombre de una ficha
lleva a la suya, y **«‹»** deshace el camino hasta donde estabas, con su posición en
la página. Desde una licitación que no casa con tus perfiles, la ficha se abre con toda
la IT.

Dentro, como en la Analítica, **los gráficos llevan a sus expedientes**: cada mes de
«Cuándo publica» (de todos los años, separados por año) y cada procedimiento de «Cómo
compra» en la de organismo; cada año de «Año a año» y cada comunidad de «Dónde gana» en la
de competidor (ver [qué hay al pulsar un gráfico](#analítica)).

### Analítica

Las preguntas que no son «qué hay hoy». Tiene dos partes: una **portada** que se lee en un
minuto y, debajo, el **detalle**, en cuatro capítulos de los que se abre uno cada vez.

La portada:

| Parte | Contesta a |
|---|---|
| Titulares | lo que ha cambiado o hay que saber, en tres frases como mucho. Un cambio de un año a otro solo sale si es grande **y** no puede ser azar (un 1 %), y si el importe vuelve a donde estaba hace dos años lo dice en lugar de llamarlo caída |
| Cuatro cifras clave | importe mediano, baja mediana, con una sola oferta y días hasta adjudicar, con los dos últimos años a la misma fecha y la tendencia por trimestres |
| Ritmo de publicación | en qué meses hay que estar preparado: este año, sobre la banda de lo que dieron los anteriores |
| Lo que vence | cuántos contratos se acaban en seis meses, con incumbente conocido, y los doce meses que vienen con los cuatro primeros en color |
| Con más ofertas, más baja | cuánto se baja según cuántas empresas se presentan |
| El contrato típico | importe, baja, plazo, días hasta adjudicar y duración: la mediana y entre qué valores está la mitad central |
| Quién gana | las seis empresas que se llevan más contratos, contra quién vas a competir |
| Qué decide | cuánto pesan el precio, la técnica automática y el juicio de valor, y cuántas veces no gana la más barata |

Y el detalle, cada bloque con una pregunta de venta delante:

| Bloque | Contesta a |
|---|---|
| Tamaño de los contratos | de qué tamaño son estas operaciones de verdad |
| Importe al que se están cerrando los contratos | cuánto por debajo del presupuesto se están cerrando |
| Cuánto tiempo tengo para presentar | cuántos días hay del anuncio al cierre del plazo: si lo veo hoy, si da tiempo a escribir la oferta |
| Cuándo entra en el forecast | cuántos días pasan de la publicación a la adjudicación |
| Mapa del dinero adjudicado · en juego | lo mismo que las barras de comunidades, en un mapa de baldosas: cada comunidad en su sitio y un tono por quinta parte, de menos a más |
| Top comunidades por adjudicaciones | dónde se ha repartido el dinero que ya está adjudicado |
| Top comunidades por número total de adjudicaciones | dónde se cierran más operaciones, cuesten lo que cuesten |
| Top comunidades por licitaciones activas | dónde queda dinero en juego, con el plazo todavía abierto |
| Top comunidades por número de licitaciones activas | dónde hay más pliegos abiertos ahora mismo |
| Quién compra | qué órganos de contratación repiten, y a quién merece la pena ir a ver |
| Cuándo publica cada uno | un mapa de calor de los diez órganos que más compran por los doce meses: cuándo llamar a cada uno |
| Cuota de mercado | las cinco empresas que más ganan desde 2024 y el resto, año a año, con la diferencia en puntos entre los dos últimos: quién crece y quién se cae |
| Qué compran exactamente | en qué CPV cae tu producto, con enlace para afinar los términos |
| Cómo se compra | por qué puerta se entra: abierto, simplificado, restringido o por invitación |
| De consulta previa a pliego | cuánto tarda una consulta preliminar de mercado en convertirse en licitación (en todo el mercado: unos 130 días de mediana), y qué consultas de tu ámbito siguen abiertas sin pliego. Es el aviso más temprano que hay |
| ¿Se puede desbancar al incumbente? | cuántas renovaciones se queda la misma empresa, quién retiene más y qué organismos cambian más (ver [cómo se sabe qué contrato renueva a cuál](#las-fichas-de-organismo-y-de-competidor)) |
| Qué tengo de verdad hoy | si esto es un pipeline o un archivo histórico. **Cada cifra y cada tramo de su barra se pueden pulsar** y llevan a la Bandeja con exactamente esas licitaciones |

Se filtra por **ámbito** y por uno de tres rangos (este año, últimos 24 meses, todo desde
2024). Los bloques que hablan de *ahora* —renovaciones y cartera—, la cuota (desde 2024
siempre) y las consultas previas (todo el histórico) ignoran el rango a propósito y lo
dicen, porque un filtro que se ignora en silencio es peor que uno que falta.

Las cifras clave se comparan siempre **a la misma fecha de cada año** (del 1 de enero al día
del último dato, no el año entero). Lo que solo se sabe al adjudicar —la baja, las ofertas,
los días— se mira además con la misma perspectiva: de los años anteriores cuentan las
adjudicaciones que ya habían salido tal día como hoy, y un trimestre no enseña su cifra
hasta seis meses después de acabar. Sin eso, lo reciente parecería siempre más rápido y con
menos competencia, porque lo primero que se adjudica es lo fácil. Con menos de 20 casos en
un año, o de 10 en un trimestre, no hay cifra. Todo en color de texto y no en verde o rojo,
porque subir no siempre es bueno: una baja que sube es margen que se pierde.

El enlace de consulta a licitación solo junta lo **seguro**: mismo NIF de órgano y mismo
número de expediente, sin mayúsculas ni espacios, con la licitación publicada después.
Muchas consultas cambian de número al licitarse, así que lo enlazado es un mínimo, y el
bloque lo dice. Para hacerlo rápido hay un índice nuevo, que crea la primera búsqueda
después de actualizar —unos 20 segundos en una base de 4 GB, una sola vez, por detrás— y
no la apertura, para no retrasarla; hasta entonces el bloque dice que se está preparando.

Los nombres de órgano y de empresa de «Quién compra», «Quién gana», el mapa de calor y la
cuota llevan a sus fichas.

**Y todo lo demás lleva a sus expedientes.** Pulsar febrero en «Ritmo de publicación», el
País Vasco en el mapa, un tramo de importes, una celda del mapa de calor, un trozo de la
cuota o un mes de «Lo que vence» abre una lista con **exactamente** los expedientes que
cuenta ese elemento: el mismo número del tooltip, que lo avisa con «Pulsa para ver los
15». Van con la tarjeta de siempre, que abre la licitación, y **«‹»** vuelve al gráfico a
la misma altura. También con el teclado: Tab hasta la columna y Enter.

No se manda a la Bandeja porque no sabe filtrar por mes, tramo, CPV ni empresa, con una
temática no tiene esas fichas y cuenta por anuncio donde la Analítica cuenta por
expediente: el número no cuadraría. La lista sale de la misma cuenta que el gráfico, y una
prueba recorre cada elemento de cada gráfico para que no se separen nunca. Tres cosas de
esa lista:

- **Un mes del año son ese mes de todos los años del periodo**, del más reciente al más
  antiguo: la línea es este año y la banda, los anteriores.
- **Cada tarjeta lleva delante la cifra que la mete ahí** —el mayor importe publicado, la
  baja, los días de plazo, el importe adjudicado, cuándo acaba—, porque no siempre es la de
  la tarjeta: el importe de un tramo es el mayor publicado del expediente, y la tarjeta
  enseña el de su último anuncio.
- **En el mapa, lo de más de 50 M€ va aparte**: no suma en la baldosa ni en las barras de
  importe, pero sí en las de número.

Las filas de «Los cinco mayores» y de los contratos apartados del reparto por comunidades
abren la licitación directamente. «Qué tengo de verdad hoy» sigue llevando a la Bandeja,
que es donde se tría. La primera vez que se pulsa un tramo de «Cuándo entra en el forecast»
con «Toda la IT» tarda unos segundos (cruza el historial de cambios); los siguientes, no.

El ámbito puede ser tus perfiles —todos o uno— o una **temática del mercado** de las de
«Otras licitaciones», o toda la IT junta. Con una temática se mira el mercado entero, case
o no con tus perfiles, y todos los bloques se recalculan sobre él: calendario, importes,
comunidades, quién compra, quién gana… Dos cosas cambian: no hay **cartera**, porque la
cartera es tu triaje y tus puntuaciones, y el bloque de CPV no enseña «los códigos de tu
producto». «Resto de licitaciones» no se ofrece: son 600.000 fichas de obras y limpieza, y
analizarlas tardaría mucho para no decir nada del mercado IT.

La primera vez que se mira una temática tarda unos segundos —«Toda la IT», la más grande,
hasta cinco o diez—; después queda guardada hasta que entra algo nuevo en la base.

Los cuatro bloques de comunidades van emparejados, dinero a la izquierda y número a la
derecha, porque **los dos órdenes casi nunca coinciden y ahí está la información**:
Cataluña es la 3.ª por euros y la **2.ª por operaciones**, País Vasco la 10.ª y la 6.ª. Un
mercado de muchos contratos pequeños y uno de pocos contratos grandes se trabajan distinto.

Tres cosas que conviene tener en la cabeza al leer el reparto territorial:

- **La comunidad es la del órgano que contrata, no la del trabajo.** Los órganos de compra
  centralizada del Estado están en Madrid, así que Madrid absorbe las compras nacionales:
  medido, el 67% de su dinero adjudicado son cuatro órganos estatales —Racionalización y
  Centralización (26%), Adquisiciones de Armamento (19,5%), Administración Digital (12,9%)
  e Infraestructura del MDE (8,3%)—, mientras que los órganos propios de la Comunidad de
  Madrid no llegan al 7%. «Madrid» aquí no es el mercado madrileño, y compararlo con el PIB
  regional es comparar cosas distintas.
- **El importe de un expediente suma sus lotes, no coge el mayor.** Cataluña publica una
  fila por lote y PLACSP una por licitación; con un máximo a secas se contaba el lote mayor
  y se tiraban los demás. Es la única comunidad que se veía afectada: 51,9 M€ contra los
  61,7 M€ reales, un 19% de menos, que la hacía caer del tercer puesto al cuarto.
- **Los gráficos de número no aplican el corte de 50 M€.** Un recuento no lo desequilibra un
  contrato grande, y apartarlo escondería licitaciones a las que sí se puede ir. Por eso una
  comunidad puede aparecer con más expedientes en el gráfico de número que junto a su barra
  de dinero, y el pie de cada gráfico lo dice.

Y hay tres cosas que esta pestaña **no** hace, todas por el mismo motivo:

- **No da cifras de dinero total, salvo en el reparto por comunidad.** La clave que agrupa
  los anuncios de un mismo expediente no cruza fuentes, así que 126 expedientes están
  repetidos entre PLACSP y TED y arrastran casi 1.000 M€ de aire: en el resto de los
  bloques solo hay medianas, tramos y recuentos. El reparto territorial es la excepción, y
  no por comodidad: TED no publica región, así que de cada pareja duplicada su copia cae
  en «sin comunidad» y no en el total de ninguna. Es el único corte de esta base que se
  puede sumar sin contar dos veces lo mismo, y hay una prueba que lo vigila.
- **Y aun ahí aparta los macro-contratos, pero los enseña.** Un sistema dinámico de
  adquisición de 2.646 M€ no es un contrato al que presentarse, y en la misma escala deja
  a diecisiete comunidades pintando una raya de un píxel. Los de más de 50 M€ salen de las
  barras y van al pie con su nombre, su importe y el total de verdad de su comunidad. En
  lo que está vivo son el 96% del dinero, y ése es justo el dato: hoy no hay un mercado
  repartido, hay cuatro plataformas de compra.
- **No da medias de importe.** La media son 4 millones y la mediana 169.000: cinco
  contratos son la mitad del total. Esos cinco salen con nombre y órgano, y ahí se ve que
  tres son el mismo acuerdo marco repetido.
- **No esconde lo que descarta.** En la baja de adjudicación, la mitad de la muestra no
  sirve —la fuente repitió el presupuesto en lugar del precio, compara un lote contra el
  total del marco o tiene varios lotes sin el importe de cada uno— y sale en pantalla con
  su recuento, no en un asterisco.

Cada bloque tiene además un mínimo por debajo del cual no se pinta: una mediana de doce
casos presentada como una mediana es peor que un hueco.

**«Qué tengo de verdad hoy» lleva a la Bandeja.** «Coincidencias» es todo lo que ha casado
con tus perfiles desde que hay datos, abierto o no —por eso son cientos—; «con plazo
abierto» es lo que se puede presentar hoy, lo mismo que el contador «abiertas» de la
Bandeja. Al pulsar una cifra o un tramo, la Bandeja enseña exactamente esas licitaciones
—con el mismo perfil y quitando los demás filtros, para que el número cuadre— y lo dice
en «Filtrando por», con un botón para quitarlo. «Publicadas o por salir» es el estado que
publica la fuente y puede ser mucho más que «con plazo abierto»: muchas siguen
«publicadas» con el plazo vencido.

**Exportar PDF**, junto al ámbito, guarda la pestaña entera en un PDF donde elijas, con el
ámbito, el periodo y la fecha en la cabecera. En el navegador (`start.command`) abre el
diálogo de imprimir, donde está «Guardar como PDF».

Y en la Bandeja, **Exportar CSV** baja lo que estés viendo con todos los filtros
aplicados, listo para Excel. En la aplicación, cualquier exportación —CSV, Excel o PDF—
pregunta dónde guardarla y recuerda la última carpeta.

### Comandos

```bash
python3 radar.py ingest                       # descarga las novedades
python3 radar.py ingest --primera-carga       # instalación nueva: trae el histórico
python3 radar.py ingest --backfill 2024,2025  # trae el histórico de esos años
python3 radar.py match                        # reevalúa los perfiles sin descargar
python3 radar.py clasificar                   # reclasifica todo por temática (un minuto)
python3 radar.py serve                        # abre la aplicación
python3 radar.py vencimientos --meses 6       # contratos que vencen pronto
python3 radar.py vencimientos --estimar 2024,2025,2026  # estima el fin de lo ya guardado (una vez)
python3 radar.py adjudicatarios               # quién gana estos contratos
python3 radar.py export salida.csv            # exporta a CSV
python3 radar.py programar                    # descarga automática cada mañana
python3 radar.py estado                       # cifras y salud de las fuentes
python3 radar.py doctor                       # ¿está todo en su sitio?
python3 radar.py completar                    # rellena lo guardado con los ZIP ya descargados (una vez)
python3 radar.py compactar                    # devuelve al disco lo que la base ocupa sin usar
python3 radar.py actualizar --solo-comprobar  # ¿hay una versión nueva del programa?
python3 radar.py actualizar                   # la instala
```

`ingest` solo reevalúa los perfiles sobre lo que acaba de traer, que es lo que hace que
la descarga de cada mañana termine en segundos en vez de repasar las 673.755 fichas de
la base. Si cambias los términos de búsqueda, lo detecta y repasa todo igualmente; y
`match` siempre lo mira todo, para eso está. Esa pasada completa confirma lote a lote, así
que mientras dura puedes seguir triando y escribiendo notas: antes tenía la base tomada
todo el rato y lo que guardaras acababa en «la base de datos está ocupada».

`completar` es para una sola vez, en una base con histórico de antes de la 2.9.0. Desde esa
versión se leen el nº de ofertas, los criterios de adjudicación, las prórrogas, el contacto
del órgano y el importe de cada lote, pero solo en lo que entraba a partir de ahí: de 533
anuncios de la bandeja, 9 tenían el nº de ofertas y «¿Cuántos compiten?» salía vacío. El
dato estaba en los ZIP de `data/cache`, y esto los relee: no descarga nada, no crea fichas
ni cambia coincidencias, y se puede seguir triando mientras corre. Lo que ya se sabía no se
pisa, y los datos del resultado solo se copian si el ganador es el mismo. Con
`completar 2025,2026` mira solo esos años.

`compactar` es para de vez en cuando. SQLite no encoge el fichero cuando una ficha se
reescribe, y con las republicaciones de PLACSP el espacio sin usar se acumula; además
pasa la base a páginas de 16 KB, que con fichas de más de un KB desperdician mucho menos
que las de 4. Medido en una base de 4,18 GB: queda en 3,54 GB, en un par de minutos. Pide
el doble del tamaño de la base libre en disco y, mientras corre, la aplicación no puede
guardar nada, así que mejor con ella cerrada (abierta compacta igual, pero sin cambiar el
tamaño de página). `doctor` avisa cuando una base grande lleva más de tres meses sin
compactar.

### Historial de versiones

Al pie de la barra lateral, debajo de Términos de búsqueda. Enseña **todas las versiones
publicadas**, de la más nueva a la más antigua, con sus notas: las mismas que salen en la
pantalla de arranque al actualizarse, así que lo que se escribe en cada release es lo que
se lee aquí. La que tienes instalada va marcada como **«la tuya»**, y si hay alguna más
nueva sin instalar se dice (se instala sola la próxima vez que abras la aplicación). Las
notas se piden a GitHub y se recuerdan diez minutos; sin conexión, la vista lo dice y
enlaza a la página de versiones.

### Actualizar el programa

Lo hace sola la aplicación, cada vez que se abre, y no hay botón para hacerlo ni para
dejarlo para luego: una actualización que se puede aplazar se aplaza para siempre. La
pantalla de arranque pregunta a GitHub por la **última release publicada**; si es más
nueva que la tuya, la descarga, la instala y la aplicación se reinicia sola con ella,
antes de ponerse a buscar licitaciones. Desde la terminal se puede hacer igual con los
dos comandos de arriba.

**No toca `data/`**, donde están tu base, tu triaje y tus notas, **ni
`config/perfiles.json`**, que son tus términos de búsqueda. Si hay una descarga en
marcha, espera a que termine —o, si es la carga inicial, lo deja para la próxima vez—.
Los cambios en la base de datos que traiga la versión nueva se aplican solos al
arrancar.

Al reabrirse con la versión nueva, la pantalla de arranque lo confirma y enseña las
**novedades desde la versión que tenías**, que son las notas de las releases de GitHub
de cada versión intermedia (hasta seis; el resto, enlazadas). Se leen mientras sigue la
búsqueda de licitaciones, y al acabar las dos cosas la pantalla espera a **Continuar**.
Si la cierras antes de pulsarlo, las vuelves a ver la próxima vez. Sin actualización de
por medio, el arranque es como siempre y se quita solo. En una instalación nueva, sin
ninguna versión apuntada, la pantalla da la bienvenida y enseña las notas de la versión
con la que empiezas.

Para saber desde qué versión vienes se apunta en la base la versión con la que se abrió
la aplicación la última vez (`version_vista` en `preferencias`). La primera vez que se
actualiza desde una versión anterior a la 1.8.0 todavía no estaba apuntada: entonces se
sabe que hubo actualización por el registro del actualizador, pero no siempre desde
cuál, y se enseñan solo las novedades de la versión a la que se ha llegado.

Si no hay internet, o GitHub no contesta, se sigue con la versión que hay: no es
saltarse la actualización, es que no ha habido respuesta. Y si la instalación falla, se
queda como estaba, lo dice en un aviso en la cabecera y lo vuelve a intentar la
siguiente vez.

Cómo se instala depende de qué copia sea:

- **Copia de trabajo** (esta carpeta, clonada del repositorio): se descarga el zip que
  GitHub genera del tag y se sustituye el código —`radar/`, `web/`, `radar.py`,
  `start.command`, `macos/` y los certificados—, apartando lo anterior en
  `data/actualizacion/anterior/` para poder volver atrás. Ese respaldo se borra solo en
  cuanto la versión nueva arranca bien (abre la base y la pone al día); si no llegara a
  arrancar, sigue ahí para devolverlo a su sitio a mano. Hasta la 2.9.0 se guardaba al
  lado del código como `radar.anterior/`, `web.anterior/`…: la 2.10.0 los borra al
  arrancar. Después se reinicia el servidor y, si estás en
  `Radar de Licitaciones.app`, la ventana se rehace con
  `herramientas/construir_app.py --forzar` y se vuelve a abrir. En el navegador
  (`start.command`) se recarga la página.
- **App recibida de alguien**, que lleva el programa dentro: no hay ficheros que
  sustituir, así que se descarga el **`.app` adjunto a la release**, se comprueba —el
  SHA-256 que publica GitHub, que es la aplicación de verdad, con la versión que dice—
  y se deja preparado en `~/Library/Application Support/Radar de Licitaciones`. Al
  cerrarse, la ventana se cambia por la nueva en el mismo sitio y la abre. Los datos
  están fuera de la app, así que no se pierde nada.

  Si la app está en una carpeta donde tu usuario no puede escribir —Aplicaciones sin ser
  administrador—, el cambio falla, se reabre la vieja y no se reintenta hasta el día
  siguiente, para no entrar en bucle. Entonces toca bajarla de la release y arrastrarla
  encima, como cualquier programa de Mac.

### Publicar una versión

Lo que mira el actualizador es la **última release publicada en GitHub**, así que subir
código al repositorio no actualiza a nadie. Para publicar una:

1. Sube `__version__` en `radar/__init__.py`.
2. Reconstruye la app, deja el binario compilado en el repositorio y empaqueta el
   `.app` para adjuntarlo:

   ```bash
   python3 herramientas/construir_app.py --forzar --prefabricar --zip
   ```

   `--prefabricar` actualiza `macos/prefabricado/radar`, de donde saca la ventana nativa
   quien no tenga las herramientas de Apple. `--zip` deja un
   «Radar de Licitaciones X.Y.Z.zip» y te dice su SHA-256.
3. **Adjunta ese zip a la release.** Es lo que descarga la app empaquetada para
   actualizarse sola; lo localiza por el nombre, así que basta con que lleve «Radar» y
   acabe en `.zip`. Si te lo olvidas, esas copias no pueden actualizarse: lo dicen en un
   aviso con la página de la release, y le toca a cada uno buscar el fichero a mano.
4. Etiqueta la release con ese mismo número. Si no coinciden, el actualizador se niega a
   instalarla —que es lo que se quiere cuando el paquete no es lo que dice ser—.

```bash
gh release create v1.1.0 --title "v1.1.0 — …" --notes "…"
```

**Las notas se leen dentro de la aplicación**: son lo que enseña la pantalla de arranque
como novedades al actualizarse. Escríbelas para quien la usa —qué hay nuevo y para qué
sirve—, con `##` para los apartados y `-` para las listas. La línea del SHA-256 no se
enseña.

Para la copia de trabajo lo que se descarga es el zip que GitHub genera del propio tag,
no un fichero que haya que subir. Y **el repositorio tiene que ser público**: si no, la
comprobación de versión recibe un 404 y nadie se actualiza.

**Publicar una release es publicarla para todos a la vez**: la próxima vez que cada
compañero abra la aplicación, se la instalará sin preguntar.

Sobre el SHA-256, que tiene dos mitades y conviene no confundirlas.

Para la **copia de trabajo** no se comprueba ningún SHA. Se hacía —buscaba uno en las
notas y exigía que cuadrara— y era una trampa por partida doble: ese zip lo genera GitHub
al vuelo desde el tag y su suma puede cambiar sin que cambie el código, y el SHA que sí
llevan las notas es el del `.app`. Con la v1.5.0 eso bloqueaba la instalación en toda
copia de trabajo. La defensa real es HTTPS contra este repositorio.

Para el **zip del `.app`** es distinto: ese fichero lo subes tú y su hash es estable.
GitHub calcula el suyo al subirlo (el `digest` del adjunto) y es el que se exige; si no
lo diera, vale el que imprime `--zip` pegado en las notas, que además sirve para que
quien reciba la app por otro camino pueda contrastarlo.

### Que se actualice solo

```bash
python3 radar.py programar --hora 8 --minuto 30
```

Crea una tarea de macOS (`~/Library/LaunchAgents/com.licitaciones-radar.ingesta.plist`)
que descarga las novedades cada mañana. Es **el único fichero que este proyecto
escribe fuera de su carpeta**, y el comando te dice cuál es antes de crearlo. El
registro queda en `data/ingest.log`. Para quitarlo:

```bash
python3 radar.py programar --desinstalar
```

Si prefieres hacerlo a mano, `start.command` descarga y abre la bandeja de una vez.

---

## Afinar la búsqueda

Desde la pestaña **«Términos de búsqueda»** de la aplicación. Cada perfil tiene una
caja por tipo de término, una palabra por línea. Antes de guardar, **«Ver qué
cambiaría»** te dice cuántas licitaciones entran y salen con los términos nuevos, con
ejemplos: cambiar una palabra a ciegas sobre más de cien mil registros es la forma más
rápida de llenar la bandeja de ruido. Lo que escribes y no guardas sigue ahí si vas a otra
pestaña y vuelves, con el aviso «Tienes cambios sin guardar»; **«Descartar cambios»** lo deja
como estaba. Al cerrar la aplicación sí se pierde.

**«Términos que quizá te faltan»**, debajo de los perfiles, busca lo contrario: lo parecido
que hoy **no** entra. Compara las coincidencias de cada perfil con el resto del mercado IT y
propone dos cosas: otras formas de escribir un término fuerte («proteccion de correo» cuando
buscas «proteccion del correo electronico») y palabras que acompañan a lo que ya entra y casi
no salen fuera, como una marca («proofpoint»). Cada propuesta dice cuántos expedientes
traería, con tus exclusiones y tu importe mínimo aplicados, y enseña ejemplos. **Añadir** la
escribe en su caja sin guardar nada; **No me sirve** hace que no vuelva a salir. Son
propuestas: alguna será ruido, y para eso están los ejemplos. Solo aprende de lo que entra
por un término fuerte, y no de lo que has descartado.

Al guardar se reevalúa todo lo descargado sin volver a bajar nada. Se guarda una copia
del fichero anterior en `config/perfiles.anterior.json`.

También se puede editar **`config/perfiles.json`** a mano y lanzar
`python3 radar.py match`; es el mismo fichero.

Ese fichero **no se versiona**: se crea solo la primera vez copiando
`config/perfiles.ejemplo.json`, que es genérico a propósito. Los términos con los que
buscas de verdad —las raíces, las erratas que aparecen en los pliegos, las variantes en
las lenguas cooficiales— son tu trabajo y el que marca la diferencia entre encontrar un
contrato y no verlo. Se quedan en tu equipo, no viajan al repositorio y ninguna
actualización los toca.

Hay tres niveles de términos, y la distinción es la que hace que la herramienta sea
usable en lugar de un vertedero:

| Campo | Para qué |
|---|---|
| `terminos_fuertes` | Se bastan solos: `phishing`, `dmarc`, `ingenieria social`. |
| `terminos_debiles` | Ambiguos (`concienci`, `formacion`). Solo entran si además aparece algo de `contexto_requerido`. |
| `contexto_requerido` | Lo que confirma que va de seguridad: `ciberseguridad`, `malware`, `iso 27001`… |
| `cpv_prefijos` | Suman puntos, pero **nunca** aceptan por sí solos. Acotan la familia: `72500000` cubre todo el grupo `725*`, incluido `72514300`. |
| `excluir` | Manda sobre todo lo demás. |
| `importe_minimo` | Solo descarta cuando el importe se conoce. Se compara con el valor estimado, no con el presupuesto base. |
| `terminos_consulta` | Lo que se le pregunta a TED y Cataluña, que filtran en su servidor. |

Cinco cosas aprendidas peleando con los datos reales, y que conviene respetar al
editar:

1. **Usa raíces, no palabras completas.** `conscienci` cubre *conscienciar*,
   *conscienciació* y *concienciación*. Los pliegos usan tanto el verbo como el
   sustantivo. Cada término casa **a principio de palabra y crece hacia la
   derecha**: la raíz sigue funcionando, pero `formacion` ya no aparece dentro de
   «sistemas de in**formación**». Ese detalle no es cosmético — cuando se comparaba
   con un simple «está contenido en», 612 de 943 coincidencias de una base real
   habían entrado por ahí, y el panel «Por qué ha entrado» citaba una formación que
   el pliego no mencionaba.
2. **Deja las erratas.** `phising` con una sola s aparece tal cual en pliegos
   publicados; sin esa variante se pierde negocio real.
3. **Los textos de Cataluña están en catalán.** Incluye las dos formas
   (*ciberseguridad* y *ciberseguretat*). Los acentos son indiferentes.
4. **El espacio final cuenta.** `spf ` con espacio final exige la sigla suelta: casa
   en «registros SPF y DKIM», pero no en «spfx». Sin ese espacio sería una raíz y
   crecería hacia la derecha (aunque nunca casa en medio de una palabra). La pantalla
   no recorta los espacios, y avisa cuando un término de tres letras o menos va sin él.

   **El ENS no se escribe como término.** En catalán «ens» es «ente» («l'Ens
   d'Abastament d'Aigua Ter-Llobregat», «els ens locals») y también «nos», y como los
   términos se comparan en minúsculas, `ens ` metía en la bandeja formación general de
   entes catalanes: 37 fichas de una base real. Ahora el programa mira la sigla en el
   texto original, **en mayúsculas**, y cuando aparece añade al texto «esquema nacional
   de seguridad», que es lo que tiene que estar en tus términos. «Codi ENS» —el código
   de centro educativo de la Generalitat— y los entes con nombre en mayúsculas
   («L'ENS D'ABASTAMENT») no cuentan.
5. **Cuidado con las siglas cortas.** `spf` parecía inofensivo y colaba diez
   licitaciones absurdas: protección solar en socorrismo de playas, ratones SPF de
   laboratorio y «Entidades SPF» (Sector Público Foral). Está como término ambiguo,
   así que solo entra con contexto de seguridad.

Y un aviso: no metas palabras genéricas (`seguridad`, `email`) en
`terminos_consulta`. Se probó, y hacía que TED devolviera más de 12.000 avisos para
quedarse en los mismos 200 buenos.

---

## Qué cubre

| Fuente | Qué aporta |
|---|---|
| **PLACSP – licitaciones** | La mayor parte de España: Estado, comunidades, ayuntamientos. |
| **PLACSP – plataformas agregadas** | Las comunidades con plataforma propia, que PLACSP recoge por agregación: **País Vasco, Navarra y Galicia**, además de Cataluña, Andalucía, Madrid y La Rioja. |
| **PLACSP – consultas preliminares de mercado** | La administración preguntando al mercado **antes** de escribir el pliego. Es donde todavía se puede influir; en el anuncio ya solo se compite. |
| **TED (Unión Europea)** | Lo que supera el umbral europeo, más los anuncios de adjudicación (quién ganó y por cuánto). |
| **Cataluña** | Su plataforma propia, con más detalle que lo que llega agregado: duración del contrato, lotes y adjudicatario. |

También están los **contratos menores** de PLACSP, sin activar por defecto:

```bash
python3 radar.py ingest --fuente placsp:menores
```

No los recomendamos, y ahora con una medida en vez de una intuición: sobre una
muestra de **6.572 contratos menores reales solo 2 pasaban el filtro** (0,03%), y uno
de ellos venía con el importe mal puesto. Aquí se decía que ahí vivían los pilotos de
concienciación; los datos no lo sostienen. Es mucho volumen para casi nada, y además
la mayoría cae de todas formas por `importe_minimo`.

### Lo que NO cubre

- **El contenido de los PDF de los pliegos.** Se busca en el título, el objeto y la
  descripción de los lotes, no dentro de los documentos. Es la mejora que más
  precisión daría y la primera candidata para una segunda fase.
- **El filtro por comunidad no se aplica a los avisos de TED.** TED no expone ningún
  campo de región utilizable en su API (se probaron todos los `place-performance-*`),
  así que sus licitaciones aparecen sin comunidad. Para el resto de fuentes sí
  funciona.
- **Los registros de contratos de los portales autonómicos.** Andalucía,
  C. Valenciana, Castilla y León, Asturias, Canarias y Aragón publican sus propios
  CSV/API, pero **no son licitaciones nuevas**: son registros de contratos ya
  formalizados (el de Castilla y León enlaza cada fila a `contrataciondelestado.es`). Se
  pensó usarlos para completar Vencimientos con su `adjudicatario`,
  `fecha_formalizacion` y `plazo_de_ejecucion_meses`, y antes se midió: en esas seis
  comunidades no queda **ningún** expediente adjudicado de tus perfiles sin fecha de fin.
  Lo que faltaba estaba en otro sitio —anuncios de adjudicación sin duración cuyo
  expediente sí la publicaba en otro anuncio— y se ha resuelto estimando por expediente
  (ver [Vencimientos](#vencimientos)), que da fecha de fin a unas 1.600 filas de la base.
- **Avisos fuera de la aplicación.** Los avisos son el número del icono del Dock y la
  notificación de macOS, y solo mientras la aplicación está en marcha (con la ventana
  cerrada sí; con ⌘Q no). No hay correo ni Slack.
- **Una instancia compartida.** Cada persona tiene su base y su triaje.

Sobre el conector nativo de Euskadi: se investigó y **no hace falta**. Su API existe
(`api.euskadi.eus` responde) pero no publica el endpoint de contratación y todas las
rutas probadas devuelven 403 o 404. Al analizar el dataset de plataformas agregadas
resultó que ya cubre País Vasco, Navarra y Galicia con los campos completos, así que
activarlo salió gratis y con menos mantenimiento que escribir tres conectores.

Y sobre buscar más fuentes de licitaciones en general: **no hay dónde**. El artículo
347 de la LCSP obliga a publicar todo anuncio de licitación en PLACSP o en una
plataforma autonómica interconectada con ella, así que una licitación que no esté en
PLACSP no existe legalmente. Lo que se midió al comprobarlo: las plataformas
agregadas cubren Cataluña, Andalucía, País Vasco, Madrid, Galicia, Navarra y La
Rioja; **las otras diez comunidades llegan por `placsp:licitaciones`**, no por
agregadas. Si ves poco volumen de Valencia, Castilla y León, Aragón o Murcia, no
falta un conector: falta el histórico de `placsp:licitaciones`.

```bash
python3 radar.py ingest --fuente placsp:licitaciones --backfill 2024,2025,2026
```

---

## Qué esperar del filtro

Sobre un histórico de 2024–2026 el filtro deja pasar **menos de una diezmilésima de lo
que descarga**: 519 anuncios de 686.302. Es un filtro deliberadamente estrecho, y esa es
la decisión de fondo: la bandeja está calibrada para lo que se vende —concienciación y
protección del correo— y no para la ciberseguridad en general.

La configuración de referencia trae cuatro perfiles y **solo tres activos**:

| Perfil | Anuncios | |
|---|---|---|
| Concienciación y phishing | 412 | el nicho: simulaciones, formación, cultura de seguridad |
| Protección del correo electrónico | 107 | DMARC, pasarelas, antiphishing, antispam |
| Consultas previas al mercado | 0 hoy | vigilancia: avisa cuando salga una consulta preliminar del nicho |
| ~~Ciberseguridad y seguridad de la información~~ | desactivado | SOC, ENS, pentesting, seguridad gestionada |

El cuarto está **desactivado a propósito**, y merece la pena saber por qué: aportaba
3.123 de las 3.780 coincidencias que había antes, cuatro de cada cinco fichas de la
bandeja, y ninguna era presentable. Si algún día el catálogo se amplía a servicios de
ciberseguridad más generales, se reactiva marcando **«activo»** en la pestaña «Términos
de búsqueda» y pulsando **«Guardar y aplicar»**: sus 41 términos siguen escritos en el
fichero. Al guardar se reevalúa todo lo descargado y el perfil aparece en el acto en el
desplegable de la bandeja, con sus coincidencias. A mano es lo mismo, `"activo": true`
en `config/perfiles.json` y relanzar `match`.

El de **consultas previas** está en cero y también es a propósito. Son las consultas
preliminares al mercado, el único momento en que todavía se puede influir en un pliego
antes de que se escriba, así que vale la pena tener el canal abierto aunque hoy no pase
nada por él. Estuvo dando catorce fichas hasta que se miraron una por una: boletines
oficiales, remolques carrozados, recambios de SAI y transporte de datos IP. Nueve de las
catorce entraban solo porque el órgano que las publicaba se llama «Agència de
Digitalització, **Ciberseguretat** i Telecomunicacions».

Lo cual lleva a la otra cosa que se arregló midiendo, y que conviene no volver a
romper: **el nombre del organismo no entra en las reglas**. Lo que se indexa para la
caja de búsqueda sí lo lleva —buscar «Viladecans» tiene que funcionar— pero lo que se
evalúa son objeto, descripción y lotes, y nada más. Con el nombre dentro, «Instituto
Nacional de **Ciberseguridad**», «Departament d'Educació i **Formació** Professional» o
«**Ens** d'Abastament d'Aigua Ter-Llobregat» regalaban el término ambiguo, el contexto
requerido, o los dos: eran 125 de las 535 coincidencias del perfil de concienciación, el
23 %, entre ellas «Formación en Gestión de Proyectos Europeos y soft-skills» del INCIBE
y unas obras de un módulo prefabricado. Ninguna de las 125 llevaba un término fuerte, así
que quitar el órgano no costó ni un verdadero positivo. Está en
`Licitacion.texto_reglas`, con los tests en `tests/test_reevaluacion.py`.

Si te sigue pareciendo que hay ruido, endurece `contexto_requerido` o sube
`importe_minimo`.

Un ejemplo de lo que sí encuentra y que se perdería de otra forma: un contrato de
mantenimiento de hardware del Ayuntamiento de Viladecans cuyo **lote 10** era
«programa de conscienciació en CIBERSEGURETAT». Ni el título ni el CPV lo delatan;
aparece porque se indexa también el texto de los lotes.

Sobre las duraciones: se convierten respetando la unidad que declara la fuente. De
vez en cuando el propio comprador se equivoca y publica «36 años» donde quería decir
«36 meses». Se guarda tal cual viene en lugar de corregirlo por nuestra cuenta, así
que si ves una duración absurda en la vista de vencimientos, el error está en el
anuncio original.

---

## Si algo va mal

**Empieza por `python3 radar.py doctor`.** Tarda un segundo y comprueba de una vez lo
que hay debajo de casi todos los problemas: la versión de Python, que el almacén de
certificados siga vigente, el espacio libre, que la base se abra y esté al día, que los
términos de búsqueda sean válidos, que ninguna fuente haya fallado, que no haya un
cerrojo de una descarga muerta bloqueando las búsquedas, que la caché no tenga
ZIP ilegibles y que la tarea de cada mañana esté cargada de verdad. Cada cosa que no
esté bien viene con el comando que la arregla.

No toca nada: abre la base en solo lectura y no crea ni migra nada. Dos comprobaciones
se piden aparte porque no son instantáneas:

```bash
python3 radar.py doctor --integridad   # ¿la base está dañada? lee los 3 GB: ~50 s
python3 radar.py doctor --con-red      # ¿hay una versión nueva publicada?
```

**La app se queda en «Arrancando el radar…».** Significa que el servidor de Python no
ha llegado a contestar. Para ver por qué, arranca el binario desde la terminal en lugar
de con doble clic: escribe por la salida de error lo que va encontrando —la carpeta del
proyecto, qué Python ha elegido, si ha podido lanzar el servidor—.

```bash
"./Radar de Licitaciones.app/Contents/MacOS/radar"
```

La causa habitual es que no haya un Python 3.9+ instalado; la app no lo empaqueta y
macOS ya no lo trae de serie. La otra es una copia de la app montada a medias, sin el
programa dentro: se arregla volviéndola a montar. Mientras tanto, `start.command` sigue
funcionando.

**`python3 radar.py estado`** dice cuándo se ejecutó cada fuente por última vez, qué
trajo y si falló. La bandeja avisa arriba en rojo cuando una fuente se rompe: sin ese
aviso, «esta semana no hay licitaciones» y «el conector está roto» se ven igual.

**Error de certificado / TLS al descargar de PLACSP.** El almacén de certificados de
macOS no incluye la raíz de la FNMT que firma PLACSP, así que el proyecto lleva su
propio `config/certs/ca-bundle.pem`. Si caduca:

```bash
pip install --upgrade certifi && python3 herramientas/regenerar_ca_bundle.py
```

Nunca se desactiva la verificación de certificados; el script aborta si el bundle
nuevo no trae las raíces españolas.

**He cambiado un perfil y no aparece lo que esperaba.** `match` solo reevalúa lo que
ya está descargado. Si el término nuevo hay que preguntárselo a TED o a Cataluña:

```bash
python3 radar.py ingest --reiniciar-cursor --dias 365
```

**Quiero empezar de cero.** Borra la carpeta `data/` y vuelve a lanzar `ingest`. El
triaje y las notas viven ahí, así que se pierden.

**La base ocupa mucho.** Con todo el histórico son unos 3 GB, porque son cientos de
miles de licitaciones. No se comparte al pasar la carpeta a un compañero:
`data/` está en el `.gitignore` a propósito y cada uno construye la suya, con su triaje
y sus notas. Si no te interesa el histórico, borra `data/` y haz una ingesta normal, sin
`--primera-carga`: te quedarás con la ventana de los últimos días.

Y los ZIP del histórico se guardan en `data/cache/` para no volver a descargarlos, que
son otros **5,3 GB**: entre las dos cosas, `data/` se planta en 8,5 GB. `python3
radar.py estado` te dice cuánto ocupan y `python3 radar.py estado --limpiar-cache` los
borra sin perder ningún dato —se volverán a bajar la próxima vez que pidas histórico—.
Ahí pueden aparecer también ficheros `.parcial`: son descargas cortadas a medias que se
guardan por si el servidor permitiera continuarlas. `--limpiar-cache` también se los
lleva, y borrarlos no pierde nada.

Los ZIP de años cerrados no se vuelven a pedir nunca, porque ya no cambian. El del año
en curso sí: PLACSP lo reescribe cada día, así que si el que tienes guardado pasa de un
día, el siguiente `--backfill` o `--primera-carga` lo refresca. Y si esa descarga falla,
se sigue usando el viejo con un aviso en el registro en lugar de quedarte sin nada.

**Venía de una versión anterior.** No hay que hacer nada: al arrancar se añaden las
columnas que falten y se recalculan las claves de agrupación sin volver a descargar,
conservando el triaje y las notas. La primera ingesta marcará muchas licitaciones
como «actualizadas» —es solo que ahora se guardan más campos— pero el historial no se
ensucia: solo anota versión cuando cambia el estado, el adjudicatario o el importe.

---

## Cómo está hecho

Python 3 con **cero dependencias externas** (solo biblioteca estándar) y un frontend
estático sin compilar. Es deliberado: cualquiera puede clonar la carpeta y arrancar
sin instalar nada.

Con una excepción, que conviene decir clara: la ventana nativa de macOS es un programa
de Swift compilado, y su binario **sí está en el repositorio** (`macos/prefabricado/`).
No es una dependencia —nada de Python lo necesita, y `start.command` funciona igual sin
él— pero es el único trozo de este proyecto que no se puede leer antes de ejecutarlo. Se
comprometió porque el zip de una release de GitHub solo lleva fuentes, y un compañero sin
las herramientas de Apple instaladas no podría compilarlo. El fuente está al lado, en
`macos/Radar.swift`, y se reconstruye con `python3 herramientas/construir_app.py`.

```
radar.py              punto de entrada de la línea de comandos
radar/
  rutas.py            dónde está el código y dónde se escriben los datos
  net.py              descargas con TLS verificado, reintentos y reanudación
  model.py            el modelo común al que traducen todas las fuentes
  db.py               SQLite: esquema, migraciones, dedup e historial
  matching.py         el motor de reglas
  consultas/          las consultas de las vistas, la analítica y el CSV, por vistas y en
                      capas (`consultas/__init__.py` cuenta cuáles)
  pipeline.py         orquesta la ingesta: qué fuentes, en qué orden, por etapas
  server.py           servidor local (solo 127.0.0.1)
  busqueda.py         lanza la ingesta en segundo plano y su cerrojo
  progreso.py         el indicador de la terminal y la instantánea que lee la app
  programar.py        la tarea diaria de macOS
  actualizacion.py    traer una versión nueva sin salir de la aplicación
  diagnostico.py      las comprobaciones de `radar.py doctor`
  sources/            un conector por fuente, independientes entre sí
config/perfiles.json  tus búsquedas guardadas — esto es lo que se edita (no se versiona)
config/perfiles.equipo.json  los términos del equipo: viajan en la app (`radar.py compartir-perfiles`)
config/perfiles.ejemplo.json  la plantilla genérica de la que se crea el anterior
web/                  la interfaz: index.html, styles.css y js/
web/js/               catorce scripts clásicos, sin compilar; inicio.js, el que arranca, va el último
macos/Radar.swift     la ventana nativa: arranca el servidor y lo enseña
macos/icono.svg       el icono, en texto; se rasteriza al montar la app
macos/prefabricado/   el binario ya compilado, para quien no tenga las herramientas
herramientas/construir_app.py  monta «Radar de Licitaciones.app»
tests/                1.170 pruebas, con datos reales de las fuentes como fixtures
data/radar.db         la base (se crea sola; aquí vive tu triaje)
data/cache/           los ZIP del histórico, para no volver a bajarlos
data/busqueda.log     lo que va contando la descarga lanzada desde la aplicación
```

Los conectores están aislados a propósito: si Cataluña cambia su esquema una mañana,
el resto de la ingesta sigue funcionando y la bandeja lo dice.

**`radar/rutas.py` merece un párrafo**, porque es lo que permite repartir el programa en
un solo fichero. Durante mucho tiempo todo colgaba de la carpeta del proyecto: ahí vivían
`radar/` y también `data/radar.db`. Para una copia clonada del repositorio eso está bien
y sigue siendo lo que pasa. Lo que no permitía era meter el código dentro de un `.app`,
porque ahí no se puede escribir. Así que hay dos raíces y no una: `CODIGO`, de donde se
lee —`web/`, los certificados, la plantilla de perfiles—, y `DATOS`, donde se escribe
—la base, la caché, el `perfiles.json` de cada uno—. La regla que las separa está en el
docstring del módulo y se resume en la tabla de «Dónde viven tus datos», más arriba.

Si algún día hay que añadir un fichero que el programa escriba, va en `DATOS`. Si es algo
que solo se lee, en `CODIGO`. Ponerlo en el sitio equivocado no falla en una copia de
trabajo —las dos raíces son la misma— y falla en la app empaquetada, que es el peor sitio
donde enterarse.

```bash
python3 -m unittest discover -s tests -t .
```

Se ejecutan también en cada push, en Python 3.9 —el mínimo que se declara arriba, y el
que se rompe sin que nadie lo note en un equipo con un Python nuevo— y en 3.13, en Linux
y en macOS. La receta está en `.github/workflows/tests.yml`.

Los tests incluyen licitaciones reales verificadas (entre ellas la oficina de
concienciación de LANTIK, 915.000 €, y una plataforma de phishing sin CPV ni más pista
que la errata «phising») y una colección de falsos positivos observados
—concienciación medioambiental, seguridad vial, prevención de riesgos laborales,
«sistemas de información» que no es «formación», crema solar con SPF 50— que deben
seguir quedando fuera. Si tocas `matching.py` o los perfiles, esos tests te dicen si
has roto la precisión.

Y hay un grupo que está en el bando de los que NO deben entrar aunque sean contratos de
ciberseguridad de verdad: la oficina de ciberseguridad del Ministerio de Cultura
(1.031.857 €), la seguridad de la información de la Seguridad Social (22,9 M€) y una
asistencia de ENS y SOC. Entraban, y entraban bien; lo que cambió no fue el matcher sino
el catálogo. Están ahí para avisar si alguien reactiva el perfil amplio sin querer.

Uno de ellos merece atención especial:
`test_los_terminos_casan_a_principio_de_palabra_pero_siguen_siendo_raices` fija las
dos mitades de un contrato que se contrapesan. Si alguna vez te parece que el matcher
debería usar `\b` a los dos lados de cada término, ese test falla por la mitad de
abajo: cerrar el final rompe el diseño de raíces del que depende media configuración.
