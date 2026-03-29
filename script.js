const STORAGE_KEY = "pulsepost-mvp-state";
const API_BASE = "http://127.0.0.1:8000";

const NETWORKS = [
  {
    id: "tiktok",
    name: "TikTok",
    description: "Короткие вертикальные видео",
    color: "linear-gradient(135deg, #131313, #fe2c55)",
    connectionMode: "demo"
  },
  {
    id: "instagram",
    name: "Instagram",
    description: "Reels и лента",
    color: "linear-gradient(135deg, #833ab4, #fd1d1d 54%, #fcb045)",
    connectionMode: "demo"
  },
  {
    id: "vk",
    name: "VK",
    description: "Видео и посты сообщества",
    color: "linear-gradient(135deg, #2787f5, #1d5fb8)",
    connectionMode: "credentials"
  },
  {
    id: "pinterest",
    name: "Pinterest",
    description: "Idea pins и video pins",
    color: "linear-gradient(135deg, #e60023, #8f0016)",
    connectionMode: "demo"
  }
];

const defaultState = {
  networks: NETWORKS.reduce((acc, network) => {
    acc[network.id] = false;
    return acc;
  }, {}),
  connectionDetails: {
    vk: null
  },
  posts: []
};

let state = loadState();

const networkGrid = document.querySelector("#network-grid");
const connectionSummary = document.querySelector("#connection-summary");
const targetList = document.querySelector("#target-list");
const historyList = document.querySelector("#history-list");
const postForm = document.querySelector("#post-form");
const videoInput = document.querySelector("#video-input");
const captionInput = document.querySelector("#caption-input");
const previewCard = document.querySelector("#preview-card");
const videoPreview = document.querySelector("#video-preview");
const previewName = document.querySelector("#preview-name");
const previewSize = document.querySelector("#preview-size");
const uploadMeta = document.querySelector("#upload-meta");
const formMessage = document.querySelector("#form-message");
const clearHistoryButton = document.querySelector("#clear-history");
const connectedCount = document.querySelector("#connected-count");
const publishedToday = document.querySelector("#published-today");
const lastActivity = document.querySelector("#last-activity");
const vkModal = document.querySelector("#vk-modal");
const vkForm = document.querySelector("#vk-form");
const vkCommunityName = document.querySelector("#vk-community-name");
const vkGroupId = document.querySelector("#vk-group-id");
const vkToken = document.querySelector("#vk-token");
const vkCloseButton = document.querySelector("#vk-close-button");
const vkDisconnectButton = document.querySelector("#vk-disconnect-button");
const vkConnectTrigger = document.querySelector("#vk-connect-trigger");
const vkModalStatus = document.querySelector("#vk-modal-status");
const vkSubmitButton = document.querySelector("#vk-submit-button");

let selectedFile = null;
let previewUrl = "";

render();
syncWithServer();

videoInput.addEventListener("change", handleVideoChange);
postForm.addEventListener("submit", handleSubmit);
clearHistoryButton.addEventListener("click", handleClearHistory);
vkForm.addEventListener("submit", handleVkSubmit);
vkCloseButton.addEventListener("click", closeVkModal);
vkDisconnectButton.addEventListener("click", disconnectVk);
vkConnectTrigger.addEventListener("click", openVkModal);
vkModal.addEventListener("click", handleModalClick);
document.addEventListener("keydown", handleKeyDown);

function loadState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!parsed) return cloneDefaultState();
    return {
      networks: { ...defaultState.networks, ...parsed.networks },
      connectionDetails: { ...defaultState.connectionDetails, ...parsed.connectionDetails },
      posts: Array.isArray(parsed.posts) ? parsed.posts : []
    };
  } catch {
    return cloneDefaultState();
  }
}

function cloneDefaultState() {
  return JSON.parse(JSON.stringify(defaultState));
}

function persistState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function render() {
  renderNetworks();
  renderConnectionSummary();
  renderTargets();
  renderHistory();
  renderStats();
}

function renderNetworks() {
  networkGrid.innerHTML = "";
  const template = document.querySelector("#network-card-template");

  NETWORKS.forEach((network) => {
    const node = template.content.firstElementChild.cloneNode(true);
    const isConnected = Boolean(state.networks[network.id]);
    node.dataset.networkId = network.id;
    node.classList.toggle("is-connected", isConnected);
    node.classList.toggle("is-actionable", network.connectionMode === "credentials");
    node.querySelector(".network-accent").style.background = network.color;
    node.querySelector(".network-name").textContent = network.name;
    node.querySelector(".network-status").textContent = getNetworkStatus(network, isConnected);
    node.addEventListener("click", () => handleNetworkCardClick(network));
    networkGrid.appendChild(node);
  });
}

function renderConnectionSummary() {
  const vkDetails = state.connectionDetails.vk;
  if (!state.networks.vk || !vkDetails) {
    connectionSummary.innerHTML = `
      <strong>VK еще не подключен</strong>
      <p>Нажми на карточку VK и добавь название сообщества, group id и токен.</p>
    `;
    vkConnectTrigger.textContent = "Подключить VK";
    return;
  }

  connectionSummary.innerHTML = `
    <strong>VK подключен: ${escapeHtml(vkDetails.communityName)}</strong>
    <p>Group ID: ${escapeHtml(vkDetails.groupId)}. Подтверждено сообщество: ${escapeHtml(
      vkDetails.verifiedName || vkDetails.communityName
    )}. Токен хранится на локальном backend.</p>
  `;
  vkConnectTrigger.textContent = "Изменить VK";
}

function renderTargets() {
  targetList.innerHTML = "";
  const template = document.querySelector("#target-item-template");

  NETWORKS.forEach((network) => {
    const node = template.content.firstElementChild.cloneNode(true);
    const input = node.querySelector("input");
    const isConnected = Boolean(state.networks[network.id]);
    input.name = "targets";
    input.value = network.id;
    input.disabled = !isConnected;
    node.classList.toggle("is-disabled", !isConnected);
    node.querySelector("strong").textContent = network.name;
    node.querySelector("small").textContent = isConnected
      ? targetDescription(network)
      : "Сначала подключи эту сеть";
    node.addEventListener("click", (event) => {
      event.preventDefault();
      if (!input.disabled) {
        input.checked = !input.checked;
        node.classList.toggle("is-selected", input.checked);
      }
    });
    targetList.appendChild(node);
  });
}

function renderHistory() {
  historyList.innerHTML = "";

  if (!state.posts.length) {
    historyList.innerHTML = `
      <article class="empty-state">
        <strong>Пока нет постов</strong>
        <p>Создай первый пост, и здесь появятся статусы по каждой соцсети.</p>
      </article>
    `;
    return;
  }

  const template = document.querySelector("#history-item-template");

  state.posts
    .slice()
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .forEach((post) => {
      const node = template.content.firstElementChild.cloneNode(true);
      const successfulTargets = post.targets.filter((item) => item.status === "published").length;
      node.querySelector("h3").textContent = post.fileName || "Видео без имени";
      node.querySelector(".history-date").textContent = formatDate(post.createdAt);
      node.querySelector(".history-caption").textContent = post.caption || "Без текста";
      node.querySelector(".history-pill").textContent = `${successfulTargets}/${post.targets.length} опубликовано`;

      const targets = node.querySelector(".history-targets");
      post.targets.forEach((target) => {
        const badge = document.createElement("span");
        badge.className = "target-badge";
        badge.dataset.status = target.status;
        badge.textContent = `${findNetwork(target.id).name}: ${statusLabel(target.status)}`;
        targets.appendChild(badge);
      });

      historyList.appendChild(node);
    });
}

function renderStats() {
  const connected = Object.values(state.networks).filter(Boolean).length;
  const today = new Date().toDateString();
  const published = state.posts.filter((post) =>
    new Date(post.createdAt).toDateString() === today
  ).length;
  const latest = state.posts
    .slice()
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];

  connectedCount.textContent = `${connected}/4`;
  publishedToday.textContent = String(published);
  lastActivity.textContent = latest ? formatDate(latest.createdAt, true) : "Пока пусто";
}

function handleNetworkCardClick(network) {
  if (network.connectionMode === "credentials") {
    openVkModal();
    return;
  }

  toggleDemoNetwork(network.id);
}

function toggleDemoNetwork(networkId) {
  state.networks[networkId] = !state.networks[networkId];
  persistState();
  render();
  setFormMessage(
    state.networks[networkId]
      ? `${findNetwork(networkId).name} подключен в демо-режиме.`
      : `${findNetwork(networkId).name} отключен.`
  );
}

function handleVideoChange(event) {
  const [file] = event.target.files || [];
  selectedFile = file || null;

  if (!selectedFile) {
    resetPreview();
    return;
  }

  if (previewUrl) {
    URL.revokeObjectURL(previewUrl);
  }

  previewUrl = URL.createObjectURL(selectedFile);
  previewCard.hidden = false;
  videoPreview.src = previewUrl;
  previewName.textContent = selectedFile.name;
  previewSize.textContent = `${(selectedFile.size / 1024 / 1024).toFixed(2)} MB`;
  uploadMeta.textContent = "Видео готово к публикации";
  setFormMessage("Файл выбран. Теперь добавь текст и отметь площадки.");
}

function resetPreview() {
  if (previewUrl) {
    URL.revokeObjectURL(previewUrl);
  }
  previewUrl = "";
  previewCard.hidden = true;
  videoPreview.removeAttribute("src");
  previewName.textContent = "Файл не выбран";
  previewSize.textContent = "0 MB";
  uploadMeta.textContent = "Поддержка MVP: локальный предпросмотр и моковая публикация";
}

function handleSubmit(event) {
  event.preventDefault();
  const selectedTargets = Array.from(
    document.querySelectorAll('input[name="targets"]:checked')
  ).map((input) => input.value);

  if (!selectedFile) {
    setFormMessage("Сначала выбери видео.");
    return;
  }

  if (!captionInput.value.trim()) {
    setFormMessage("Добавь текст поста.");
    return;
  }

  if (!selectedTargets.length) {
    setFormMessage("Выбери хотя бы одну подключенную соцсеть.");
    return;
  }

  const post = {
    id: createId(),
    fileName: selectedFile.name,
    caption: captionInput.value.trim(),
    createdAt: new Date().toISOString(),
    targets: selectedTargets.map((id) => ({
      id,
      status: "queued"
    }))
  };

  state.posts.unshift(post);
  persistState();
  render();
  setFormMessage("Пост отправлен в очередь. Обновляю статусы...");

  postForm.reset();
  selectedFile = null;
  resetPreview();
  renderTargets();

  post.targets.forEach((target, index) => {
    window.setTimeout(() => {
      target.status = simulateStatus(target.id);
      persistState();
      renderHistory();
      renderStats();
      if (index === post.targets.length - 1) {
        setFormMessage("Публикация завершена. Проверь статусы ниже.");
      }
    }, 1100 + index * 900);
  });
}

function simulateStatus(networkId) {
  if (networkId === "tiktok") return "queued";
  if (networkId === "instagram") return Math.random() > 0.2 ? "published" : "failed";
  return "published";
}

function handleClearHistory() {
  state.posts = [];
  persistState();
  render();
  setFormMessage("История очищена.");
}

function handleVkSubmit(event) {
  event.preventDefault();
  setVkModalStatus("Проверяю подключение VK...");
  vkSubmitButton.disabled = true;
  connectVk({
    communityName: vkCommunityName.value.trim(),
    groupId: vkGroupId.value.trim(),
    accessToken: vkToken.value.trim()
  });
}

function disconnectVk() {
  fetch(`${API_BASE}/api/vk/connect`, { method: "DELETE" })
    .then((response) => response.json())
    .then((payload) => {
      if (!payload.state) {
        throw new Error(payload.error || "Не удалось отключить VK.");
      }
      state.networks.vk = payload.state.networks.vk;
      state.connectionDetails.vk = payload.state.connectionDetails.vk;
      persistState();
      render();
      closeVkModal();
      setVkModalStatus("");
      setFormMessage(payload.message || "Подключение VK удалено.");
    })
    .catch((error) => {
      setVkModalStatus(error.message || "Не удалось отключить VK.");
      setFormMessage(error.message || "Не удалось отключить VK.");
    });
}

function openVkModal() {
  const details = state.connectionDetails.vk;
  vkCommunityName.value = details?.communityName || "";
  vkGroupId.value = details?.groupId || "";
  vkToken.value = "";
  vkSubmitButton.disabled = false;
  setVkModalStatus("");
  vkModal.hidden = false;
}

function closeVkModal() {
  vkModal.hidden = true;
}

function handleModalClick(event) {
  const target = event.target;
  if (target instanceof HTMLElement && target.dataset.closeModal === "true") {
    closeVkModal();
  }
}

function handleKeyDown(event) {
  if (event.key === "Escape" && !vkModal.hidden) {
    closeVkModal();
  }
}

function setFormMessage(message) {
  formMessage.textContent = message;
}

function findNetwork(id) {
  return NETWORKS.find((network) => network.id === id);
}

function statusLabel(status) {
  if (status === "published") return "опубликовано";
  if (status === "failed") return "ошибка";
  return "в очереди";
}

function formatDate(value, short = false) {
  const formatter = new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: short ? "short" : "long",
    hour: "2-digit",
    minute: "2-digit"
  });
  return formatter.format(new Date(value));
}

function createId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }

  return `post-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getNetworkStatus(network, isConnected) {
  if (network.id === "vk") {
    return isConnected ? "Сообщество подключено" : "Подключить сообщество";
  }

  return isConnected ? "Демо-подключение" : "Не подключено";
}

function targetDescription(network) {
  if (network.id === "vk" && state.connectionDetails.vk) {
    return `Подключено: ${state.connectionDetails.vk.communityName}`;
  }

  return network.description;
}

function maskToken(token) {
  if (!token) return "";
  if (token.length <= 8) return "********";
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function syncWithServer() {
  fetch(`${API_BASE}/api/state`)
    .then((response) => response.json())
    .then((serverState) => {
      state.networks.vk = Boolean(serverState.networks?.vk);
      state.connectionDetails.vk = serverState.connectionDetails?.vk || null;
      persistState();
      render();
    })
    .catch(() => {
      setFormMessage("Локальный backend пока не ответил. Можно продолжать в демо-режиме.");
    });
}

function connectVk(payload) {
  setFormMessage("Проверяю подключение VK...");

  fetch(`${API_BASE}/api/vk/connect`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  })
    .then((response) =>
      response.json().then((data) => ({
        ok: response.ok,
        data
      }))
    )
    .then(({ ok, data }) => {
      if (!ok || !data.state) {
        throw new Error(data.error || "Не удалось подключить VK.");
      }

      state.networks.vk = Boolean(data.state.networks?.vk);
      state.connectionDetails.vk = data.state.connectionDetails?.vk || null;
      persistState();
      render();
      closeVkModal();
      vkSubmitButton.disabled = false;
      setVkModalStatus("");
      setFormMessage(data.message || "VK подключен.");
    })
    .catch((error) => {
      vkSubmitButton.disabled = false;
      setVkModalStatus(error.message || "Не удалось подключить VK.");
      setFormMessage(error.message || "Не удалось подключить VK.");
    });
}

function setVkModalStatus(message) {
  vkModalStatus.textContent = message;
}
