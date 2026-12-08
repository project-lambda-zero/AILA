"""Validation and defensive redaction for direct Git source identities.

This dependency-free boundary is shared by VR, malware, reporting, and
workstation ingestion. It never resolves or stores credentials: HTTPS
credentials belong to the deployment-owned Git helper or askpass service.
"""
from __future__ import annotations

import hashlib
import re
from typing import Any
from urllib.parse import unquote, urlsplit, urlunsplit

from aila.platform.services.log_redact import redact_secrets

__all__ = [
    "GitSourceURLValidationError",
    "git_repository_name",
    "is_remote_git_clone_url",
    "normalize_git_clone_url",
    "normalize_git_ref",
    "redact_git_source_text",
]

_FULL_COMMIT_RE = re.compile(r"^[0-9a-fA-F]{40}$")
_SCP_LIKE_RE = re.compile(
    r"^(?P<user>[A-Za-z0-9._-]+)@(?P<host>\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):(?P<path>[^\s]+)$",
)
_URL_USERINFO_RE = re.compile(
    r"(?P<prefix>\b(?:https?|ssh|git|file)://)(?P<userinfo>[^\s@]+)@",
    re.IGNORECASE,
)
_SCP_CREDENTIAL_RE = re.compile(
    r"(?<![A-Za-z0-9._-])(?P<user>[A-Za-z0-9._-]+):(?P<secret>[^\s@]+)@"
    r"(?P<host>\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):",
)
_SENSITIVE_QUERY_RE = re.compile(
    r"(?P<prefix>[?&](?:access_token|auth|client_secret|code|id_token|password|"
    r"private_token|refresh_token|token)=)(?P<secret>[^\s&#]+)",
    re.IGNORECASE,
)
_AUTHORIZATION_RE = re.compile(
    r"(?P<prefix>\b(?:authorization\s*[:=]\s*(?:basic|bearer)\s+|bearer\s+))(?P<secret>[^\s,;]+)",
    re.IGNORECASE,
)
_SAFE_REPO_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


class GitSourceURLValidationError(ValueError):
    """A safe validation failure with a machine-readable source error kind."""

    def __init__(self, error_kind: str, message: str) -> None:
        super().__init__(message)
        self.error_kind = error_kind


def redact_git_source_text(text: str) -> str:
    """Redact legacy URL userinfo, URL tokens, and authorization material."""
    redacted = _URL_USERINFO_RE.sub(r"\g<prefix>[REDACTED]@", str(text))
    redacted = _SCP_CREDENTIAL_RE.sub(r"[REDACTED]@\g<host>:", redacted)
    redacted = _SENSITIVE_QUERY_RE.sub(r"\g<prefix>[REDACTED]", redacted)
    redacted = _AUTHORIZATION_RE.sub(r"\g<prefix>[REDACTED]", redacted)
    return redact_secrets(redacted)


def _url_error(message: str) -> GitSourceURLValidationError:
    return GitSourceURLValidationError("url_form_invalid", message)


def _normalized_netloc(parsed: Any, *, scheme: str) -> str:
    try:
        host = parsed.hostname
        port = parsed.port
    except ValueError as exc:
        raise _url_error("Repository URL has an invalid host or port.") from exc
    if not host:
        raise _url_error("Repository URL must include a host.")
    if parsed.password is not None or (scheme in {"http", "https"} and parsed.username is not None):
        raise GitSourceURLValidationError(
            "credential_in_url",
            "Repository URLs must not contain userinfo; configure the server-side Git credential store or askpass.",
        )

    host_text = f"[{host}]" if ":" in host and not host.startswith("[") else host
    default_port = (scheme == "https" and port == 443) or (scheme == "http" and port == 80)
    port_text = "" if port is None or default_port else f":{port}"
    user_text = ""
    if parsed.username is not None:
        if not re.fullmatch(r"[A-Za-z0-9._-]+", parsed.username):
            raise _url_error("Repository URL contains an invalid SSH login.")
        user_text = f"{parsed.username}@"
    return f"{user_text}{host_text.lower()}{port_text}"


def _reject_browse_path(host: str, path: str) -> None:
    segments = [unquote(part) for part in path.split("/") if part]
    lowered = [part.lower() for part in segments]
    host = host.lower().rstrip(".")
    if host in {"raw.githubusercontent.com", "gist.github.com"}:
        raise _url_error("A repository clone URL is required, not a raw or gist browse URL.")
    if (
        host in {"github.com", "www.github.com"}
        and len(lowered) > 2
        and lowered[2] in {
            "archive", "blob", "blame", "commit", "commits", "compare",
            "issues", "pull", "pulls", "raw", "releases", "tree",
        }
    ):
        raise _url_error(
            "GitHub browse URLs are not cloneable; use https://github.com/<owner>/<repository>.git.",
        )
    for index, segment in enumerate(lowered[:-1]):
        if segment == "-" and lowered[index + 1] in {
            "archive", "blob", "blame", "commits", "compare", "raw", "tags", "tree",
        }:
            raise _url_error(
                "GitLab browse URLs are not cloneable; use the repository URL ending in .git.",
            )
    if len(lowered) >= 4 and lowered[0] == "projects" and lowered[2] == "repos":
        raise _url_error(
            "Bitbucket browse URLs are not cloneable; use /scm/<project>/<repository>.git.",
        )
    if lowered and lowered[-1] == "browse":
        raise _url_error("A repository clone URL is required, not a /browse URL.")


def is_remote_git_clone_url(repo_url: str) -> bool:
    """Return whether a source identity uses a remote URL rather than a path."""
    return "://" in repo_url or _SCP_LIKE_RE.fullmatch(repo_url.strip()) is not None


def normalize_git_clone_url(repo_url: str, *, allow_local: bool = True) -> str:
    """Canonicalize a clone URL and reject userinfo and known browse forms.

    Consumers that accept only remote clone identities pass ``allow_local=False``;
    the default preserves local-path support for trusted ingestion consumers.
    """
    if not repo_url.strip():
        raise _url_error("repo_url is required.")
    value = repo_url.strip()
    if any(char.isspace() or ord(char) < 32 for char in value) or value.startswith("-"):
        raise _url_error("Repository URL must not contain whitespace, control characters, or option syntax.")

    scp_match = _SCP_LIKE_RE.fullmatch(value)
    if scp_match:
        path = scp_match.group("path").rstrip("/")
        if not path or path.endswith("/browse") or "/-/" in path:
            raise _url_error("A repository clone path is required, not a browse path.")
        return f"{scp_match.group('user')}@{scp_match.group('host').lower()}:{path}"

    if "://" not in value:
        if "@" in value and ":" in value.split("@", 1)[0]:
            raise GitSourceURLValidationError(
                "credential_in_url",
                "Repository URLs must not contain credentials; use a server-side credential source.",
            )
        if not allow_local:
            raise GitSourceURLValidationError(
                "local_path_forbidden",
                "Repository source must be a remote HTTPS, SSH, or Git clone URL.",
            )
        return value

    try:
        parsed = urlsplit(value)
    except ValueError as exc:
        raise _url_error("Repository URL is malformed.") from exc
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https", "ssh", "git", "file"}:
        raise _url_error("Repository URL scheme must be HTTPS, SSH, Git, or file.")
    if parsed.query or parsed.fragment:
        raise _url_error("Repository URL must not contain a query string or fragment; use the plain clone URL.")
    if scheme == "file":
        if not allow_local:
            raise GitSourceURLValidationError(
                "local_path_forbidden",
                "Repository source must be a remote HTTPS, SSH, or Git clone URL; file URLs are forbidden.",
            )
        if parsed.netloc or not parsed.path:
            raise _url_error("file repository URLs must name a local absolute path.")
        return urlunsplit(("file", "", parsed.path.rstrip("/"), "", ""))

    netloc = _normalized_netloc(parsed, scheme=scheme)
    path = parsed.path.rstrip("/")
    if not path or path == "/":
        raise _url_error("Repository URL must include a repository path.")
    _reject_browse_path(str(parsed.hostname), path)
    return urlunsplit((scheme, netloc, path, "", ""))


def normalize_git_ref(ref: str | None) -> str | None:
    """Validate a branch, tag, HEAD, or full commit without allowing refspecs."""
    if ref is None:
        return None
    value = str(ref).strip()
    if not value:
        return None
    if len(value) > 1024 or value.startswith("-") or any(
        char.isspace() or ord(char) < 32 for char in value
    ):
        raise GitSourceURLValidationError(
            "ref_invalid",
            "Git ref must be a branch, tag, or full 40-hex commit id without whitespace or option syntax.",
        )
    if _FULL_COMMIT_RE.fullmatch(value):
        return value.lower()
    if value != "HEAD":
        segments = value.split("/")
        if (
            any(marker in value for marker in ("..", "@{", "//"))
            or any(char in value for char in ":~^\\*?[")
            or value.startswith("/")
            or value.endswith(("/", "."))
            or any(not segment or segment.startswith(".") or segment.endswith(".lock") for segment in segments)
        ):
            raise GitSourceURLValidationError(
                "ref_invalid",
                "Git ref must be a branch, tag, or full 40-hex commit id, not a refspec or revision expression.",
            )
    return value


def git_repository_name(repo_url: str) -> str:
    """Derive a traversal-safe cache directory name from a validated URL."""
    normalized = normalize_git_clone_url(repo_url)
    scp_match = _SCP_LIKE_RE.fullmatch(normalized)
    if scp_match:
        source_path = scp_match.group("path")
    elif "://" in normalized:
        source_path = urlsplit(normalized).path
    else:
        source_path = normalized.replace("\\", "/")
    raw_name = source_path.rstrip("/").rsplit("/", 1)[-1].removesuffix(".git")
    safe_name = _SAFE_REPO_NAME_RE.sub("_", raw_name).strip(".")
    if not safe_name or safe_name == "..":
        safe_name = f"repo-{hashlib.sha256(normalized.encode('utf-8')).hexdigest()[:12]}"
    return safe_name
