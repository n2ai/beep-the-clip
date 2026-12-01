"""
Business logic. Routers in app/api call these functions and stay thin.

Services raise the errors in app/services/errors.py; app/api/errors.py maps them to HTTP responses.
Services never import FastAPI.
"""
