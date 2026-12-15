/* Orquesta la carga de datos y el armado del mapa. */
(async function () {
  const statusEl = document.getElementById("status");
  const detailPlaceholder = document.getElementById("event-detail-placeholder");
  const detailBody = document.getElementById("event-detail-body");
  const socialToggle = document.getElementById("toggle-social");
  const socialFeedBody = document.getElementById("social-feed-body");
  const liveFeedBody = document.getElementById("live-feed-body");
  const dayPicker = document.getElementById("day-picker");
  const dayTableBody = document.getElementById("day-table-body");
  const weekChartEl = document.getElementById("week-chart");
  const searchToggle = document.getElementById("search-toggle");
  const searchPanel = document.getElementById("search-panel");
  const liveTraceBanner = document.getElementById("live-trace-banner");
  const mediaTraceBanner = document.getElementById("media-trace-banner");
  const lastUpdatedEl = document.getElementById("last-updated");

  // Trazabilidad: cuando hay un sismo elegido (desde el mapa o la lupa), los
  // paneles "Redes en vivo" y "Menciones en medios" dejan de mostrar lo
  // ultimo y pasan a mostrar lo que se publico en torno a ESE sismo (ver
  // SismosApp.loadEventTrace). Mientras eso pasa, el refresco automatico de
  // cada 60 s no debe pisar la vista -- traceEvent lo frena.
  let traceEvent = null;
  let traceRequestId = 0;

  // La pagina no se refresca sola por si misma -- sin esto, alguien que deja
  // la pestana abierta nunca ve un sismo nuevo ni una mencion nueva sin
  // recargar a mano. El ciclo re-pide todo lo que cambia con el tiempo
  // (eventos, mapa, ambos feeds, tabla del dia de hoy) sin tocar la vista
  // del mapa ni el detalle que la persona tenga seleccionado.
  //
  // No hay forma de que esta pagina estatica se entere del momento exacto
  // en que GitHub Actions termina una recoleccion (no existe un canal para
  // que el backend le avise al navegador) -- y ademas el ciclo de
  // recoleccion no corre en horario fijo (recolecta, espera 300s, recolecta
  // de nuevo), asi que "a los N segundos de la recoleccion" no es algo a lo
  // que este cliente se pueda sincronizar. En su lugar, se pregunta seguido
  // (cada 60s) si hay datos nuevos -- logra el mismo objetivo real (ver lo
  // nuevo poco despues de que se recolecto) sin depender de un timing exacto.
  const REFRESH_INTERVAL_MS = 60 * 1000;

  const map = SismosApp.initMap();

  // Solo se muestran sismos con reporte de percepcion real del CSN/SENAPRED
  // -- se deja afuera el catalogo completo de USGS (incluye sismos chicos
  // sin ningun reporte ciudadano) y los que solo tienen DYFI de USGS.
  const hasSenapredReport = (event) => event.intensity_source === "csn";

  // --- Resumen semanal ("Sismos por dia", el mini grafico de barras) ---
  const WEEK_DAY_LETTERS = ["D", "L", "M", "M", "J", "V", "S"]; // Date#getUTCDay(): 0=domingo..6=sabado
  // A pedido: este resumen no depende de si el sismo tiene reporte
  // SENAPRED (a diferencia del resto del dashboard) -- solo cuenta
  // magnitud, sin importar si fue "sentido"/reportado o no.
  const WEEK_CHART_MIN_MAGNITUDE = 4.5;

  // yyyy-mm-dd de una fecha en hora de Chile, sin depender de la zona
  // horaria del navegador de quien mira el dashboard.
  const chileDateKey = (isoTime) =>
    new Date(isoTime).toLocaleDateString("en-CA", { timeZone: "America/Santiago" });

  const renderWeekChart = (events) => {
    if (!weekChartEl) return;
    const todayKey = chileDateKey(new Date().toISOString());
    const [y, m, d] = todayKey.split("-").map(Number);
    // Anclado a mediodia UTC del "hoy" en Chile: evita que sumar/restar
    // dias con la zona horaria local del navegador (que puede ser
    // cualquiera) empuje la fecha al dia de al lado.
    const anchor = Date.UTC(y, m - 1, d, 12);

    const days = [];
    for (let i = 6; i >= 0; i--) {
      const dt = new Date(anchor - i * 24 * 60 * 60 * 1000);
      const key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
      days.push({ key, letter: WEEK_DAY_LETTERS[dt.getUTCDay()], count: 0 });
    }

    events
      .filter((event) => (event.magnitude ?? 0) >= WEEK_CHART_MIN_MAGNITUDE)
      .forEach((event) => {
        const key = chileDateKey(event.time);
        const day = days.find((d) => d.key === key);
        if (day) day.count += 1;
      });

    const maxCount = Math.max(1, ...days.map((day) => day.count));
    weekChartEl.innerHTML = days
      .map((day) => {
        const isToday = day.key === todayKey;
        const isEmpty = day.count === 0;
        const heightPct = isEmpty ? 6 : Math.max(14, Math.round((day.count / maxCount) * 100));
        const classes = ["week-chart-bar"];
        if (isToday) classes.push("week-chart-bar--today");
        if (isEmpty) classes.push("week-chart-bar--empty");
        return `
          <div class="${classes.join(" ")}" title="${day.count} sismo${day.count === 1 ? "" : "s"}">
            <span class="week-chart-count">${day.count}</span>
            <div class="week-chart-track">
              <div class="week-chart-fill" style="height:${heightPct}%"></div>
            </div>
            <span class="week-chart-label">${day.letter}</span>
          </div>
        `;
      })
      .join("");
  };

  // Anillo amarillo que marca cual es el sismo seleccionado (desde la tabla
  // o clickeando un marcador), para ubicarlo de un vistazo en el mapa.
  let selectionMarker = null;
  // Capa de intensidad solo del sismo seleccionado -- ver el comentario
  // en showEventDetail, mas abajo, para el problema que resuelve.
  let selectedEventHeatLayer = null;
  // URLs de los sismos que ya estan en el heatmap general (ultimos 7
  // dias) -- si el sismo elegido ya esta ahi, no hace falta (ni conviene)
  // agregarle una segunda capa encima: sus mismos puntos se dibujarian
  // dos veces y esa comuna se veria mas intensa de lo real mientras dure
  // seleccionada.
  let recentEventKeys = new Set();

  const highlightEvent = (event) => {
    if (selectionMarker) {
      map.removeLayer(selectionMarker);
      selectionMarker = null;
    }
    if (event.lat == null || event.lon == null) return;
    // Un anillo por cada copia del mundo del mapa base (lon -360 / 0 / +360), igual que los puntos.
    selectionMarker = L.layerGroup(
      [-360, 0, 360].map((offset) =>
        L.circleMarker([event.lat, event.lon + offset], {
          radius: 14,
          color: "#ffd400",
          weight: 3,
          fillOpacity: 0,
          className: "selection-ring",
        })
      )
    ).addTo(map);
  };

  // Mismo patron que _escapeHtml/_escapeAttr/_safeUrl en social-layer.js y
  // live-feed.js (sufijo "Detail" para no chocar con esos, que se cargan
  // como scripts sueltos sin modulos) -- innerHTML trata el string como
  // HTML, asi que hay que escapar texto libre y validar/escapar cualquier
  // URL antes de ponerla en un href.
  const _escapeHtmlDetail = (text) => {
    const div = document.createElement("div");
    div.textContent = text == null ? "" : String(text);
    return div.innerHTML;
  };
  const _escapeAttrDetail = (text) =>
    String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  const _safeUrlDetail = (url) => (typeof url === "string" && /^https?:\/\//i.test(url) ? url : "#");

  // --- "¿Lo sentiste?": respuestas de las personas a un sismo ---
  // El resumen (cuantas personas lo sintieron y con que fuerza) es lo que
  // aporta voz de personas reales al dashboard -- ver el servidor (repo privado)
  // y js/reports.js. Aparece en sismos de Chile y de Peru y Argentina (a veces
  // se sienten en Chile sismos que ocurren alla; ver SismosApp.reports.isReportable).
  // El servidor solo acepta respuestas hasta REPORT_WINDOW_HOURS horas despues del
  // sismo (debe coincidir con su REPORT_WINDOW_HOURS: 7 dias); en modo demostracion
  // (sin servidor) se deja responder cualquier sismo para poder probarlo.
  const reportBox = document.getElementById("report-box");
  const REPORT_WINDOW_HOURS = 24 * 7;
  let reportRequestId = 0;
  let reportTurnstile = null;
  let activateTurnstile = null;
  ["pointerdown", "focusin"].forEach((type) =>
    reportBox.addEventListener(type, () => {
      if (activateTurnstile) activateTurnstile();
    })
  );

  // Reportes ciudadanos en el mapa: al elegir un sismo, las respuestas de "¿Lo sentiste?" con comuna
  // se pintan como circulos de borde punteado (ver SismosApp.buildCitizenLayer). Un interruptor
  // (esquina superior derecha del mapa) permite ocultarlos; solo aparece si hay algo que mostrar.
  const MAP_HINT = "Tip: indica tu comuna para verte en el mapa.";
  let citizenLayer = null;
  let citizenControl = null;
  let citizenVisible = true;

  const removeCitizenLayer = () => {
    if (citizenLayer) {
      map.removeLayer(citizenLayer);
      citizenLayer = null;
    }
    if (citizenControl) {
      map.removeControl(citizenControl);
      citizenControl = null;
    }
  };

  const showCitizenLayer = (summary) => {
    removeCitizenLayer();
    const layer = SismosApp.buildCitizenLayer(summary);
    if (layer.getLayers().length === 0) return;
    citizenLayer = layer;
    if (citizenVisible) layer.addTo(map);
    citizenControl = L.control({ position: "topright" });
    citizenControl.onAdd = () => {
      const box = L.DomUtil.create("label", "citizen-toggle leaflet-bar");
      box.title = "Colores promedio de lo que reportaron las personas (borde punteado), no son datos oficiales";
      box.innerHTML = `<input type="checkbox"${citizenVisible ? " checked" : ""} /> <span class="citizen-toggle-dot"></span> Reportes ciudadanos`;
      L.DomEvent.disableClickPropagation(box);
      box.querySelector("input").addEventListener("change", (e) => {
        citizenVisible = e.target.checked;
        if (!citizenLayer) return;
        if (citizenVisible) citizenLayer.addTo(map);
        else map.removeLayer(citizenLayer);
      });
      return box;
    };
    citizenControl.addTo(map);
  };

  const reportSummaryHtml = (summary) => {
    if (!summary || summary.total === 0) {
      return '<p class="report-empty">Todavía nadie ha respondido para este sismo.</p>';
    }
    const max = Math.max(1, ...SismosApp.LEVELS.map((l) => summary.by_level[l.value] || 0));
    const rows = SismosApp.LEVELS.map((level) => {
      const n = summary.by_level[level.value] || 0;
      const width = Math.round((n / max) * 100);
      return `<div class="report-row"><span class="report-row-label">${_escapeHtmlDetail(level.label)}</span>
        <span class="report-row-bar"><span style="width:${width}%"></span></span>
        <span class="report-row-n">${n}</span></div>`;
    }).join("");
    const comunas = (summary.top_comunas || [])
      .map((c) => `${_escapeHtmlDetail(c.comuna)} (${Number(c.n)})`)
      .join(", ");
    return `
      <p class="report-total"><strong>${Number(summary.total)}</strong> ${summary.total === 1 ? "persona respondió" : "personas respondieron"}:
        ${Number(summary.felt)} ${summary.felt === 1 ? "lo sintió" : "lo sintieron"}, ${Number(summary.not_felt)} no.</p>
      ${rows}
      ${comunas ? `<p class="report-comunas">Desde: ${comunas}</p>` : ""}`;
  };

  const renderReportBox = async (event, opts = {}) => {
    const requestId = ++reportRequestId;
    removeCitizenLayer();
    if (reportTurnstile) {
      reportTurnstile.remove();
      reportTurnstile = null;
    }
    if (!SismosApp.reports.isReportable(event)) {
      reportBox.classList.add("hidden");
      return;
    }
    const demo = SismosApp.reports.isDemo();
    const ageHours = (Date.now() - new Date(event.time).getTime()) / 3600000;
    const canAnswer = demo || ageHours <= REPORT_WINDOW_HOURS;
    const mine = SismosApp.reports.myAnswer(event.id);

    const options = SismosApp.LEVELS.map(
      (l) => `<button type="button" class="report-choice${mine && mine.intensity === l.value ? " is-selected" : ""}" data-level="${l.value}">${_escapeHtmlDetail(l.label)}</button>`
    ).join("");

    reportBox.innerHTML = `
      <h3>¿Lo sentiste?</h3>
      ${demo ? '<p class="report-demo">Modo demostración: tu respuesta se guarda solo en este navegador.</p>' : ""}
      ${
        canAnswer
          ? `<div class="report-choices">${options}</div>
             <label class="report-comuna">¿Dónde estabas?
               <span class="report-comuna-field">
                 <input id="report-comuna" type="text" placeholder="Escribe y elige tu comuna" autocomplete="off" value="${mine && mine.comuna ? _escapeAttrDetail(mine.comuna) : ""}" />
                 <button type="button" id="report-comuna-toggle" class="report-comuna-toggle" aria-label="Mostrar todas las comunas">▾</button>
                 <ul id="report-comuna-suggestions" class="report-comuna-suggestions hidden"></ul>
               </span></label>
             <div id="report-turnstile"></div>
             <button type="button" id="report-submit" class="report-submit">Enviar</button>
             <p id="report-message" class="report-message">${mine ? "Ya respondiste. Puedes cambiar tu respuesta." : ""}</p>`
          : `<p class="report-closed">Las respuestas se reciben hasta ${REPORT_WINDOW_HOURS / 24} días después del sismo.</p>`
      }
      <div id="report-summary" class="report-summary"><p class="report-empty">Cargando respuestas…</p></div>`;
    reportBox.classList.remove("hidden");

    const summaryEl = reportBox.querySelector("#report-summary");
    const showSummary = (summary) => {
      if (requestId !== reportRequestId) return;
      summaryEl.innerHTML = reportSummaryHtml(summary);
      if (summary && !opts.auto) showCitizenLayer(summary);
    };
    SismosApp.reports
      .summary(event.id)
      .then(showSummary)
      .catch(() => {
        if (requestId === reportRequestId) summaryEl.innerHTML = '<p class="report-empty">No se pudieron cargar las respuestas.</p>';
      });

    const turnstileHost = reportBox.querySelector("#report-turnstile");
    // En el recuadro que se muestra solo (sismo por defecto) el anti-robots se carga recien cuando la persona
    // toca el formulario; si ella elige un sismo, se carga al tiro como siempre.
    const turnstile = turnstileHost ? SismosApp.reports.mountTurnstile(turnstileHost, { lazy: !!opts.auto }) : null;
    reportTurnstile = turnstile;
    activateTurnstile = turnstile ? turnstile.activate : null;

    // Buscador de comuna con lista propia (no <datalist> nativo): dentro de un panel con
    // scroll (.event-detail tiene overflow-y:auto) el desplegable nativo del navegador
    // queda mal posicionado y los clicks no caen sobre la sugerencia -- reportado por el
    // usuario ("elegir una comuna de la lista no funciona bien"). Con una lista propia
    // (absolute, ancla al input) el click siempre cae donde se ve.
    const comunaInput = reportBox.querySelector("#report-comuna");
    const comunaList = reportBox.querySelector("#report-comuna-suggestions");
    const comunaToggle = reportBox.querySelector("#report-comuna-toggle");
    if (comunaInput && comunaList) {
      const fillList = (comunas) => {
        comunaList.innerHTML = comunas
          .map((c) => `<li data-comuna="${_escapeAttrDetail(c)}">${_escapeHtmlDetail(c)}</li>`)
          .join("");
        comunaList.classList.remove("hidden");
      };
      // Mientras se escribe: filtra. Campo vacio (recien enfocado, o la flechita de
      // abrir todo -- a pedido, "ambas" formas de elegir): la lista completa, para
      // recorrerla con el mouse en vez de tener que escribir algo primero.
      const renderSuggestions = () => {
        const typed = comunaInput.value.trim();
        const matches = typed ? SismosApp.filterComunas(typed) : SismosApp.COMUNAS;
        if (!matches.length) {
          comunaList.innerHTML = "";
          comunaList.classList.add("hidden");
          return;
        }
        fillList(matches);
      };
      comunaInput.addEventListener("input", renderSuggestions);
      comunaInput.addEventListener("focus", renderSuggestions);
      // mousedown (no click) dispara ANTES que el blur del input, asi el valor se
      // alcanza a copiar antes de que la lista se cierre.
      comunaList.addEventListener("mousedown", (e) => {
        const li = e.target.closest("li");
        if (!li) return;
        e.preventDefault();
        comunaInput.value = li.dataset.comuna;
        const hintMessage = reportBox.querySelector("#report-message");
        if (hintMessage && hintMessage.textContent === MAP_HINT) hintMessage.textContent = "";
        comunaList.innerHTML = "";
        comunaList.classList.add("hidden");
      });
      comunaInput.addEventListener("blur", () => {
        setTimeout(() => comunaList.classList.add("hidden"), 150);
      });
      comunaInput.addEventListener("keydown", (e) => {
        if (e.key === "Escape") comunaList.classList.add("hidden");
      });
      if (comunaToggle) {
        // mousedown + preventDefault: no le saca el foco al input (si se lo sacara,
        // el blur de arriba cerraria la lista antes de que este handler alcance a abrirla).
        comunaToggle.addEventListener("mousedown", (e) => {
          e.preventDefault();
          if (!comunaList.classList.contains("hidden")) {
            comunaList.classList.add("hidden");
            return;
          }
          renderSuggestions();
          comunaInput.focus();
        });
      }
    }

    // Elegir una opcion solo la marca -- el envio real queda a cargo del boton
    // "Enviar" (antes se mandaba al toque, sin dar tiempo a completar la comuna).
    reportBox.querySelectorAll(".report-choice").forEach((button) => {
      button.addEventListener("click", () => {
        reportBox.querySelectorAll(".report-choice").forEach((b) => b.classList.toggle("is-selected", b === button));
        const message = reportBox.querySelector("#report-message");
        const comunaEmpty = !reportBox.querySelector("#report-comuna").value.trim();
        // Sin comuna la respuesta cuenta en la estadistica pero no se dibuja en el mapa (se pinta por comuna).
        if (message && !mine) {
          message.textContent = comunaEmpty && Number(button.dataset.level) > 0 ? MAP_HINT : "";
        }
      });
    });

    const submitButton = reportBox.querySelector("#report-submit");
    if (submitButton) {
      submitButton.addEventListener("click", async () => {
        const message = reportBox.querySelector("#report-message");
        const selected = reportBox.querySelector(".report-choice.is-selected");
        if (!selected) {
          message.textContent = "Elige una opción antes de enviar.";
          return;
        }
        message.textContent = "Enviando…";
        try {
          const typed = reportBox.querySelector("#report-comuna").value.trim();
          const comuna = typed ? SismosApp.matchComuna(typed) : "";
          if (typed && !comuna) {
            message.textContent = "Elige una comuna de la lista (escribe las primeras letras) o deja el campo vacío.";
            return;
          }
          const token = turnstile ? await turnstile.token() : null;
          let summary;
          try {
            summary = await SismosApp.reports.submit(event, Number(selected.dataset.level), comuna, token);
          } finally {
            if (turnstile) turnstile.reset(); // el token sirve para un solo envio
          }
          if (requestId !== reportRequestId) return;
          message.textContent = !comuna && Number(selected.dataset.level) > 0 ? "¡Gracias! Indica tu comuna y reenvía para verte en el mapa." : "¡Gracias! Tu respuesta quedó registrada.";
          showSummary(summary);
        } catch (err) {
          if (requestId === reportRequestId) message.textContent = err.message;
        }
      });
    }
  };

  const depthLabel = (km) => {
    if (km == null || Number.isNaN(Number(km))) return "-";
    const depth = Number(km);
    return `${_escapeHtmlDetail(String(Math.round(depth * 10) / 10).replace(".", ","))} km`;
  };

  // --- Enlace propio por sismo: ?sismo=<codigo>&d=<dia UTC del archivo> ---
  // Los ids del CSN son URLs largas ("csn:https://.../2026/12/396408.html"): se acortan a "csn-396408".
  // El dia (d) dice en que archivo de data/ buscar, por si el sismo ya salio de la ventana de 7 dias.
  const BASE_TITLE = document.title;
  const eventToken = (event) => {
    const id = String(event.id || "");
    const csn = id.startsWith("csn:") && id.match(/(\d+)\.html$/);
    return csn ? `csn-${csn[1]}` : id;
  };
  const eventShareUrl = (event) => {
    const params = new URLSearchParams({ sismo: eventToken(event), d: String(event.time).slice(0, 10) });
    return `${location.origin}${location.pathname}?${params}`;
  };
  const findEventByToken = async (token, day) => {
    const inMemory = lastAllEvents.find((event) => eventToken(event) === token);
    if (inMemory) return inMemory;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "")) return null;
    const day0 = Date.parse(`${day}T12:00:00Z`);
    const days = [-1, 0, 1].map((n) => new Date(day0 + n * 86400000).toISOString().slice(0, 10));
    for (const d of days) {
      try {
        const response = await fetch(`data/${d}.json`, { cache: "no-store" });
        if (!response.ok) continue;
        const found = (await response.json()).find((event) => eventToken(event) === token);
        if (found) return found;
      } catch (err) {
        /* archivo inexistente: se sigue con el siguiente dia */
      }
    }
    return null;
  };
  const syncUrlToEvent = (event) => {
    try {
      history.replaceState(null, "", event ? eventShareUrl(event) : location.pathname);
    } catch (err) {
      /* algunos contextos (p. ej. file://) no permiten cambiar la URL: no es grave */
    }
    document.title = event ? `M${fmtMag(event.magnitude)} · ${event.place || "Sismo"} — ReportaSismo` : BASE_TITLE;
  };
  const copyShareLink = async (event, button) => {
    const url = eventShareUrl(event);
    const text = `M${fmtMag(event.magnitude)} · ${event.place || "Sismo"}`;
    const flash = (label) => {
      button.textContent = label;
      setTimeout(() => (button.textContent = "Copiar enlace"), 2500);
    };
    // En celulares se abre el menu de compartir del sistema (WhatsApp, etc.); en escritorio se copia.
    if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title: "ReportaSismo", text, url });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      flash("¡Enlace copiado!");
    } catch (err) {
      window.prompt("Copia este enlace:", url);
    }
  };
  detailBody.addEventListener("click", (e) => {
    const button = e.target.closest("[data-share]");
    if (button && currentEvent) copyShareLink(currentEvent, button);
  });
  let currentEvent = null;
  // true mientras el panel muestra el "Ultimo sismo relevante" por defecto (nadie ha elegido uno): en ese
  // modo no se marca el mapa, no se toca la direccion ni se filtran las redes.
  let autoDetail = false;
  let autoEventKey = null;
  const detailTitleEl = document.getElementById("event-detail-title");

  const showEventDetail = (event, opts = {}) => {
    const auto = !!opts.auto;
    autoDetail = auto;
    if (detailTitleEl) detailTitleEl.textContent = auto ? "Último sismo relevante" : "Detalle del evento";
    currentEvent = event;
    if (!auto) {
      syncUrlToEvent(event);
      highlightEvent(event);
    }
    // El panel scrollea por dentro cuando no entra (ver .stack-column .event-detail): al
    // elegir otro sismo vuelve arriba en vez de quedar a la mitad del anterior.
    const detailPanel = document.getElementById("event-detail");
    if (detailPanel) detailPanel.scrollTop = 0;
    const eventDate = new Date(event.time);
    const timeFormat = {
      hour12: false,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    };
    const utcTime = eventDate.toLocaleString("es-CL", { ...timeFormat, timeZone: "UTC" });
    const chileTime = eventDate.toLocaleString("es-CL", { ...timeFormat, timeZone: "America/Santiago" });
    // Los sismos de Chile ya no pasan por USGS (ver auditoria/collect.py) --
    // su catalogo base es el CSN directo, asi que no tiene sentido mostrar
    // un link a USGS que ni se consulto para ellos. Para el resto de la
    // region (fuera de Chile) el catalogo sigue siendo USGS.
    //
    // place/url/csn_informe_url/senapred_url vienen de USGS y del scraping
    // del CSN -- fuentes externas igual que el RSS/redes (ver el mismo
    // escapeo en social-layer.js/live-feed.js), asi que se tratan con el
    // mismo cuidado aunque el riesgo real sea mas bajo (no es texto libre
    // de usuarios, pero tampoco es texto que este codigo controle).
    const fuenteParts =
      event.source === "csn"
        ? []
        : [`<a href="${_escapeAttrDetail(_safeUrlDetail(event.url))}" target="_blank" rel="noopener">USGS</a>`];
    if (event.csn_informe_url) {
      fuenteParts.push(`<a href="${_escapeAttrDetail(_safeUrlDetail(event.csn_informe_url))}" target="_blank" rel="noopener">CSN</a>`);
    }
    if (event.senapred_url) {
      fuenteParts.push(`<a href="${_escapeAttrDetail(_safeUrlDetail(event.senapred_url))}" target="_blank" rel="noopener">SENAPRED</a>`);
    }
    // Sismos de Chile (catalogo CSN): USGS/NEIC tambien los registra y se enlaza como fuente adicional.
    if (event.source === "csn" && event.usgs_url) {
      fuenteParts.push(`<a href="${_escapeAttrDetail(_safeUrlDetail(event.usgs_url))}" target="_blank" rel="noopener">USGS</a>`);
    }
    // GFZ (GEOFON, Alemania) y PTWC (NOAA, boletines de tsunami): fuentes adicionales, aparecen solo
    // cuando ellos tambien registraron el sismo (el PTWC solo emite boletin para los importantes).
    if (event.gfz_url) {
      fuenteParts.push(`<a href="${_escapeAttrDetail(_safeUrlDetail(event.gfz_url))}" target="_blank" rel="noopener">GFZ</a>`);
    }
    // PTWC: solo aparece cuando hay un boletin DE ESTE sismo (el PTWC emite boletin solo de los grandes).
    // Sin boletin no se muestra nada: la portada de tsunami.gov muestra el ultimo mensaje de CUALQUIER
    // sismo del mundo, y enlazarla en sismos sin boletin confundia.
    if (event.ptwc_url) {
      fuenteParts.push(`<a href="${_escapeAttrDetail(_safeUrlDetail(event.ptwc_url))}" target="_blank" rel="noopener">PTWC</a>`);
    }
    const fuenteLinks = fuenteParts.join(" · ");
    detailBody.innerHTML = `
      <div class="detail-hero"><span class="detail-mag">M${_escapeHtmlDetail(fmtMag(event.magnitude))}</span><span class="detail-ago">${_escapeHtmlDetail(relativeFromNow(eventDate))}</span></div>
      <dt>Hora (Chile)</dt><dd>${chileTime}</dd>
      <dt>Hora (UTC)</dt><dd>${utcTime}</dd>
      <dt>Magnitud</dt><dd>${_escapeHtmlDetail(event.magnitude ?? "-")} ${_escapeHtmlDetail(event.mag_type || "")}</dd>
      <dt>Profundidad</dt><dd>${depthLabel(event.depth_km)}</dd>
      <dt>Fuente</dt><dd>${fuenteLinks}</dd>
      <dt>Referencia geográfica</dt><dd>${_escapeHtmlDetail(event.place || "-")}</dd>
      <dt>Compartir</dt><dd><button type="button" class="share-btn" data-share>Copiar enlace</button></dd>
    `;
    detailPlaceholder.classList.add("hidden");

    // El heatmap normal solo tiene los ultimos 7 dias (ver refreshEvents)
    // -- un sismo elegido desde "Sismos por dia" puede ser de cualquier
    // fecha del historial, bastante mas vieja que eso. Sin esto, el
    // detalle se llenaba pero el mapa de calor de ESE sismo (sus
    // intensidades por comuna) nunca aparecia porque sus puntos nunca
    // habian sido cargados. Se arma una capa aparte solo con este evento,
    // independiente de la ventana de 7 dias -- pero solo si hace falta:
    // si el sismo ya esta en la ventana de 7 dias, el heatmap general ya
    // tiene esos mismos puntos pintados, y agregar otra capa encima solo
    // duplicaria la intensidad de esa comuna mientras siga seleccionado.
    if (selectedEventHeatLayer) {
      map.removeLayer(selectedEventHeatLayer);
      selectedEventHeatLayer = null;
    }
    if (!auto && !recentEventKeys.has(event.url)) {
      selectedEventHeatLayer = SismosApp.buildHeatLayer([event]);
      if (selectedEventHeatLayer) {
        selectedEventHeatLayer.addTo(map);
      }
    }

    if (!auto) showTrace(event);
    renderReportBox(event, { auto });
  };

  // Sismo que se muestra por defecto: el mas reciente que el mapa dibuja (reporte de SENAPRED o M5,0+),
  // prefiriendo los de Chile (catalogo CSN) y, si no hay, cualquiera.
  const updateDefaultDetail = () => {
    if (currentEvent && !autoDetail) return; // la persona eligio uno: no se pisa
    // Tampoco se reemplaza el sismo por defecto si ya empezo a llenar el formulario.
    const typing = reportBox.querySelector(".report-choice.is-selected, #report-comuna");
    if (autoDetail && typing && (typing.classList.contains("is-selected") || typing.value)) return;
    const candidates = lastAllEvents.filter(isOnMap).sort((a, b) => new Date(b.time) - new Date(a.time));
    const pick = candidates.find((event) => event.source === "csn") || candidates[0];
    if (!pick || (autoDetail && autoEventKey === pick.url)) return;
    autoEventKey = pick.url;
    showEventDetail(pick, { auto: true });
  };

  const focusEvent = (event) => {
    showEventDetail(event);
    if (event.lat != null && event.lon != null) {
      map.setView([event.lat, event.lon], 7);
    }
  };

  // --- Heatmap de intensidad + marcadores de eventos ---
  let heatLayer = null;
  let markersLayer = null;
  let unverifiedMarkersLayer = null;
  // A pedido: un sismo M5.0+ percibido puede no llegar nunca a tener un
  // reporte formal de intensidad -- antes eso lo dejaba totalmente fuera
  // del mapa, como si no hubiera pasado. 5.0 explicito (no
  // WEEK_CHART_MIN_MAGNITUDE): son dos pedidos distintos, con umbrales
  // que el usuario fijo por separado (4.5 para el resumen semanal, 5.0
  // para esto), aunque hoy coincida el mismo criterio de "sismo grande".
  const UNVERIFIED_MARKER_MIN_MAGNITUDE = 5.0;

  const addHeatLayer = () => {
    if (!heatLayer) return;
    // El contenedor #map recien termina su layout de CSS grid un instante
    // despues de whenReady -- si Leaflet.heat lee el ancho del canvas antes
    // de eso, lee 0 y el canvas queda roto para siempre (no se autocorrige
    // solo). setTimeout (no requestAnimationFrame, que no dispara si la
    // pestana no esta compositando frames) da tiempo a que el layout ya
    // este resuelto. Cada sub-capa (CSN, DYFI) se agrega por separado: si
    // una tira un error, L.LayerGroup no debe cortar el loop y dejar a la
    // otra sin agregar.
    map.invalidateSize();
    setTimeout(() => {
      heatLayer.eachLayer((layer) => {
        try {
          layer.addTo(map);
        } catch (err) {
          console.warn("No se pudo agregar una capa de heatmap", err);
        }
      });
    }, 50);
  };

  const removeHeatLayer = () => {
    if (!heatLayer) return;
    heatLayer.eachLayer((layer) => map.removeLayer(layer));
  };

  // El checkbox #toggle-heatmap se elimino del todo de index.html (ya no
  // existe ni oculto) -- el heatmap general no depende de ningun estado
  // "checked". Antes, si en algun refresco no habia ningun sismo con
  // reporte SENAPRED, el codigo dejaba el checkbox desmarcado para
  // "apagar" el heatmap, pero como nada lo volvia a marcar despues, el
  // mapa de calor general se quedaba apagado para siempre aunque despues
  // sí aparecieran sismos nuevos. Ahora simplemente se muestra cada vez
  // que hay datos, sin ese estado intermedio que nadie puede tocar.

  // --- "Datos actualizados: hace X min" bajo el titulo del mapa ---
  const lastUpdatedRtf = new Intl.RelativeTimeFormat("es-CL", { numeric: "auto" });
  const relativeFromNow = (date) => {
    const diffMin = Math.round((Date.now() - date.getTime()) / 60000);
    if (diffMin < 1) return "hace instantes";
    if (diffMin < 60) return lastUpdatedRtf.format(-diffMin, "minute");
    return lastUpdatedRtf.format(-Math.round(diffMin / 60), "hour");
  };

  const refreshLastUpdated = async () => {
    if (!lastUpdatedEl) return;
    const updated = await SismosApp.loadLastUpdated();
    if (!updated) return;
    const headerEl = document.getElementById("header-updated");
    if (headerEl) {
      const ageMin = (Date.now() - updated.getTime()) / 60000;
      const hhmm = updated.toLocaleTimeString("es-CL", { timeZone: "America/Santiago", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      headerEl.querySelector(".header-updated-text").textContent = `Actualizado ${hhmm}`;
      headerEl.dataset.state = ageMin <= 15 ? "ok" : ageMin <= 60 ? "warn" : "old";
      headerEl.title = `Datos actualizados: ${SismosApp.formatChileDateTime24(updated)} (hora Chile). Verde: al día.`;
      headerEl.classList.remove("hidden");
    }
    lastUpdatedEl.textContent = `Datos actualizados: ${relativeFromNow(updated)} (${SismosApp.formatChileDateTime24(updated)}, hora Chile)`;
  };

  // Trae los eventos, reconstruye heatmap y marcadores. Se llama al iniciar
  // y despues cada REFRESH_INTERVAL_MS -- no toca el zoom/centro del mapa
  // ni el detalle seleccionado, solo los datos.
  // --- Filtros del mapa (magnitud minima y zona) ---
  // Solo afectan lo que se dibuja en el mapa y la lista de "Ultimos sismos"; el resumen semanal
  // cuenta siempre todo. Se recuerdan en este navegador (localStorage).
  const FILTERS_KEY = "reportasismo-filtros";
  const filters = { minMag: 0, region: "all" };
  try {
    const saved = JSON.parse(localStorage.getItem(FILTERS_KEY) || "{}");
    if ([0, 3, 4, 5, 6].includes(Number(saved.minMag))) filters.minMag = Number(saved.minMag);
    if (saved.region === "chile") filters.region = "chile";
  } catch (err) {
    /* sin localStorage o valor invalido: se usan los filtros por defecto */
  }
  // Periodo mostrado (selector "24 h / 7 dias" junto al titulo del mapa): horas hacia atras desde ahora.
  // Los datos cargados ya cubren 7 dias, asi que "24 h" solo oculta lo mas viejo. No se guarda: al abrir
  // el sitio (y F5) siempre parte en 24 h.
  let rangeHours = 24;
  const passesBase = (event) =>
    (event.magnitude ?? 0) >= filters.minMag && (filters.region !== "chile" || event.source === "csn");
  const passesFilters = (event) =>
    passesBase(event) &&
    (rangeHours >= 168 || Date.now() - new Date(event.time).getTime() <= rangeHours * 3600 * 1000);
  // Lo que el mapa y la lista muestran de verdad: igual a passesFilters, salvo cuando el periodo (24 h)
  // no tiene ningun sismo para dibujar -- ahi se muestran los mas recientes con un aviso (ver renderMapLayers).
  let mapVisible = passesFilters;
  let mapFallback = false;
  const MAP_FALLBACK_MAX = 5;

  let lastAllEvents = [];
  let seenQuakeKeys = null; // sismos ya vistos en el mapa; null hasta la primera carga (ahi no se avisa nada)

  const fmtMag = (m) => (m == null || Number.isNaN(Number(m)) ? "?" : Number(m).toFixed(1).replace(".", ","));

  // --- Aviso de sismo nuevo ---
  // Tras la primera carga, cada refresco compara contra lo ya visto: si aparece en el mapa un sismo
  // reciente que no estaba, se muestra un aviso arriba y el punto late un rato. Solo cuentan sismos de las
  // ultimas horas (un reporte de SENAPRED que llega tarde a un sismo viejo no es "nuevo").
  const NEW_QUAKE_MAX_AGE_MS = 3 * 60 * 60 * 1000;
  const NEW_QUAKE_TOAST_MS = 10 * 60 * 1000;
  const NEW_QUAKE_PULSE_MS = 90 * 1000;
  const toastEl = document.getElementById("quake-toast");
  let toastTimer = null;
  const pulseLayers = [];

  const pulseQuake = (event) => {
    if (event.lat == null || event.lon == null) return;
    const layer = L.layerGroup(
      [-360, 0, 360].map((offset) =>
        L.circleMarker([event.lat, event.lon + offset], {
          radius: 16,
          color: "#e74c3c",
          weight: 3,
          fillOpacity: 0,
          interactive: false,
          className: "new-quake-pulse",
        })
      )
    ).addTo(map);
    pulseLayers.push(layer);
    setTimeout(() => map.removeLayer(layer), NEW_QUAKE_PULSE_MS);
  };

  const showNewQuakeToast = (fresh) => {
    if (!toastEl) return;
    const top = fresh.slice().sort((a, b) => (b.magnitude ?? 0) - (a.magnitude ?? 0))[0];
    const extra = fresh.length > 1 ? ` (+${fresh.length - 1} más)` : "";
    toastEl.innerHTML = `<button type="button" class="quake-toast-main"><strong>Sismo nuevo · M${_escapeHtmlDetail(fmtMag(top.magnitude))}</strong> ${_escapeHtmlDetail(top.place || "")}${extra}</button><button type="button" class="quake-toast-close" aria-label="Cerrar aviso">×</button>`;
    toastEl.classList.remove("hidden");
    toastEl.querySelector(".quake-toast-main").addEventListener("click", () => {
      toastEl.classList.add("hidden");
      focusEvent(top);
    });
    toastEl.querySelector(".quake-toast-close").addEventListener("click", () => toastEl.classList.add("hidden"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), NEW_QUAKE_TOAST_MS);
  };

  // Lo que el mapa muestra para un sismo: los que tienen reporte de intensidad, mas los M5,0+ sin reporte.
  const isOnMap = (event) =>
    hasSenapredReport(event) || (event.magnitude ?? 0) >= UNVERIFIED_MARKER_MIN_MAGNITUDE;

  const detectNewQuakes = (allEvents) => {
    const onMap = allEvents.filter((event) => isOnMap(event) && passesFilters(event));
    const keys = new Set(onMap.map((event) => event.url));
    if (seenQuakeKeys) {
      const now = Date.now();
      const fresh = onMap.filter(
        (event) => !seenQuakeKeys.has(event.url) && now - new Date(event.time).getTime() <= NEW_QUAKE_MAX_AGE_MS
      );
      if (fresh.length) {
        fresh.forEach(pulseQuake);
        showNewQuakeToast(fresh);
      }
    }
    // Se acumula (no se reemplaza): si el usuario cambia un filtro y vuelve, no se avisa de lo que ya vio.
    seenQuakeKeys = new Set([...(seenQuakeKeys || []), ...keys]);
  };

  // --- Lista "Ultimos sismos" (desplegable del header) ---
  const recentBody = document.getElementById("recent-table-body");
  const listNote = document.getElementById("list-note");
  const LIST_MAX_ROWS = 60;
  const renderRecentList = () => {
    if (!recentBody) return;
    const rows = lastAllEvents
      .filter((event) => isOnMap(event) && mapVisible(event))
      .sort((a, b) => new Date(b.time) - new Date(a.time));
    listNote.textContent = mapFallback
      ? `Sin sismos en las últimas 24 h. Se muestran los ${rows.length} más recientes.`
      : rows.length
      ? `${rows.length > LIST_MAX_ROWS ? `Los ${LIST_MAX_ROWS} más recientes` : `${rows.length} sismo${rows.length === 1 ? "" : "s"}`} de ${rangeHours >= 168 ? "los últimos 7 días" : "las últimas 24 horas"}, según los filtros del mapa.`
      : "No hay sismos con los filtros elegidos.";
    const shown = rows.slice(0, LIST_MAX_ROWS);
    recentBody.innerHTML = shown
      .map((event, idx) => {
        const when = new Date(event.time).toLocaleString("es-CL", {
          timeZone: "America/Santiago",
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        });
        const unverified = hasSenapredReport(event) ? "" : ' <span class="recent-tag">sin reporte</span>';
        return `<tr data-idx="${idx}"><td>${_escapeHtmlDetail(when)}</td><td>${_escapeHtmlDetail(event.place || "-")}${unverified}</td><td>${_escapeHtmlDetail(fmtMag(event.magnitude))}</td></tr>`;
      })
      .join("");
    recentBody.querySelectorAll("tr[data-idx]").forEach((row) => {
      row.addEventListener("click", () => {
        focusEvent(shown[Number(row.dataset.idx)]);
        closeAllDropdowns();
      });
    });
  };

  // Dibuja en el mapa lo que pasa los filtros. Se llama al refrescar y al cambiar un filtro.
  const mapNoticeEl = document.getElementById("map-notice");
  const renderMapLayers = () => {
    // Mapa nunca vacio: si en el periodo elegido (24 h) no hay nada que dibujar, se muestran los sismos
    // mas recientes (con los demas filtros aplicados) y un aviso.
    mapVisible = passesFilters;
    mapFallback = false;
    if (rangeHours < 168 && !lastAllEvents.some((event) => isOnMap(event) && passesFilters(event))) {
      const latest = lastAllEvents
        .filter((event) => isOnMap(event) && passesBase(event))
        .sort((a, b) => new Date(b.time) - new Date(a.time))
        .slice(0, MAP_FALLBACK_MAX);
      if (latest.length) {
        const keys = new Set(latest.map((event) => event.url));
        mapVisible = (event) => keys.has(event.url);
        mapFallback = true;
      }
    }
    if (mapNoticeEl) {
      mapNoticeEl.textContent = mapFallback ? "Sin sismos en las últimas 24 h · se muestran los más recientes" : "";
      mapNoticeEl.classList.toggle("hidden", !mapFallback);
    }
    const events = lastAllEvents.filter(hasSenapredReport).filter(mapVisible);
    recentEventKeys = new Set(events.map((event) => event.url));

    removeHeatLayer();
    heatLayer = SismosApp.buildHeatLayer(events);
    if (heatLayer) {
      map.whenReady(addHeatLayer);
    }

    if (markersLayer) map.removeLayer(markersLayer);
    markersLayer = SismosApp.addEventMarkers(map, events, showEventDetail);

    // Puntos azules para sismos grandes sin reporte de intensidad -- se
    // sacan de "allEvents" (no de "events", que ya filtro por reporte
    // SENAPRED) y se excluyen los que SI tienen reporte para no dibujar
    // dos marcadores superpuestos sobre el mismo sismo.
    if (unverifiedMarkersLayer) map.removeLayer(unverifiedMarkersLayer);
    const unverifiedBigEvents = lastAllEvents.filter(
      (event) => (event.magnitude ?? 0) >= UNVERIFIED_MARKER_MIN_MAGNITUDE && !hasSenapredReport(event) && mapVisible(event)
    );
    unverifiedMarkersLayer = SismosApp.addUnverifiedMarkers(map, unverifiedBigEvents, showEventDetail);
  };

  const refreshEvents = async () => {
    let allEvents;
    try {
      allEvents = await SismosApp.loadRecentEvents(7);
      const withReport = allEvents.filter(hasSenapredReport).length;
      statusEl.textContent = `${withReport} sismos con reporte de SENAPRED (ultimos 7 dias).`;
    } catch (err) {
      statusEl.textContent = err.message;
      return;
    }

    lastAllEvents = allEvents;
    // A diferencia del resto del dashboard, el resumen semanal no exige
    // reporte SENAPRED ni obedece los filtros -- se le pasan TODOS los
    // eventos de la ventana y el propio renderWeekChart filtra solo por magnitud.
    renderWeekChart(allEvents);
    detectNewQuakes(allEvents);
    renderMapLayers();
    renderRecentList();
    updateDefaultDetail();
  };

  // Caja de filtros dentro del mapa (arriba a la izquierda, bajo los botones de zoom).
  const filterControl = L.control({ position: "topleft" });
  filterControl.onAdd = () => {
    const box = L.DomUtil.create("div", "map-filters leaflet-bar");
    // Compacto: un boton con icono de filtro (del tamano de los de zoom) que despliega las dos listas.
    // Siempre parte cerrado (tambien al recargar con F5) para no tapar el mapa.
    box.innerHTML = `
      <button type="button" class="map-filters-btn" aria-label="Filtros del mapa" title="Filtros del mapa" aria-expanded="false">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M3 5h18l-7 8v6l-4 2v-8L3 5Z"/></svg>
      </button>
      <div class="map-filters-body">
        <label>Mag.
          <select id="filter-mag" aria-label="Magnitud mínima">
            <option value="0">Todas</option>
            <option value="3">3,0+</option>
            <option value="4">4,0+</option>
            <option value="5">5,0+</option>
            <option value="6">6,0+</option>
          </select>
        </label>
        <label>Zona
          <select id="filter-region" aria-label="Zona">
            <option value="all">Mundo</option>
            <option value="chile">Chile</option>
          </select>
        </label>
      </div>`;
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    const toggleBtn = box.querySelector(".map-filters-btn");
    const setOpen = (open) => {
      box.classList.toggle("is-open", open);
      toggleBtn.setAttribute("aria-expanded", String(open));
    };
    setOpen(false);
    toggleBtn.addEventListener("click", () => setOpen(!box.classList.contains("is-open")));
    const magSelect = box.querySelector("#filter-mag");
    const regionSelect = box.querySelector("#filter-region");
    magSelect.value = String(filters.minMag);
    regionSelect.value = filters.region;
    const onChange = () => {
      filters.minMag = Number(magSelect.value);
      filters.region = regionSelect.value;
      try {
        localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
      } catch (err) {
        /* sin localStorage: el filtro vale solo mientras la pagina siga abierta */
      }
      box.classList.toggle("is-filtered", filters.minMag > 0 || filters.region !== "all");
      renderMapLayers();
      renderRecentList();
    };
    magSelect.addEventListener("change", onChange);
    regionSelect.addEventListener("change", onChange);
    box.classList.toggle("is-filtered", filters.minMag > 0 || filters.region !== "all");
    return box;
  };
  filterControl.addTo(map);

  // Selector de periodo (24 h / 7 dias) en el encabezado del mapa.
  document.querySelectorAll(".range-toggle button").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (Number(btn.dataset.range) === rangeHours) return;
      rangeHours = Number(btn.dataset.range);
      // Cada periodo es independiente: al cambiar se suelta el sismo elegido (circulo amarillo, detalle,
      // reportes de "¿Lo sentiste?" y publicaciones asociadas), igual que con "Volver a en vivo".
      if ((currentEvent && !autoDetail) || traceEvent) clearTrace();
      document.querySelectorAll(".range-toggle button").forEach((other) => {
        const active = other === btn;
        other.classList.toggle("is-active", active);
        other.setAttribute("aria-pressed", String(active));
      });
      renderMapLayers();
      renderRecentList();
    });
  });

  // --- Boton "Reporta un sismo" (abajo a la derecha del mapa) ---
  // Abre una lista corta de los sismos mas recientes que admiten respuesta; al elegir uno se muestra
  // su detalle y se baja hasta el formulario "¿Lo sentiste?". Sigue la misma regla del mapa (reporte de SENAPRED o M5,0+), sin los filtros que elija quien
  // visita, y mira los ultimos 7 dias (el plazo para responder).
  const REPORT_PICKER_MAX = 8;
  const reportControl = L.control({ position: "bottomright" });
  reportControl.onAdd = () => {
    const box = L.DomUtil.create("div", "report-cta");
    box.innerHTML = `
      <div class="report-picker hidden" role="dialog" aria-label="Elige el sismo que sentiste">
        <p class="report-picker-title">¿Cuál sismo sentiste?</p>
        <ul></ul>
      </div>
      <button type="button" class="report-cta-btn" aria-expanded="false">
        <span>Reporta un sismo</span>
        <svg viewBox="0 0 48 48" width="22" height="22" aria-hidden="true" focusable="false">
          <circle cx="24" cy="24" r="22" fill="none" stroke="#f2b233" stroke-opacity=".35" stroke-width="1.8"/>
          <circle cx="24" cy="24" r="15" fill="none" stroke="#f2b233" stroke-opacity=".35" stroke-width="1.8"/>
          <path d="M3 24H14L17.5 17L21 31L25 7L29.5 39L33 19L35.5 24H45" fill="none" stroke="#f5b83a" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>`;
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    const picker = box.querySelector(".report-picker");
    const list = picker.querySelector("ul");
    const button = box.querySelector(".report-cta-btn");
    const setOpen = (open) => {
      picker.classList.toggle("hidden", !open);
      button.setAttribute("aria-expanded", String(open));
    };
    const fill = () => {
      const oldest = Date.now() - REPORT_WINDOW_HOURS * 3600 * 1000;
      const recent = lastAllEvents
        .filter((event) => SismosApp.reports.isReportable(event) && isOnMap(event) && new Date(event.time).getTime() >= oldest)
        .sort((a, b) => new Date(b.time) - new Date(a.time))
        .slice(0, REPORT_PICKER_MAX);
      list.innerHTML = recent.length
        ? recent
            .map(
              (event, idx) =>
                `<li><button type="button" data-idx="${idx}"><strong>M${_escapeHtmlDetail(fmtMag(event.magnitude))}</strong> ${_escapeHtmlDetail(event.place || "-")}<small>${_escapeHtmlDetail(SismosApp.formatChileDateTime24(new Date(event.time)))}</small></button></li>`
            )
            .join("")
        : '<li class="report-picker-empty">En los últimos 7 días no hay sismos con reporte de SENAPRED ni de magnitud 5,0 o más.</li>';
      list.querySelectorAll("button[data-idx]").forEach((item) => {
        item.addEventListener("click", () => {
          setOpen(false);
          focusEvent(recent[Number(item.dataset.idx)]);
          reportBox.scrollIntoView({ behavior: "smooth", block: "center" });
        });
      });
    };
    button.addEventListener("click", () => {
      const open = picker.classList.contains("hidden");
      if (open) fill();
      setOpen(open);
    });
    map.on("click", () => setOpen(false));
    return box;
  };
  reportControl.addTo(map);

  // --- Menciones en medios (RSS, no verificado) ---
  let socialLayer = null;
  socialToggle.addEventListener("change", () => {
    if (!socialLayer) return;
    if (socialToggle.checked) {
      socialLayer.addTo(map);
    } else {
      map.removeLayer(socialLayer);
    }
  });

  const refreshSocialFeed = async () => {
    try {
      const mentions = await SismosApp.loadSocialMentions();
      if (!traceEvent) SismosApp.renderSocialFeed(mentions, socialFeedBody);
      if (socialLayer) map.removeLayer(socialLayer);
      socialLayer = SismosApp.buildSocialMapLayer(mentions);
      if (socialLayer && socialToggle.checked) socialLayer.addTo(map);
    } catch (err) {
      socialFeedBody.innerHTML = '<p class="social-feed-empty">No se pudieron cargar las menciones.</p>';
    }
  };

  // --- Redes en vivo (Bluesky + Mastodon, posts con las palabras clave del proyecto) ---
  const refreshLiveFeed = async () => {
    if (traceEvent) return;
    try {
      const mentions = await SismosApp.loadLiveMentions();
      if (traceEvent) return; // se eligio un sismo mientras cargaba
      SismosApp.renderLiveFeed(mentions, liveFeedBody);
    } catch (err) {
      liveFeedBody.innerHTML = '<p class="live-feed-empty">No se pudieron cargar los posts.</p>';
    }
  };

  // --- Trazabilidad: publicaciones y noticias de un sismo elegido ---
  const chileDateTime = (date) => SismosApp.formatChileDateTime24(date);

  const traceBannerHtml = (event, title, summary, notes) => `
    <strong>${title} del sismo M${_escapeHtmlDetail(event.magnitude ?? "?")} · ${_escapeHtmlDetail(event.place || "-")}</strong>
    ${_escapeHtmlDetail(chileDateTime(new Date(event.time)))} (hora Chile) · ${_escapeHtmlDetail(summary)}
    ${notes.map((note) => `<div class="trace-note">${_escapeHtmlDetail(note)}</div>`).join("")}
    <button type="button" data-trace-reset>Volver a en vivo</button>
  `;

  // Aviso cuando el archivo continuo no alcanza a cubrir el sismo (parte el dia
  // que se empezo a guardar). Si el sismo se recupero por busqueda historica
  // (backfill) no se avisa nada, a pedido.
  const traceNotes = (archiveFrom, startMs, total, shown, backfilled) => {
    const notes = [];
    if (archiveFrom && startMs < archiveFrom.getTime() && !backfilled) {
      notes.push(`El archivo parte el ${chileDateTime(archiveFrom)}; este sismo es anterior, por eso puede faltar información.`);
    }
    if (total > shown) notes.push(`Mostrando las primeras ${shown} de ${total}.`);
    return notes;
  };

  const showTrace = async (event) => {
    traceEvent = event;
    const requestId = ++traceRequestId;

    // Solo los sismos chilenos del CSN tienen trazabilidad: el archivo es
    // "solo Chile", asi que para un sismo de otro pais lo unico que caeria en
    // su ventana horaria seria contenido de OTRO sismo chileno (auditoria
    // 24-09-2026: un sismo en Indonesia mostraba 22 posts y 58 noticias de
    // Farellones).
    if (event.source !== "csn") {
      const note = `
        <strong>${_escapeHtmlDetail(event.place || "Sismo")} · M${_escapeHtmlDetail(event.magnitude ?? "?")}</strong>
        <div class="trace-note">Este sismo ocurrió fuera de Chile: las publicaciones y noticias solo se asocian a sismos en Chile.</div>
        <button type="button" data-trace-reset>Volver a en vivo</button>
      `;
      liveTraceBanner.innerHTML = note;
      mediaTraceBanner.innerHTML = note;
      liveTraceBanner.classList.remove("hidden");
      mediaTraceBanner.classList.remove("hidden");
      liveFeedBody.innerHTML = '<p class="live-feed-empty">Sin publicaciones asociadas.</p>';
      socialFeedBody.innerHTML = '<p class="social-feed-empty">Sin noticias asociadas.</p>';
      return;
    }

    const loadingNotes = [];
    liveTraceBanner.innerHTML = traceBannerHtml(event, "Publicaciones", "buscando…", loadingNotes);
    mediaTraceBanner.innerHTML = traceBannerHtml(event, "Noticias", "buscando…", loadingNotes);
    liveTraceBanner.classList.remove("hidden");
    mediaTraceBanner.classList.remove("hidden");
    liveFeedBody.innerHTML = '<p class="live-feed-empty">Buscando publicaciones…</p>';
    socialFeedBody.innerHTML = '<p class="social-feed-empty">Buscando noticias…</p>';

    let trace;
    try {
      trace = await SismosApp.loadEventTrace(event);
    } catch (err) {
      if (requestId !== traceRequestId) return;
      liveFeedBody.innerHTML = '<p class="live-feed-empty">No se pudo cargar el archivo.</p>';
      socialFeedBody.innerHTML = '<p class="social-feed-empty">No se pudo cargar el archivo.</p>';
      return;
    }
    if (requestId !== traceRequestId) return; // se eligio otro sismo (o "volver a en vivo") mientras cargaba

    const { live, media } = trace;
    liveTraceBanner.innerHTML = traceBannerHtml(
      event,
      "Publicaciones",
      `${live.total} publicaci${live.total === 1 ? "ón" : "ones"}`,
      traceNotes(trace.liveFrom, trace.startMs, live.total, live.items.length, trace.liveBackfilled)
    );
    mediaTraceBanner.innerHTML = traceBannerHtml(
      event,
      "Noticias",
      `${media.total} noticia${media.total === 1 ? "" : "s"}`,
      traceNotes(trace.mediaFrom, trace.startMs, media.total, media.items.length, trace.mediaBackfilled)
    );
    SismosApp.renderLiveFeed(live.items, liveFeedBody, {
      emptyMessage: "No hay publicaciones archivadas de Chile para este sismo.",
    });
    SismosApp.renderSocialFeed(media.items, socialFeedBody, {
      emptyMessage: "No hay noticias archivadas para este sismo.",
    });
    liveFeedBody.scrollTop = 0;
    socialFeedBody.scrollTop = 0;
  };

  // Deja el panel "Detalle del evento" como al cargar la pagina (sin sismo elegido): texto de
  // ayuda, sin recuadro "¿Lo sentiste?" y sin lo que marcaba el sismo en el mapa. Antes
  // "Volver a en vivo" solo restablecia las redes y las noticias, y el detalle quedaba pegado.
  const clearEventDetail = () => {
    currentEvent = null;
    autoDetail = false;
    autoEventKey = null;
    if (detailTitleEl) detailTitleEl.textContent = "Detalle del evento";
    syncUrlToEvent(null);
    detailBody.innerHTML = "";
    detailPlaceholder.classList.remove("hidden");
    reportRequestId++; // descarta respuestas del recuadro que sigan en camino
    if (reportTurnstile) {
      reportTurnstile.remove();
      reportTurnstile = null;
    }
    reportBox.classList.add("hidden");
    reportBox.innerHTML = "";
    removeCitizenLayer();
    if (selectionMarker) {
      map.removeLayer(selectionMarker);
      selectionMarker = null;
    }
    if (selectedEventHeatLayer) {
      map.removeLayer(selectedEventHeatLayer);
      selectedEventHeatLayer = null;
    }
    updateDefaultDetail();
  };

  const clearTrace = () => {
    traceEvent = null;
    traceRequestId++;
    liveTraceBanner.classList.add("hidden");
    mediaTraceBanner.classList.add("hidden");
    clearEventDetail();
    refreshLiveFeed();
    refreshSocialFeed();
  };

  [liveTraceBanner, mediaTraceBanner].forEach((banner) =>
    banner.addEventListener("click", (e) => {
      if (e.target.matches("[data-trace-reset]")) clearTrace();
    })
  );

  // --- Desplegable de busqueda ("Sismos por dia", la lupa del header) ---
  // Tres desplegables del header (ayuda, ultimos sismos, busqueda por fecha): se abre uno a la vez.
  const dropdowns = [
    { toggle: document.getElementById("help-toggle"), panel: document.getElementById("help-panel") },
    { toggle: document.getElementById("list-toggle"), panel: document.getElementById("list-panel") },
    { toggle: searchToggle, panel: searchPanel },
  ];

  const closeAllDropdowns = () => {
    dropdowns.forEach(({ toggle, panel }) => {
      panel.classList.add("hidden");
      toggle.classList.remove("is-active");
    });
  };
  const closeSearchPanel = closeAllDropdowns;

  dropdowns.forEach(({ toggle, panel }) => {
    toggle.addEventListener("click", () => {
      const willOpen = panel.classList.contains("hidden");
      closeAllDropdowns();
      panel.classList.toggle("hidden", !willOpen);
      toggle.classList.toggle("is-active", willOpen);
    });
  });

  // Cerrar al clickear afuera o con Escape -- son los dos gestos
  // esperados para un desplegable como este, sin eso quedaria abierto
  // hasta que alguien vuelva a clickear el boton a proposito.
  document.addEventListener("click", (e) => {
    if (dropdowns.every(({ panel }) => panel.classList.contains("hidden"))) return;
    if (dropdowns.some(({ toggle, panel }) => panel.contains(e.target) || toggle.contains(e.target))) return;
    closeAllDropdowns();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAllDropdowns();
  });

  // --- Tabla "Sismos por dia" ---
  const renderDayTable = async (dateStr) => {
    dayTableBody.innerHTML = '<tr><td colspan="3">Cargando...</td></tr>';
    const dayEvents = (await SismosApp.loadDay(dateStr)).filter(hasSenapredReport);
    if (dayEvents.length === 0) {
      dayTableBody.innerHTML = '<tr><td colspan="3">Sin sismos con reporte de SENAPRED ese dia.</td></tr>';
      return;
    }
    dayTableBody.innerHTML = dayEvents
      .slice()
      .reverse()
      .map((event, idx) => {
        const hora = new Date(event.time).toLocaleTimeString("es-CL", {
          timeZone: "America/Santiago",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23", // 24 horas, sin a. m./p. m. (medianoche = 00:05, no 24:05)
        });
        return `<tr data-idx="${idx}"><td>${hora}</td><td>${event.place || "-"}</td><td>${event.magnitude ?? "-"}</td></tr>`;
      })
      .join("");

    dayTableBody.querySelectorAll("tr[data-idx]").forEach((row) => {
      row.addEventListener("click", () => {
        const event = dayEvents.slice().reverse()[Number(row.dataset.idx)];
        focusEvent(event);
        closeSearchPanel();
      });
    });
  };

  dayPicker.addEventListener("change", () => {
    if (dayPicker.value) renderDayTable(dayPicker.value);
  });

  // Solo re-renderiza la tabla si la persona esta viendo el dia mas
  // reciente -- si esta mirando un dia pasado (que ya no cambia), no la
  // interrumpe ni la saca de ahi cada vez que corre el refresco.
  const refreshDayTable = async () => {
    try {
      const range = await SismosApp.loadAvailableDateRange();
      if (!range) {
        dayTableBody.innerHTML = '<tr><td colspan="3">Todavia no hay datos.</td></tr>';
        return;
      }
      const wasOnLatest = !dayPicker.value || dayPicker.value === dayPicker.max;
      dayPicker.min = range.min;
      dayPicker.max = range.max;
      if (wasOnLatest) {
        dayPicker.value = range.max;
        await renderDayTable(range.max);
      }
    } catch (err) {
      dayTableBody.innerHTML = '<tr><td colspan="3">No se pudo cargar el listado.</td></tr>';
    }
  };

  await Promise.all([refreshEvents(), refreshSocialFeed(), refreshLiveFeed(), refreshDayTable(), refreshLastUpdated()]);

  // Enlace compartido (?sismo=...): abre la pagina con ese sismo elegido. Se espera un poco para que el
  // encuadre inicial del mapa (map.js) termine antes de acercarse al sismo.
  const sharedParams = new URLSearchParams(location.search);
  // Con F5 / recargar no se acerca al sismo: la persona espera volver al encuadre original del mapa. El enlace
  // solo se respeta al abrirlo de cero (pegado, desde WhatsApp, etc.), y al recargar se limpia de la direccion.
  const navEntry = performance.getEntriesByType("navigation")[0];
  const isReload = navEntry && navEntry.type === "reload";
  const sharedToken = isReload ? null : sharedParams.get("sismo");
  if (isReload && sharedParams.has("sismo")) syncUrlToEvent(null);
  if (sharedToken) {
    const sharedEvent = await findEventByToken(sharedToken, sharedParams.get("d"));
    if (sharedEvent) {
      setTimeout(() => focusEvent(sharedEvent), 400);
    } else {
      syncUrlToEvent(null);
      statusEl.textContent = "No se encontró el sismo del enlace (puede ser muy antiguo).";
    }
  }

  setInterval(() => {
    refreshEvents();
    refreshSocialFeed();
    refreshLiveFeed();
    refreshDayTable();
    refreshLastUpdated();
  }, REFRESH_INTERVAL_MS);
})();
