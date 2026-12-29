# Radar de Licitaciones

**English** · [Español](README.es.md)

Finds Spanish public-sector tenders for **security awareness, training, phishing
simulation and email security**, plus **wider cybersecurity** (SOC, information security,
compliance with Spain's ENS security framework), and puts them in an inbox to work
through. Built for teams selling these services to Spanish public bodies, it also shows
which contracts are about to expire and who is winning the work. It runs locally on a Mac
with only the Python standard library, drawing on PLACSP (Spain's public procurement
platform), the EU's TED journal and Catalonia's own platform.

![The Analítica (Analytics) view: median contract size, median discount, share of tenders with a single bidder, publishing pace through the year and upcoming expiries](docs/capturas/analitica.png)

| Bandeja (Inbox): what matches your search terms | Vencimientos (Expiries): who to call before the new tender comes out |
| --- | --- |
| ![The inbox, with its counters, filters and list of tenders](docs/capturas/bandeja.png) | ![Calendar of contracts about to expire and the list below it](docs/capturas/vencimientos.png) |

<sub>Real published tenders. The partners and the marks on each tender are examples, and contact details are blurred.</sub>

> **About the language.** The interface, the search profiles and everything you read on
> screen are in Spanish, as are the code and its comments. This README quotes on-screen
> labels in Spanish, with an English gloss on first use, so they can be matched to the
> app. Code blocks are kept exactly as they are in the Spanish version.

It does not connect to any CRM or to anyone's notes. Everything lives in this folder,
so you can copy it, AirDrop it to a colleague or push it to a repository, and it works
the same on any Mac.

---

## Up and running in 30 seconds

Double-click **`Radar de Licitaciones.app`**.

It opens like any other Mac program: its own window, its own Dock icon, its own menu.
Behind the scenes it starts the Python server, waits for it to respond and, before
showing the inbox, does two things in a row:

1. **Installs the new version of the program, if there is one.** It asks GitHub for the
   latest release and, if it is newer than yours, downloads it, installs it and the
   application reopens by itself. It takes a few seconds. See
   [Updating the program](#updating-the-program).
2. **Fetches everything published since last time.** Meanwhile you see real progress
   — which source, how many megabytes, how long it has been running — and the list
   appears already up to date. It usually takes about a minute.

**If it has just updated, it tells you.** When it reopens on the new version, the
start-up screen shows «Actualizado a la versión X» (Updated to version X) and **what has
changed since the version you had** — the notes for every version you skipped — while the
search carries on underneath. When both tasks finish it does not close by itself: it
says «Todo listo» (All done) and waits for you to press **Continuar** (Continue). See
[Updating the program](#updating-the-program).

There is no terminal to keep open. **Closing the window does not quit the app**: it stays
in the Dock, like Slack or Mail, searching on its own and alerting you to what comes in
(see [Automatic search and alerts](#automatic-search-and-alerts)); clicking the icon opens
it again. **⌘Q** does quit it, and the server stops with it.

**Neither step can be skipped.** There is no "show me the inbox without waiting" button
and no time limit: as long as whatever it is waiting for shows signs of life — bytes
arriving, a phase changing, a retry — it waits. The only way out is for when something
has hung: after **three minutes with no sign of life**, «Entrar sin esperar» (Go in
without waiting) appears, and it tries again the next time you open the application.
Three minutes, and no less, because PLACSP can stay silent for up to two on each
connection attempt, and that is slowness, not a hang.

There are two cases where it does not wait, and neither of them is skipping anything:

- **If it searched less than ten minutes ago, the search is not repeated.** It has
  already been done; closing the window and opening it again does not cost another
  minute. The version, on the other hand, is always checked: it is a single request to
  GitHub.
- **The initial load is not waited for there.** That takes hours, so the app goes
  straight in and the bar in the header keeps track of it — the one that says «puedes
  trabajar mientras» (you can keep working meanwhile). Nor is a new version installed
  while it runs (swapping the code out from under a load that takes hours is asking for
  trouble); it will be installed the next time you open the app.

The **«Buscar ahora»** (Search now) button is no longer in the header: with all this,
you never need to press it. It is still there, at the bottom of **Términos de búsqueda**
(Search terms), which is where you want it — after changing the words, to see what they
bring in — and **underneath it reports the same** as the start-up screen: which source,
how many megabytes and how long it has been running.

**The app carries the program inside it** — `radar/`, `web/` and the certificates go in
`Contents/Resources` — so it is **a single 1.7 MB file** that you can drag to
Applications, zip and send by email. All the other Mac needs is Python 3.9 or later.

If it is not there, it builds in a second:

```bash
python3 herramientas/construir_app.py
```

**`start.command`** is still there and does the same without its own window: it
downloads what is new and opens the inbox in the browser. It is the original route, and
the one to use if something seems off, because it reports what it is doing in the
terminal.

> **The first time, macOS is suspicious.** The app is not signed with an Apple
> certificate — that costs $99 a year and is not worth it for an in-house tool — so
> if you downloaded it from GitHub the system will refuse to open it with a double-click.
> You fix this once, and how depends on your macOS version:
>
> - **macOS 15 (Sequoia) or later:** double-click the app and dismiss the warning. Go to
>   **System Settings → Privacy & Security**, scroll down to «Security», where it says
>   «"Radar de Licitaciones" was blocked», and click **Open Anyway**. Confirm with your
>   password or Touch ID and, in the warning that appears again, click **Open**. On these
>   versions right-click → Open is no longer enough.
> - **macOS 13 or 14:** **right-click the app → Open**, and confirm.
>
> From then on it opens normally. If you prefer the terminal, this works on any version:
>
> ```bash
> xattr -dr com.apple.quarantine "Radar de Licitaciones.app"
> ```
>
> And if you build it yourself with the command above, none of this happens.

The first run is different and gets its own section, just below.

While it downloads, the terminal shows a line that keeps updating with the source, the
page, the megabytes received so far, how fast, what is left and the elapsed time:

```
⠹ etapa 3/4 · placsp:agregadas · el histórico de 2025 (año 2 de 3) · descargando 84,2 MB/133,0 MB (63%) a 1,4 MB/s, queda menos de 1 min · 2.950 fichas · 1m 12s
```

If that line is moving, it is working. PLACSP is slow to respond at times and each
attempt waits up to two minutes before retrying, so a long stretch on "conectando"
(connecting) is normal and there is no need to close anything.

And if a download is cut off halfway, it retries up to four times with increasing waits
instead of giving up at the first failure, which is what used to leave a whole year
marked as failed because of a single timeout. What it **cannot** do is resume: tested
against the platform, PLACSP ignores the `Range` header and sends the whole file again,
so a break in the central government platform's ZIP means repeating that download. The
program asks for the rest of the file anyway, and would use what has already been
downloaded the day the platform allows it; in the meantime it makes sure of what
matters, which is never stitching together two halves of different files.

If you prefer the terminal:

```bash
python3 radar.py ingest && python3 radar.py serve
```

Requirements: **Python 3.9 or later**. Note that macOS no longer ships with it: Apple
removed it from the system in Catalina, so on a brand-new Mac you have to install it once
from [python.org](https://www.python.org/downloads/macos) — `start.command` detects this
and explains it. Apart from that there is nothing else to install: no libraries, no
database, no accounts.

---

### Passing it on to a colleague

One file.

```bash
python3 herramientas/construir_app.py --zip
```

This produces a **"Radar de Licitaciones X.Y.Z.zip" of about 1,000 KB**. That is all
you need to send: by email, Slack or AirDrop. Your colleague unzips it, drags the app to
Applications and opens it. No folders to copy, no paths to respect, nothing to install
beyond Python.

**It carries the team's search terms**, `config/perfiles.equipo.json`, and your colleague
starts with them. They are not your `config/perfiles.json`, which is your working file
and never travels: they are the copy you publish on purpose when you want the others to
search the way you do.

```bash
python3 radar.py compartir-perfiles
```

Copies your terms to the team list. Push it to the repository with the next version and,
when it updates, each colleague's app:

- **if they have not touched their terms**, swaps them for the new ones by itself;
- **if they have**, does not overwrite them: the «Términos de búsqueda» tab tells them
  there are new team terms and lets them see what would change, use them, or keep their
  own. If they use them, the previous ones are kept in `perfiles.anterior.json`.

When building the app, `construir_app.py` warns you if your terms are no longer the
team's, so a version does not go out with the old list by accident.

What **never** travels inside the app, and it is worth knowing: your database, your
triage and your notes. A test guards this (`tests/test_rutas.py`), because sending
someone the app must not mean accidentally sending them the opportunities you are working
on.

And the first time, macOS will distrust the app like any unsigned program downloaded
from the internet: on macOS 15 or later, System Settings → Privacy & Security → Open
Anyway; on 13 or 14, right-click → Open. It is explained above.

### Where your data lives

It depends on how you use it, and the rule is explicit:

| | |
|---|---|
| App built **inside the project folder** | the project's `data/` and `config/`, as always |
| App **in Applications** or elsewhere, on a Mac where it already ran from a repository | that repository's `data/` and `config/` |
| App **in Applications** or received from someone, in any other case | `~/Library/Application Support/Radar de Licitaciones` |
| `RADAR_DATOS` in the environment | wherever that variable says, and it overrides the others |

In other words: **if you work from the repository, nothing changes and your database
stays where it is.** The app you build there uses that code and that database, and it
also remembers the repository folder: if you later drag it to Applications, or open
another copy of the app on this Mac (the one you prepare for a colleague, say), it keeps
using that repository and that database instead of starting from scratch. To try a
colleague's experience here, with an empty database in Application Support, forget the
remembered folder:

```bash
defaults delete app.zepo.licitaciones-radar carpetaProyecto
```

If what you want is a separate installation that takes the database you already have,
move it once:

```bash
mkdir -p ~/Library/Application\ Support/Radar\ de\ Licitaciones
mv data ~/Library/Application\ Support/Radar\ de\ Licitaciones/
mkdir -p ~/Library/Application\ Support/Radar\ de\ Licitaciones/config
mv config/perfiles.json ~/Library/Application\ Support/Radar\ de\ Licitaciones/config/
```

Nothing is ever written inside the app. This is not a preference: a `.app` may sit in
`/Applications`, which is not yours; it is signed, and writing inside it invalidates the
signature; and an update replaces it entirely, so anything saved there would be lost in
the next version.

## The first run

A newly created database does not fill itself, and this is what you need to know so you
don't think the tool is broken.

The reason is the way PLACSP publishes: there is no query that returns "everything from
the last two years". There is a **daily feed** that chains snapshots backwards, and
**annual ZIPs** with the historical archive. Each morning's ingestion only needs the
first page of the feed, so that is what it asks for when it doesn't know where it left
off; and as soon as it records where it has got to, it never looks further back again.
With a plain `ingest` you would be left with about **50 matches** and no way of
recovering the rest.

That is why, when the database is empty, neither the app nor `start.command` runs a
normal search: they build the history in four stages, from cheapest to most expensive:

| | what it fetches | what it costs |
|---|---|---|
| 1 | European (TED) and Catalan notices | a few minutes, barely any disk space |
| 2 | history of the aggregated platforms and preliminary market consultations | ~360 MB + ~4 min of processing |
| 3 | history of the central government platform | ~5 GB + ~15 min of processing |
| 4 | everything published since the ZIPs' cut-off date | a few minutes |

Download times are not listed because they cannot be promised: they depend on your
connection and on what PLACSP delivers that day. Measured here, those 5 GB have taken
anything from a few minutes to almost two hours. What is predictable is the processing
— opening the ZIPs and loading the million-plus records into the database — because it
only depends on your machine.

**The application opens as soon as stage 1 finishes**, already with about a thousand
matching procurement files (*expedientes*: one procurement procedure, which can produce
several notices over its life). In the app, the start-up screen explains it meanwhile —
«Primera vez: preparando tu radar», with what the stage fetches and what it costs —,
welcomes you with the notes of the version you start on and, when it finishes, shows a
summary of what has arrived and **Continuar**. The other stages keep downloading in the
background while you work: a notice at the top shows the stage, the megabytes arriving
and a progress bar, and the counters in the header go up by themselves without reloading
the page.

**If it is interrupted, it resumes by itself.** The load records in the database which
stages are still missing (`etapas_pendientes` in `preferencias`): the requested ones when
it starts, and each one is removed when it finishes without errors. If you close the app
halfway, the network drops or a source fails, the next time you open it the missing
stages run in the background instead of the usual start-up search. A database that
already had history before this record has nothing recorded, and nothing is asked of it.

Stages 2 and 3 are the ones that fill **Vencimientos** (Expiring contracts) and
**Adjudicatarios** (Winning bidders), which need award history. And stage 3 is the one
that brings in the ten autonomous communities (Spain's regions) that do not have their
own platform (Valencia, Castilla y León, Aragón, Murcia…).

While the initial load is running, the start-up search, «Buscar ahora» and the morning
task wait their turn: two ingestions at once fight over SQLite's write lock. This is
normal, and in **Términos de búsqueda** the button says so — it appears disabled,
showing the stage — with a line underneath describing what it is doing.

From the terminal, if you want to control it yourself:

```bash
python3 radar.py ingest --primera-carga              # las cuatro etapas seguidas
python3 radar.py ingest --primera-carga --etapas 1   # solo la rápida
python3 radar.py ingest --primera-carga --etapas 2 3 4
```

---

## How to use it

The views live in the **sidebar**, as in Zepo Desk: Hoy (Today), the one that opens first;
Bandeja (Inbox), Resumen (Summary), Otras licitaciones (Other tenders) and Sistemas
dinámicos (Dynamic purchasing systems) under «Licitaciones» (Tenders); Siguiendo (Following), Vencimientos
(Expiring contracts), Adjudicatarios (Winning bidders), Organismos (Contracting bodies) and
Analítica (Analytics) under «Mercado» (Market); and Términos de búsqueda (Search terms),
Qué cubre y qué no (What it covers) and Historial de versiones (Version history) at the
bottom, next to the radar's status (last search, how the sources are doing and the
version). **⌘1…⌘9** open the first nine in that same order.

**«‹» goes back to the previous screen**, like a browser's back button: it sits to the left
of each view's title, and also works with **⌘[** (View → Back menu) or a mouse's back
button. It returns to the same place on the page and, in the Inbox, with the filters it
had: from Analytics to the Inbox by clicking a figure, «‹» takes you back to Analytics right
at that card, and «‹» again to the Inbox as you left it. It remembers the last fifty
screens.

Clicking a tender **opens its record on the right** and the list narrows to make room,
with the row highlighted; in a narrow window the record floats on top. Escape closes it.

**Copiar ficha** (Copy record), under the title, copies the tender to paste into Slack or
an email: the title, the same fields as the record as bullets, the description and the
links, with bold and links wherever formatting is accepted. It leaves out «Por qué ha
entrado», triage, notes and history.
The app follows macOS light or dark mode.

### On opening: the search and the summary

Every time it opens, the app installs the new version if there is one and fetches what
has been published since last time. When it finishes it **does not go straight in**: it
shows a summary and waits for you to press **Continuar** (Continue).

- **How many new tenders** the search brought in, per profile, and below that the IT
  themes of «Otras licitaciones» (Cybersecurity, Cloud…). It counts case files, not
  notices: a TED notice that joins a case file you already had is not a new tender.
- **When each source last published** («PLACSP, ayer a las 20:02»), and whether there has
  been nothing since the previous search. What has not changed is not downloaded again, so
  a search with nothing new takes a second: this says why. TED is not listed, because when
  it publishes is not measured.
- **The version**, and whether it is the latest one published on GitHub.
- To see it again later, click **«última búsqueda»** (last search) at the bottom left: it
  opens the same summary in a window, always for the most recent search, including the ones
  the app has run on its own while open.
- If a source failed or was cut off, it says so too, with the reason in plain words
  ("the platform is not answering", "no connection"…). A weekend or bank holiday with
  nothing published is not a failure and is not reported.

Once inside, above the Bandeja, it also warns if a source **has published nothing for
days** (the PLACSP feed or the Catalan data), as a "stalled source": it is the source that
is not publishing, not the app, and whatever it publishes will be fetched as soon as it is
back. The warning can be closed and does not come back until the source moves and stalls
again.

**Alerts on opening.** After the summary, if there is something to tell, a window comes
up that you dismiss with **OK** (clicking an alert does the same and opens its record):

- **Changes in what you follow** or bid on: **deadline extended or brought forward**,
  **new documents** in the tender files, a **correction** published in TED, or an
  **annulment**. It compares with what was there the last time it was shown (or when you
  started following it), so each change is announced once. A change that only moves the
  time of day of the deadline is not announced.

- **Awards** of what you follow or bid on: who won it and for how much. Each procurement
  file is announced once, and again if the winner changes (a correction, an annulled
  award). Anything already awarded when this version was installed, or when you marked it
  «Seguir», is not announced: you are already looking at it.
- **Re-tenders coming up**: Vencimientos contracts whose expected re-tender, with high or
  medium confidence, starts in less than two months (see
  [Vencimientos](#vencimientos-expiring-contracts)). Once per window: if the estimate
  changes, it alerts again. Doubtful matches do not alert.
- **Calls for today**: the Vencimientos contracts you gave a «Volver a llamar» (Call back)
  day that has now arrived, with the phone, the email and your note. Once per date.

**How it searches.** The five sources are downloaded **at the same time**, and the screen
has one line for each with its percentage, the speed over the last few seconds and what is
left of the page it is on. Anything that has not changed since the last search is not
downloaded again: PLACSP answers that it is the same and it counts as seen. Once everything
is in, the screen says which step it is on —joining the European notices with their
procurement file, comparing what is new with your terms—, which takes a couple of minutes
when there is something new.

**If the search is slow.** The State Procurement Platform sometimes answers very slowly
—50 kB/s has been seen, with pages of about 13 MB—, and then an ordinary search can run
for over an hour without being stuck. After two minutes the screen explains why it is
taking so long (speed, retries, how many days have to be caught up) and offers **«Entrar
sin esperar»** (Go in without waiting). Waiting is better, because the summary comes at
the end; but if you go in, the search carries on in the background, the header keeps
reporting it and, when it finishes, says **«Búsqueda terminada: N nuevas · Ver
resumen»**.

**The number on the icon.** While the app is open, its Dock icon carries a number: the
new tenders since you last looked at them —the same ones as «N nuevas» in the sidebar—
plus the **market consultations you follow whose tender has now come out** (see
[Market consultations and their tender](#market-consultations-and-their-tender)). It
clears when you look at the new ones. With the app quit (⌘Q) there is no number: macOS
does not let you badge an app that is not running.

### Automatic search and alerts

While the app is open — also with its window closed, in the Dock — it **searches on its own
every two hours** and, if something comes in that matches your profiles, **alerts you with
a macOS notification with sound**: «3 licitaciones nuevas», the split by profile and the
first titles. Clicking the alert opens the Inbox showing only the new ones. If you are
looking at the app at that moment, there is no banner — the inbox itself says «Búsqueda
terminada: N nuevas» — only the sound.

It is set up at the end of **Términos de búsqueda** (Search terms), below «Buscar ahora»:
every hour, every 2, 4 or 8 hours, or never; alert or not; with or without sound. The
same place shows when the last search was and roughly when the next one is due.

- **The first time there is something to alert you about, macOS asks** whether the app
  may send notifications. If you say no (or macOS does not allow it), it still alerts you
  with the sound and by bouncing the Dock icon; you can change it in System Settings →
  Notifications → Radar de Licitaciones.
- **The server searches, not the page**, so it keeps time with the window closed. It never
  clashes with another search — «Buscar ahora», the morning task or a half-finished first
  load —, leaves the first five minutes to the start-up screen's own search and, if the
  Mac was asleep, searches on waking.
- **It alerts per search, not per visit**: what each search brings is announced once, even
  if you do not look at the inbox. The first load is never announced.
- With the app quit (⌘Q) it neither searches nor alerts; for that there is still the
  morning task (see [Keeping it up to date automatically](#keeping-it-up-to-date-automatically)),
  which downloads but does not alert.

**If it really gets stuck.** A watchdog checks that the search keeps moving: bytes,
records, pages or retries. If **15 minutes go by with nothing moving**, it cuts that
source, keeps what had already arrived and carries on with the rest; the next search
picks up the one that was cut. Slow is not stuck: as long as data keeps arriving, nothing
is cut.

### Resumen (Summary)

The same as on opening, for any period:

| Period | What it counts |
|---|---|
| Última búsqueda (last search) | what the last finished search brought in |
| Desde la última vez (since last time) | what has come in since you previously opened the app |
| Última semana · Último mes · Último trimestre (week · month · quarter) | what was **published** in that span, by the date of the case file's first notice |

The first two count what entered the radar; the calendar ones, what was published, so
that after the initial load «last quarter» is not three years of history. The calendar
ones also say how many there were **on the same dates a year earlier**, so you know
whether 12 in a week is a lot or a little. The case files are listed below, with the same
card as the Inbox.

### The numbers in the Inbox

Every figure is a button: clicking it makes the list show exactly those tenders. They
all count **procurement files**, not notices, just like the list.

| Counter | What it is |
|---|---|
| abiertas (open) | passed the filter, still live and the deadline has not passed (what publishes no deadline counts as open for 180 days after publication) |
| cierran ≤7d (closing ≤7d) | of those, the ones that close this week |
| sin vencer (not expired) | everything that passed the filter except what is past its deadline (with the same 180-day cap for what publishes no deadline): what can still be looked at |
| sin revisar (not reviewed) | you have marked them neither Seguir (Follow), nor Descartar (Discard), nor seen |

What you follow no longer has a counter here: it has its own view, **Siguiendo**
(Following, below).

Under the list it says «110 de 2.716 coincidencias» (110 of 2,716 matches) —«coincidencias»
is always all of them, what «ver todas» shows— and which
filters are applied, because the triage drop-down and the **«Solo abiertas» (Open only)
checkbox combine**: choosing «todo menos descartadas» (everything except discarded)
without unticking the box still shows only the open ones. «Ver todas» (see all) clears
the filters, and then what is past its deadline shows too.

**«Ocultar sin plazo»** (Hide without deadline) removes from the list what does not
publish a deadline. It combines with any counter and is remembered next time.

**«Más filtros»** (More filters) unfolds a second row with eight more, for when the
question is not «what is there» but «what is there from…»:

- **Contracting body** and **winning company**, with suggestions as you type. They look
  for the text *inside* the name, ignoring accents and case: «diputación foral» brings
  every signatory, and a company brings all its legal names and also the lots it won
  together with others.
- **CPV** (a division, such as «72 · servicios de TI», or one of your product codes),
  **procedure** (in Spanish, as on the cards and in the Excel files: «Abierto» includes the
  Catalan «Obert»), **maximum amount**
  and **source**. Each option shows how many Inbox procurement files it has, which is
  exactly what you get when you pick it.
- **Published from / to**: the date of the procurement file's *first* publication, the
  one on the «publicada» pill. A 2024 tender awarded this year is still a 2024 one.
- **SDA**: «Solo SDA vigentes» keeps the dynamic purchasing systems that still admit
  companies; «Sin SDA», everything else (see [Bandeja](#bandeja-inbox)).

The button says how many are set («Más filtros · 2») and the row stays open while any
is. They show up in «Filtrando por», in the CSV and in «‹» (Back). The figures in «Qué
tengo de verdad hoy» clear them so the number matches. What a company has won is already
awarded, so with «Solo abiertas» (Only open) ticked it does not show: the list says so
and offers to untick it.

**«Limpiar sin revisar…»** (Clear not reviewed) is for when hundreds of «sin revisar»
pile up that nobody is going to look at one by one. It offers three options, each with
its figure: those **past their deadline**, those **without a date**, or **all**. The
chosen ones become **«vista»** (seen): they no longer count as not reviewed, but stay in
the Inbox and in Analytics, which is the difference with discarding. What you follow,
have submitted or discarded is not touched. It is decided per procurement file, with the
latest deadline among its notices, and when it finishes a notice offers **«Deshacer»**
(Undo).

### Siguiendo (Following)

What you have marked to follow and what you have submitted, even if it no longer matches
any profile, in three groups: **en plazo** (open), by what closes first; **plazo vencido
o cerradas** (past deadline or closed), from most recent to oldest; and **vencimientos que
sigues** (contracts you follow), the ones you marked «Seguir» in Vencimientos, from the
one that ends first. Closed ones show **who won and for how much** — looking at every
notice of the procurement file, not just the last one — or «adjudicación pendiente»
(award pending) if it is not known yet. The figure in the sidebar is what is still open
plus the followed contracts that have not ended yet.

**What you have submitted.** When you mark a tender as «Presentada» (submitted), its panel
opens a **«Tu oferta»** (your bid) section: how much you bid and who you went with. Once the
award is published it says who won, at what price and how much more or less you had bid, and
takes it as **won** if the company you went with is among the winners, or **lost** if it is
not; if that is wrong, one click corrects it. The top of Siguiendo shows the tally: how many
you have submitted, how many you have won and for how much, and who you lose to. It belongs
to the procurement file, not to a single notice, and a company's page does not count as
«beat you» what you won by going with it.

### Market consultations and their tender

This also covers **prior notices**, with the caveats at the end. A preliminary market consultation is the contracting body asking around before it writes
the tender documents, and what matters next is **when those documents come out**. PLACSP
does not say —the tender notice carries no reference to the consultation—, so the radar
works it out on every search, among what the same body publishes in the following two
years:

- **Segura** (certain): same contracting-body tax ID and same file number. It is rare: 76
  of 2,310 real consultations.
- **Probable** or **posible** (possible): same body and a similar subject. Words weigh by
  how rare they are for that body: for the CSIC «suministro e instalación» says nothing
  and «criomicroscopio» says everything. Checked by hand, the probable ones are right
  about 13 times in 14 and the possible ones about 4 in 5; below that nothing is offered.

A consultation's panel shows **«¿Se ha licitado ya?»** (Has it been tendered yet?) with
the candidates, their level and the words they share, and two buttons: **Es esta** (This
is it) and **No es esta** (Not this one). Your decision is stored separately and no
search undoes it. The tender's panel says the reverse: **which consultation it comes
from**. In the lists, the consultation carries **«Ya licitada»** (or «Posible
licitación») and the tender **«Hubo consulta previa»**: the body talked to the market
first, and someone may have shaped what it asks for.

If you **follow** a consultation, the number on the app icon goes up when its tender
comes out (certain, probable or confirmed by you). And in Siguiendo its card says what has
become of the tender: how long it stays open, or who won it and for how much.

A PLACSP **prior notice** (anuncio previo) —the body announcing what it plans to buy— has
the same problem: it hardly ever carries the tender's file number. The one for MAZ's
antispam is «PDC 2025 - 55» and its tender «2025/A/SUM/0178»; anyone following the prior
notice still saw it as «adjudicación pendiente» (award pending) two years after it was
awarded. It is linked just like a consultation, but only when certain or probable: below
that only half are right, because many bodies word all their prior notices the same way. Of
2,601 real prior notices with no tender in their own file, 685 find one. TED prior notices
are left out, because they do not carry the body's tax ID.

The first search after updating goes through every consultation and prior notice, under a
minute; the following ones only through the bodies that have published something new.

### Bandeja (Inbox)

Whatever has passed the filter, with **the days left to submit** in large type on the
right and, underneath in small type, how long ago it was published — which explains its
place in the list, now that the inbox opens sorted by most recently published. For each
tender you see the contracting authority, the value, the deadline and links to the
official tender documents.

**The value is the base budget** («presupuesto base»), excluding VAT, whenever it is
published, with the **estimated value** next to it, more discreetly, if it is a different
figure: that one adds possible extensions and modifications, and a €68,050 contract could
show up as €139,503. The record shows both by name, and the value filter, the sorting and
the exports use the one shown first. TED does not publish a base budget: if the procurement
file is also in PLACSP or Catalonia it is taken from there, and otherwise the estimated
value is shown. Analytics and the profiles' `importe_minimo` still use the estimated value.

The row of pills shows **both dates together**: «publicada 17 sept 2026» (published
17 Sept 2026) and «cierra 02 oct 2026» (closes 02 Oct 2026). The one at the top right
gives the age («hace 5 días», 5 days ago), which is for sorting at a glance; this one
gives the date, which is what people ask about when looking at the list and what gets
copied into an email. It is the date of the **first** notice in the procurement file,
the same one used to decide the «Nueva» (New) label, so the two can never contradict
each other.

**Whatever you mark as «siguiendo» (following) or «presentada» (submitted) never leaves
the inbox**, even if no profile matches it any more. That is deliberate: marking
something is your decision and outweighs the automatic filter. The record appears
without a profile pill, and its «Por qué ha entrado» (Why it's here) section says that
it is in the database but does not match any active profile, which is the truth.

We learnt this the hard way. When the profiles were narrowed, a €6.25 million contract
from Canal de Isabel II that was being followed, with 23 days left to bid, dropped out of
the inbox: its triage and notes were still in the database, intact, but there was no way
of seeing it — neither the status filter nor the free-text search reaches beyond the
matches — and the header counter said 1 where there were 2. Adjusting the terms must
not hide something you are working on.

**Discarded** items that stop matching do disappear, and that is deliberate too: there,
the filter and your decision say the same thing.

Tenders published less than a week ago carry the **Nueva** (New) label, the only
solid-filled one in the row, so it stands out without having to read it. The week is
counted from the **first** publication of the procurement file, not from the notice
being shown: if yesterday's award notice flagged a June tender as new, the label would
send someone to a contract that has already closed. Measured on the real database, that
naive rule flagged 16, and five of them were false.

**The profile drop-down lists the active ones**, even if one has not matched anything
yet: it appears with "(0)" next to it. It is the only way to see that activating a
profile has worked; if only those with records appeared, the one you have just switched
on would still be missing and it would look as if it had not been saved.

The sort drop-down offers **cierran antes** (closing soonest), **mejor encaje** (best
match), **publicación más reciente** (most recently published), **publicación más
antigua** (oldest published) and **mayor importe** (highest value). The two date options
also use the first publication of the procurement file, so sorting by "most recent" puts
the ones labelled Nueva right at the top.

**SDAs (dynamic purchasing systems).** An SDA is not a tender that closes: it is an
open list companies join over several years —the Community of Madrid, the Generalitat or
Mutua Navarra run them for two to four years—, from which the specific contracts are later
awarded. Its «deadline» is how long it admits companies, so the card says **«admite
adhesiones hasta …»** (admits members until …) instead of «cierra» (closes), and the big
figure does not count days: a three-year SDA should not look like the tender with the
most room on the list. It is recognised by PLACSP's `ContractingSystemCode` field when
present and, otherwise, by the title, which has to *introduce itself* as an SDA —contracts
based on an SDA mention it too, and those are ordinary tenders— and give at least 90 days
to apply. The filter is in «Más filtros».

The cybersecurity ones have their own view, whether or not they match your profiles (see
[Sistemas dinámicos](#sistemas-dinámicos-dynamic-purchasing-systems)).

**Which partner to go with.** If you have marked partners (with «Marcar como partner» on
their profile), each open tender says which of them **already work with that body**
—«Telefónica Soluciones ya trabaja aquí», «2 partners ya trabajan aquí»—. Opening it,
«Partners que ya trabajan aquí» shows them all with their contracts: how many, how many are
still in force, until when and for how much; clicking one opens its record. It counts the
contracts they have won alone or in a joint venture, on your topic or not, with that same
body or with another one of the same entity (same tax ID), and the list says how many are
which. It also shows on the overdue tenders in «Hoy», in Siguiendo and on the contracting
body's profile. The first time, a search has to finish: that is when the index that makes
it fast is built.

**Matching lots.** In a tender with many lots where only one or two are yours, the card is
still the whole tender, but it carries a highlighted line: **«Encaja el lote 3 ·
Concienciación… · 85.000 € (de 2,1 M€ en total)»** (lot 3 matches · … · €85,000 out of
€2.1M in total). Sorting by value and the maximum-value filter use those lots, not the
total: a €2M contract of which one €85,000 lot is yours should not show up as the
largest. A tender your profiles excluded because of its general title gets in if one of
its lots matches, and «Por qué ha entrado» says which. PLACSP only, since it is the
source that publishes lots one by one.

Clicking a tender opens the detail panel, which holds the important part:
**«Por qué ha entrado»** (Why it's here), which says exactly which word or which CPV code
(the EU's Common Procurement Vocabulary) made it appear. If something should not be
there, this tells you what to fine-tune.

Below it goes **how much that body discounts** in what this tender is about: its median
discount across all of IT and in each of the tender's topics, with the market's in that
topic alongside. It is the reference for pricing. With fewer than three comparable
contracts its own is not given, only the market's (see [discounts by type of
service](#contracting-body-and-competitor-profiles)).

Each tender can be marked **Seguir** (Follow), **Presentada** (Submitted) or
**Descartar** (Discard), and you can add notes. When you discard, it asks for the reason
(outside the niche, value too low, incumbent locked in…); those reasons add up and let
you adjust the profiles with data rather than by eye. Triage is kept even if the tender
changes status or you change the profiles.

A single procurement file generates several notices over its life (tender, correction,
award by lot). The inbox groups them into a single row, marks it with an «N anuncios»
(N notices) label and shows the most advanced status.

Triage belongs to the **procurement file**, not the notice: whatever you mark applies to
all the notices in the group, and those published later inherit the decision. That is
what makes **discarding stick through later downloads**. Be clear about what that means:
discarding does not stop the tender from being downloaded — that way you can see whether
it ends up awarded, and to whom — what it does is take it out of the inbox, the expiring
contracts and the list of new items.

That includes the TED notice: everything above the EU threshold is published twice, and
the two rows are merged even though they share neither file number nor language — TED
numbers each notice separately and translates the title into Spanish — by pairing them
on exact value and closing date. When that pairing is ambiguous (two different tenders
with the same round value and the same closing date; 10 such cases were measured out of
629) **nothing is merged**: better two separate rows than mixing up the triage of two
procurement files.

TED's **award** notice has no closing date, so it is matched on the outcome: the same
winning company and the same award value to the cent, with the body or the title in
agreement and the dates close. Of 1,825 loose ones in a real database 736 are merged, and
32 are left alone because they fit more than one file. If one of the two merged entries had
a decision and the other was only «vista» (seen), the decision wins.

When new tenders have come in since your last visit, a green **«N nuevas»** (N new) tab
appears so you can see just those.

### Hoy (Today)

The screen the app opens with: what there is to do, taken from the other views. The figures
at the top lead to their section; below, the sections with something in them and, at the end
and on one line each, the empty ones:

- **Llamadas apuntadas** (Scheduled calls): overdue ones, today's and those of the next
  seven days, with the phone, the email and your note. «Ya he llamado» (I have called)
  clears the date; changing it postpones the call.
- **Qué ha cambiado en lo que sigues** (What changed in what you follow): what you have not
  confirmed yet and the last 14 days, even if you had already pressed «OK» on the alert.
- **Cierran pronto** (Closing soon): what you follow or will bid on that closes in 14 days.
- **Pliegos al caer** (Tenders about to come out): recurring contracts whose re-tender is
  expected now or within two months, with high or medium confidence.
- **Pliegos con retraso** (Overdue tenders): they should already be out. Of the
  low-confidence ones, only those whose contract is still in force; with all of them, on the
  real database, there would be 58 instead of 8. If the body has published something later,
  the row links to it: it may be the renewal.

Anything with a day to call back moves to the calls and does not appear twice, and
«Descartar» is the same as in Vencimientos. The figure in the sidebar is the calls due now.

### Sistemas dinámicos (Dynamic purchasing systems)

The **cybersecurity SDAs still admitting companies** (what an SDA is, under
[Bandeja](#bandeja-inbox)). Only the companies already inside see the contracts that come
out of an SDA, so it is worth joining even if there is nothing for you today. And the Inbox
did not show them: Aena's «Suministros y soluciones de ciberseguridad», open until 2028,
mentions neither awareness nor email.

It is not a hand-written list: it is a rule over each user's database, so anyone who
installs the app gets it and new ones appear by themselves. It takes the ones in force
whose topic is «Ciberseguridad» —by title, by some lot or by CPV— and the ones that match
your profiles; each card says which of those it is there for, and in which lot. On the real
database that is 10 out of some 700 SDAs in force, among them those of Aena, the Consorci
de Serveis Universitaris de Catalunya (two), Navantia, Correos and the central government's
software one.

For each one you decide: **Pedir entrar** (Ask to join: it goes to Siguiendo, with its
change alerts), **Ya estamos dentro** (We are already in) or **No interesa** (Not
interested). It is the same triage as in the Inbox. The figure in the sidebar is the ones
left to decide.

### Otras licitaciones (Other tenders)

Everything the radar downloads that does **not** match your profiles. The radar pulls in
the whole of PLACSP — about 700,000 records including the history — and the profiles
keep a few hundred; the rest of the IT market was sitting in the database with no way of
seeing it. Here you can see it, organised by **topic**, chosen with multi-select chips
(none selected means "all"; the first time it opens with every IT topic ticked and
«Resto» unticked, which would otherwise be nine records out of ten). The quoted terms are matched in Spanish, as written in the
tenders:

| Topic | How it is recognised |
|---|---|
| Ciberseguridad (Cybersecurity) | security software and antivirus (CPV 4873, 4876) or «ciberseguridad», «seguridad de la información», ENS, SOC, SIEM, pentest… |
| Cloud y hosting (Cloud and hosting) | web hosting and SaaS (72415, 72416, 72317) or «en la nube», «cloud», «SaaS», «hosting», Azure, M365… |
| IA y datos (AI and data) | text only (there is no CPV code for AI): «inteligencia artificial», «big data», «business intelligence», «chatbot», «RPA»… |
| Desarrollo y software (Development and software) | programming and development (7221, 7223, 7224, 7226, 72413) or «software», «aplicación web», «mantenimiento evolutivo»… |
| Licencias de software (Software licences) | the whole of division 48 or «licencias de software», «licencias Microsoft/Oracle/VMware»… |
| Infraestructura y hardware (Infrastructure and hardware) | computer equipment (302), servers (4882), their maintenance (5031, 5032) or «servidores», «CPD», «virtualización»… |
| Redes y telecomunicaciones (Networks and telecoms) | 322, 324, 3252, 3255, 642, 727, 5033, 45314 or «telefonía móvil», «fibra óptica», «wifi», «cableado estructurado»… |
| Consultoría y soporte IT (IT consultancy and support) | 721, 7222, 7225, 723, 725, 726, 728, 729 and plain 72000000, or «soporte informático», «CAU», «service desk»… |
| Resto de licitaciones (All other tenders) | everything that falls into none of the above: construction works, cleaning, supplies… |

A tender can be in several at once. Terms are matched as in the profiles — word stems,
including Catalan, Galician and Basque — and **without the name of the contracting
authority**, so that everything procured by the Instituto Nacional de Ciberseguridad
(INCIBE, Spain's National Cybersecurity Institute) does not count as cybersecurity just
because of its name. Several terms were dropped after measuring them against the real
database: plain «cortafuegos» (firewall) mostly turns out to be firebreaks on hillsides,
«portátiles» (portable/laptops) fire extinguishers and «cuadro de mando» (dashboard) the
control cabinet for street lighting.

It has its own search box and filters — region, contract type, value, sort order — and
opens showing **only what is open**: with closed ones included there are hundreds of
thousands. Each chip shows its count with the other filters applied; with closed ones
included and no search, the count is not calculated, because it would take eight
seconds.

**Whatever is already in the Bandeja does not appear here**, not even through another
notice from the same procurement file. And triage works just as it does in the Bandeja:
**«Seguir» moves it to the Bandeja** — which is what it does with any record you follow,
whether it matches or not — and «Descartar» removes it from the list (you can get those
back with «Ver descartadas», Show discarded).

Topics are calculated in the same pass as the profiles, so new items are classified
automatically. The first time after updating to this version, the start-up search takes
about a minute longer: it classifies the whole database. The rules live in
`radar/categorias.py` and belong to the program, not to each user: if they change in a
new version, the database is reclassified automatically.

### Vencimientos (Expiring contracts)

This is the **prospecting list**: contracts **already awarded** that are expiring, with
the incumbent and the value, to call *before* the tender documents come out, while you
can still influence them. One procurement file per row: a contract with a published
extension appears once, with its latest end date.

The window buttons (3, 6, 12, 24 months) show how many expire in each period and for how
much. Above sits the **renewals calendar**: how many contracts end in each of the next
twelve months, with their incumbents on hover. **Clicking a month opens those
contracts**, with the same card as below and its «Seguir» (Follow). At the top you choose
**the profile** —all of them, or only awareness, or only email—.

**The match.** Of the 102 contracts on the screen, 20 had come in only through words that fit many
things: rural tourism, radio spots, remote assistance. The list is sorted by **best match**
and, within that, by date («Ordenar: vencen antes» leaves only the date):

- **claro** (clear): the title names one of your strong terms, or an ambiguous one with its
  context.
- **posible** (possible, tagged): the term is in the description or in a lot, or the title
  is about security but not about your niche.
- **dudoso** (doubtful): only ambiguous terms and a title that is not about security, or a
  purchase of advertising space. They go **apart**, in a folded section at the end, and do
  not count in the totals. If you follow one, or give it a note or a day to call, it goes
  back to the list.

Below the window, four more sections:

- **Expired in the last six months.** They have already ended; if the renewal has not
  come out, the body is preparing it or has extended, and it is the moment to call.
- **No end date.** Awarded in the last four years whose end cannot even be estimated,
  because the source does not publish the duration. No date is made up: they go from the
  oldest award to the most recent.
- **Doubtful match**, folded.
- **Sin adjudicar** (Not awarded), folded. Procurement files that published how long the
  contract was going to last but name no winner in any notice, and are resolved (in PLACSP,
  that includes void and withdrawn ones), cancelled or still undecided. They are not
  contracts that expire: they do not count in the totals, in the calendar or in «Lo que
  vence» in Analytics, and do not show in [Hoy](#hoy-today) or in the alerts. On the real
  database they were 6 of 41 at six months, and almost half of the value. They are shown
  because some may have a winner that was never published.

**Estimated dates.** When the source does not publish the end date, it is computed from
the contract duration and the award or start date. If those are missing too —PLACSP's
feed of regional platforms never publishes the award date—, it is estimated, and the card
says so with a tag and, on hover, how it was computed:

- **estimada** (estimated): award, contract formalisation or publication of the award
  notice, plus the duration. If the notice with the winner does not publish the duration
  but another notice of the same procurement file does (it happens a lot: the tender says
  it and the award does not), it is taken from that one. Off by days.
- **aproximada** (approximate): publication of the tender plus the duration, only when
  there is already a winner. It runs early by however long the award took (usually 2-6
  months), which for prospecting is the right side to err on.

To estimate what was already in the database before this version, re-read the yearly ZIP
files of regional platforms once (about three minutes with the cache downloaded):

```bash
python3 radar.py vencimientos --estimar 2024,2025,2026
```

Each card carries the **body's phone and email**, when the source publishes them (about
half; Catalonia does not), to call or write without opening the record. And **Volver a
llamar** (Call back): set a day and, when it comes, the app tells you on opening and keeps
it in [Hoy](#hoy-today) until you press «Ya he llamado» or change the date.

On each card, **Seguir** (Follow) moves it to Siguiendo, into its «Vencimientos que
sigues» group, and **Descartar** (Discard) removes it from the list; each one also takes
a one-line note («spoke to Marta, call back in January»). It is stored per procurement
file in your database. Discarded ones stop showing —the header says how many are hidden
and «Ver descartados» shows them—. If
the same body has published something later in your profiles, the card says so
(«después publicó: …»): it may be the renewal, and then it is no longer time to call but
to bid. If its re-tender was also overdue, the card does not say «aún no ha salido» (not out
yet) but asks you to check whether that is it.

**Expected re-tender.** For calling, what matters is not when the contract ends but when
the tender that renews it will come out, so each card estimates it: **«relicitación
esperada mar–may 2027 · confianza alta»** (expected re-tender Mar–May 2027 · high
confidence), and on hover, why («licitó en mar 2021, abr 2023 y mar 2025»: it tendered
in…).

- **High**: three or more publications in the same chain of renewals (see [how we know
  which contract renews which](#contracting-body-and-competitor-profiles)) at a regular
  pace; the next one is expected at that same interval after the last.
- **Medium**: two publications, or more at an irregular pace.
- **Low**: no history, between six and two months before the contract ends, which is how
  long a tender takes to prepare. Also with history, if the current contract outlasts the
  pace: RENFE tendered its email security every year, but the latest contract runs to
  the end of 2030, and no tender is expected until then.

If the window has passed and nothing has come out, it says so («aún no ha salido»: not
out yet — it may be about to, may have been extended or may have come out under another
title); after a year it stops expecting it. High and medium ones also show in the
contracting body's profile and in the alert on opening when it is close. On the real
database: 4 high, 26 medium and 188 low.

**Exportar Excel** (Export to Excel) asks where to save it (next time it suggests the same
folder) and downloads an `.xlsx` with five sheets: the ones
ending in the chosen window (3 months gives fewer rows than 6), the recently expired, the
ones with no date, the doubtful matches and the ones not awarded. They go in full, without the on-screen cut, with what it takes to
understand each contract —subject, description, body, incumbent, value, duration, dates,
whether the end date is estimated and how, CPV, the expected re-tender with its
confidence and reason, follow-up, day to call back, match, note and the link to the
official record— and they respect the profile and «Ver descartados». The contracting body and the incumbent on each card lead
to their profile.

### Adjudicatarios (Winning bidders)

Who is winning these contracts, grouping the variants of each company's registered name
(«S2 GRUPO …, S.L.U.» and «S2 Grupo … S.L.» are the same company). Clicking a company
opens its **competitor profile** (below).

By default it looks at what matches your profiles. The drop-down at the top changes the
**scope**: a specific profile, or a whole market topic — cybersecurity, cloud, all of
IT… — whether or not it matches your profiles. It is the same selector as in Analítica.

**Favourites.** The ☆ star on each row (or the «Añadir a favoritos» button on its profile)
puts it in a row of buttons above the search box: one click opens its profile. A company
is the same under any of its registered names. They are kept in your database, like your
triage.

### Organismos (Contracting bodies)

Who buys in your scope, from most to fewest procurement files, with a search box that
ignores accents and case. Each row says how many files it has, how many are still open
and how many are awarded, and leads to its profile. The body is the one that signs, as
the source publishes it: the same agency can appear several times, once per signatory,
just as in Analytics. It has its own **favourites**, like Adjudicatarios.

### Contracting body and competitor profiles

What Analytics tells about the whole market, told about **a single body** or **a single
company**, with the same rules — per procurement file, without what was discarded, the
discount from a single notice and the deadline from the first — and the same scope
selector.

Since 2.15.0 they open like Analytics: **up to three sentences** with what to know before
calling or competing (clicking one goes down to its card), **four figures** with the
market's alongside — the tick on the bar — and the cards below. A sentence only appears if
the data support it: that someone discounts more than the market takes five cases or more
and a difference that cannot be chance. Lists show their first rows and a button with how
many there are; the PDF prints them whole.

- **Body**: its figures (files, median value and, when there are at least three cases,
  discount, awards with a single bid and deadline), how to contact it, in which months it publishes and **when its next tender
  is expected** for what it tenders at a known pace, whom it awards to, **whether
  it changes supplier** on renewal, **how it buys** (procedure, contract length, days to
  award, whether it splits into lots, and its open market consultations), **what decides**
  (how much price weighs in its tenders and how many bids it gets), **how much it
  discounts by type of service** against the market, which of its
  contracts expire in the next 24 months and with whom, what it has open today and its
  earlier files.
- **Competitor**: what it has won and for how much, year by year, in which regions, which
  bodies it sells to, which of its contracts expire — the chance to take them —, **which
  clients it keeps and which it loses** on renewal (and the ones it takes from others),
  **its rivals** (who else wins at its bodies) **and partners** (the joint ventures, UTE, it
  appears in), **its price and size against the market** (median value and discount, and
  by which procedure it wins) and **where it has beaten you** (what you marked as
  «Presentada» and it won, and what you discarded as «incumbente atado» at bodies where it
  already had a contract). And its awards, merging its registered names as the
  Adjudicatarios ranking does.

**Discounts by type of service.** A single median discount mixes everything: a body that
buys licences at list price and awards consultancy at a 25 % discount came out at 12 %,
which helps with neither bid. This block splits it by topic (development, licences,
consultancy, cybersecurity…), with the market's alongside, which is the question when
pricing: «does this body squeeze harder than the rest in my line?». The same rules as
Analítica and the profiles —median, per procurement file, out with whatever is not a
discount—, including the one on lots: a PLACSP notice with several lots only counts if it
carries each lot's amount. Before 2.9.0 only the first lot's was stored, and comparing it
with the budget of all of them invented discounts (measured: 62 % of those pairs gave
over 50 %). With per-lot detail, if every lot was awarded the totals are compared; if
some were left void, only the awarded ones against their own budget. What was downloaded
before 2.9.0 lacks that detail, so its multi-lot notices stay out until they are reread with
`python3 radar.py completar`.

Giving a body's figure means going through the discounts of all IT, some 70,000
procurement files: 5 s with a cold disk, right after opening the app. Up to 2.10.0 the
first ficha opened paid for it, and so did the first one after each search, because new
data invalidates what was computed. Hiding it behind the startup screen was not enough:
the search runs on that same screen and invalidates it again. Since 2.10.1 a server thread
computes it in the background (`radar/precalentar.py`), at startup and when each search
ends, and while a search or a recompute is running the ficha uses the last result: a few
new tenders do not move a median over 70,000.

**How a contract is matched to its renewal.** The source does not say, so it is inferred:
the same body, published at least three months later and with a similar subject (words in
common, as with market consultations); of the candidates, the most similar, and each
contract is matched only once. Simply taking «the next thing the body publishes» paired a
software purchase with a training course and said the incumbent keeps it 33% of the time;
with a similar subject there are about fifty credible pairs in your profiles and it keeps
it 58%. It is an approximation, and each block says how many renewals it is based on.

**Exportar PDF**, in each profile's header, saves it to a PDF wherever you choose: without
the sidebar or buttons, light even if the Mac is in dark mode, and on A4 pages without
splitting the cards. If the app's window is from a version before 2.4 and cannot save PDFs,
it says so instead of doing nothing.

**The copy in Applications updates itself.** If you use the app from Applications with the
repository's code (see [Where your data lives](#where-your-data-lives)), from 2.4.1 its
window is rebuilt and swapped automatically when the code moves on, just like the one in
the project folder. Until then it stayed at the version it was copied at: with a 2.3.3
window and 2.4.0 code, «Exportar PDF» did nothing.

You reach them from the rows of Organismos and Adjudicatarios, from «Quién compra» and
«Quién gana» in Analytics, from the body and the incumbent in Vencimientos, and from the
body and the winner in any tender's detail. Every name in a profile leads to its own,
and **«‹»** (Back) retraces your steps to where you were, with your place on the
page. From a tender that does not match your profiles, the profile opens with all of IT.

Inside, as in Analytics, **the charts lead to their procurement files**: each month of
«Cuándo publica» (across all years, split by year) and each procedure in «Cómo compra» on
a body's profile; each year of «Año a año» and each region of «Dónde gana» on a
competitor's (see [what clicking a chart shows](#analítica-analytics)).

### Analítica (Analytics)

The questions that are not "what is out there today". It has two parts: a **front page** you
can read in a minute and, below it, the **detail**, in four chapters opened one at a time.

The front page:

| Part | Answers |
|---|---|
| Headlines | what has changed or what you need to know, in three sentences at most. A year-on-year change only appears if it is large **and** cannot be chance (1 %), and if the amount is back where it was two years ago it says so instead of calling it a fall |
| Four key figures | median amount, median discount, share with a single bid and days to award, with the last two years at the same date and the quarterly trend |
| Ritmo de publicación (Publication pace) | which months you need to be ready for: this year, over the band of what previous years gave |
| Lo que vence (What is expiring) | how many contracts end within six months, with a known incumbent, and the next twelve months with the first four in colour |
| Con más ofertas, más baja (More bids, bigger discount) | how big the discount is depending on how many companies bid |
| El contrato típico (The typical contract) | amount, discount, time to bid, days to award and duration: the median and where the middle half falls |
| Quién gana (Who wins) | the six companies that win the most contracts, and who you will be competing against |
| Qué decide (What decides) | the weight of price, automatic technical criteria and value judgement, and how often the cheapest does not win |

And the detail, each block led by a sales question:

| Block | Answers |
|---|---|
| Tamaño de los contratos (Contract size) | how big these deals really are |
| Importe al que se están cerrando los contratos (Value contracts are being awarded at) | how far below budget they are being awarded |
| Cuánto tiempo tengo para presentar (How long I have to bid) | how many days there are from notice to deadline: if I see it today, whether there is time to write the bid |
| Cuándo entra en el forecast (When it hits the forecast) | how many days pass from publication to award |
| Mapa del dinero adjudicado · en juego (Map of money awarded · in play) | the same as the region bars, as a tile map: each region in its place and one shade per fifth, from least to most |
| Top comunidades por adjudicaciones (Top regions by awards) | where the money already awarded has gone |
| Top comunidades por número total de adjudicaciones (Top regions by total number of awards) | where the most deals close, whatever their size |
| Top comunidades por licitaciones activas (Top regions by active tenders) | where there is money still in play, with the deadline still open |
| Top comunidades por número de licitaciones activas (Top regions by number of active tenders) | where the most tenders are open right now |
| Quién compra (Who buys) | which contracting authorities keep coming back, and which are worth going to see |
| Cuándo publica cada uno (When each one publishes) | a heatmap of the ten bodies that buy most by the twelve months: when to call each one |
| Cuota de mercado (Market share) | the five companies that win most since 2024 and the rest, year by year, with the difference in points between the last two: who grows and who falls |
| Qué compran exactamente (What exactly they buy) | which CPV codes your product falls under, with a link to fine-tune the terms |
| Cómo se compra (How they buy) | the way in: open, simplified, restricted or by-invitation procedure |
| De consulta previa a pliego (From preliminary consultation to tender) | how long a preliminary market consultation takes to become a tender (market-wide: about 130 days median), and which consultations in your scope are still open with no tender. It is the earliest warning there is |
| ¿Se puede desbancar al incumbente? (Can the incumbent be unseated?) | how many renewals stay with the same company, who keeps most and which bodies change most (see [how a contract is matched to its renewal](#contracting-body-and-competitor-profiles)) |
| Qué tengo de verdad hoy (What I really have today) | whether this is a pipeline or a historical archive. **Every figure and every segment of its bar is clickable** and leads to the Inbox with exactly those tenders |

It is filtered by **scope** and by one of three ranges (this year, last 24 months,
everything since 2024). The blocks that talk about *now* — renewals and pipeline —, market
share (always since 2024) and preliminary consultations (the whole history) deliberately
ignore the range and say so, because a filter that is silently ignored is worse than one
that is missing.

The key figures are always compared **at the same date of each year** (from 1 January to the
day of the latest data, not the whole year). What is only known at award — the discount, the
bids, the days — is also seen from the same vantage point: for previous years only the awards
already out by that date count, and a quarter shows no figure until six months after it ends.
Without that, recent months would always look faster and less contested, because the easy ones
are awarded first. With fewer than 20 cases in a year, or 10 in a quarter, there is no figure.
All in text colour and not green or red, because going up is not always good: a discount that
rises is margin lost.

The consultation-to-tender link only joins what is **certain**: same contracting body
tax ID and same file number, ignoring case and spaces, with the tender published later.
Many consultations change number when tendered, so what is linked is a minimum, and the
block says so. To make it fast there is a new index, built by the first search after
updating — about 20 seconds on a 4 GB database, once, in the background — rather than on
opening, so as not to delay it; until then the block says it is being prepared.

The body and company names in «Quién compra», «Quién gana», the heatmap and market share
lead to their profiles.

**Everything else leads to its procurement files.** Clicking February in «Ritmo de
publicación», the Basque Country on the map, an amount band, a heatmap cell, a slice of the
market share or a month in «Lo que vence» opens a list with **exactly** the files that
element counts: the same number as the tooltip, which says so with «Pulsa para ver los 15»
(click to see the 15). They use the usual card, which opens the tender, and **«‹»** goes
back to the chart at the same scroll position. It works from the keyboard too: Tab to the
column and press Enter.

It does not send you to the Bandeja (inbox), because the inbox cannot filter by month,
band, CPV or company, has none of those records for a market topic, and counts notices
where Analytics counts procurement files: the number would not match. The list comes from
the same calculation as the chart, and a test walks every element of every chart so the
two never drift apart. Three things about that list:

- **A month of the year means that month in every year of the period**, newest first: the
  line is this year and the band, the previous ones.
- **Each card leads with the figure that put it there** — the largest published amount, the
  discount, the days to bid, the awarded amount, when it ends — because it is not always
  the card's own: an amount band uses the file's largest published amount, while the card
  shows its latest notice.
- **On the map, anything over €50 M is listed separately**: it does not add up in the tile
  or the amount bars, but it does in the count bars.

The rows of «Los cinco mayores» (the five largest) and of the contracts set aside from the
regional split open the tender directly. «Qué tengo de verdad hoy» still leads to the inbox,
which is where you triage. The first click on a «Cuándo entra en el forecast» band with
«Toda la IT» takes a few seconds (it reads the change history); later ones do not.

The scope can be your profiles — all of them or one — or one of the **market topics**
from «Otras licitaciones», or all of IT together. With a topic, it looks at the whole
market, whether it matches your profiles or not, and every block is recalculated over it:
calendar, values, regions, who buys, who wins… Two things change: there is no
**pipeline**, because the pipeline is your triage and your scores, and the CPV block does
not show "your product's codes". «Resto de licitaciones» is not offered: that is 600,000
records of construction and cleaning, and analysing them would take a long time to tell
you nothing about the IT market.

The first time a topic is viewed it takes a few seconds, up to five or ten for the
biggest, «Toda la IT» (All IT); after that it stays cached until something new enters
the database.

The four regional blocks come in pairs, money on the left and count on the right,
because **the two rankings almost never match, and that is where the information is**:
Catalonia is 3rd by euros and **2nd by number of deals**, the Basque Country 10th and
6th. A market of many small contracts and one of a few large contracts are worked
differently.

Three things to keep in mind when reading the regional breakdown:

- **The region is that of the contracting authority, not where the work is done.** The
  central government's centralised purchasing bodies are in Madrid, so Madrid absorbs
  national purchasing: measured, 67% of its awarded money comes from four central
  government bodies — Racionalización y Centralización (26%), Adquisiciones de Armamento
  (19.5%), Administración Digital (12.9%) and Infraestructura del MDE (8.3%), i.e.
  central purchasing, defence procurement, digital government and defence
  infrastructure — while the Comunidad de Madrid's own bodies do not reach 7%. "Madrid"
  here is not the Madrid market, and comparing it with regional GDP is comparing
  different things.
- **A procurement file's value adds up its lots rather than taking the largest.**
  Catalonia publishes one row per lot and PLACSP one per tender; with a plain maximum,
  the largest lot was counted and the rest thrown away. It is the only region that was
  affected: €51.9 million against the real €61.7 million, 19% too low, which made it
  drop from third place to fourth.
- **The count charts do not apply the €50 million cut-off.** A count is not skewed by one
  large contract, and setting it aside would hide tenders you can actually bid for. That
  is why a region can show more procurement files in the count chart than next to its
  money bar, and each chart's footnote says so.

And there are three things this tab does **not** do, all for the same reason:

- **It gives no total money figures, except in the regional breakdown.** The key that
  groups the notices of a single procurement file does not work across sources, so 126
  procurement files are duplicated between PLACSP and TED and carry almost €1 billion of
  thin air: the other blocks only show medians, bands and counts. The regional breakdown
  is the exception, and not for convenience: TED does not publish a region, so in each
  duplicated pair its copy falls under «sin comunidad» (no region) and not into anyone's
  total. It is the only cut of this database that can be summed without counting the
  same thing twice, and a test guards it.
- **And even there it sets the macro-contracts aside, but shows them.** A €2,646 million
  dynamic purchasing system is not a contract you can bid for, and on the same scale it
  leaves seventeen regions drawn as a one-pixel line. Those above €50 million are taken
  out of the bars and listed in the footnote with their name, their value and their
  region's true total. Among what is live they account for 96% of the money, and that is
  exactly the point: today there is no spread-out market, there are four purchasing
  platforms.
- **It gives no average values.** The mean is €4 million and the median €169,000: five
  contracts make up half the total. Those five appear by name and contracting authority,
  and you can see that three of them are the same framework agreement repeated.
- **It does not hide what it discards.** For the award discount (how far below budget a
  contract is awarded), half the sample is unusable — the source repeated the budget
  instead of the price, compares one lot against the total of the whole framework, or
  has several lots without each one's amount — and that is shown on screen with its
  count, not tucked away in an asterisk.

Each block also has a minimum below which it is not drawn: a median of twelve cases
presented as a median is worse than a gap.

**«Qué tengo de verdad hoy» leads to the Inbox.** «Coincidencias» is everything that has
ever matched your profiles, open or not — which is why it is in the hundreds —; «con plazo
abierto» is what you can bid for today, the same as the «abiertas» counter in the Inbox.
Clicking a figure or a segment makes the Inbox show exactly those tenders — with the same
profile and dropping the other filters, so the number adds up — and says so in «Filtrando
por», with a button to remove it. «Publicadas o por salir» is the status the source
publishes and can be far more than «con plazo abierto»: many stay «published» after
their deadline.

**Exportar PDF**, next to the scope, saves the whole tab to a PDF wherever you choose, with
the scope, the period and the date in its header. In the browser (`start.command`) it
opens the print dialog, where «Save as PDF» is.

And in the Inbox, **Exportar CSV** (Export CSV) downloads what you are looking at with all
the filters applied, ready for Excel. In the app, every export — CSV, Excel or PDF — asks
where to save it and remembers the last folder.

### Commands

```bash
python3 radar.py ingest                       # descarga las novedades
python3 radar.py ingest --primera-carga       # instalación nueva: trae el histórico
python3 radar.py ingest --backfill 2024,2025  # trae el histórico de esos años
python3 radar.py match                        # reevalúa los perfiles sin descargar
python3 radar.py clasificar                   # reclasifica todo por temática (un minuto)
python3 radar.py serve                        # abre la aplicación
python3 radar.py vencimientos --meses 6       # contratos que vencen pronto
python3 radar.py vencimientos --estimar 2024,2025,2026  # estimate end dates of stored data (once)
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

`ingest` only re-evaluates the profiles against what it has just fetched, which is what
makes the morning download finish in seconds instead of going through all 673,755
records in the database. If you change the search terms, it detects this and goes
through everything anyway; and `match` always looks at everything — that is what it is
for. That full pass commits batch by batch, so while it runs you can keep triaging and
writing notes: it used to hold the database the whole time and whatever you saved ended
in «la base de datos está ocupada».

`completar` is a one-off, for a database with history from before 2.9.0. Since that version
the number of bids, award criteria, extensions, the buyer's contact details and the amount
of each lot are read, but only for what came in from then on: out of 533 notices in the
inbox, 9 had the number of bids and «¿Cuántos compiten?» (How many compete?) was empty. The
data was in the ZIPs in `data/cache`, and this rereads them: it downloads nothing, creates
no records and changes no matches, and you can keep triaging while it runs. What was already
known is not overwritten, and result data is only copied if the winner is the same.
`completar 2025,2026` looks at just those years.

`compactar` is for every now and then. SQLite does not shrink the file when a record is
rewritten, and with PLACSP's republications the unused space piles up; it also moves the
database to 16 KB pages, which waste much less than 4 KB ones with records of more than
a KB. Measured on a 4.18 GB database: it ends at 3.54 GB, in a couple of minutes. It needs
twice the database's size free on disk and, while it runs, the application cannot save
anything, so better with it closed (open, it still compacts, but without changing the
page size). `doctor` warns when a large database has gone more than three months without
compacting.

### Historial de versiones (Version history)

At the bottom of the sidebar, below Términos de búsqueda. It shows **every published
version**, newest first, with its notes: the same ones the startup screen shows after an
update, so what is written in each release is what is read here. The one you have
installed is marked **«la tuya»** (yours), and if there is a newer one not yet installed it
says so (it installs itself the next time you open the app). The notes come from GitHub
and are kept for ten minutes; offline, the view says so and links to the releases page.

### Updating the program

The application does it by itself, every time it opens, and there is no button to do it
or to put it off: an update that can be postponed gets postponed for ever. The start-up
screen asks GitHub for the **latest published release**; if it is newer than yours, it
downloads it, installs it and the application restarts with it on its own, before it
starts searching for tenders. From the terminal you can do the same with the two commands
above.

**It does not touch `data/`**, where your database, triage and notes are, **nor
`config/perfiles.json`**, which holds your search terms. If a download is in progress,
it waits for it to finish — or, if it is the initial load, leaves it for next time. Any
database changes the new version brings are applied automatically on start-up.

When it reopens on the new version, the start-up screen confirms it and shows **what is
new since the version you had**, which is the GitHub release notes for each intermediate
version (up to six; the rest are linked). You read them while the tender search carries
on, and once both are done the screen waits for **Continuar**. If you close it before
pressing it, you will see them again next time. Without an update in between, start-up is
as usual and the screen goes away by itself. On a fresh install, with no version
recorded, the screen welcomes you and shows the notes of the version you start on.

To know which version you are coming from, the database records the version the
application was opened with last time (`version_vista` in `preferencias`). The first time
you update from a version earlier than 1.8.0 this was not yet recorded: the update is
then known from the updater's log, but not always which version it came from, and only
the notes for the version reached are shown.

If there is no internet connection, or GitHub does not respond, it carries on with the
current version: that is not skipping the update; there simply was no answer. And if
installation fails, it stays as it was, says so in a notice in the header and tries
again next time.

How it installs depends on which copy it is:

- **Working copy** (this folder, cloned from the repository): it downloads the zip that
  GitHub generates from the tag and replaces the code — `radar/`, `web/`, `radar.py`,
  `start.command`, `macos/` and the certificates — moving the old version to
  `data/actualizacion/anterior/` so you can roll back. That backup is deleted on its own
  as soon as the new version starts properly (it opens the database and brings it up to
  date); if it never started, the backup is still there to put back by hand. Up to 2.9.0
  it was kept next to the code as `radar.anterior/`, `web.anterior/`…: 2.10.0 deletes
  them on startup. Then the server restarts and, if you are in
  `Radar de Licitaciones.app`, the window is rebuilt with
  `herramientas/construir_app.py --forzar` and reopened. In the browser
  (`start.command`) the page reloads.
- **App received from someone**, which carries the program inside: there are no files to
  replace, so it downloads the **`.app` attached to the release**, verifies it — the
  SHA-256 that GitHub publishes, that it is the real application, with the version it
  claims — and leaves it ready in `~/Library/Application Support/Radar de Licitaciones`.
  When it closes, the window is swapped for the new one in the same place and opened. The
  data lives outside the app, so nothing is lost.

  If the app is in a folder your user cannot write to — Applications, without being an
  administrator — the swap fails, the old one reopens and it does not try again until
  the next day, to avoid a loop. In that case you need to download it from the release
  and drag it over the old one, like any Mac program.

### Publishing a version

What the updater looks at is the **latest release published on GitHub**, so pushing code
to the repository does not update anyone. To publish one:

1. Bump `__version__` in `radar/__init__.py`.
2. Rebuild the app, leave the compiled binary in the repository and package the `.app`
   to attach it:

   ```bash
   python3 herramientas/construir_app.py --forzar --prefabricar --zip
   ```

   `--prefabricar` updates `macos/prefabricado/radar`, which is where anyone without
   Apple's developer tools gets the native window from. `--zip` produces a
   "Radar de Licitaciones X.Y.Z.zip" and gives you its SHA-256.
3. **Attach that zip to the release.** It is what the packaged app downloads to update
   itself; it finds it by name, so it only needs to contain "Radar" and end in `.zip`.
   If you forget, those copies cannot update: they say so in a notice with the release
   page, and each person has to find the file by hand.
4. Tag the release with that same number. If they don't match, the updater refuses to
   install it — which is what you want when the package is not what it claims to be.

```bash
gh release create v1.1.0 --title "v1.1.0 — …" --notes "…"
```

**The notes are read inside the application**: they are what the start-up screen shows
as what is new after an update. Write them for the people who use it — what is new and
what it is for — with `##` for sections and `-` for lists. The SHA-256 line is not
shown.

For the working copy, what gets downloaded is the zip that GitHub generates from the tag
itself, not a file that has to be uploaded. And **the repository has to be public**:
otherwise the version check gets a 404 and nobody updates.

**Publishing a release publishes it to everyone at once**: the next time each colleague
opens the application, it will install itself without asking.

About the SHA-256, which has two halves that should not be confused.

For the **working copy**, no SHA is checked. It used to be — it looked for one in the
notes and required it to match — and that was a trap twice over: that zip is generated
by GitHub on the fly from the tag and its checksum can change without the code changing,
and the SHA the notes do carry is the `.app`'s. With v1.5.0 this blocked installation on
every working copy. The real defence is HTTPS against this repository.

For the **`.app` zip** it is different: you upload that file yourself and its hash is
stable. GitHub computes its own when it is uploaded (the attachment's `digest`) and that
is the one required; if GitHub did not provide one, the one printed by `--zip` and pasted
into the notes is accepted, which also lets anyone who receives the app by another route
check it.

### Keeping it up to date automatically

```bash
python3 radar.py programar --hora 8 --minuto 30
```

It creates a macOS task (`~/Library/LaunchAgents/com.licitaciones-radar.ingesta.plist`)
that downloads what is new every morning. It is **the only file this project writes
outside its folder**, and the command tells you which one before creating it. The log
goes to `data/ingest.log`. To remove it:

```bash
python3 radar.py programar --desinstalar
```

If you would rather do it by hand, `start.command` downloads and opens the inbox in one
go.

---

## Fine-tuning the search

From the **«Términos de búsqueda»** (Search terms) tab in the application. Each profile
has one box per term type, one word per line. Before saving, **«Ver qué cambiaría»**
(See what would change) tells you how many tenders come in and drop out with the new
terms, with examples: changing a word blind across more than a hundred thousand records
is the quickest way to fill the inbox with noise. What you type and do not save is still
there if you go to another tab and come back, with the notice «Tienes cambios sin guardar»
(You have unsaved changes); **«Descartar cambios»** (Discard changes) puts it back as it was.
Closing the application does lose it.

**«Términos que quizá te faltan»** (Terms you may be missing), below the profiles, looks for
the opposite: similar tenders that do **not** get in today. It compares each profile's
matches with the rest of the IT market and proposes two things: other ways of writing a
strong term («proteccion de correo» when you search for «proteccion del correo electronico»)
and words that go with what already gets in and are rare elsewhere, such as a brand
(«proofpoint»). Each proposal says how many procurement files it would bring in, with your
exclusions and minimum amount applied, and shows examples. **Añadir** (Add) writes it into
its box without saving; **No me sirve** (Not useful) stops it from coming back. They are
proposals: some will be noise, which is what the examples are for. It only learns from what
gets in through a strong term, and not from what you have discarded.

When you save, everything already downloaded is re-evaluated without downloading anything
again. A copy of the previous file is kept in `config/perfiles.anterior.json`.

You can also edit **`config/perfiles.json`** by hand and run `python3 radar.py match`;
it is the same file.

That file **is not version-controlled**: it is created automatically the first time by
copying `config/perfiles.ejemplo.json`, which is deliberately generic. The terms you
actually search with — the stems, the typos that appear in tender documents, the
variants in Spain's co-official languages — are your work, and they make the difference
between finding a contract and missing it. They stay on your machine, never go to the
repository and no update touches them.

There are three levels of terms, and the distinction is what makes the tool usable
rather than a dumping ground:

| Field | What it is for |
|---|---|
| `terminos_fuertes` | Strong terms, enough on their own: `phishing`, `dmarc`, `ingenieria social` (social engineering). |
| `terminos_debiles` | Ambiguous ones (`concienci`, awareness; `formacion`, training). They only count if something from `contexto_requerido` also appears. |
| `contexto_requerido` | What confirms it is about security: `ciberseguridad`, `malware`, `iso 27001`… |
| `cpv_prefijos` | Add points, but **never** accept a tender on their own. They narrow down the family: `72500000` covers the whole `725*` group, including `72514300`. |
| `excluir` | Overrides everything else. |
| `importe_minimo` | Only discards when the value is known. Compared with the estimated value, not the base budget. |
| `terminos_consulta` | What is sent as a query to TED and Catalonia, which filter on their own servers. |

Five things learnt from wrestling with the real data, which are worth respecting when
editing:

1. **Use stems, not whole words.** `conscienci` covers *conscienciar*, *conscienciació*
   and *concienciación* (awareness-raising). Tender documents use both the verb and the
   noun. Each term matches **at the start of a word and extends to the right**: the stem
   still works, but `formacion` no longer turns up inside «sistemas de
   in**formación**» (information systems). That detail is not cosmetic — when it was
   compared with a plain "is contained in", 612 of 943 matches in a real database had
   come in that way, and the «Por qué ha entrado» panel cited training that the tender
   documents never mentioned.
2. **Keep the typos.** `phising` with a single s appears as such in published tender
   documents; without that variant you lose real business.
3. **Catalan texts are in Catalan.** Include both forms (*ciberseguridad* and
   *ciberseguretat*). Accents make no difference.
4. **The trailing space counts.** `spf ` with a trailing space requires the standalone
   acronym: it matches «registros SPF y DKIM», but not «spfx». Without that space it
   would be a stem and grow to the right (though it never matches in the middle of a
   word). The screen does not trim spaces, and warns you when a term of three letters
   or fewer has none.

   **ENS is not written as a term.** In Catalan «ens» means «entity» («l'Ens
   d'Abastament d'Aigua Ter-Llobregat», «els ens locals») and also «us», and since terms
   are compared in lowercase, `ens ` let general training from Catalan public entities
   into the inbox: 37 records in a real database. The program now looks for the acronym
   in the original text, **in capitals**, and when it is there it adds «esquema nacional
   de seguridad» to the text, which is what your terms should contain. «Codi ENS» —the
   Generalitat's school code— and entities named in capitals («L'ENS D'ABASTAMENT») do
   not count.
5. **Watch out for short acronyms.** `spf` looked harmless and let in ten absurd
   tenders: sun protection for beach lifeguards, SPF laboratory mice and «Entidades
   SPF» (Sector Público Foral, a regional public-sector category). It is set as an
   ambiguous term, so it only gets in with security context.

And a warning: do not put generic words (`seguridad`, `email`) in `terminos_consulta`.
It was tried, and it made TED return more than 12,000 notices only to end up with the
same 200 good ones.

---

## What it covers

| Source | What it contributes |
|---|---|
| **PLACSP – licitaciones** (tenders) | Most of Spain: central government, regions, town and city councils. |
| **PLACSP – plataformas agregadas** (aggregated platforms) | The regions with their own platform, which PLACSP collects by aggregation: **the Basque Country, Navarre and Galicia**, as well as Catalonia, Andalusia, Madrid and La Rioja. |
| **PLACSP – consultas preliminares de mercado** (preliminary market consultations) | The public sector asking the market **before** writing the tender documents. That is where you can still influence things; by the time of the notice, all that is left is to compete. |
| **TED (European Union)** | Everything above the EU threshold, plus award notices (who won and for how much). |
| **Cataluña** (Catalonia) | Its own platform, with more detail than what arrives via aggregation: contract duration, lots and winning bidder. |

PLACSP's **minor contracts** (*contratos menores*, low-value contracts awarded directly)
are also available, disabled by default:

```bash
python3 radar.py ingest --fuente placsp:menores
```

We do not recommend them, and now that is based on a measurement rather than a hunch: in
a sample of **6,572 real minor contracts only 2 passed the filter** (0.03%), and one of
them had its value entered wrongly. This README used to say that awareness pilots lived
there; the data does not back that up. It is a lot of volume for almost nothing, and on
top of that most of them fall out anyway because of `importe_minimo`.

### What it does NOT cover

- **The contents of the tender document PDFs.** It searches the title, the subject and
  the description of the lots, not inside the documents. It is the improvement that
  would add the most precision and the first candidate for a second phase.
- **The region filter does not apply to TED notices.** TED does not expose any usable
  region field in its API (all the `place-performance-*` fields were tried), so its
  tenders appear without a region. For the other sources it works.
- **Contract registers from the regional portals.** Andalusia, the Valencian Community,
  Castilla y León, Asturias, the Canary Islands and Aragón publish their own CSV files
  and APIs, but **they are not new tenders**: they are records of contracts already
  signed (Castilla y León's links each row to `contrataciondelestado.es`). Using them to
  complete Vencimientos with their `adjudicatario`, `fecha_formalizacion` and
  `plazo_de_ejecucion_meses` was considered, and measured first: in those six regions
  there is **no** awarded procurement file of your profiles left without an end date.
  What was missing was elsewhere —award notices without a duration whose procurement file
  did publish it in another notice— and it is now solved by estimating per procurement
  file (see [Vencimientos](#vencimientos-expiring-contracts)), which gives an end date to
  about 1,600 rows of the database.
- **Alerts outside the app.** The alerts are the number on the Dock icon and the macOS
  notification, and only while the app is running (window closed is fine; quit is not).
  There is no email or Slack.
- **A shared instance.** Each person has their own database and triage.

On the native connector for Euskadi (the Basque Country): it was investigated and **is
not needed**. Its API exists (`api.euskadi.eus` responds) but it does not publish the
procurement endpoint, and every route tried returns 403 or 404. Analysing the
aggregated-platforms dataset showed that it already covers the Basque Country, Navarre
and Galicia with complete fields, so enabling it came free and with less maintenance than
writing three connectors.

And on looking for more tender sources in general: **there is nowhere else to look**.
Article 347 of the LCSP (Spain's Public Sector Contracts Act) requires every tender
notice to be published on PLACSP or on a regional platform interconnected with it, so a
tender that is not on PLACSP does not legally exist. What was measured when checking
this: the aggregated platforms cover Catalonia, Andalusia, the Basque Country, Madrid,
Galicia, Navarre and La Rioja; **the other ten regions come through
`placsp:licitaciones`**, not through the aggregated ones. If you see little volume from
Valencia, Castilla y León, Aragón or Murcia, it is not a connector that is missing: it
is the history of `placsp:licitaciones`.

```bash
python3 radar.py ingest --fuente placsp:licitaciones --backfill 2024,2025,2026
```

---

## What to expect from the filter

Over a 2024–2026 history the filter lets through **less than one ten-thousandth of what
it downloads**: 519 notices out of 686,302. It is a deliberately narrow filter, and that
is the underlying decision: the inbox is calibrated for what is being sold — awareness
and email protection — and not for cybersecurity in general.

The reference configuration comes with four profiles and **only three active**:

| Profile | Notices | |
|---|---|---|
| Concienciación y phishing (Awareness and phishing) | 412 | the niche: simulations, training, security culture |
| Protección del correo electrónico (Email protection) | 107 | DMARC, gateways, anti-phishing, anti-spam |
| Consultas previas al mercado (Preliminary market consultations) | 0 today | a watch: flags any preliminary consultation in the niche when it comes out |
| ~~Ciberseguridad y seguridad de la información~~ (Cybersecurity and information security) | disabled | SOC, ENS, pentesting, managed security |

The fourth is **disabled on purpose**, and it is worth knowing why: it contributed 3,123
of the 3,780 matches there were before, four out of every five records in the inbox, and
none of them was something we could bid for. If one day the catalogue expands to more
general cybersecurity services, you re-enable it by ticking **«activo»** (active) in the
«Términos de búsqueda» tab and pressing **«Guardar y aplicar»** (Save and apply): its 41
terms are still in the file. On saving, everything downloaded is re-evaluated and the
profile appears immediately in the inbox drop-down, with its matches. By hand it is the
same: `"activo": true` in `config/perfiles.json` and run `match` again.

The **preliminary consultations** profile is at zero, and that is deliberate too. These
are preliminary market consultations, the only moment when you can still influence a
tender before it is written, so it is worth keeping the channel open even if nothing is
coming through it today. It was returning fourteen records until they were looked at one
by one: official gazettes, box-body trailers, UPS spare parts and IP data transport. Nine
of the fourteen got in only because the body publishing them is called «Agència de
Digitalització, **Ciberseguretat** i Telecomunicacions».

Which leads to the other thing that was fixed by measuring, and which should not be
broken again: **the name of the contracting body does not feed the rules**. What is
indexed for the search box does include it — searching for «Viladecans» has to work —
but what is evaluated is the subject, the description and the lots, and nothing else.
With the name included, «Instituto Nacional de **Ciberseguridad**», «Departament
d'Educació i **Formació** Professional» or «**Ens** d'Abastament d'Aigua Ter-Llobregat»
supplied the ambiguous term, the required context, or both, for free: they were 125 of
the 535 matches for the awareness profile, 23%, among them INCIBE's «Formación en
Gestión de Proyectos Europeos y soft-skills» and building works for a prefabricated
module. None of the 125 carried a strong term, so removing the contracting body did not
cost a single true positive. It lives in `Licitacion.texto_reglas`, with the tests in
`tests/test_reevaluacion.py`.

If you still find there is noise, tighten `contexto_requerido` or raise
`importe_minimo`.

An example of what it does find and what would otherwise be missed: a hardware
maintenance contract from Viladecans City Council whose **lot 10** was «programa de
conscienciació en CIBERSEGURETAT» (cybersecurity awareness programme). Neither the title
nor the CPV code gives it away; it appears because the text of the lots is indexed too.

On durations: they are converted respecting the unit declared by the source. Every so
often the buyer itself makes a mistake and publishes "36 años" (36 years) where it meant
"36 meses" (36 months). It is stored exactly as it arrives rather than corrected on our
side, so if you see an absurd duration in the expiring contracts view, the error is in
the original notice.

---

## If something goes wrong

**Start with `python3 radar.py doctor`.** It takes a second and checks in one go what
lies behind almost every problem: the Python version, that the certificate store is
still valid, free disk space, that the database opens and is up to date, that the search
terms are valid, that no source has failed, that no lock left by a dead download is
blocking searches, that the cache has no unreadable ZIPs and that the morning task is
actually loaded. Everything that is not right comes with the command that fixes it.

It does not touch anything: it opens the database read-only and creates or migrates
nothing. Two checks have to be requested separately because they are not instant:

```bash
python3 radar.py doctor --integridad   # ¿la base está dañada? lee los 3 GB: ~50 s
python3 radar.py doctor --con-red      # ¿hay una versión nueva publicada?
```

**The app stays on «Arrancando el radar…» (Starting the radar…).** It means the Python
server never responded. To see why, launch the binary from the terminal instead of
double-clicking: it writes what it finds to standard error — the project folder, which
Python it chose, whether it managed to launch the server.

```bash
"./Radar de Licitaciones.app/Contents/MacOS/radar"
```

The usual cause is that no Python 3.9+ is installed; the app does not bundle it and
macOS no longer ships with it. The other is a half-built copy of the app, without the
program inside: rebuilding it fixes that. Meanwhile, `start.command` still works.

**`python3 radar.py estado`** tells you when each source last ran, what it fetched and
whether it failed. The inbox shows a red notice at the top when a source breaks: without
that notice, "there are no tenders this week" and "the connector is broken" look the
same.

**Certificate / TLS error when downloading from PLACSP.** The macOS certificate store
does not include the FNMT root (the certificate authority of Spain's Royal Mint) that
signs PLACSP, so the project carries its own `config/certs/ca-bundle.pem`. If it
expires:

```bash
pip install --upgrade certifi && python3 herramientas/regenerar_ca_bundle.py
```

Certificate verification is never disabled; the script aborts if the new bundle does not
contain the Spanish roots.

**I changed a profile and what I expected isn't showing up.** `match` only re-evaluates
what has already been downloaded. If the new term has to be sent as a query to TED or
Catalonia:

```bash
python3 radar.py ingest --reiniciar-cursor --dias 365
```

**I want to start from scratch.** Delete the `data/` folder and run `ingest` again.
Triage and notes live there, so they are lost.

**The database takes up a lot of space.** With the full history it is about 3 GB,
because it holds hundreds of thousands of tenders. It is not shared when you pass the
folder to a colleague: `data/` is in the `.gitignore` on purpose, and each person builds
their own, with their own triage and notes. If you are not interested in the history,
delete `data/` and do a normal ingestion, without `--primera-carga`: you will be left
with the window of the last few days.

And the history ZIPs are kept in `data/cache/` so they are not downloaded again, which is
another **5.3 GB**: between the two, `data/` reaches 8.5 GB. `python3 radar.py estado`
tells you how much they take up and `python3 radar.py estado --limpiar-cache` deletes
them without losing any data — they will be downloaded again the next time you ask for
history. `.parcial` files may also appear there: these are downloads cut off halfway,
kept in case the server ever allows them to be resumed. `--limpiar-cache` removes those
too, and deleting them loses nothing.

ZIPs for closed years are never requested again, because they no longer change. The
current year's is: PLACSP rewrites it every day, so if the one you have saved is more
than a day old, the next `--backfill` or `--primera-carga` refreshes it. And if that
download fails, it carries on using the old one, with a warning in the log, rather than
leaving you with nothing.

**I was on an earlier version.** Nothing to do: on start-up any missing columns are
added and the grouping keys are recalculated without downloading again, keeping triage
and notes. The first ingestion will mark many tenders as "updated" — it is just that more
fields are stored now — but the change history does not fill with noise: a new revision is
only recorded when the status, the winning bidder or the value changes.

---

## How it is built

Python 3 with **zero external dependencies** (standard library only) and a static front
end with no build step. That is deliberate: anyone can clone the folder and start without
installing anything.

With one exception, which is worth stating clearly: the native macOS window is a
compiled Swift program, and its binary **is in the repository** (`macos/prefabricado/`).
It is not a dependency — nothing in Python needs it, and `start.command` works just as
well without it — but it is the only part of this project that cannot be read before it
is run. It was committed because a GitHub release zip only contains source files, and a
colleague without Apple's developer tools installed could not compile it. The source sits
alongside it, in `macos/Radar.swift`, and is rebuilt with
`python3 herramientas/construir_app.py`.

Project layout (descriptions in Spanish, as in the code):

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

The connectors are isolated on purpose: if Catalonia changes its schema one morning, the
rest of the ingestion keeps working and the inbox says so.

**`radar/rutas.py` deserves a paragraph**, because it is what makes it possible to
distribute the program as a single file. For a long time everything hung off the project
folder: `radar/` lived there, and so did `data/radar.db`. For a copy cloned from the
repository that is fine, and it is still what happens. What it did not allow was putting
the code inside a `.app`, because you cannot write there. So there are two roots, not
one: `CODIGO`, which is read from — `web/`, the certificates, the profile template — and
`DATOS`, which is written to — the database, the cache, each user's `perfiles.json`. The
rule that separates them is in the module's docstring and is summarised in the "Where
your data lives" table above.

If a file that the program writes ever needs to be added, it goes in `DATOS`. If it is
something that is only read, in `CODIGO`. Putting it in the wrong place does not fail in
a working copy — both roots are the same there — and does fail in the packaged app, which
is the worst place to find out.

```bash
python3 -m unittest discover -s tests -t .
```

They also run on every pull request and on every push to `main`, on Python 3.9 — the
minimum stated above, and the one that breaks without anyone noticing on a machine with a
newer Python — and on 3.13, on Linux and macOS. The recipe is in
`.github/workflows/tests.yml`. Locally, `tests/test_python_minimo.py` catches that same
breakage before pushing: if the machine has a Python 3.9 (on a Mac with Apple's developer
tools, `/usr/bin/python3` is one), it compiles the whole project and imports its modules
with it, in under a second.

The tests include verified real tenders (among them LANTIK's awareness office, €915,000,
and a phishing platform with no CPV code and no clue other than the typo «phising») and
a collection of observed false positives — environmental awareness, road safety,
occupational risk prevention, «sistemas de información» that is not «formación», sun
cream with SPF 50 — which must stay out. If you touch `matching.py` or the profiles,
those tests tell you whether you have broken the precision.

And there is a group among the ones that must NOT get in, even though they are genuine
cybersecurity contracts: the Ministry of Culture's cybersecurity office (€1,031,857),
the information security contract of the Seguridad Social (Spain's social security
system, €22.9 million) and an ENS and SOC support contract. They used to get in, and
rightly so; what changed was not the matcher but the catalogue. They are there to warn
if someone re-enables the broad profile by mistake.

One of them deserves special attention:
`test_los_terminos_casan_a_principio_de_palabra_pero_siguen_siendo_raices` pins down two
halves of the matcher's behaviour that balance each other out. If you ever think the
matcher should use `\b` on both sides of each term, that test fails on its second half:
closing off the end breaks the stem design that half the configuration depends on.
