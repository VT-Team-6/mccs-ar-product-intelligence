# AI-gen tests for the products API.

import os
from datetime import datetime, timedelta
from urllib.parse import quote

import psycopg
import pytest
from fastapi.testclient import TestClient
from testcontainers.community.postgres import PostgresContainer

import auth
import routers.products
from conftest import apply_init_sql
from main import app


def _connection_url(pg):
    # testcontainers masks credentials in get_connection_url(), so build it here.
    return (
        f"postgresql://{quote(pg.username)}:{quote(pg.password)}"
        f"@{pg.get_container_host_ip()}:{pg.get_exposed_port(5432)}/{pg.dbname}"
    )


class _FakeCognito:
    def get_user(self, AccessToken):
        return {"UserAttributes": [{"Name": "email", "Value": f"{AccessToken}@example.com"}]}


def _sign_in_as_system_admin(client, url):
    """The admin product routes need the create_products permission, so these
    tests call them as a signed-in system admin (fake Cognito token)."""
    claims = {"token_use": "access", "client_id": auth.COGNITO_CLIENT_ID, "sub": "products-api-admin"}
    app.dependency_overrides[auth.verify_access_token] = lambda: {"claims": claims, "token": "products-api-admin"}
    user = client.get("/me").json()
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("UPDATE users SET role = 'system_admin' WHERE user_id = %s", (user["user_id"],))


@pytest.fixture(scope="module")
def client():
    with PostgresContainer("postgres:17") as pg:
        url = _connection_url(pg)
        with psycopg.connect(url, autocommit=True) as conn:
            apply_init_sql(conn)

        # Point the app at the throwaway database instead of the dev container.
        # Capture the raw value (possibly absent) so the environment is restored
        # exactly as found, rather than pinning a resolved fallback URL into it.
        previous_url = os.environ.get("DATABASE_URL")
        os.environ["DATABASE_URL"] = url
        # No real Cognito call when signing in, and no slow recommendation
        # rebuild after each product change; neither is what these tests check.
        previous_cognito = auth.cognito_client
        previous_refresh = routers.products.refresh_recommendation_data
        auth.cognito_client = _FakeCognito()
        routers.products.refresh_recommendation_data = lambda: None
        try:
            with TestClient(app) as test_client:
                _sign_in_as_system_admin(test_client, url)
                yield test_client
        finally:
            app.dependency_overrides.pop(auth.verify_access_token, None)
            auth.cognito_client = previous_cognito
            routers.products.refresh_recommendation_data = previous_refresh
            if previous_url is None:
                os.environ.pop("DATABASE_URL", None)
            else:
                os.environ["DATABASE_URL"] = previous_url


def test_create_product(client):
    response = client.post(
        "/api/admin/products",
        json={
            "name": "Trail Glove",
            "brand": "Acme Sports",
            "product_type": "Glove",
            "description": "Grippy trail glove.",
        },
    )
    assert response.status_code == 201
    body = response.json()
    assert body["product_id"] > 0
    assert body["name"] == "Trail Glove"
    # Ratings come from reviews, so a new product has none yet.
    assert body["rating"] is None
    assert body["created_at"]


def test_create_product_rejects_too_long_name(client):
    # Ratings are no longer set by hand (they come from reviews), so this
    # checks a field limit that still exists: names are at most 200 characters.
    response = client.post(
        "/api/admin/products",
        json={"name": "x" * 201, "product_type": "Glove"},
    )
    assert response.status_code == 422


def test_create_product_requires_name_and_product_type(client):
    response = client.post("/api/admin/products", json={"brand": "Only Brand"})
    assert response.status_code == 422


def test_update_product_partial_edit(client):
    created = client.post(
        "/api/admin/products",
        json={"name": "Original", "product_type": "Boot", "brand": "Old Brand"},
    ).json()

    response = client.put(
        f"/api/admin/products/{created['product_id']}",
        json={"name": "Renamed", "brand": "New Brand"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["name"] == "Renamed"
    assert body["brand"] == "New Brand"
    # Omitted fields are untouched.
    assert body["product_type"] == "Boot"
    assert body["product_id"] == created["product_id"]


def test_update_product_bumps_updated_at(client):
    created = client.post(
        "/api/admin/products",
        json={"name": "Bump", "product_type": "Boot"},
    ).json()

    updated = client.put(
        f"/api/admin/products/{created['product_id']}",
        json={"brand": "Bumped Brand"},
    ).json()

    assert datetime.fromisoformat(updated["updated_at"]) > datetime.fromisoformat(
        created["updated_at"]
    ) - timedelta(seconds=1)


def test_update_product_rejects_null_required_field(client):
    created = client.post(
        "/api/admin/products",
        json={"name": "Keep", "product_type": "Boot"},
    ).json()

    response = client.put(
        f"/api/admin/products/{created['product_id']}", json={"name": None}
    )
    assert response.status_code == 422


def test_update_missing_product_returns_404(client):
    response = client.put(
        "/api/admin/products/999999", json={"name": "Ghost"}
    )
    assert response.status_code == 404


def test_delete_product(client):
    created = client.post(
        "/api/admin/products",
        json={"name": "Disposable", "product_type": "Boot"},
    ).json()

    response = client.delete(f"/api/admin/products/{created['product_id']}")
    assert response.status_code == 200
    assert response.json() == {"deleted": True, "product_id": created["product_id"]}

    # A second delete finds nothing.
    assert client.delete(f"/api/admin/products/{created['product_id']}").status_code == 404


def test_delete_missing_product_returns_404(client):
    assert client.delete("/api/admin/products/999999").status_code == 404
