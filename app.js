const TIME_ZONE = "America/Manaus";
const content = document.querySelector("#appContent");
const modal = document.querySelector("#cameraModal");
const cameraForm = document.querySelector("#cameraForm");
const formError = document.querySelector("#cameraFormError");
const eventCount = document.querySelector("#eventNavCount");

let cameras = [];
let events = [];
let recordings = [];
let settings = { retention_days: 7 };
let health = null;
let activeView = "live";
let editingCameraId = null;
let toastTimer;
let playerModule;
let playerTimers = [];

const viewLabels = {
  live: "Visão geral",
  events: "Eventos",
  recordings: "Gravações",
  cameras: "Câmeras",
  settings: "Configurações"
};

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = Array.isArray(result.detail)
      ? result.detail.map((item) => item.msg).join(" ")
      : result.detail;
    throw new Error(detail || `Falha na API (${response.status}).`);
  }
  return result;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function formatTime(value) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit"
  }).format(new Date(value));
}

function formatDate(value = new Date()) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIME_ZONE, weekday: "long", day: "numeric", month: "long", year: "numeric"
  }).format(new Date(value));
}

function notify(message) {
  const region = document.querySelector("#toastRegion");
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  region.replaceChildren(toast);
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.remove(), 4000);
}

function pageHeading(eyebrow, title, description, action = "") {
  return `
    <div class="page-heading">
      <div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p class="page-description">${description}</p></div>
      ${action ? `<div class="page-actions">${action}</div>` : ""}
    </div>`;
}

function addCameraButton(label = "Adicionar câmera") {
  return `<button type="button" class="button button-primary" data-action="add-camera"><span aria-hidden="true">＋</span>${label}</button>`;
}

function metricCard(label, value, note, icon, noteClass = "") {
  return `<article class="metric-card"><div class="metric-top"><span>${label}</span><span class="metric-icon" aria-hidden="true">${icon}</span></div><div class="metric-value">${value}</div><div class="metric-foot"><span class="${noteClass}">${note}</span></div></article>`;
}

function renderLive() {
  const onlineCount = health?.cameras?.filter((item) => item.online).length ?? 0;
  content.innerHTML = `
    ${pageHeading(escapeHtml(formatDate().toUpperCase()), "Tudo sob controle.", "Acompanhe suas câmeras e atividades em um só lugar.", addCameraButton())}
    <section class="metric-grid" aria-label="Resumo do sistema">
      ${metricCard("Câmeras cadastradas", cameras.length, `${onlineCount} online agora`, "▦", "positive")}
      ${metricCard("Eventos", events.length, "Eventos armazenados no NVR", "◷")}
      ${metricCard("Gravações", recordings.length, "Segmentos MP4 disponíveis", "▤", "warm")}
      ${metricCard("Retenção", `${settings.retention_days} dias`, "Armazenamento local", "⌂")}
    </section>
    <section>
      <div class="section-heading"><div><h2>Visualização ao vivo</h2><p>WebRTC com fallback MSE/MJPEG via go2rtc</p></div><button class="text-button" type="button" data-view-link="cameras">Gerenciar câmeras →</button></div>
      ${cameras.length
        ? `<div class="camera-grid">${cameras.map(cameraCard).join("")}</div>`
        : '<div class="empty-state"><strong>Nenhuma câmera cadastrada</strong>Adicione uma câmera IP para iniciar a visualização e a gravação.</div>'}
    </section>
    <div class="lower-grid">
      <section class="panel activity-panel"><div class="section-heading"><div><h2>Atividade recente</h2><p>Eventos recebidos pelo NVR</p></div><button class="text-button" type="button" data-view-link="events">Ver eventos →</button></div>
        <div class="activity-list">${events.slice(0, 4).map(eventRow).join("") || '<div class="event-empty">Nenhum evento registrado.</div>'}</div>
      </section>
      <aside class="panel health-panel">
        <div class="section-heading"><div><h2>Saúde do sistema</h2><p>Verificação dos serviços locais</p></div></div>
        <div class="health-state"><span class="health-icon">⌂</span><div><strong id="healthTitle">${health ? "Monitoramento ativo" : "Verificando serviços"}</strong><small id="healthDetail">${health ? "Estado atualizado pela API NVR" : "Aguardando resposta da API"}</small></div></div>
        <div class="health-row"><span>API NVR</span><strong id="healthApi">${health ? "Conectada" : "Verificando…"}</strong></div>
        <div class="health-row"><span>go2rtc</span><strong id="healthGo2rtc">${health?.go2rtc?.online ? "Online" : "Offline"}</strong></div>
        <div class="health-row"><span>Gravador FFmpeg</span><strong id="healthRecorder">${health?.recorder?.available ? "Disponível" : "Indisponível"}</strong></div>
        <div id="healthCameraRows">${(health?.cameras || []).map((camera) => `<div class="health-row"><span>${escapeHtml(camera.name)}</span><strong>${camera.online ? "Online" : "Offline"}</strong></div>`).join("")}</div>
        <p class="health-note" id="healthNote">${health?.go2rtc?.error ? escapeHtml(health.go2rtc.error) : "Credenciais e gravações permanecem no servidor local."}</p>
      </aside>
    </div>`;
  connectPlayers();
}

function cameraCard(camera) {
  return `
    <article class="camera-card">
      <div class="camera-preview" id="preview-${escapeHtml(camera.id)}">
        <div class="camera-topline"><span class="camera-label"><span class="rec-dot"></span>${escapeHtml(camera.name).toUpperCase()}</span>
          <span class="camera-actions"><button type="button" data-action="edit-camera" data-camera-id="${escapeHtml(camera.id)}" aria-label="Editar ${escapeHtml(camera.name)}">✎</button></span>
        </div>
        <div class="camera-bottomline"><span>${escapeHtml(camera.ip)}:${camera.port}</span><span data-player-status="${escapeHtml(camera.id)}">CONECTANDO</span></div>
      </div>
      <div class="camera-info"><div><strong>${escapeHtml(camera.name)}</strong><small>${escapeHtml(camera.path)}</small></div>
        <span class="live-status" data-player-badge="${escapeHtml(camera.id)}"><span class="status-dot"></span>CONECTANDO</span>
      </div>
    </article>`;
}

async function connectPlayers() {
  if (!cameras.length) return;
  try {
    playerModule ||= import("/relay/video-rtc.js");
    await playerModule;
  } catch (error) {
    playerModule = null;
    cameras.forEach((camera) => setPlayerState(camera.id, "OFFLINE"));
    console.error("Não foi possível carregar o player go2rtc.", error);
    return;
  }

  for (const camera of cameras) {
    const preview = document.querySelector(`#preview-${CSS.escape(camera.id)}`);
    if (!preview || preview.querySelector("video-rtc")) continue;
    const player = document.createElement("video-rtc");
    player.className = "camera-feed";
    player.mode = "webrtc,mse,mjpeg";
    player.media = "video";
    player.pcConfig = { bundlePolicy: "max-bundle", iceServers: [] };
    player.src = `/relay/api/ws?src=${encodeURIComponent(camera.stream_key)}`;
    preview.prepend(player);

    let active = true;
    const updatePlayerState = () => {
      if (!active) return;
      const connected = player.pcState === WebSocket.OPEN ||
        (player.wsState === WebSocket.OPEN && (player.video?.readyState >= 2 || player.video?.poster?.startsWith("data:image/jpeg")));
      if (connected) setPlayerState(camera.id, "AO VIVO");
      else if (player.pcState === WebSocket.CLOSED && player.wsState === WebSocket.CLOSED) {
        setPlayerState(camera.id, "OFFLINE");
      } else setPlayerState(camera.id, "CONECTANDO");
    };
    player.addEventListener("loadeddata", updatePlayerState);
    playerTimers.push(window.setInterval(updatePlayerState, 1000));
    playerTimers.push(window.setTimeout(() => {
      if (active && player.pcState !== WebSocket.OPEN && player.video?.readyState < 2) {
        setPlayerState(camera.id, "OFFLINE");
      }
    }, 15000));
    player.addEventListener("disconnected", () => { active = false; });
  }
}

function setPlayerState(cameraId, state) {
  const badge = document.querySelector(`[data-player-badge="${CSS.escape(cameraId)}"]`);
  const label = document.querySelector(`[data-player-status="${CSS.escape(cameraId)}"]`);
  if (!badge || !label) return;
  badge.lastChild.textContent = state;
  badge.classList.toggle("is-offline", state === "OFFLINE");
  badge.classList.toggle("is-connecting", state === "CONECTANDO");
  label.textContent = state;
}

function eventRow(event) {
  const camera = cameras.find((item) => item.id === event.camera_id);
  return `<article class="activity-row"><div class="activity-thumb" aria-hidden="true">◷</div><div class="activity-copy"><strong>${escapeHtml(event.message)}</strong><small>${escapeHtml(camera?.name || "Câmera removida")} · ${escapeHtml(event.kind)}</small></div><time class="activity-time">${formatTime(event.created_at)}</time></article>`;
}

function renderEvents() {
  content.innerHTML = `
    ${pageHeading("REGISTROS LOCAIS", "Eventos", "Eventos gerados por integrações podem ser armazenados no NVR.")}
    ${events.length ? `<div class="event-list">${events.map((event) => `<article class="event-card"><div class="event-visual"></div><div class="event-meta"><strong>${escapeHtml(event.message)}</strong><p>${escapeHtml(cameras.find((item) => item.id === event.camera_id)?.name || "Câmera removida")} · ${formatDate(event.created_at)} às ${formatTime(event.created_at)}</p><div class="event-tags"><span class="tag">${escapeHtml(event.kind.toUpperCase())}</span></div></div></article>`).join("")}</div>` : '<div class="event-empty"><strong>Nenhum evento registrado</strong>O NVR está pronto para receber eventos por integrações.</div>'}`;
}

function renderRecordings() {
  content.innerHTML = `
    ${pageHeading("ARQUIVO LOCAL", "Gravações", "Segmentos MP4 contínuos gerados no servidor. Horários em America/Manaus.")}
    <div class="recordings-date">Exibindo <strong>${recordings.length} gravações</strong> · ${escapeHtml(formatDate())}</div>
    ${recordings.length ? `<div class="clip-grid">${recordings.map((clip) => `
      <article class="clip-card"><video class="recording-video" controls preload="metadata" src="${escapeHtml(clip.url)}"></video>
        <div class="clip-copy"><strong>${escapeHtml(clip.camera_name)}</strong><small>${escapeHtml(formatTime(clip.created_at))} · ${escapeHtml(clip.duration_seconds ? `${Math.round(clip.duration_seconds)} s` : "MP4")}</small></div>
      </article>`).join("")}</div>` : '<div class="empty-state"><strong>Nenhuma gravação disponível</strong>Os arquivos aparecem aqui quando a câmera está conectada e a gravação está ativa.</div>'}`;
}

function renderCameras() {
  content.innerHTML = `
    ${pageHeading("DISPOSITIVOS", "Câmeras", "Credenciais armazenadas somente no servidor NVR.", addCameraButton())}
    ${cameras.length ? `<div class="camera-management-grid">${cameras.map((camera) => `
      <article class="manage-card"><span class="manage-icon" aria-hidden="true">▦</span>
        <div class="manage-copy"><strong>${escapeHtml(camera.name)}</strong><small>${escapeHtml(camera.ip)}:${camera.port}${escapeHtml(camera.path)} · ${camera.has_username || camera.has_password ? "Credenciais salvas no servidor" : "Sem credenciais"}</small></div>
        <button type="button" class="button button-small" data-action="edit-camera" data-camera-id="${escapeHtml(camera.id)}">Editar</button>
        <button type="button" class="manage-delete" data-action="remove-camera" data-camera-id="${escapeHtml(camera.id)}" aria-label="Remover ${escapeHtml(camera.name)}">×</button>
      </article>`).join("")}</div>` : '<div class="empty-state"><strong>Nenhuma câmera cadastrada</strong>Adicione os dados RTSP da sua câmera.</div>'}
    <div class="clip-note">O usuário e a senha nunca são enviados de volta à interface. Restrinja o acesso à rede local confiável.</div>`;
}

function renderSettings() {
  content.innerHTML = `
    ${pageHeading("PREFERÊNCIAS DO NVR", "Configurações", "Ajustes persistidos no backend local.")}
    <div class="settings-layout">
      <form class="panel settings-panel" id="settingsForm"><h2>Gravação e armazenamento</h2>
        <p>As gravações mais antigas que o período definido são removidas automaticamente.</p>
        <div class="settings-field"><div><label for="retention">Retenção de gravações</label><small>MP4 segmentados por câmera.</small></div>
          <select id="retention" name="retention_days"><option value="1">1 dia</option><option value="3">3 dias</option><option value="7">7 dias</option><option value="14">14 dias</option><option value="30">30 dias</option><option value="90">90 dias</option></select>
        </div>
        <div class="settings-foot"><button class="button button-primary" type="submit">Salvar preferências</button></div>
      </form>
      <aside class="privacy-callout"><h3><span class="status-dot"></span>Privacidade por padrão</h3><p>O serviço não envia o vídeo para a nuvem. Use uma rede local confiável e proteja o acesso físico ao host e ao banco SQLite.</p></aside>
    </div>`;
  document.querySelector("#retention").value = String(settings.retention_days);
}

function render() {
  playerTimers.forEach((timer) => {
    window.clearInterval(timer);
    window.clearTimeout(timer);
  });
  playerTimers = [];
  eventCount.textContent = String(events.length);
  document.querySelector("#currentSection").textContent = viewLabels[activeView];
  const renderers = { live: renderLive, events: renderEvents, recordings: renderRecordings, cameras: renderCameras, settings: renderSettings };
  renderers[activeView]();
}

async function refreshHealth() {
  try {
    health = await api("/health");
  } catch (error) {
    health = {
      api: { online: false },
      go2rtc: { online: false, error: error.message },
      recorder: { available: false },
      cameras: []
    };
    console.error("Falha ao consultar a saúde do NVR.", error);
  }
  if (activeView === "live") updateHealthUI();
}

function updateHealthUI() {
  if (!health) return;
  const title = document.querySelector("#healthTitle");
  if (!title) return;
  title.textContent = health.api.online ? "Monitoramento ativo" : "API NVR indisponível";
  document.querySelector("#healthDetail").textContent = health.api.online ? "Estado atualizado pela API NVR" : "Verifique o servidor local";
  document.querySelector("#healthApi").textContent = health.api.online ? "Conectada" : "Offline";
  document.querySelector("#healthGo2rtc").textContent = health.go2rtc.online ? "Online" : "Offline";
  document.querySelector("#healthRecorder").textContent = health.recorder.available ? "Disponível" : "Indisponível";
  document.querySelector("#healthCameraRows").innerHTML = health.cameras.map((camera) =>
    `<div class="health-row"><span>${escapeHtml(camera.name)}</span><strong>${camera.online ? "Online" : "Offline"}</strong></div>`
  ).join("");
  document.querySelector("#healthNote").textContent = health.go2rtc.error || "Credenciais e gravações permanecem no servidor local.";
  const onlineCount = health.cameras.filter((camera) => camera.online).length;
  const cameraNote = document.querySelector(".metric-foot .positive");
  if (cameraNote) cameraNote.textContent = `${onlineCount} online agora`;
}

async function loadViewData(view) {
  try {
    if (view === "live" || view === "cameras") cameras = await api("/cameras");
    if (view === "live" || view === "events") events = await api("/events");
    if (view === "live" || view === "recordings") recordings = await api("/recordings");
    if (view === "live" || view === "settings") settings = await api("/settings");
    render();
  } catch (error) {
    notify(error.message);
    console.error(`Falha ao carregar dados da tela ${view}.`, error);
  }
}

function setActiveView(view) {
  activeView = view;
  document.querySelectorAll("[data-view]").forEach((button) => {
    const isActive = button.dataset.view === view;
    button.classList.toggle("is-active", isActive);
    if (isActive) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  loadViewData(view);
}

function openCameraModal(camera = null) {
  editingCameraId = camera?.id || null;
  formError.textContent = "";
  cameraForm.reset();
  document.querySelector("#cameraModalTitle").textContent = camera ? "Editar câmera" : "Adicionar câmera";
  document.querySelector("#cameraSubmit").textContent = camera ? "Salvar alterações" : "Adicionar câmera";
  if (camera) {
    for (const key of ["name", "ip", "port", "path"]) {
      cameraForm.elements[key].value = camera[key] ?? "";
    }
    cameraForm.elements.username.value = "";
    cameraForm.elements.username.placeholder = camera.has_username ? "Usuário salvo; preencha para substituir" : "Usuário RTSP";
    cameraForm.elements.password.value = "";
    cameraForm.elements.password.placeholder = camera.has_password ? "Senha salva; preencha para substituir" : "Senha RTSP";
  } else {
    cameraForm.elements.ip.value = "192.168.0.2";
    cameraForm.elements.port.value = "554";
    cameraForm.elements.path.value = "/live/ch0";
    cameraForm.elements.password.placeholder = "Senha RTSP local";
  }
  modal.hidden = false;
  document.querySelector("#cameraName").focus();
}

function closeCameraModal() {
  modal.hidden = true;
  document.querySelector('[data-action="add-camera"]')?.focus();
}

function cameraFormData() {
  const form = new FormData(cameraForm);
  return {
    name: String(form.get("name") || "").trim(),
    ip: String(form.get("ip") || "").trim(),
    port: Number(form.get("port") || 554),
    path: String(form.get("path") || "").trim(),
    username: String(form.get("username") || ""),
    password: String(form.get("password") || ""),
    camera_id: editingCameraId
  };
}

document.addEventListener("click", async (event) => {
  const nav = event.target.closest("[data-view], [data-view-link]");
  if (nav) {
    event.preventDefault();
    setActiveView(nav.dataset.view || nav.dataset.viewLink);
    return;
  }
  const action = event.target.closest("[data-action]");
  if (!action) return;

  if (action.dataset.action === "add-camera") openCameraModal();
  if (action.dataset.action === "edit-camera") {
    const camera = cameras.find((item) => item.id === action.dataset.cameraId);
    if (camera) openCameraModal(camera);
  }
  if (action.dataset.action === "remove-camera") {
    const camera = cameras.find((item) => item.id === action.dataset.cameraId);
    if (!camera || !window.confirm(`Remover a câmera "${camera.name}"? Os segmentos já gravados serão mantidos até a retenção expirar.`)) return;
    try {
      const result = await api(`/cameras/${encodeURIComponent(camera.id)}`, { method: "DELETE" });
      await loadViewData(activeView);
      notify(result.relay_error ? `Câmera removida, mas go2rtc não foi atualizado: ${result.relay_error}` : "Câmera removida.");
    } catch (error) {
      notify(error.message);
    }
  }
  if (action.dataset.action === "test-camera") {
    const button = action;
    button.disabled = true;
    formError.textContent = "Testando conexão TCP e resposta RTSP…";
    try {
      const result = await api("/cameras/test", { method: "POST", body: JSON.stringify(cameraFormData()) });
      formError.textContent = result.message;
      formError.classList.toggle("is-success", result.ok);
    } catch (error) {
      formError.textContent = error.message;
      formError.classList.remove("is-success");
    } finally {
      button.disabled = false;
    }
  }
});

document.querySelectorAll(".modal-close").forEach((button) => button.addEventListener("click", closeCameraModal));
modal.addEventListener("click", (event) => { if (event.target === modal) closeCameraModal(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !modal.hidden) closeCameraModal(); });

cameraForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const method = editingCameraId ? "PUT" : "POST";
  const path = editingCameraId ? `/cameras/${encodeURIComponent(editingCameraId)}` : "/cameras";
  formError.textContent = "";
  try {
    const result = await api(path, { method, body: JSON.stringify(cameraFormData()) });
    closeCameraModal();
    await loadViewData(activeView);
    notify(result.relay_configured === false
      ? `Câmera salva, mas go2rtc ainda não aplicou a configuração: ${result.relay_error || "serviço indisponível"}.`
      : "Câmera salva no NVR.");
  } catch (error) {
    formError.textContent = error.message;
  }
});

content.addEventListener("submit", async (event) => {
  if (event.target.id !== "settingsForm") return;
  event.preventDefault();
  try {
    settings = await api("/settings", {
      method: "PUT",
      body: JSON.stringify({ retention_days: Number(new FormData(event.target).get("retention_days")) })
    });
    notify("Retenção atualizada.");
    render();
  } catch (error) {
    notify(error.message);
  }
});

async function initialize() {
  await loadViewData("live");
  await refreshHealth();
  window.setInterval(refreshHealth, 15000);
  window.setInterval(async () => {
    if (activeView !== "recordings") return;
    try {
      recordings = await api("/recordings");
      renderRecordings();
    } catch (error) {
      console.error("Não foi possível atualizar as gravações.", error);
    }
  }, 30000);
}

initialize();
