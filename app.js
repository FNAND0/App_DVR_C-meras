const STORAGE_KEYS = {
  cameras: "frigate-demo-cameras-v1",
  settings: "frigate-demo-settings-v1"
};

const initialCameras = [
  { id: "front-door", name: "Entrada principal", location: "Frente • 1080p", url: "", scene: "scene-entry" },
  { id: "sidewalk", name: "Acesso lateral", location: "Corredor • 1080p", url: "", scene: "scene-sidewalk" },
  { id: "garage", name: "Garagem", location: "Garagem • 2K", url: "", scene: "scene-garage" },
  { id: "backyard", name: "Quintal", location: "Fundos • 1080p", url: "", scene: "scene-backyard" }
];

const eventSeeds = [
  { cameraId: "front-door", object: "Pessoa", detail: "Pessoa detectada na entrada principal", ago: 4, confidence: "98%" },
  { cameraId: "garage", object: "Carro", detail: "Veículo detectado na garagem", ago: 18, confidence: "96%" },
  { cameraId: "sidewalk", object: "Pessoa", detail: "Movimento detectado no acesso lateral", ago: 42, confidence: "94%" },
  { cameraId: "backyard", object: "Animal", detail: "Animal detectado no quintal", ago: 76, confidence: "91%" },
  { cameraId: "front-door", object: "Pessoa", detail: "Pessoa passou pela entrada", ago: 132, confidence: "97%" }
];

const sceneNames = ["scene-entry", "scene-sidewalk", "scene-garage", "scene-backyard"];
const objectFilters = ["Todos os objetos", "Pessoa", "Carro", "Animal"];
let cameras = loadCollection(STORAGE_KEYS.cameras, initialCameras);
let settings = loadSettings();
let profile = { name: settings.profileName };
let activeView = "live";
let currentEvents = makeEvents();
let toastTimer;
let editingCameraId = null;

const content = document.querySelector("#appContent");
const modal = document.querySelector("#cameraModal");
const cameraForm = document.querySelector("#cameraForm");
const formError = document.querySelector("#cameraFormError");
const eventCount = document.querySelector("#eventNavCount");

function loadCollection(key, fallback) {
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return fallback.map((item) => ({ ...item }));
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return fallback.map((item) => ({ ...item }));
    return parsed.filter((item) =>
      item && typeof item.id === "string" &&
      typeof item.name === "string" &&
      typeof item.url === "string"
    );
  } catch (error) {
    console.warn(`Não foi possível carregar ${key} do armazenamento local.`, error);
    return fallback.map((item) => ({ ...item }));
  }
}

function loadSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEYS.settings) || "{}");
    const retention = Number(stored.retention);
    const confidence = Number(stored.confidence);
    return {
      retention: [3, 7, 14, 30].includes(retention) ? retention : 7,
      confidence: [50, 60, 70, 80].includes(confidence) ? confidence : 60,
      profileName: typeof stored.profileName === "string" && stored.profileName.trim()
        ? stored.profileName.trim().slice(0, 48)
        : "Administrador"
    };
  } catch (error) {
    console.warn("Não foi possível carregar as preferências locais.", error);
    return { retention: 7, confidence: 60, profileName: "Administrador" };
  }
}

function persist(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.error("Falha ao salvar dados no armazenamento local.", error);
    notify("Não foi possível salvar. Verifique o armazenamento do navegador.");
    return false;
  }
}

function makeEvents() {
  return eventSeeds.map((seed, index) => ({
    ...seed,
    id: `demo-event-${index}`,
    timestamp: new Date(Date.now() - seed.ago * 60_000),
    clip: "00:18"
  }));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function formatTime(date) {
  return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(date);
}

function formatDate(date) {
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "long", day: "numeric", month: "long", year: "numeric"
  }).format(date);
}

function notify(message) {
  const region = document.querySelector("#toastRegion");
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  region.replaceChildren(toast);
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.remove(), 3500);
}

function setActiveView(view) {
  activeView = view;
  document.querySelectorAll("[data-view]").forEach((button) => {
    const isActive = button.dataset.view === view;
    button.classList.toggle("is-active", isActive);
    if (isActive) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });

  const labels = {
    live: "Visão geral",
    events: "Eventos",
    recordings: "Gravações",
    cameras: "Câmeras",
    settings: "Configurações"
  };
  document.querySelector("#currentSection").textContent = labels[view];
  render();
}

function pageHeading(eyebrow, title, description, action = "") {
  return `
    <div class="page-heading">
      <div>
        <div class="eyebrow">${eyebrow}</div>
        <h1>${title}</h1>
        <p class="page-description">${description}</p>
      </div>
      ${action ? `<div class="page-actions">${action}</div>` : ""}
    </div>`;
}

function addCameraButton(label = "Adicionar câmera") {
  return `<button type="button" class="button button-primary" data-action="add-camera"><span aria-hidden="true">＋</span>${label}</button>`;
}

function metricCard(label, value, note, icon, noteClass = "") {
  return `
    <article class="metric-card">
      <div class="metric-top"><span>${label}</span><span class="metric-icon" aria-hidden="true">${icon}</span></div>
      <div class="metric-value">${value}</div>
      <div class="metric-foot"><span class="${noteClass}">${note}</span></div>
    </article>`;
}

function liveCameraCard(camera, index) {
  const hasStream = Boolean(camera.url);
  const scene = sceneNames[index % sceneNames.length];
  const preview = hasStream
    ? `<img class="camera-feed" src="${escapeHtml(camera.url)}" alt="Stream de ${escapeHtml(camera.name)}"><div class="feed-fallback" hidden>Não foi possível carregar o stream.<br>Verifique a URL e o acesso à câmera.</div>`
    : `<div class="camera-scene ${scene}" aria-hidden="true"></div><div class="camera-shade"></div>${index === 0 ? '<div class="detect-box" aria-hidden="true"><span>PESSOA 98%</span></div>' : ""}`;
  const stateText = hasStream ? "STREAM CONFIGURADO" : "DEMONSTRAÇÃO";
  const bottomText = hasStream ? "HTTP STREAM" : `${index === 0 ? "PESSOA DETECTADA" : "SEM EVENTOS"}  •  DEMO`;
  return `
    <article class="camera-card">
      <div class="camera-preview">
        ${preview}
        <div class="camera-topline">
          <span class="camera-label"><span class="rec-dot"></span> ${escapeHtml(camera.name).toUpperCase()}</span>
          <span class="camera-actions">
            <button type="button" data-action="camera-info" data-camera-id="${escapeHtml(camera.id)}" aria-label="Informações de ${escapeHtml(camera.name)}">i</button>
          </span>
        </div>
        <div class="camera-bottomline"><span>${escapeHtml(camera.location || "Câmera IP")}</span><span>${bottomText}</span></div>
      </div>
      <div class="camera-info">
        <div><strong>${escapeHtml(camera.name)}</strong><small>${escapeHtml(camera.location || "Câmera IP")}</small></div>
        <span class="live-status ${hasStream ? "" : "is-offline"}"><span class="status-dot"></span>${stateText}</span>
      </div>
    </article>`;
}

function eventRow(event) {
  const camera = cameras.find((item) => item.id === event.cameraId);
  return `
    <article class="activity-row">
      <div class="activity-thumb" aria-hidden="true">${event.object === "Carro" ? "▰" : event.object === "Animal" ? "⌁" : "◉"}</div>
      <div class="activity-copy"><strong>${escapeHtml(event.object)} detectado</strong><small>${escapeHtml(camera?.name || "Câmera removida")} · ${event.confidence} confiança</small></div>
      <time class="activity-time" datetime="${event.timestamp.toISOString()}">${formatTime(event.timestamp)}</time>
    </article>`;
}

function renderLive() {
  const now = new Date();
  const camerasOnline = cameras.filter((camera) => camera.url).length;
  content.innerHTML = `
    ${pageHeading(escapeHtml(formatDate(now).toUpperCase()), "Tudo sob controle.", "Acompanhe suas câmeras e atividades em um só lugar.", addCameraButton())}
    <section class="metric-grid" aria-label="Resumo do sistema">
      ${metricCard("Câmeras cadastradas", cameras.length, `${camerasOnline} com stream HTTP configurado`, "▦", "positive")}
      ${metricCard("Eventos de demonstração", currentEvents.length, "Dados ilustrativos · sem gravação real", "◷")}
      ${metricCard("Armazenamento", "—", "Não conectado", "▤", "warm")}
      ${metricCard("Acelerador de IA", "—", "Inferência não conectada", "⌁")}
    </section>
    <section>
      <div class="section-heading">
        <div><h2>Visualização ao vivo</h2><p>Feeds cadastrados nesta instância do navegador</p></div>
        <button class="text-button" type="button" data-view-link="cameras">Gerenciar câmeras <span aria-hidden="true">→</span></button>
      </div>
      ${cameras.length
        ? `<div class="camera-grid">${cameras.map(liveCameraCard).join("")}</div>`
        : `<div class="empty-state"><strong>Nenhuma câmera cadastrada</strong>Adicione uma URL de stream HTTP(S) para começar a visualizar feeds.</div>`}
    </section>
    <div class="lower-grid">
      <section class="panel activity-panel">
        <div class="section-heading"><div><h2>Atividade recente</h2><p>Eventos demonstrativos, não gerados por inferência real</p></div><button class="text-button" type="button" data-view-link="events">Ver eventos →</button></div>
        <div class="activity-list">${currentEvents.slice(0, 4).map(eventRow).join("") || '<div class="event-empty">Nenhum evento de demonstração.</div>'}</div>
      </section>
      <aside class="panel health-panel">
        <div class="section-heading"><div><h2>Saúde do sistema</h2><p>Estado desta interface</p></div></div>
        <div class="health-state"><span class="health-icon">⌂</span><div><strong>Interface funcionando</strong><small>Armazenamento local do navegador</small></div></div>
        <div class="health-row"><span>API NVR</span><strong>Não conectada</strong></div>
        <div class="health-row"><span>Broker MQTT</span><strong>Não conectado</strong></div>
        <p class="health-note">Este protótipo não se conecta a serviços de gravação ou detecção. Veja o README para limitações e próximos passos.</p>
      </aside>
    </div>`;
  bindFeedErrors();
}

function eventCards(events) {
  if (!events.length) return '<div class="event-empty"><strong>Nenhum evento encontrado</strong>Tente alterar a busca ou os filtros selecionados.</div>';
  return events.map((event) => {
    const camera = cameras.find((item) => item.id === event.cameraId);
    const visualClass = event.object === "Carro" ? "event-car" : "";
    return `
      <article class="event-card">
        <div class="event-visual ${visualClass}" aria-hidden="true"></div>
        <div class="event-meta">
          <strong>${escapeHtml(event.detail)}</strong>
          <p>${escapeHtml(camera?.name || "Câmera removida")} · ${formatDate(event.timestamp)} às ${formatTime(event.timestamp)}</p>
          <div class="event-tags"><span class="tag">${escapeHtml(event.object.toUpperCase())}</span><span class="tag tag-neutral">${event.confidence} confiança</span><span class="tag tag-neutral">${event.clip}</span></div>
        </div>
        <div class="event-trailing"><time datetime="${event.timestamp.toISOString()}">${formatTime(event.timestamp)}</time><button type="button" class="button button-small" data-action="demo-event">Revisar</button></div>
      </article>`;
  }).join("");
}

function renderEventsList(searchText = "", object = "Todos os objetos") {
  const query = searchText.trim().toLocaleLowerCase("pt-BR");
  const filtered = currentEvents.filter((event) => {
    const camera = cameras.find((item) => item.id === event.cameraId);
    const matchesText = !query || `${event.detail} ${camera?.name || ""} ${event.object}`.toLocaleLowerCase("pt-BR").includes(query);
    const matchesObject = object === "Todos os objetos" || event.object === object;
    return matchesText && matchesObject;
  });
  const list = document.querySelector("#eventList");
  if (list) list.innerHTML = eventCards(filtered);
}

function renderEvents() {
  content.innerHTML = `
    ${pageHeading("REVISÃO DE ATIVIDADE", "Eventos", "Busque e filtre eventos detectados. Os registros abaixo são demonstrativos.")}
    <div class="toolbar">
      <label class="search-box"><span aria-hidden="true">⌕</span><input id="eventSearch" type="search" placeholder="Buscar por câmera ou objeto..." aria-label="Buscar eventos"></label>
      <select id="objectFilter" aria-label="Filtrar por objeto">${objectFilters.map((item) => `<option>${item}</option>`).join("")}</select>
      <button class="button" type="button" data-action="reset-events">Hoje <span aria-hidden="true">⌄</span></button>
    </div>
    <div class="event-list" id="eventList"></div>`;
  renderEventsList();
}

function renderRecordings() {
  const today = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "long", year: "numeric" }).format(new Date());
  const clips = [
    { camera: "Entrada principal", time: "14:32:08", length: "00:18", object: "Pessoa" },
    { camera: "Garagem", time: "14:18:42", length: "00:26", object: "Carro" },
    { camera: "Acesso lateral", time: "13:56:11", length: "00:12", object: "Pessoa" }
  ];
  content.innerHTML = `
    ${pageHeading("ARQUIVO LOCAL", "Gravações", "Navegue por clipes e registros. Mídias exibidas nesta tela são exemplos.")}
    <div class="recordings-date">Exibindo clipes demonstrativos de <strong>${today}</strong></div>
    <div class="clip-grid">${clips.map((clip) => `
      <article class="clip-card">
        <div class="clip-preview" aria-label="Prévia demonstrativa do clipe"></div>
        <div class="clip-copy"><strong>${clip.camera}</strong><small>${clip.time} · ${clip.length} · ${clip.object}</small></div>
      </article>`).join("")}</div>
    <div class="clip-note">Os clipes reais ainda não estão disponíveis: esta versão não possui serviço de gravação nem armazenamento de vídeo conectado.</div>`;
}

function renderCameras() {
  content.innerHTML = `
    ${pageHeading("DISPOSITIVOS", "Câmeras", "Gerencie as câmeras e URLs de stream deste navegador.", addCameraButton())}
    ${cameras.length
      ? `<div class="camera-management-grid">${cameras.map((camera) => `
        <article class="manage-card">
          <span class="manage-icon" aria-hidden="true">▦</span>
          <div class="manage-copy"><strong>${escapeHtml(camera.name)}</strong><small>${escapeHtml(camera.url || "Sem stream configurado · demonstração")}</small></div>
          <button type="button" class="button button-small" data-action="edit-camera" data-camera-id="${escapeHtml(camera.id)}" aria-label="Editar ${escapeHtml(camera.name)}">Editar</button>
          <button type="button" class="manage-delete" data-action="remove-camera" data-camera-id="${escapeHtml(camera.id)}" aria-label="Remover ${escapeHtml(camera.name)}">×</button>
        </article>`).join("")}</div>`
      : `<div class="empty-state"><strong>Seu sistema ainda não tem câmeras</strong>Adicione uma câmera para salvar sua configuração localmente.</div>`}
    <div class="clip-note">As configurações são armazenadas no localStorage deste navegador; elas não são enviadas a um NVR nem compartilhadas entre dispositivos.</div>`;
}

function renderSettings() {
  content.innerHTML = `
    ${pageHeading("PREFERÊNCIAS LOCAIS", "Configurações", "Ajustes demonstrativos salvos apenas neste navegador.")}
    <div class="settings-layout">
      <form class="panel settings-panel" id="settingsForm">
        <h2>Perfil e preferências locais</h2>
        <p>As preferências abaixo ainda não alteram gravações ou detecção de objetos reais.</p>
        <div class="settings-field"><div><label for="profileName">Nome de exibição</label><small>Identificação visual neste dispositivo; não é uma conta autenticada.</small></div><input class="settings-input" id="profileName" name="profileName" maxlength="48" autocomplete="name" required></div>
        <h2 class="settings-subheading">Gravação e detecção</h2>
        <div class="settings-field"><div><label for="retention">Retenção de gravações</label><small>Período planejado para preservar mídia local.</small></div><select id="retention" name="retention"><option value="3">3 dias</option><option value="7">7 dias</option><option value="14">14 dias</option><option value="30">30 dias</option></select></div>
        <div class="settings-field"><div><label for="confidence">Confiança mínima do objeto</label><small>Limite planejado para classificação de eventos.</small></div><select id="confidence" name="confidence"><option value="50">50%</option><option value="60">60%</option><option value="70">70%</option><option value="80">80%</option></select></div>
        <div class="settings-foot"><button class="button button-primary" type="submit">Salvar preferências</button></div>
      </form>
      <aside class="privacy-callout"><h3><span class="status-dot"></span>Privacidade por padrão</h3><p>Este MVP não envia feeds, eventos ou dados de câmera para um serviço em nuvem. As informações cadastradas ficam no armazenamento local do navegador atual.</p></aside>
    </div>`;
  document.querySelector("#retention").value = String(settings.retention);
  document.querySelector("#confidence").value = String(settings.confidence);
  document.querySelector("#profileName").value = profile.name;
}

function render() {
  eventCount.textContent = String(currentEvents.length);
  const displayName = profile.name || "Administrador";
  const avatar = displayName.trim().charAt(0).toLocaleUpperCase("pt-BR") || "A";
  document.querySelector("#sidebarProfileName").textContent = displayName;
  document.querySelector("#sidebarAvatar").textContent = avatar;
  document.querySelector("#topAvatar").textContent = avatar;
  document.querySelector("#topAvatar").setAttribute("aria-label", displayName);
  const renderers = {
    live: renderLive,
    events: renderEvents,
    recordings: renderRecordings,
    cameras: renderCameras,
    settings: renderSettings
  };
  renderers[activeView]();
}

function bindFeedErrors() {
  document.querySelectorAll(".camera-feed").forEach((image) => {
    const fallback = image.parentElement.querySelector(".feed-fallback");
    image.addEventListener("error", () => {
      image.classList.add("is-hidden");
      fallback.hidden = false;
    }, { once: true });
    image.addEventListener("load", () => {
      fallback.hidden = true;
      image.classList.remove("is-hidden");
    }, { once: true });
  });
}

function openCameraModal(cameraId = null) {
  editingCameraId = cameraId;
  formError.textContent = "";
  cameraForm.reset();
  const camera = cameras.find((item) => item.id === cameraId);
  document.querySelector("#cameraModalTitle").textContent = camera ? "Editar câmera" : "Adicionar câmera";
  cameraForm.querySelector('[type="submit"]').innerHTML = camera
    ? 'Salvar alterações <span aria-hidden="true">→</span>'
    : 'Adicionar câmera <span aria-hidden="true">→</span>';
  if (camera) {
    document.querySelector("#cameraName").value = camera.name;
    document.querySelector("#cameraUrl").value = camera.url;
  }
  modal.hidden = false;
  document.querySelector("#cameraName").focus();
}

function closeCameraModal() {
  modal.hidden = true;
  editingCameraId = null;
  document.querySelector('[data-action="add-camera"]')?.focus();
}

function validateStreamUrl(value) {
  if (!value) return { valid: true, url: "" };
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return { valid: false, message: "Use uma URL HTTP ou HTTPS. RTSP precisa ser retransmitido por um serviço como go2rtc." };
    if (url.username || url.password) return { valid: false, message: "Não inclua credenciais na URL. Configure a autenticação no serviço de stream." };
    return { valid: true, url: url.href };
  } catch {
    return { valid: false, message: "Informe uma URL válida, por exemplo http://servidor.local:1984/stream.mjpeg." };
  }
}

document.addEventListener("click", (event) => {
  const nav = event.target.closest("[data-view], [data-view-link]");
  if (nav) {
    event.preventDefault();
    setActiveView(nav.dataset.view || nav.dataset.viewLink);
    return;
  }

  const action = event.target.closest("[data-action]");
  if (!action) return;

  if (action.dataset.action === "add-camera") openCameraModal();
  if (action.dataset.action === "edit-camera") openCameraModal(action.dataset.cameraId);
  if (action.dataset.action === "camera-info") {
    const camera = cameras.find((item) => item.id === action.dataset.cameraId);
    if (camera) notify(camera.url ? `Stream configurado para ${camera.name}. A inferência NVR não está conectada.` : `${camera.name}: prévia ilustrativa, sem stream real configurado.`);
  }
  if (action.dataset.action === "remove-camera") {
    const camera = cameras.find((item) => item.id === action.dataset.cameraId);
    if (!camera || !window.confirm(`Remover a câmera "${camera.name}" deste navegador?`)) return;
    const previousCameras = cameras;
    cameras = cameras.filter((item) => item.id !== camera.id);
    if (persist(STORAGE_KEYS.cameras, cameras)) {
      currentEvents = currentEvents.filter((item) => item.cameraId !== camera.id);
      render();
      notify("Câmera removida do armazenamento local.");
    } else cameras = previousCameras;
  }
  if (action.dataset.action === "demo-event") notify("Este evento é demonstrativo; não há clipe real para revisar.");
  if (action.dataset.action === "reset-events") {
    currentEvents = makeEvents();
    renderEventsList(document.querySelector("#eventSearch")?.value || "", document.querySelector("#objectFilter")?.value || objectFilters[0]);
  }
});

document.querySelectorAll(".modal-close").forEach((button) => button.addEventListener("click", closeCameraModal));
modal.addEventListener("click", (event) => {
  if (event.target === modal) closeCameraModal();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !modal.hidden) closeCameraModal();
});

cameraForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const formData = new FormData(cameraForm);
  const name = String(formData.get("name") || "").trim();
  const stream = validateStreamUrl(String(formData.get("url") || "").trim());
  if (!name) {
    formError.textContent = "Informe um nome para a câmera.";
    return;
  }
  if (!stream.valid) {
    formError.textContent = stream.message;
    return;
  }
  const editingCamera = cameras.find((item) => item.id === editingCameraId);
  const camera = editingCamera
    ? { ...editingCamera, name, url: stream.url }
    : {
      id: globalThis.crypto?.randomUUID?.() || `camera-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`,
      name,
      location: "Câmera IP",
      url: stream.url,
      scene: sceneNames[cameras.length % sceneNames.length]
    };
  const previousCameras = cameras;
  cameras = editingCamera
    ? cameras.map((item) => item.id === camera.id ? camera : item)
    : [...cameras, camera];
  if (persist(STORAGE_KEYS.cameras, cameras)) {
    closeCameraModal();
    render();
    notify(editingCamera
      ? "Alterações da câmera salvas neste dispositivo."
      : stream.url
        ? "Câmera salva. O stream será exibido se for compatível com este navegador."
        : "Câmera demonstrativa adicionada.");
  } else {
    cameras = previousCameras;
  }
});

content.addEventListener("input", (event) => {
  if (event.target.id === "eventSearch") {
    renderEventsList(event.target.value, document.querySelector("#objectFilter")?.value || objectFilters[0]);
  }
});
content.addEventListener("change", (event) => {
  if (event.target.id === "objectFilter") {
    renderEventsList(document.querySelector("#eventSearch")?.value || "", event.target.value);
  }
});
content.addEventListener("submit", (event) => {
  if (event.target.id !== "settingsForm") return;
  event.preventDefault();
  const formData = new FormData(event.target);
  const nextSettings = {
    retention: Number(formData.get("retention")),
    confidence: Number(formData.get("confidence")),
    profileName: String(formData.get("profileName") || "").trim()
  };
  if (!nextSettings.profileName) {
    document.querySelector("#profileName").focus();
    notify("Informe um nome para o perfil local.");
    return;
  }
  if (persist(STORAGE_KEYS.settings, nextSettings)) {
    settings = nextSettings;
    profile = { name: settings.profileName };
    render();
    notify("Perfil e preferências salvos neste dispositivo.");
  }
});

render();
