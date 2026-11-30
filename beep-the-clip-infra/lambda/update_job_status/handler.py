"""
Report analysis job status to the backend.

Called by the Step Functions workflow. The exception class names matter:
Step Functions retries only 'TransientBackendError' (network problems, 5xx).
4xx responses raise 'PermanentBackendError' and go straight to the failure path.

Uses only the standard library, so the function needs no packaging step.
"""

import json
import os
import urllib.error
import urllib.request
import uuid

MAX_ERROR_CHARS = 2000
TIMEOUT_SECONDS = 10


class TransientBackendError(Exception):
    """Worth retrying: backend unreachable or answered 5xx."""


class PermanentBackendError(Exception):
    """Not worth retrying: backend rejected the request (4xx)."""


def handler(event, context):
    backend_url = os.environ["BACKEND_URL"].rstrip("/")
    token = os.environ["INTERNAL_API_TOKEN"]

    # Round-trip through UUID so the value cannot alter the URL path.
    job_id = str(uuid.UUID(event["job_id"]))

    payload = {"status": event["status"]}
    if event.get("error_message"):
        payload["error_message"] = str(event["error_message"])[:MAX_ERROR_CHARS]
    if event.get("execution_arn"):
        payload["execution_arn"] = event["execution_arn"]

    request = urllib.request.Request(
        f"{backend_url}/api/v1/internal/jobs/{job_id}/status",
        data=json.dumps(payload).encode(),
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Internal-Token": token,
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
