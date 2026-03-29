from __future__ import annotations

import json
import mimetypes
import traceback
from dataclasses import dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib import error, parse, request


BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
STATE_FILE = DATA_DIR / "state.json"
VK_API_VERSION = "5.199"


def ensure_state_file() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not STATE_FILE.exists():
      STATE_FILE.write_text(
          json.dumps(
              {
                  "networks": {"vk": False},
                  "connection_details": {"vk": None},
                  "secrets": {"vk": None},
              },
              ensure_ascii=False,
              indent=2,
          ),
          encoding="utf-8",
      )


def load_state() -> dict[str, Any]:
    ensure_state_file()
    return json.loads(STATE_FILE.read_text(encoding="utf-8"))


def save_state(state: dict[str, Any]) -> None:
    STATE_FILE.write_text(
        json.dumps(state, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def sanitize_state(state: dict[str, Any]) -> dict[str, Any]:
    return {
        "networks": state.get("networks", {"vk": False}),
        "connectionDetails": state.get("connection_details", {"vk": None}),
    }


def normalize_group_id(group_id: str) -> str:
    value = group_id.strip()
    value = value.removeprefix("https://vk.com/")
    value = value.removeprefix("http://vk.com/")
    value = value.removeprefix("vk.com/")
    value = value.removeprefix("club")
    value = value.removeprefix("public")
    return value.lstrip("-").strip("/")


def mask_token(token: str) -> str:
    if len(token) <= 8:
        return "*" * len(token)
    return f"{token[:4]}...{token[-4:]}"


@dataclass
class VkValidationResult:
    ok: bool
    community_name: str | None = None
    error: str | None = None


def vk_api_call(method: str, params: dict[str, Any]) -> dict[str, Any]:
    query = dict(params)
    query["v"] = VK_API_VERSION
    url = f"https://api.vk.com/method/{method}?{parse.urlencode(query)}"

    try:
        with request.urlopen(url, timeout=10) as response:
            return json.loads(response.read().decode("utf-8"))
    except error.HTTPError as exc:
        try:
            return json.loads(exc.read().decode("utf-8"))
        except Exception:
            return {"error": {"error_msg": f"VK API HTTP error: {exc.code}."}}
    except Exception as exc:
        return {"error": {"error_msg": f"Не удалось связаться с VK API: {exc}."}}


def validate_vk_connection(group_id: str, access_token: str) -> VkValidationResult:
    permissions_payload = vk_api_call(
        "groups.getTokenPermissions",
        {
            "access_token": access_token,
        },
    )

    if "error" in permissions_payload:
        message = permissions_payload["error"].get("error_msg") or "VK вернул ошибку."
        if "invalid access_token" in message:
            message = (
                "VK не принял токен сообщества. Обычно это значит, что вставлен не полный "
                "токен, а его сокращенный вид из списка ключей, или токен скопирован с ошибкой."
            )
        return VkValidationResult(ok=False, error=message)

    payload = vk_api_call(
        "groups.getById",
        {
            "group_id": group_id,
            "access_token": access_token,
        },
    )

    if "error" in payload:
        message = payload["error"].get("error_msg") or "VK вернул ошибку."
        return VkValidationResult(ok=False, error=message)

    groups = payload.get("response") or []
    if not groups:
        return VkValidationResult(ok=False, error="Сообщество не найдено.")

    community_name = groups[0].get("name") or "VK community"
    return VkValidationResult(ok=True, community_name=community_name)


def validate_vk_publication_capabilities() -> list[str]:
    return [
        (
            "По официальной документации VK метод wall.post требует ключ доступа пользователя "
            "Standalone-приложения с правом wall, которое выдается в исключительных случаях "
            "через поддержку VK."
        ),
        (
            "По официальной документации VK метод video.save также требует ключ доступа "
            "пользователя с правом video, которое тоже выдается через поддержку."
        ),
    ]


class PulsePostHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        try:
            if self.path == "/api/state":
                return self.handle_api_state()
            if self.path.split("?", 1)[0] == "/vk-setup":
                return self.render_vk_setup_page()
            return self.serve_file()
        except Exception as exc:
            return self.handle_unexpected_error(exc)

    def do_HEAD(self) -> None:
        if self.path == "/api/state":
            state = load_state()
            body = json.dumps(sanitize_state(state), ensure_ascii=False).encode("utf-8")
            return self.send_head_response(
                HTTPStatus.OK, "application/json; charset=utf-8", len(body)
            )
        return self.serve_file(head_only=True)

    def do_POST(self) -> None:
        try:
            if self.path == "/api/vk/connect":
                return self.handle_vk_connect()
            if self.path == "/vk-connect-form":
                return self.handle_vk_connect_form()
            self.send_error(HTTPStatus.NOT_FOUND, "Route not found")
        except Exception as exc:
            return self.handle_unexpected_error(exc)

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_cors_headers()
        self.end_headers()

    def do_DELETE(self) -> None:
        try:
            if self.path == "/api/vk/connect":
                return self.handle_vk_disconnect()
            self.send_error(HTTPStatus.NOT_FOUND, "Route not found")
        except Exception as exc:
            return self.handle_unexpected_error(exc)

    def log_message(self, format: str, *args: Any) -> None:
        return

    def handle_api_state(self) -> None:
        state = load_state()
        self.send_json(HTTPStatus.OK, sanitize_state(state))

    def handle_vk_connect(self) -> None:
        body = self.read_json_body()
        if body is None:
            return

        community_name = str(body.get("communityName", "")).strip()
        group_id = normalize_group_id(str(body.get("groupId", "")))
        access_token = str(body.get("accessToken", "")).strip()

        if not community_name or not group_id or not access_token:
            self.send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "Заполни название сообщества, group id и токен."},
            )
            return

        validation = validate_vk_connection(group_id, access_token)
        if not validation.ok:
            self.send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": validation.error or "VK подключить не удалось."},
            )
            return

        state = load_state()
        state["networks"]["vk"] = True
        state["connection_details"]["vk"] = {
            "communityName": community_name,
            "groupId": group_id,
            "verifiedName": validation.community_name,
            "accessTokenMasked": mask_token(access_token),
        }
        state["secrets"]["vk"] = {"accessToken": access_token}
        save_state(state)

        self.send_json(
            HTTPStatus.OK,
            {
                "message": f"VK подключен. Подтверждено сообщество: {validation.community_name}.",
                "state": sanitize_state(state),
            },
        )

    def handle_vk_disconnect(self) -> None:
        state = load_state()
        state["networks"]["vk"] = False
        state["connection_details"]["vk"] = None
        state["secrets"]["vk"] = None
        save_state(state)

        self.send_json(
            HTTPStatus.OK,
            {"message": "Подключение VK удалено.", "state": sanitize_state(state)},
        )

    def handle_vk_connect_form(self) -> None:
        body = self.read_form_body()
        community_name = str(body.get("communityName", "")).strip()
        group_id = normalize_group_id(str(body.get("groupId", "")))
        access_token = str(body.get("accessToken", "")).strip()

        if not community_name or not group_id or not access_token:
            return self.render_vk_setup_page(
                "Заполни название сообщества, group id и токен.", community_name, group_id
            )

        validation = validate_vk_connection(group_id, access_token)
        if not validation.ok:
            return self.render_vk_setup_page(
                validation.error or "VK подключить не удалось.", community_name, group_id
            )

        state = load_state()
        state["networks"]["vk"] = True
        state["connection_details"]["vk"] = {
            "communityName": community_name,
            "groupId": group_id,
            "verifiedName": validation.community_name,
            "accessTokenMasked": mask_token(access_token),
        }
        state["secrets"]["vk"] = {"accessToken": access_token}
        save_state(state)

        return self.render_vk_setup_page(
            f"VK подключен. Подтверждено сообщество: {validation.community_name}.",
            community_name,
            group_id,
            is_success=True,
        )

    def serve_file(self, head_only: bool = False) -> None:
        path = self.path.split("?", 1)[0]
        relative_path = "index.html" if path in {"/", ""} else path.lstrip("/")
        target = (BASE_DIR / relative_path).resolve()

        if BASE_DIR not in target.parents and target != BASE_DIR:
            self.send_error(HTTPStatus.FORBIDDEN, "Forbidden")
            return

        if not target.exists() or target.is_dir():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return

        mime_type, _ = mimetypes.guess_type(str(target))
        self.send_head_response(
            HTTPStatus.OK, mime_type or "application/octet-stream", target.stat().st_size
        )
        if not head_only:
            self.wfile.write(target.read_bytes())

    def read_json_body(self) -> dict[str, Any] | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0

        raw = self.rfile.read(length) if length else b""
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Некорректный JSON."})
            return None

    def read_form_body(self) -> dict[str, str]:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        raw = self.rfile.read(length) if length else b""
        parsed = parse.parse_qs(raw.decode("utf-8"))
        return {key: values[0] for key, values in parsed.items()}

    def send_json(self, status: HTTPStatus, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_head_response(status, "application/json; charset=utf-8", len(body))
        self.wfile.write(body)

    def send_head_response(self, status: HTTPStatus, content_type: str, length: int) -> None:
        self.send_response(status)
        self.send_cors_headers()
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.end_headers()

    def send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def render_vk_setup_page(
        self,
        message: str = "",
        community_name: str = "",
        group_id: str = "",
        is_success: bool = False,
    ) -> None:
        status_color = "#1f8a5b" if is_success else "#214c72"
        html = f"""<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>VK Setup</title>
  <style>
    body {{
      margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif;
      background: #f5efe4; color: #231b15;
    }}
    .wrap {{
      max-width: 620px; margin: 40px auto; padding: 24px;
      background: #fffaf1; border-radius: 24px; box-shadow: 0 24px 60px rgba(47,36,20,.12);
    }}
    h1 {{ margin: 0 0 20px; }}
    label {{ display: block; font-weight: 700; margin: 16px 0 8px; }}
    input {{
      width: 100%; min-height: 52px; padding: 0 16px; box-sizing: border-box;
      border: 1px solid rgba(42,34,24,.12); border-radius: 16px; font: inherit;
    }}
    .actions {{ display: flex; gap: 12px; margin-top: 20px; flex-wrap: wrap; }}
    button, a {{
      display: inline-flex; align-items: center; justify-content: center;
      min-height: 48px; padding: 0 18px; border-radius: 999px; font: inherit;
      font-weight: 700; text-decoration: none; border: 1px solid rgba(42,34,24,.1);
    }}
    button {{ background: #d85f3d; color: #fff; border-color: transparent; cursor: pointer; }}
    a {{ color: #231b15; background: rgba(255,255,255,.7); }}
    .msg {{ min-height: 24px; margin-top: 14px; color: {status_color}; font-weight: 700; }}
    .hint {{ color: #6d6258; }}
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Подключить VK</h1>
    <p class="hint">Заполни форму обычным способом, без всплывающих окон. Это надежнее для Safari.</p>
    <form method="post" action="/vk-connect-form">
      <label for="communityName">Название сообщества</label>
      <input id="communityName" name="communityName" value="{escape_html(community_name)}" required />
      <label for="groupId">ID сообщества</label>
      <input id="groupId" name="groupId" value="{escape_html(group_id)}" placeholder="Например, 227649831" required />
      <label for="accessToken">Токен сообщества</label>
      <input id="accessToken" name="accessToken" type="password" required />
      <p class="hint">Можно вставить ID как число, `club123456` или ссылку на сообщество.</p>
      <div class="msg">{escape_html(message)}</div>
      <div class="actions">
        <button type="submit">Подключить VK</button>
        <a href="/">Назад</a>
      </div>
    </form>
  </div>
</body>
</html>"""
        body = html.encode("utf-8")
        self.send_head_response(HTTPStatus.OK, "text/html; charset=utf-8", len(body))
        self.wfile.write(body)

    def handle_unexpected_error(self, exc: Exception) -> None:
        traceback.print_exc()
        message = f"Внутренняя ошибка сервера: {exc}"
        path = self.path.split("?", 1)[0]
        if path == "/api/vk/connect":
          self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": message})
          return
        self.render_vk_setup_page(message)


def escape_html(value: str) -> str:
    return (
        str(value)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&#39;")
    )


def run() -> None:
    ensure_state_file()
    server = ThreadingHTTPServer(("0.0.0.0", 8000), PulsePostHandler)
    print("PulsePost server running on http://127.0.0.1:8000")
    server.serve_forever()


if __name__ == "__main__":
    run()
