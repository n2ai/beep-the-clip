from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.services import errors

# Same response shape as FastAPI's HTTPException: {"detail": "..."}.
_STATUS_CODES: dict[type[errors.ServiceError], int] = {
    errors.NotFoundError: 404,
    errors.ConflictError: 409,
    errors.LimitExceededError: 403,
    errors.InvalidInputError: 422,
    errors.UpstreamError: 502,
}


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(errors.ServiceError)
    async def handle_service_error(request: Request, exc: errors.ServiceError) -> JSONResponse:
        status_code = next(
            (code for error_type, code in _STATUS_CODES.items() if isinstance(exc, error_type)),
            400,
        )
        return JSONResponse(status_code=status_code, content={"detail": exc.message})
