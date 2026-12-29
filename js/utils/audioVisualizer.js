export function startAudioVisualization(stream, canvas, timerEl, onStopCallback) {
  let audioChunks = [];
  let audioCtx = null;
  let source = null;
  let analyser = null;
  let rafId = null;
  let timerInterval = null;
  let seconds = 0;

  const mediaRecorder = new MediaRecorder(stream);

  mediaRecorder.ondataavailable = e => {
    if (e.data.size > 0) audioChunks.push(e.data);
  };

  mediaRecorder.onstop = () => {
    const audioBlob = new Blob(audioChunks, { type: "audio/webm" });
    const audioUrl = URL.createObjectURL(audioBlob);
    if (onStopCallback) onStopCallback(audioUrl);
  };

  mediaRecorder.start();

  // Start timer display
  if (timerEl) {
    updateTimer(timerEl, seconds);
    timerInterval = setInterval(() => {
      seconds++;
      updateTimer(timerEl, seconds);
    }, 1000);
  }

  // Web Audio Visualizer setup
  try {
    audioCtx = new AudioContext();
    source = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    source.connect(analyser);
    analyser.fftSize = 256;
    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    const ctx = canvas.getContext("2d");

    const draw = () => {
      rafId = requestAnimationFrame(draw);
      analyser.getByteTimeDomainData(dataArray);

      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) {
        sum += Math.abs(dataArray[i] - 128);
      }
      const avg = sum / dataArray.length;

      const imageData = ctx.getImageData(1, 0, canvas.width - 1, canvas.height);
      ctx.putImageData(imageData, 0, 0);
      ctx.clearRect(canvas.width - 1, 0, 1, canvas.height);

      const barHeight = (avg / 32) * canvas.height;
      ctx.fillStyle = "#6B6B6B";
      ctx.fillRect(canvas.width - 1, canvas.height - barHeight, 1, barHeight);
    };

    draw();
  } catch (err) {
    console.error("Audio Context initialization failed:", err);
  }

  // Return a controller object to stop recording
  return {
    stop: () => {
      if (mediaRecorder.state === "recording") {
        mediaRecorder.stop();
      }
      cancelAnimationFrame(rafId);
      clearInterval(timerInterval);
      if (audioCtx && audioCtx.state !== "closed") {
        audioCtx.close();
      }
      stream.getTracks().forEach(track => track.stop());
    }
  };
}

function updateTimer(timerEl, seconds) {
  const mins = String(Math.floor(seconds / 60)).padStart(2, "0");
  const secs = String(seconds % 60).padStart(2, "0");
  timerEl.textContent = `${mins}:${secs}`;
}