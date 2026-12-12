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
            ".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".mts", ".m2ts",
            ".mpg", ".mpeg", ".wmv", ".flv", ".ts", ".3gp",
        }
        for directory in (
            self.data_dir,
            self.uploads_dir,
            self.thumbnails_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)


settings = Settings()
