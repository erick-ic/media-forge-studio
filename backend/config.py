from pathlib import Path


ROOT_DIR = Path(__file__).resolve().parent.parent


class Settings:
    def __init__(self, data_dir: Path | None = None) -> None:
        import os

        self.data_dir = data_dir or Path(
            os.environ.get(
                "VID_DEDUP_DATA_DIR",
                str(Path.home() / "Library" / "Caches" / "vid-dedup-studio"),
            )
        ).expanduser().resolve()
        self.database_path = self.data_dir / "app.db"
        self.uploads_dir = self.data_dir / "uploads"
        self.thumbnails_dir = self.data_dir / "thumbnails"
        self.frontend_dist = ROOT_DIR / "frontend" / "dist"
        self.supported_extensions = {
            ".mp4", ".m4v", ".mov", ".qt", ".mkv", ".webm", ".avi", ".divx",
            ".wmv", ".asf", ".flv", ".f4v", ".3gp", ".3g2", ".ogv",
            ".mpg", ".mpeg", ".mpe", ".m1v", ".m2v", ".vob", ".ts", ".mts",
            ".m2ts", ".m2t", ".trp", ".tod", ".mxf", ".dv", ".rmvb", ".rm",
        }
        for directory in (
            self.data_dir,
            self.uploads_dir,
            self.thumbnails_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)


settings = Settings()
