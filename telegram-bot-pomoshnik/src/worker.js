const memoryState = new Map();

const COMMANDS = [
  { command: "start", description: "Запустить бота" },
  { command: "help", description: "Помощь" },
  { command: "connect", description: "Подключить соцсети" },
  { command: "post", description: "Создать публикацию" }
];

const SOCIAL_LABELS = {
  vk: "VK",
  tiktok: "TikTok",
  instagram: "Instagram",
  pinterest: "Pinterest"
};

const ALL_PLATFORMS = ["vk", "tiktok", "instagram", "pinterest"];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET") {
      if (url.pathname === "/oauth/vk/start") {
        return handleVkOAuthStart(request, env);
      }

      if (url.pathname === "/oauth/vk/callback") {
        return handleVkOAuthCallback(request, env);
      }

      if (url.pathname === "/setup-webhook") {
        return handleWebhookSetup(request, env);
      }

      if (url.pathname === "/webhook-info") {
        return handleWebhookInfo(env);
      }

      if (url.pathname === "/setup-commands") {
        return handleCommandSetup(request, env);
      }

      if (url.pathname === "/setup-all") {
        return handleSetupAll(request, env);
      }

      return jsonResponse({
        ok: true,
        service: "telegram-bot-pomoshnik",
        message: "Воркер Telegram-бота работает.",
        storage: env.BOT_STATE ? "kv" : "memory",
        endpoints: [
          "/oauth/vk/start?state=...",
          "/oauth/vk/callback",
          "/setup-webhook?token=...",
          "/webhook-info?token=...",
          "/setup-commands?token=...",
          "/setup-all?token=..."
        ]
      });
    }

    if (request.method !== "POST") {
      return jsonResponse({ ok: false, error: "Метод не поддерживается." }, 405);
    }

    if (!env.TELEGRAM_BOT_TOKEN) {
      return jsonResponse(
        { ok: false, error: "Не задан секрет TELEGRAM_BOT_TOKEN." },
        500
      );
    }

    try {
      const update = await request.json();
      await handleTelegramUpdate(update, env);
      return jsonResponse({ ok: true });
    } catch (error) {
      return jsonResponse(
        {
          ok: false,
          error: error instanceof Error ? error.message : "Неизвестная ошибка."
        },
        500
      );
    }
  }
};

async function handleTelegramUpdate(update, env) {
  if (update.callback_query) {
    await handleCallbackQuery(update.callback_query, env);
    return;
  }

  const message = update.message;
  if (!message) return;

  const chatId = message.chat?.id;
  if (!chatId) return;

  const text = (message.text || "").trim();
  const state = await getUserState(env, chatId);

  if (text === "/start") {
    await resetDraft(env, chatId);
    await sendWelcome(env, chatId);
    return;
  }

  if (text === "/help") {
    await sendHelp(env, chatId);
    return;
  }

  if (text === "/connect" || text === "Подключить соцсети") {
    await sendConnectMenu(env, chatId, state);
    return;
  }

  if (text === "/post" || text === "Создать публикацию") {
    await startPostFlow(env, chatId, state);
    return;
  }

  if (message.video) {
    await handleVideoMessage(env, chatId, message, state);
    return;
  }

  if (text && state.flow === "awaiting_caption") {
    await handleCaptionMessage(env, chatId, text, state);
    return;
  }

  await sendMessage(
    env,
    chatId,
    [
      "Пока не поняла это сообщение.",
      "Напиши /start, чтобы увидеть меню, или /post, чтобы начать публикацию."
    ].join("\n")
  );
}

async function handleCallbackQuery(callbackQuery, env) {
  const data = callbackQuery.data || "";
  const chatId = callbackQuery.message?.chat?.id;
  const callbackId = callbackQuery.id;

  if (!chatId || !callbackId) return;

  const state = await getUserState(env, chatId);

  if (data === "connect_vk") {
    await answerCallbackQuery(env, callbackId, "VK будет первым коннектором");
    const oauthState = await createOAuthState(env, "vk", chatId);
    const startUrl = `${getPublicBaseUrl(env)}/oauth/vk/start?state=${encodeURIComponent(oauthState)}`;
    await sendMessage(
      env,
      chatId,
      [
        "Подключение VK будет идти через вход в личный профиль VK.",
        "",
        "Нажми кнопку ниже, чтобы открыть форму входа VK.",
        "После успешного входа я верну тебя в бота и сохраню подключение.",
        "",
        "Если форма пока не откроется, значит нам еще нужно добавить данные VK-приложения в Cloudflare."
      ].join("\n"),
      {
        inline_keyboard: [[{ text: "Открыть форму VK", url: startUrl }]]
      }
    );
    return;
  }

  if (data === "connect_tiktok") {
    await answerCallbackQuery(env, callbackId, "TikTok подключим следующим");
    await sendMessage(
      env,
      chatId,
      [
        "Подключение TikTok запланировано следующим этапом.",
        "Сначала доведем до рабочего состояния связку для VK."
      ].join("\n")
    );
    return;
  }

  if (data === "connect_help") {
    await answerCallbackQuery(env, callbackId, "Показываю следующий план");
    await sendMessage(
      env,
      chatId,
      [
        "План подключения соцсетей такой:",
        "1. VK — вход через личный профиль и выбор сообщества.",
        "2. TikTok — второй коннектор после VK.",
        "3. Потом подключим Instagram и Pinterest."
      ].join("\n")
    );
    return;
  }

  if (data.startsWith("toggle_default_platform:")) {
    const platform = data.split(":")[1];
    await answerCallbackQuery(env, callbackId, `Сохраняю ${SOCIAL_LABELS[platform] || "площадку"} по умолчанию`);
    await toggleDefaultPlatform(env, chatId, state, platform);
    return;
  }

  if (data.startsWith("toggle_platform:")) {
    const platform = data.split(":")[1];
    await answerCallbackQuery(env, callbackId, `Переключаю ${SOCIAL_LABELS[platform] || "площадку"}`);
    await toggleDraftPlatform(env, chatId, state, platform);
    return;
  }

  if (data === "draft_publish") {
    await answerCallbackQuery(env, callbackId, "Готовлю итог публикации");
    await finalizeDraft(env, chatId, state);
    return;
  }

  if (data === "draft_cancel") {
    await answerCallbackQuery(env, callbackId, "Черновик удален");
    await resetDraft(env, chatId);
    await sendMessage(
      env,
      chatId,
      "Черновик публикации очищен. Когда будешь готова, снова нажми /post."
    );
    return;
  }

  await answerCallbackQuery(env, callbackId, "Действие пока не поддерживается");
}

async function sendWelcome(env, chatId) {
  await sendMessage(
    env,
    chatId,
    [
      "Привет. Я бот-помощник для публикации контента в соцсети.",
      "",
      "Что я уже умею:",
      "• принимать команды через Telegram",
      "• вести по шагам создание публикации",
      "• показывать подключение соцсетей",
      "",
      "Команды:",
      "/start — начать",
      "/help — помощь",
      "/connect — подключить соцсети",
      "/post — создать публикацию"
    ].join("\n"),
    {
      keyboard: [
        [{ text: "Подключить соцсети" }, { text: "Создать публикацию" }]
      ],
      resize_keyboard: true
    }
  );
}

async function sendHelp(env, chatId) {
  await sendMessage(
    env,
    chatId,
    [
      "Сейчас бот умеет такой сценарий:",
      "1. Ты нажимаешь /post.",
      "2. Отправляешь видео.",
      "3. Добавляешь текст.",
      "4. Выбираешь площадки.",
      "5. Бот готовит итог и очищает черновик.",
      "",
      "Подключение соцсетей начинаем с /connect."
    ].join("\n")
  );
}

async function sendConnectMenu(env, chatId, state) {
  const connections = state.connections || {};
  const defaults = new Set(state.preferences?.defaultPlatforms || []);
  const statusLines = [
    `VK: ${formatConnectionStatus(connections.vk)}`,
    `TikTok: ${formatConnectionStatus(connections.tiktok)}`,
    `Instagram: ${formatConnectionStatus(connections.instagram)}`,
    `Pinterest: ${formatConnectionStatus(connections.pinterest)}`
  ];

  await sendMessage(
    env,
    chatId,
    [
      "Подключение соцсетей запущено.",
      "",
      "Текущий статус:",
      ...statusLines,
      "",
      `Площадки по умолчанию: ${defaults.size > 0 ? [...defaults].map(formatPlatformLabel).join(", ") : "пока не выбраны"}`,
      "",
      "Верхние кнопки отвечают за подключение соцсетей.",
      "Нижние кнопки сохраняют площадки по умолчанию для будущих публикаций."
    ].join("\n"),
    {
      inline_keyboard: [
        [{ text: "Подключить VK", callback_data: "connect_vk" }],
        [{ text: "Подключить TikTok", callback_data: "connect_tiktok" }],
        [{ text: "Что дальше по подключению", callback_data: "connect_help" }],
        [{ text: renderPlatformButton("vk", defaults), callback_data: "toggle_default_platform:vk" }],
        [{ text: renderPlatformButton("tiktok", defaults), callback_data: "toggle_default_platform:tiktok" }],
        [{ text: renderPlatformButton("instagram", defaults), callback_data: "toggle_default_platform:instagram" }],
        [{ text: renderPlatformButton("pinterest", defaults), callback_data: "toggle_default_platform:pinterest" }]
      ]
    }
  );
}

async function startPostFlow(env, chatId, state) {
  const nextState = {
    ...state,
    flow: "awaiting_video",
    draft: {
      selectedPlatforms: state.preferences?.defaultPlatforms || [],
      videoFileId: "",
      caption: ""
    }
  };

  await saveUserState(env, chatId, nextState);

  await sendMessage(
    env,
    chatId,
    [
      "Начинаем публикацию.",
      "",
      "Пришли одно видео следующим сообщением.",
      "Если у видео уже будет подпись, я возьму ее как текст публикации."
    ].join("\n")
  );
}

async function handleVideoMessage(env, chatId, message, state) {
  if (state.flow !== "awaiting_video") {
    await sendMessage(
      env,
      chatId,
      [
        "Видео получила, но сейчас бот не ждет новый ролик.",
        "Если хочешь начать публикацию, сначала нажми /post."
      ].join("\n")
    );
    return;
  }

  const caption = (message.caption || "").trim();
  const nextState = {
    ...state,
    flow: caption ? "awaiting_platforms" : "awaiting_caption",
    draft: {
      selectedPlatforms: state.draft?.selectedPlatforms || [],
      videoFileId: message.video.file_id,
      caption
    }
  };

  await saveUserState(env, chatId, nextState);

  if (caption) {
    await sendPlatformPicker(env, chatId, nextState.draft);
    return;
  }

  await sendMessage(
    env,
    chatId,
    [
      "Видео получила.",
      "",
      "Теперь пришли текст публикации отдельным сообщением."
    ].join("\n")
  );
}

async function handleCaptionMessage(env, chatId, text, state) {
  const nextState = {
    ...state,
    flow: "awaiting_platforms",
    draft: {
      ...state.draft,
      caption: text
    }
  };

  await saveUserState(env, chatId, nextState);
  await sendPlatformPicker(env, chatId, nextState.draft);
}

async function toggleDraftPlatform(env, chatId, state, platform) {
  if (!state.draft?.videoFileId || !state.draft?.caption) {
    await sendMessage(
      env,
      chatId,
      "Сначала закончим черновик: видео и текст должны быть уже добавлены."
    );
    return;
  }

  const current = new Set(state.draft.selectedPlatforms || []);
  if (current.has(platform)) {
    current.delete(platform);
  } else {
    current.add(platform);
  }

  const nextState = {
    ...state,
    flow: "awaiting_platforms",
    draft: {
      ...state.draft,
      selectedPlatforms: [...current]
    }
  };

  await saveUserState(env, chatId, nextState);
  await sendPlatformPicker(env, chatId, nextState.draft);
}

async function toggleDefaultPlatform(env, chatId, state, platform) {
  if (!ALL_PLATFORMS.includes(platform)) {
    await sendMessage(env, chatId, "Не удалось определить площадку для сохранения.");
    return;
  }

  const current = new Set(state.preferences?.defaultPlatforms || []);
  if (current.has(platform)) {
    current.delete(platform);
  } else {
    current.add(platform);
  }

  const nextState = {
    ...state,
    preferences: {
      ...state.preferences,
      defaultPlatforms: [...current]
    }
  };

  await saveUserState(env, chatId, nextState);
  await sendConnectMenu(env, chatId, nextState);
}

async function finalizeDraft(env, chatId, state) {
  const draft = state.draft || {};

  if (!draft.videoFileId || !draft.caption) {
    await sendMessage(
      env,
      chatId,
      "Черновик пока не готов. Сначала пришли видео и текст через /post."
    );
    return;
  }

  if (!draft.selectedPlatforms || draft.selectedPlatforms.length === 0) {
    await sendMessage(
      env,
      chatId,
      "Сначала выбери хотя бы одну площадку для публикации."
    );
    return;
  }

  await sendMessage(
    env,
    chatId,
    [
      "Черновик собран.",
      "",
      `Площадки: ${draft.selectedPlatforms.map(formatPlatformLabel).join(", ")}`,
      `Текст: ${draft.caption}`,
      "",
      "Настоящую отправку в соцсети я подключу следующим шагом.",
      "Сейчас бот уже собрал весь нужный пакет и очистил временный черновик."
    ].join("\n")
  );

  await resetDraft(env, chatId);
}

async function sendPlatformPicker(env, chatId, draft) {
  const selected = new Set(draft.selectedPlatforms || []);

  await sendMessage(
    env,
    chatId,
    [
      "Черновик почти готов.",
      "",
      `Видео: ${draft.videoFileId ? "получено" : "не получено"}`,
      `Текст: ${draft.caption ? "добавлен" : "не добавлен"}`,
      `Площадки: ${selected.size > 0 ? [...selected].map(formatPlatformLabel).join(", ") : "пока не выбраны"}`,
      "",
      "Нажимай на площадки, чтобы включать и выключать их."
    ].join("\n"),
    {
      inline_keyboard: [
        [{ text: renderPlatformButton("vk", selected), callback_data: "toggle_platform:vk" }],
        [{ text: renderPlatformButton("tiktok", selected), callback_data: "toggle_platform:tiktok" }],
        [{ text: renderPlatformButton("instagram", selected), callback_data: "toggle_platform:instagram" }],
        [{ text: renderPlatformButton("pinterest", selected), callback_data: "toggle_platform:pinterest" }],
        [
          { text: "Подтвердить публикацию", callback_data: "draft_publish" },
          { text: "Отменить", callback_data: "draft_cancel" }
        ]
      ]
    }
  );
}

async function getUserState(env, chatId) {
  const key = getStateKey(chatId);
  const fallback = createDefaultState();

  if (env.BOT_STATE) {
    const raw = await env.BOT_STATE.get(key);
    if (!raw) return fallback;

    try {
      return normalizeState(JSON.parse(raw));
    } catch {
      return fallback;
    }
  }

  const raw = memoryState.get(key);
  return raw ? normalizeState(raw) : fallback;
}

async function saveUserState(env, chatId, state) {
  const key = getStateKey(chatId);
  const normalized = normalizeState(state);

  if (env.BOT_STATE) {
    await env.BOT_STATE.put(key, JSON.stringify(normalized));
    return;
  }

  memoryState.set(key, normalized);
}

async function resetDraft(env, chatId) {
  const state = await getUserState(env, chatId);
  state.flow = "idle";
  state.draft = createEmptyDraft();
  await saveUserState(env, chatId, state);
}

function createDefaultState() {
  return {
    flow: "idle",
    draft: createEmptyDraft(),
    preferences: {
      defaultPlatforms: []
    },
    connections: {
      vk: false,
      tiktok: false,
      instagram: false,
      pinterest: false
    }
  };
}

function createEmptyDraft() {
  return {
    videoFileId: "",
    caption: "",
    selectedPlatforms: []
  };
}

function normalizeState(state) {
  return {
    ...createDefaultState(),
    ...state,
    draft: {
      ...createEmptyDraft(),
      ...(state?.draft || {})
    },
    preferences: {
      ...createDefaultState().preferences,
      ...(state?.preferences || {})
    },
    connections: {
      ...createDefaultState().connections,
      ...(state?.connections || {})
    }
  };
}

function getStateKey(chatId) {
  return `chat:${chatId}`;
}

function getOAuthStateKey(token) {
  return `oauth:${token}`;
}

async function createOAuthState(env, provider, chatId) {
  const token = crypto.randomUUID();
  const key = getOAuthStateKey(token);
  const payload = {
    provider,
    chatId,
    createdAt: Date.now()
  };

  if (env.BOT_STATE) {
    await env.BOT_STATE.put(key, JSON.stringify(payload), { expirationTtl: 900 });
  } else {
    memoryState.set(key, payload);
  }

  return token;
}

async function consumeOAuthState(env, token, remove = true) {
  if (!token) return null;

  const key = getOAuthStateKey(token);

  if (env.BOT_STATE) {
    const raw = await env.BOT_STATE.get(key);
    if (!raw) return null;

    if (remove) {
      await env.BOT_STATE.delete(key);
    }

    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  const value = memoryState.get(key) || null;
  if (remove) {
    memoryState.delete(key);
  }

  return value;
}

function renderPlatformButton(platform, selectedSet) {
  return `${selectedSet.has(platform) ? "✅" : "⬜️"} ${formatPlatformLabel(platform)}`;
}

function formatPlatformLabel(platform) {
  return SOCIAL_LABELS[platform] || platform;
}

function formatConnectionStatus(isConnected) {
  return isConnected ? "подключено" : "не подключено";
}

async function handleVkOAuthStart(request, env) {
  const url = new URL(request.url);
  const stateToken = url.searchParams.get("state") || "";
  const state = await consumeOAuthState(env, stateToken, false);

  if (!state || state.provider !== "vk") {
    return htmlResponse(
      buildSimpleHtml(
        "Подключение VK",
        "Ссылка на подключение устарела или недействительна. Вернись в бота и снова нажми «Подключить VK»."
      ),
      400
    );
  }

  if (!env.VK_CLIENT_ID) {
    return htmlResponse(
      buildSimpleHtml(
        "Подключение VK",
        "Форма VK почти готова, но в Cloudflare пока не задан секрет VK_CLIENT_ID."
      ),
      500
    );
  }

  const redirectUri = `${getPublicBaseUrl(env)}/oauth/vk/callback`;
  const authUrl = new URL("https://oauth.vk.com/authorize");
  authUrl.searchParams.set("client_id", env.VK_CLIENT_ID);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "groups,wall,photos,video,offline");
  authUrl.searchParams.set("v", "5.199");
  authUrl.searchParams.set("state", stateToken);

  return Response.redirect(authUrl.toString(), 302);
}

async function handleVkOAuthCallback(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code") || "";
  const stateToken = url.searchParams.get("state") || "";
  const error = url.searchParams.get("error") || "";
  const errorDescription = url.searchParams.get("error_description") || "";
  const oauthState = await consumeOAuthState(env, stateToken, true);

  if (!oauthState || oauthState.provider !== "vk") {
    return htmlResponse(
      buildSimpleHtml(
        "Подключение VK",
        "Не удалось проверить состояние авторизации. Вернись в бота и начни подключение заново."
      ),
      400
    );
  }

  const chatId = oauthState.chatId;

  if (error) {
    await sendMessage(
      env,
      chatId,
      `Подключение VK прервано: ${errorDescription || error}`
    );

    return htmlResponse(
      buildSimpleHtml(
        "Подключение VK",
        `Подключение прервано: ${errorDescription || error}. Можно вернуться в Telegram и попробовать снова.`
      ),
      400
    );
  }

  if (!code) {
    return htmlResponse(
      buildSimpleHtml(
        "Подключение VK",
        "VK не вернул код авторизации. Вернись в бота и попробуй еще раз."
      ),
      400
    );
  }

  if (!env.VK_CLIENT_ID || !env.VK_CLIENT_SECRET) {
    const state = await getUserState(env, chatId);
    state.connections.vk = true;
    state.connectionsMeta = {
      ...(state.connectionsMeta || {}),
      vk: {
        status: "code_received",
        code
      }
    };
    await saveUserState(env, chatId, state);

    await sendMessage(
      env,
      chatId,
      [
        "VK вернул код авторизации.",
        "Чтобы завершить подключение автоматически, в Cloudflare еще нужно добавить `VK_CLIENT_ID` и `VK_CLIENT_SECRET`."
      ].join("\n")
    );

    return htmlResponse(
      buildSimpleHtml(
        "Подключение VK",
        "Код авторизации получен. Для полного завершения подключения в воркер нужно добавить `VK_CLIENT_ID` и `VK_CLIENT_SECRET`."
      )
    );
  }

  const tokenResult = await exchangeVkCodeForToken(env, code);
  if (!tokenResult.ok) {
    await sendMessage(
      env,
      chatId,
      `Подключение VK не завершилось: ${tokenResult.error}`
    );

    return htmlResponse(
      buildSimpleHtml("Подключение VK", `Не удалось обменять код на токен: ${tokenResult.error}`),
      500
    );
  }

  const state = await getUserState(env, chatId);
  state.connections.vk = true;
  state.connectionsMeta = {
    ...(state.connectionsMeta || {}),
    vk: {
      status: "connected",
      userId: tokenResult.userId || null,
      accessToken: tokenResult.accessToken
    }
  };
  await saveUserState(env, chatId, state);

  await sendMessage(
    env,
    chatId,
    [
      "VK подключен.",
      "",
      "Следующим шагом я добавлю получение списка сообществ и выбор нужного сообщества прямо в боте."
    ].join("\n")
  );

  return htmlResponse(
    buildSimpleHtml(
      "Подключение VK",
      "VK успешно подключен. Можно вернуться в Telegram и продолжать настройку."
    )
  );
}

async function exchangeVkCodeForToken(env, code) {
  const redirectUri = `${getPublicBaseUrl(env)}/oauth/vk/callback`;
  const tokenUrl = new URL("https://oauth.vk.com/access_token");
  tokenUrl.searchParams.set("client_id", env.VK_CLIENT_ID);
  tokenUrl.searchParams.set("client_secret", env.VK_CLIENT_SECRET);
  tokenUrl.searchParams.set("redirect_uri", redirectUri);
  tokenUrl.searchParams.set("code", code);

  const response = await fetch(tokenUrl.toString());
  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.error) {
    return {
      ok: false,
      error: data.error_description || data.error || "VK не вернул токен"
    };
  }

  return {
    ok: true,
    accessToken: data.access_token,
    userId: data.user_id || null
  };
}

function getPublicBaseUrl(env) {
  return env.PUBLIC_BASE_URL || "https://botpomoshnik.magarinikott.workers.dev";
}

function buildSimpleHtml(title, text) {
  return `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escapeHtml(title)}</title>
    <style>
      body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f6f2ea;color:#1f1a17;margin:0;padding:32px}
      .card{max-width:640px;margin:60px auto;background:#fffaf2;border:1px solid #e9dcc7;border-radius:24px;padding:28px;box-shadow:0 18px 60px rgba(37,24,12,.08)}
      h1{margin:0 0 16px;font-size:32px;line-height:1.1}
      p{margin:0;font-size:18px;line-height:1.6}
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(text)}</p>
    </div>
  </body>
</html>`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function htmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8"
    }
  });
}

async function handleWebhookSetup(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");

  if (!env.ADMIN_TOKEN) {
    return jsonResponse(
      { ok: false, error: "Не задан секрет ADMIN_TOKEN." },
      500
    );
  }

  if (token !== env.ADMIN_TOKEN) {
    return jsonResponse({ ok: false, error: "Доступ запрещен." }, 403);
  }

  const webhookUrl = `${url.origin}/`;
  const data = await resetWebhook(env, webhookUrl);

  return jsonResponse(
    {
      ok: data.ok !== false,
      webhook_url: webhookUrl,
      telegram: data
    },
    data.ok !== false ? 200 : 500
  );
}

async function handleWebhookInfo(env) {
  const response = await fetch(getTelegramApiUrl(env, "getWebhookInfo"));
  const data = await response.json().catch(() => ({}));

  return jsonResponse(
    {
      ok: response.ok && data.ok !== false,
      telegram: data
    },
    response.ok ? 200 : 500
  );
}

async function handleCommandSetup(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");

  if (!env.ADMIN_TOKEN) {
    return jsonResponse(
      { ok: false, error: "Не задан секрет ADMIN_TOKEN." },
      500
    );
  }

  if (token !== env.ADMIN_TOKEN) {
    return jsonResponse({ ok: false, error: "Доступ запрещен." }, 403);
  }

  const response = await fetch(getTelegramApiUrl(env, "setMyCommands"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ commands: COMMANDS })
  });

  const data = await response.json().catch(() => ({}));

  return jsonResponse(
    {
      ok: response.ok && data.ok !== false,
      telegram: data
    },
    response.ok ? 200 : 500
  );
}

async function handleSetupAll(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");

  if (!env.ADMIN_TOKEN) {
    return jsonResponse(
      { ok: false, error: "Не задан секрет ADMIN_TOKEN." },
      500
    );
  }

  if (token !== env.ADMIN_TOKEN) {
    return jsonResponse({ ok: false, error: "Доступ запрещен." }, 403);
  }

  const webhookUrl = `${url.origin}/`;
  const webhookData = await resetWebhook(env, webhookUrl);

  const commandsResponse = await fetch(getTelegramApiUrl(env, "setMyCommands"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ commands: COMMANDS })
  });

  const commandsData = await commandsResponse.json().catch(() => ({}));
  const ok =
    commandsResponse.ok &&
    webhookData.ok !== false &&
    commandsData.ok !== false;

  return jsonResponse(
    {
      ok,
      webhook: webhookData,
      commands: commandsData
    },
    ok ? 200 : 500
  );
}

async function resetWebhook(env, webhookUrl) {
  const deleteResponse = await fetch(getTelegramApiUrl(env, "deleteWebhook"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      drop_pending_updates: false
    })
  });

  const deleteData = await deleteResponse.json().catch(() => ({}));
  if (!deleteResponse.ok || deleteData.ok === false) {
    return deleteData;
  }

  const setResponse = await fetch(getTelegramApiUrl(env, "setWebhook"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      url: webhookUrl,
      allowed_updates: ["message", "callback_query"]
    })
  });

  return setResponse.json().catch(() => ({}));
}

async function sendMessage(env, chatId, text, replyMarkup) {
  const payload = {
    chat_id: chatId,
    text
  };

  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }

  const response = await fetch(getTelegramApiUrl(env, "sendMessage"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.description || "Не удалось отправить сообщение в Telegram.");
  }
}

async function answerCallbackQuery(env, callbackQueryId, text) {
  const response = await fetch(getTelegramApiUrl(env, "answerCallbackQuery"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      callback_query_id: callbackQueryId,
      text
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.description || "Не удалось обработать нажатие кнопки.");
  }
}

function getTelegramApiUrl(env, method) {
  return `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8"
    }
  });
}
