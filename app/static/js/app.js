// app.js
let currentAudioUrl = '';
let currentTranscription = null;
let fileInput = null;
let socket = null;
let progressAnimation = null;
let lastProgressTime = 0;
let isKaraokeMode = false;
let currentSegmentIndex = -1;
let segmentsElements = [];
let isProgressComplete = false;

document.addEventListener('DOMContentLoaded', function() {
    initializeApp();
});

function initializeApp() {
    // Инициализируем WebSocket
    initializeWebSocket();
    
    // Инициализируем элементы DOM
    fileInput = document.getElementById('fileInput');
    const uploadBtn = document.getElementById('uploadBtn');
    const karaokeToggle = document.getElementById('karaokeToggle');
    
    if (!fileInput) {
        console.error('Element fileInput not found');
        return;
    }
    
    // Обработка загрузки файла
    fileInput.addEventListener('change', handleFileUpload);
    uploadBtn.addEventListener('click', () => fileInput.click());
    
    // Обработка переключения режима синхронизации
    karaokeToggle.addEventListener('change', function() {
        isKaraokeMode = this.checked;
        if (isKaraokeMode) {
            enableKaraokeMode();
        } else {
            disableKaraokeMode();
        }
    });
    
    // Drag and drop
    setupDragAndDrop();
    
    // Поиск
    setupSearch();
    
    // Делегирование событий для динамических кнопок
    document.addEventListener('click', function(e) {
        if (e.target.id === 'uploadNewBtn' || e.target.id === 'retryBtn') {
            resetFileInput();
            fileInput.click();
        }
    });
    
    // Изначально скрываем элементы
    document.getElementById('playerSection').style.display = 'none';
    document.getElementById('transcriptionPreview').style.display = 'none';
    document.getElementById('searchInput').disabled = true;
    document.getElementById('searchBtn').disabled = true;
    document.getElementById('progressSection').style.display = 'none';
    document.getElementById('karaokeToggle').disabled = true;
    document.getElementById('karaokeControl').style.display = 'none';
}

function initializeWebSocket() {
    socket = io();
    
    socket.on('connect', function() {
        console.log('Connected to server');
    });
    
    socket.on('progress', function(data) {
        updateProgressBar(data.progress, data.message);
    });
    
    socket.on('disconnect', function() {
        console.log('Disconnected from server');
    });
}

function updateProgressBar(targetProgress, message) {
    // Если прогресс уже завершен, игнорируем новые сообщения
    if (isProgressComplete && targetProgress < 100) {
        return;
    }
    
    const progressSection = document.getElementById('progressSection');
    const progressBar = document.getElementById('progressBar');
    const progressText = document.getElementById('progressText');
    const progressMessage = document.getElementById('progressMessage');
    
    progressSection.style.display = 'block';
    
    // Получаем текущий прогресс
    const currentProgress = parseInt(progressBar.style.width) || 0;
    
    // Если цель - 100%, помечаем как завершенный
    if (targetProgress === 100) {
        isProgressComplete = true;
    }
    
    // Останавливаем предыдущую анимацию
    if (progressAnimation) {
        cancelAnimationFrame(progressAnimation);
    }
    
    // Если цель меньше текущего прогресса, просто устанавливаем значение
    if (targetProgress <= currentProgress && targetProgress !== 100) {
        progressBar.style.width = targetProgress + '%';
        progressBar.textContent = targetProgress + '%';
        progressText.textContent = `Прогресс: ${targetProgress}%`;
    } else {
        // Анимируем прогресс только вперед
        animateProgress(currentProgress, targetProgress, progressBar, progressText);
    }
    
    progressMessage.textContent = message;
    lastProgressTime = Date.now();
    
    // Если прогресс 100%, скрываем через 1 секунду
    if (targetProgress === 100) {
        setTimeout(() => {
            progressSection.style.display = 'none';
            // Сбрасываем флаг завершения для следующей загрузки
            setTimeout(() => {
                isProgressComplete = false;
            }, 1000);
        }, 1000);
    }
}

function animateProgress(current, target, progressBar, progressText) {
    const duration = 1000; // увеличиваем длительность анимации для плавности
    const startTime = performance.now();
    const startProgress = current;
    
    function step(currentTime) {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        
        // Используем ease-out функцию для плавности
        const easeProgress = 1 - Math.pow(1 - progress, 3); // более плавная кривая
        const currentValue = startProgress + (target - startProgress) * easeProgress;
        
        // Округляем до целого числа чтобы избежать "дрожания"
        const roundedValue = Math.round(currentValue);
        
        progressBar.style.width = roundedValue + '%';
        progressBar.textContent = roundedValue + '%';
        progressText.textContent = `Прогресс: ${roundedValue}%`;
        
        if (progress < 1) {
            progressAnimation = requestAnimationFrame(step);
        }
    }
    
    progressAnimation = requestAnimationFrame(step);
}

function resetFileInput() {
    if (fileInput) {
        fileInput.value = '';
    }
}

function setupDragAndDrop() {
    const dropZone = document.getElementById('dropZone');
    
    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = '#3498db';
        dropZone.style.background = '#ecf0f1';
    });
    
    dropZone.addEventListener('dragleave', () => {
        dropZone.style.borderColor = '#bdc3c7';
        dropZone.style.background = '';
    });
    
    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = '#bdc3c7';
        dropZone.style.background = '';
        const files = e.dataTransfer.files;
        if (files.length > 0) {
            resetFileInput();
            const event = {
                target: {
                    files: files
                }
            };
            handleFileUpload(event);
        }
    });
}

function setupSearch() {
    const searchBtn = document.getElementById('searchBtn');
    const searchInput = document.getElementById('searchInput');
    
    searchBtn.addEventListener('click', performSearch);
    searchInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            performSearch();
        }
    });
}

async function handleFileUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    if (!file.type.includes('audio/') && !file.type.includes('video/')) {
        alert('Пожалуйста, выберите аудио или видео файл');
        return;
    }

    const formData = new FormData();
    formData.append('file', file);

    showLoadingState();
    
    // Сбрасываем результаты поиска
    resetSearchResults();
    
    try {
        const headers = {};
        if (socket && socket.id) {
            headers['X-Socket-ID'] = socket.id;
        }

        const response = await fetch('/upload', {
            method: 'POST',
            body: formData,
            headers: headers
        });

        const result = await response.json();

        if (result.error) {
            throw new Error(result.error);
        }

        currentTranscription = result;
        
        if (currentAudioUrl) {
            URL.revokeObjectURL(currentAudioUrl);
        }
        currentAudioUrl = URL.createObjectURL(file);
        
        setupAudioPlayer();
        showTranscriptionStats(result);
        showTranscriptionPreview(result);
        activateSearch();
        showSuccessState(file.name);
        
        // Активируем режим синхронизации после загрузки и показываем переключатель
        document.getElementById('karaokeToggle').disabled = false;
        document.getElementById('karaokeControl').style.display = 'flex';
        
    } catch (error) {
        showErrorState(error.message);
    }
}

function resetSearchResults() {
    // Очищаем поле ввода поиска
    document.getElementById('searchInput').value = '';
    
    // Очищаем результаты поиска
    document.getElementById('searchResults').innerHTML = '';
}

function showLoadingState() {
    document.getElementById('playerSection').style.display = 'none';
    document.getElementById('transcriptionPreview').style.display = 'none';
    document.getElementById('searchInput').disabled = true;
    document.getElementById('searchBtn').disabled = true;
    document.getElementById('karaokeToggle').disabled = true;
    document.getElementById('karaokeControl').style.display = 'none'; // Скрываем при загрузке
    
    // Сбрасываем режим синхронизации
    isKaraokeMode = false;
    document.getElementById('karaokeToggle').checked = false;
    
    const dropZone = document.getElementById('dropZone');
    dropZone.innerHTML = `
        <div class="loading">
            <div class="spinner"></div>
            <p>Подготовка к обработке...</p>
            <p style="font-size: 0.9em; margin-top: 10px;">Скоро начнется транскрибация</p>
        </div>
    `;
    
    document.getElementById('progressSection').style.display = 'block';
    updateProgressBar(0, 'Подготовка...');
}

function setupAudioPlayer() {
    const audioPlayer = document.getElementById('audioPlayer');
    audioPlayer.src = currentAudioUrl;
    audioPlayer.controls = true;
    
    // Добавляем обработчик времени для режима синхронизации
    audioPlayer.addEventListener('timeupdate', handleTimeUpdate);
    
    document.getElementById('playerSection').style.display = 'block';
}

function handleTimeUpdate() {
    if (!isKaraokeMode || !currentTranscription) return;
    
    const audioPlayer = document.getElementById('audioPlayer');
    const currentTime = audioPlayer.currentTime;
    
    // Находим текущий сегмент
    const segments = currentTranscription.segments;
    let currentSegment = null;
    let segmentIndex = -1;
    
    for (let i = 0; i < segments.length; i++) {
        if (currentTime >= segments[i].start && currentTime <= segments[i].end) {
            currentSegment = segments[i];
            segmentIndex = i;
            break;
        }
    }
    
    // Если нашли новый сегмент
    if (currentSegment && segmentIndex !== currentSegmentIndex) {
        currentSegmentIndex = segmentIndex;
        highlightCurrentSegment(segmentIndex);
    }
}

function highlightCurrentSegment(segmentIndex) {
    // Снимаем выделение со всех сегментов
    segmentsElements.forEach((element, index) => {
        element.classList.remove('current-segment');
        element.classList.remove('past-segment');
        
        if (index < segmentIndex) {
            element.classList.add('past-segment');
        }
    });
    
    // Выделяем текущий сегмент
    if (segmentsElements[segmentIndex]) {
        segmentsElements[segmentIndex].classList.add('current-segment');
        
        // Автоматическая прокрутка к текущему сегменту
        scrollToSegment(segmentsElements[segmentIndex]);
    }
}

function scrollToSegment(segmentElement) {
    const transcriptionContainer = document.getElementById('fullTranscription');
    const containerRect = transcriptionContainer.getBoundingClientRect();
    const elementRect = segmentElement.getBoundingClientRect();
    
    // Проверяем, является ли элемент последним видимым в контейнере
    const isAtBottom = elementRect.bottom >= containerRect.bottom - 50;
    
    if (isAtBottom) {
        // Плавная прокрутка чтобы элемент стал в начале видимой области
        const scrollTop = segmentElement.offsetTop - transcriptionContainer.offsetTop - 10;
        transcriptionContainer.scrollTo({
            top: scrollTop,
            behavior: 'smooth'
        });
    }
}

function enableKaraokeMode() {
    if (!currentTranscription) return;
    
    // Создаем элементы для каждого сегмента
    const fullTranscription = document.getElementById('fullTranscription');
    const segments = currentTranscription.segments;
    
    // Очищаем и перестраиваем контейнер с сегментами
    fullTranscription.innerHTML = '';
    segmentsElements = [];
    
    segments.forEach((segment, index) => {
        const segmentElement = document.createElement('div');
        segmentElement.className = 'transcription-segment';
        segmentElement.innerHTML = `
            <span class="segment-time">[${formatTime(segment.start)}]</span>
            <span class="segment-text">${segment.text}</span>
        `;
        
        // Добавляем обработчик клика для перехода к времени
        segmentElement.addEventListener('click', () => {
            const audioPlayer = document.getElementById('audioPlayer');
            audioPlayer.currentTime = segment.start;
            audioPlayer.play();
        });
        
        fullTranscription.appendChild(segmentElement);
        segmentsElements.push(segmentElement);
    });
    
    // Начинаем с текущего времени если аудио уже играет
    const audioPlayer = document.getElementById('audioPlayer');
    if (!audioPlayer.paused) {
        handleTimeUpdate();
    }
}

function disableKaraokeMode() {
    // Возвращаем обычный текст
    if (currentTranscription) {
        const fullTranscription = document.getElementById('fullTranscription');
        fullTranscription.textContent = currentTranscription.full_text;
    }
    
    // Сбрасываем состояние
    currentSegmentIndex = -1;
    segmentsElements = [];
}

function showTranscriptionStats(result) {
    document.getElementById('transcriptionStats').innerHTML = `
        <strong>Статистика транскрипции:</strong><br>
        📊 Длительность: ${formatTime(result.total_duration)}<br>
        📝 Сегментов: ${result.segment_count}<br>
        🔤 Символов: ${result.full_text.length.toLocaleString()}
    `;
}

function showTranscriptionPreview(result) {
    const fullTranscription = document.getElementById('fullTranscription');
    fullTranscription.textContent = result.full_text;
    document.getElementById('transcriptionPreview').style.display = 'block';
}

function activateSearch() {
    document.getElementById('searchInput').disabled = false;
    document.getElementById('searchBtn').disabled = false;
    document.getElementById('searchInput').focus();
}

function showSuccessState(filename) {
    const dropZone = document.getElementById('dropZone');
    dropZone.innerHTML = `
        <div class="upload-icon">✅</div>
        <p><strong>${filename}</strong> успешно обработан</p>
        <p style="font-size: 0.9em; color: #27ae60; margin: 10px 0;">
            Теперь вы можете искать текст в аудио
        </p>
        <button class="upload-btn" id="uploadNewBtn">
            Загрузить другой файл
        </button>
    `;
}

function showErrorState(errorMessage) {
    const dropZone = document.getElementById('dropZone');
    dropZone.innerHTML = `
        <div class="upload-icon">❌</div>
        <p style="color: #e74c3c;">Ошибка загрузки</p>
        <p style="font-size: 0.9em; margin: 10px 0;">${errorMessage}</p>
        <button class="upload-btn" id="retryBtn">
            Попробовать снова
        </button>
    `;
    
    // Скрываем прогресс-бар при ошибке
    document.getElementById('progressSection').style.display = 'none';
}

async function performSearch() {
    const query = document.getElementById('searchInput').value.trim();
    if (!query || !currentTranscription) return;

    if (query.length < 2) {
        alert('Введите хотя бы 2 символа для поиска');
        return;
    }

    showSearchLoading();
    document.getElementById('searchResults').innerHTML = '';

    try {
        const response = await fetch('/search', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ query: query })
        });

        const result = await response.json();

        if (result.error) {
            throw new Error(result.error);
        }

        displaySearchResults(result);

    } catch (error) {
        alert('Ошибка поиска: ' + error.message);
    } finally {
        hideSearchLoading();
    }
}

function showSearchLoading() {
    document.getElementById('searchLoading').style.display = 'block';
}

function hideSearchLoading() {
    document.getElementById('searchLoading').style.display = 'none';
}

function displaySearchResults(result) {
    const resultsContainer = document.getElementById('searchResults');
    
    if (result.total_matches === 0) {
        resultsContainer.innerHTML = `
            <div class="empty-state">
                <div class="icon">🔍</div>
                <p>По запросу "<strong>${result.query}</strong>" ничего не найдено</p>
                <p style="font-size: 0.9em; margin-top: 10px;">Попробуйте другие слова</p>
            </div>
        `;
        return;
    }

    resultsContainer.innerHTML = `
        <div class="stats">
            🔍 Найдено совпадений: <strong>${result.total_matches}</strong> по запросу "<strong>${result.query}</strong>"
        </div>
    `;

    result.results.forEach((item, index) => {
        const resultElement = document.createElement('div');
        resultElement.className = 'result-item';
        resultElement.innerHTML = `
            <div class="result-time">
                ⏱️ ${formatTime(item.start)} - ${formatTime(item.end)} 
                (длительность: ${formatTime(item.duration)})
            </div>
            <div class="result-text">${highlightText(item.text, result.query)}</div>
        `;
        
        resultElement.addEventListener('click', () => {
            const audioPlayer = document.getElementById('audioPlayer');
            audioPlayer.currentTime = item.start;
            audioPlayer.play();
            
            // Подсвечиваем текущий результат
            document.querySelectorAll('.result-item').forEach(item => {
                item.style.background = 'white';
            });
            resultElement.style.background = '#ecf0f1';
        });
        
        resultsContainer.appendChild(resultElement);
    });
}

function highlightText(text, query) {
    const regex = new RegExp(`(${escapeRegex(query)})`, 'gi');
    return text.replace(regex, '<span class="highlight">$1</span>');
}

function escapeRegex(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatTime(seconds) {
    if (isNaN(seconds)) return '0:00';
    
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

// Обработка ошибок воспроизведения
document.getElementById('audioPlayer')?.addEventListener('error', function(e) {
    console.error('Ошибка воспроизведения:', e);
    alert('Ошибка воспроизведения аудио. Попробуйте другой файл.');
});