"""
HTTP client for the backend's internal API.

The exception class names matter: Step Functions retries only 'TransientBackendError'
(network problems, 5xx). 4xx responses raise 'PermanentBackendError' and go straight to
the failure path. Same contract as lambda/update_job_status/handler.py; each Lambda is
its own code bundle, so the small client is repeated there.
"""

import json
import os
import urllib.error
import urllib.request

TIMEOUT_SECONDS = 30


class TransientBackendError(Exception):
    """Worth retrying: backend unreachable or answered 5xx."""


class PermanentBackendError(Exception):
    """Not worth retrying: backend rejected the request (4xx)."""


def post_json(path: str, payload: dict) -> dict:
    backend_url = os.environ["BACKEND_URL"].rstrip("/")
    request = urllib.request.Request(
        f"{backend_url}{path}",
        data=json.dumps(payload, ensure_ascii=False).encode(),
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Internal-Token": os.environ["INTERNAL_API_TOKEN"],
            "User-Agent": "beep-the-clip-lambda/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")[:300]
        message = f"Backend returned {exc.code}: {detail}"
        if exc.code >= 500:
            raise TransientBackendError(message)
        raise PermanentBackendError(message)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise TransientBackendError(f"Could not reach backend: {exc}")
