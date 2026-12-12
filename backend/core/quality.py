def choose_best_file(files: list) -> str:
    def quality(file) -> tuple:
        duration = file["duration"] or 0
        bitrate = file["bitrate"]
        if not bitrate and duration > 0:
            bitrate = int(file["size_bytes"] * 8 / duration)
        return (
            (file["width"] or 0) * (file["height"] or 0),
            bitrate or 0,
            file["size_bytes"] or 0,
            -len(file["canonical_path"]),
            file["canonical_path"],
        )

    return max(files, key=quality)["id"]
