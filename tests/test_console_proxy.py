"""Static contract for the TLS console/API serving layer (issue #578)."""

from __future__ import annotations

from pathlib import Path

import yaml


_ROOT = Path(__file__).resolve().parents[1]
_UTILITIES = _ROOT / "infra" / "utilities"
_CONFIG = (_UTILITIES / "nginx" / "console.conf").read_text(encoding="utf-8")


def test_console_tls_server_emits_browser_security_headers() -> None:
    assert "listen 3080 ssl;" in _CONFIG
    assert "add_header Content-Security-Policy" in _CONFIG
    assert "frame-ancestors 'none'" in _CONFIG
    assert 'add_header X-Frame-Options "DENY" always;' in _CONFIG
    assert 'add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;' in _CONFIG
    assert "connect-src 'self' https: wss:" in _CONFIG


def test_console_and_api_tls_listeners_preserve_spa_and_sse() -> None:
    assert "try_files $uri $uri/ /index.html;" in _CONFIG
    assert "listen 8000 ssl;" in _CONFIG
    assert "proxy_pass http://api:8000;" in _CONFIG
    assert "proxy_buffering off;" in _CONFIG
    assert "proxy_read_timeout 3600s;" in _CONFIG
    assert 'proxy_set_header X-Forwarded-Proto https;' in _CONFIG


def test_console_overlay_mounts_actual_config_and_publishes_tls_ports() -> None:
    document = yaml.safe_load((_UTILITIES / "docker-compose.console.yml").read_text(encoding="utf-8"))
    proxy = document["services"]["console-proxy"]

    assert proxy["ports"] == ["${AILA_CONSOLE_PORT:-3080}:3080", "${AILA_API_TLS_PORT:-8000}:8000"]
    assert "./nginx/console.conf:/etc/nginx/conf.d/default.conf:ro" in proxy["volumes"]
    assert "../../frontend/dist:/usr/share/nginx/html:ro" in proxy["volumes"]
    assert proxy["depends_on"] == ["api"]
