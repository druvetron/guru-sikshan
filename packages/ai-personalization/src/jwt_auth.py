"""
jwt_auth.py: verifies dashboard/teacher JWTs issued by backend-api.

backend-api signs tokens with the same JWT_SECRET and payload
{ user_id, email, role }. Partner (client_credentials) tokens are a different
flow, see auth/token_utils.py + middleware/auth_middleware.py.
"""
from functools import wraps

import jwt as pyjwt
from flask import g, jsonify, request

import settings


def require_jwt(auth_required: bool = True):
    def decorator(f):
        @wraps(f)
        def wrapped(*args, **kwargs):
            auth_header = request.headers.get("Authorization", "")
            g.user = None
            if not auth_header.startswith("Bearer "):
                if auth_required:
                    return jsonify(error="Missing or invalid authorization token"), 401
                return f(*args, **kwargs)
            try:
                g.user = pyjwt.decode(auth_header.split(" ", 1)[1], settings.JWT_SECRET,
                                      algorithms=["HS256"], options={"verify_aud": False})
            except pyjwt.ExpiredSignatureError:
                if auth_required:
                    return jsonify(error="Token expired"), 401
            except pyjwt.InvalidTokenError:
                if auth_required:
                    return jsonify(error="Invalid token"), 401
            # Partner client_credentials tokens carry scopes, not a role: not valid here.
            if g.user is not None and not g.user.get("role"):
                g.user = None
                if auth_required:
                    return jsonify(error="Invalid token for this API"), 401
            return f(*args, **kwargs)
        return wrapped
    return decorator


def require_admin_or_higher():
    def decorator(f):
        @wraps(f)
        def wrapped(*args, **kwargs):
            user = getattr(g, "user", None)
            if not user:
                return jsonify(error="Authentication required"), 401
            if user.get("role") not in ("admin", "super_admin"):
                return jsonify(error="Admin access required"), 403
            return f(*args, **kwargs)
        return wrapped
    return decorator
