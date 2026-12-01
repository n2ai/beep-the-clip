class ServiceError(Exception):
    """Base class for business-rule failures. `message` is safe to show to the user."""

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


class NotFoundError(ServiceError):
    """The resource does not exist, or the caller does not own it."""


class ConflictError(ServiceError):
    """The resource is in a state that does not allow the action."""


class LimitExceededError(ServiceError):
    """A quota or plan limit would be exceeded."""


class InvalidInputError(ServiceError):
    """The input passed schema validation but breaks a business rule."""


class UpstreamError(ServiceError):
    """An AWS dependency (S3, SQS) failed."""
