from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    DATABASE_URL: str
    AWS_REGION: str = "us-east-1"
    COGNITO_USER_POOL_ID: str
    COGNITO_CLIENT_ID: str
    S3_BUCKET_NAME: str
    # Analysis queue. Unset until the queue exists (Phase 2a); confirm then skips sending.
    SQS_QUEUE_URL: str | None = None
    # Shared secret for /internal endpoints (called by AWS Lambda). Unset = endpoints disabled.
    INTERNAL_API_TOKEN: str | None = None

    # Daily cleanup (app/jobs/cleanup.py, run by the `cleanup` compose service).
    CLEANUP_TIME: str = "23:59"
    CLEANUP_TIMEZONE: str = "America/Chicago"
    CLEANUP_RUNNING_HOURS: float = 1
    CLEANUP_QUEUED_HOURS: float = 1
    CLEANUP_PENDING_HOURS: float = 24
    CLEANUP_HIDDEN_WORKSPACE_HOURS: float = 24
    FRONTEND_ORIGIN: str = "http://localhost:5173"


settings = Settings()
