from concurrent.futures import ThreadPoolExecutor

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.api import (
    routes_cleanup,
    routes_conversions,
    routes_naming,
    routes_scans,
    routes_sources,
    routes_system,
)
from backend.config import Settings
from backend.core.converter.environment import (
    probe_hardware_encoders,
    probe_image_environment,
    probe_versions,
)
from backend.core.converter.queue import ConversionQueue
from backend.core.image_pipeline import ImageScanPipeline
from backend.core.naming.queue import NamingQueue
from backend.core.pipeline import ScanPipeline
from backend.db.conversion_repository import ConversionRepository
from backend.db.database import Database
from backend.db.naming_repository import NamingRepository
from backend.db.repositories import Repository
from backend.services.events import EventBus
from backend.services.uploads import UploadTracker


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    app = FastAPI(title="media-forge-studio", version="0.1.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.state.settings = settings
    app.state.database = Database(settings.database_path)
    app.state.repository = Repository(app.state.database)
    app.state.conversion_repository = ConversionRepository(app.state.database)
    app.state.naming_repository = NamingRepository(app.state.database)
    # 启动时探测一次 FFmpeg 与图片编码环境，避免每次请求重复探测
    app.state.ffmpeg_info = {
        **probe_versions(),
        "hardware_encoders": probe_hardware_encoders(),
        **probe_image_environment(),
    }
    app.state.events = EventBus()
    app.state.upload_tracker = UploadTracker()
    app.state.pipeline = ScanPipeline(app.state.repository, settings, app.state.events)
    app.state.image_pipeline = ImageScanPipeline(app.state.repository, settings, app.state.events)
    app.state.scan_executor = ThreadPoolExecutor(max_workers=2)
    app.state.conversion_queue = ConversionQueue(
        app.state.conversion_repository, app.state.events, settings
    )
    app.state.naming_queue = NamingQueue(
        app.state.naming_repository, app.state.events, settings
    )

    app.include_router(routes_system.router)
    app.include_router(routes_sources.router)
    app.include_router(routes_scans.router)
    app.include_router(routes_cleanup.router)
    app.include_router(routes_conversions.router)
    app.include_router(routes_naming.router)

    @app.on_event("shutdown")
    def shutdown():
        # 先终止所有转换与命名队列，再关闭扫描线程池与数据库
        app.state.conversion_queue.shutdown()
        app.state.naming_queue.shutdown()
        app.state.scan_executor.shutdown(wait=False, cancel_futures=True)
        app.state.database.close()

    if settings.frontend_dist.is_dir():
        assets = settings.frontend_dist / "assets"
        if assets.is_dir():
            app.mount("/assets", StaticFiles(directory=assets), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_frontend(full_path: str, request: Request):
            if full_path.startswith("api/"):
                return JSONResponse({"detail": "接口不存在"}, status_code=404)
            candidate = (settings.frontend_dist / full_path).resolve()
            if full_path and candidate.is_relative_to(settings.frontend_dist.resolve()) and candidate.is_file():
                return FileResponse(candidate)
            return FileResponse(settings.frontend_dist / "index.html")

    return app


app = create_app()
