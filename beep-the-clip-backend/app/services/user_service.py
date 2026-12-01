from sqlalchemy.orm import Session

from app.models.user import User


def get_or_create_user(db: Session, cognito_sub: str, username: str, email: str) -> User:
    """Return the user for a Cognito identity, creating the row on first login."""
    user = db.query(User).filter(User.cognito_sub == cognito_sub).first()
    if user is None:
        user = User(cognito_sub=cognito_sub, username=username, email=email)
        db.add(user)
        db.commit()
        db.refresh(user)
    return user
