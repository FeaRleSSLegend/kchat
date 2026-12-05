"""Creates the FastAPI app, includes the routers, and serves the built client."""
from __future__ import annotations

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from config import CLIENT_DIST
from routes import attachments as attachment_routes
from routes import auth as auth_routes
from routes import calls as call_routes
from routes import conversations as conversation_routes
from routes import lab as lab_routes
from websocket import router as websocket_router

app = FastAPI(title="Relay Chat API")
app.include_router(attachment_routes.router)
app.include_router(auth_routes.router)
app.include_router(call_routes.router)
app.include_router(conversation_routes.router)
app.include_router(lab_routes.router)
app.include_router(websocket_router)


if CLIENT_DIST.is_dir():
    assets_dir = CLIENT_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_client(full_path: str) -> FileResponse:
        if full_path.startswith("api") or full_path.startswith("ws"):
            raise HTTPException(status_code=404, detail="Not found")

        dist_root = CLIENT_DIST.resolve()
        if full_path:
            requested = (CLIENT_DIST / full_path).resolve()
            if requested.is_file() and dist_root in requested.parents:
                return FileResponse(requested)
        return FileResponse(CLIENT_DIST / "index.html")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
