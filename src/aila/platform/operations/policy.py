"""Schema, fingerprint, authorization, and sanitization helpers."""
from __future__ import annotations

import copy
import dataclasses
import hashlib
import hmac
import json
import math
import re
import secrets as secure_random
from datetime import date, datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel

from .errors import OperationValidationError
from .models import OperationDescriptor

__all__ = [
    "MAX_OPERATION_RESULT_BYTES",
    "contains_secure_inputs",
    "descriptor_fingerprint",
    "http_schema_contains_sensitive_data",
    "is_sensitive_name",
    "materialize_secure_inputs",
    "redact_secure_values",
    "resolve_json_schema",
    "role_sufficient",
    "sanitize_error_text",
    "sanitize_operation_data",
    "schema_contains_sensitive_data",
    "seal_secure_inputs",
    "validate_json_schema",
    "with_fingerprint",
    "without_secure_inputs",
]

MAX_OPERATION_RESULT_BYTES = 64 * 1024
_MAX_DEPTH = 12
_MAX_COLLECTION_ITEMS = 200
_MAX_STRING_CHARS = 8192
_ROLE_LEVELS = {"reader": 0, "operator": 1, "admin": 2}
_SAFE_TOKEN_NAMES = {
    "max_tokens",
    "prompt_tokens",
    "completion_tokens",
    "token_budget",
    "token_count",
    "tokens_used",
    "total_tokens",
    "tokens_per_second",
}
_BEARER_RE = re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]+")
_API_KEY_RE = re.compile(r"\baila_sk_[A-Za-z0-9]+\b")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b")
_SECRET_ASSIGNMENT_RE = re.compile(
    r"(?i)\b(password|secret|access_token|refresh_token|id_token|api_key)"
    r"(\s*[=:]\s*)([^\s,;]+)"
)
_SECURE_INPUT_KEY = "__aila_secure_input__"
_SALT_RE = re.compile(r"[0-9a-f]{64}")
_DIGEST_RE = re.compile(r"[0-9a-f]{64}")
_RAW_VALUE_NAMES = frozenset({"content", "data", "raw", "text", "value"})


def is_sensitive_name(name: str) -> bool:
    """Recognize credential-bearing fields without flagging token metrics."""

    normalized = re.sub(r"[^a-z0-9]+", "_", name.casefold()).strip("_")
    if normalized.endswith(
        ("_secret_id", "_secret_ref", "_credential_id", "_credential_ref")
    ):
        return False
    if normalized in _SAFE_TOKEN_NAMES:
        return False
    compact = normalized.replace("_", "")
    if any(part in normalized for part in ("password", "secret", "credential")):
        return True
    if compact in {
        "token",
        "authorization",
        "apikey",
        "rawkey",
        "privatekey",
        "cookie",
        "cookies",
        "setcookie",
    }:
        return True
    return normalized.endswith(("_token", "_api_key", "_raw_key", "_private_key")) or compact.endswith(
        ("token", "apikey", "rawkey", "privatekey")
    )


def schema_contains_sensitive_data(schema: Any) -> bool:
    """Inspect resolved property names in both input and output schemas."""

    if isinstance(schema, dict):
        for key, value in schema.items():
            if key == "properties" and isinstance(value, dict):
                for property_name, property_schema in value.items():
                    if is_sensitive_name(property_name) or schema_contains_sensitive_data(
                        property_schema
                    ):
                        return True
            elif key not in {"description", "title", "examples", "default"} and (
                schema_contains_sensitive_data(value)
            ):
                return True
    elif isinstance(schema, list):
        return any(schema_contains_sensitive_data(item) for item in schema)
    return False


def resolve_json_schema(schema: Any, root: dict[str, Any] | None = None) -> Any:
    """Inline local JSON references and remove external component dependencies."""

    document = root if root is not None else schema

    def _resolve(value: Any, active: tuple[str, ...]) -> Any:
        if isinstance(value, list):
            return [_resolve(item, active) for item in value]
        if not isinstance(value, dict):
            return value
        reference = value.get("$ref")
        if isinstance(reference, str):
            if not reference.startswith("#/") or reference in active:
                return {}
            target: Any = document
            try:
                for token in reference[2:].split("/"):
                    token = token.replace("~1", "/").replace("~0", "~")
                    target = target[token]
            except (KeyError, TypeError):
                return {}
            merged = {
                key: item for key, item in value.items() if key not in {"$ref", "$defs"}
            }
            resolved = _resolve(target, (*active, reference))
            if isinstance(resolved, dict):
                resolved.update({key: _resolve(item, active) for key, item in merged.items()})
            return resolved
        output: dict[str, Any] = {}
        for key, item in value.items():
            if key == "$defs":
                continue
            if key == "discriminator" and isinstance(item, dict):
                output[key] = {k: v for k, v in item.items() if k != "mapping"}
                continue
            output[key] = _resolve(item, active)
        if output.pop("nullable", False) and "type" in output:
            declared_type = output["type"]
            output["type"] = (
                [*declared_type, "null"]
                if isinstance(declared_type, list)
                else [declared_type, "null"]
            )
        return output

    return _resolve(schema, ())


def _is_null_schema(schema: Any) -> bool:
    return isinstance(schema, dict) and (
        schema.get("type") == "null"
        or ("const" in schema and schema["const"] is None)
        or schema.get("enum") == [None]
    )


def _is_secure_string_schema(schema: Any) -> bool:
    """Match SecretStr-style leaves, including optional Pydantic variants."""

    if not isinstance(schema, dict):
        return False
    declared_type = schema.get("type")
    string_type = declared_type == "string" or (
        isinstance(declared_type, list)
        and "string" in declared_type
        and set(declared_type) <= {"string", "null"}
    )
    if schema.get("writeOnly") is True and string_type:
        return True
    for keyword in ("anyOf", "oneOf"):
        alternatives = schema.get(keyword)
        if (
            isinstance(alternatives, list)
            and alternatives
            and any(_is_secure_string_schema(item) for item in alternatives)
            and all(
                _is_secure_string_schema(item) or _is_null_schema(item)
                for item in alternatives
            )
        ):
            return True
    all_of = schema.get("allOf")
    return isinstance(all_of, list) and any(
        _is_secure_string_schema(item) for item in all_of
    )


def _schema_children(schema: dict[str, Any]) -> list[Any]:
    children: list[Any] = []
    for keyword in ("allOf", "anyOf", "oneOf", "prefixItems"):
        value = schema.get(keyword)
        if isinstance(value, list):
            children.extend(value)
    properties = schema.get("properties")
    if isinstance(properties, dict):
        children.extend(properties.values())
    for keyword in ("items", "additionalProperties"):
        value = schema.get(keyword)
        if isinstance(value, dict):
            children.append(value)
    return children


def contains_secure_inputs(schema: Any) -> bool:
    """Return whether an input schema declares any writeOnly string leaf."""

    resolved = resolve_json_schema(schema)

    def inspect(node: Any) -> bool:
        if _is_secure_string_schema(node):
            return True
        if isinstance(node, dict):
            return any(inspect(child) for child in _schema_children(node))
        return False

    return inspect(resolved)


def _pointer_token(token: str | int) -> str:
    return str(token).replace("~", "~0").replace("/", "~1")


def _json_pointer(path: tuple[str | int, ...]) -> str:
    return "/" + "/".join(_pointer_token(part) for part in path) if path else ""


def _collect_secure_values(
    value: Any, schema: Any
) -> dict[str, tuple[tuple[str | int, ...], Any]]:
    """Locate declared secret values without interpreting unescaped pointers."""

    resolved = resolve_json_schema(schema)
    found: dict[str, tuple[tuple[str | int, ...], Any]] = {}

    def walk(
        current: Any,
        current_schema: Any,
        path: tuple[str | int, ...],
    ) -> None:
        if _is_secure_string_schema(current_schema):
            if current is not None:
                pointer = _json_pointer(path)
                found[pointer] = (path, current)
            return
        if not isinstance(current_schema, dict):
            return
        for keyword in ("allOf", "anyOf", "oneOf"):
            alternatives = current_schema.get(keyword)
            if isinstance(alternatives, list):
                for alternative in alternatives:
                    walk(current, alternative, path)
        if isinstance(current, dict):
            properties = current_schema.get("properties", {})
            additional = current_schema.get("additionalProperties")
            for name, item in current.items():
                child_schema = (
                    properties.get(name)
                    if isinstance(properties, dict) and name in properties
                    else additional
                )
                if isinstance(child_schema, dict):
                    walk(item, child_schema, (*path, name))
        elif isinstance(current, list):
            prefix = current_schema.get("prefixItems")
            items = current_schema.get("items")
            for index, item in enumerate(current):
                child_schema = (
                    prefix[index]
                    if isinstance(prefix, list) and index < len(prefix)
                    else items
                )
                if isinstance(child_schema, dict):
                    walk(item, child_schema, (*path, index))

    walk(value, resolved, ())
    return found


def _placeholder_paths(value: Any) -> set[str]:
    found: set[str] = set()

    def walk(current: Any, path: tuple[str | int, ...]) -> None:
        if isinstance(current, dict):
            if _SECURE_INPUT_KEY in current:
                pointer = _json_pointer(path)
                found.add(pointer)
                return
            for name, item in current.items():
                walk(item, (*path, name))
        elif isinstance(current, list):
            for index, item in enumerate(current):
                walk(item, (*path, index))

    walk(value, ())
    return found


def _replace_path(root: Any, path: tuple[str | int, ...], replacement: Any) -> Any:
    if not path:
        return replacement
    parent = root
    for token in path[:-1]:
        parent = parent[token]
    parent[path[-1]] = replacement
    return root


def _commitment(secret: str) -> dict[str, dict[str, str]]:
    salt = secure_random.token_bytes(32)
    digest = hashlib.sha256(salt + secret.encode("utf-8")).hexdigest()
    return {_SECURE_INPUT_KEY: {"salt": salt.hex(), "sha256": digest}}


def seal_secure_inputs(arguments: dict[str, Any], schema: Any) -> dict[str, Any]:
    """Replace every declared raw secret with a random salted commitment."""

    reserved = _placeholder_paths(arguments)
    if reserved:
        raise OperationValidationError(
            [f"Secure-input placeholders are not valid raw values: {pointer}" for pointer in sorted(reserved)]
        )
    declared = _collect_secure_values(arguments, schema)
    sealed = copy.deepcopy(arguments)
    for pointer, (path, value) in declared.items():
        if not isinstance(value, str):
            raise OperationValidationError(
                [f"{pointer}: secure input must be a string"]
            )
        sealed = _replace_path(sealed, path, _commitment(value))
    return sealed


def _placeholder_commitment(value: Any) -> tuple[bytes, str] | None:
    if not isinstance(value, dict) or set(value) != {_SECURE_INPUT_KEY}:
        return None
    metadata = value[_SECURE_INPUT_KEY]
    if not isinstance(metadata, dict) or set(metadata) != {"salt", "sha256"}:
        return None
    salt = metadata["salt"]
    digest = metadata["sha256"]
    if (
        not isinstance(salt, str)
        or _SALT_RE.fullmatch(salt) is None
        or not isinstance(digest, str)
        or _DIGEST_RE.fullmatch(digest) is None
    ):
        return None
    return bytes.fromhex(salt), digest


def materialize_secure_inputs(
    arguments: dict[str, Any],
    schema: Any,
    confirmation_secrets: dict[str, str] | None,
) -> dict[str, Any]:
    """Verify exact stored commitments and return an in-memory-only raw copy."""

    declared = _collect_secure_values(arguments, schema)
    expected_pointers = set(declared)
    placeholders = _placeholder_paths(arguments)
    supplied = confirmation_secrets or {}
    errors: list[str] = []
    for pointer in sorted(expected_pointers - placeholders):
        errors.append(f"{pointer}: secure-input placeholder is missing or malformed")
    for pointer in sorted(placeholders - expected_pointers):
        errors.append(f"{pointer}: secure-input placeholder is not declared by the schema")
    unexpected_supplied = set(supplied) - expected_pointers
    if unexpected_supplied:
        errors.append(
            f"{len(unexpected_supplied)} confirmation secret pointer(s) "
            "are not present in the proposal"
        )
    for pointer in sorted(expected_pointers - set(supplied)):
        errors.append(f"{pointer}: confirmation secret is required")

    commitments: dict[str, tuple[bytes, str]] = {}
    for pointer, (_path, value) in declared.items():
        commitment = _placeholder_commitment(value)
        if commitment is None:
            if pointer in placeholders:
                errors.append(f"{pointer}: secure-input placeholder is malformed")
        else:
            commitments[pointer] = commitment
    for pointer in sorted(expected_pointers & set(supplied) & set(commitments)):
        secret = supplied[pointer]
        salt, expected_digest = commitments[pointer]
        if not isinstance(secret, str):
            errors.append(f"{pointer}: confirmation secret must be a string")
            continue
        actual_digest = hashlib.sha256(salt + secret.encode("utf-8")).hexdigest()
        if not hmac.compare_digest(actual_digest, expected_digest):
            errors.append(f"{pointer}: confirmation secret does not match the commitment")
    if errors:
        raise OperationValidationError(errors[:40])

    materialized = copy.deepcopy(arguments)
    for pointer, (path, _placeholder) in declared.items():
        materialized = _replace_path(materialized, path, supplied[pointer])
    return materialized


def without_secure_inputs(arguments: dict[str, Any], schema: Any) -> dict[str, Any]:
    """Remove declared secrets and schema-approved opaque credential containers."""

    resolved = resolve_json_schema(schema)
    declared = _collect_secure_values(arguments, resolved)
    stripped = copy.deepcopy(arguments)
    for _pointer, (path, _value) in sorted(
        declared.items(), key=lambda item: len(item[1][0]), reverse=True
    ):
        if not path:
            return {}
        parent = stripped
        for token in path[:-1]:
            parent = parent[token]
        if isinstance(path[-1], int):
            parent[path[-1]] = None
        else:
            parent.pop(path[-1], None)

    def prune(current: Any, current_schema: Any) -> Any:
        if isinstance(current, list) and isinstance(current_schema, dict):
            prefix = current_schema.get("prefixItems")
            items = current_schema.get("items")
            return [
                prune(
                    item,
                    prefix[index]
                    if isinstance(prefix, list) and index < len(prefix)
                    else items,
                )
                for index, item in enumerate(current)
            ]
        if not isinstance(current, dict) or not isinstance(current_schema, dict):
            return current
        properties = current_schema.get("properties", {})
        additional = current_schema.get("additionalProperties")
        output: dict[str, Any] = {}
        for name, item in current.items():
            child_schema = (
                properties.get(name)
                if isinstance(properties, dict) and name in properties
                else additional
            )
            if (
                isinstance(child_schema, dict)
                and is_sensitive_name(name)
                and (
                    contains_secure_inputs(child_schema)
                    or _is_opaque_handle_container(child_schema)
                )
                and not http_schema_contains_sensitive_data(child_schema)
            ):
                continue
            output[name] = prune(item, child_schema)
        return output

    return prune(stripped, resolved)


def redact_secure_values(value: Any, secrets: list[str] | tuple[str, ...]) -> Any:
    """Remove echoed secret values from operation results and error projections."""

    replacements = sorted(
        {secret for secret in secrets if isinstance(secret, str) and secret},
        key=len,
        reverse=True,
    )

    def redact_text(text: str) -> str:
        for secret in replacements:
            text = text.replace(secret, "[redacted-secure-input]")
        return text

    def redact(current: Any) -> Any:
        if isinstance(current, str):
            return redact_text(current)
        if isinstance(current, dict):
            return {
                redact_text(key) if isinstance(key, str) else key: redact(item)
                for key, item in current.items()
            }
        if isinstance(current, list):
            return [redact(item) for item in current]
        if isinstance(current, tuple):
            return [redact(item) for item in current]
        return current

    return redact(value)


def _normalized_schema_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", name.casefold()).strip("_")


def _is_opaque_reference_name(name: str) -> bool:
    normalized = _normalized_schema_name(name)
    if normalized in {"handle", "ref", "reference"}:
        return True
    return normalized.endswith(("_handle", "_ref", "_reference", "_id")) and any(
        marker in normalized for marker in ("auth", "credential", "key", "secret", "token")
    )


def _is_container_schema(schema: Any) -> bool:
    if not isinstance(schema, dict):
        return False
    if schema.get("type") in {"object", "array"}:
        return True
    if any(key in schema for key in ("items", "properties", "prefixItems")):
        return True
    return any(
        isinstance(schema.get(keyword), list)
        and any(_is_container_schema(item) for item in schema[keyword])
        for keyword in ("allOf", "anyOf", "oneOf")
    )


def _is_opaque_handle_container(schema: Any) -> bool:
    if not isinstance(schema, dict):
        return False
    if schema.get("type") == "array" or "items" in schema:
        return _is_opaque_handle_container(schema.get("items"))
    properties = schema.get("properties")
    if isinstance(properties, dict) and any(
        _is_opaque_reference_name(name) for name in properties
    ):
        if any(
            _normalized_schema_name(name) in _RAW_VALUE_NAMES
            and not _is_secure_string_schema(child)
            for name, child in properties.items()
        ):
            return False
        return True
    return any(
        isinstance(schema.get(keyword), list)
        and any(_is_opaque_handle_container(item) for item in schema[keyword])
        for keyword in ("allOf", "anyOf", "oneOf")
    )


def http_schema_contains_sensitive_data(
    schema: Any, *, sensitive_context: bool = False
) -> bool:
    """Fail closed on marked schemas; allow writeOnly secrets and opaque handles."""

    resolved = resolve_json_schema(schema)

    def inspect(node: Any, sensitive_context: bool = False) -> bool:
        if isinstance(node, dict) and node.get("x-aila-sensitive"):
            return True
        if _is_secure_string_schema(node):
            return False
        if not isinstance(node, dict):
            return False
        if _is_opaque_handle_container(node):
            sensitive_context = False
        properties = node.get("properties")
        if isinstance(properties, dict):
            for name, child in properties.items():
                normalized = _normalized_schema_name(name)
                sensitive = is_sensitive_name(name)
                opaque = _is_opaque_reference_name(name)
                secure = _is_secure_string_schema(child)
                container = _is_container_schema(child)
                if sensitive and not opaque and not secure and not container:
                    return True
                if (
                    sensitive_context
                    and normalized in _RAW_VALUE_NAMES
                    and not secure
                    and not opaque
                    and (
                        not container
                        or (
                            not _is_opaque_handle_container(child)
                            and not contains_secure_inputs(child)
                        )
                    )
                ):
                    return True
                child_sensitive_context = sensitive_context or (sensitive and not opaque)
                # A target describes where a credential applies; its value is not secret material.
                if normalized == "target" and container:
                    child_sensitive_context = False
                if inspect(child, child_sensitive_context):
                    return True
        for keyword in ("allOf", "anyOf", "oneOf", "prefixItems"):
            children = node.get(keyword)
            if isinstance(children, list) and any(
                inspect(child, sensitive_context) for child in children
            ):
                return True
        for keyword in ("items", "additionalProperties"):
            child = node.get(keyword)
            if isinstance(child, dict) and inspect(child, sensitive_context):
                return True
        return False

    return inspect(resolved, sensitive_context)


def descriptor_fingerprint(descriptor: OperationDescriptor) -> str:
    """Hash the complete public contract and private execution policy."""

    material = descriptor.model_dump(mode="json", exclude={"fingerprint"})
    source_fingerprint = descriptor.provider_state.get("__core_source_fingerprint")
    if not isinstance(source_fingerprint, str):
        source_fingerprint = descriptor.fingerprint
    if source_fingerprint:
        material["provider_fingerprint"] = source_fingerprint
    provider_binding = {
        key: descriptor.provider_state.get(key)
        for key in ("grant_id", "instance_id")
        if isinstance(descriptor.provider_state.get(key), str)
    }
    if provider_binding:
        material["provider_binding"] = provider_binding
    if descriptor.provider_state.get("server_binding") is not None:
        material["provider_server_binding"] = descriptor.provider_state["server_binding"]
    material["policy"] = {
        "approval": descriptor.approval,
        "requires_auth": descriptor.requires_auth,
        "connection_required": descriptor.connection_required,
        "idempotency_supported": descriptor.idempotency_supported,
        "idempotency_required": descriptor.idempotency_required,
    }
    path_converters = descriptor.provider_state.get("path_converters")
    if path_converters:
        material["policy"]["path_converters"] = path_converters
    encoded = json.dumps(
        material,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def with_fingerprint(descriptor: OperationDescriptor) -> OperationDescriptor:
    source = descriptor.provider_state.get("__core_source_fingerprint")
    if not isinstance(source, str):
        source = descriptor.fingerprint
    fingerprint = descriptor_fingerprint(descriptor)
    if (
        descriptor.fingerprint == fingerprint
        and "__core_source_fingerprint" in descriptor.provider_state
    ):
        return descriptor
    provider_state = dict(descriptor.provider_state)
    provider_state["__core_source_fingerprint"] = source
    return descriptor.model_copy(
        update={"fingerprint": fingerprint, "provider_state": provider_state}
    )


def role_sufficient(role: str, required_role: str | None) -> bool:
    if required_role is None:
        return True
    return _ROLE_LEVELS.get(role, -1) >= _ROLE_LEVELS.get(required_role, 10**6)


def validate_json_schema(
    value: Any,
    schema: Any,
    path: str = "$",
    *,
    allow_binary_placeholders: bool = False,
) -> None:
    """Validate emitted schemas, with metadata-only upload placeholders.

    Route/model validation still runs at the real execution boundary. This local
    pass guarantees invalid or unknown arguments cannot obtain a confirmation
    proposal or cause side effects first. Binary placeholders are accepted only
    at explicitly declared ``format: binary`` or string ``contentMediaType``
    positions for upload delivery.
    """

    errors: list[str] = []
    _validate(value, schema, path, errors, allow_binary_placeholders)
    if errors:
        raise OperationValidationError(errors[:40])


def _validate(
    value: Any,
    schema: Any,
    path: str,
    errors: list[str],
    allow_binary_placeholders: bool,
) -> None:
    if len(errors) >= 40 or isinstance(schema, bool):
        if schema is False:
            errors.append(f"{path}: value is forbidden")
        return
    if not isinstance(schema, dict) or not schema:
        return
    if (
        allow_binary_placeholders
        and (
            schema.get("format") == "binary"
            or (
                schema.get("type") == "string"
                and isinstance(schema.get("contentMediaType"), str)
            )
        )
        and _is_binary_placeholder(value)
    ):
        return
    if "const" in schema and value != schema["const"]:
        errors.append(f"{path}: expected constant {schema['const']!r}")
    if "enum" in schema and value not in schema.get("enum", []):
        errors.append(f"{path}: value is not in the allowed enum")
    if "allOf" in schema:
        for part in schema["allOf"]:
            _validate(value, part, path, errors, allow_binary_placeholders)
    if "anyOf" in schema:
        candidates = schema["anyOf"]
        if not any(
            _is_valid(value, candidate, path, allow_binary_placeholders)
            for candidate in candidates
        ):
            errors.append(f"{path}: value does not match any allowed schema")
    if "oneOf" in schema:
        candidates = schema["oneOf"]
        matches = sum(
            _is_valid(value, candidate, path, allow_binary_placeholders)
            for candidate in candidates
        )
        if matches != 1:
            errors.append(f"{path}: value matches {matches} oneOf schemas, expected 1")
    if "not" in schema and _is_valid(
        value, schema["not"], path, allow_binary_placeholders
    ):
        errors.append(f"{path}: value matches a forbidden schema")

    declared_type = schema.get("type")
    if declared_type is not None:
        accepted = declared_type if isinstance(declared_type, list) else [declared_type]
        if not any(_matches_type(value, item) for item in accepted):
            errors.append(f"{path}: expected type {declared_type!r}")
            return
    if value is None:
        return
    if isinstance(value, dict):
        required = schema.get("required", [])
        for name in required:
            if name not in value:
                errors.append(f"{path}: missing required property {name!r}")
        properties = schema.get("properties", {})
        additional = schema.get("additionalProperties", True)
        for name, item in value.items():
            child = f"{path}.{name}"
            if name in properties:
                _validate(
                    item,
                    properties[name],
                    child,
                    errors,
                    allow_binary_placeholders,
                )
            elif additional is False:
                errors.append(f"{child}: unknown property")
            elif isinstance(additional, (dict, bool)):
                _validate(item, additional, child, errors, allow_binary_placeholders)
        if "minProperties" in schema and len(value) < schema["minProperties"]:
            errors.append(f"{path}: too few properties")
        if "maxProperties" in schema and len(value) > schema["maxProperties"]:
            errors.append(f"{path}: too many properties")
    elif isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            errors.append(f"{path}: too few items")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errors.append(f"{path}: too many items")
        items = schema.get("items")
        if items is not None:
            for index, item in enumerate(value[:_MAX_COLLECTION_ITEMS]):
                _validate(
                    item,
                    items,
                    f"{path}[{index}]",
                    errors,
                    allow_binary_placeholders,
                )
    elif isinstance(value, str):
        if "minLength" in schema and len(value) < schema["minLength"]:
            errors.append(f"{path}: string is too short")
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            errors.append(f"{path}: string is too long")
        pattern = schema.get("pattern")
        if isinstance(pattern, str) and re.search(pattern, value) is None:
            errors.append(f"{path}: string does not match the required pattern")
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        if not math.isfinite(float(value)):
            errors.append(f"{path}: number must be finite")
            return
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{path}: number is below minimum")
        if "maximum" in schema and value > schema["maximum"]:
            errors.append(f"{path}: number is above maximum")
        if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
            errors.append(f"{path}: number is below exclusive minimum")
        if "exclusiveMaximum" in schema and value >= schema["exclusiveMaximum"]:
            errors.append(f"{path}: number is above exclusive maximum")


def _is_valid(
    value: Any, schema: Any, path: str, allow_binary_placeholders: bool
) -> bool:
    errors: list[str] = []
    _validate(value, schema, path, errors, allow_binary_placeholders)
    return not errors


def _is_binary_placeholder(value: Any) -> bool:
    if not isinstance(value, dict) or set(value) != {"__aila_binary__"}:
        return False
    metadata = value["__aila_binary__"]
    if not isinstance(metadata, dict) or set(metadata) != {"name", "size", "media_type"}:
        return False
    return (
        isinstance(metadata["name"], str)
        and isinstance(metadata["media_type"], str)
        and isinstance(metadata["size"], int)
        and not isinstance(metadata["size"], bool)
        and metadata["size"] >= 0
    )


def _matches_type(value: Any, declared: str) -> bool:
    if declared == "null":
        return value is None
    if declared == "object":
        return isinstance(value, dict)
    if declared == "array":
        return isinstance(value, list)
    if declared == "string":
        return isinstance(value, str)
    if declared == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if declared == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if declared == "boolean":
        return isinstance(value, bool)
    return True


def sanitize_error_text(value: object) -> str:
    text = str(value)
    text = _BEARER_RE.sub(r"\1[redacted]", text)
    text = _API_KEY_RE.sub("[redacted-api-key]", text)
    text = _JWT_RE.sub("[redacted-token]", text)
    text = _SECRET_ASSIGNMENT_RE.sub(r"\1\2[redacted]", text)
    if len(text) > 1024:
        return text[:1021] + "..."
    return text


def sanitize_operation_data(value: Any) -> Any:
    """Return JSON-compatible, credential-free data with a hard encoded bound."""

    sanitized = _sanitize_value(value, 0)
    try:
        encoded = json.dumps(
            sanitized, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        ).encode("utf-8")
    except (TypeError, ValueError):
        return {"truncated": False, "type": type(value).__name__}
    if len(encoded) <= MAX_OPERATION_RESULT_BYTES:
        return sanitized
    return {
        "truncated": True,
        "original_bytes": len(encoded),
        "type": type(value).__name__,
    }


def _sanitize_value(value: Any, depth: int) -> Any:
    if depth >= _MAX_DEPTH:
        return "[depth-limit]"
    if value is None or isinstance(value, (str, int, bool)):
        if isinstance(value, str):
            return sanitize_error_text(value)[:_MAX_STRING_CHARS]
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if isinstance(value, BaseModel):
        return _sanitize_value(value.model_dump(mode="json"), depth + 1)
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return _sanitize_value(dataclasses.asdict(value), depth + 1)
    if isinstance(value, (datetime, date, UUID)):
        return str(value)
    if isinstance(value, dict):
        output: dict[str, Any] = {}
        for index, (key, item) in enumerate(value.items()):
            if index >= _MAX_COLLECTION_ITEMS:
                output["_truncated"] = True
                break
            name = str(key)
            if is_sensitive_name(name):
                continue
            output[name] = _sanitize_value(item, depth + 1)
        return output
    if isinstance(value, (list, tuple, set, frozenset)):
        items = list(value)
        array_output = [
            _sanitize_value(item, depth + 1)
            for item in items[:_MAX_COLLECTION_ITEMS]
        ]
        if len(items) > _MAX_COLLECTION_ITEMS:
            array_output.append(
                {"_truncated": True, "remaining": len(items) - _MAX_COLLECTION_ITEMS}
            )
        return array_output
    if isinstance(value, bytes):
        return {"type": "bytes", "size_bytes": len(value)}
    return sanitize_error_text(type(value).__name__)
