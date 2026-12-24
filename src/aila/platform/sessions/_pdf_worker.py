"""Isolated PDF parser entrypoint; communicates one bounded JSON result."""
from __future__ import annotations

import json
import sys

from .documents import (
    AttachmentLimits,
    DocumentError,
    DocumentLimitError,
    _parse_pdf_in_process,
)


def main() -> None:
    try:
        if len(sys.argv) != 2:
            raise ValueError("PDF worker requires one limits argument")
        limits = AttachmentLimits(**json.loads(sys.argv[1]))
        data = sys.stdin.buffer.read(limits.max_file_bytes + 1)
        if len(data) > limits.max_file_bytes:
            raise DocumentLimitError("PDF worker input exceeds the byte cap.")
        parsed = _parse_pdf_in_process(data, "application/pdf", limits)
        response = {
            "ok": True,
            "result": {
                "media_type": parsed.media_type,
                "kind": parsed.kind,
                "chunks": [
                    {"content": chunk.content, "source_locator": chunk.source_locator}
                    for chunk in parsed.chunks
                ],
                "metadata": parsed.metadata,
            },
        }
    except DocumentError as exc:
        response = {"ok": False, "error": {"code": exc.code, "message": exc.message}}
    except MemoryError:
        response = {
            "ok": False,
            "error": {
                "code": DocumentLimitError.code,
                "message": "PDF worker exhausted its memory budget.",
            },
        }
    sys.stdout.write(json.dumps(response, ensure_ascii=False, allow_nan=False, separators=(",", ":")))
    sys.stdout.flush()


if __name__ == "__main__":
    main()
