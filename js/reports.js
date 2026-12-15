/*
 * Cliente de "¿Lo sentiste?": enviar la respuesta de una persona y leer el
 * resumen de un sismo. Dos modos segun js/config.js:
 *  - reportsApi con URL: habla con el Worker (reports-worker/), que es la
 *    version real, compartida entre todas las personas.
 *  - reportsApi vacio: MODO DEMOSTRACION, todo queda en localStorage de este
 *    navegador (nadie mas lo ve). Sirve para probar la experiencia sin servidor.
 */
window.SismosApp = window.SismosApp || {};

SismosApp.LEVELS = [
  { value: 0, label: "No lo sentí" },
  { value: 1, label: "Muy leve" },
  { value: 2, label: "Leve" },
  { value: 3, label: "Moderado" },
  { value: 4, label: "Fuerte" },
  { value: 5, label: "Muy fuerte o con daños" },
];

// Equivalencia de cada nivel con la escala de Mercalli (I a XII, la misma de la barra de colores
// del mapa): cada categoria abarca un tramo de numeros romanos y su color es el promedio del tramo.
// 'No lo senti' (0) no tiene color: cuenta como respuesta, pero no entra al promedio. Es una
// aproximacion (la gente suele sobrestimar), por eso estas zonas llevan borde punteado en el mapa.
SismosApp.LEVEL_MERCALLI = { 1: [2, 3], 2: [4, 5], 3: [6, 7], 4: [8, 9], 5: [10, 12] };

SismosApp.ROMANS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

// Intensidad promedio (0-12) de una comuna a partir de su conteo por nivel; null si nadie la sintio.
SismosApp.comunaMercalli = (byLevel) => {
  let sum = 0;
  let n = 0;
  for (const [level, [lo, hi]] of Object.entries(SismosApp.LEVEL_MERCALLI)) {
    const count = Number((byLevel || {})[level] || 0);
    sum += count * ((lo + hi) / 2);
    n += count;
  }
  return n ? { value: sum / n, n } : null;
};

// Comunas para el campo opcional: todas las de js/comunas-coords.js (la misma lista que acepta el
// servidor). El campo de la pagina es un buscador: se escribe y se elige de la lista.
SismosApp.COMUNAS = Object.keys(SismosApp.COMUNA_COORDS || {}).sort((x, y) => x.localeCompare(y, 'es'));

const _plain = (text) => String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

// Nombre oficial de la comuna que escribio la persona (sin importar mayusculas ni tildes), o null.
SismosApp.matchComuna = (text) => {
  const wanted = _plain(text);
  return SismosApp.COMUNAS.find((c) => _plain(c) === wanted) || null;
};

// Comunas que calzan con lo escrito, para la lista de sugerencias del buscador (ver
// js/app.js) -- primero las que EMPIEZAN con el texto, despues las que lo contienen en
// cualquier parte (ej. "erena" encuentra "La Serena"), sin importar mayusculas ni tildes.
SismosApp.filterComunas = (text, limit = 8) => {
  const wanted = _plain(text);
  if (!wanted) return [];
  const starts = [];
  const contains = [];
  for (const c of SismosApp.COMUNAS) {
    const plain = _plain(c);
    if (plain.startsWith(wanted)) starts.push(c);
    else if (plain.includes(wanted)) contains.push(c);
  }
  return [...starts, ...contains].slice(0, limit);
};

SismosApp.reports = (function () {
  const DEMO_KEY = "sismos_demo_reports_v1"; // { [event_id]: {intensity, comuna} }
  const MY_KEY = "sismos_my_reports_v1"; // lo que ESTE navegador ya respondio (modo real)

  const apiUrl = () => ((window.SISMOS_CONFIG || {}).reportsApi || "").replace(/\/$/, "");
  const isDemo = () => !apiUrl();

  const readJson = (key) => {
    try {
      return JSON.parse(localStorage.getItem(key) || "{}");
    } catch (err) {
      return {};
    }
  };
  const writeJson = (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* sin almacenamiento (modo privado): la respuesta igual se envia/muestra */
    }
  };

  const emptySummary = (eventId) => ({
    event_id: eventId,
    total: 0,
    felt: 0,
    not_felt: 0,
    by_level: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    comunas: [],
    top_comunas: [],
  });

  // En demo el "resumen" es solo la respuesta de esta persona (no hay nadie mas).
  // "comunas" (con el desglose por nivel) es lo que SismosApp.buildCitizenLayer usa para
  // pintar el circulo de la comuna en el mapa -- mismo campo que el servidor real (ver
  // summarize() en reports-worker/src/index.js), para que el modo demostracion tambien
  // la muestre.
  const demoSummary = (eventId) => {
    const mine = readJson(DEMO_KEY)[eventId];
    const summary = emptySummary(eventId);
    if (mine) {
      summary.total = 1;
      summary.by_level[mine.intensity] = 1;
      if (mine.intensity > 0) {
        summary.felt = 1;
        if (mine.comuna) {
          const by_level = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
          by_level[mine.intensity] = 1;
          summary.comunas = [{ comuna: mine.comuna, n: 1, by_level }];
          summary.top_comunas = [{ comuna: mine.comuna, n: 1 }];
        }
      } else {
        summary.not_felt = 1;
      }
    }
    return summary;
  };

  // Turnstile (anti-robots de Cloudflare): se carga solo cuando hace falta y en modo
  // "interaction-only", asi casi nadie ve un desafio. Cada token sirve para UN envio.
  const siteKey = () => (window.SISMOS_CONFIG || {}).turnstileSiteKey || "";
  let turnstileScript = null;
  const loadTurnstile = () => {
    if (!turnstileScript) {
      turnstileScript = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.onload = () => resolve(window.turnstile);
        script.onerror = () => {
          turnstileScript = null;
          reject(new Error("No se pudo cargar la verificación anti-robots"));
        };
        document.head.appendChild(script);
      });
    }
    return turnstileScript;
  };

  // Sismos en los que se puede responder: los de Chile (CSN) y los de Peru y Argentina,
  // que vienen de USGS y llevan el pais al final de la referencia ("42 km SW of Tacna,
  // Peru"). Es solo para mostrar el recuadro: el servidor aplica la misma regla sobre
  // sus propios datos. Bolivia tambien limita con Chile; para sumarla, agregarla aca y
  // en NEIGHBOR_COUNTRY_PATTERN del servidor.
  const NEIGHBOR_COUNTRY_PATTERN = /\b(Peru|Perú|Argentina)\b/i;
  const isReportable = (event) =>
    event.source === "csn" || (event.source === "usgs" && NEIGHBOR_COUNTRY_PATTERN.test(String(event.place || "")));

  return {
    isDemo,
    isReportable,

    // Pone el widget anti-robots en `container`. Devuelve null si no hace falta (demo o
    // sin clave), o { token(), reset(), remove() }.
    // Con { lazy: true } el widget (y la descarga del script de Cloudflare) se pospone hasta activate()
    // o hasta pedir el token: asi un recuadro que se muestra solo, sin que nadie lo toque, no carga nada.
    mountTurnstile(container, opts = {}) {
      if (isDemo() || !siteKey()) return null;
      let token = "";
      let widgetId = null;
      let waiters = [];
      const settle = (fn) => waiters.splice(0).forEach(fn);
      let ready = null;
      const start = () => {
        if (ready) return ready;
        ready = loadTurnstile().then((turnstile) => {
        widgetId = turnstile.render(container, {
          sitekey: siteKey(),
          appearance: "interaction-only",
          callback: (value) => {
            token = value;
            settle((w) => w.resolve(value));
          },
          "expired-callback": () => {
            token = "";
          },
          "error-callback": () => settle((w) => w.reject(new Error("La verificación anti-robots falló. Recarga la página."))),
        });
        });
        return ready;
      };
      if (!opts.lazy) start();
      return {
        activate: start,
        async token() {
          await start();
          if (token) return token;
          return new Promise((resolve, reject) => {
            waiters.push({ resolve, reject });
            setTimeout(() => reject(new Error("La verificación tarda demasiado. Intenta de nuevo.")), 20000);
          });
        },
        reset() {
          token = "";
          if (widgetId !== null && window.turnstile) window.turnstile.reset(widgetId);
        },
        remove() {
          if (!ready) return;
          ready.then(() => {
            if (widgetId !== null && window.turnstile) window.turnstile.remove(widgetId);
          }).catch(() => {});
        },
      };
    },

    // Lo que esta persona ya respondio para este sismo (o null).
    myAnswer(eventId) {
      const store = readJson(isDemo() ? DEMO_KEY : MY_KEY);
      return store[eventId] || null;
    },

    async summary(eventId) {
      if (isDemo()) return demoSummary(eventId);
      const response = await fetch(`${apiUrl()}/reports?event_id=${encodeURIComponent(eventId)}`);
      if (!response.ok) throw new Error("No se pudo leer el resumen");
      return response.json();
    },

    async submit(event, intensity, comuna, turnstileToken) {
      const key = isDemo() ? DEMO_KEY : MY_KEY;
      let summary;
      if (isDemo()) {
        const store = readJson(DEMO_KEY);
        store[event.id] = { intensity, comuna: comuna || null };
        writeJson(DEMO_KEY, store);
        summary = demoSummary(event.id);
      } else {
        const response = await fetch(`${apiUrl()}/reports`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event_id: event.id,
            event_day: event.time.slice(0, 10),
            intensity,
            comuna: comuna || null,
            turnstile_token: turnstileToken || null,
          }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "No se pudo enviar tu respuesta");
        summary = data;
        const mine = readJson(key);
        mine[event.id] = { intensity, comuna: comuna || null };
        writeJson(key, mine);
      }
      return summary;
    },
  };
})();
