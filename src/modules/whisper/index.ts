/**
 * Whisper module — optional audio transcription for incoming messages.
 *
 * When enabled, enrichMessageContent() in media-processor.ts uses the
 * transcriber to convert voice messages to text. When disabled, audio
 * attachments get a placeholder instead.
 */

import type { CarapaModule } from '../types.js';
import { setTranscriber, WHISPER_CONFIGURED } from '../host/transcription.js';
import { transcribeAudio } from './transcriber.js';

const whisperModule: CarapaModule = {
  name: 'whisper',

  isEnabled() {
    return WHISPER_CONFIGURED;
  },

  async init() {
    setTranscriber(WHISPER_CONFIGURED ? transcribeAudio : null);
  },

  async shutdown() {
    setTranscriber(null);
  },
};

export default whisperModule;
