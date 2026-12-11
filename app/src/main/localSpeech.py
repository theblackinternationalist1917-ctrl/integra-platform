"""Local-only faster-whisper adapter. CLI-compatible output; never downloads a model."""
import argparse
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('-m', required=True)
    parser.add_argument('-f', required=True)
    parser.add_argument('-of', required=True)
    parser.add_argument('-otxt', action='store_true')
    parser.add_argument('-nt', action='store_true')
    args = parser.parse_args()
    model_dir = Path(args.m)
    if not model_dir.is_dir() or not (model_dir / 'model.bin').is_file():
        raise ValueError('Choose a local faster-whisper model directory')
    from faster_whisper import WhisperModel
    model = WhisperModel(str(model_dir), device='cpu', compute_type='int8', local_files_only=True, cpu_threads=4)
    segments, _ = model.transcribe(args.f, beam_size=3, condition_on_previous_text=False)
    text = ' '.join(segment.text.strip() for segment in segments).strip()
    Path(args.of + '.txt').write_text(text, encoding='utf-8')


if __name__ == '__main__':
    main()
