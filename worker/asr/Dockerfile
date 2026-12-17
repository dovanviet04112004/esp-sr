# The asr service of KEHOACH 10.8: sherpa-onnx on the Zipformer of ml/configs/common/tts.yaml asr_service, and the net of
# KEHOACH 3.21 that marks its words and says where people cut, copied in from the build contexts "model" and "punct"
# (make speech-up), so it never fetches a model at run time; the rest of srpipe it runs comes in from "srpipe".
FROM python:3.12-slim

# ASR_RUNTIME is asr_service.runtime of tts.yaml, the sherpa-onnx the comparison of tts_engines.md §9 ran.
ARG ASR_RUNTIME
RUN pip install --no-cache-dir "${ASR_RUNTIME}" soundfile==0.14.0 numpy==2.5.3 onnxruntime==1.30.0

COPY --from=model . /model
COPY --from=punct . /punct
# normalize.py reads lang_vi.h four folders above itself, so the repo's layout is kept.
COPY --from=srpipe __init__.py /app/ml/src/srpipe/__init__.py
COPY --from=srpipe lang/__init__.py lang/g2p.py lang/normalize.py /app/ml/src/srpipe/lang/
COPY --from=srpipe generated/__init__.py generated/lang_vi.py generated/subtitle.py /app/ml/src/srpipe/generated/
COPY --from=srpipe subtitle/*.py /app/ml/src/srpipe/subtitle/
COPY --from=langvi lang_vi.h /app/firmware/components/lang_vi/include/lang_vi.h
COPY server.py /app/server.py

# ONNX Runtime reports its use to its maker unless told not to.
ENV ORT_DISABLE_TELEMETRY=1 \
    PYTHONPATH=/app/ml/src \
    ASR_MODEL_DIR=/model \
    ASR_PUNCT_DIR=/punct \
    ASR_PORT=8000
USER nobody
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=4 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4)"
CMD ["python", "/app/server.py"]
