-- Low and high pitch reading styles, between the voice styles and the distances (KEHOACH 10.7).
ALTER TYPE "SampleStyle" ADD VALUE IF NOT EXISTS 'LOW_PITCH' BEFORE 'FAR';
ALTER TYPE "SampleStyle" ADD VALUE IF NOT EXISTS 'HIGH_PITCH' BEFORE 'FAR';
