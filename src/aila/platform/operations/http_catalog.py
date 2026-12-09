"""Automatic FastAPI/OpenAPI operation discovery."""
from __future__ import annotations

import inspect
import re
from typing import Any

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, StreamingResponse
from fastapi.routing import APIRoute
from starlette.routing import Mount, Route, WebSocketRoute

from aila.platform.modules.protocol import ModuleRouteSpec

from .catalog import OperationCatalog
from .models import (
    HttpOperationBinding,
    OperationDelivery,
    OperationDescriptor,
    OperationRisk,
)
from .policy import (
    http_schema_contains_sensitive_data,
    resolve_json_schema,
)

__all__ = ["HttpDescriptorFactory", "discover_http_operations"]

_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"})
_JSON_CONTENT = "application/json"
_SECRET_PATH_PARTS = frozenset({"credentials", "credential", "secrets", "secret"})
_PATH_CONVERTER = re.compile(r"\{([^}:]+):([^}]+)\}")
_ROLE_LEVELS = {"reader": 0, "operator": 1, "admin": 2}


class HttpDescriptorFactory:
    """Translate mounted routes into self-contained trusted descriptors."""

    def __init__(
        self,
        app: FastAPI,
        module_prefixes: list[tuple[str, str]],
    ):
        self.app = app
        self.module_prefixes = sorted(
            module_prefixes, key=lambda item: len(item[0]), reverse=True
        )
        self.openapi = app.openapi()

    def module_for_path(self, path: str) -> str:
        for prefix, module_id in self.module_prefixes:
            normalized = prefix.rstrip("/") or "/"
            if path == normalized or path.startswith(normalized + "/"):
                return module_id
        return "platform"

    def descriptors(self, catalog: OperationCatalog) -> None:
        for route in self.app.routes:
            if isinstance(route, APIRoute):
                for method in sorted(route.methods or ()):
                    if method not in _METHODS:
                        continue
                    catalog.route_total += 1
                    source = f"{method} {route.path}"
                    document = self._operation_document(route, method)
                    if document is None:
                        reason = self._exclusion_reason(route.path, None, None)
                        catalog.exclude(
                            source,
                            "http",
                            reason or "not_in_openapi",
                            self.module_for_path(route.path),
                        )
                        continue
                    try:
                        descriptor = self._descriptor(route, method, document)
                    except (TypeError, ValueError, KeyError) as exc:
                        catalog.unclassified.append(f"{source}: {type(exc).__name__}")
                        continue
                    if descriptor is None:
                        continue
                    reason = self._exclusion_reason(
                        route.path, descriptor.input_schema, descriptor.output_schema
                    )
                    if reason:
                        catalog.exclude(
                            source,
                            "http",
                            reason,
                            descriptor.module_id,
                        )
                    else:
                        catalog.add(descriptor, source)
                continue
            if isinstance(route, WebSocketRoute):
                catalog.route_total += 1
                catalog.exclude(
                    f"WEBSOCKET {route.path}",
                    "route",
                    "protocol_upgrade",
                    self.module_for_path(route.path),
                )
            elif isinstance(route, Route):
                catalog.route_total += 1
                methods = ",".join(sorted(route.methods or ())) or "ROUTE"
                catalog.exclude(
                    f"{methods} {route.path}",
                    "route",
                    "documentation_or_protocol_surface",
                    self.module_for_path(route.path),
                )
            elif isinstance(route, Mount):
                catalog.route_total += 1
                catalog.exclude(
                    f"MOUNT {route.path}",
                    "route",
                    "mounted_non_operation_application",
                    self.module_for_path(route.path),
                )
            else:
                catalog.route_total += 1
                catalog.unclassified.append(f"ROUTE {route!r}")

    def _operation_document(
        self, route: APIRoute, method: str
    ) -> dict[str, Any] | None:
        if not route.include_in_schema:
            return None
        path_document = self.openapi.get("paths", {}).get(route.path_format, {})
        document = path_document.get(method.lower())
        return document if isinstance(document, dict) else None

    def _descriptor(
        self, route: APIRoute, method: str, document: dict[str, Any]
    ) -> OperationDescriptor | None:
        input_schema = self._input_schema(document)
        output_schema = self._output_schema(document)
        delivery = self._delivery(route, document, output_schema)
        risk = self._risk(method, document)
        required_role = self._required_role(route)
        requires_auth = self._requires_auth(route)
        if required_role is None and requires_auth:
            required_role = "reader"
        operation_id = str(document.get("operationId") or route.unique_id)
        if len(route.methods or ()) > 1:
            operation_id = f"{operation_id}_{method.lower()}"
        description = str(document.get("description") or "")
        summary = str(document.get("summary") or route.name or f"{method} {route.path}")
        examples = document.get("x-aila-examples")
        success_status = self._success_status(document)
        if success_status == "202" and delivery == "json":
            delivery = "task"
        path_converters = {
            match.group(1): match.group(2)
            for match in _PATH_CONVERTER.finditer(route.path)
        }
        return OperationDescriptor(
            operation_id=f"http:{operation_id}",
            origin="http",
            module_id=self.module_for_path(route.path),
            summary=summary,
            description=description,
            examples=[str(item) for item in examples] if isinstance(examples, list) else [],
            input_schema=input_schema,
            output_schema=output_schema,
            risk=risk,
            delivery=delivery,
            required_role=required_role,
            presentation=self._presentation(delivery, method, output_schema),
            binding=HttpOperationBinding(method=method, path=route.path_format),
            approval=(
                "never"
                if risk == "read"
                else "always"
                if risk in {"destructive", "sensitive"}
                else "consequential"
            ),
            requires_auth=requires_auth,
            idempotency_supported=method == "POST",
            idempotency_required=method == "POST",
            provider_state={
                "route_name": route.name,
                "path_converters": path_converters,
            },
        )

    def _input_schema(self, document: dict[str, Any]) -> dict[str, Any]:
        path_properties: dict[str, Any] = {}
        query_properties: dict[str, Any] = {}
        path_required: list[str] = []
        query_required: list[str] = []
        for parameter in document.get("parameters", []):
            resolved_parameter = resolve_json_schema(parameter, self.openapi)
            if not isinstance(resolved_parameter, dict):
                continue
            location = resolved_parameter.get("in")
            if location not in {"path", "query"}:
                continue
            name = str(resolved_parameter.get("name") or "")
            if not name:
                continue
            schema = resolve_json_schema(resolved_parameter.get("schema", {}), self.openapi)
            target = path_properties if location == "path" else query_properties
            target[name] = schema
            if resolved_parameter.get("required") is True:
                (path_required if location == "path" else query_required).append(name)
        properties: dict[str, Any] = {}
        required: list[str] = []
        if path_properties:
            properties["path"] = {
                "type": "object",
                "properties": path_properties,
                "required": sorted(path_required),
                "additionalProperties": False,
            }
            required.append("path")
        if query_properties:
            properties["query"] = {
                "type": "object",
                "properties": query_properties,
                "required": sorted(query_required),
                "additionalProperties": False,
            }
        body = self._request_body_schema(document)
        if body is not None:
            properties["body"] = body
            if document.get("requestBody", {}).get("required") is True:
                required.append("body")
        return {
            "type": "object",
            "properties": properties,
            "required": required,
            "additionalProperties": False,
        }

    def _request_body_schema(self, document: dict[str, Any]) -> dict[str, Any] | None:
        request_body = resolve_json_schema(document.get("requestBody"), self.openapi)
        if not isinstance(request_body, dict):
            return None
        content = request_body.get("content", {})
        if not isinstance(content, dict):
            return None
        media = self._preferred_content(content, request=True)
        if media is None:
            return None
        schema = resolve_json_schema(content.get(media, {}).get("schema", {}), self.openapi)
        return schema if isinstance(schema, dict) else {}

    def _output_schema(self, document: dict[str, Any]) -> dict[str, Any] | None:
        responses = document.get("responses", {})
        if not isinstance(responses, dict):
            return None
        status_code = self._success_status(document)
        response = resolve_json_schema(responses.get(status_code), self.openapi)
        if not isinstance(response, dict):
            return None
        content = response.get("content", {})
        if not isinstance(content, dict) or not content:
            return None
        media = self._preferred_content(content, request=False)
        if media is None:
            return None
        schema = resolve_json_schema(content.get(media, {}).get("schema", {}), self.openapi)
        return schema if isinstance(schema, dict) else {}

    @staticmethod
    def _success_status(document: dict[str, Any]) -> str:
        responses = document.get("responses", {})
        codes = [
            str(code)
            for code in responses
            if str(code).startswith("2") and str(code)[1:].isdigit()
        ]
        return sorted(codes)[0] if codes else "default"

    @staticmethod
    def _preferred_content(content: dict[str, Any], *, request: bool) -> str | None:
        if _JSON_CONTENT in content:
            return _JSON_CONTENT
        for media in content:
            if media.endswith("+json"):
                return media
        if request:
            for media in ("multipart/form-data", "application/x-www-form-urlencoded", "application/octet-stream"):
                if media in content:
                    return media
            return next(iter(content), None)
        for media in (
            "text/event-stream",
            "application/octet-stream",
            "application/pdf",
            "text/csv",
            "text/html",
        ):
            if media in content:
                return media
        return next(iter(content), None)

    def _delivery(
        self,
        route: APIRoute,
        document: dict[str, Any],
        output_schema: dict[str, Any] | None,
    ) -> OperationDelivery:
        extension = document.get("x-aila-delivery")
        if extension in {"json", "task", "upload", "stream", "download", "ui"}:
            return extension
        request_body = resolve_json_schema(document.get("requestBody"), self.openapi)
        request_content = request_body.get("content", {}) if isinstance(request_body, dict) else {}
        if any(media in request_content for media in ("multipart/form-data", "application/octet-stream")):
            return "upload"
        if request_content and not any(
            media == _JSON_CONTENT or media.endswith("+json")
            for media in request_content
        ):
            return "ui"
        response_class = route.response_class
        if not inspect.isclass(response_class):
            response_class = getattr(response_class, "value", None)
        if inspect.isclass(response_class):
            if issubclass(response_class, (HTMLResponse, RedirectResponse)):
                return "ui"
            if issubclass(response_class, FileResponse):
                return "download"
            if issubclass(response_class, StreamingResponse):
                return "download" if self._path_hint(route.path, "download") else "stream"
        responses = document.get("responses", {})
        response = responses.get(self._success_status(document), {})
        content = response.get("content", {}) if isinstance(response, dict) else {}
        if isinstance(content, dict):
            if "text/html" in content:
                return "ui"
            if "text/event-stream" in content:
                return "stream"
            non_json = [
                media
                for media in content
                if media != _JSON_CONTENT and not media.endswith("+json")
            ]
            if non_json:
                return "download"
        if output_schema and self._schema_is_binary(output_schema):
            return "download"
        return "json"

    @staticmethod
    def _schema_is_binary(schema: dict[str, Any]) -> bool:
        if schema.get("format") in {"binary", "byte"}:
            return True
        return any(
            isinstance(value, dict) and HttpDescriptorFactory._schema_is_binary(value)
            for value in schema.values()
        )

    def _risk(self, method: str, document: dict[str, Any]) -> OperationRisk:
        extension = document.get("x-aila-risk")
        if extension in {"read", "write", "destructive", "external", "sensitive"}:
            return extension
        if method in {"GET", "HEAD", "OPTIONS"}:
            return "read"
        if method == "DELETE":
            return "destructive"
        return "write"

    @staticmethod
    def _presentation(
        delivery: OperationDelivery,
        method: str,
        output_schema: dict[str, Any] | None,
    ) -> str | None:
        if delivery == "download":
            return "download"
        if delivery == "task":
            return "progress"
        if delivery in {"stream", "upload", "ui"}:
            return delivery
        if output_schema and output_schema.get("type") == "array":
            return "table"
        if method in {"GET", "HEAD"}:
            return "structured"
        return None

    def _required_role(self, route: APIRoute) -> str | None:
        required = self._dependency_role(route)
        path = route.path.casefold()
        if path.startswith("/admin/") or "/admin/" in path:
            required = "admin"
        return required

    def _dependency_role(self, dependant: Any) -> str | None:
        best: str | None = None
        seen: set[int] = set()

        def visit(node: Any) -> None:
            nonlocal best
            if id(node) in seen:
                return
            seen.add(id(node))
            call = getattr(node, "call", None)
            for role in self._closure_roles(call):
                if best is None or _ROLE_LEVELS[role] > _ROLE_LEVELS[best]:
                    best = role
            for child in getattr(node, "dependencies", []):
                visit(child)

        visit(getattr(dependant, "dependant", dependant))
        return best

    @staticmethod
    def _closure_roles(call: Any) -> list[str]:
        closure = getattr(call, "__closure__", None) or ()
        roles: list[str] = []
        for cell in closure:
            try:
                value = cell.cell_contents
            except ValueError:
                continue
            if isinstance(value, str) and value in _ROLE_LEVELS:
                roles.append(value)
        return roles

    def _requires_auth(self, route: APIRoute) -> bool:
        seen: set[int] = set()

        def visit(node: Any) -> bool:
            if id(node) in seen:
                return False
            seen.add(id(node))
            call = getattr(node, "call", None)
            name = getattr(call, "__name__", "")
            if name in {"require_user_or_api_key", "require_api_key", "check_role", "_real_user"}:
                return True
            return any(visit(child) for child in getattr(node, "dependencies", []))

        return visit(route.dependant)

    @staticmethod
    def _exclusion_reason(
        path: str,
        input_schema: dict[str, Any] | None,
        output_schema: dict[str, Any] | None,
    ) -> str | None:
        normalized = path.casefold()
        parts = {part for part in re.split(r"[/{}]+", normalized) if part}
        if normalized.startswith("/operations"):
            return "recursive_operation_catalog"
        if normalized.startswith("/sessions") or "chat" in parts:
            return "chat_session_recursion"
        if "browser-token" in normalized:
            return "browser_token_minting_direct_browser_only"
        if normalized.startswith("/auth") or "callback" in parts or "authorize" in parts:
            return "authentication_or_oauth_flow"
        if normalized.startswith("/config"):
            return "credential_capable_configuration_payloads"
        credential_path = bool(parts & _SECRET_PATH_PARTS)
        if input_schema and http_schema_contains_sensitive_data(
            input_schema, sensitive_context=credential_path
        ):
            return "credential_or_secret_input_schema"
        if output_schema and http_schema_contains_sensitive_data(
            output_schema, sensitive_context=credential_path
        ):
            return "credential_or_secret_output_schema"
        return None

    @staticmethod
    def _path_hint(path: str, word: str) -> bool:
        return word in {part.casefold() for part in path.split("/")}


def discover_http_operations(
    platform: Any, app: FastAPI, catalog: OperationCatalog
) -> None:
    """Discover every mounted route and record every non-operation explicitly."""

    prefixes: list[tuple[str, str]] = []
    registry = platform.runtime.module_registry
    for module in registry.modules:
        specs: list[ModuleRouteSpec] = list(module.route_specs())
        for spec in specs:
            prefixes.append((spec.prefix, module.module_id))
    HttpDescriptorFactory(app, prefixes).descriptors(catalog)
