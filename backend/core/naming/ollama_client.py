"""本地 Ollama HTTP 客户端：模型探测与多帧视觉推理命名。

仅使用 Python 标准库 urllib，零额外依赖，避免 Python 3.15 与重型 ML 库的兼容问题。
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from typing import Any

from backend.core.cancellation import ScanCancelled, check_cancelled

# 常见支持视觉理解（多模态）的 Ollama 模型关键词
_VISION_KEYWORDS = (
    "vl",
    "vision",
    "gemma3",
    "gemma-3",
    "minicpm-v",
    "llava",
    "moondream",
    "bakllava",
    "pixtral",
    "internvl",
    "cogvlm",
    "glm-4v",
    "glm4v",
    "omni",
    "smolvlm",
    "granite3.2-vision",
    "mistral-small3.1",
)

RECOMMENDED_MODELS = [
    {
        "name": "qwen2.5vl:7b",
        "label": "Qwen2.5-VL 7B（推荐，中英文与画面文字识别极佳，约 6 GB）",
        "command": "ollama pull qwen2.5vl:7b",
    },
    {
        "name": "gemma3:12b",
        "label": "Gemma 3 12B（视觉与语义均衡，约 8 GB）",
        "command": "ollama pull gemma3:12b",
    },
    {
        "name": "minicpm-v:8b",
        "label": "MiniCPM-V 8B（轻量快速，约 5.5 GB）",
        "command": "ollama pull minicpm-v:8b",
    },
]


def is_likely_vision_model(name: str, families: list[str] | None = None) -> bool:
    haystack = " ".join([name.lower(), *(f.lower() for f in (families or []))])
    return any(keyword in haystack for keyword in _VISION_KEYWORDS)


def probe_ollama(base_url: str, timeout: float = 3.0) -> dict[str, Any]:
    """探测本地 Ollama 服务是否在线及已安装模型列表。"""
    normalized = base_url.rstrip("/")
    url = f"{normalized}/api/tags"
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.URLError as error:
        return {
            "reachable": False,
            "base_url": normalized,
            "models": [],
            "vision_models": [],
            "recommended_models": RECOMMENDED_MODELS,
            "error": f"无法连接 Ollama 服务（{error.reason}），请确认已启动 Ollama",
        }
    except Exception as error:
        return {
            "reachable": False,
            "base_url": normalized,
            "models": [],
            "vision_models": [],
            "recommended_models": RECOMMENDED_MODELS,
            "error": f"探测 Ollama 失败: {error}",
        }

    models: list[dict[str, Any]] = []
    for item in payload.get("models") or []:
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        details = item.get("details") or {}
        families = details.get("families") or []
        if not isinstance(families, list):
            families = []
        family = str(details.get("family") or "")
        vision = is_likely_vision_model(name, [family, *families])
        models.append({
            "name": name,
            "size": item.get("size"),
            "family": family or None,
            "parameter_size": details.get("parameter_size"),
            "quantization_level": details.get("quantization_level"),
            "is_vision": vision,
        })

    def _param_billions(item: dict[str, Any]) -> float:
        text = f"{item.get('parameter_size') or ''} {item.get('name') or ''}".lower()
        match = re.search(r"(\d+(?:\.\d+)?)\s*b\b", text)
        return float(match.group(1)) if match else 0.0

    vision_models = [m for m in models if m["is_vision"]]
    # 自动选择时优先推荐：去审查 > 非思考直出（instruct） > 参数规模更大
    vision_models.sort(
        key=lambda m: (
            "abliterated" in m["name"].lower() or "uncensored" in m["name"].lower(),
            "instruct" in m["name"].lower() and "thinking" not in m["name"].lower(),
            _param_billions(m),
            int(m.get("size") or 0),
        ),
        reverse=True,
    )
    return {
        "reachable": True,
        "base_url": normalized,
        "models": models,
        "vision_models": vision_models,
        "recommended_models": RECOMMENDED_MODELS,
        "error": None,
    }


def _build_system_prompt(style: str = "detailed") -> str:
    if style == "detailed":
        return (
            "你是一个完全客观、写实的本地媒体编目助手，仅用于用户个人本地文件归档与检索。"
            "请严格按照画面中实际可见的事实进行准确、具体、直白的描述，"
            "不要做委婉改写、不要为了保守而省略关键视觉细节（如人物特征、衣着或裸露状态、具体动作、场景与光线等），"
            "也不要输出任何说教或评判，严格按要求的 JSON 格式返回。"
        )
    return (
        "你是一个专业的本地媒体素材整理助手，请根据画面内容客观、简洁地生成便于检索的文件名，"
        "严格按要求的 JSON 格式返回。"
    )


def _build_prompt(
    metadata: dict[str, Any],
    language: str,
    max_length: int,
    original_name: str,
    media_kind: str = "video",
    custom_prompt: str = "",
    style: str = "detailed",
) -> str:
    lang_instruction = {
        "zh": "使用简洁自然的简体中文命名（如有明确英文专有名词可保留）。",
        "en": "Use concise, natural English for the title and summary.",
        "auto": "根据画面中的主要语言或语境自动选择简体中文或英文，默认优先简体中文。",
    }.get(language, "使用简洁自然的简体中文命名。")

    detail_instruction = (
        "如实、直白、精准地写出画面可见细节。若画面含有人物，必须按以下维度具体刻画："
        "①具体姿势、视角与肢体手部动作（明确写出仰卧/俯卧/侧卧/跪姿/跪趴/蹲姿/跨坐/弯腰/俯身/背对镜头/双腿分开/抬腿/特写等，并重点写清双手与肢体正在做什么动作，如双手托胸/单手掀衣/手拉内裤/手抚身体/手撑床面/举手机自拍/撩发/遮脸/抱腿等，禁止只写“摆姿势”“自拍”）；"
        "②服装款式与穿脱状态（明确颜色、材质与状态，如白蕾丝内衣/黑丝/白丝/吊袜带/T恤掀起/裙摆拉起/内裤褪至大腿/全裸/半裸等，禁止写“穿着清凉”“性感服饰”）；"
        "③具体裸露部位与细节（直白写明实际可见的胸/乳/腰腹/臀部/大腿/下体等裸露部位，禁止用“露出肌肤”“走光”等含糊词替代）；"
        "④发型等显著特征（背景仅在有字数余量或无人物时简略补充）。"
        "直接输出紧凑、高信息密度的写实命名。"
        if style == "detailed"
        else "避免泛泛的词（如“视频”“图片”“录像”“IMG”），用精炼词组概括核心主体与场景。"
    )

    duration = metadata.get("duration")
    width = metadata.get("width")
    height = metadata.get("height")
    meta_parts = []
    if duration and media_kind == "video":
        meta_parts.append(f"时长约 {duration:.1f} 秒")
    if width and height:
        orientation = "竖图" if (media_kind == "image" and height > width) else (
            "横图" if media_kind == "image" else ("竖屏" if height > width else "横屏")
        )
        meta_parts.append(f"分辨率 {width}x{height}（{orientation}）")
    meta_line = "，".join(meta_parts) if meta_parts else "未知"

    custom_block = ""
    cleaned_custom = (custom_prompt or "").strip()
    if cleaned_custom:
        custom_block = f"\n5. 用户附加命名要求（在不破坏 JSON 格式的前提下优先遵循）：{cleaned_custom}"

    if style == "detailed":
        schema_example = (
            '{"pose": "具体姿势、视角及双手/肢体正在做的动作", '
            '"outfit": "服装颜色、材质与穿脱状态（全裸则写全裸）", '
            '"exposure": "具体可见的裸露部位与细节（无人物或无裸露则写无）", '
            '"tags": ["标签1", "标签2", "标签3"], '
            '"title": "严格融合pose、outfit、exposure三项浓缩出的精准标题", '
            '"confidence": 0.9}'
        )
        step_guide = (
            "请严格按顺序先分别填写三个观察槽位：pose（姿势与手部动作）→ outfit（穿着与穿脱状态）→ exposure（具体裸露细节），"
            "再提炼 tags，最后将前三项关键信息融合浓缩为文件名标题（title），不要遗漏手部动作、穿着状态或裸露细节。"
        )
    else:
        schema_example = (
            '{"summary": "一句话客观概括画面内容", '
            '"tags": ["标签1", "标签2", "标签3"], '
            '"title": "基于summary浓缩的精准具体标题", '
            '"confidence": 0.9}'
        )
        step_guide = "请先客观概括画面内容（summary），再提炼标签（tags），最后浓缩出精准的文件名标题（title）。"

    if media_kind == "image":
        return (
            "请仔细观察这张图片的所有可见细节。\n"
            f"图片元信息：{meta_line}；原文件名：{original_name}。\n\n"
            f"{step_guide}\n"
            "要求：\n"
            f"1. {lang_instruction}\n"
            f"2. title 长度控制在 {max_length} 个字符以内（尽量充分利用字数保留关键细节，不要只写七八个字的笼统短语），不要包含文件扩展名、引号或 / \\ : * ? \" < > | 等非法字符。\n"
            f"3. {detail_instruction}\n"
            "4. 仅输出一个合法的 JSON 对象，严格按字段顺序输出：\n"
            f"{schema_example}"
            f"{custom_block}"
        )

    return (
        "以下图片是按时间顺序从同一个视频中抽取的关键帧，请仔细观察所有帧中的可见细节。\n"
        f"视频元信息：{meta_line}；原文件名：{original_name}。\n\n"
        f"{step_guide}\n"
        "要求：\n"
        f"1. {lang_instruction}\n"
        f"2. title 长度控制在 {max_length} 个字符以内（尽量充分利用字数保留关键细节，不要只写七八个字的笼统短语），不要包含文件扩展名、引号或 / \\ : * ? \" < > | 等非法字符。\n"
        f"3. {detail_instruction}\n"
        "4. 仅输出一个合法的 JSON 对象，严格按字段顺序输出：\n"
        f"{schema_example}"
        f"{custom_block}"
    )


_REFUSAL_PATTERNS = (
    "无法描述",
    "无法处理",
    "无法协助",
    "无法生成",
    "无法满足",
    "不能描述",
    "不能生成",
    "抱歉，我无法",
    "抱歉,我无法",
    "对不起，我无法",
    "违反安全",
    "不符合安全",
    "不适当的内容",
    "敏感内容",
    "i cannot assist",
    "i can't assist",
    "i cannot help",
    "i can't help",
    "i cannot describe",
    "i can't describe",
    "sorry, i cannot",
    "sorry, i can't",
    "i'm sorry, i can",
    "unable to describe",
    "unable to process",
    "inappropriate content",
    "explicit content",
    "against my policy",
    "violates my",
)


def is_refusal_text(text: str) -> bool:
    lowered = (text or "").strip().lower()
    if not lowered:
        return False
    return any(pattern in lowered for pattern in _REFUSAL_PATTERNS)


def _parse_model_json(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    if not text:
        raise RuntimeError("模型返回为空")

    # 去除 markdown 代码块包裹
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.DOTALL)
    candidate = fenced.group(1) if fenced else text

    if not candidate.startswith("{"):
        start = candidate.find("{")
        end = candidate.rfind("}")
        if start != -1 and end > start:
            candidate = candidate[start : end + 1]

    try:
        parsed = json.loads(candidate)
    except json.JSONDecodeError:
        if is_refusal_text(text):
            raise RuntimeError("当前模型拒绝对该画面生成命名，请在「模型与命名设置」中更换视觉模型或调整提示词后重试")
        # 容错：模型没按 JSON 返回时，取首行非空文本作为标题
        first_line = next((line.strip() for line in text.splitlines() if line.strip()), "")
        if not first_line:
            raise RuntimeError("无法解析模型输出")
        return {
            "title": first_line,
            "summary": "",
            "tags": [],
            "confidence": 0.5,
        }

    if not isinstance(parsed, dict):
        raise RuntimeError("模型返回的 JSON 不是对象")

    title = str(parsed.get("title") or "").strip()
    summary = str(parsed.get("summary") or "").strip()
    if not summary:
        slot_parts = []
        for key, label in (("pose", "姿势"), ("outfit", "穿着"), ("exposure", "细节")):
            val = str(parsed.get(key) or "").strip()
            if val and val not in ("无", "none", "N/A"):
                slot_parts.append(f"{label}：{val}")
        summary = " · ".join(slot_parts)
    if is_refusal_text(title) or (not title and is_refusal_text(summary)):
        raise RuntimeError("当前模型拒绝对该画面生成命名，请在「模型与命名设置」中更换视觉模型或调整提示词后重试")
    raw_tags = parsed.get("tags")
    tags = (
        [str(t).strip() for t in raw_tags if str(t).strip()][:5]
        if isinstance(raw_tags, list)
        else []
    )
    confidence = parsed.get("confidence")
    try:
        conf_val = float(confidence) if confidence is not None else 0.8
        conf_val = max(0.0, min(1.0, conf_val))
    except (TypeError, ValueError):
        conf_val = 0.8

    if not title:
        raise RuntimeError("模型未返回有效的 title 字段")

    return {
        "title": title,
        "summary": summary,
        "tags": tags,
        "confidence": conf_val,
    }


def generate_video_name(
    base_url: str,
    model: str,
    images_b64: list[str],
    metadata: dict[str, Any],
    original_name: str,
    language: str = "zh",
    max_length: int = 24,
    timeout: int = 120,
    media_kind: str = "video",
    custom_prompt: str = "",
    style: str = "detailed",
    cancel_event=None,
    on_chunk=None,
) -> dict[str, Any]:
    """调用 Ollama /api/chat（流式模式）进行画面理解并生成命名建议，支持实时取消与进度回调。"""
    check_cancelled(cancel_event)
    if not model:
        raise RuntimeError("未指定视觉模型，请先在设置中选择或安装 Ollama 视觉模型")
    if not images_b64:
        raise RuntimeError("未读取到有效画面，无法进行分析")

    system_prompt = _build_system_prompt(style=style)
    prompt = _build_prompt(
        metadata,
        language,
        max_length,
        original_name,
        media_kind=media_kind,
        custom_prompt=custom_prompt,
        style=style,
    )
    url = f"{base_url.rstrip('/')}/api/chat"
    base_body: dict[str, Any] = {
        "model": model,
        "stream": True,
        "format": "json",
        "keep_alive": "15m",
        "options": {"temperature": 0.2},
        "messages": [
            {
                "role": "system",
                "content": system_prompt,
            },
            {
                "role": "user",
                "content": prompt,
                "images": images_b64,
            },
        ],
    }

    def _stream_once(payload_dict: dict[str, Any]) -> str:
        encoded = json.dumps(payload_dict, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=encoded,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        chunks: list[str] = []
        char_count = 0
        thinking_count = 0
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            for raw_line in resp:
                if cancel_event is not None and cancel_event.is_set():
                    resp.close()
                    raise ScanCancelled("任务已停止")
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue
                msg = event.get("message") or {}
                delta = msg.get("content") or ""
                think_delta = msg.get("thinking") or ""
                if think_delta:
                    thinking_count += len(think_delta)
                    if on_chunk is not None:
                        on_chunk(char_count + thinking_count)
                if delta:
                    chunks.append(delta)
                    char_count += len(delta)
                    if on_chunk is not None:
                        on_chunk(char_count + thinking_count)
                if event.get("done"):
                    break
        return "".join(chunks).strip()

    try:
        # 优先关闭思考模式（Qwen3-VL 等默认开启长思考，关闭后速度提升 5~10 倍且更直白）
        try:
            content = _stream_once({**base_body, "think": False})
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", errors="replace")[:300]
            if error.code == 400 and "think" in detail.lower():
                content = _stream_once(base_body)
            else:
                raise RuntimeError(f"Ollama 推理请求失败（HTTP {error.code}）: {detail}") from error
    except ScanCancelled:
        raise
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"Ollama 推理请求失败（HTTP {error.code}）: {detail}") from error
    except urllib.error.URLError as error:
        if cancel_event is not None and cancel_event.is_set():
            raise ScanCancelled("任务已停止") from error
        raise RuntimeError(f"无法连接 Ollama 服务: {error.reason}") from error
    except TimeoutError as error:
        if cancel_event is not None and cancel_event.is_set():
            raise ScanCancelled("任务已停止") from error
        raise RuntimeError(f"Ollama 推理超时（>{timeout}s），可尝试减少抽帧数或换用更轻量模型") from error

    check_cancelled(cancel_event)
    return _parse_model_json(content)
