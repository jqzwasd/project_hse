import torch
import librosa
from transformers import pipeline
import re
from flask import Flask, request, jsonify, render_template
from flask_cors import CORS
import os
from werkzeug.utils import secure_filename
from flask_socketio import SocketIO, emit

app = Flask(__name__)
CORS(app)
socketio = SocketIO(app, cors_allowed_origins="*", async_mode='threading')

app.config['UPLOAD_FOLDER'] = os.environ.get('UPLOAD_FOLDER', 'uploads')
app.config['MAX_CONTENT_LENGTH'] = int(os.environ.get('MAX_CONTENT_LENGTH', 500 * 1024 * 1024))


os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)

class AudioSearcher:
    def __init__(self, model_size="medium"):
        self.device = "cuda:0" if torch.cuda.is_available() else "cpu"
        print(f"Using device: {self.device}")
        self.model_id = f"openai/whisper-{model_size}"
        
        # Whisper для транскрипции с временными метками
        print("Loading Whisper model...")
        self.pipe = pipeline(
            "automatic-speech-recognition",
            model=self.model_id,
            device=self.device,
            torch_dtype=torch.float16 if torch.cuda.is_available() else torch.float32,
        )
    
    def clean_text(self, text):
        """Очистка текста от шума"""
        if not text:
            return ""
        text = re.sub(r'\s+', ' ', text).strip()
        return text

    def transcribe_with_timestamps(self, audio_path, sid=None):
        """Транскрибирует аудио по 30-секундным чанкам с реальным прогрессом"""
        def send_progress(progress, message):
            if sid:
                socketio.emit('progress', {'progress': progress, 'message': message}, room=sid)

        send_progress(5, 'Загрузка аудио...')

        try:
            audio, sr = librosa.load(audio_path, sr=16000)
        except Exception as e:
            print(f"Error loading audio: {e}")
            return {"error": str(e)}

        total_duration = len(audio) / sr
        print(f"Длительность аудио: {total_duration/60:.1f} минут")

        chunk_length_s = 30
        chunk_samples = chunk_length_s * sr
        num_chunks = max(1, (len(audio) + chunk_samples - 1) // chunk_samples)

        send_progress(10, f'Транскрипция: 0 из {num_chunks}')

        segments = []
        full_text_parts = []

        for i in range(num_chunks):
            start_sample = i * chunk_samples
            end_sample = min(start_sample + chunk_samples, len(audio))
            chunk_audio = audio[start_sample:end_sample]
            chunk_offset = start_sample / sr

            result = self.pipe(
                chunk_audio,
                return_timestamps=True,
                generate_kwargs={
                    "task": "transcribe",
                    "language": "russian",
                    "temperature": 0.0,
                },
            )

            for c in result.get("chunks", []):
                ts = c.get("timestamp") or (0, 0)
                ts_start = chunk_offset + (ts[0] or 0)
                ts_end = chunk_offset + (ts[1] or (end_sample - start_sample) / sr)
                cleaned = self.clean_text(c["text"])
                if cleaned and len(cleaned) > 5:
                    segments.append({
                        "text": cleaned,
                        "start": ts_start,
                        "end": ts_end,
                        "duration": ts_end - ts_start,
                    })

            full_text_parts.append(self.clean_text(result.get("text", "")))

            progress = 10 + int(85 * (i + 1) / num_chunks)
            send_progress(progress, f'Транскрипция: {i + 1} из {num_chunks}')

        send_progress(100, 'Завершено!')

        return {
            "full_text": " ".join(p for p in full_text_parts if p).strip(),
            "segments": segments,
            "total_duration": total_duration,
            "segment_count": len(segments),
        }

# Инициализация модели
searcher = AudioSearcher()

@app.route('/')
def index():
    return render_template('index.html')

@socketio.on('connect')
def handle_connect():
    print('Client connected')

@socketio.on('disconnect')
def handle_disconnect():
    print('Client disconnected')

@app.route('/upload', methods=['POST'])
def upload_file():
    if 'file' not in request.files:
        return jsonify({"error": "No file uploaded"}), 400
    
    file = request.files['file']
    if file.filename == '':
        return jsonify({"error": "No file selected"}), 400
    
    if file:
        filename = secure_filename(file.filename)
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        file.save(filepath)
        
        # Получаем ID сессии для отправки прогресса
        sid = request.headers.get('X-Socket-ID')
        
        # Транскрибируем аудио
        try:
            transcription_result = searcher.transcribe_with_timestamps(filepath, sid)
            transcription_result["filename"] = filename
            
            # Сохраняем результат для поиска
            global current_transcription
            current_transcription = transcription_result
            
            return jsonify(transcription_result)
        except Exception as e:
            return jsonify({"error": str(e)}), 500
        finally:
            # Удаляем временный файл
            if os.path.exists(filepath):
                os.remove(filepath)

@app.route('/search', methods=['POST'])
def search_text():
    data = request.json
    query = data.get('query', '').lower().strip()
    
    if not query:
        return jsonify({"error": "Empty search query"}), 400
    
    if 'current_transcription' not in globals():
        return jsonify({"error": "No transcription available"}), 400
    
    transcription = current_transcription
    results = []
    
    # Поиск по сегментам
    for segment in transcription.get("segments", []):
        if query in segment["text"].lower():
            results.append({
                "text": segment["text"],
                "start": segment["start"],
                "end": segment["end"],
                "duration": segment["duration"]
            })
    
    return jsonify({
        "query": query,
        "results": results,
        "total_matches": len(results)
    })

@app.route('/transcription', methods=['GET'])
def get_transcription():
    if 'current_transcription' in globals():
        return jsonify(current_transcription)
    else:
        return jsonify({"error": "No transcription available"}), 404

if __name__ == '__main__':
    socketio.run(app, debug=False, host='0.0.0.0', port=5000, allow_unsafe_werkzeug=True)