-- 聞き違いを直す前の文字起こし(Whisper が出したままの文)。
ALTER TABLE "voice_utterance_records" ADD COLUMN "heardTranscript" TEXT;
