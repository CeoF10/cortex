#!/usr/bin/env python3
"""
Módulo de Transcripción y Generación Automática de Subtítulos
Utiliza faster-whisper con decodificación de audio directa de 16kHz para máxima compatibilidad y velocidad.
Compatible con Linux, Windows y macOS.
"""
import sys
import os
import json
import wave
import argparse
import tempfile
import subprocess
import numpy as np

ALLOWED_MODELS = {
    "tiny", "base", "small", "medium",
    "large-v3", "large-v3-turbo", "distil-large-v3"
}

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass


def extract_audio_to_16k_wav(input_media_path, temp_wav_path):
    """Extrae audio a 16kHz mono WAV de 16 bits usando ffmpeg."""
    cmd = [
        "ffmpeg", "-y", "-v", "quiet", "-i", input_media_path,
        "-vn", "-sn", "-dn", "-acodec", "pcm_s16le", "-ar", "16000", "-ac", "1",
        temp_wav_path
    ]
    kwargs = {
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }
    create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if create_no_window:
        kwargs["creationflags"] = create_no_window

    res = subprocess.run(cmd, **kwargs)
    return res.returncode == 0


def load_wav_as_float32(wav_path):
    """Lee un archivo WAV estándar y lo convierte en array numpy float32 normalizado (-1.0 a 1.0)."""
    with wave.open(wav_path, "rb") as wf:
        n_frames = wf.getnframes()
        raw_bytes = wf.readframes(n_frames)
        audio = np.frombuffer(raw_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        return audio


def group_words_to_short_chunks(all_words, max_words=4):
    """
    Agrupa palabras en bloques dinámicos cortos (3 a 4 palabras máx, estilo viral TikTok/Reels)
    con división inteligente por puntuación o pausas naturales.
    """
    chunks = []
    cur = []
    for i, w in enumerate(all_words):
        cur.append(w)
        w_text = w["word"].strip()

        is_max = len(cur) >= max_words
        is_punct = any(w_text.endswith(p) for p in [".", "?", "!", "...", "…"])
        is_comma = any(w_text.endswith(p) for p in [",", ";", ":"]) and len(cur) >= 2

        has_pause = False
        if i + 1 < len(all_words):
            pause = all_words[i + 1]["start"] - w["end"]
            if pause >= 0.35 and len(cur) >= 2:
                has_pause = True

        if is_max or is_punct or is_comma or has_pause:
            chunks.append(cur)
            cur = []

    if cur:
        chunks.append(cur)
    return chunks


def preload_nvidia_cuda_libs():
    """Precarga librerías CUDA 12/cuDNN instaladas por pip en el venv para que CTranslate2 use la GPU."""
    import ctypes
    import glob
    import site

    search_roots = []
    try:
        search_roots.extend(site.getsitepackages())
    except Exception:
        pass
    try:
        user_site = site.getusersitepackages()
        if user_site:
            search_roots.append(user_site)
    except Exception:
        pass

    py_ver = f"python{sys.version_info.major}.{sys.version_info.minor}"
    search_roots.append(os.path.join(sys.prefix, "lib", py_ver, "site-packages"))
    search_roots.append(os.path.join(sys.prefix, "Lib", "site-packages"))

    seen_dirs = set()
    lib_dirs = []
    sub = "bin" if os.name == "nt" else "lib"
    for root in search_roots:
        nvidia_dir = os.path.join(root, "nvidia")
        if not os.path.isdir(nvidia_dir):
            continue
        for pkg in sorted(os.listdir(nvidia_dir)):
            cand = os.path.join(nvidia_dir, pkg, sub)
            if os.path.isdir(cand) and cand not in seen_dirs:
                seen_dirs.add(cand)
                lib_dirs.append(cand)

    if os.name == "nt":
        for d in lib_dirs:
            try:
                os.add_dll_directory(d)
            except Exception:
                pass
        return

    rtld_global = getattr(ctypes, "RTLD_GLOBAL", 0)
    # Orden de dependencias: nvrtc/cublasLt -> cublas -> cudnn
    priority_patterns = [
        "libnvrtc.so*",
        "libcublasLt.so.12*",
        "libcublas.so.12*",
        "libcudnn.so.9*",
        "libcudnn_ops.so.9*",
        "libcudnn_cnn.so.9*",
        "libcudnn_adv.so.9*",
        "libcudnn_graph.so.9*",
    ]
    loaded = set()
    for pattern in priority_patterns:
        for d in lib_dirs:
            for path in sorted(glob.glob(os.path.join(d, pattern))):
                if path in loaded or not os.path.isfile(path):
                    continue
                try:
                    ctypes.CDLL(path, mode=rtld_global)
                    loaded.add(path)
                except OSError:
                    continue


def cuda_libraries_available():
    """Comprueba que las librerías CUDA 12 requeridas por CTranslate2 realmente carguen."""
    import ctypes
    preload_nvidia_cuda_libs()
    candidates = ["cublas64_12.dll"] if os.name == "nt" else ["libcublas.so.12"]
    for lib in candidates:
        try:
            ctypes.CDLL(lib)
            return True
        except OSError:
            continue
    return False


def transcribe_with_faster_whisper(audio_array, model_size="base", language="es"):
    preload_nvidia_cuda_libs()
    from faster_whisper import WhisperModel
    try:
        from faster_whisper import BatchedInferencePipeline
    except ImportError:
        BatchedInferencePipeline = None
    import ctranslate2

    # Aceleración por Hardware GPU NVIDIA (CUDA) solo si CUDA y libcublas están operativos;
    # si falla al cargar o durante la inferencia, reintenta automáticamente en CPU (int8).
    try:
        use_cuda = ctranslate2.get_cuda_device_count() > 0 and cuda_libraries_available()
    except Exception:
        use_cuda = False

    lang_param = None if language in ["auto", ""] else language
    cpu_threads = min(max(os.cpu_count() or 4, 2), 16)
    vad_params = {"min_silence_duration_ms": 500}

    def run_on_device(device, compute_type):
        model_kwargs = {"device": device, "compute_type": compute_type}
        if device == "cpu":
            model_kwargs["cpu_threads"] = cpu_threads
        model = WhisperModel(model_size, **model_kwargs)

        # BatchedInferencePipeline + VAD acelera 3x-8x saltando silencios y procesando lotes en paralelo
        if BatchedInferencePipeline is not None:
            try:
                batched = BatchedInferencePipeline(model=model)
                batch_size = 16 if device == "cuda" else 8
                segments_iter, _info = batched.transcribe(
                    audio_array,
                    language=lang_param,
                    beam_size=2,
                    batch_size=batch_size,
                    word_timestamps=True,
                    vad_filter=True,
                    vad_parameters=vad_params,
                    condition_on_previous_text=False,
                )
                return list(segments_iter)
            except Exception:
                pass

        segments_iter, _info = model.transcribe(
            audio_array,
            language=lang_param,
            beam_size=2,
            word_timestamps=True,
            vad_filter=True,
            vad_parameters=vad_params,
            condition_on_previous_text=False,
        )
        return list(segments_iter)

    used_device = "cpu"
    if use_cuda:
        try:
            segments = run_on_device("cuda", "float16")
            used_device = "cuda"
        except Exception:
            segments = run_on_device("cpu", "int8")
            used_device = "cpu"
    else:
        segments = run_on_device("cpu", "int8")
        used_device = "cpu"

    all_extracted_words = []

    for segment in segments:
        text = segment.text.strip()
        if not text:
            continue

        seg_words = []
        if hasattr(segment, "words") and segment.words:
            for w in segment.words:
                cleaned = w.word.strip()
                if cleaned:
                    seg_words.append({
                        "word": cleaned,
                        "start": round(w.start, 2),
                        "end": round(w.end, 2)
                    })

        if not seg_words:
            tokens = text.split()
            if tokens:
                total_duration = max(0.5, segment.end - segment.start)
                time_per_word = total_duration / len(tokens)
                for idx_tok, tok in enumerate(tokens):
                    w_start = segment.start + idx_tok * time_per_word
                    w_end = w_start + time_per_word
                    seg_words.append({
                        "word": tok,
                        "start": round(w_start, 2),
                        "end": round(w_end, 2)
                    })

        all_extracted_words.extend(seg_words)

    word_chunks = group_words_to_short_chunks(all_extracted_words, max_words=4)

    results = []
    idx = 1
    for chunk in word_chunks:
        if not chunk:
            continue
        chunk_text = " ".join(w["word"] for w in chunk).strip()
        start_t = round(chunk[0]["start"], 2)
        end_t = round(max(start_t + 0.35, chunk[-1]["end"]), 2)

        results.append({
            "id": f"sub_{idx}",
            "start": start_t,
            "end": end_t,
            "text": chunk_text,
            "words": chunk
        })
        idx += 1

    return results, used_device


def main():
    parser = argparse.ArgumentParser(description="Auto-subtitle generator for Cortex")
    parser.add_argument("--input", required=True, help="Path to video or audio file")
    parser.add_argument("--model", default="base", help="Model size: tiny, base, small")
    parser.add_argument("--language", default="es", help="Language code (es, en, etc.) or auto")
    args = parser.parse_args()

    input_path = os.path.abspath(args.input)
    if not os.path.isfile(input_path):
        print(json.dumps({"status": "error", "message": f"Archivo no encontrado: {input_path}"}, ensure_ascii=False))
        sys.exit(1)

    model_size = args.model if args.model in ALLOWED_MODELS else "base"

    # Archivo temporal seguro (CWE-377) y multiplataforma (Windows + Linux)
    fd, temp_audio = tempfile.mkstemp(prefix="cortex_audio_", suffix=".wav")
    os.close(fd)

    try:
        try:
            ok = extract_audio_to_16k_wav(input_path, temp_audio)
        except FileNotFoundError:
            print(json.dumps({
                "status": "error",
                "code": "FFMPEG_MISSING",
                "message": "FFmpeg no está instalado o no se encuentra en el PATH."
            }, ensure_ascii=False))
            sys.exit(1)

        if not ok:
            print(json.dumps({"status": "error", "message": "No se pudo extraer la pista de audio con ffmpeg"}, ensure_ascii=False))
            sys.exit(1)

        audio_data = load_wav_as_float32(temp_audio)

        try:
            segments, used_device = transcribe_with_faster_whisper(audio_data, model_size, args.language)
        except ImportError:
            print(json.dumps({
                "status": "error",
                "code": "DEPENDENCY_MISSING",
                "message": "faster-whisper no está instalado. Ejecuta el instalador con soporte de subtítulos IA."
            }, ensure_ascii=False))
            sys.exit(0)

        print(json.dumps({
            "status": "success",
            "engine": "faster-whisper",
            "device": used_device,
            "segments": segments
        }, ensure_ascii=False))

    except Exception as e:
        print(json.dumps({"status": "error", "message": str(e)}, ensure_ascii=False))
    finally:
        if os.path.exists(temp_audio):
            try:
                os.remove(temp_audio)
            except Exception:
                pass


if __name__ == "__main__":
    main()
