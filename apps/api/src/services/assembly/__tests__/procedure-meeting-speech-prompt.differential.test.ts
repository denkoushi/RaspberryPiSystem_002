import { describe, expect, it } from 'vitest';
import { buildMeetingSpeechPrompt } from '../procedure-meeting-transcription.worker.js';
import { buildLegacyMeetingSpeechPrompt } from './legacy/procedure-meeting-speech-prompt.legacy.js';

// The prompt takes no input (it is built from constant hints), so one comparison covers it.
describe('meeting speech prompt', () => {
  it('matches the prompt the adapter built before the move, byte for byte', () => {
    expect(buildMeetingSpeechPrompt()).toBe(buildLegacyMeetingSpeechPrompt());
  });
});
