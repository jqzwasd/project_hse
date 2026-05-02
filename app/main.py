import torch
import librosa
from transformers import pipeline
import re
from flask import Flask, request, jsonify, render_template
from flask_cors import CORS
import os
from werkzeug.utils import secure_filename
from flask_socketio import SocketIO, emit
import time
import threading

app = Flask(__name__)
CORS(app)
socketio = SocketIO(app, cors_allowed_origins="*")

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
        """Транскрибирует аудио с временными метками для каждого предложения"""
        def send_progress(progress, message):
            if sid:
                socketio.emit('progress', {'progress': progress, 'message': message}, room=sid)
        
        send_progress(10, 'Загрузка аудио...')
        
        print("Загрузка аудио...")
        
        try:
            audio, sr = librosa.load(audio_path, sr=16000)
        except Exception as e:
            print(f"Error loading audio: {e}")
            return {"error": str(e)}
        
        total_duration = len(audio) / sr
        print(f"Длительность аудио: {total_duration/60:.1f} минут")
        
        send_progress(30, 'Начало транскрипции...')
        
        # Запускаем поток для имитации прогресса во время обработки
        if sid:
            progress_thread = threading.Thread(target=simulate_progress, args=(sid, total_duration))
            progress_thread.daemon = True
            progress_thread.start()
        
        # Транскрибируем все аудио с временными метками
        result = self.pipe(
            audio,
            return_timestamps=True,
            generate_kwargs={
                "task": "transcribe",
                "language": "russian",
                "temperature": 0.0,
            }
        )
        
        # Обрабатываем результат с временными метками
        segments = []
        if "chunks" in result:
            for chunk in result["chunks"]:
                cleaned_text = self.clean_text(chunk["text"])
                if cleaned_text and len(cleaned_text) > 5:  # Фильтруем слишком короткие
                    segments.append({
                        "text": cleaned_text,
                        "start": chunk["timestamp"][0],
                        "end": chunk["timestamp"][1],
                        "duration": chunk["timestamp"][1] - chunk["timestamp"][0]
                    })
        
        # Отправляем финальный прогресс только ОДИН раз
        send_progress(100, 'Завершено!')
        
        return {
            "full_text": self.clean_text(result["text"]),
            "segments": segments,
            "total_duration": total_duration,
            "segment_count": len(segments)
        }

def simulate_progress(sid, duration):
    """Имитирует плавный прогресс во время обработки аудио"""
    # Базовое время обработки (можно настраивать в зависимости от длительности)
    base_processing_time = min(duration * 0.1, 30)  # Не более 30 секунд имитации
    
    start_time = time.time()
    end_time = start_time + base_processing_time
    
    current_progress = 30
    
    while time.time() < end_time and current_progress < 95:  # Останавливаемся на 95%
        elapsed = time.time() - start_time
        progress_ratio = elapsed / base_processing_time
        
        # Плавное увеличение от 30% до 95%
        current_progress = 30 + int(65 * progress_ratio)
        
        # Сообщения в зависимости от прогресса
        if current_progress < 50:
            message = 'Анализ аудио...'
        elif current_progress < 70:
            message = 'Распознавание речи...'
        else:
            message = 'Обработка сегментов...'
        
        socketio.emit('progress', {
            'progress': current_progress,
            'message': message
        }, room=sid)
        
        time.sleep(0.5)  # Обновляем каждые 0.5 секунд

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
    socketio.run(app, debug=True, host='0.0.0.0', port=5000)