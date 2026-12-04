# The align service of KEHOACH 10.8: the Montreal Forced Aligner image of ml/configs/common/tts.yaml align, with the
# very models make spans downloaded into the data root's cache/mfa/<version>/ (build context "models") and srpipe's own
# text normalisation (contexts "srpipe", "langvi"). make speech-up passes them in, so nothing is fetched at run time.
ARG ALIGN_IMAGE
FROM ${ALIGN_IMAGE}
ARG ALIGN_ACOUSTIC
ARG ALIGN_DICTIONARY

COPY --from=models --chown=mfauser:mfauser pretrained_models /mfa/pretrained_models

# normalize.py reads lang_vi.h four folders above itself, so the repo's layout is kept.
COPY --from=srpipe __init__.py /app/ml/src/srpipe/__init__.py
COPY --from=srpipe lang/__init__.py lang/normalize.py /app/ml/src/srpipe/lang/
COPY --from=srpipe generated/__init__.py generated/lang_vi.py /app/ml/src/srpipe/generated/
COPY --from=langvi lang_vi.h /app/firmware/components/lang_vi/include/lang_vi.h
COPY server.py /app/server.py

ENV PYTHONPATH=/app/ml/src \
    ALIGN_ACOUSTIC=${ALIGN_ACOUSTIC} \
    ALIGN_DICTIONARY=${ALIGN_DICTIONARY} \
    ALIGN_PORT=8000
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=4 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4)"
CMD ["python", "/app/server.py"]
