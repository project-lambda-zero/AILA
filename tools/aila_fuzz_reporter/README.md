# AILA fuzz reporter

`aila_fuzz_reporter` is a standard-library Python sidecar that reads an already-running fuzzer's telemetry and crash artifacts on a dedicated workstation and sends them to an existing AILA VR fuzz campaign.

The sidecar does not run the fuzzer inside AILA and does not start, stop, or classify it. An operator starts the fuzzer, or uses VR's separate SSH launch path, and runs this reporter beside it.

**Current integration limitation:** the VR fuzz router is mounted at `/vr/fuzz`, but the URL constants in `aila_fuzz_reporter/base.py` still use `/api/vr/fuzz`. The shipped reporter's telemetry and crash delivery is therefore incompatible with the current mounted routes until those constants are corrected in a separate code change. The paths below document the backend's mounted contract, not working delivery by the unmodified reporter. The invocation examples remain useful for local scraping and configuration review, but they are not an end-to-end quickstart while this mismatch remains.

## Current capabilities

- Fuzzilli `stats.json` and crash-directory scraping.
- AFL++ `default/fuzzer_stats` and crash-directory scraping.
- libFuzzer stderr-log and artifact-directory scraping.
- Changed-scalar campaign updates and backend telemetry snapshots.
- Crash registration with stack signature, type, reproducer metadata, stack trace, and engine-specific extra data.
- Canonical frame-based crash deduplication when a stack trace exists, with a weaker scraper hash fallback otherwise.
- Persistent per-campaign seen state, bounded HTTP retries, and clean SIGINT/SIGTERM shutdown.

## Prerequisites

- Python 3.11 or newer; no pip dependencies are required for the sidecar.
- Network access from the fuzz workstation to the AILA API.
- An existing VR fuzz campaign ID.
- An AILA API key with operator permission for that campaign's team.
- The fuzzer's real output paths and permission to read them.
- A writable state directory for restart-safe local deduplication.

The API key is required on the command line. Protect the process environment, service configuration, shell history, and logs accordingly.

## Quickstart

Copy this package to the fuzz workstation, preserving the `aila_fuzz_reporter` directory so `python3 -m aila_fuzz_reporter` can import it from its parent working directory.

Create the campaign through the VR console or `POST /vr/fuzz/campaigns`, start the fuzzer separately, then run the reporter.

Fuzzilli:

```bash
python3 -m aila_fuzz_reporter \
  --aila-url https://aila.example \
  --api-key "$AILA_API_KEY" \
  --campaign-id "$AILA_CAMPAIGN_ID" \
  --engine fuzzilli \
  --storage /srv/fuzz/campaign \
  --interval 30
```

AFL++:

```bash
python3 -m aila_fuzz_reporter \
  --aila-url https://aila.example \
  --api-key "$AILA_API_KEY" \
  --campaign-id "$AILA_CAMPAIGN_ID" \
  --engine afl++ \
  --out /srv/fuzz/afl-output
```

libFuzzer:

```bash
python3 -m aila_fuzz_reporter \
  --aila-url https://aila.example \
  --api-key "$AILA_API_KEY" \
  --campaign-id "$AILA_CAMPAIGN_ID" \
  --engine libfuzzer \
  --log /srv/fuzz/libfuzzer.log \
  --artifacts /srv/fuzz/artifacts
```

Use `--verbose` for debug logging and `python3 -m aila_fuzz_reporter --help` for the complete CLI.

## Key contracts

### Engine inputs

| Engine | Required flags | Inputs read |
| --- | --- | --- |
| `fuzzilli` | `--storage DIR` | `DIR/stats.json` and `DIR/crashes/`. |
| `afl++` | `--out DIR` | `DIR/default/fuzzer_stats` and `DIR/default/crashes/`. |
| `libfuzzer` | `--log FILE --artifacts DIR` | Log tail and crash artifacts below `DIR`. |

Missing required engine flags exit with usage status 2. `--interval` defaults to 30 seconds.

### Telemetry and crash delivery

Each iteration polls the selected scraper. When scalar values are available, the client sends:

```text
PATCH /vr/fuzz/campaigns/{campaign_id}
```

Only non-null metrics are included. AILA snapshots telemetry when a metric moves, which supplies the campaign sparkline and stuck-detection data. The client also implements `POST /vr/fuzz/campaigns/{campaign_id}/telemetry` for explicit samples, but the main loop uses the PATCH path.

New crashes are sent to:

```text
POST /vr/fuzz/crashes
```

The local dedup key prefers AILA's canonical stack-frame hash, which excludes unstable paths and offsets. Without a trace, the scraper-supplied hash is used; current filename-based fallback hashes are weaker and can differ across runs. Backend `(campaign_id, stack_hash)` uniqueness remains the final dedup boundary.

AILA does not automatically read arbitrary reproducer paths. A hex preview of at most 4096 bytes is produced only when `vr.fuzz_reproducer_local_root` names an existing absolute directory and the resolved reproducer remains below it. With no configured root, the crash is still recorded without a preview.

### Authentication and retries

Every request sends the key as both `X-API-Key` and `Authorization: Bearer`. Requests time out after 15 seconds. Connection errors, timeouts, and non-4xx HTTP failures use exponential backoff from 1 to 30 seconds, with at most five total attempts. A 4xx response is not retried; its bounded response excerpt is logged and the item is skipped.

A crash is added to local seen state only after a successful POST. State is written by atomic rename when the set grows and again on shutdown. The default location is:

1. `$AILA_FUZZ_REPORTER_STATE_DIR` when set.
2. `$XDG_STATE_HOME/aila-fuzz-reporter` on POSIX.
3. `%LOCALAPPDATA%/aila-fuzz-reporter` on Windows.
4. `~/.local/state/aila-fuzz-reporter` as the POSIX fallback.

Override it with `--state-dir DIR`. An unreadable or malformed state file starts with an empty seen set; in-memory dedup continues, and the backend uniqueness constraint remains authoritative. A state-write failure is logged rather than stopping telemetry.

SIGINT and SIGTERM finish the current iteration before exit. They do not terminate the fuzzer.

## Verification

Run focused sidecar and canonical-hash tests from the AILA repository with its test environment configured:

```bash
python -m pytest -q \
  tests/test_aila_fuzz_reporter_scrapers.py \
  tests/tools/test_fuzz_reporter_fuzzilli_symlink.py \
  tests/test_canonical_stack_hash.py
```

After the route constants are corrected, perform a controlled workstation delivery check. Until then, limit verification to scraper behavior, request construction, and the expected route mismatch:

1. Create a disposable campaign and start one supported fuzzer.
2. Run the reporter with an explicit temporary `--state-dir`.
3. Confirm changed telemetry appears in AILA and a unique crash is registered once.
4. Restart the reporter against the same state directory and confirm the crash is not re-POSTed locally.
5. Stop the reporter with SIGTERM and confirm clean shutdown and state persistence.
6. If a hex preview is expected, configure the reproducer root on the AILA host and verify that the API host can resolve the same confined path. The fuzz workstation path alone does not create a preview.

## Limitations and deeper documentation

- The reporter observes fuzzer output; it is not a fuzzer supervisor or a crash-correctness proof.
- Crash classification and automatic triage remain backend responsibilities.
- Sanitizer-report attachment is not implemented by the current discovery path.
- A filename-only fallback hash does not prove two artifacts contain the same bug.
- The backend preview root is a separate security boundary and is disabled by default.
- Long-running service management, API-key rotation, log redaction, and workstation isolation are operator responsibilities.

See the [VR frontend guide](../../docs/vr/08_FRONTEND_UX.md) for campaign presentation and `src/aila/modules/vr/services/fuzz_service.py` for current backend ingestion behavior.