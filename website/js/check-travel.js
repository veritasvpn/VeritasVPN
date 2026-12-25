// Travel and country VPN readiness guide (zero-cost features plan, item 14).
// Interactive checklist: the visitor picks a scenario and a device and gets a setup card.
// Progress is kept only in this browser (localStorage). Nothing is sent anywhere.

export const SCENARIOS = ["wifi", "blocked", "banking", "streaming"];
export const DEVICES = ["android", "windows", "linux", "iphone"];

const STEPS = {
  en: {
    update: { text: "Update your device and the VPN app before you leave.", detail: "Security fixes close holes that public networks can use." },
    install: { text: "Install VeritasVPN and sign in while you are still on a trusted network.", detail: "Download links and install guides are on the downloads page.", link: ["/downloads", "Downloads"] },
    alwayson: { text: "On Android, turn on Always-on VPN and \"Block connections without VPN\" (lockdown).", detail: "Lockdown stops traffic if the tunnel drops, which works as a kill switch." },
    killswitch: { text: "Make sure the kill switch is on, so traffic stops if the tunnel drops." },
    shield: { text: "Turn on Veritas Shield so ads, trackers, malware and phishing domains are blocked by DNS.", link: ["/learn/what-is-veritas-shield", "What is Veritas Shield?"] },
    connect: { text: "Connect the VPN before you join hotel, airport or café Wi-Fi, and before you open the captive portal sign-in if you can." },
    autoconnect: { text: "Turn off automatic joining of open Wi-Fi networks, and forget networks you no longer use." },
    captive: { text: "If a captive portal will not load with the VPN on, sign in to the portal first, then connect the VPN right away." },
    stealth: { text: "If the network blocks VPN traffic (UDP), switch to Stealth mode, which uses TCP port 443.", detail: "Android Auto mode suggests Stealth when it detects a blocked network. It does not switch by itself, so confirm the suggestion or change it in settings.", link: ["/learn/what-is-wireguard", "What is WireGuard?"] },
    leaktest: { text: "Run the VPN leak test while connected to confirm your address, DNS, WebRTC and IPv6 all go through the tunnel.", link: ["/check/vpn", "VPN leak test"] },
    wifitest: { text: "See what this Wi-Fi can read from your connection.", link: ["/check/wifi", "Wi-Fi check"] },
    https: { text: "Check that sites use HTTPS, and do not click through certificate warnings on public networks." },
    bank: { text: "Use your bank's official app or type the address yourself. Avoid banking links from email or messages." },
    banknotify: { text: "Tell your bank you are travelling if it asks, and keep two-factor sign-in turned on." },
    bankwifi: { text: "Prefer mobile data over public Wi-Fi for banking when you can." },
    stream: { text: "Streaming services may limit libraries by the country of the address they see. Check the service's own terms before travelling." },
    streamtest: { text: "Check which public address and country sites see for this connection.", link: ["/check/ip", "IP check"] },
    photos: { text: "Remove location metadata from photos before you share them.", link: ["/check/strip-photo-metadata", "Photo metadata remover"] },
    links: { text: "Clean tracking parameters from links before you share them.", link: ["/check/clean-link", "Tracking link cleaner"] },
    passwords: { text: "Use a unique password for travel accounts and Wi-Fi logins.", link: ["/check/password-generator", "Password generator"] },
    iphone: { text: "VeritasVPN for iPhone and macOS is not available yet. Use the VPN app you trust on those devices, and follow the same checks." },
    learnwifi: { text: "Read why public Wi-Fi needs care.", link: ["/learn/is-public-wifi-safe", "Is public Wi-Fi safe?"] },
  },
  es: {
    update: { text: "Actualiza tu dispositivo y la app de VPN antes de salir.", detail: "Las correcciones de seguridad cierran huecos que pueden aprovechar las redes públicas." },
    install: { text: "Instala VeritasVPN e inicia sesión mientras sigues en una red de confianza.", detail: "Los enlaces de descarga y las guías de instalación están en la página de descargas.", link: ["/es/downloads", "Descargas"] },
    alwayson: { text: "En Android, activa la VPN siempre activa y \"Bloquear conexiones sin VPN\" (bloqueo).", detail: "El bloqueo detiene el tráfico si el túnel se cae, y así funciona como kill switch." },
    killswitch: { text: "Comprueba que el kill switch esté activado, para que el tráfico se detenga si el túnel se cae." },
    shield: { text: "Activa Veritas Shield para que el DNS bloquee anuncios, rastreadores, malware y dominios de phishing.", link: ["/es/learn/que-es-veritas-shield", "¿Qué es Veritas Shield?"] },
    connect: { text: "Conecta la VPN antes de unirte al Wi-Fi del hotel, aeropuerto o café y, si puedes, antes de abrir el inicio de sesión del portal cautivo." },
    autoconnect: { text: "Desactiva la conexión automática a redes Wi-Fi abiertas y olvida las redes que ya no uses." },
    captive: { text: "Si un portal cautivo no carga con la VPN activada, inicia sesión primero en el portal y conecta la VPN enseguida." },
    stealth: { text: "Si la red bloquea el tráfico VPN (UDP), cambia al modo Stealth, que usa el puerto TCP 443.", detail: "El modo Auto de Android sugiere Stealth cuando detecta una red bloqueada. No cambia por sí solo, así que confirma la sugerencia o cámbialo en los ajustes.", link: ["/es/learn/que-es-wireguard", "¿Qué es WireGuard?"] },
    leaktest: { text: "Ejecuta la prueba de fugas de VPN mientras estás conectado para confirmar que tu dirección, DNS, WebRTC e IPv6 pasan por el túnel.", link: ["/es/check/vpn", "Prueba de fugas de VPN"] },
    wifitest: { text: "Mira qué puede leer este Wi-Fi de tu conexión.", link: ["/es/check/wifi", "Prueba de Wi-Fi"] },
    https: { text: "Comprueba que los sitios usen HTTPS y no aceptes avisos de certificado en redes públicas." },
    bank: { text: "Usa la app oficial de tu banco o escribe la dirección tú mismo. Evita los enlaces bancarios que llegan por correo o mensajes." },
    banknotify: { text: "Avisa a tu banco de que vas a viajar si te lo pide y mantén activada la verificación en dos pasos." },
    bankwifi: { text: "Cuando puedas, usa datos móviles en lugar del Wi-Fi público para operar con tu banco." },
    stream: { text: "Los servicios de streaming pueden limitar el catálogo según el país de la dirección que ven. Revisa las condiciones del servicio antes de viajar." },
    streamtest: { text: "Comprueba qué dirección pública y qué país ven los sitios para esta conexión.", link: ["/es/check/ip", "Prueba de IP"] },
    photos: { text: "Quita los metadatos de ubicación de tus fotos antes de compartirlas.", link: ["/es/check/quitar-metadatos-fotos", "Quitar metadatos de fotos"] },
    links: { text: "Limpia los parámetros de seguimiento de los enlaces antes de compartirlos.", link: ["/es/check/limpiar-enlace", "Limpiador de enlaces"] },
    passwords: { text: "Usa una contraseña única para las cuentas de viaje y los accesos Wi-Fi.", link: ["/es/check/generador-contrasenas", "Generador de contraseñas"] },
    iphone: { text: "VeritasVPN para iPhone y macOS todavía no está disponible. Usa en esos dispositivos la app de VPN en la que confíes y sigue las mismas comprobaciones." },
    learnwifi: { text: "Lee por qué hay que tener cuidado con el Wi-Fi público.", link: ["/es/learn/es-seguro-el-wifi-publico", "¿Es seguro el Wi-Fi público?"] },
  },
};

const BASE = ["update", "install"];
const BY_SCENARIO = {
  wifi: ["connect", "autoconnect", "captive", "shield", "wifitest", "https", "leaktest", "learnwifi", "photos"],
  blocked: ["stealth", "connect", "leaktest", "shield", "captive"],
  banking: ["bankwifi", "connect", "bank", "banknotify", "https", "leaktest", "passwords"],
  streaming: ["connect", "stream", "streamtest", "leaktest", "links"],
};

/** Ordered step ids for a scenario and device. */
export function stepsFor(scenario, device) {
  const s = SCENARIOS.includes(scenario) ? scenario : "wifi";
  const d = DEVICES.includes(device) ? device : "android";
  const ids = [...BASE];
  if (d === "android") ids.push("alwayson");
  else if (d === "iphone") ids.push("iphone");
  else ids.push("killswitch");
  for (const id of BY_SCENARIO[s]) if (!ids.includes(id)) ids.push(id);
  if (d === "iphone") return ids.filter((id) => id !== "install");
  return ids;
}

export function stepText(id, lang = "en") {
  return (STEPS[lang] || STEPS.en)[id] || null;
}

// General country notes. Each note is general guidance; none claims that a country blocks VPNs.
export const COUNTRIES = {
  en: [
    ["py", "Paraguay", "VeritasVPN servers are in Paraguay. Hotel and airport Wi-Fi is shared, so connect the VPN before you browse."],
    ["ar", "Argentina", "Public Wi-Fi in airports, buses and cafés is shared. Use the VPN on those networks and check for leaks after connecting."],
    ["br", "Brazil", "Public Wi-Fi is common in airports and hotels. Connect the VPN first and keep the kill switch on."],
    ["cl", "Chile", "Treat hotel and café Wi-Fi as shared networks. Connect the VPN before signing in to accounts."],
    ["co", "Colombia", "On shared Wi-Fi, connect the VPN before you browse and avoid banking on open networks."],
    ["mx", "Mexico", "Airport and hotel networks often use captive portals. Sign in to the portal, then connect the VPN."],
    ["uy", "Uruguay", "Shared Wi-Fi in hotels and cafés deserves the same care as anywhere else: VPN on, leak test after connecting."],
    ["es", "Spain", "Free Wi-Fi is common in hotels, airports and trains. Connect the VPN before you use it."],
    ["us", "United States", "Hotel, airport and conference Wi-Fi is shared. Connect the VPN first and check for leaks."],
    ["eu", "Other countries", "Rules and network practices differ by country. Check local rules before you travel, and test your connection with the VPN leak test."],
  ],
  es: [
    ["py", "Paraguay", "Los servidores de VeritasVPN están en Paraguay. El Wi-Fi de hoteles y aeropuertos es compartido, así que conecta la VPN antes de navegar."],
    ["ar", "Argentina", "El Wi-Fi público de aeropuertos, autobuses y cafés es compartido. Usa la VPN en esas redes y comprueba si hay fugas después de conectarte."],
    ["br", "Brasil", "El Wi-Fi público es común en aeropuertos y hoteles. Conecta primero la VPN y mantén activado el kill switch."],
    ["cl", "Chile", "Trata el Wi-Fi de hoteles y cafés como una red compartida. Conecta la VPN antes de iniciar sesión en tus cuentas."],
    ["co", "Colombia", "En redes Wi-Fi compartidas, conecta la VPN antes de navegar y evita operar con tu banco en redes abiertas."],
    ["mx", "México", "Las redes de aeropuertos y hoteles suelen usar portales cautivos. Inicia sesión en el portal y después conecta la VPN."],
    ["uy", "Uruguay", "El Wi-Fi compartido de hoteles y cafés merece el mismo cuidado que en cualquier lugar: VPN activada y prueba de fugas al conectarte."],
    ["es", "España", "El Wi-Fi gratuito es común en hoteles, aeropuertos y trenes. Conecta la VPN antes de usarlo."],
    ["us", "Estados Unidos", "El Wi-Fi de hoteles, aeropuertos y conferencias es compartido. Conecta primero la VPN y comprueba si hay fugas."],
    ["eu", "Otros países", "Las normas y las prácticas de red cambian según el país. Revisa las normas locales antes de viajar y comprueba tu conexión con la prueba de fugas de VPN."],
  ],
};

export function countryNote(code, lang = "en") {
  const list = COUNTRIES[lang] || COUNTRIES.en;
  return (list.find((c) => c[0] === code) || list[list.length - 1])[2];
}

export const STORAGE_KEY = "veritas-travel-checklist";

export function progressOf(done, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(1, done / total));
}

// ---------- Page wiring ----------

const COPY = {
  en: { progress: (d, n) => d + " of " + n + " steps done", reset: "Checklist reset." },
  es: { progress: (d, n) => d + " de " + n + " pasos completados", reset: "Lista reiniciada." },
};

function loadDone() {
  try { return new Set(JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]")); } catch { return new Set(); }
}
function saveDone(set) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...set])); } catch { /* storage may be unavailable */ }
}

function initPage() {
  const root = document.querySelector("[data-travel-tool]");
  if (!root) return;
  const lang = document.documentElement.lang === "es" ? "es" : "en";
  const t = COPY[lang];
  const list = root.querySelector("#ptSteps");
  const progress = root.querySelector("#ptProgress");
  const bar = root.querySelector("#ptBar");
  const country = document.querySelector("#ptCountry");
  const note = document.querySelector("#ptCountryNote");
  let done = loadDone();

  const picked = (name, fallback) => {
    const el = root.querySelector("input[name='" + name + "']:checked");
    return el ? el.value : fallback;
  };

  function render() {
    const scenario = picked("ptScenario", "wifi");
    const device = picked("ptDevice", "android");
    const ids = stepsFor(scenario, device);
    list.replaceChildren();
    let count = 0;
    ids.forEach((id, i) => {
      const step = stepText(id, lang);
      if (!step) return;
      const key = scenario + ":" + device + ":" + id;
      const li = document.createElement("li");
      li.className = "pt-step";
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = done.has(key);
      if (box.checked) { count++; li.classList.add("is-done"); }
      box.addEventListener("change", () => {
        if (box.checked) done.add(key); else done.delete(key);
        saveDone(done);
        li.classList.toggle("is-done", box.checked);
        updateProgress(ids.length);
      });
      const body = document.createElement("span");
      body.className = "pt-step-body";
      const text = document.createElement("span");
      text.className = "pt-step-text";
      text.textContent = step.text;
      body.append(text);
      if (step.detail) {
        const d = document.createElement("span");
        d.className = "pt-step-detail";
        d.textContent = step.detail;
        body.append(d);
      }
      if (step.link) {
        const a = document.createElement("a");
        a.href = step.link[0];
        a.textContent = step.link[1];
        a.className = "pt-step-link";
        body.append(a);
      }
      label.append(box, body);
      li.append(label);
      li.dataset.step = id;
      list.append(li);
    });
    root.dataset.scenario = scenario;
    root.dataset.device = device;
    updateProgress(ids.length, count);
  }

  function updateProgress(total, known) {
    const count = typeof known === "number" ? known : list.querySelectorAll("input:checked").length;
    progress.textContent = t.progress(count, total);
    bar.max = total || 1;
    bar.value = count;
  }

  root.querySelectorAll("input[name='ptScenario'], input[name='ptDevice']").forEach((el) => el.addEventListener("change", render));
  const reset = root.querySelector("#ptReset");
  if (reset) reset.addEventListener("click", () => {
    done = new Set();
    saveDone(done);
    render();
    progress.textContent = t.reset;
  });
  if (country && note) {
    const show = () => { note.textContent = countryNote(country.value, lang); };
    country.addEventListener("change", show);
    show();
  }
  render();
}

if (typeof document !== "undefined") initPage();
