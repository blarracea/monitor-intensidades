/* Cloudflare Web Analytics (estadisticas de visitas sin cookies, ver privacidad.html).
 * Solo se carga en el dominio real: en pruebas locales (localhost) o en otras direcciones no se
 * carga, para no ensuciar las estadisticas ni llenar la consola de errores de CORS. */
(function () {
  var host = location.hostname;
  if (host !== "reportasismo.cl" && host !== "www.reportasismo.cl") return;
  var s = document.createElement("script");
  s.defer = true;
  s.src = "https://static.cloudflareinsights.com/beacon.min.js";
  s.setAttribute("data-cf-beacon", '{"token": "482ec21fcbf045db9436b45b17c59d53"}');
  document.head.appendChild(s);
})();
