"""Command-line builder for one YAML file or a directory of YAML files."""

from __future__ import annotations

import argparse
from collections.abc import Sequence
from pathlib import Path

from pydantic import ValidationError

from tools.security_review_report.model import load_report
from tools.security_review_report.report import output_filename, write_report

__all__ = ["build_reports", "main"]


def build_reports(content_path: str | Path, output_dir: str | Path) -> list[Path]:
    """Build a separate PDF for every supplied YAML content file."""
    source = Path(content_path)
    if source.is_dir():
        content_files = sorted({*source.glob("*.yaml"), *source.glob("*.yml")})
        if not content_files:
            raise ValueError(f"No .yaml or .yml content files found in {source}")
    elif source.is_file():
        content_files = [source]
    else:
        raise FileNotFoundError(f"Report content not found: {source}")

    # Validate every input and output name before writing any report so one
    # bad file cannot leave a partially updated directory.
    reports = [load_report(path) for path in content_files]
    names = [output_filename(report) for report in reports]
    if len(names) != len(set(names)):
        raise ValueError("Multiple content files resolve to the same output name")
    return [write_report(report, output_dir) for report in reports]


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Build standalone Lambda Zero security-review PDFs from strict YAML content."
    )
    parser.add_argument("content", type=Path, help="One YAML file or a directory containing .yaml/.yml files")
    parser.add_argument(
        "--output-dir",
        "-o",
        type=Path,
        default=Path("reports/security-review"),
        help="PDF destination directory (default: reports/security-review)",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    try:
        outputs = build_reports(args.content, args.output_dir)
    except (OSError, ValidationError, ValueError) as exc:
        parser.exit(1, f"error: {exc}\n")
    for output in outputs:
        print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
