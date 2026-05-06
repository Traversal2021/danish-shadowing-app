from __future__ import annotations

import atexit
import json
import os
import re
import subprocess
import uuid
from difflib import SequenceMatcher
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

BASE_DIR = Path(__file__).resolve().parent
COURSES_DIR = BASE_DIR / "courses"
STATIC_DIR = BASE_DIR / "static"
TEMP_RECORDINGS_DIR = BASE_DIR / "temp" / "recordings"
MODELS_DIR = BASE_DIR / "models"

app = Flask(__name__, static_folder=str(STATIC_DIR), static_url_path="/static")

TIMESTAMP_RE = re.compile(r"^\s*\((\d+):(\d+(?:\.\d+)?)\)\s*(.+?)\s*$")
SAFE_COURSE_ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")
WORD_RE = re.compile(r"[0-9A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][0-9A-Za-zÀ-ÖØ-öø-ÿ]+)?")


def initialize_folders() -> None:
    """Create folders the app needs when it starts."""
    for folder in [COURSES_DIR, TEMP_RECORDINGS_DIR, MODELS_DIR]:
        folder.mkdir(parents=True, exist_ok=True)


def clean_temp_recordings() -> None:
    """Delete temporary audio files. Notes and courses are never touched."""
    TEMP_RECORDINGS_DIR.mkdir(parents=True, exist_ok=True)
    for file_path in TEMP_RECORDINGS_DIR.iterdir():
        if file_path.is_file() and file_path.name != ".gitkeep":
            file_path.unlink(missing_ok=True)


def course_path(course_id: str) -> Path:
    """Return a safe path inside courses/ for one course id."""
    if not SAFE_COURSE_ID_RE.match(course_id):
        raise ValueError("Invalid course id.")

    path = (COURSES_DIR / course_id).resolve()
    if COURSES_DIR.resolve() not in path.parents:
        raise ValueError("Invalid course path.")
    return path


def default_notes() -> dict:
    return {"article_note": "", "sentences": {}}


def load_json(path: Path, fallback: dict | None = None) -> dict:
    if not path.exists():
        return fallback.copy() if fallback is not None else {}

    with path.open("r", encoding="utf-8") as file:
        return json.load(file)


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as file:
        json.dump(data, file, ensure_ascii=False, indent=2)


def load_notes(path: Path) -> dict:
    notes_path = path / "notes.json"
    if not notes_path.exists():
        notes = default_notes()
        write_json(notes_path, notes)
        return notes

    notes = load_json(notes_path, default_notes())
    notes.setdefault("article_note", "")
    notes.setdefault("sentences", {})
    return notes


def save_notes(path: Path, notes: dict) -> None:
    write_json(path / "notes.json", notes)


def parse_time_to_seconds(minutes: str, seconds: str) -> float:
    return int(minutes) * 60 + float(seconds)


def parse_transcript(transcript_path: Path) -> list[dict]:
    """Parse transcript lines like: (0:04) Udvandringen fra Danmark."""
    if not transcript_path.exists():
        return []

    sentences: list[dict] = []
    lines = transcript_path.read_text(encoding="utf-8").splitlines()

    for line_number, line in enumerate(lines, start=1):
        if not line.strip():
            continue

        match = TIMESTAMP_RE.match(line)
        if not match:
            raise ValueError(
                f"Transcript line {line_number} is invalid. Expected '(m:ss) sentence'."
            )

        minutes, seconds, text = match.groups()
        sentences.append(
            {
                "index": len(sentences),
                "start": parse_time_to_seconds(minutes, seconds),
                "end": None,
                "text": text,
            }
        )

    for index in range(len(sentences) - 1):
        sentences[index]["end"] = sentences[index + 1]["start"]

    return sentences


def load_metadata(path: Path) -> dict:
    metadata = load_json(path / "metadata.json", {})
    metadata.setdefault("title", path.name)
    metadata.setdefault("description", "")
    return metadata


def split_words(text: str) -> list[str]:
    return WORD_RE.findall(text)


def normalize_word(word: str) -> str:
    return word.replace("’", "'").casefold()


def compare_words(expected_text: str, recognized_text: str) -> dict:
    """Compare two sentences and label likely missing, wrong, and extra words."""
    expected_words = split_words(expected_text)
    recognized_words = split_words(recognized_text)

    expected_norm = [normalize_word(word) for word in expected_words]
    recognized_norm = [normalize_word(word) for word in recognized_words]

    matcher = SequenceMatcher(None, expected_norm, recognized_norm)
    expected_result: list[dict] = []
    extra_words: list[str] = []

    for tag, exp_start, exp_end, rec_start, rec_end in matcher.get_opcodes():
        if tag == "equal":
            for word in expected_words[exp_start:exp_end]:
                expected_result.append({"word": word, "status": "ok", "heard": word})

        elif tag == "delete":
            for word in expected_words[exp_start:exp_end]:
                expected_result.append({"word": word, "status": "missing", "heard": ""})

        elif tag == "insert":
            extra_words.extend(recognized_words[rec_start:rec_end])

        elif tag == "replace":
            replaced_expected = expected_words[exp_start:exp_end]
            replaced_recognized = recognized_words[rec_start:rec_end]
            pair_count = min(len(replaced_expected), len(replaced_recognized))

            for offset in range(pair_count):
                expected_result.append(
                    {
                        "word": replaced_expected[offset],
                        "status": "wrong",
                        "heard": replaced_recognized[offset],
                    }
                )

            for word in replaced_expected[pair_count:]:
                expected_result.append({"word": word, "status": "missing", "heard": ""})

            extra_words.extend(replaced_recognized[pair_count:])

    summary = {
        "ok": sum(1 for item in expected_result if item["status"] == "ok"),
        "wrong": sum(1 for item in expected_result if item["status"] == "wrong"),
        "missing": sum(1 for item in expected_result if item["status"] == "missing"),
        "extra": len(extra_words),
    }

    return {
        "expected": expected_result,
        "extra": extra_words,
        "summary": summary,
    }


def find_whisper_binary() -> Path | None:
    env_path = os.getenv("WHISPER_CPP_BIN")
    candidates = []
    if env_path:
        candidates.append(Path(env_path))

    candidates.extend(
        [
            BASE_DIR
            / "engine"
            / "whisper.cpp"
            / "build"
            / "bin"
            / "Release"
            / "whisper-cli.exe",
            BASE_DIR / "engine" / "whisper.cpp" / "build" / "bin" / "main",
            BASE_DIR / "engine" / "whisper.cpp" / "main",
        ]
    )

    for candidate in candidates:
        if candidate.exists():
            return candidate
    return None


def find_whisper_model() -> Path | None:
    env_path = os.getenv("WHISPER_MODEL")
    candidates = []
    if env_path:
        candidates.append(Path(env_path))

    candidates.extend(sorted(MODELS_DIR.glob("ggml-*.bin")))
    candidates.extend(
        sorted((BASE_DIR / "engine" / "whisper.cpp" / "models").glob("ggml-*.bin"))
    )

    for candidate in candidates:
        if candidate.exists():
            return candidate
    return None


def clean_whisper_output(raw_output: str) -> str:
    """Remove common timestamp prefixes from whisper.cpp output."""
    cleaned_lines = []
    for line in raw_output.splitlines():
        line = re.sub(r"^\s*\[[^\]]+\]\s*", "", line).strip()
        if line:
            cleaned_lines.append(line)
    return " ".join(cleaned_lines).strip()


def transcribe_with_whisper(audio_path: Path) -> dict:
    """
    Call local whisper.cpp if it is installed.

    If whisper.cpp or a model is missing, this returns a clear placeholder result.
    """
    whisper_binary = find_whisper_binary()
    whisper_model = find_whisper_model()

    if whisper_binary is None or whisper_model is None:
        return {
            "engine_ready": False,
            "text": "",
            "message": (
                "Whisper is not connected yet. Put whisper.cpp in engine/whisper.cpp "
                "and a ggml model in models/, or set WHISPER_CPP_BIN and WHISPER_MODEL."
            ),
        }

    command = [
        str(whisper_binary),
        "-m",
        str(whisper_model),
        "-f",
        str(audio_path),
        "-l",
        "da",
        "-nt",
    ]

    try:
        completed = subprocess.run(
            command,
            cwd=str(BASE_DIR),
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {
            "engine_ready": True,
            "text": "",
            "message": "Whisper timed out after 180 seconds.",
        }

    if completed.returncode != 0:
        return {
            "engine_ready": True,
            "text": "",
            "message": completed.stderr.strip()
            or "Whisper failed to transcribe the audio.",
        }

    return {
        "engine_ready": True,
        "text": clean_whisper_output(completed.stdout),
        "message": "Whisper transcription finished.",
    }


@app.route("/")
def index():
    return send_from_directory(STATIC_DIR, "index.html")


@app.get("/api/courses")
def api_courses():
    courses = []
    COURSES_DIR.mkdir(parents=True, exist_ok=True)

    for path in sorted(COURSES_DIR.iterdir()):
        if not path.is_dir():
            continue

        try:
            sentences = parse_transcript(path / "transcript.txt")
            load_notes(path)
            metadata = load_metadata(path)
        except Exception as exc:
            courses.append(
                {
                    "id": path.name,
                    "title": path.name,
                    "description": "",
                    "sentence_count": 0,
                    "audio_exists": False,
                    "error": str(exc),
                }
            )
            continue

        courses.append(
            {
                "id": path.name,
                "title": metadata["title"],
                "description": metadata.get("description", ""),
                "sentence_count": len(sentences),
                "audio_exists": (path / "audio.mp3").exists(),
                "error": "",
            }
        )

    return jsonify({"courses": courses})


@app.get("/api/courses/<course_id>")
def api_course(course_id: str):
    try:
        path = course_path(course_id)
        if not path.exists():
            return jsonify({"error": "Course not found."}), 404

        sentences = parse_transcript(path / "transcript.txt")
        metadata = load_metadata(path)
        notes = load_notes(path)
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify(
        {
            "id": course_id,
            "metadata": metadata,
            "sentences": sentences,
            "notes": notes,
            "audio_exists": (path / "audio.mp3").exists(),
            "audio_url": f"/api/courses/{course_id}/audio",
        }
    )


@app.get("/api/courses/<course_id>/audio")
def api_course_audio(course_id: str):
    try:
        path = course_path(course_id)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    audio_path = path / "audio.mp3"
    if not audio_path.exists():
        return jsonify({"error": "audio.mp3 not found for this course."}), 404

    return send_from_directory(path, "audio.mp3", mimetype="audio/mpeg")


@app.post("/api/courses/<course_id>/notes")
def api_save_notes(course_id: str):
    try:
        path = course_path(course_id)
        if not path.exists():
            return jsonify({"error": "Course not found."}), 404

        data = request.get_json(force=True)
        notes = load_notes(path)

        if "article_note" in data:
            notes["article_note"] = data["article_note"]

        if "sentence_index" in data:
            sentence_index = str(data["sentence_index"])
            notes["sentences"][sentence_index] = data.get("sentence_note", "")

        save_notes(path, notes)
        return jsonify({"notes": notes})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400


@app.post("/api/check-pronunciation")
def api_check_pronunciation():
    course_id = request.form.get("course_id", "")
    sentence_index_raw = request.form.get("sentence_index", "")
    audio_file = request.files.get("audio")

    if not course_id or not sentence_index_raw or audio_file is None:
        return (
            jsonify({"error": "course_id, sentence_index, and audio are required."}),
            400,
        )

    try:
        sentence_index = int(sentence_index_raw)
        path = course_path(course_id)
        sentences = parse_transcript(path / "transcript.txt")
        expected_text = sentences[sentence_index]["text"]
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400

    clean_temp_recordings()
    recording_path = TEMP_RECORDINGS_DIR / f"{uuid.uuid4().hex}.wav"

    try:
        audio_file.save(recording_path)
        transcription = transcribe_with_whisper(recording_path)
        diff = compare_words(expected_text, transcription["text"])
    finally:
        recording_path.unlink(missing_ok=True)

    return jsonify(
        {
            "expected_text": expected_text,
            "recognized_text": transcription["text"],
            "engine_ready": transcription["engine_ready"],
            "message": transcription["message"],
            "diff": diff,
        }
    )


initialize_folders()
clean_temp_recordings()
atexit.register(clean_temp_recordings)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
