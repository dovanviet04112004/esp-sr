# The asr service of KEHOACH 10.8: faster-whisper on the CTranslate2 PhoWhisper-large of ml/configs/common/tts.yaml
# asr_fast, copied in from the build context "model" (make speech-up), so it never fetches a model at run time.
FROM python:3.12-slim

# The versions ml/tts/asr_ct2/uv.lock pins for the same checker.
RUN pip install --no-cache-dir faster-whisper==1.2.1 ctranslate2==4.8.2 soundfile==0.14.0 numpy==2.5.3 onnxruntime==1.30.0

COPY --from=model . /model
COPY server.py /app/server.py

ENV ASR_MODEL_DIR=/model \
    ASR_PORT=8000
USER nobody
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=180s --retries=4 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4)"
CMD ["python", "/app/server.py"]
