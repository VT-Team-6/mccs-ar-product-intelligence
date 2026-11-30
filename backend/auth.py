from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt
from jwt import PyJWKClient
from database import get_connection
import boto3
import os
from dotenv import load_dotenv

load_dotenv()

COGNITO_REGION = os.environ["COGNITO_REGION"]
COGNITO_USER_POOL_ID = os.environ["COGNITO_USER_POOL_ID"]
COGNITO_CLIENT_ID = os.environ["COGNITO_CLIENT_ID"]

COGNITO_ISSUER = (
    f"https://cognito-idp.{COGNITO_REGION}.amazonaws.com/"
    f"{COGNITO_USER_POOL_ID}"
)

cognito_client = boto3.client(
    "cognito-idp",
    region_name=COGNITO_REGION,
)

JWKS_URL = f"{COGNITO_ISSUER}/.well-known/jwks.json"

jwk_client = PyJWKClient(JWKS_URL)

# How much clock drift to tolerate between Cognito and this server, in seconds.
# Covers the token's `iat`/`nbf` being slightly in the future and `exp` slightly
# in the past, while still rejecting materially stale or future tokens.
CLOCK_SKEW_LEEWAY = 15

ROLE_PERMISSIONS = {
    "user": set(),

    "store_clerk": {
        "view_inventory",
        "manage_stock",
    },

    "store_buyer": {
        "view_inventory",
    },

    "store_admin": {
        "view_inventory",
        "create_products",
        "manage_stock",
        "manage_inventory",
        "manage_store_staff"
    },

    "system_admin": {
        "view_inventory",
        "create_products",
        "manage_stock",
        "manage_inventory",
        "manage_products",
        "aggregate_reviews",
        "manage_all_stores",
        "manage_store_staff",
        "manage_store_admins"
    },
}

def verify_access_token(
    credentials: HTTPAuthorizationCredentials = Depends(HTTPBearer()),
) -> dict:
    token = credentials.credentials
    try:
        signing_key = jwk_client.get_signing_key_from_jwt(token)

        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            issuer=COGNITO_ISSUER,
            options={"verify_aud": False},
            # Cognito stamps `iat` with AWS time. Without leeway, a just-issued
            # token is rejected whenever this machine's clock lags AWS by even a
            # second or two (PyJWT treats a future `iat` as invalid).
            leeway=CLOCK_SKEW_LEEWAY,
        )

        if claims.get("token_use") != "access":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid token type",
            )

        if claims.get("client_id") != COGNITO_CLIENT_ID:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid token client",
            )

        return {
            "claims": claims,
            "token": token
        }

    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication token has expired",
        )

    except jwt.PyJWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token",
        )


def require_authenticated_user(
    auth: dict = Depends(verify_access_token),
):
    claims = auth["claims"]
    token = auth["token"]

    cognito_sub = claims.get("sub")

    if not cognito_sub:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token is missing user identity",
        )
    with get_connection() as conn:
        user = conn.execute(
            """
            SELECT user_id, cognito_sub, email, role
            FROM users
            WHERE cognito_sub = %s
            """,
            (cognito_sub,),
        ).fetchone()

        # create user in our database if they exist in cognito but not our database yet
        if user is None: 
            cognito_user = cognito_client.get_user(AccessToken=token)
            attributes = {
                attribute["Name"]: attribute["Value"]
                for attribute in cognito_user["UserAttributes"]
            }
            email = attributes.get("email")

            if not email:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Cognito user does not have an email",
                )
            
            user = conn.execute(
                """
                INSERT INTO users (cognito_sub, email)
                VALUES (%s, %s)
                RETURNING user_id, cognito_sub, email, role                    
                """,
                (cognito_sub, email),
            ).fetchone()
            # Everyone starts with a list called "Shopping List", so adding a
            # product works right away; they can rename or delete it
            conn.execute(
                "INSERT INTO shopping_lists (user_id, name, is_active) VALUES (%s, 'Shopping List', TRUE)",
                (user["user_id"],),
            )
        return get_user_access(conn, user)


bearer_optional = HTTPBearer(auto_error=False)


def optional_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_optional),
):
    """Anonymous callers pass through as None; an invalid token still 401s.

    Handles token-less anonymous requests, but does not silently downgrade a 
    signed-in user whose token is invalid or expired. A quiet downgrade would 
    show storeless prices to a signed-in user whose session expired, with no 
    actionable error. A supplied-but-invalid/expired token must fail 
    loudly (401), never fall back to anonymous.
    """
    if credentials is None:
        return None
    # verify_access_token returns {"claims", "token"}; feeding that dict into
    # require_authenticated_user keeps the create-user-on-first-sight behavior
    # identical to authenticated routes.
    return require_authenticated_user(verify_access_token(credentials))


def get_user_access(conn, user):
    """One global role determines capabilities; assignments determine scope."""
    assignments = conn.execute(
        "SELECT store_id FROM user_stores WHERE user_id = %s ORDER BY store_id",
        (user["user_id"],),
    ).fetchall()
    permissions = set(ROLE_PERMISSIONS.get(user["role"], set()))
    return {
        **user,
        "store_ids": [assignment["store_id"] for assignment in assignments],
        "permissions": sorted(permissions),
    }

def require_permission(permission: str):
    def check_permission(user=Depends(require_authenticated_user)):
        permissions = user["permissions"]

        if permission not in permissions:
            raise HTTPException(403, "Insufficient permissions")

        return user

    return check_permission
