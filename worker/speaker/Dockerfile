# The speaker service of KEHOACH 10.18: ONNX Runtime and the extractor make speaker-onnx wrote into the data root's
# cache/spk_ref/<extractor>/onnx/ (build context "model"); make speech-up passes it in, so nothing is fetched at run time.
FROM python:3.12-slim

RUN pip install --no-cache-dir onnxruntime==1.30.0 soundfile==0.14.0 numpy==2.5.3

COPY --from=model model.onnx meta.json /model/
COPY server.py /app/server.py

# ONNX Runtime reports its use to its maker unless told not to.
ENV ORT_DISABLE_TELEMETRY=1 \
    SPEAKER_MODEL_DIR=/model \
    SPEAKER_PORT=8000
USER nobody
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=4 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4)"
CMD ["python", "/app/server.py"]
