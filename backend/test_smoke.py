from main import app


def test_app_loads():
    assert app.title == "Relay Chat API"